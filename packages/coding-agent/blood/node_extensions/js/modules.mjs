import { createHash } from "node:crypto";
import { existsSync, mkdirSync, readFileSync, realpathSync, renameSync, rmSync, statSync, writeFileSync } from "node:fs";
import module, { createRequire, isBuiltin } from "node:module";
import { delimiter, dirname, extname, join, resolve } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import vm from "node:vm";

const AGENT_PACKAGE = "@earendil-works/pi-coding-agent";
const PACKAGE_PATH = join("node_modules", "@earendil-works", "pi-coding-agent");
const FROM = "pi-extension-from:";
const OWN_SUFFIXES = [".ts", ".js", ".mts", ".mjs", ".cts", ".cjs", ".tsx", ".jsx", ".json"];
const TYPE_SCRIPT = { ".js": ".ts", ".mjs": ".mts", ".cjs": ".cts", ".jsx": ".tsx" };
const PARENTS_MAX = 64;
const OPTIONAL = "~optional";
const WRAPPER = "(async function (exports, require, module, __filename, __dirname, jitiImport, jitiESMResolve) {";

const isFile = (path) => statSync(path, { throwIfNoEntry: false })?.isFile() === true;

function packageAround(path) {
	let folder = dirname(path);
	for (let step = 0; step < PARENTS_MAX && dirname(folder) !== folder; step += 1) {
		const manifest = join(folder, "package.json");
		if (isFile(manifest) && JSON.parse(readFileSync(manifest, "utf8")).name === AGENT_PACKAGE) return folder;
		folder = dirname(folder);
	}
	return undefined;
}

function managedInstall(agentDir) {
	const version = join(agentDir, "install", "current-version");
	return isFile(version) ? join(agentDir, "install", "releases", readFileSync(version, "utf8").trim(), PACKAGE_PATH) : undefined;
}

function* installPlaces(agentDir) {
	yield process.env.PI_PACKAGE_DIR;
	yield managedInstall(agentDir);
	for (const folder of (process.env.PATH ?? "").split(delimiter)) {
		const program = join(folder, "pi");
		if (!folder || !isFile(program)) continue;
		const target = realpathSync(program);
		yield packageAround(target);
		yield managedInstall(dirname(dirname(target)));
	}
	const prefix = dirname(dirname(process.execPath));
	yield join(prefix, "lib", PACKAGE_PATH);
	yield join(dirname(process.execPath), PACKAGE_PATH);
}

export function findPi(agentDir) {
	for (const place of installPlaces(agentDir)) {
		if (place && isFile(join(place, "package.json"))) return realpathSync(place);
	}
	throw new Error("pi was not found. TypeScript extensions need an installed pi: npm install -g @earendil-works/pi-coding-agent. Set PI_PACKAGE_DIR if it is in an unusual folder.");
}

const mark = (schema, name, value) => Object.defineProperty(schema, name, { value, writable: true, configurable: true, enumerable: false });
const kind = (name, schema) => mark(schema, "~kind", name);

const typeBuilders = {
	String: (options) => kind("String", { type: "string", ...options }),
	Number: (options) => kind("Number", { type: "number", ...options }),
	Integer: (options) => kind("Integer", { type: "integer", ...options }),
	Boolean: (options) => kind("Boolean", { type: "boolean", ...options }),
	Null: (options) => kind("Null", { type: "null", ...options }),
	Any: (options) => kind("Any", { ...options }),
	Unknown: (options) => kind("Unknown", { ...options }),
	Literal: (value, options) => kind("Literal", { type: typeof value, const: value, ...options }),
	Array: (items, options) => kind("Array", { type: "array", items, ...options }),
	Union: (anyOf, options) => kind("Union", { anyOf, ...options }),
	Unsafe: (schema) => ({ ...schema }),
	Optional: (schema) => {
		const copy = Object.defineProperties({}, Object.getOwnPropertyDescriptors(schema));
		return mark(copy, OPTIONAL, true);
	},
	Object: (properties, options) => {
		const required = Object.keys(properties).filter((name) => !properties[name][OPTIONAL]);
		return kind("Object", { type: "object", ...(required.length > 0 && { required }), properties, ...options });
	},
};

