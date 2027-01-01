import { execFileSync, spawn } from "node:child_process";
import { cpSync, existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { rm } from "node:fs/promises";
import { dirname, join } from "node:path";
import { startMock } from "./mock.mjs";
import { Screen, sleep } from "./screen.mjs";

const megabyte = 1024 * 1024;
const footprintTool = "/usr/bin/footprint";
const folderLength = 110;
const padding = "-qzjvk";
const runLimitMs = 10_000;
const treeRounds = 32;
const readyMs = 5000;
const leaveMs = 300;
const quietMs = { blood: 150, pi: 350 };
const shownPart = 16;
const shownMs = 1500;
const pathPartMin = 8;
const spinner = /[⠋⠙⠹⠸⠼⠴⠦⠧⠇⠏]/gu;
const changing = /[0-9a-f]{8}-[0-9a-f]{4}-7[0-9a-f]{3}-[0-9a-f]{4}-[0-9a-f]{12}|\d+\/\d+\/\d{4}, \d+:\d\d:\d\d [AP]M|\d{4}-\d\d-\d\dT\d\d-\d\d-\d\d-\d{3}Z|Took \d+\.\ds|Elapsed \d+\.\ds|pi-bash-[0-9a-f]{16}|pi-editor-(?!X{6})[A-Za-z0-9]{6}/g;
const closedPlaces = `(version 1)
(allow default)
(deny network-outbound)
(allow network-outbound (remote ip "localhost:*"))
(allow network-outbound (remote unix-socket))
(deny network-outbound (literal "/private/var/run/mDNSResponder"))
(deny mach-lookup (global-name "com.apple.pasteboard.1"))`;
const copies = '/bin/cat > "$HOME/clipboard"';
const pastes = 'case " $* " in *" image/"*|*" TARGETS "*|*"uri-list"*) exit 1;; esac; [ ! -e "$HOME/clipboard" ] || /bin/cat "$HOME/clipboard"';
const clipboardTools = {
	pbcopy: copies, pbpaste: pastes, "wl-copy": copies, "wl-paste": pastes,
	xclip: `case " $* " in *" -o"*) ${pastes};; *) ${copies};; esac`,
	xsel: `case " $* " in *" --output"*) ${pastes};; *) ${copies};; esac`,
};

export const keys = { enter: "\r", escape: "\x1b", up: "\x1b[A", down: "\x1b[B", right: "\x1b[C", left: "\x1b[D", tab: "\t", backspace: "\x7f", newline: "\x1b\r" };
export const ctrl = (letter) => String.fromCharCode(letter.charCodeAt(0) - 96);
export const nativeSuffix = `${process.platform}-${process.arch}`;
export const packageFolder = (cli) => [join(dirname(cli), ".."), join(dirname(cli), "../..")].find((folder) => existsSync(join(folder, "package.json")));

const checkout = join(import.meta.dirname, "../../../..");
/** Keeps a program away from the internet and from the clipboard of the user. */
export const closedIn = (command) => (process.platform === "darwin" ? ["/usr/bin/sandbox-exec", "-p", closedPlaces, ...command] : command);

function processRows() {
	return execFileSync("ps", ["-axo", "pid=,ppid=,pgid=,time=,rss=,command="], { encoding: "utf8", maxBuffer: 32 * megabyte }).split("\n").map((line) => /^\s*(\d+)\s+(\d+)\s+(\d+)\s+(\S+)\s+(\d+)\s+(.*)$/.exec(line)).filter(Boolean).map(([, pid, parent, group, time, rss, command]) => ({ pid: Number(pid), parent: Number(parent), group: Number(group), seconds: time.replace("-", ":").split(":").reduce((total, part) => total * 60 + Number(part), 0), rss: Number(rss) / 1024, command }));
}

function memoryOf(row) {
	if (!existsSync(footprintTool)) return row.rss;
	try {
		const [, value, unit] = /Footprint: ([\d.]+) (KB|MB|GB)/.exec(execFileSync(footprintTool, [String(row.pid)], { encoding: "utf8", stdio: ["ignore", "pipe", "ignore"] }));
		return Number(value) * { KB: 1 / 1024, MB: 1, GB: 1024 }[unit];
	} catch {
		return row.rss;
	}
}

export class Place {
	constructor(root, name, { mock, files = {}, extensions = {}, settings = {}, models = [], theme = "dark", program, pi, env = {}, repository = false, approves = true, searchTools, slowTools = 0 }) {
		const base = join(root, name);
		this.home = base + Array.from({ length: Math.max(1, folderLength - base.length) }, (_, index) => padding[(base.length + index) % padding.length]).join("");
		this.machinePaths = [[this.home, "@HOME@"], ...(pi ? [[packageFolder(pi), "@PI@"]] : []), [checkout, "@REPO@"], [process.execPath, "@NODE@"]];
		[this.agent, this.work, this.temporary, this.bin] = ["agent", "work", "tmp", "bin"].map((folder) => join(this.home, folder));
		for (const folder of [this.work, this.temporary, this.bin, join(this.agent, "extensions"), ...(repository ? [join(this.work, ".git")] : [])]) mkdirSync(folder, { recursive: true });
		for (const tool of ["fd", "rg"]) writeFileSync(join(this.bin, tool), searchTools ? `#!/bin/sh\n${slowTools ? `[ "$1" = --version ] || sleep ${slowTools}\n` : ""}exec '${join(searchTools, tool)}' "$@"\n` : "#!/bin/sh\necho 1.0.0\n", { mode: 0o755 });
		for (const [tool, script] of Object.entries(clipboardTools)) writeFileSync(join(this.bin, tool), `#!/bin/sh\n${script}\n`, { mode: 0o755 });
		for (const [extension, fixture] of Object.entries(extensions)) cpSync(join(import.meta.dirname, "fixtures", fixture), join(this.agent, "extensions", extension), { recursive: true });
		const model = (id, label, reasoning) => ({ id, name: label, reasoning, input: ["text"], contextWindow: 200000, maxTokens: 8000, cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 } });
		const all = [model("mock-a", "Mock A", true), model("mock-b", "Mock B", false), ...models.map((change) => ({ ...model("mock-c", "Mock C", false), ...change }))];
		const texts = {
			"agent/models.json": { providers: { mock: { baseUrl: mock.url, apiKey: "test", api: "openai-completions", models: all } } },
			"agent/settings.json": { defaultProvider: "mock", defaultModel: "mock-a", defaultThinkingLevel: "medium", theme, quietStartup: true, tuiMode: "fullscreen", compaction: { enabled: false, keepRecentTokens: 1 }, retry: { baseDelayMs: 50 }, ...settings },
			...files,
		};
		for (const [path, content] of Object.entries(texts)) {
			mkdirSync(dirname(join(this.home, path)), { recursive: true });
			writeFileSync(join(this.home, path), typeof content === "string" || Buffer.isBuffer(content) ? content : JSON.stringify(content), { mode: path.endsWith(".sh") || path.includes(nativeSuffix) || path.startsWith("bin/") ? 0o755 : 0o644 });
		}
		this.env = { HOME: this.home, USER: "test", PATH: `${this.bin}:${dirname(process.execPath)}:/usr/bin:/bin`, TMPDIR: this.temporary, TERM: "xterm-256color", COLORTERM: "truecolor", LANG: "en_US.UTF-8", PI_CODING_AGENT_DIR: this.agent, PI_OFFLINE: "1", PI_TELEMETRY: "0", PI_CLAUDE_CLI_COMMAND: "/nonexistent/claude", PI_CODING_AUTO_APPROVE: approves ? "1" : "0", ...(program === "blood" && pi && { PI_PACKAGE_DIR: packageFolder(pi) }), ...env };
	}

	plain(text) { return this.machinePaths.reduce((all, [path, name]) => all.replaceAll(path, name), text); }

	plainRow(row) {
		let out = "";
		for (let at = 0; at < row.length;) {
			let end = at + pathPartMin;
			const path = [this.home, this.home.replaceAll("/", "-")].find((form) => form.includes(row.slice(at, end)));
			if (end > row.length || !path) { out += row[at]; at += 1; continue; }
			while (end < row.length && path.includes(row.slice(at, end + 1))) end += 1;
			out += "~".repeat(end - at);
			at = end;
		}
		return out;
	}
	remove() { return rm(this.home, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 }); }
}

