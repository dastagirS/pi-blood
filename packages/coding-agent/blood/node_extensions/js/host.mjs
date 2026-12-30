import { Modules, findPi } from "./modules.mjs";
import { Providers } from "./providers.mjs";
import { Screens } from "./screens.mjs";
import { ask, askNow, listen, PROTOCOL, send, sendDirect, tell } from "./wire.mjs";

console.log = console.info = console.debug = console.error;

const extensions = [];
const running = new Map();
const changed = new Set();
const bus = new Map();
const flagDefaults = new Map();
const READ_AHEAD_MAX = 64;
const session = { id: "", entries: [], places: [], leaf: "" };
const ahead = new Map();
const screens = new Screens({ getModules: () => modules, getState: () => state });
let lastPosition = -1;
const SENT_EVENTS = new Set(["session_start", "session_shutdown", "session_tree", "session_compact", "before_agent_start", "agent_start", "agent_end", "turn_start", "turn_end", "tool_call", "tool_result", "context", "context_with_system"]);
let modules;
let providers;
let state = {};
let givenFlags = {};
let cwd = process.cwd();

const messageOf = (cause) => (cause instanceof Error ? cause.message : String(cause));
const isOffered = (tool) => tool.exposure !== "hidden";

function describeTool(tool) {
	return {
		name: tool.name, label: tool.label ?? tool.name, description: tool.description ?? "", parameters: tool.parameters, sampling: tool.constrainedSampling,
		snippet: tool.promptSnippet ?? "", guidelines: tool.promptGuidelines ?? [], offered: isOffered(tool), active: tool.defaultActive !== false,
		readOnly: tool.annotations?.readOnlyHint === true, destructive: tool.annotations?.destructiveHint === true,
	};
}

function describe(extension) {
	return {
		path: extension.path, error: extension.error, files: extension.files,
		tools: [...extension.tools.values()].map(describeTool),
		commands: [...extension.commands].map(([name, command]) => ({ name, description: command.description ?? "" })),
		flags: [...extension.flags].map(([name, flag]) => ({ name, description: flag.description ?? `Registered by ${extension.path}`, takesValue: flag.type === "string" })),
		events: [...extension.handlers.keys()], missing: [...extension.missing],
		providers: extension.providers, environment: providers.variables(),
	};
}

function flushChanges() {
	for (const extension of [...changed]) {
		changed.delete(extension);
		sendDirect({ type: "tell", extension: extension.index, name: "registered", params: describe(extension) });
	}
}

async function noteProviders(extension) {
	try {
		extension.providers = await providers.describe(extension.index);
		changed.add(extension);
		flushChanges();
	} catch (cause) {
		tell(extension.index, "error", { event: "registerProvider", message: messageOf(cause) });
	}
}

function reportMissing(extension, name) {
	if (extension.missing.has(name)) return;
	extension.missing.add(name);
	if (extension.isLoaded) tell(extension.index, "missing", { name });
}

function dialog(extension, name, params, options, fallback) {
	if (options?.signal?.aborted) return Promise.resolve(fallback);
	const { id, answer } = ask(extension.index, name, params);
	if (!options?.signal && !options?.timeout) return answer.then((value) => value ?? fallback);
	return new Promise((resolve, reject) => {
		let timer;
		const settle = (finish, value) => {
			clearTimeout(timer);
			options.signal?.removeEventListener("abort", dismiss);
			finish(value);
		};
		const dismiss = () => {
			tell(extension.index, "dismiss", { ask: id });
			settle(resolve, fallback);
		};
		options.signal?.addEventListener("abort", dismiss, { once: true });
		if (options.timeout > 0) timer = setTimeout(dismiss, options.timeout);
		answer.then((value) => settle(resolve, value ?? fallback), (cause) => settle(reject, cause));
	});
}