function lazyModule(own, files, loadFile, loadReal) {
	let real;
	const whole = () => (real ??= loadReal());
	const read = (key) => {
		if (key === "__esModule") return true;
		if (typeof key === "symbol" || key === "then") return undefined;
		if (Object.hasOwn(own, key)) return own[key];
		if (Object.hasOwn(files, key)) {
			const value = loadFile(files[key])?.[key];
			if (value !== undefined) return value;
		}
		return whole()[key];
	};
	return new Proxy({}, {
		get: (_target, key) => read(key),
		has: (_target, key) => Object.hasOwn(own, key) || Object.hasOwn(files, key) || key in whole(),
		ownKeys: () => [...new Set([...Reflect.ownKeys(whole()).filter((key) => typeof key === "string"), ...Object.keys(own)])],
		getOwnPropertyDescriptor: (_target, key) => ({ value: read(key), writable: true, enumerable: true, configurable: true }),
	});
}

function withDefault(value) {
	if (value === null || (typeof value !== "object" && typeof value !== "function") || value.__esModule) return value;
	return new Proxy(value, {
		get: (target, key) => (key === "default" && !("default" in target) ? target : target[key]),
	});
}

function openNamespace(namespace) {
	const fallback = namespace["module.exports"] ?? namespace.default;
	if (fallback === null || (typeof fallback !== "object" && typeof fallback !== "function")) return namespace;
	return new Proxy({}, {
		get: (_target, key) => (key in namespace ? namespace[key] : key === "then" ? undefined : fallback[key]),
		has: (_target, key) => key in namespace || key in fallback,
		ownKeys: () => [...new Set([...Object.keys(namespace), ...Object.keys(fallback)])],
		getOwnPropertyDescriptor: (_target, key) => ({ value: key in namespace ? namespace[key] : fallback[key], writable: true, enumerable: true, configurable: true }),
	});
}

const TRUNCATE = "core/tools/truncate.js";
const SESSIONS = "core/session-manager.js";
const THEME = "modes/interactive/theme/theme.js";
const KEY_HINTS = "modes/interactive/components/keybinding-hints.js";
const AGENT_FILES = {
	DEFAULT_MAX_BYTES: TRUNCATE, DEFAULT_MAX_LINES: TRUNCATE, formatSize: TRUNCATE, truncateHead: TRUNCATE, truncateTail: TRUNCATE, truncateLine: TRUNCATE,
	withFileMutationQueue: "core/tools/file-mutation-queue.js",
	createReadToolDefinition: "core/tools/read.js", createWriteToolDefinition: "core/tools/write.js", createEditToolDefinition: "core/tools/edit.js",
	createBashToolDefinition: "core/tools/bash.js", createGrepToolDefinition: "core/tools/grep.js", createFindToolDefinition: "core/tools/find.js", createLsToolDefinition: "core/tools/ls.js",
	SessionManager: SESSIONS, buildContextEntries: SESSIONS, buildSessionContext: SESSIONS, parseSessionEntries: SESSIONS,
	Theme: THEME, initTheme: THEME, getMarkdownTheme: THEME, getSelectListTheme: THEME, getSettingsListTheme: THEME, highlightCode: THEME, getLanguageFromPath: THEME,
	DynamicBorder: "modes/interactive/components/dynamic-border.js", BorderedLoader: "modes/interactive/components/bordered-loader.js",
	keyHint: KEY_HINTS, keyText: KEY_HINTS, rawKeyHint: KEY_HINTS, truncateToVisualLines: "modes/interactive/components/visual-truncate.js",
	parseFrontmatter: "utils/frontmatter.js", stripFrontmatter: "utils/frontmatter.js",
};
const TRANSCRIPT = "utils/transcript.js";
const TEXT = "utils/text.js";
const AI_FILES = {
	getCurrentSystemPrompt: TRANSCRIPT, getCurrentSystemMessage: TRANSCRIPT, getCurrentTools: TRANSCRIPT, getInitialSystemMessage: TRANSCRIPT,
	createAssistantMessageEventStream: "utils/event-stream.js", envApiKeyAuth: "auth/helpers.js", formatUserAgent: "utils/identity.js",
	contentText: TEXT, getSystemMessageText: TEXT, renderSystemMessageUpdate: TEXT, validateToolArguments: "utils/validation.js",
};
const RESULT_GUARDS = { isBashToolResult: "bash", isPowerShellToolResult: "powershell", isReadToolResult: "read", isEditToolResult: "edit", isWriteToolResult: "write", isGrepToolResult: "grep", isFindToolResult: "find", isLsToolResult: "ls" };