export class Session {
	constructor({ place, program, command, modules, cols, rows, mock }) {
		Object.assign(this, { place, app: program, mock, home: place.home, work: place.work, agent: place.agent });
		this.tokens = 0;
		this.screen = new Screen(modules, { quietMs: quietMs[program], findProblem: () => mock?.requests.failure, command: closedIn(command), cwd: place.work, env: place.env, root: place.home, cols, rows });
	}

	async start() {
		this.firstMs = await this.screen.first;
		await this.screen.until(() => this.screen.text().includes("mock-") && this.screen.titles.length > 0, readyMs);
		await this.screen.settled();
		if (this.firstMs === null) throw new Error(`${this.app} did not start: ${this.screen.text().trim().slice(-400)}`);
	}

	get isAlive() { return !this.screen.ended; }

	events() {
		const file = join(this.work, "events.log");
		return existsSync(file) ? readFileSync(file, "utf8").trimEnd().split("\n").map((line) => JSON.parse(line)) : [];
	}

	keys(id) { return this.events().filter((entry) => "key" in entry && (!id || entry.id === id)).map((entry) => entry.key); }
	forget() { rmSync(join(this.work, "events.log"), { force: true }); }

	async command(text) {
		this.screen.send(text);
		await this.screen.shows(text.split("\n").at(-1).slice(-shownPart), shownMs);
		await this.screen.settled(shownMs);
		this.screen.send("\r");
	}

