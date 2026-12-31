import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";

const GENERATED_COUNT = 150;
const OPTIONS_MAX = 4;
const PER_TEST = 12;
const SECRET = "sk-only-for-this-run";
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


const jsonProblem = (text) => text.replace(/(models\.json error:)[^]*?(\n\nFile: )/g, "$1 <reason>$2").replace(/(Invalid settings file \S+:).*/g, "$1 <reason>");
const alike = (text, one) => [
	(all) => (one.models === "broken" || one.settings === "{ nope" ? jsonProblem(all) : all),
	(all) => (one.settings === "[]" ? all.replace(/^Warning: Invalid settings file .*\n/gm, "") : all),
	(all) => (one.args.includes("./loose") ? all.replace(/\nRequire stack:(?:\n- .*)*/g, "") : all),
	(all) => all.replaceAll("@PI@/docs", "<docs>").replaceAll("https://github.com/earendil-works/pi/blob/main/packages/coding-agent/docs", "<docs>"),
].reduce((all, change) => change(all), text);
const holdsSecret = (folder) => readdirSync(folder, { recursive: true, withFileTypes: true }).some((file) => file.isFile() && readFileSync(join(file.parentPath, file.name), "utf8").includes(SECRET));

const cases = [...new Map([...chosen, ...Array.from({ length: GENERATED_COUNT }, generated)].map((one) => [JSON.stringify(one), one])).values()];
const nameOf = ({ args, ...more }) => `${args.join(" ")}${Object.keys(more).length ? ` ${JSON.stringify(more)}` : ""}`;

export const defaults = { noScreen: true };
export const tests = Object.fromEntries(Array.from({ length: Math.ceil(cases.length / PER_TEST) }, (_, index) => [`command lines ${index * PER_TEST + 1} to ${Math.min(cases.length, (index + 1) * PER_TEST)}`, async (t) => {
	const help = alike((await t.run(["--help"])).out, { args: [] }).split("\n");
	const usual = new Set(help);
	if (index === 0) t.same("the whole help", help);
	for (const one of cases.slice(index * PER_TEST, (index + 1) * PER_TEST)) {
		const { models = "normal", settings = "{}", user, project } = one;
		const place = t.place({ files: { ...FILES, "agent/models.json": MODELS[models], "agent/settings.json": settings, ...(user && { "agent/extensions/user.ts": USER_FLAG }), ...(project && { "work/.pi/extensions/project.ts": PROJECT_FLAG }) } });
		const { code, signal, out, err } = await t.run(one.args, { place });
		const [first, second] = [out, err].map((text) => alike(text, one).split("\n"));
		const own = one.args.includes("--help") ? first.filter((line) => !usual.has(line)) : first;
		t.same(nameOf(one), { exit: code ?? signal, out: own, usualLines: first.length - own.length, err: second });
		if (t.app === "blood") t.check(`${nameOf(one)}: the key is nowhere`, (out + err).includes(SECRET) || holdsSecret(place.home) ? "it is written" : "");
	}
}]));
