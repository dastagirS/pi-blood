import { execFileSync } from "node:child_process";
import { cpSync, existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { createServer } from "node:http";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { Screen, sleep } from "./screen.mjs";

const wordPauseMs = 15;
const replyWords = 8000;
const summaryMs = 4000;
const slowToolMs = 2500;
const megabyte = 1024 * 1024;
const footprintTool = "/usr/bin/footprint";
const summaryMark = "SUMMARY-DONE";

function contentText(message) {
	return typeof message.content === "string" ? message.content : (message.content ?? []).map((part) => part.text ?? "").join("");
}

export async function startMock() {
	const requests = [];
	const server = createServer((request, response) => {
		let body = "";
		request.on("data", (data) => { body += data; });
		request.on("end", async () => {
			const { messages, tools = [] } = JSON.parse(body);
			const last = messages.at(-1);
			const text = contentText(last);
			requests.push({ role: last.role, text, whole: body });
			response.writeHead(200, { "content-type": "text/event-stream" });
			const send = (delta, reason = null, usage) => response.write(`data: ${JSON.stringify({ id: "c", object: "chat.completion.chunk", created: 1, model: "mock-a", choices: [{ index: 0, delta, finish_reason: reason }], usage })}\n\n`);
			const finish = (reason) => { send({}, reason, { prompt_tokens: 1200, completion_tokens: 34, total_tokens: 1234 }); response.end("data: [DONE]\n\n"); };
			const wanted = last.role === "user" ? /^use (slow )?(\w+)/.exec(text) : null;
			if (wanted) {
				send({ role: "assistant", content: "Using a tool." });
				if (wanted[1]) await sleep(slowToolMs);
				const known = tools.map((tool) => tool.function.name);
				const name = wanted[2] === "bash" && !known.includes("bash") ? "run_command" : wanted[2];
				send({ tool_calls: [{ index: 0, id: `call_${requests.length}`, type: "function", function: { name, arguments: JSON.stringify(wanted[2] === "bash" ? { command: "echo command-ran" } : {}) } }] });
				finish("tool_calls");
				return;
			}
			if (last.role === "user" && text.startsWith("stream")) {
				send({ role: "assistant", content: "streaming-now " });
				for (let index = 0; index < replyWords && !response.destroyed; index += 1) {
					send({ content: index % 40 === 39 ? "end.\n\n" : "some reply words " });
					await sleep(wordPauseMs);
				}
				finish("stop");
				return;
			}
			if (text.includes("<conversation>") || /summar/i.test(text)) {
				await sleep(summaryMs);
				send({ role: "assistant", content: summaryMark });
				finish("stop");
				return;
			}
			send({ role: "assistant", content: last.role === "tool" ? "tool-finished" : `heard ${text.split(" ").at(-1).slice(0, 40)}` });
			finish("stop");
		});
	});
	await new Promise((done) => server.listen(0, "127.0.0.1", done));
	return { url: `http://127.0.0.1:${server.address().port}/v1`, requests, close: () => { server.closeAllConnections(); server.close(); } };
}

function packageFolder(file) {
	let folder = dirname(resolve(file));
	for (let step = 0; step < 6 && !existsSync(join(folder, "package.json")); step += 1) folder = dirname(folder);
	return folder;
}

export const nativeSuffix = `${process.platform}-${process.arch}`;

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

export class Lab {
	constructor({ mock, modules, commands }) {
		this.root = realpathSync(mkdtempSync(join(tmpdir(), "pi-screens-")));
		this.mock = mock;
		this.modules = modules;
		this.commands = commands;
		this.running = new Set();
		this.count = 0;
	}

	async open(app, { cols = 120, rows = 40, theme = "dark", extensions = { panel: "panel" }, files = {}, approves = true, settings = {} } = {}) {
		this.count += 1;
		const home = join(this.root, `home-${this.count}-`);
		const [agent, work, temporary, bin] = ["agent", "work", "tmp", "bin"].map((folder) => join(home, folder));
		for (const folder of [work, temporary, bin, join(agent, "extensions")]) mkdirSync(folder, { recursive: true });
		for (const name of ["fd", "rg"]) writeFileSync(join(bin, name), "#!/bin/sh\necho 1.0.0\n", { mode: 0o755 });
		for (const [name, fixture] of Object.entries(extensions)) cpSync(join(import.meta.dirname, "fixtures", fixture), join(agent, "extensions", name), { recursive: true });
		for (const [name, content] of Object.entries(files)) writeFileSync(join(agent, "extensions", name), typeof content === "string" ? content : JSON.stringify(content), { mode: 0o755 });
		const model = { id: "mock-a", name: "Mock A", reasoning: false, input: ["text"], contextWindow: 200000, maxTokens: 8000, cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 } };
		writeFileSync(join(agent, "models.json"), JSON.stringify({ providers: { mock: { baseUrl: this.mock.url, apiKey: "test", api: "openai-completions", models: [model] } } }));
		writeFileSync(join(agent, "settings.json"), JSON.stringify({ defaultProvider: "mock", defaultModel: "mock-a", theme, quietStartup: true, tuiMode: "fullscreen", compaction: { enabled: false, keepRecentTokens: 1 }, ...settings }));
		const env = { HOME: home, USER: "test", PATH: `${bin}:${dirname(process.execPath)}:/usr/bin:/bin`, TMPDIR: temporary, TERM: "xterm-256color", COLORTERM: "truecolor", LANG: "en_US.UTF-8", PI_CODING_AGENT_DIR: agent, PI_OFFLINE: "1", PI_TELEMETRY: "0", PI_CODING_AUTO_APPROVE: approves ? "1" : "0", PI_CLAUDE_CLI_COMMAND: "/nonexistent/claude" };
		if (app === "blood" && this.commands.pi) env.PI_PACKAGE_DIR = packageFolder(this.commands.pi.at(-1));
		const session = new Session({ lab: this, app, home, work, agent, cols, rows, env });
		this.running.add(session);
		await session.start();
		return session;
	}

	async close() {
		await Promise.all([...this.running].map((session) => session.close()));
		this.mock.close();
		rmSync(this.root, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
	}
}

class Session {
	constructor({ lab, app, home, work, agent, cols, rows, env }) {
		Object.assign(this, { lab, app, home, work, agent });
		this.tokens = 0;
		this.screen = new Screen(lab.modules, { command: lab.commands[app], cwd: work, env, root: home, cols, rows });
	}

	async start() {
		this.firstMs = await this.screen.first;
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
		await this.screen.settled(1500);
		this.screen.send("\r");
	}

	prepare(specs, name = "panel") { writeFileSync(join(this.work, `case-${name}.json`), JSON.stringify(specs)); }

	async panel(specs, { name = "panel", waits = true } = {}) {
		this.prepare(specs, name);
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
		await sleep(250);
		this.screen.send("\r");
		if (await this.screen.shows(`heard ${token}`, limit)) return "";
		return this.isAlive ? `no answer within ${limit / 1000} s` : "the app ended";
	}

	rowsOfTree() {
		const all = processRows();
		const kept = new Set([this.screen.pid]);
		for (let round = 0; round < 32; round += 1) {
			const before = kept.size;
			for (const row of all) if (kept.has(row.parent) || row.group === this.screen.pid || (row.command.includes(this.home) && !row.command.includes("bridge.py"))) kept.add(row.pid);
			if (kept.size === before) break;
		}
		return all.filter((row) => kept.has(row.pid));
	}

	memory() {
		const rows = this.rowsOfTree();
		const own = rows.find((row) => row.pid === this.screen.pid);
		const total = rows.reduce((sum, row) => sum + memoryOf(row), 0);
		return { app: own ? memoryOf(own) : 0, total };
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
		await this.screen.until(() => this.rowsOfTree().length === 0, 3000);
		await this.screen.settled();
		return { hasEnded, code: this.screen.ended?.ended, leftovers: this.screen.leftovers(), processes: this.rowsOfTree().map((row) => row.command.slice(0, 80)) };
	}

	async close() {
		if (!this.lab.running.delete(this)) return;
		await this.screen.close();
		rmSync(this.home, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
	}
}
