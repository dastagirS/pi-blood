import { copyFileSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { createServer } from "node:http";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { Screen, sleep } from "../../screen-bench/screen.mjs";

const app = resolve(process.argv[2]);
const here = dirname(fileURLToPath(import.meta.url));
const repository = resolve(process.argv[3] ?? resolve(here, "../../../../.."));
const root = realpathSync(mkdtempSync(join(tmpdir(), "pi-quit-")));
const quickMs = 400;
const slowAnswerMs = 700;
const helperLimitMs = 4000;
const serverLimitMs = 15000;
const webCount = 10;
const mouseMoveMode = 1003;
const mousePauseMs = 10;
const sessions = new Map();
let count = 0;
let failures = 0;

function check(name, ok, detail) {
	if (!ok) failures += 1;
	console.log(`${ok ? "ok  " : "FAIL"} ${name} (${detail})`);
}

const web = createServer((request, response) => {
	let body = "";
	request.on("data", (data) => { body += data; });
	request.on("end", () => {
		const id = request.headers["mcp-session-id"];
		if (request.method === "DELETE") {
			const timer = setTimeout(() => { sessions.delete(id); response.writeHead(200).end(); }, slowAnswerMs);
			response.on("close", () => clearTimeout(timer));
			return;
		}
		if (request.method === "GET") return void response.writeHead(405).end();
		const call = JSON.parse(body);
		if (call.id === undefined) return void response.writeHead(202).end();
		const isFirst = call.method === "initialize";
		const session = id ?? `session-${count += 1}`;
		if (isFirst) sessions.set(session, true);
		const result = isFirst ? { protocolVersion: call.params.protocolVersion, capabilities: { tools: {} }, serverInfo: { name: "web", version: "1" } } : { tools: [] };
		response.writeHead(200, { "content-type": "application/json", "mcp-session-id": session }).end(JSON.stringify({ jsonrpc: "2.0", id: call.id, result }));
	});
});
await new Promise((done) => web.listen(0, "127.0.0.1", done));

const isRunning = (pid) => { try { process.kill(pid, 0); return true; } catch { return false; } };

async function quit(name, { servers, change = () => {}, leave = "quit", hasMovingMouse = false }) {
	const home = join(root, name);
	const [agent, work, temporary] = ["agent", "work", "tmp"].map((folder) => join(home, folder));
	for (const folder of [agent, work, temporary]) mkdirSync(folder, { recursive: true });
	const program = join(home, "pi-coding-agent");
	copyFileSync(app, program);
	writeFileSync(join(agent, "mcp.json"), JSON.stringify({ mcpServers: servers(home) }));
	writeFileSync(join(agent, "settings.json"), JSON.stringify({ theme: "dark", quietStartup: true }));
	const env = { HOME: home, USER: "test", PATH: `${dirname(process.execPath)}:/usr/bin:/bin`, TMPDIR: temporary, TERM: "xterm-256color", LANG: "en_US.UTF-8", PI_CODING_AGENT_DIR: agent, PI_OFFLINE: "1", PI_CLAUDE_CLI_COMMAND: "/nonexistent/claude" };
	const screen = new Screen(repository, { command: [program, "-ne"], cwd: work, root: home, cols: 100, rows: 30, env });
	try {
		await screen.first;
		await screen.settled();
		await sleep(1500);
		const opened = sessions.size;
		change(program);
		if (leave === "quit") { screen.send("/quit"); await sleep(300); }
		const mouse = hasMovingMouse ? setInterval(() => { if (screen.modes.has(mouseMoveMode)) screen.send("\x1b[<35;20;10M"); }, mousePauseMs) : null;
		if (mouse) await sleep(slowAnswerMs);
		const begun = performance.now();
		if (leave === "quit") screen.send("\r"); else screen.hangup();
		await screen.until(() => !isRunning(screen.pid), serverLimitMs);
		clearInterval(mouse);
		return { ms: Math.round(performance.now() - begun), opened };
	} finally {
		await sleep(helperLimitMs);
		await screen.close();
	}
}

const webServers = () => Object.fromEntries(Array.from({ length: webCount }, (_, index) => [`web${index}`, { url: `http://127.0.0.1:${web.address().port}/mcp` }]));
const noted = (home) => join(home, "pids");
const localServers = (home) => Object.fromEntries(["normal", "stubborn"].map((mode) => [mode, { command: "/bin/sh", args: ["-c", 'echo $$ >> "$0"; exec node "$1" "$2"', noted(home), join(here, "mock-stdio.mjs"), mode] }]));
const pidsOf = (name) => readFileSync(noted(join(root, name)), "utf8").trim().split("\n").map(Number);

try {
	for (const leave of ["quit", "hangup"]) {
		const { ms, opened } = await quit(`web-${leave}`, { servers: webServers, leave });
		check(`${leave}: ${webCount} slow web servers do not hold it up`, ms < quickMs, `${ms} ms`);
		check(`${leave}: all of them are closed`, opened === webCount && sessions.size === 0, `${sessions.size} of ${opened} left`);
		sessions.clear();
		const local = await quit(`local-${leave}`, { servers: localServers, leave });
		const pids = pidsOf(`local-${leave}`);
		check(`${leave}: a stubborn local server does not hold it up`, local.ms < quickMs, `${local.ms} ms`);
		check(`${leave}: no local server is left`, pids.length === 2 && !pids.some(isRunning), `${pids.filter(isRunning).length} of ${pids.length} left`);
	}
	const moving = await quit("mouse", { servers: () => ({}), hasMovingMouse: true });
	check("quit: a moving mouse does not hold it up", moving.ms < quickMs, `${moving.ms} ms`);
	const changes = {
		deleted: (program) => rmSync(program),
		broken: (program) => { rmSync(program); writeFileSync(program, "#!/bin/sh\nexit 3\n", { mode: 0o755 }); },
		silent: (program) => { rmSync(program); writeFileSync(program, "#!/bin/sh\nexec sleep 60\n", { mode: 0o755 }); },
	};
	for (const [name, change] of Object.entries(changes)) {
		const { ms } = await quit(name, { servers: localServers, change });
		const pids = pidsOf(name);
		check(`app file ${name} while running: no local server is left`, pids.length === 2 && !pids.some(isRunning) && ms < serverLimitMs, `${pids.filter(isRunning).length} of ${pids.length} left, ${ms} ms`);
	}
} finally {
	web.closeAllConnections();
	web.close();
	rmSync(root, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
}
console.log(failures ? `${failures} failed` : "all passed");
process.exitCode = failures ? 1 : 0;
