import { mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { parseArgs } from "node:util";
import { startMockModel } from "./mock-model.mjs";
import { scenarios } from "./scenarios.mjs";
import { repo, Screen } from "./screen.mjs";

const { values, positionals } = parseArgs({
	allowPositionals: true,
	options: {
		blood: { type: "string", default: `${repo}/packages/coding-agent/blood/bin/pi-coding-agent` },
		size: { type: "string", default: "120x40" },
		theme: { type: "string", default: "dark" },
		show: { type: "boolean", default: false },
		summary: { type: "boolean", default: false },
		known: { type: "boolean", default: false },
		list: { type: "boolean", default: false },
	},
});
if (values.list) {
	for (const [name, steps] of Object.entries(scenarios)) console.log(`${name}: start, ${steps.map((step) => step.name).join(", ")}`);
	process.exit(0);
}
const names = positionals.length > 0 ? positionals : Object.keys(scenarios);
const unknown = names.filter((name) => !scenarios[name]);
if (unknown.length > 0) {
	console.error(`Unknown scenarios: ${unknown.join(", ")}`);
	process.exit(2);
}
const [cols, rows] = values.size.split("x").map(Number);
const apps = {
	pi: ["node", "--import", `file://${repo}/packages/coding-agent/src/experimental/source-resolver.ts`, `${repo}/packages/coding-agent/src/cli.ts`],
	blood: [values.blood],
};
const root = realpathSync(mkdtempSync(join(tmpdir(), "pi-ui-compare-")));
const mock = await startMockModel();
let current;
const cleanUp = () => { current?.child.kill("SIGTERM"); mock.close(); rmSync(root, { recursive: true, force: true }); };
for (const signal of ["SIGINT", "SIGTERM"]) process.once(signal, () => { cleanUp(); process.exit(130); });

function prepareHome() {
	const home = join(root, "home"), work = join(home, "work"), agent = join(home, "agent");
	rmSync(home, { recursive: true, force: true });
	mkdirSync(work, { recursive: true });
	mkdirSync(agent);
	const model = (id, name, reasoning) => ({ id, name, reasoning, input: ["text"], contextWindow: 200000, maxTokens: 8000, cost: { input: 1, output: 2, cacheRead: 0, cacheWrite: 0 } });
	writeFileSync(join(agent, "models.json"), JSON.stringify({ providers: { mock: { baseUrl: mock.url, apiKey: "test", api: "openai-completions", models: [model("mock-a", "Mock A", true), model("mock-b", "Mock B", false)] } } }));
	writeFileSync(join(agent, "settings.json"), JSON.stringify({ defaultProvider: "mock", defaultModel: "mock-a", defaultThinkingLevel: "medium", theme: values.theme, tuiMode: "fullscreen" }));
	writeFileSync(join(work, "notes.txt"), "alpha\nbeta\ngamma\n");
	return { home, work, agent };
}

async function capture(app, steps) {
	const { home, work, agent } = prepareHome();
	const env = { HOME: home, PI_CODING_AGENT_DIR: agent, PI_CODING_AUTO_APPROVE: "1", PI_OFFLINE: "1", PI_TELEMETRY: "0", TERM: "xterm-256color", COLORTERM: "truecolor", PATH: process.env.PATH, TMPDIR: root, LANG: "en_US.UTF-8" };
	const screen = new Screen(apps[app], { cwd: work, env, cols, rows });
	current = screen;
	const shots = [];
	try {
		if (!await screen.waitFor((lines) => lines.filter((line) => line.startsWith("───")).length >= 2, 30000)) throw new Error(`${app} did not start:\n${screen.lines().join("\n")}`);
		await screen.settle({ quiet: 800 });
		shots.push({ name: "start", ...screen.snapshot() });
		for (const step of steps) {
			screen.send(step.send);
			await screen.settle({ until: step.until });
			shots.push({ name: step.name, ...screen.snapshot() });
		}
	} finally {
		await screen.close();
		current = undefined;
	}
	return shots;
}

const spinner = /[⠋⠙⠹⠸⠼⠴⠦⠧⠇⠏]/gu;
const rowText = (cells) => cells.map((cell) => cell.text).join("").replace(spinner, "*").trimEnd();
const describe = (cell) => `${cell.foreground} on ${cell.background}${cell.flags ? ` ${cell.flags}` : ""}`;
const looks = (cell) => cell.text === " " && !/inverse|underline|strike/.test(cell.flags) ? cell.background : describe(cell);

function styleDifferences(expected, actual) {
	const found = [];
	for (let column = 0; column < cols; column++) {
		if (looks(expected[column]) === looks(actual[column])) continue;
		const pair = `pi ${describe(expected[column])} | blood ${describe(actual[column])}`;
		const last = found.at(-1);
		if (last && last.pair === pair && last.end === column) last.end = column + 1;
		else found.push({ start: column, end: column + 1, pair });
	}
	return found;
}

function compareShots(expected, actual) {
	const out = [];
	let text = 0, styles = 0;
	for (const field of ["title", "screen"]) {
		if (expected[field] !== actual[field]) { out.push(`  ${field}: pi ${JSON.stringify(expected[field])} | blood ${JSON.stringify(actual[field])}`); text++; }
	}
	for (let row = 0; row < rows; row++) {
		const label = String(row).padStart(2);
		const left = rowText(expected.cells[row]), right = rowText(actual.cells[row]);
		if (left !== right) {
			text++;
			out.push(`  ${label} pi    |${left}`, `     blood |${right}`);
			continue;
		}
		const found = styleDifferences(expected.cells[row], actual.cells[row]);
		if (found.length === 0) continue;
		styles++;
		for (const { start, end, pair } of found.slice(0, 4)) out.push(`  ${label} style ${start}-${end - 1} ${JSON.stringify(left.slice(start, Math.min(end, start + 30)))}: ${pair}`);
		if (found.length > 4) out.push(`  ${label} style: ${found.length - 4} more ranges`);
	}
	return { out, text, styles };
}

const missing = [
	"Pi can explain its own features and look up its docs. Ask it how to use or extend Pi.", "Model catalogs refreshed.",
	"! to run bash", "!! to run bash (no context)", "ctrl+g for external editor", "option+enter to queue follow-up", "option+up to edit all queued messages",
];
const shellHint = "! bash · ";
const logo = /^ (?:▀▀█ |█▀█ |█▀ █) /;
const blank = { text: " ", foreground: "default", background: "default", flags: "" };

function knownRows(shot, isPi) {
	const rows = [];
	for (const cells of shot.cells) {
		const at = isPi ? rowText(cells).indexOf(shellHint) : -1;
		let kept = at < 0 ? cells : [...cells.slice(0, at), ...cells.slice(at + shellHint.length), ...cells.slice(-shellHint.length)];
		if (logo.test(rowText(kept))) kept = [kept[0], blank, blank, blank, blank, ...kept.slice(5)];
		if (isPi && missing.includes(rowText(kept).trim())) {
			if (rowText(kept).trim() === missing[0] && rows.at(-1)?.text === "") rows.pop();
			continue;
		}
		rows.push({ cells: kept, text: rowText(kept).replace(/\d+\.\d%\/200k/, "N%/200k") });
	}
	return rows;
}

function compareKnown(expected, actual) {
	const left = knownRows(expected, true), right = knownRows(actual, false);
	const best = Array.from({ length: left.length + 1 }, () => new Array(right.length + 1).fill(0));
	for (let i = left.length - 1; i >= 0; i--) for (let j = right.length - 1; j >= 0; j--) best[i][j] = left[i].text === right[j].text ? best[i + 1][j + 1] + 1 : Math.max(best[i + 1][j], best[i][j + 1]);
	const out = [];
	let text = 0, styles = 0, i = 0, j = 0;
	if (expected.title !== actual.title) { text++; out.push(`  title: pi ${expected.title} | blood ${actual.title}`); }
	while (i < left.length || j < right.length) {
		if (i < left.length && j < right.length && left[i].text === right[j].text) {
			const found = styleDifferences(left[i].cells, right[j].cells);
			if (found.length > 0) {
				styles++;
				for (const { start, end, pair } of found.slice(0, 3)) out.push(`  style ${JSON.stringify(left[i].text.slice(start, Math.min(end, start + 30)))} at ${start}: ${pair}`);
			}
			i++; j++;
		} else if (j >= right.length || (i < left.length && best[i + 1][j] >= best[i][j + 1])) {
			if (left[i].text) { text++; out.push(`  pi    |${left[i].text}`); }
			i++;
		} else {
			if (right[j].text) { text++; out.push(`  blood |${right[j].text}`); }
			j++;
		}
	}
	return { out, text, styles };
}

let different = 0, total = 0;
try {
	for (const name of names) {
		const expected = await capture("pi", scenarios[name]);
		const actual = await capture("blood", scenarios[name]);
		for (const [index, shot] of expected.entries()) {
			if (index === 0 && name !== "start") continue;
			total++;
			const result = values.known ? compareKnown(shot, actual[index]) : compareShots(shot, actual[index]);
			const isSame = result.text === 0 && result.styles === 0;
			if (!isSame) different++;
			console.log(`${isSame ? "same" : "DIFF"} ${name} / ${shot.name}${isSame ? "" : `: ${result.text} text rows, ${result.styles} style rows`}`);
			if (!isSame && !values.summary) console.log(result.out.join("\n"));
			if (values.show) for (const [app, screen] of [["pi", shot], ["blood", actual[index]]]) console.log(`  --- ${app}\n${screen.cells.map((cells, row) => `  ${String(row).padStart(2)}|${rowText(cells)}`).join("\n")}`);
		}
	}
} finally {
	cleanUp();
}
console.log(`${total - different} of ${total} screens are the same`);
process.exit(different === 0 ? 0 : 1);
