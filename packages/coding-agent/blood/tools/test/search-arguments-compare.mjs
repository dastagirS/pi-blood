import { spawnSync } from "node:child_process";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { pathToFileURL } from "node:url";

const [probe, piModules, countText = "4000", seedText = "1"] = process.argv.slice(2);
if (!probe || !piModules) {
	console.error("usage: node search-arguments-compare.mjs <tools probe> <pi's node_modules/@earendil-works> [calls] [seed]");
	process.exit(2);
}
const load = (path) => import(pathToFileURL(resolve(piModules, path)).href);
const { validateToolArguments } = await load("pi-ai/dist/utils/validation.js");
const { parseToolCallArguments } = await load("pi-ai/dist/utils/json-parse.js");
const { createGrepToolDefinition } = await load("pi-coding-agent/dist/core/tools/grep.js");
const { createFindToolDefinition } = await load("pi-coding-agent/dist/core/tools/find.js");
const tools = { grep: createGrepToolDefinition("/"), find: createFindToolDefinition("/") };
const SHOWN = 25;
const OUTPUT_BYTES_MAX = 2 ** 28;

let state = Number(seedText) >>> 0;
const below = (limit) => {
	state = (Math.imul(state, 1664525) + 1013904223) >>> 0;
	return Math.floor((state / 2 ** 32) * limit);
};
const pick = (items) => items[below(items.length)];

const NUMBERS = ["0", "-0", "1", "-1", "2.7", "-2.7", "0.4", "1e3", "1E3", "1e-7", "0.000001", "1e15", "1e16", "123456789012345678", "1e20", "1e21", "1.5e300", "1e400", "-1e400", "9007199254740991", "9007199254740993", "5e-324", "100", "3.0"];
const TEXTS = ["needle", "", " ", "0x10", "0X1f", "0b101", "0o17", "010", "1e3", "Infinity", "-Infinity", "NaN", "12n", "-12n", "012n", "9007199254740993n", " 5 ", "+5", "+0x10", "5.", ".5", "1_000", "5abc", "true", "TRUE", "False", "yes", "null", "undefined", "-3", "2.9", "\u00a07\u00a0", "\ufeff8", "\u0661", "é", "😀", "a\nb", "a\\d", '"', "9007199254740993", "1e400", "--5", "e5", "0x", "0xg", ".", "-", "1,5", "\u2028", "\u00855", "\u30009", "\u007f", "<a>&"];
const text = () => JSON.stringify(pick(TEXTS));
const simple = () => pick([text, text, () => pick(NUMBERS), () => pick(["true", "false", "null"])])();
const value = () => (below(8) > 0 ? simple() : pick([() => `[${simple()}]`, () => "[]", () => "{}", () => `{"b":${simple()},"2":${simple()},"a":[${simple()},{}]}`])());
const GOOD = { pattern: text, path: text, glob: text, ignoreCase: () => pick(["true", "false"]), literal: () => pick(["true", "false"]), context: () => pick(NUMBERS), limit: () => pick(NUMBERS) };
const NAMES = [...Object.keys(GOOD), "extra", "10", "9", "Pattern"];

function argumentsText() {
	const fields = [];
	if (below(12) > 0) fields.push(`"pattern":${below(3) > 0 ? text() : value()}`);
	for (let left = below(5); left > 0; left--) {
		const name = pick(NAMES);
		fields.push(`${JSON.stringify(name)}:${GOOD[name] && below(2) > 0 ? GOOD[name]() : value()}`);
	}
	const json = `{${fields.join(pick([",", ", ", ",\n  "]))}}`;
	if (below(5) > 0) return json;
	const at = below(json.length + 1);
	return pick([
		() => json.slice(0, at),
		() => json.slice(0, at) + pick(["\\", "\\d", "\t", "\n", ",", "}", "]", '"', "x", "\\u12", "é", "\u0001", "01", "'", "//c"]) + json.slice(at),
		() => `${json}${pick([" ", "\n", "x", "{}", ","])}`,
		() => pick(["", " ", "null", "[]", "[1]", "5", '"a"', "true", "undefined", "NaN", "{"]),
		() => json.slice(0, at) + json.slice(at + 1 + below(3)),
	])();
}

const whole = (number) => Math.min(Math.floor(number), Number.MAX_SAFE_INTEGER);
function wanted(name, json) {
	const { arguments: parsed, argumentsError } = parseToolCallArguments(json);
	try {
		const given = validateToolArguments(tools[name], { type: "toolCall", id: "c", name, arguments: parsed, argumentsError });
		const limit = Math.min(Math.max(1, Math.floor(given.limit ?? (name === "grep" ? 100 : 1000))), Number.MAX_SAFE_INTEGER);
		return { error: "", pattern: given.pattern, path: given.path ?? "", glob: given.glob ?? "", ignore_case: given.ignoreCase ?? false, literal: given.literal ?? false, context: given.context && given.context > 0 ? whole(given.context) : 0, limit };
	} catch (error) {
		return { error: error.message.toWellFormed(), pattern: "", path: "", glob: "", ignore_case: false, literal: false, context: 0, limit: 0 };
	}
}

const root = mkdtempSync(join(tmpdir(), "pi-search-arguments-"));
try {
	const calls = Array.from({ length: Number(countText) }, () => ({ name: pick(["grep", "grep", "find"]), arguments: argumentsText().toWellFormed() }));
	const file = join(root, "calls");
	writeFileSync(file, calls.map((call) => JSON.stringify(call)).join("\n"));
	const run = spawnSync(resolve(probe), ["search", file], { encoding: "utf8", maxBuffer: OUTPUT_BYTES_MAX, env: { HOME: root } });
	const answers = run.stdout.split("\n").filter(Boolean).map((line) => JSON.parse(line));
	if (answers.length !== calls.length) throw new Error(`${answers.length} answers for ${calls.length} calls: ${run.stderr}`);
	const counts = { calls: calls.length, seed: Number(seedText), accepted: 0, refused: 0, differs: 0 };
	for (const [index, call] of calls.entries()) {
		const want = wanted(call.name, call.arguments);
		counts[want.error ? "refused" : "accepted"]++;
		const keys = call.name === "grep" ? Object.keys(want) : ["error", "pattern", "path", "limit"];
		if (keys.every((key) => want[key] === answers[index][key])) continue;
		counts.differs++;
		if (counts.differs <= SHOWN) console.log(JSON.stringify({ ...call, differs: keys.filter((key) => want[key] !== answers[index][key]).map((key) => ({ key, pi: want[key], app: answers[index][key] })) }));
	}
	console.log(JSON.stringify(counts));
	process.exitCode = counts.differs > 0 ? 1 : 0;
} finally {
	rmSync(root, { recursive: true, force: true });
}
