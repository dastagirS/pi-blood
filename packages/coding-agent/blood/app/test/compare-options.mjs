import { spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, readdirSync, readFileSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";

const [app, piFolder] = process.argv.slice(2, 4).map((path) => resolve(path));
if (!piFolder) throw new Error("usage: node compare-options.mjs <app> <folder of the pi package> [generated cases]");
const GENERATED_COUNT = Number(process.argv[4] ?? 150);
const RUN_LIMIT_MS = 60_000;
const OPTIONS_MAX = 4;
const SHOWN_MAX = 15;
const SECRET = "sk-only-for-this-run";
const root = realpathSync(mkdtempSync(join(tmpdir(), "options-")));
const programs = [
	{ name: "pi", folder: "one", command: [process.execPath, join(piFolder, "dist/bundle/cli.js")] },
	{ name: "app", folder: "two", command: [app] },
];

const model = (id, more) => ({ id, ...more });
const provider = (models, more) => ({ baseUrl: "http://127.0.0.1:9/v1", api: "openai-completions", models, ...more });
const MODELS = {
	normal: JSON.stringify({ providers: {
		mock: provider([model("alpha", { reasoning: true }), model("beta", { contextWindow: 1500, maxTokens: 1250000, input: ["text", "image"] }), model("beta-20250101", { contextWindow: 999, maxTokens: 1000000 })], { apiKey: "k" }),
		other: provider([model("alpha"), model("org/gamma:free", { contextWindow: 200000 })], { apiKey: "k" }),
		bare: provider([model("delta")]),
	} }),
	none: "{}",
	broken: "{ nope",
};
const extension = (body) => `export default function (pi: any) {\n${body}\n}\n`;
const FILES = {
	"work/flags.ts": extension('pi.registerFlag("plan", { type: "boolean", description: "Plan first", default: false }); pi.registerFlag("level", { type: "string", description: "How much" }); pi.registerFlag("plain", { type: "boolean" });'),
	"work/clash.ts": extension('pi.registerFlag("plan", { type: "string", description: "Another plan" }); pi.registerTool({ name: "own", description: "own", parameters: { type: "object", properties: {} }, execute: async () => ({ content: [] }) });'),
	"work/tool.ts": extension('pi.registerTool({ name: "own", description: "own", parameters: { type: "object", properties: {} }, execute: async () => ({ content: [] }) });'),
	"work/throws.ts": extension('throw new Error("broken on purpose");'),
	"work/nothing.ts": "export const value = 1;\n",
	"work/wrong-default.ts": extension('pi.registerFlag("plan", { type: "boolean", default: "yes" });'),
	"work/models.ts": extension('pi.registerProvider("ext", { baseUrl: "http://127.0.0.1:9/v1", apiKey: "k", api: "openai-completions", models: [{ id: "epsilon", name: "Epsilon", reasoning: true, input: ["text"], cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 }, contextWindow: 64000, maxTokens: 8000 }] });'),
	"work/pack/package.json": '{"name":"pack","pi":{"extensions":["./src/main.ts"]}}',
	"work/pack/src/main.ts": extension('pi.registerFlag("packed", { type: "string", description: "From a package" });'),
	"work/loose/one.ts": extension(""),
	"work/skill/SKILL.md": "---\nname: skill\ndescription: A skill\n---\nText\n",
	"work/prompt.md": "Do it\n",
	"work/theme.json": "{}",
};
const USER_FLAG = extension('pi.registerFlag("user-flag", { type: "string", description: "From the user" });');
const PROJECT_FLAG = extension('pi.registerFlag("project-flag", { type: "boolean", description: "From the project" });');

const list = (...args) => ["--list-models", ...args];
const help = (...args) => ["--help", ...args];
const print = (...args) => ["-p", "hi", ...args];
const FLAG_SETS = [["--plan"], ["--level", "high"], ["--level"], ["--level=x"], ["--plan=no"], ["--foo"], ["--foo", "--bar", "x"], ["--packed", "1"], ["--user-flag", "x"], ["--project-flag"]];
const EXTENSIONS = ["./flags.ts", "./clash.ts", "./tool.ts", "./throws.ts", "./nothing.ts", "./wrong-default.ts", "./models.ts", "./pack", "./loose", "./missing.ts", "builtin:mcp", "builtin:nope", "builtin:", " ./flags.ts "];
const MODEL_OPTIONS = [["--model", "mock/alpha"], ["--model", "alpha"], ["--model", "nope"], ["--model", "mock/new:high"], ["--provider", "mock"], ["--provider", "zzz", "--model", "x"], ["--provider", "MOCK", "--model", "bet"], ["--models", "beta,nope"], ["--models", "alpha"], ["--models", "*:huge"], ["--models", "gamma:HIGH"], ["--api-key", SECRET], ["--api-key", SECRET, "--model", "bare/delta"], ["--thinking", "huge"], ["--model", "ext/epsilon"], ["--models", "ext/*"]];
const RESOURCES = [["--skill", "./skill"], ["--skill", "./none"], ["--prompt-template", "./prompt.md"], ["--prompt-template", "./none"], ["--theme", "./theme.json"], ["--theme", "./none"], ["--use-theme", "dark"], ["--use-theme"], ["-ns"], ["-np"], ["--no-themes"], ["-nc"], ["-ne"], ["--no-mcp"], ["--system-prompt", "x"], ["--append-system-prompt", "./prompt.md"], ["-a"], ["-na"], ["--offline"], ["--verbose"], ["--tui-mode", "fullscreen"], ["-nt"], ["-t", "read"], ["-t", "read,+ls"], ["-xt", "b*"]];

const chosen = [
	...["", "bet", "zzz", "mock alp", "ALPHA", "gamma/free", "o/a"].map((search) => ({ args: search ? list(search) : list() })),
	...Object.keys(MODELS).flatMap((models) => [{ args: list(), models }, { args: help(), models }, { args: print("--model", "alpha", "--foo"), models }]),
	{ args: list(), settings: "{ nope" }, { args: help(), settings: "[]" }, { args: list(), settings: '{"enabledModels":["nope","beta"]}' }, { args: list("--models", "alpha"), settings: '{"enabledModels":["nope"]}' },
	...EXTENSIONS.flatMap((path) => [{ args: list("-e", path) }, { args: help("-e", path) }]),
	...["./missing.ts", "./throws.ts", "./nothing.ts", "builtin:nope"].map((path) => ({ args: print("-e", path) })),
	...FLAG_SETS.flatMap((flags) => [{ args: help(...flags) }, { args: help("-e", "./flags.ts", ...flags) }, { args: print(...flags, "--model", "nope") }]),
	{ args: help("-e", "./flags.ts", "-e", "./clash.ts") }, { args: help("-e", "./clash.ts", "-e", "./flags.ts", "--plan") }, { args: help("-e", "./tool.ts", "-e", "./clash.ts") },
	...[[], ["-ne"], ["-ne", "-e", "./flags.ts"], ["-a"], ["-na"], ["-a", "-ne"]].flatMap((args) => [{ args: help(...args), user: true, project: true }, { args: list("--user-flag", "x", "--project-flag", ...args), user: true, project: true }]),
	...MODEL_OPTIONS.map((args) => ({ args: list(...args) })), { args: list("-e", "./models.ts", "--model", "ext/epsilon") }, { args: list("-e", "./models.ts", "--models", "ext/*") }, { args: list("eps", "-e", "./models.ts") },
	...MODEL_OPTIONS.map((args) => ({ args: print(...args, "--foo") })),
	...RESOURCES.map((args) => ({ args: list(...args) })),
];

let seed = 20261230;
function random(count) {
	seed = (seed + 0x6d2b79f5) | 0;
	let mixed = Math.imul(seed ^ (seed >>> 15), seed | 1);
	mixed ^= mixed + Math.imul(mixed ^ (mixed >>> 7), mixed | 61);
	return Math.floor((((mixed ^ (mixed >>> 14)) >>> 0) / 4294967296) * count);
}
const pick = (from) => from[random(from.length)];
function generated() {
	const options = Array.from({ length: 1 + random(OPTIONS_MAX) }, () => pick([() => pick(FLAG_SETS), () => ["-e", pick(EXTENSIONS)], () => pick(MODEL_OPTIONS), () => pick(RESOURCES)])()).flat();
	const start = pick([list, help, (...args) => print(...args, "--foo")]);
	return { args: start(...options), models: pick(["normal", "normal", "none"]), user: random(3) === 0, project: random(3) === 0 };
}

const DIFFERENCES = [
	{ name: "the text of a JSON error comes from another parser", fits: (one) => one.models === "broken" || one.settings === "{ nope", change: (text) => text.replace(/(models\.json error:)[^]*?(\n\nFile: )/g, "$1 <reason>$2").replace(/(Invalid settings file \S+:).*/g, "$1 <reason>") },
	{ name: "settings that are no object are refused here", fits: (one) => one.settings === "[]", change: (text) => text.replace(/^Warning: Invalid settings file .*\n/gm, "") },
	{ name: "a folder without an extension is reported without Node's list of modules", fits: (one) => one.args.includes("./loose"), change: (text) => text.replace(/\nRequire stack:(?:\n- .*)*/g, "") },
	{ name: "the documentation is not in a local folder", fits: () => true, change: (text) => text.replaceAll(join(piFolder, "docs"), "<docs>").replaceAll("https://github.com/earendil-works/pi/blob/main/packages/coding-agent/docs", "<docs>") },
];

function prepare(folder, { models = "normal", settings = "{}", user = false, project = false }) {
	for (const name of ["home", "agent", "work", "tmp"]) {
		rmSync(join(folder, name), { recursive: true, force: true });
		mkdirSync(join(folder, name), { recursive: true });
	}
	const files = { ...FILES, "agent/models.json": MODELS[models], "agent/settings.json": settings };
	if (user) files["agent/extensions/user.ts"] = USER_FLAG;
	if (project) files["work/.pi/extensions/project.ts"] = PROJECT_FLAG;
	for (const [name, text] of Object.entries(files)) {
		mkdirSync(dirname(join(folder, name)), { recursive: true });
		writeFileSync(join(folder, name), text);
	}
}

function holdsSecret(folder) {
	return readdirSync(folder, { recursive: true, withFileTypes: true }).some((file) => file.isFile() && readFileSync(join(file.parentPath, file.name), "utf8").includes(SECRET));
}

function run({ folder: name, command }, one) {
	const folder = join(root, name);
	prepare(folder, one);
	const env = { HOME: join(folder, "home"), PATH: `${dirname(process.execPath)}:/usr/bin:/bin`, TMPDIR: join(folder, "tmp"), LANG: "en_US.UTF-8", PI_CODING_AGENT_DIR: join(folder, "agent"), PI_OFFLINE: "1", PI_CLAUDE_CLI_COMMAND: "/nonexistent/claude", PI_PACKAGE_DIR: piFolder };
	const { status, signal, stdout, stderr } = spawnSync(command[0], [...command.slice(1), ...one.args], { cwd: join(folder, "work"), env, input: "", encoding: "utf8", timeout: RUN_LIMIT_MS });
	const texts = [stdout, stderr].map((text) => {
		let changed = text.replaceAll(folder, "<root>");
		for (const { fits, change } of DIFFERENCES) if (fits(one)) changed = change(changed);
		return changed;
	});
	return { answer: { exit: status ?? signal, stdout: texts[0], stderr: texts[1] }, leaks: holdsSecret(folder) || (stdout + stderr).includes(SECRET) };
}

const cases = [...chosen, ...Array.from({ length: GENERATED_COUNT }, generated)];
const failures = [];
let compared = 0;
try {
	for (const one of new Map(cases.map((value) => [JSON.stringify(value), value])).values()) {
		const [pi, own] = programs.map((program) => run(program, one));
		compared += 1;
		const parts = ["exit", "stdout", "stderr"].filter((part) => pi.answer[part] !== own.answer[part]);
		if (own.leaks) failures.push(`the key is in a file or in the output: ${JSON.stringify(one)}`);
		if (parts.length > 0) failures.push([JSON.stringify(one), ...parts.flatMap((part) => [`  ${part} pi:  ${JSON.stringify(pi.answer[part]).slice(-600)}`, `  ${part} app: ${JSON.stringify(own.answer[part]).slice(-600)}`])].join("\n"));
	}
} finally {
	rmSync(root, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
}
console.log(failures.slice(0, SHOWN_MAX).join("\n"));
console.log(`${compared} command lines, ${failures.length} differ. Agreed differences: ${DIFFERENCES.map(({ name }) => name).join("; ")}`);
process.exitCode = failures.length > 0 ? 1 : 0;