function createUi(extension) {
	const say = (name, params) => tell(extension.index, name, params);
	const own = {
		get theme() { return screens.uiTheme(); },
		select: (title, options, settings) => dialog(extension, "select", { title, options }, settings, undefined),
		confirm: (title, message, settings) => dialog(extension, "confirm", { title, message }, settings, false),
		input: (title, placeholder, settings) => dialog(extension, "input", { title, placeholder: placeholder ?? "" }, settings, undefined),
		editor: (title, prefill) => dialog(extension, "editor", { title, value: prefill ?? "" }, undefined, undefined),
		notify: (message, type) => say("notify", { message: String(message), kind: type ?? "info" }),
		setStatus: (key, text) => say("status", { key, text: text ?? "" }),
		setWorkingMessage: (message) => say("working", { message: message ?? "" }),
		setEditorText: (text) => say("editorText", { text }),
		getEditorText: () => askNow(extension.index, "editorText"),
		getAllThemes: () => [],
		getTheme: () => undefined,
		setTheme: () => ({ success: false, error: "Extensions cannot change the theme in this app" }),
		getToolsExpanded: () => false,
		getEditorComponent: () => undefined,
		custom: (factory, options) => screens.custom(extension, factory, options),
		setWidget: (key, content, options) => screens.setWidget(extension, key, content, options),
	};
	return new Proxy(own, {
		get: (target, name) => {
			if (typeof name === "symbol" || name === "then" || Object.hasOwn(target, name)) return target[name];
			return (...values) => {
				if (values.some((value) => value !== undefined && typeof value !== "string")) reportMissing(extension, `ui.${name}`);
				return () => {};
			};
		},
	});
}

function readMessage(extension, place, position) {
	const isNext = position === lastPosition + 1 && session.places[position] === place;
	lastPosition = position ?? lastPosition;
	if (ahead.has(place)) {
		const value = ahead.get(place);
		ahead.delete(place);
		return value;
	}
	const places = isNext ? session.places.slice(position, position + READ_AHEAD_MAX) : [place];
	const values = askNow(extension.index, "messages", { places });
	ahead.clear();
	for (let index = 1; index < values.length; index += 1) ahead.set(places[index], values[index]);
	return values[0];
}

function openEntry(extension, { lazy = [], place, ...entry }, position) {
	for (const name of lazy) {
		let kept;
		Object.defineProperty(entry, name, {
			enumerable: true,
			configurable: true,
			get: () => {
				const known = kept?.deref();
				if (known !== undefined) return known;
				const value = readMessage(extension, place, position);
				if (typeof value === "object" && value !== null) kept = new WeakRef(value);
				return value;
			},
		});
	}
	return entry;
}

function readSession(extension) {
	const news = askNow(extension.index, "session", { session: session.id, known: session.entries.length });
	if (news.reset) {
		session.entries = [];
		session.places = [];
		ahead.clear();
		lastPosition = -1;
	}
	for (const entry of news.entries) {
		session.entries.push(openEntry(extension, entry, session.places.length));
		if (entry.lazy) session.places.push(entry.place);
	}
	session.id = news.session;
	session.leaf = news.leaf;
	return session;
}

function branchOf({ entries, leaf }, from) {
	const byId = new Map(entries.map((entry) => [entry.id, entry]));
	const branch = [];
	let entry = byId.get(from ?? leaf);
	while (entry && branch.length < entries.length) {
		branch.push(entry);
		entry = byId.get(entry.parentId);
	}
	return branch.reverse();
}

function createSessionManager(extension) {
	const getBranch = (id) => branchOf(readSession(extension), id);
	const getEntries = () => [...readSession(extension).entries];
	const getLeafId = () => readSession(extension).leaf || null;
	return {
		getCwd: () => cwd,
		getSessionId: () => state.sessionId,
		getSessionDir: () => state.sessionDir,
		getSessionFile: () => state.sessionFile || undefined,
		getSessionName: () => state.sessionName || undefined,
		getLeafId,
		getLeafEntry: () => getBranch().at(-1),
		getEntry: (id) => getEntries().find((entry) => entry.id === id),
		getEntries,
		getBranch,
		getLabel: (id) => getEntries().findLast((entry) => entry.type === "label" && entry.targetId === id)?.label,
		getHeader: () => ({ type: "session", version: 3, id: state.sessionId, timestamp: new Date(state.createdAt ?? 0).toISOString(), cwd }),
		buildContextEntries: () => modules.piFile("core/session-manager.js").buildContextEntries(getEntries(), getLeafId()),
		getTree: () => {
			const nodes = new Map(getEntries().map((entry) => [entry.id, { entry, children: [] }]));
			const roots = [];
			for (const node of nodes.values()) (nodes.get(node.entry.parentId)?.children ?? roots).push(node);
			return roots;
		},
	};
}

function refuse(extension, name) {
	return () => {
		reportMissing(extension, name);
		throw new Error(`${name} does not work in this app yet`);
	};
}

