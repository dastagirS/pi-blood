import { spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, realpathSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { pathToFileURL } from "node:url";

const [probe, piModules, countText = "300", seedText = "1"] = process.argv.slice(2);
if (!probe || !piModules) {
	console.error("usage: node ls-compare.mjs <tools probe> <pi's node_modules/@earendil-works> [folders] [seed]");
	process.exit(2);
}
const load = (path) => import(pathToFileURL(resolve(piModules, path)).href);
const { validateToolArguments } = await load("pi-ai/dist/utils/validation.js");
const { createLsToolDefinition } = await load("pi-coding-agent/dist/core/tools/ls.js");
const SHOWN = 10;
const NAME_BYTES_MAX = 200;
const OUTPUT_BYTES_MAX = 2 ** 29;

let state = Number(seedText) >>> 0;
const below = (limit) => {
	state = (Math.imul(state, 1664525) + 1013904223) >>> 0;
	return Math.floor((state / 2 ** 32) * limit);
};
const pick = (items) => items[below(items.length)];
const ASCII = [..."abcABCxyzZ0129 _-.,;!?'\"()[]{}@*&#%`^+<=>|~$"];
const LATIN = [..."àáâäãåæçèéêëìíîïñòóôöõøùúûüýÿßœÀÉÖÜÑØþðłđıšžčřğ", "e\u0301", "a\u0323\u0302"];
const OTHER = [..."αβγδωΩабвгдяЯ日本語中文字あいうアイウ한국어글אבגدجबकกข①②½№™ﬁａＡ…–—“”‘’€£¥°§¶•→←✓★😀🎉🚀🇮🇳👍🏽\u200d\u00a0\u3000"];
const name = () => {
	const pool = pick([ASCII, ASCII, [...ASCII, ...LATIN], LATIN, [...ASCII, ...OTHER], OTHER]);
	const text = Array.from({ length: 1 + below(pick([2, 4, 9])) }, () => pick(pool)).join("");
	return text === "." || text === ".." || Buffer.byteLength(text) > NAME_BYTES_MAX ? "plain" : text;
};

const root = realpathSync(mkdtempSync(join(tmpdir(), "pi-ls-compare-")));
try {
	const tool = createLsToolDefinition(root);
	const questions = [];
	for (let index = 0; index < Number(countText); index++) {
		const folder = join(root, `f${index}`);
		mkdirSync(folder);
		for (let left = pick([0, 1, 5, 20, 60, 60, 520]); left > 0; left--) {
			const path = join(folder, name());
			try {
				pick([() => writeFileSync(path, "x"), () => writeFileSync(path, "x"), () => mkdirSync(path), () => symlinkSync(pick(["none", ".", root]), path)])();
			} catch {}
		}
		const path = pick([`f${index}`, folder, `./f${index}/`, `f${index}/../f${index}`, `f${index}`, `none${index}`, `f${index}/x/y`]);
		const input = { path, ...(below(3) === 0 ? { limit: pick([0, 1, 3, 7.9, -2, 100, "12", null, 1e20]) } : {}) };
		questions.push({ name: "ls", arguments: JSON.stringify(input), cwd: root });
	}
	questions.push({ name: "ls", arguments: "{}", cwd: join(root, "f0") });
	const input = join(root, "questions");
	writeFileSync(input, questions.map((question) => JSON.stringify(question)).join("\n"));
	const run = spawnSync(resolve(probe), ["call", input], { encoding: "utf8", maxBuffer: OUTPUT_BYTES_MAX, env: { HOME: root } });
	const answers = run.stdout.split("\n").filter(Boolean).map((text) => JSON.parse(text));
	if (answers.length !== questions.length) throw new Error(`${answers.length} answers for ${questions.length} calls: ${run.stderr}`);
	const counts = { calls: questions.length, seed: Number(seedText), listed: 0, refused: 0, differs: 0 };
	for (const [index, question] of questions.entries()) {
		let wanted;
		try {
			const given = validateToolArguments(tool, { type: "toolCall", id: "c", name: "ls", arguments: JSON.parse(question.arguments) });
			const result = await tool.execute("c", given, undefined, undefined, { cwd: question.cwd });
			wanted = { output: result.content[0].text, is_error: false, details: result.details };
			counts.listed++;
		} catch (error) {
			wanted = { output: error.message, is_error: true, details: {} };
			counts.refused++;
		}
		const answer = { ...answers[index], details: answers[index].details ? JSON.parse(answers[index].details) : undefined };
		const keys = Object.keys(wanted).filter((key) => JSON.stringify(wanted[key]) !== JSON.stringify(answer[key]));
		if (keys.length === 0) continue;
		counts.differs++;
		if (counts.differs > SHOWN) continue;
		const [theirs, own] = [wanted.output.split("\n"), answer.output.split("\n")];
		const at = theirs.findIndex((line, place) => line !== own[place]);
		console.log(JSON.stringify({ index, arguments: question.arguments, keys, at, pi: theirs.slice(at, at + 4), app: own.slice(at, at + 4) }));
	}
	console.log(JSON.stringify(counts));
	process.exitCode = counts.differs > 0 ? 1 : 0;
} finally {
	rmSync(root, { recursive: true, force: true });
}
