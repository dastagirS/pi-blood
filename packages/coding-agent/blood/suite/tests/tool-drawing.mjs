import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { colorToHex, parseColor } from "../../../../tui/src/colors.ts";
import { files, typescript } from "../code-samples.mjs";
import { sleep } from "../screen.mjs";

const SLOW_FOLDERS = 20;
const SLOW_FILES = 80;
const slowSeconds = 2;
const answered = "search-answered";
const arriveMs = 2500;
const drawnMs = 300;
const variable = /Took \d+\.\ds|Elapsed \d+\.\ds|pi-bash-[0-9a-f]{16}/g;
const themes = join(import.meta.dirname, "../../../src/modes/interactive/theme");
const blockColors = (theme) => {
	const { colors, vars = {} } = JSON.parse(readFileSync(join(themes, `${theme}.json`), "utf8"));
	const hex = (name) => colorToHex(parseColor(vars[colors[name]] ?? colors[name])).replace("#", "").toLowerCase();
	return { pending: hex("toolPendingBg"), success: hex("toolSuccessBg"), error: hex("toolErrorBg") };
};

const cases = [
	{ name: "find short", tool: "find", args: { pattern: "*.md" } },
	{ name: "find 20 lines", tool: "find", args: { pattern: "n?.txt", path: "twenty" } },
	{ name: "find long", tool: "find", args: { pattern: "*.txt", path: "many" }, opens: true },
	{ name: "find limit", tool: "find", args: { pattern: "a.txt", path: "pair", limit: 1 }, opens: true },
	{ name: "find long and limit", tool: "find", args: { pattern: "same*", path: "same", limit: 24 }, opens: true },
	{ name: "find byte limit", tool: "find", args: { pattern: "*", path: "wide" } },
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
	...Object.keys(files).map((path) => ({ name: `read ${path}`, tool: "read", args: { path }, opens: true })),
	{ name: "read part of code", tool: "read", args: { path: "code.ts", offset: 3, limit: 4 }, opens: true },
	{ name: "read missing code", tool: "read", args: { path: "none.ts" }, opens: true },
	{ name: "write code", tool: "write", args: { path: "new.ts", content: typescript }, opens: true },
	{ name: "write code in the light theme", tool: "write", args: { path: "new.py", content: files["tool.py"] }, theme: "light" },
	{ name: "write unknown code", tool: "write", args: { path: "new.fish", content: files["run.fish"] }, opens: true },
	{ name: "write code arriving", tool: "write", args: { path: "new.ts", content: typescript }, arrives: 2600, opens: true },
	{ name: "write arriving", tool: "write", args: { path: "new.log", content: Array.from({ length: 14 }, (_, index) => `row ${index}`).join("\n") }, arrives: 90 },
	{ name: "read arriving", tool: "read", args: { path: "rows.log", limit: 3 }, arrives: 14 },
	{ name: "edit arriving", tool: "edit", args: { path: "notes.md", edits: [{ oldText: "alpha one", newText: "alpha 1" }] }, arrives: 40 },
	{ name: "bash arriving", tool: "bash", args: { command: "echo one two three" }, arrives: 22 },
];

function fillWork(work, runs, path) {
	const put = (path, text) => { mkdirSync(dirname(join(work, path)), { recursive: true }); writeFileSync(join(work, path), text); };
	const numbered = (count, text) => Array.from({ length: count }, (_, index) => text(index)).join("\n");
	if (files[path]) put(path, files[path]);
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


async function answer({ last }, reply) {
	if (last.role !== "user") { reply.text(answered); reply.end(); return; }
	const text = JSON.stringify(this.entry.call.args).replaceAll("HOME/", `${this.places[0].home}/`);
	const first = this.entry.call.arrives ?? text.length;
	if (first < text.length) reply.text("Working on it.");
	reply.call(this.entry.call.tool, text.slice(0, first));
	if (first < text.length) { await sleep(arriveMs); reply.more(text.slice(first)); }
	reply.end("tool_calls");
}

const textOf = (line) => line.map((cell) => cell.text).join("").trimEnd();
const stateOf = (block, colors) => Object.keys(colors).find((name) => block[0]?.some((cell) => cell.background === colors[name])) ?? "none";

function view(t, colors) {
	const wanted = new Set(Object.values(colors));
	const block = t.session.screen.cells().filter((line) => line.some((cell) => wanted.has(cell.background)));
	const rows = block.map((line) => t.session.place.plainRow(textOf(line)).replace(variable, "@N@"));
	return { state: stateOf(block, colors), rows, looks: block.map((line, row) => (rows[row].includes("@N@") ? "not compared" : line.reduce((runs, cell, column) => (runs.at(-1)?.[1] === cell.look ? runs : [...runs, [column, cell.look]]), []).map((run) => run.join(" ")).join(" | "))) };
}

export const defaults = { needsSearchTools: true, answer };
export const tests = Object.fromEntries(cases.map(({ name, opens, runs, arrives, columns, theme, ...call }) => [name, {
	call: { ...call, arrives }, options: { cols: columns ?? 100, rows: 70, theme: theme ?? "dark", slowTools: runs ? slowSeconds : 0, args: ["--tools", "read,bash,edit,write,ls,grep,find"] },
	async run(t) {
		const colors = blockColors(theme ?? "dark");
		fillWork(t.session.work, runs, call.args.path);
		await t.session.command("go");
		if (runs || arrives) {
			const sign = call.tool === "bash" ? "$" : call.tool;
			const isSeen = await t.session.screen.until(() => { const found = view(t, colors); return found.rows.length > 1 && found.state === "pending" && found.rows[1].includes(sign); }, 15000);
			t.check("it is shown while it runs", isSeen ? "" : "never seen");
			if (arrives) await sleep(drawnMs);
			t.same("running", view(t, colors));
		}
		await t.sees(answered, 60000);
		await t.settle();
		t.same("done", view(t, colors));
		if (!opens) return;
		await t.press("\x0f");
		t.same("open", view(t, colors));
		await t.press("\x0f");
		t.same("closed", view(t, colors));
	},
}]));