function createContext(extension, signal) {
	return {
		ui: extension.ui, cwd, sessionManager: extension.sessionManager, signal,
		get mode() { return state.mode ?? "tui"; },
		get hasUI() { return state.mode !== "print" && state.mode !== "json"; },
		get model() { return state.model; },
		get thinkingLevel() { return state.thinkingLevel; },
		get modelRegistry() { return refuse(extension, "ctx.modelRegistry")(); },
		scopedModels: [],
		isIdle: () => state.idle !== false,
		isProjectTrusted: () => state.trusted === true,
		hasPendingMessages: () => state.pending === true,
		abort: () => tell(extension.index, "abort", {}),
		shutdown: () => tell(extension.index, "shutdown", {}),
		getContextUsage: () => askNow(extension.index, "contextUsage") ?? undefined,
		getSystemPrompt: () => askNow(extension.index, "systemPrompt"),
		compact: refuse(extension, "ctx.compact"),
		tools: [],
		executeTool: refuse(extension, "ctx.executeTool"),
		waitForIdle: () => ask(extension.index, "waitForIdle").answer,
		reload: async () => tell(extension.index, "reload", {}),
		newSession: refuse(extension, "ctx.newSession"),
		fork: refuse(extension, "ctx.fork"),
		navigateTree: refuse(extension, "ctx.navigateTree"),
		switchSession: refuse(extension, "ctx.switchSession"),
	};
}

function textOf(content) {
	if (typeof content === "string") return content;
	return content.filter((part) => part.type === "text").map((part) => part.text).join("\n");
}

function createApi(extension) {
	const act = (run) => (...values) => {
		if (!extension.isLoaded) throw new Error("Extension runtime not initialized. Action methods cannot be called during extension loading.");
		return run(...values);
	};
	const ignored = (name) => () => reportMissing(extension, name);
	const own = {
		on(event, handler) {
			const list = extension.handlers.get(event) ?? [];
			extension.handlers.set(event, [...list, handler]);
			if (!SENT_EVENTS.has(event)) reportMissing(extension, `the event ${event}`);
			if (event === "context") reportMissing(extension, "reading or changing the conversation in the event context");
			if (extension.isLoaded) changed.add(extension);
			return () => extension.handlers.set(event, extension.handlers.get(event).filter((other) => other !== handler));
		},
		registerTool(tool) {
			if (typeof tool.parameters !== "object" || tool.parameters === null || Array.isArray(tool.parameters)) {
				throw new Error(`Tool "${tool.name}" registered by extension "${extension.path}" must define an object parameter schema.`);
			}
			extension.tools.set(tool.name, tool);
			if (extension.isLoaded) changed.add(extension);
		},
		registerCommand(name, command) {
			if (typeof name !== "string" || !name) throw new Error(`Command registered by extension "${extension.path}" must have a non-empty string name.`);
			if (typeof command?.handler !== "function") throw new Error(`Command "/${name}" registered by extension "${extension.path}" must define handler().`);
			extension.commands.set(name, command);
			if (extension.isLoaded) changed.add(extension);
		},
		registerProvider(provider, config) {
			providers.register(extension.index, provider, config);
			if (extension.isLoaded) void noteProviders(extension);
		},
		unregisterProvider(id) {
			providers.unregister(extension.index, id);
			if (extension.isLoaded) void noteProviders(extension);
		},
		registerFlag(name, options) {
			if (options.default !== undefined && typeof options.default !== options.type) {
				throw new Error(`Invalid default for flag "${name}": expected ${options.type}, got ${typeof options.default}`);
			}
			extension.flags.set(name, options);
			if (options.default !== undefined && !flagDefaults.has(name)) flagDefaults.set(name, options.default);
		},
		getFlag(name) {
			const flag = extension.flags.get(name);
			if (!flag) return undefined;
			const given = extension.isLoaded && Object.hasOwn(givenFlags, name) ? givenFlags[name] : undefined;
			if (given !== undefined && flag.type === "boolean") return true;
			return typeof given === "string" ? given : flagDefaults.get(name);
		},
		sendMessage: act((message, options) => tell(extension.index, "sendMessage", {
			customType: message.customType, text: textOf(message.content), display: message.display !== false, details: message.details, triggerTurn: options?.triggerTurn === true,
		})),
		sendUserMessage: act((content) => tell(extension.index, "sendUserMessage", { text: textOf(content) })),
		appendEntry: act((customType, data) => { askNow(extension.index, "appendEntry", { customType, data: data ?? null }); }),
		getSessionName: act(() => state.sessionName || undefined),
		getActiveTools: act(() => askNow(extension.index, "activeTools")),
		setActiveTools: act((names) => { askNow(extension.index, "setActiveTools", { names }); }),
		getAllTools: act(() => askNow(extension.index, "allTools")),
		getCommands: act(() => askNow(extension.index, "commands")),
		getThinkingLevel: act(() => state.thinkingLevel),
		getMcpServers: () => [],
		getPendingNamespaces: () => [],
		exec: (command, values, options) => modules.piFile("core/exec.js").execCommand(command, values, options?.cwd ?? cwd, options),
		events: {
			emit: (channel, data) => {
				for (const handler of bus.get(channel) ?? []) Promise.resolve().then(() => handler(data)).catch((cause) => tell(extension.index, "error", { event: `events:${channel}`, message: messageOf(cause) }));
			},
			on: (channel, handler) => {
				bus.set(channel, [...(bus.get(channel) ?? []), handler]);
				return () => bus.set(channel, bus.get(channel).filter((other) => other !== handler));
			},
		},
	};
	return new Proxy(own, {
		get: (target, name) => (typeof name === "symbol" || name === "then" || Object.hasOwn(target, name) ? target[name] : ignored(`pi.${name}`)),
	});
}

