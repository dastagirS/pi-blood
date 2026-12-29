import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import { mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

const { Screen } = await import(process.argv[3] ? pathToFileURL(resolve(process.argv[3])).href : "../../screen-compare/screen.mjs");

const app = resolve(process.argv[2]);
const fake = join(dirname(fileURLToPath(import.meta.url)), "fake-claude.mjs");
const root = realpathSync(mkdtempSync(join(tmpdir(), "pi-claude-pty-")));
const pause = (ms) => new Promise((done) => setTimeout(done, ms));
const isRunning = (pid) => { try { process.kill(pid, 0); return true; } catch { return false; } };
const pids = new Set();
let failures = 0, screen;
const check = (name, ok, detail = "") => {
	if (!ok) failures++;
	console.log(`${ok ? "ok  " : "FAIL"} ${name}${detail ? ` (${detail})` : ""}`);
	if (!ok && screen) console.log(screen.lines().filter((line) => line.trim()).slice(-30).join("\n"));
};

async function open(name, { files = {}, env = {}, latest } = {}) {
	const home = join(root, name), work = join(home, "work"), agent = join(home, "agent"), state = join(home, "fake");
	for (const folder of [work, agent, state]) mkdirSync(folder, { recursive: true });
	writeFileSync(join(agent, "settings.json"), JSON.stringify({ defaultProvider: "pi-claude-cli", defaultModel: "claude-haiku-4-5", defaultThinkingLevel: "medium", compaction: { keepRecentTokens: 10 }, retry: { enabled: false } }));
	for (const [file, text] of Object.entries(files)) writeFileSync(join(state, file), text);
	if (latest) {
		const kept = join(home, ".local", "state", "pi-claude-cli");
		mkdirSync(kept, { recursive: true });
		const installation = createHash("sha256").update(`${fake}\0`).digest("hex").slice(0, 12);
		writeFileSync(join(kept, `cli-update-${installation}.json`), JSON.stringify({ checkedAt: Date.now(), latest }));
	}
	screen = new Screen([app], { cwd: work, cols: 120, rows: 40, env: { HOME: home, PI_CODING_AGENT_DIR: agent, PI_OFFLINE: "1", PI_CODING_AUTO_APPROVE: "0", TERM: "xterm-256color", COLORTERM: "truecolor", PATH: process.env.PATH, TMPDIR: home, LANG: "en_US.UTF-8", FAKE_CLAUDE_DIR: state, FAKE_CLAUDE_KEEP: "1", PI_CLAUDE_CLI_COMMAND: fake, ...env } });
	const log = (event) => {
		let text = "";
		try { text = readFileSync(join(state, "log.jsonl"), "utf8"); } catch { return []; }
		const entries = text.trim().split("\n").filter(Boolean).map((line) => JSON.parse(line));
		for (const entry of entries) pids.add(entry.pid);
		return entries.filter((entry) => entry.event === event);
	};
	await screen.waitFor((lines) => lines.filter((line) => line.startsWith("───")).length >= 2, 15000);
	await pause(300);
	return { log, state };
}
const has = (text) => screen.waitFor((lines) => lines.some((line) => line.includes(text)), 8000);
const say = async (text) => { screen.send(text); await pause(150); screen.send("\r"); };
const until = async (test, limit = 5000) => {
	for (const start = Date.now(); Date.now() - start < limit; await pause(20)) if (test()) return true;
	return false;
};
const isWorking = () => screen.lines().some((line) => /[⠋⠙⠹⠸⠼⠴⠦⠧⠇⠏] Working/.test(line));
const escape = async () => {
	const wasWorking = isWorking();
	const start = Date.now();
	screen.send("\x1b");
	const stopped = await until(() => !isWorking(), 3000);
	const ms = Date.now() - start;
	await pause(200);
	return { stopped: wasWorking && stopped, ms };
};
const appPid = () => Number(execFileSync("/usr/bin/pgrep", ["-P", String(screen.child.pid)]).toString().trim().split("\n")[0]);
const quit = async (name) => {
	screen.send("\x03"); await pause(100); screen.send("/quit"); await pause(200); screen.send("\r");
	const closed = await Promise.race([screen.closed.then(() => true), pause(8000).then(() => false)]);
	check(`${name}: quitting leaves no process`, closed && await until(() => [...pids].every((pid) => !isRunning(pid)), 1000), [...pids].filter(isRunning).join(" "));
	if (!closed) await screen.close();
};

try {
	let run = await open("turns");
	await say("hello");
	check("a reply is shown", await has("FAKE-REPLY"));
	await say('tool:write {"path":"made.txt","content":"one"}');
	check("a write asks for approval", await has("Allow"));
	check("the process waits while the question is open", run.log("exit").length === 0 && run.log("results").length === 0);
	screen.send("y");
	check("the tool result reaches the held call", await has("TOOL-DONE"));
	await say("third");
	await until(() => run.log("turn").length === 3);
	await pause(300);
	check("all turns ran on one process", run.log("start").filter((entry) => entry.prompt).length === 1 && run.log("turn").length === 3);
	await say("/compact");
	check("/compact shows a summary", await has("ompacted"));
	const before = run.log("start").filter((entry) => entry.prompt).length;
	await say("after");
	await until(() => run.log("turn").some((entry) => entry.text === "after"));
	const last = run.log("message").filter((entry) => JSON.stringify(entry.content).includes("FAKE-SUMMARY"));
	check("the next turn starts a process with the summary", run.log("start").filter((entry) => entry.prompt).length === before + 1 && last.length > 0);
	await say("die");
	check("a crash is reported with its text", await has("simulated crash"));
	await say("back");
	check("the turn after a crash works", await until(() => run.log("turn").some((entry) => entry.text === "back")));
	await pause(300);
	await quit("turns");

	run = await open("escape");
	await say("silent");
	await until(() => run.log("turn").length === 1);
	await pause(300);
	let result = await escape();
	check("Escape stops a silent reply", result.stopped, `${result.ms} ms`);
	await say("hang");
	await has("PARTIAL");
	result = await escape();
	check("Escape stops a half shown reply", result.stopped, `${result.ms} ms`);
	await say('tool:run_command {"command":"sleep 30"}');
	await has("Allow");
	screen.send("y");
	await pause(700);
	result = await escape();
	check("Escape stops a running tool", result.stopped, `${result.ms} ms`);
	await say("hello again");
	check("the next turn works after Escape", await has("FAKE-REPLY"));
	await quit("escape");

	run = await open("starting", { files: { "start-delay": "20000" } });
	await say("hello");
	await until(() => run.log("start").length > 0);
	await pause(300);
	result = await escape();
	check("Escape works while the CLI starts", result.stopped, `${result.ms} ms`);
	await quit("starting");

	run = await open("version", { files: { "version-delay": "20000" } });
	await say("hello");
	await until(() => run.log("version").length > 0);
	await pause(300);
	result = await escape();
	check("Escape works while the version is asked", result.stopped, `${result.ms} ms`);
	await quit("version");

	run = await open("commands", { latest: "2.1.400" });
	check("an update is offered after the start", await has("Update Claude Code?") && run.log("update").length === 0);
	screen.send("\x1b[B"); await pause(100); screen.send("\r");
	check("No runs no update", await has("2.1.400 skipped") && run.log("update").length === 0);
	await say("/pi-claude-cli-status");
	check("the status command shows the login", await has("Claude max subscription"));
	await say("/pi-claude-cli-models");
	check("the models command shows the count", await has("lists 3 models"));
	await say("/pi-claude-cli-update");
	check("the update command asks again", await has("Run `claude update` now?") && run.log("update").length === 0);
	screen.send("\r");
	check("Yes runs the update once", await has("updated to 2.1.400") && run.log("update").length === 1);
	await quit("commands");

	for (const [name, end] of [
		["SIGTERM", () => process.kill(appPid(), "SIGTERM")],
		["a closed terminal", () => screen.child.kill("SIGKILL")],
	]) {
		run = await open(name === "SIGTERM" ? "signal" : "closed");
		await say('tool:run_command {"command":"sleep 30"}');
		await has("Allow");
		const own = run.log("start").map((entry) => entry.pid);
		const alive = own.filter(isRunning).length;
		const start = Date.now();
		end();
		const gone = await until(() => own.every((pid) => !isRunning(pid)), 6000);
		check(`${name} during a held tool call leaves no process`, alive > 0 && gone, `${Date.now() - start} ms`);
	}
} finally {
	await screen?.close();
	for (const pid of pids) if (isRunning(pid)) process.kill(pid, "SIGKILL");
	rmSync(root, { recursive: true, force: true });
}
console.log(failures === 0 ? "all passed" : `${failures} failed`);
process.exit(failures === 0 ? 0 : 1);
