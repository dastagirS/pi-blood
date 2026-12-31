import { copyFileSync, existsSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { createServer } from "node:http";
import { join } from "node:path";
import { sleep } from "../screen.mjs";

const mcpServer = join(import.meta.dirname, "../../mcp/test/mock-stdio.mjs");
const quickMs = 400;
const slowAnswerMs = 700;
const connectMs = 1500;
const helperLimitMs = 8000;
const endLimitMs = 15000;
const webCount = 10;
const mouseMoveMode = 1003;
const mousePauseMs = 10;
const isRunning = (pid) => { try { process.kill(pid, 0); return true; } catch { return false; } };

async function startWeb() {
	const sessions = new Set();
	let count = 0;
	const server = createServer((request, response) => {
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
			if (isFirst) count += 1;
			const session = id ?? `session-${count}`;
			if (isFirst) sessions.add(session);
			const result = isFirst ? { protocolVersion: call.params.protocolVersion, capabilities: { tools: {} }, serverInfo: { name: "web", version: "1" } } : { tools: [] };
			response.writeHead(200, { "content-type": "application/json", "mcp-session-id": session }).end(JSON.stringify({ jsonrpc: "2.0", id: call.id, result }));
		});
	});
	await new Promise((done) => server.listen(0, "127.0.0.1", done));
	return { sessions, url: `http://127.0.0.1:${server.address().port}/mcp`, close: () => { server.closeAllConnections(); server.close(); } };
}

const localServers = Object.fromEntries(["normal", "stubborn"].map((mode) => [mode, { command: "/bin/sh", args: ["-c", 'echo $$ >> "$HOME/pids"; exec node "$0" "$1"', mcpServer, mode] }]));

async function open(t, servers) {
	const place = t.place({ files: { "agent/mcp.json": { mcpServers: servers } } });
	const program = join(place.home, "pi-coding-agent");
	copyFileSync(t.command[0], program);
	t.command = [program];
	const session = await t.open({ place });
	await sleep(connectMs);
	return { session, program, pids: () => (existsSync(join(place.home, "pids")) ? readFileSync(join(place.home, "pids"), "utf8").trim().split("\n").map(Number) : []) };
}

async function leave(session, way) {
	if (way === "quit") { session.screen.send("/quit"); await sleep(300); }
	const begun = performance.now();
	if (way === "quit") session.screen.send("\r"); else session.screen.hangup();
	await session.screen.until(() => !isRunning(session.screen.pid), endLimitMs);
	return performance.now() - begun;
}

const isQuick = (t, ms) => t.check("it ends at once", ms < quickMs ? "" : `${ms.toFixed(0)} ms`, `${ms.toFixed(0)} ms`);

async function noneLeft(t, session, pids) {
	await session.screen.until(() => !pids().some(isRunning), helperLimitMs, { outlivesApp: true });
	t.check("no local server is left", pids().length === 2 && !pids().some(isRunning) ? "" : `${pids().filter(isRunning).length} of ${pids().length}`);
}

const changes = {
	deleted: (program) => rmSync(program),
	broken: (program) => { rmSync(program); writeFileSync(program, "#!/bin/sh\nexit 3\n", { mode: 0o755 }); },
	silent: (program) => { rmSync(program); writeFileSync(program, "#!/bin/sh\nexec sleep 60\n", { mode: 0o755 }); },
};

export const defaults = { noScreen: true, pi: false };
export const tests = {
	...Object.fromEntries(["quit", "hangup"].flatMap((way) => [
		[`${way} with ${webCount} slow web servers`, async (t) => {
			const web = await startWeb();
			try {
				const { session } = await open(t, Object.fromEntries(Array.from({ length: webCount }, (_, index) => [`web${index}`, { url: web.url }])));
				const opened = web.sessions.size;
				isQuick(t, await leave(session, way));
				await session.screen.until(() => web.sessions.size === 0, helperLimitMs, { outlivesApp: true });
				t.check("all of them are closed", opened === webCount && web.sessions.size === 0 ? "" : `${web.sessions.size} of ${opened} left`);
			} finally { web.close(); }
		}],
		[`${way} with a stubborn local server`, async (t) => {
			const { session, pids } = await open(t, localServers);
			isQuick(t, await leave(session, way));
			await noneLeft(t, session, pids);
		}],
	])),
	"quit with a moving mouse": async (t) => {
		const { session } = await open(t, {});
		const timer = setInterval(() => { if (session.screen.modes.has(mouseMoveMode)) session.screen.send("\x1b[<35;20;10M"); }, mousePauseMs);
		try { isQuick(t, await leave(session, "quit")); } finally { clearInterval(timer); }
	},
	...Object.fromEntries(Object.entries(changes).map(([name, change]) => [`quit after the program file was ${name}`, async (t) => {
		const { session, program, pids } = await open(t, localServers);
		change(program);
		const ms = await leave(session, "quit");
		t.check("it ends", ms < endLimitMs ? "" : "it still runs");
		await noneLeft(t, session, pids);
	}])),
};
