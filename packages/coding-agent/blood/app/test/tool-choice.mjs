import { mkdirSync, writeFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

const [piFolder, scratch] = process.argv.slice(2).map((path) => resolve(path));
if (!scratch) throw new Error("usage: node tool-choice.mjs <folder of the pi package> <scratch folder>");
for (const name of ["PI_CODING_AGENT_DIR", "HOME"]) {
	if (!resolve(process.env[name] ?? "/").startsWith(`${scratch}/`)) throw new Error(`${name} must be inside the scratch folder`);
}

const load = (file) => import(pathToFileURL(join(piFolder, "dist", file)).href);
const { createAgentSession, SettingsManager, SessionManager } = await load("index.js");
const { parseArgs } = await load("cli/args.js");
const GENERATED_COUNT = 2000;
const ENTRIES_MAX = 5;
const LISTS = ["--tools", "-t", "--exclude-tools", "-xt"];
const SWITCHES = ["--no-tools", "-nt", "--no-builtin-tools", "-nbt"];
const NAMES = ["read", "bash", "edit", "write", "ls", "grep", "find", "own", "idle", "mcp__one__echo", "mcp__two__get", "nope", "run_command", "list", "Read"];
const PATTERNS = ["*", "**", "r*", "*e*", "l*", "*t", "*d", "b*", "*s*", "e*t", "mcp__*", "mcp__one__*", "mcp__*__get", "*own*", "*_*", "rea*d", "a*a", "*list", "run*", ".*", "r.*", "[a-z]*"];
const ODD = ["", " ", "+", "-", "+*", "-r*", "++read", "--bash", "+ read", " read "];
const SEEN = ["read", "bash", "edit", "write", "ls", "grep", "find", "own", "idle", "mcp__one__echo", "mcp__two__get"];
let seed = 20261230;

function random(count) {
	seed = (seed + 0x6d2b79f5) | 0;
	let mixed = Math.imul(seed ^ (seed >>> 15), seed | 1);
	mixed ^= mixed + Math.imul(mixed ^ (mixed >>> 7), mixed | 61);
	return Math.floor((((mixed ^ (mixed >>> 14)) >>> 0) / 4294967296) * count);
}
const pick = (list) => list[random(list.length)];

function entry(kind) {
	if (random(12) === 0) return pick(ODD);
	if (kind === "changes") return `${pick(["+", "-"])}${pick(NAMES)}`;
	if (kind === "mixed") return random(2) ? entry("changes") : entry("plain");
	return random(3) ? pick(NAMES) : pick(PATTERNS);
}
const entries = (kind) => Array.from({ length: random(ENTRIES_MAX + 1) }, () => entry(kind));

function generated() {
	const args = [];
	for (let left = random(4); left > 0; left -= 1) {
		if (random(3) === 0) args.push(pick(SWITCHES));
		else args.push(pick(LISTS), entries(pick(["plain", "changes", "changes", "mixed"])).join(","));
	}
	return { args, setting: random(2) ? entries(pick(["plain", "changes", "mixed"])) : null };
}

const single = [...NAMES, ...PATTERNS, ...ODD, ...NAMES.flatMap((name) => [`+${name}`, `-${name}`])];
const cases = [
	{ args: [], setting: null },
	{ args: [], setting: [] },
	...SWITCHES.map((name) => ({ args: [name], setting: null })),
	...single.flatMap((value) => [{ args: ["-t", value], setting: null }, { args: ["-xt", value], setting: null }, { args: [], setting: [value] }]),
	...single.map((value) => ({ args: ["-nt", "-t", value], setting: null })),
	...Array.from({ length: GENERATED_COUNT }, generated),
];

const tool = (name, more) => ({ name, label: name, description: name, parameters: { type: "object", properties: {} }, execute: async () => ({ content: [], details: {} }), ...more });
const customTools = [tool("own"), tool("idle", { defaultActive: false }), tool("mcp__one__echo"), tool("mcp__two__get")];

async function chosen({ args, setting }) {
	const parsed = parseArgs([...args]);
	if (parsed.diagnostics.some(({ type }) => type === "error")) return "refused";
	const { session } = await createAgentSession({
		cwd: join(scratch, "work"), agentDir: process.env.PI_CODING_AGENT_DIR, customTools,
		settingsManager: SettingsManager.inMemory({ defaultTools: setting ?? undefined }), sessionManager: SessionManager.inMemory(),
		noTools: parsed.noTools ? "all" : parsed.noBuiltinTools ? "builtin" : undefined,
		tools: parsed.tools, excludeTools: parsed.excludeTools,
	});
	const active = new Set(session.getActiveToolNames());
	session.dispose();
	return SEEN.filter((name) => active.has(name)).join(" ");
}

mkdirSync(join(scratch, "work"), { recursive: true });
const lines = [];
for (const one of cases) lines.push(JSON.stringify({ args: one.args, setting: one.setting, tools: await chosen(one) }));
const unique = [...new Set(lines)];
writeFileSync(join(dirname(fileURLToPath(import.meta.url)), "tool-choice.jsonl"), `${unique.join("\n")}\n`);
console.log(`${unique.length} cases, ${unique.filter((line) => line.endsWith('"refused"}')).length} refused by parseArgs`);
