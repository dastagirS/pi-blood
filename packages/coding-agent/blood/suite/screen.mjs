import { spawn } from "node:child_process";
import { createRequire } from "node:module";
import { join } from "node:path";
import { createInterface } from "node:readline";

const levels = [0, 95, 135, 175, 215, 255];
const basic = ["000000", "cd0000", "00cd00", "cdcd00", "0000ee", "cd00cd", "00cdcd", "e5e5e5", "7f7f7f", "ff0000", "00ff00", "ffff00", "5c5cff", "ff00ff", "00ffff", "ffffff"];
const hex = (value) => value.toString(16).padStart(2, "0");
const joinerCode = 0x200d;
const flagFirst = 0x1f1e6;
const flagLast = 0x1f1ff;
const toneFirst = 0x1f3fb;
const toneLast = 0x1f3ff;
const states = { plain: 0, joiner: 1, flag: 2 };
const pollMs = 5;
const countedMs = 20;
const lastOutputMs = 500;

function paletteColor(index) {
	if (index < 16) return basic[index];
	if (index >= 232) return hex(8 + (index - 232) * 10).repeat(3);
	const cube = index - 16;
	return hex(levels[Math.floor(cube / 36)]) + hex(levels[Math.floor(cube / 6) % 6]) + hex(levels[cube % 6]);
}

function codeWidth(code) {
	if (code < 32 || (code >= 0x7f && code < 0xa0)) return 0;
	if (code < 0x300) return 1;
	const letter = String.fromCodePoint(code);
	if (/[\p{Mn}\p{Me}\p{Cf}]/u.test(letter)) return 0;
	const isWide = /[\p{Emoji_Presentation}\p{Script=Han}\p{Script=Hangul}\p{Script=Hiragana}\p{Script=Katakana}]/u.test(letter);
	return isWide || (code >= 0x3000 && code <= 0x303e) || (code >= 0xff01 && code <= 0xff60) || (code >= 0xffe0 && code <= 0xffe6) ? 2 : 1;
}

const widths = {
	version: "modern",
	wcwidth: codeWidth,
	charProperties(code, before) {
		const state = before >> 3;
		const isFlag = code >= flagFirst && code <= flagLast;
		const joins = before !== 0 && (codeWidth(code) === 0 || state === states.joiner || (isFlag && state === states.flag) || (code >= toneFirst && code <= toneLast));
		const width = joins ? Math.max((before >> 1) & 3, code === 0xfe0f ? 2 : 0) : codeWidth(code);
		const next = code === joinerCode ? states.joiner : isFlag && !joins ? states.flag : states.plain;
		return (next << 3) | (width << 1) | (joins ? 1 : 0);
	},
};

export const sleep = (ms) => new Promise((done) => setTimeout(done, ms));

export class Screen {
	constructor(modules, { command, cwd, env, root, cols, rows, quietMs, findProblem }) {
		this.quietMs = quietMs;
		this.findProblem = findProblem;
		const { Terminal } = createRequire(join(modules, "package.json"))("@xterm/headless");
		this.cols = cols;
		this.rows = rows;
		this.titles = [];
		this.clipboard = [];
		this.modes = new Set();
		this.kittyDepth = 0;
		this.alternateCount = 0;
		this.changedAt = performance.now();
		this.waiting = new Map();
		this.terminal = new Terminal({ cols, rows, allowProposedApi: true, scrollback: 200 });
		this.terminal.unicode.register(widths);
		this.terminal.unicode.activeVersion = widths.version;
		this.terminal.onTitleChange((title) => this.titles.push(title));
		this.terminal.onData((data) => this.send(data));
		const { parser } = this.terminal;
		const mode = (isOn) => (params) => { for (const number of params) { if (isOn) this.modes.add(number); else this.modes.delete(number); if (isOn && number === 1049) this.alternateCount += 1; } return false; };
		parser.registerCsiHandler({ prefix: "?", final: "h" }, mode(true));
		parser.registerCsiHandler({ prefix: "?", final: "l" }, mode(false));
		parser.registerCsiHandler({ prefix: ">", final: "u" }, () => { this.kittyDepth += 1; return false; });
		parser.registerCsiHandler({ prefix: "<", final: "u" }, () => { this.kittyDepth -= 1; return false; });
		parser.registerOscHandler(52, (data) => { this.clipboard.push(data); return true; });
		const spec = JSON.stringify({ command, cwd, env, root, cols, rows, first: "────" });
		this.bridge = spawn("python3", ["-I", join(import.meta.dirname, "bridge.py"), spec], { stdio: ["pipe", "pipe", "inherit", "pipe"] });
		this.bridge.stdin.on("error", () => {});
		this.gone = new Promise((done) => this.bridge.once("close", done));
		this.bridge.stdout.on("data", (data) => {
			this.changedAt = performance.now();
			this.bridge.stdout.pause();
			this.terminal.write(data, () => this.bridge.stdout.resume());
		});
		this.first = new Promise((done) => { this.setFirst = done; });
		this.gone.then(() => { this.endedAt ??= performance.now(); this.ended ??= { ended: null, restored: false }; this.setFirst(null); for (const done of this.waiting.values()) done([]); });
		createInterface({ input: this.bridge.stdio[3] }).on("line", (line) => {
			const event = JSON.parse(line);
			if (event.pid) this.pid = event.pid;
			if ("first" in event) this.setFirst(event.first);
			if ("ended" in event) { this.ended = event; this.endedAt = performance.now(); }
			if (event.id) { this.waiting.get(event.id)?.(event.times); this.waiting.delete(event.id); }
		});
	}