export class Modules {
	constructor({ piFolder, agentDir, cacheFolder }) {
		this.piFolder = piFolder;
		this.cacheFolder = cacheFolder;
		this.aiFolder = join(dirname(piFolder), "pi-ai", "dist");
		this.loaded = new Map();
		this.files = new Set([join(piFolder, "package.json")]);
		this.piRequire = createRequire(join(piFolder, "package.json"));
		this.piIndex = pathToFileURL(join(piFolder, "dist", "index.js")).href;
		this.piHome = pathToFileURL(dirname(dirname(piFolder))).href;
		this.version = JSON.parse(readFileSync(join(piFolder, "package.json"), "utf8")).version;
		this.virtual = this.standIns(agentDir);
		module.registerHooks({ resolve: (specifier, context, next) => this.resolveNative(specifier, context, next) });
	}

	standIns(agentDir) {
		const inPi = (file) => this.piRequire(join(this.piFolder, "dist", file));
		const inAi = (file) => (existsSync(join(this.aiFolder, file)) ? this.aiFile(file) : undefined);
		const real = (specifier) => () => this.piRequire(this.nativePath(specifier));
		const types = lazyModule(typeBuilders, {}, undefined, () => real("typebox")().Type);
		const guards = Object.fromEntries(Object.entries(RESULT_GUARDS).map(([name, tool]) => [name, (event) => event.toolName === tool]));
		const agent = lazyModule({
			CONFIG_DIR_NAME: ".pi", VERSION: this.version, getAgentDir: () => agentDir, getPackageDir: () => this.piFolder,
			defineTool: (tool) => tool, isToolCallEventType: (name, event) => event.toolName === name, ...guards,
		}, AGENT_FILES, inPi, () => this.piRequire(this.piFolder));
		const stringEnum = (values, options) => types.Unsafe({ type: "string", enum: values, ...(options?.description && { description: options.description }), ...(options?.default && { default: options.default }) });
		const ai = lazyModule({ Type: types, StringEnum: stringEnum }, AI_FILES, inAi, () => inPi("core/extensions/pi-ai-extension-view.js"));
		const typebox = lazyModule({ Type: types, default: types }, {}, undefined, real("typebox"));
		const tui = lazyModule({}, {}, undefined, real("@earendil-works/pi-tui"));
		return new Map([["pi-coding-agent", agent], ["pi-ai", ai], ["pi-ai/compat", ai], ["pi-tui", tui], ["typebox", typebox]]);
	}

	nativePath(specifier) {
		return fileURLToPath(import.meta.resolve(this.from(specifier, join(this.piFolder, "dist", "index.js"))));
	}

	from(specifier, parent) {
		return FROM + encodeURIComponent(JSON.stringify([specifier, pathToFileURL(parent).href]));
	}

	resolveNative(specifier, context, next) {
		if (specifier.startsWith(FROM)) {
			const [wanted, parentURL] = JSON.parse(decodeURIComponent(specifier.slice(FROM.length)));
			return this.resolveNative(wanted, { ...context, parentURL }, next);
		}
		const shared = this.sharedName(specifier);
		if (shared === undefined || context.parentURL?.startsWith(this.piHome)) return next(specifier, context);
		return next(shared.startsWith("typebox") ? shared : `@earendil-works/${shared}`, { ...context, parentURL: this.piIndex });
	}

	sharedName(specifier) {
		const [, , name] = /^(@earendil-works|@mariozechner)\/(pi-.+)$/.exec(specifier) ?? [];
		if (name) return name;
		const [, box] = /^(?:@sinclair\/)?(typebox(?:\/.+)?)$/.exec(specifier) ?? [];
		return box;
	}

	ownPath(specifier, parent) {
		const path = specifier.startsWith("file:") ? fileURLToPath(specifier) : resolve(dirname(parent), specifier);
		const suffix = extname(path);
		const typed = TYPE_SCRIPT[suffix] ? path.slice(0, -suffix.length) + TYPE_SCRIPT[suffix] : path;
		const candidates = [path, typed, ...OWN_SUFFIXES.map((end) => path + end), ...OWN_SUFFIXES.map((end) => join(path, `index${end}`))];
		const found = candidates.find(isFile);
		if (!found) throw new Error(`Cannot find "${specifier}" imported by ${parent}`);
		return found;
	}

