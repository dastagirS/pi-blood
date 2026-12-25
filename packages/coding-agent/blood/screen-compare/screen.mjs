import { spawn } from "node:child_process";
import { createRequire } from "node:module";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const here = dirname(fileURLToPath(import.meta.url));
export const repo = join(here, "../../../..");
const { Terminal } = createRequire(`${repo}/packages/tui/package.json`)("@xterm/headless");
const levels = [0, 95, 135, 175, 215, 255];
const basic = ["000000", "cd0000", "00cd00", "cdcd00", "0000ee", "cd00cd", "00cdcd", "e5e5e5", "7f7f7f", "ff0000", "00ff00", "ffff00", "5c5cff", "ff00ff", "00ffff", "ffffff"];
const hex = (value) => value.toString(16).padStart(2, "0");

function paletteColor(index) {
	if (index < 16) return basic[index];
	if (index >= 232) return hex(8 + (index - 232) * 10).repeat(3);
	const cube = index - 16;
	return hex(levels[Math.floor(cube / 36)]) + hex(levels[Math.floor(cube / 6) % 6]) + hex(levels[cube % 6]);
}

function style(cell) {
	const foreground = cell.isFgRGB() ? cell.getFgColor().toString(16).padStart(6, "0") : cell.isFgPalette() ? paletteColor(cell.getFgColor()) : "default";
	const background = cell.isBgRGB() ? cell.getBgColor().toString(16).padStart(6, "0") : cell.isBgPalette() ? paletteColor(cell.getBgColor()) : "default";
	const flags = [["bold", cell.isBold()], ["dim", cell.isDim()], ["italic", cell.isItalic()], ["underline", cell.isUnderline()], ["inverse", cell.isInverse()], ["strike", cell.isStrikethrough()]].filter(([, on]) => on).map(([name]) => name);
	return { foreground, background, flags: flags.join("+") };
}

export class Screen {
	constructor(command, { cwd, env, cols, rows }) {
		this.cols = cols;
		this.rows = rows;
		this.title = "";
		this.last = Date.now();
		this.terminal = new Terminal({ cols, rows, allowProposedApi: true });
		this.child = spawn("python3", ["-I", join(here, "bridge.py"), String(cols), String(rows), ...command], { cwd, env, stdio: ["pipe", "pipe", "inherit"] });
		this.closed = new Promise((done) => this.child.once("close", done));
		this.child.stdin.on("error", () => {});
		this.terminal.onData((data) => this.child.stdin.write(data));
		this.terminal.onTitleChange((title) => { this.title = title; });
		this.child.stdout.on("data", (data) => { this.last = Date.now(); this.terminal.write(data); });
	}

	lines() {
		const buffer = this.terminal.buffer.active;
		return Array.from({ length: this.rows }, (_, row) => buffer.getLine(buffer.viewportY + row)?.translateToString(true) ?? "");
	}

	async settle({ quiet = 500, limit = 12000, until } = {}) {
		const start = Date.now();
		this.last = start;
		while (Date.now() - start < limit) {
			await new Promise((done) => setTimeout(done, 25));
			if (until ? this.lines().some((line) => line.includes(until)) : Date.now() - this.last >= quiet) break;
		}
		if (until) await new Promise((done) => setTimeout(done, 300));
	}

	async waitFor(test, limit) {
		const start = Date.now();
		while (Date.now() - start < limit) {
			if (test(this.lines())) return true;
			await new Promise((done) => setTimeout(done, 50));
		}
		return false;
	}

	send(data) { this.child.stdin.write(data); }

	snapshot() {
		const buffer = this.terminal.buffer.active;
		const cells = [];
		for (let row = 0; row < this.rows; row++) {
			const line = buffer.getLine(buffer.viewportY + row);
			const out = [];
			for (let column = 0; column < this.cols; column++) {
				const cell = line?.getCell(column);
				out.push(cell ? { text: cell.getChars() || " ", ...style(cell) } : { text: " ", foreground: "default", background: "default", flags: "" });
			}
			cells.push(out);
		}
		return { title: this.title, screen: buffer.type, cursor: [buffer.cursorX, buffer.cursorY], cells };
	}

	async close() {
		this.child.kill("SIGTERM");
		await this.closed;
	}
}