	tell(message) { if (this.bridge.stdin.writable) this.bridge.stdin.write(`${JSON.stringify(message)}\n`); }
	send(data) { this.tell({ do: "send", data }); }
	signal(name) { this.tell({ do: "signal", name }); }
	hangup() { this.tell({ do: "hangup" }); }

	resize(cols, rows) {
		this.cols = cols;
		this.rows = rows;
		this.terminal.resize(cols, rows);
		this.tell({ do: "resize", cols, rows });
	}

	press(keys, limit = 2000) {
		const id = this.waiting.size + Math.floor(performance.now() * 1000);
		return new Promise((done) => {
			this.waiting.set(id, done);
			this.tell({ do: "press", id, keys, limit });
		});
	}

	lines() {
		const buffer = this.terminal.buffer.active;
		return Array.from({ length: this.rows }, (_, row) => buffer.getLine(buffer.viewportY + row)?.translateToString(true) ?? "");
	}

	text() { return this.lines().join("\n"); }

	/** Waits until `test` holds. Gives up at the limit, when the mock server broke, or soon after the app ended: it cannot come true then. */
	async until(test, limit = 10000, { outlivesApp = false } = {}) {
		const end = performance.now() + limit;
		while (performance.now() < end) {
			if (test()) return true;
			const problem = this.findProblem?.();
			if (problem) throw problem;
			if (!outlivesApp && this.endedAt && performance.now() - this.endedAt > lastOutputMs) return test();
			await sleep(pollMs);
		}
		return test();
	}

	shows(wanted, limit) { return this.until(() => this.text().includes(wanted), limit); }

	/** Waits until nothing was drawn for a while. Time in which the runner itself was busy counts only a little. */
	async settled(limit = 4000) {
		let [quiet, seenAt, lookedAt] = [0, this.changedAt, performance.now()];
		await this.until(() => {
			const now = performance.now();
			quiet = this.changedAt === seenAt ? quiet + Math.min(now - lookedAt, countedMs) : 0;
			[seenAt, lookedAt] = [this.changedAt, now];
			return quiet >= this.quietMs;
		}, limit);
	}

	cells() {
		const { active } = this.terminal.buffer;
		const links = this.terminal._core._oscLinkService;
		return Array.from({ length: this.rows }, (_, row) => {
			const line = active.getLine(active.viewportY + row);
			return Array.from({ length: this.cols }, (_, column) => {
				const cell = line?.getCell(column);
				if (!cell) return { text: " ", look: "default", background: "default" };
				const color = (isRgb, isPalette, value) => isRgb ? hex(value).padStart(6, "0") : isPalette ? paletteColor(value) : "default";
				const background = color(cell.isBgRGB(), cell.isBgPalette(), cell.getBgColor());
				const foreground = color(cell.isFgRGB(), cell.isFgPalette(), cell.getFgColor());
				const flags = [["bold", cell.isBold()], ["dim", cell.isDim()], ["italic", cell.isItalic()], ["underline", cell.isUnderline()], ["inverse", cell.isInverse()], ["strike", cell.isStrikethrough()]].filter(([, on]) => on).map(([name]) => name).join("+");
				const link = cell.extended?.urlId ? links.getLinkData(cell.extended.urlId)?.uri ?? "" : "";
				const text = cell.getWidth() === 0 ? "" : cell.getChars() || " ";
				const isBlank = text === " " && !/underline|inverse|strike/.test(flags);
				return { text, background, look: isBlank ? `${background} ${link}` : `${foreground} on ${background} ${flags} ${link}` };
			});
		});
	}

	area(colors) {
		const wanted = new Set(colors);
		const cells = this.cells();
		let [top, left, bottom, right] = [Infinity, Infinity, -1, -1];
		cells.forEach((line, row) => line.forEach((cell, column) => {
			if (!wanted.has(cell.background)) return;
			[top, left, bottom, right] = [Math.min(top, row), Math.min(left, column), Math.max(bottom, row), Math.max(right, column)];
		}));
		return bottom < 0 ? null : { row: top, col: left, width: right - left + 1, height: bottom - top + 1 };
	}

	get isCursorHidden() { return this.terminal._core.coreService.isCursorHidden; }

	leftovers() {
		const found = [...this.modes].filter((mode) => mode !== 25 && mode !== 7).map((mode) => `mode ${mode} is on`);
		if (this.terminal.buffer.active.type !== "normal") found.push("the alternate screen is open");
		if (this.isCursorHidden) found.push("the cursor is hidden");
		if (this.kittyDepth > 0) found.push("the Kitty keyboard mode is on");
		if (this.ended && !this.ended.restored) found.push("the terminal settings changed");
		return found;
	}

	async close() {
		this.tell({ do: "finish" });
		const forced = setTimeout(() => this.bridge.kill("SIGKILL"), 8000);
		await this.gone;
		clearTimeout(forced);
		this.terminal.dispose();
	}
}