	/** Lets an extension go on that waits for this signal. */
	release(name) { writeFileSync(join(this.work, `signal-${name}`), ""); }

	drawnCount() {
		const file = join(this.work, "drawn.log");
		return existsSync(file) ? readFileSync(file, "utf8").split("\n").length - 1 : 0;
	}

	/** Waits until everything that `panel` asked for last was drawn. */
	async drawn(limit = 5000) {
		const isDrawn = await this.screen.until(() => this.drawnCount() >= this.drawnWanted, limit);
		await this.screen.settled();
		return isDrawn;
	}

	prepare(specs, name = "panel") { writeFileSync(join(this.work, `case-${name}.json`), JSON.stringify(specs)); }

	async panel(specs, { name = "panel", waits = true } = {}) {
		this.prepare(specs, name);
		this.drawnWanted = this.drawnCount() + specs.length;
		await this.command(`/open-${name}`);
		if (!waits) return true;
		const isShown = await this.screen.shows(`${specs.at(-1).id} `, 10000);
		await this.screen.settled(1500);
		return isShown;
	}

	async chatWorks(limit = 10000) {
		if (!this.isAlive) return "the app ended";
		this.tokens += 1;
		const token = `token${this.tokens}x`;
		this.screen.send(`say ${token}`);
		await this.screen.shows(`say ${token}`, limit);
		this.screen.send("\r");
		if (await this.screen.shows(`heard ${token}`, limit)) return "";
		return this.isAlive ? `no answer within ${limit / 1000} s` : "the app ended";
	}

	rowsOfTree() {
		const all = processRows();
		const kept = new Set([this.screen.pid]);
		for (let round = 0; round < treeRounds; round += 1) {
			const before = kept.size;
			for (const row of all) if (kept.has(row.parent) || row.group === this.screen.pid || (row.command.includes(this.home) && !row.command.includes("bridge.py"))) kept.add(row.pid);
			if (kept.size === before) break;
		}
		return all.filter((row) => kept.has(row.pid));
	}

	memory() {
		const rows = this.rowsOfTree();
		const own = rows.find((row) => row.pid === this.screen.pid);
		return { app: own ? memoryOf(own) : 0, total: rows.reduce((sum, row) => sum + memoryOf(row), 0) };
	}

