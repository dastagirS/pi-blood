import { closeSync, ftruncateSync, mkdirSync, openSync, readdirSync, readFileSync, rmSync, writeFileSync, writeSync } from "node:fs";
import { join } from "node:path";
import { linesOf, reply, sessionText, system, user } from "../saved-session.mjs";
import { sleep } from "../screen.mjs";
import { typing } from "../typing.mjs";

const fakeClaude = join(import.meta.dirname, "../../claude_cli/test/fake-claude.mjs");
const frameMs = 16;
const typedKeys = 200;
const sessionTurns = 4000;
const startRounds = 15;
const sessionCount = 500;
const promptBytes = 50_000;
const limitMs = 60_000;
const sparseBytes = 4 * 2 ** 30;
const logBytes = 100 * 2 ** 20;
const treeFolders = 200;
const treeFiles = 100;
const hostileFiles = 40;
const cancelAfterMs = 100;
const cancelLimitMs = 100;
const memoryGrowthMax = 100;
const memoryEveryMs = 50;
const aborted = "Operation aborted";
const hostile = "^(?:[a-z ]{0,900}[a-y ]{0,900}){1,10}[A-Z]{2}$";
const searches = {
	"a folder of 20,000 files": { pattern: "needle", path: "tree" },
	"a slow pattern in many files": { pattern: "(\\w+\\s+){3,9}zzz", path: "tree" },
	"a file of 4 GB": { pattern: "needle", path: "zeros" },
	"a log of 100 MB": { pattern: "needle", path: "big.txt" },
	"a log with many matches": { pattern: "ordinary", path: "big.txt" },
	"a hostile line": { pattern: hostile, path: "hostile/line0" },
	"many hostile lines": { pattern: hostile, path: "hostile" },
};
const pick = (values, part) => values[Math.min(values.length - 1, Math.floor(values.length * part))];
const sorted = (values) => values.toSorted((first, second) => first - second);
const skill = (index) => `---\nname: skill-${index}\ndescription: skill ${index}\n---\nSteps.\n`;

async function measureTyping(t, median) {
	const times = await t.session.screen.press(typing(typedKeys));
	const seen = sorted(times.filter((time) => time !== null));
	t.measure("key to screen", { median: pick(seen, 0.5), "99%": pick(seen, 0.99) }, { unit: "ms", limit: { median, "99%": frameMs }, problem: seen.length < times.length ? `${times.length - seen.length} keys never reached the screen` : "", note: `longest ${seen.at(-1)?.toFixed(1)}` });
}

const folderOf = (place) => join(place.agent, "sessions", `--${place.work.slice(1).replaceAll("/", "-")}--`);
function saveSessions(place, sessions) {
	mkdirSync(folderOf(place), { recursive: true });
	for (const [name, messages] of sessions) writeFileSync(join(folderOf(place), `${name}.jsonl`), sessionText(place.work, messages, name));
}

const long = "rule ".repeat(promptBytes / 5);
const listed = {
	"with system messages": (text) => [system(["read"], [], { preamble: long }), user(text), reply("answer"), user("more"), reply("done")],
	"with long replies": (text) => [user(text), reply(long), user("more"), reply("done")],
};

function fillSearches(work) {
	for (let folder = 0; folder < treeFolders; folder += 1) {
		const place = join(work, "tree", `d${folder % 25}`, `e${folder}`);
		mkdirSync(place, { recursive: true });
		for (let file = 0; file < treeFiles; file += 1) writeFileSync(join(place, `f${file}.ts`), `export const value${file} = ${folder};\n${"some ordinary text of a source file\n".repeat(20)}${folder === treeFolders - 1 && file === treeFiles - 1 ? "the needle\n" : ""}`);
	}
	mkdirSync(join(work, "hostile"));
	for (let file = 0; file < hostileFiles; file += 1) writeFileSync(join(work, "hostile", `line${file}`), `${"a".repeat(5000)}Z\n`);
	const zeros = openSync(join(work, "zeros"), "w");
	ftruncateSync(zeros, sparseBytes);
	writeSync(zeros, "\nthe needle at the end\n", sparseBytes);
	closeSync(zeros);
	const lines = openSync(join(work, "big.txt"), "w");
	const block = Buffer.from("an ordinary line of a large log file, number 12345\n".repeat(20_000));
	for (let size = 0; size < logBytes; size += block.length) writeSync(lines, block);
	writeSync(lines, "the needle at the end\n");
	closeSync(lines);
}

function savedResults({ agent }) {
	const names = readdirSync(join(agent, "sessions"), { recursive: true }).filter((name) => name.endsWith(".jsonl"));
	return names.flatMap((name) => linesOf(readFileSync(join(agent, "sessions", name), "utf8"))).filter((entry) => entry.message?.role === "toolResult").map((entry) => entry.message.content[0].text);
}

