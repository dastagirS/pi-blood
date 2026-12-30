import { spawnSync } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { pathToFileURL } from "node:url";

const [probe, piModules, countText = "6000", seedText = "1"] = process.argv.slice(2);
if (!probe || !piModules) {
	console.error("usage: node edit-compare.mjs <tools probe> <pi's node_modules/@earendil-works> [files] [seed]");
	process.exit(2);
}
const load = (path) => import(pathToFileURL(resolve(piModules, path)).href);
const { validateToolArguments } = await load("pi-ai/dist/utils/validation.js");
const { createEditToolDefinition } = await load("pi-coding-agent/dist/core/tools/edit.js");
const SHOWN = 12;
const OUTPUT_BYTES_MAX = 2 ** 30;

let state = Number(seedText) >>> 0;
const below = (limit) => {
	state = (Math.imul(state, 1664525) + 1013904223) >>> 0;
	return Math.floor((state / 2 ** 32) * limit);
};
const pick = (items) => items[below(items.length)];

const WORDS = ["alpha", "beta", "x", "return", "{", "}", "if (a) {", "\u201cquoted\u201d", "it\u2019s", "a\u2014b", "a\u00a0b", "e\u0301", "\u00e9", "\ufb01n", "\uff21\uff22", "\u2460", "\u{1f600}", "\u1100\u1161\u11a8", "\uac01", "\t", "  ", "''", '"', "-", "\u3000", "\ufeff", "\u0085", "\u2028", "\u000b", "a\u0323\u0301", "\u0958", "0", ""];
const ENDS = ["\n", "\n", "\n", "\n", "\r\n", "\r"];
const line = () => Array.from({ length: below(5) }, () => pick(WORDS)).join(pick([" ", " ", ""])) + pick(["", "", "", " ", "  ", "\t"]);
function content() {
	const count = pick([1, 2, 3, 5, 8, 12, 40, 90, 200]);
	const end = pick(ENDS);
	const isMixed = below(6) === 0;
	const isNumbered = below(3) > 0;
	const lines = Array.from({ length: count }, (_, index) => (isNumbered && below(8) > 0 ? `${line()} ${index}` : line()) + (isMixed ? pick(ENDS) : end));
	const text = lines.join("");
	return (below(12) === 0 ? "\ufeff" : "") + (below(3) === 0 ? text.replace(/[\r\n]+$/, "") : text);
}

const plain = (text) => text.normalize("NFKC").replace(/[\u201c\u201d]/g, '"').replace(/\u2019/g, "'").replace(/\u2014/g, "-").replace(/\u00a0/g, " ");
function edit(text) {
	const from = below(text.length + 1);
	let old = text.slice(from, from + 1 + below(pick([4, 12, 40, 120, 400])));
	if (below(4) === 0) old = plain(old);
	if (below(4) === 0) old = old.replace(/[ \t]+(?=\r?\n|$)/g, "");
	if (below(5) === 0) old = old.replace(/\r\n?/g, "\n");
	if (below(25) === 0) old = pick(["", " ", "\n", "missing", "\u3000", "\r"]);
	const fresh = pick([() => "", () => line(), () => `${line()}${pick(ENDS)}${line()}`, () => old.replace(/a/g, "A"), () => `${old}${pick(ENDS)}${line()}`, () => `${line()}\n`, () => old])();
	return { oldText: old.toWellFormed(), newText: fresh.toWellFormed() };
}

const root = mkdtempSync(join(tmpdir(), "pi-edit-compare-"));
try {
	const tool = createEditToolDefinition(root);
	const file = join(root, "a.txt");
	const questions = Array.from({ length: Number(countText) }, () => {
		const text = content().toWellFormed();
		const edits = Array.from({ length: pick([1, 1, 1, 2, 2, 3, 5]) }, () => edit(text));
		return { arguments: JSON.stringify({ path: "a.txt", edits }), content: text };
	});
	const input = join(root, "questions");
	writeFileSync(input, questions.map((question) => JSON.stringify(question)).join("\n"));
	const run = spawnSync(resolve(probe), ["edit", input], { encoding: "utf8", maxBuffer: OUTPUT_BYTES_MAX, env: { HOME: root } });
	const answers = run.stdout.split("\n").filter(Boolean).map((text) => JSON.parse(text));
	if (answers.length !== questions.length) throw new Error(`${answers.length} answers for ${questions.length} files: ${run.stderr}`);
	const counts = { files: questions.length, seed: Number(seedText), edited: 0, refused: {}, differs: 0 };
	for (const [index, question] of questions.entries()) {
		writeFileSync(file, question.content);
		let wanted;
		try {
			const given = validateToolArguments(tool, { type: "toolCall", id: "c", name: "edit", arguments: tool.prepareArguments(JSON.parse(question.arguments)) });
			const result = await tool.execute("c", given);
			wanted = { output: result.content[0].text, is_error: false, details: result.details };
			counts.edited++;
		} catch (error) {
			wanted = { output: error.message, is_error: true, details: {} };
			const reason = error.message.replace(/\d+/g, "N").slice(0, 32);
			counts.refused[reason] = (counts.refused[reason] ?? 0) + 1;
		}
		wanted.content = readFileSync(file, "utf8");
		const answer = { ...answers[index], details: JSON.parse(answers[index].details || "{}") };
		const keys = Object.keys(wanted).filter((key) => JSON.stringify(wanted[key]) !== JSON.stringify(answer[key]));
		if (keys.length === 0) continue;
		counts.differs++;
		if (counts.differs <= SHOWN) console.log(JSON.stringify({ index, question, differs: keys.map((key) => ({ key, pi: wanted[key], app: answer[key] })) }).slice(0, 3000));
	}
	console.log(JSON.stringify(counts));
	process.exitCode = counts.differs > 0 ? 1 : 0;
} finally {
	rmSync(root, { recursive: true, force: true });
}