async function loadExtension({ path, index }) {
	const extension = { path, index, error: "", files: [], tools: new Map(), commands: new Map(), handlers: new Map(), flags: new Map(), missing: new Set(), providers: [], isLoaded: false };
	extension.ui = createUi(extension);
	extension.sessionManager = createSessionManager(extension);
	extensions.push(extension);
	tell(index, "loading", {});
	try {
		const factory = (await modules.load(path)).default;
		if (typeof factory !== "function") throw new Error(`Extension does not export a valid factory function: ${path}`);
		await factory(createApi(extension));
		extension.providers = await providers.describe(index);
	} catch (cause) {
		extension.error = messageOf(cause) || "unknown error";
		for (const part of [extension.tools, extension.commands, extension.handlers, extension.flags]) part.clear();
	}
	extension.files = modules.takeFiles(path, extension.providers.length > 0 ? providers.files() : []);
	extension.isLoaded = true;
	return extension;
}

function* handlersOf(type) {
	for (const extension of extensions) for (const handler of [...(extension.handlers.get(type) ?? [])]) yield { extension, handler };
}

const SECTION_NAME = /^[a-z][a-z0-9_-]*$/;
const RESULT_FIELDS = ["content", "details", "isError"];

async function emitToolCall(event, signal) {
	for (const { extension, handler } of handlersOf("tool_call")) {
		const result = await handler(event, createContext(extension, signal));
		if (result?.block) return { block: true, reason: result.reason ?? "", input: event.input };
	}
	return { block: false, input: event.input };
}

async function emitContext(signal) {
	const sections = {};
	const errors = [];
	const added = [];
	for (const type of ["context", "context_with_system"]) {
		for (const { extension, handler } of handlersOf(type)) {
			const messages = type === "context" ? [] : [{ role: "system", content: "", timestamp: 0 }];
			const known = messages.length;
			let returned = messages;
			try {
				returned = (await handler({ type, messages }, createContext(extension, signal)))?.messages ?? messages;
			} catch (cause) {
				errors.push({ extension: extension.index, message: messageOf(cause) });
			}
			if (returned.length < known) reportMissing(extension, `replacing the messages in the event ${type}`);
			for (const message of returned.slice(known)) {
				const text = textOf(message.content);
				if (text) added.push(text);
				if (message.role === "system") Object.assign(sections, message.sections);
			}
		}
	}
	return { system: [...added, ...Object.values(sections).filter((text) => text !== null)].join("\n\n"), errors };
}

async function emitBeforeStart(event, signal) {
	const options = { cwd, skills: [], sections: { ...event.sections }, contextFiles: [] };
	const errors = [];
	const messages = [];
	let systemPrompt = event.systemPrompt;
	const full = { ...event, systemPromptOptions: options };
	Object.defineProperty(full, "systemPrompt", { get: () => systemPrompt ?? askNow(0, "systemPrompt"), enumerable: true });
	for (const { extension, handler } of handlersOf("before_agent_start")) {
		let result;
		try {
			result = await handler(full, createContext(extension, signal));
		} catch (cause) {
			errors.push({ extension: extension.index, message: messageOf(cause) });
		}
		for (const name of Object.keys(options.sections)) {
			if (SECTION_NAME.test(name) && name !== "preamble") continue;
			errors.push({ extension: extension.index, message: `Invalid system prompt section name: ${name}` });
			delete options.sections[name];
		}
		if (result?.message) messages.push({ customType: result.message.customType, text: textOf(result.message.content), display: result.message.display !== false, details: result.message.details });
		if (result?.systemPrompt !== undefined) systemPrompt = result.systemPrompt;
	}
	return { errors, messages, systemPrompt, sections: Object.fromEntries(Object.entries(options.sections).filter(([, text]) => text).map(([name, text]) => [name, String(text)])) };
}