export const defaults = { speed: true, pi: false, limit: 600 };
export const tests = {
	"typing in a session of 4,000 messages": { noScreen: true, async run(t) {
		const place = t.place();
		const paragraph = "A paragraph of ordinary text with `code` and **bold** words that wraps over a few rows. ".repeat(12);
		saveSessions(place, [["long", Array.from({ length: sessionTurns }, (_, index) => (index % 2 ? reply(paragraph) : user(paragraph)))]]);
		t.session = await t.open({ place, args: ["--continue"], cols: 143, rows: 50 });
		await measureTyping(t, 2);
	} },
	"typing while a command runs": async (t) => {
		await t.session.command('use bash {"command":"echo command-ran; sleep 60"}');
		await t.sees("command-ran", limitMs);
		await measureTyping(t, 3);
	},
	"typing during a Claude reply": { noScreen: true, options: { settings: { defaultProvider: "pi-claude-cli", defaultModel: "claude-haiku-4-5" } }, async run(t) {
		const place = t.place();
		Object.assign(place.env, { PI_CLAUDE_CLI_COMMAND: fakeClaude, FAKE_CLAUDE_DIR: place.temporary });
		t.session = await t.open({ place, waits: false });
		await t.session.screen.first;
		await t.settle();
		await t.session.command("drip");
		await t.session.screen.until(() => /Working/.test(t.session.screen.text()), limitMs);
		await measureTyping(t, 3);
	} },
	...Object.fromEntries([["an empty agent folder", {}], ["200 models and 20 skills", {
		models: Array.from({ length: 200 }, (_, index) => ({ id: `model-${index}`, reasoning: true })),
		files: Object.fromEntries(Array.from({ length: 20 }, (_, index) => [`agent/skills/skill-${index}/SKILL.md`, skill(index)])),
	}]].map(([name, options]) => [`start with ${name}`, { noScreen: true, options, async run(t) {
		const place = t.place();
		const times = [];
		for (let round = 0; round < startRounds; round += 1) {
			const session = await t.open({ place, waits: false });
			times.push(await session.screen.first);
			t.sessions.delete(session);
			await session.close();
		}
		t.measure("start until the editor shows", { median: pick(sorted(times), 0.5), longest: Math.max(...times) }, { unit: "ms", limit: { median: 60 } });
	} }])),
	...Object.fromEntries(Object.entries(listed).map(([name, messages]) => [`/resume with ${sessionCount} sessions ${name}`, { noScreen: true, async run(t) {
		const place = t.place();
		saveSessions(place, Array.from({ length: sessionCount }, (_, index) => [`s${index}`, messages(`question ${index} asked${index === 7 ? " platypus" : ""}`)]));
		t.session = await t.open({ place, cols: 160, rows: 45 });
		const { screen } = t.session;
		const timed = async (sent, test) => { const begun = performance.now(); screen.send(sent); return (await screen.until(test, limitMs)) ? performance.now() - begun : undefined; };
		await t.press("/resume");
		const list = await timed("\r", () => /question \d+ asked/.test(screen.text()));
		await t.settle(limitMs);
		await sleep(400);
		const search = await timed("platypus", () => /question 7 asked platypus\s+\d/.test(screen.text()) && screen.text().split(" asked").length === 2);
		t.measure("time", { list, search }, { unit: "ms", limit: { list: 40, search: 40 } });
	} }])),
	"grep in large files": { noScreen: true, options: { args: ["--tools", "grep"] }, async run(t) {
		const place = t.place();
		fillSearches(place.work);
		t.session = await t.open({ place });
		const { screen } = t.session;
		const ask = async (name) => { const count = t.mock.requests.length; await t.session.command(`use grep ${JSON.stringify(searches[name])}`); await screen.until(() => t.mock.requests.length > count, limitMs); return count + 1; };
		const before = t.session.memory().app;
		for (const name of ["a file of 4 GB", "a slow pattern in many files", "a hostile line", "many hostile lines", "a folder of 20,000 files"]) {
			await ask(name);
			await sleep(cancelAfterMs);
			const count = savedResults(place).length;
			const begun = performance.now();
			t.send("\x1b");
			await screen.until(() => savedResults(place).length > count, limitMs);
			const ms = performance.now() - begun;
			const answer = savedResults(place).at(-1);
			t.check(`Escape stops ${name}`, answer === aborted && ms <= cancelLimitMs ? "" : `${ms.toFixed(0)} ms, ${answer?.slice(0, 80)}`, `${ms.toFixed(0)} ms`);
			await t.settle();
		}
		for (const name of ["a folder of 20,000 files", "a file of 4 GB", "a log of 100 MB", "a log with many matches"]) {
			const begun = performance.now();
			const asked = await ask(name);
			let peak = 0;
			const answered = async () => { while (t.mock.requests.length <= asked && performance.now() - begun < limitMs) { peak = Math.max(peak, t.session.memory().app); await sleep(memoryEveryMs); } };
			await answered();
			t.measure(name, { seconds: (performance.now() - begun) / 1000 }, { unit: "s", problem: t.mock.requests.length > asked ? "" : "no answer", note: `at most ${peak.toFixed(0)} MB` });
			t.check(`${name}: little memory`, peak < before + memoryGrowthMax ? "" : `${peak.toFixed(0)} MB, ${before.toFixed(0)} MB before`);
			await t.settle();
		}
		rmSync(join(place.work, "tree"), { recursive: true });
	} },
};
