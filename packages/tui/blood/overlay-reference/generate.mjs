import { writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { pathToFileURL } from "node:url";

const [piTui, shownCase] = process.argv.slice(2);
if (!piTui) throw new Error("Usage: node generate.mjs <folder of the pi-tui package> [number of a case to print]");
const { TuiMainScreen } = await import(pathToFileURL(join(resolve(piTui), "dist/index.js")).href);

const ANCHORS = ["center", "top-left", "top-right", "bottom-left", "bottom-right", "top-center", "bottom-center", "left-center", "right-center"];
const SIZES = [[80, 24], [120, 40], [61, 17], [20, 6], [7, 3], [1, 1]];
const ROWS = [
	"plain text that is longer than most windows are wide, so that it has to be cut somewhere",
	"\x1b[31mred \x1b[1mbold\x1b[0m plain \x1b[48;5;4mblue background to the end",
	"日本語のテキスト and 한국어 with wide cells 日本語のテキスト",
	"e\u0301a\u0308 👩‍👩‍👧 family 🇩🇪 flag 👍🏽 thumb",
	"\x1b]8;;https://example.com/a\x1b\\a link\x1b]8;;\x1b\\ and \x1b[3;4mstyled\x1b[23;24m",
	"",
	"a\x1b[38;2;1;2;3mb\x1b[39m",
];
const RANDOM_CASES = 400;
const FOCUS_CASES = 300;
const FOCUS_STEPS = 30;

let seed = 20261229;
function random(limit) {
	seed = (Math.imul(seed, 1103515245) + 12345) >>> 0;
	return Math.floor((seed / 2 ** 32) * limit);
}

function terminalOf(columns, rows) {
	return { columns, rows, kittyProtocolActive: false, hideCursor() {}, showCursor() {}, write() {} };
}

function tuiOf(columns, rows) {
	const tui = new TuiMainScreen(terminalOf(columns, rows));
	tui.requestRender = () => {};
	return tui;
}

function rowsOf(first, count) {
	return Array.from({ length: count }, (_, index) => ROWS[(first + index) % ROWS.length]);
}

function digest(lines) {
	let hash = 2166136261;
	for (const byte of Buffer.from(lines.join("\n"))) hash = Math.imul(hash ^ byte, 16777619) >>> 0;
	return hash;
}

function sizeOf(text) {
	if (text === "-") return undefined;
	return text.endsWith("%") ? text : Number(text);
}

function optionsOf(fields) {
	const [width, minWidth, maxHeight, anchor, offsetX, offsetY, row, col, top, right, bottom, left] = fields;
	return {
		width: sizeOf(width), minWidth: Number(minWidth), maxHeight: sizeOf(maxHeight), anchor: ANCHORS[Number(anchor)],
		offsetX: Number(offsetX), offsetY: Number(offsetY), row: sizeOf(row), col: sizeOf(col),
		margin: { top: Number(top), right: Number(right), bottom: Number(bottom), left: Number(left) }, nonCapturing: true,
	};
}

function placed([columns, rows], windows) {
	const tui = tuiOf(columns, rows);
	const handles = windows.map((window) => {
		const [first, count, ...fields] = window.split(",");
		return tui.showOverlay({ render: () => rowsOf(Number(first), Number(count)), invalidate() {} }, optionsOf(fields));
	});
	const lines = tui.compositeOverlays(rowsOf(rows % ROWS.length, rows), columns, rows);
	const bounds = handles.map((handle) => { const { row, col, width, height } = handle.getBounds(); return [row, col, width, height].join(","); });
	return { text: `${columns} ${rows} ${windows.join(";")} ${bounds.join(";")} ${digest(lines)}`, lines };
}

function randomSize(limit) {
	const kind = random(4);
	if (kind === 0) return "-";
	return kind === 1 ? String(random(limit + 10) - 3) : `${random(101)}${kind === 3 ? `.${random(9) + 1}` : ""}%`;
}

function randomWindow([columns, rows]) {
	const margins = Array.from({ length: 4 }, () => (random(3) ? 0 : random(8) - 1));
	return [random(ROWS.length), random(rows + 6), randomSize(columns), random(3) ? 0 : random(columns + 5), randomSize(rows), random(ANCHORS.length),
		random(3) ? 0 : random(21) - 10, random(3) ? 0 : random(11) - 5, random(2) ? "-" : randomSize(rows), random(2) ? "-" : randomSize(columns), ...margins].join(",");
}

const layouts = [];
for (const size of SIZES) {
	for (let anchor = 0; anchor < ANCHORS.length; anchor += 1) {
		layouts.push(placed(size, [`0,4,50%,0,-,${anchor},0,0,-,-,0,0,0,0`]));
		layouts.push(placed(size, [`1,7,30,0,50%,${anchor},2,-1,-,-,1,1,1,1`]));
	}
	for (const percent of [0, 25, 29, 50, 57, 100]) layouts.push(placed(size, [`2,3,10,0,-,0,0,0,${percent}%,${percent}%,0,0,0,0`]));
}
for (let index = 0; index < RANDOM_CASES; index += 1) {
	const size = SIZES[random(SIZES.length)];
	layouts.push(placed(size, Array.from({ length: random(4) + 1 }, () => randomWindow(size))));
}

let unmounted = 0;

function component(name) {
	return { name, focused: false, render: () => [name], invalidate() {}, handleInput() {} };
}

function focusCase() {
	const tui = tuiOf(20, 5);
	const editor = component("e0");
	const bases = [editor];
	const mount = () => {
		tui.clear();
		tui.addChild(bases.at(-1));
		tui.setFocus(bases.at(-1));
	};
	mount();
	const handles = [];
	const steps = [];
	const seen = [];
	const closed = new Set();
	let lastBase = 0;
	for (let index = 0; index < FOCUS_STEPS; index += 1) {
		const open = handles.map((_, at) => at).filter((at) => !closed.has(at));
		const target = open.length ? open[random(open.length)] : 0;
		const choice = random(open.length ? 10 : 3);
		if (choice < 2 && handles.length < 8) {
			steps.push(choice ? "p" : "s");
			handles.push(tui.showOverlay(component(`o${handles.length}`), { nonCapturing: choice === 1, width: 2, row: 0, col: 0 }));
		} else if (choice === 2) {
			if (bases.length > 1 && random(2)) { steps.push("c"); bases.pop(); } else { steps.push("b"); lastBase += 1; bases.push(component(`e${lastBase}`)); }
			mount();
		} else if (choice === 3) { steps.push(`x${target}`); closed.add(target); handles[target].hide(); }
		else if (choice === 4) { steps.push(`h${target}`); handles[target].setHidden(true); }
		else if (choice === 5) { steps.push(`v${target}`); handles[target].setHidden(false); }
		else if (choice === 6) { steps.push(`f${target}`); handles[target].focus(); }
		else if (choice === 7) { steps.push(`u${target}`); handles[target].unfocus(); }
		else { steps.push("k"); tui.handleTerminalInput("k"); }
		const top = tui.compositeOverlays([".."], 20, 5)[0].replace(/\x1b\[0m|\x1b\]8;;\x07/g, "").slice(0, 2);
		const focused = tui.getFocusedComponent();
		if (focused?.name.startsWith("e") && focused !== bases.at(-1)) { steps.pop(); unmounted += 1; break; }
		seen.push(`${focused?.name ?? "--"}${top}`);
	}
	return `${steps.join(",")} ${seen.join(",")}`;
}

if (shownCase !== undefined) {
	const { text, lines } = layouts[Number(shownCase)];
	console.log(text);
	for (const line of lines) console.log(JSON.stringify(line));
} else {
	const focus = Array.from({ length: FOCUS_CASES }, focusCase);
	const quoted = (lines) => `"""\n${lines.map((line) => `    ${line}`).join("\n")}\n    """`;
	const source = `namespace pi_tui\n\npriv const OVERLAY_LAYOUTS: str = ${quoted(layouts.map(({ text }) => text))}\n\npriv const OVERLAY_FOCUS: str = ${quoted(focus)}\n`;
	writeFileSync(join(import.meta.dirname, "../tui/overlay_reference_data_tests.blood"), source);
	console.log(`${layouts.length} layouts and ${focus.length} focus sequences written, ${unmounted} of them end where pi focuses a component that is no longer mounted`);
}
