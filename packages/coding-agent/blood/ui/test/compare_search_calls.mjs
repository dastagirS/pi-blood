import { mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { createServer } from "node:http";
import { tmpdir, userInfo } from "node:os";
import { dirname, join, resolve } from "node:path";
import { colorToHex, parseColor } from "../../../../tui/src/colors.ts";
import { Screen } from "../../screen-bench/screen.mjs";

const [app, pi, fd, rg, modules, only = ""] = process.argv.slice(2);
if (!modules) throw new Error("usage: compare_search_calls.mjs <app> <pi's cli.js> <fd> <rg> <folder with node_modules/@xterm/headless> [case]");
if (`${realpathSync(tmpdir())}/`.startsWith(`${realpathSync(userInfo().homedir)}/`)) throw new Error("TMPDIR must lie outside the home folder");
const root = realpathSync(mkdtempSync(join(tmpdir(), "pi-search-calls-")));
const COLUMNS = 100;
const ROWS = 70;
const SLOW_FOLDERS = 60;
const SLOW_FILES = 250;
const SLOW_SECONDS = 2;
const themes = join(import.meta.dirname, "../../../src/modes/interactive/theme");
const blockColors = (theme) => {
	const { colors, vars = {} } = JSON.parse(readFileSync(join(themes, `${theme}.json`), "utf8"));
	const hex = (name) => colorToHex(parseColor(vars[colors[name]] ?? colors[name])).replace("#", "").toLowerCase();
	return { pending: hex("toolPendingBg"), success: hex("toolSuccessBg"), error: hex("toolErrorBg") };
};
const BLOCKS = { dark: blockColors("dark"), light: blockColors("light") };
const ANSWER = "search-answered";
const ARRIVE_MS = 2500;
const KNOWN_VARIABLE = /Took \d+\.\ds|Elapsed \d+\.\ds|pi-bash-[0-9a-f]{16}/g;

const CASES = [
	{ name: "find short", tool: "find", args: { pattern: "*.md" } },
	{ name: "find 20 lines", tool: "find", args: { pattern: "n?.txt", path: "twenty" } },
	{ name: "find long", tool: "find", args: { pattern: "*.txt", path: "many" }, opens: true },
	{ name: "find limit", tool: "find", args: { pattern: "a.txt", path: "pair", limit: 1 }, opens: true },
	{ name: "find long and limit", tool: "find", args: { pattern: "same*", path: "same", limit: 24 }, opens: true, agreed: "fd returns the first matches its threads find, find the first in its fixed order" },
	{ name: "find byte limit", tool: "find", args: { pattern: "*", path: "wide" }, agreed: "fd lists in the order of its threads, find in a fixed one, so the byte limit cuts other names" },
	{ name: "find no result", tool: "find", args: { pattern: "*.none", path: "many" } },
	{ name: "find missing folder", tool: "find", args: { pattern: "*", path: "nowhere" }, opens: true },
	{ name: "find bad glob", tool: "find", args: { pattern: "[" } },
	{ name: "find wrong argument", tool: "find", args: { pattern: "*", path: ["a"] }, opens: true },
	{ name: "find home folder", tool: "find", args: { pattern: "*.md", path: "HOME/work" } },
	{ name: "find long pattern", tool: "find", args: { pattern: `{${"abcdefghij,".repeat(20)}x}` } },
	{ name: "find light", tool: "find", args: { pattern: "*.txt", path: "many" }, theme: "light" },
	{ name: "find narrow", tool: "find", args: { pattern: "*.txt", path: "many" }, columns: 40 },
	{ name: "find running", tool: "find", args: { pattern: "*zzz*", path: "slow" }, runs: true },
	{ name: "grep short", tool: "grep", args: { pattern: "alpha", path: "notes.md" } },
	{ name: "grep long", tool: "grep", args: { pattern: "row", path: "rows.log" }, opens: true },
	{ name: "grep all arguments", tool: "grep", args: { pattern: "ALPHA", path: "notes.md", glob: "*.md", ignoreCase: true, literal: true, context: 1, limit: 5 } },
	{ name: "grep match limit", tool: "grep", args: { pattern: "row", path: "rows.log", limit: 3 } },
	{ name: "grep long line", tool: "grep", args: { pattern: "needle", path: "wide.log" }, opens: true },
	{ name: "grep all limits", tool: "grep", args: { pattern: "w", path: "large.log", limit: 200 } },
	{ name: "grep no result", tool: "grep", args: { pattern: "nowhere-to-be-found", path: "notes.md" } },
	{ name: "grep bad pattern", tool: "grep", args: { pattern: "(", path: "notes.md" }, opens: true },
	{ name: "grep missing path", tool: "grep", args: { pattern: "x", path: "nowhere" } },
	{ name: "grep tabs", tool: "grep", args: { pattern: "tab", path: "tabs.log" } },
	{ name: "grep light", tool: "grep", args: { pattern: "row", path: "rows.log" }, theme: "light" },
	{ name: "grep running", tool: "grep", args: { pattern: "(z|y)+q{3}", path: "slow" }, runs: true },
	{ name: "read short", tool: "read", args: { path: "notes.md" }, opens: true },
	{ name: "read range", tool: "read", args: { path: "HOME/work/rows.log", offset: 3, limit: 2 }, opens: true },
	{ name: "read cut", tool: "read", args: { path: "lines.log" }, opens: true },
	{ name: "read wide line", tool: "read", args: { path: "one.log" }, opens: true },
	{ name: "read missing", tool: "read", args: { path: "none.md" }, opens: true },
	{ name: "read resource", tool: "read", args: { path: "sub/AGENTS.md" }, opens: true },
	{ name: "read skill", tool: "read", args: { path: "sub/pdf/SKILL.md" }, opens: true },
	{ name: "read wrong argument", tool: "read", args: { path: ["a"] }, opens: true },
	{ name: "ls short", tool: "ls", args: {} },
	{ name: "ls long", tool: "ls", args: { path: "many" }, opens: true },
	{ name: "ls limit", tool: "ls", args: { path: "many", limit: 3 }, opens: true },
	{ name: "ls missing", tool: "ls", args: { path: "nowhere" } },
	{ name: "write short", tool: "write", args: { path: "new.log", content: "one\n\ttwo\n" }, opens: true },
	{ name: "write long", tool: "write", args: { path: "new.log", content: Array.from({ length: 25 }, (_, index) => `row ${index}`).join("\n") }, opens: true },
	{ name: "write refused", tool: "write", args: { path: "many", content: "x" }, opens: true },
	{ name: "write no content", tool: "write", args: { path: "new.log", content: "" } },
	{ name: "edit one", tool: "edit", args: { path: "notes.md", edits: [{ oldText: "alpha one", newText: "alpha 1" }] }, opens: true },
	{ name: "edit several", tool: "edit", args: { path: "rows.log", edits: [{ oldText: "row 3\n", newText: "" }, { oldText: "row 25", newText: "a\nb" }] } },
	{ name: "edit missing text", tool: "edit", args: { path: "notes.md", edits: [{ oldText: "nowhere", newText: "x" }] }, opens: true },
	{ name: "edit missing file", tool: "edit", args: { path: "none.md", edits: [{ oldText: "a", newText: "x" }] } },
	{ name: "bash short", tool: "bash", args: { command: "echo hi" }, opens: true },
	{ name: "bash long", tool: "bash", args: { command: "seq 1 30", timeout: 9 }, opens: true },
	{ name: "bash cut", tool: "bash", args: { command: "seq 1 2500" } },
	{ name: "bash failed", tool: "bash", args: { command: "echo no; exit 3" }, opens: true },
	{ name: "bash silent", tool: "bash", args: { command: "true" } },
	{ name: "bash timeout", tool: "bash", args: { command: "echo a; sleep 9", timeout: 1 } },
	{ name: "bash wrong argument", tool: "bash", args: { command: ["a"] } },
	{ name: "write arriving", tool: "write", args: { path: "new.log", content: Array.from({ length: 14 }, (_, index) => `row ${index}`).join("\n") }, arrives: 90 },
	{ name: "read arriving", tool: "read", args: { path: "rows.log", limit: 3 }, arrives: 14 },
	{ name: "edit arriving", tool: "edit", args: { path: "notes.md", edits: [{ oldText: "alpha one", newText: "alpha 1" }] }, arrives: 40 },
	{ name: "bash arriving", tool: "bash", args: { command: "echo one two three" }, arrives: 22 },
].filter(({ name }) => name.includes(only));

function fillWork(work, runs) {
	const put = (path, text) => { mkdirSync(dirname(join(work, path)), { recursive: true }); writeFileSync(join(work, path), text); };
	const numbered = (count, text) => Array.from({ length: count }, (_, index) => text(index)).join("\n");
	put("notes.md", "first\nalpha one\nlast\nalpha two\n");
	put("rows.log", numbered(40, (index) => `row ${index}`));
	put("wide.log", `${"x".repeat(300)}needle${"y".repeat(400)}\nneedle\n`);
	put("large.log", numbered(300, () => "w".repeat(700)));
	put("tabs.log", "\ttab\ta\n  tab b\n");
	put("lines.log", numbered(2100, (index) => `l${index}`));
	put("one.log", "o".repeat(60000));
	put("sub/AGENTS.md", "rules\n");
	put("sub/pdf/SKILL.md", "---\nname: pdf\ndescription: d\n---\nsteps\n");
	for (let index = 0; index < 9; index++) put(`twenty/n${index}.txt`, "");
	for (let index = 0; index < 30; index++) put(`many/f${index + 10}.txt`, "");
	for (const folder of ["one", "two"]) put(`pair/${folder}/a.txt`, "");
	for (let index = 0; index < 30; index++) put(`same/same${index + 10}`, "");
	for (let index = 0; index < 260; index++) put(`wide/${index + 100}${"w".repeat(220)}`, "");
	if (!runs) return;
	const text = "zyzyzyzy yzyzyzy zzyyqq\n".repeat(2000);
	for (let folder = 0; folder < SLOW_FOLDERS; folder++) for (let file = 0; file < SLOW_FILES; file++) put(`slow/d${folder}/f${file}`, file < 40 ? text : "");
}

const mock = createServer((request, response) => {
	let body = "";
	request.on("data", (data) => { body += data; });
	request.on("end", async () => {
		const last = JSON.parse(body).messages.at(-1);
		response.writeHead(200, { "content-type": "text/event-stream" });
		const send = (delta, reason = null) => response.write(`data: ${JSON.stringify({ id: "c", object: "chat.completion.chunk", created: 1, model: "mock-a", choices: [{ index: 0, delta, finish_reason: reason }] })}\n\n`);
		if (last.role === "user") {
			const { name, arguments: text } = mock.call;
			const first = mock.arrives ?? text.length;
			send({ tool_calls: [{ index: 0, id: "call_1", type: "function", function: { name, arguments: text.slice(0, first) } }] });
			if (first < text.length) {
				await new Promise((done) => setTimeout(done, ARRIVE_MS));
				send({ tool_calls: [{ index: 0, function: { arguments: text.slice(first) } }] });
			}
		} else send({ role: "assistant", content: ANSWER });
		send({}, last.role === "user" ? "tool_calls" : "stop");
		response.end("data: [DONE]\n\n");
	});
});
await new Promise((done) => mock.listen(0, "127.0.0.1", done));

function blockOf(screen, colors) {
	const wanted = new Set(Object.values(colors));
	return screen.cells().filter((line) => line.some((cell) => wanted.has(cell.background)));
}
const textOf = (block) => block.map((line) => line.map((cell) => cell.text).join("").trimEnd());
const stateOf = (block, colors) => Object.keys(colors).find((name) => block[0]?.some((cell) => cell.background === colors[name])) ?? "none";

async function play(kind, entry) {
	const home = join(root, "run");
	const [agent, work, temporary, bin] = ["agent", "work", "tmp", "bin"].map((folder) => join(home, folder));
	for (const folder of [agent, work, temporary, bin]) mkdirSync(folder, { recursive: true });
	fillWork(work, entry.runs);
	for (const [name, program] of [["fd", fd], ["rg", rg]]) writeFileSync(join(bin, name), `#!/bin/sh\n${entry.runs ? `[ "$1" = --version ] || sleep ${SLOW_SECONDS}\n` : ""}exec '${resolve(program)}' "$@"\n`, { mode: 0o755 });
	const model = { id: "mock-a", name: "Mock A", reasoning: false, input: ["text"], contextWindow: 200000, maxTokens: 8000, cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 } };
	writeFileSync(join(agent, "models.json"), JSON.stringify({ providers: { mock: { baseUrl: `http://127.0.0.1:${mock.address().port}/v1`, apiKey: "test", api: "openai-completions", models: [model] } } }));
	writeFileSync(join(agent, "settings.json"), JSON.stringify({ defaultProvider: "mock", defaultModel: "mock-a", theme: entry.theme ?? "dark", quietStartup: true, tuiMode: "fullscreen", compaction: { enabled: false } }));
	const env = { HOME: home, USER: "test", PATH: `${bin}:${dirname(process.execPath)}:/usr/bin:/bin`, TMPDIR: temporary, TERM: "xterm-256color", COLORTERM: "truecolor", LANG: "en_US.UTF-8", PI_CODING_AGENT_DIR: agent, PI_OFFLINE: "1", PI_TELEMETRY: "0", PI_CLAUDE_CLI_COMMAND: "/nonexistent/claude" };
	if (kind === "blood") env.PI_PACKAGE_DIR = resolve(dirname(pi), "../..");
	const colors = BLOCKS[entry.theme ?? "dark"];
	const args = JSON.stringify(entry.args).replaceAll("HOME/", `${home}/`);
	mock.call = { name: entry.tool, arguments: args };
	mock.arrives = entry.arrives;
	const command = [...(kind === "pi" ? [process.execPath, resolve(pi)] : [resolve(app)]), "--tools", "read,bash,edit,write,ls,grep,find"];
	const screen = new Screen(modules, { command, cwd: work, env, root: home, cols: entry.columns ?? COLUMNS, rows: ROWS });
	try {
		if ((await screen.first) === null) throw new Error(`${kind} did not start: ${screen.text().trim().slice(-400)}`);
		await screen.settled();
		screen.send("go");
		await screen.settled(1500);
		screen.send("\r");
		const shown = {};
		if (entry.runs || entry.arrives) {
			let block = [];
			const isSeen = await screen.until(() => { block = blockOf(screen, colors); return block.length > 1 && stateOf(block, colors) === "pending" && textOf(block)[1].includes(entry.tool === "bash" ? "$" : entry.tool); }, 15000);
			if (isSeen && entry.arrives) {
				await screen.settled();
				block = blockOf(screen, colors);
			}
			shown.running = isSeen ? block : [];
		}
		if (!(await screen.shows(ANSWER, 60000))) throw new Error(`${kind} gave no answer for ${entry.name}: ${screen.text().trim().slice(-600)}`);
		await screen.settled();
		shown.done = blockOf(screen, colors);
		if (entry.opens) {
			screen.send("\x0f");
			await screen.settled();
			shown.open = blockOf(screen, colors);
			screen.send("\x0f");
			await screen.settled();
			shown.closed = blockOf(screen, colors);
		}
		return Object.fromEntries(Object.entries(shown).map(([view, block]) => [view, { state: stateOf(block, colors), text: textOf(block).map((line) => line.replaceAll(home, "HOME").replace(KNOWN_VARIABLE, "N")), looks: block.filter((line) => !line.map((cell) => cell.text).join("").match(KNOWN_VARIABLE)).map((line) => line.map((cell) => cell.look)) }]));
	} finally {
		await screen.close();
		rmSync(home, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
	}
}

let differences = 0;
let views = 0;
let agreed = 0;
try {
	for (const entry of CASES) {
		const wanted = await play("pi", entry);
		const actual = await play("blood", entry);
		for (const view of Object.keys(wanted)) {
			views++;
			const isEmpty = wanted[view].text.length === 0;
			const problems = ["state", "text", "looks"].filter((key) => JSON.stringify(wanted[view][key]) !== JSON.stringify(actual[view][key]));
			const isAgreed = entry.agreed && !isEmpty && problems.join() === "text" && wanted[view].text.length === actual[view].text.length;
			if (isAgreed) { agreed++; console.log(`other ${entry.name}, ${view}: ${entry.agreed}`); continue; }
			if (problems.length === 0 && !isEmpty) { console.log(`same  ${entry.name}, ${view}: ${wanted[view].state}, ${wanted[view].text.length} rows`); continue; }
			differences++;
			console.log(`DIFF  ${entry.name}, ${view}: ${isEmpty ? "nothing was seen in pi" : problems.join(", ")}`);
			console.log(`  pi    ${wanted[view].state} ${JSON.stringify(wanted[view].text)}`.slice(0, 1500));
			console.log(`  blood ${actual[view].state} ${JSON.stringify(actual[view].text)}`.slice(0, 1500));
		}
	}
} finally {
	mock.closeAllConnections();
	mock.close();
	rmSync(root, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
}
console.log(`${views} views, ${differences} differences, ${agreed} agreed ones`);
process.exitCode = differences > 0 ? 1 : 0;