async function emitPlain(event, signal) {
	const errors = [];
	for (const { extension, handler } of handlersOf(event.type)) {
		try {
			const result = await handler(event, createContext(extension, signal));
			if (event.type !== "tool_result" || !result) continue;
			for (const name of RESULT_FIELDS) if (result[name] !== undefined) event[name] = result[name];
		} catch (cause) {
			errors.push({ extension: extension.index, message: messageOf(cause) });
		}
	}
	return event.type === "tool_result" ? { content: event.content, details: event.details, isError: event.isError === true, errors } : { errors };
}

function runMessages() {
	const messages = branchOf(readSession(extensions[0])).filter((entry) => entry.type === "message").map((entry) => entry.message);
	return messages.slice(messages.findLastIndex((message) => message.role === "user"));
}

const calls = {
	event({ event }, signal) {
		if (event.type === "agent_end") Object.defineProperty(event, "messages", { get: runMessages, enumerable: true });
		if (event.type === "tool_call") return emitToolCall(event, signal);
		if (event.type === "context") return emitContext(signal);
		if (event.type === "before_agent_start") return emitBeforeStart(event, signal);
		return emitPlain(event.lazy ? openEntry(extensions[0], event) : event, signal);
	},
	async tool({ extension: index, name, callId, input }, signal, id) {
		const extension = extensions.find((one) => one.index === index);
		const tool = extension?.tools.get(name);
		if (!tool) throw new Error(`Tool ${name} not found`);
		const prepared = tool.prepareArguments ? tool.prepareArguments(input) : input;
		const checked = modules.validate(tool, prepared);
		const onUpdate = (partial) => send({ type: "progress", id, text: textOf(partial.content ?? []) });
		const result = await tool.execute(callId, checked, signal, onUpdate, createContext(extension, signal));
		return { content: result.content ?? [], isError: result.isError === true };
	},
	async model(params, signal, id) {
		await providers.stream(params, signal, (event) => send({ type: "progress", id, text: JSON.stringify(event) }));
		return {};
	},
	async command({ extension: index, name, input }, signal) {
		const extension = extensions.find((one) => one.index === index);
		const command = extension?.commands.get(name);
		if (!command) throw new Error(`Command /${name} not found`);
		try {
			await command.handler(input, createContext(extension, signal));
		} catch (cause) {
			if (!screens.hasShown(cause)) throw cause;
		}
		return {};
	},
};

function updateState(news) {
	const previous = state;
	state = { ...state, ...news };
	screens.updateState(previous);
}

async function start(message) {
	try {
		if (message.protocol !== PROTOCOL) throw new Error(`The app speaks protocol ${message.protocol}, the extension host ${PROTOCOL}`);
		cwd = message.cwd;
		givenFlags = message.flags ?? {};
		process.env.PI_CODING_AGENT_DIR = message.agentDir;
		updateState(message.state);
		modules = new Modules({ piFolder: findPi(message.agentDir), agentDir: message.agentDir, cacheFolder: message.cacheFolder });
		providers = new Providers(modules, message.agentDir);
		const loaded = [];
		for (const entry of message.extensions) loaded.push(describe(await loadExtension(entry)));
		changed.clear();
		send({ type: "ready", protocol: PROTOCOL, piVersion: modules.version, extensions: loaded });
	} catch (cause) {
		send({ type: "failed", protocol: PROTOCOL, error: messageOf(cause) });
	}
}

async function runCall({ id, name, params }) {
	const controller = new AbortController();
	running.set(id, controller);
	try {
		const result = await calls[name](params, controller.signal, id);
		send({ type: "result", id, result });
	} catch (cause) {
		send({ type: "result", id, error: messageOf(cause) || "unknown error" });
	} finally {
		running.delete(id);
	}
}

process.on("unhandledRejection", (cause) => {
	if (!screens.isKnown(cause)) throw cause;
	console.error("An extension did not handle the end of its window:", messageOf(cause));
});

listen((message) => {
	if (message.type === "start") void start(message);
	else if (message.type === "call") void runCall(message);
	else if (message.type === "ping") send({ type: "pong" });
	else if (message.type === "cancel") running.get(message.id)?.abort();
	else if (message.type === "state") updateState(message.state);
	else if (message.type === "screen") screens.receive(message);
}, flushChanges);