	seconds() {
		const rows = this.rowsOfTree();
		return { app: rows.find((row) => row.pid === this.screen.pid)?.seconds ?? 0, total: rows.reduce((sum, row) => sum + row.seconds, 0) };
	}

	async quit(limit = 6000) {
		if (this.isAlive) await this.command("/quit");
		return this.exited(limit);
	}

	async exited(limit = 6000) {
		const hasEnded = await this.screen.until(() => !this.isAlive, limit);
		await this.screen.until(() => this.rowsOfTree().length === 0, 3000, { outlivesApp: true });
		await this.screen.settled();
		return { hasEnded, code: this.screen.ended?.ended, leftovers: this.screen.leftovers(), processes: this.rowsOfTree().map((row) => row.command.slice(0, 80)) };
	}

	snapshot({ looks: hasLooks = true } = {}) {
		const cells = this.screen.cells();
		const rows = [];
		const looks = [];
		for (const line of cells) {
			const text = this.place.plainRow(line.map((cell) => cell.text).join("").trimEnd()).replace(spinner, "*");
			rows.push(text.replace(changing, "@N@"));
			looks.push(changing.test(text) ? "not compared" : runs(line));
			changing.lastIndex = 0;
		}
		return { title: this.place.plain(this.screen.titles.at(-1) ?? ""), rows: withoutEmptyEnd(rows), ...(hasLooks && { looks: withoutEmptyEnd(looks) }) };
	}

	close() { return this.screen.close(); }
}

function withoutEmptyEnd(lines) {
	const last = lines.findLastIndex((line) => line !== "");
	return lines.slice(0, last + 1);
}

function runs(line) {
	const found = [];
	let before = "";
	line.forEach((cell, column) => {
		const look = cell.look.trim().replaceAll("default on default", "plain");
		const shown = look === "default" ? "" : look;
		if (shown !== before) found.push(`${column} ${shown || "-"}`);
		before = shown;
	});
	return found.join(" | ");
}

export async function runProgram({ place, command, args, input, limitMs = runLimitMs, talk, signalWhen, leavesWhen, signal = "SIGTERM" }) {
	const [first, ...rest] = closedIn([...command, ...args]);
	const child = spawn(first, rest, { cwd: place.work, env: place.env, stdio: ["pipe", "pipe", "pipe"], detached: true });
	let isLate = false;
	let [out, err] = ["", ""];
	child.stdout.setEncoding("utf8");
	if (!leavesWhen) child.stdout.on("data", (data) => { out += data; });
	child.stderr.setEncoding("utf8").on("data", (data) => { err += data; });
	child.stdin.on("error", () => {});
	const ended = new Promise((done, fail) => { child.once("error", fail); child.once("close", (code, by) => done({ code, signal: by })); });
	const begun = performance.now();
	const timer = setTimeout(() => { isLate = true; endGroup(child); }, limitMs);
	const until = async (accept) => { while (!accept(out) && child.exitCode === null && performance.now() - begun < limitMs) await sleep(10); };
	const say = (record) => child.stdin.write(typeof record === "string" ? record : `${JSON.stringify(record)}\n`);
	try {
		if (talk) await talk({ until, say, text: () => out });
		child.stdin.end(input);
		if (signalWhen) { await until(signalWhen); child.kill(signal); }
		if (leavesWhen) { await until(leavesWhen); await sleep(leaveMs); child.stdout.destroy(); }
		const how = await ended;
		if (isLate) throw new Error(`"${args.join(" ").slice(0, 100)}" did not end within ${limitMs / 1000} s: ${place.plain(`${err}${out}`).trim().slice(-400)}`);
		return { ...how, out: place.plain(out), err: place.plain(err), ms: performance.now() - begun };
	} finally {
		clearTimeout(timer);
		if (child.exitCode === null && child.signalCode === null) endGroup(child);
	}
}

function endGroup(child) {
	try {
		process.kill(-child.pid, "SIGKILL");
	} catch (cause) {
		if (cause.code !== "ESRCH") throw cause;
	}
}

export { sleep, startMock };
