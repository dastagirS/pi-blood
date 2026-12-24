import { spawn } from "node:child_process";
import { createInterface } from "node:readline";
import { createServer, exitWithOwner } from "./mock-core.mjs";

const mode = process.argv[2] ?? "normal";
const ownerPid = Number(process.argv[3] ?? process.ppid);
exitWithOwner(ownerPid);

if (mode === "sleeper") {
	process.on("SIGTERM", () => {});
	process.stdout.on("error", () => {});
} else {
	const stubborn = mode === "stubborn";
	const helper = stubborn || mode === "orphan" ? spawn(process.execPath, [process.argv[1], "sleeper", String(ownerPid)], { stdio: "ignore" }) : undefined;
	if (stubborn) process.on("SIGTERM", () => {});
	if (mode === "reject") {
		process.stderr.write("cannot start: missing licence\n");
		process.exit(4);
	}
	const server = createServer({ childPid: helper?.pid, loop: mode === "loop", ...(mode === "old" ? { version: "2024-11-05" } : {}), ...(mode === "future" ? { version: "2099-01-01" } : {}) });
	const asked = new Map();
	let nextId = 1;
	const raw = (line) => process.stdout.write(`${line}\n`);
	const send = (message) => raw(JSON.stringify(message));
	const notify = (method, params) => send({ jsonrpc: "2.0", method, ...(params ? { params } : {}) });
	const io = {
		raw,
		notify,
		broadcast: notify,
		ask: (method) =>
			new Promise((resolve) => {
				const id = `server-${nextId++}`;
				asked.set(id, resolve);
				send({ jsonrpc: "2.0", id, method });
			}),
		crash: () => {
			process.stderr.write("mock crashed on purpose\n");
			process.exit(3);
		},
	};
	const input = createInterface({ input: process.stdin });
	input.on("line", async (line) => {
		const message = JSON.parse(line);
		if (message.method === undefined) {
			asked.get(message.id)?.(message.result ?? message.error.code);
		} else if (message.id === undefined) {
			server.notified(message);
		} else if (mode !== "silent") {
			send(await server.answer(message, io));
		}
	});
	input.on("close", () => {
		if (!stubborn) process.exit(0);
	});
}