	async import(specifier, parent, chain) {
		const shared = this.sharedName(specifier);
		if (shared && this.virtual.has(shared)) return this.virtual.get(shared);
		if (isBuiltin(specifier)) return withDefault(process.getBuiltinModule(specifier));
		if (/^(\.{0,2}\/|\.{1,2}$|file:)/.test(specifier) || resolve(specifier) === specifier) {
			return this.load(this.ownPath(specifier, parent), chain);
		}
		const target = this.from(specifier, parent);
		const url = import.meta.resolve(target);
		if (url.startsWith("file:") && [".ts", ".mts", ".cts"].includes(extname(fileURLToPath(url)))) return this.load(fileURLToPath(url), chain);
		return openNamespace(await import(target));
	}

	load(path, chain = []) {
		const file = realpathSync(path);
		const known = this.loaded.get(file);
		if (known) return chain.includes(file) ? known.module.exports : known.done;
		const entry = { module: { exports: {} }, done: undefined };
		this.loaded.set(file, entry);
		this.files.add(file);
		entry.done = this.run(file, entry.module, [...chain, file]);
		return entry.done;
	}

	async run(file, target, chain) {
		if (extname(file) === ".json") {
			target.exports = withDefault(JSON.parse(readFileSync(file, "utf8")));
			return target.exports;
		}
		const main = vm.runInThisContext(`${WRAPPER}${this.converted(file)}\n})`, { filename: file });
		const native = createRequire(file);
		const requireHere = Object.assign((specifier) => {
			const shared = this.sharedName(specifier);
			return shared && this.virtual.has(shared) ? this.virtual.get(shared) : native(specifier);
		}, { resolve: native.resolve, cache: native.cache });
		const importHere = (specifier) => this.import(String(specifier), file, chain);
		const resolveHere = (specifier) => (specifier.startsWith(".") ? pathToFileURL(this.ownPath(specifier, file)).href : import.meta.resolve(this.from(specifier, file)));
		await main(target.exports, requireHere, target, file, dirname(file), importHere, resolveHere);
		return target.exports;
	}

	converted(file) {
		const stat = statSync(file, { bigint: true });
		const stamp = `//${stat.size} ${stat.mtimeNs} ${this.version}\n`;
		const cached = join(this.cacheFolder, `${createHash("sha256").update(file).digest("hex").slice(0, 32)}.js`);
		if (isFile(cached)) {
			const text = readFileSync(cached, "utf8");
			if (text.startsWith(stamp)) return text.slice(stamp.length);
		}
		const code = this.convert(file, readFileSync(file, "utf8"));
		mkdirSync(this.cacheFolder, { recursive: true, mode: 0o700 });
		const draft = `${cached}.${process.pid}`;
		try {
			writeFileSync(draft, stamp + code, { mode: 0o600 });
			renameSync(draft, cached);
		} catch (cause) {
			rmSync(draft, { force: true });
			console.error(`The converted extension could not be saved: ${cause.message}`);
		}
		return code;
	}

	convert(file, source) {
		this.transform ??= this.findConverter();
		const result = this.transform({ source, filename: file, ts: /\.[mc]?tsx?$/.test(file), jsx: /x$/.test(extname(file)), async: true, babel: {} });
		if (result.error) throw new SyntaxError(result.error.message.split("\n")[0]);
		return result.code;
	}

	findConverter() {
		const converter = join(dirname(dirname(this.piRequire.resolve("jiti"))), "dist", "babel.cjs");
		if (!isFile(converter)) throw new Error(`The TypeScript converter of pi ${this.version} is not at ${converter}`);
		return this.piRequire(converter);
	}

	takeFiles(entry, others) {
		const files = [...this.files, ...others];
		let folder = dirname(entry);
		for (let step = 0; step < PARENTS_MAX && dirname(folder) !== folder; step += 1) {
			if (isFile(join(folder, "package.json"))) {
				files.push(join(folder, "package.json"));
				break;
			}
			folder = dirname(folder);
		}
		this.files = new Set([join(this.piFolder, "package.json")]);
		return files.map((path) => {
			const stat = statSync(path, { bigint: true, throwIfNoEntry: false });
			return { path, size: Number(stat?.size ?? 0), modified: String(stat?.mtimeNs ?? "") };
		});
	}

	aiFile(name) {
		return this.piRequire(join(this.aiFolder, name));
	}

	piFile(name) {
		return this.piRequire(join(this.piFolder, "dist", name));
	}

	tuiFile(name) {
		return this.piRequire(join(dirname(this.nativePath("@earendil-works/pi-tui")), name));
	}

	validate(tool, toolArguments) {
		return this.virtual.get("pi-ai").validateToolArguments(tool, { type: "toolCall", id: "", name: tool.name, arguments: toolArguments });
	}
}
