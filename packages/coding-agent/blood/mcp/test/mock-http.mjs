import { execFileSync } from "node:child_process";
import { randomUUID } from "node:crypto";
import { createServer as createHttpServer } from "node:http";
import { createServer as createHttpsServer } from "node:https";
import { createServer, exitWithOwner } from "./mock-core.mjs";

exitWithOwner(process.ppid);
process.stdin.on("end", () => process.exit(0)).on("error", () => process.exit(0)).resume();

const server = createServer();
const sessions = new Set();
const streams = new Set();
let flakyFailures = 2;
let lastHeaders = {};
let resumed;

const event = (message, id) => `${id ? `id: ${id}\nretry: 20\n` : ""}event: message\ndata: ${JSON.stringify(message)}\n\n`;

async function readBody(request) {
	const chunks = [];
	for await (const chunk of request) chunks.push(chunk);
	return Buffer.concat(chunks).toString("utf8");
}

async function post(request, response, url) {
	const message = JSON.parse(await readBody(request));
	lastHeaders = request.headers;
	if (url.pathname === "/auth") return response.writeHead(401).end("sign in first");
	if (url.pathname === "/flaky" && flakyFailures > 0) {
		flakyFailures--;
		return response.writeHead(503).end("warming up");
	}
	if (message.method === "initialize") {
		const id = randomUUID();
		sessions.add(id);
		response.setHeader("Mcp-Session-Id", id);
	} else if (!sessions.has(request.headers["mcp-session-id"])) {
		return response.writeHead(404).end("no such session");
	}
	if (message.id === undefined || message.method === undefined) {
		if (message.method) server.notified(message);
		return response.writeHead(202).end();
	}
	const name = message.params?.name;
	if (name === "echo" && message.params.arguments?.special === "headers") {
		const kept = Object.fromEntries(["authorization", "x-key", "user-agent", "mcp-protocol-version", "accept"].map((key) => [key, lastHeaders[key]]));
		return json(response, { jsonrpc: "2.0", id: message.id, result: { content: [{ type: "text", text: JSON.stringify(kept) }] } });
	}
	if (name === "echo" && message.params.arguments?.special === "expire") {
		sessions.clear();
		return json(response, await server.answer(message, {}));
	}
	if (name === "echo" && message.params.arguments?.special === "sessions") {
		return json(response, { jsonrpc: "2.0", id: message.id, result: { content: [{ type: "text", text: String(sessions.size) }] } });
	}
	if (name === "echo" && message.params.arguments?.special === "status") return response.writeHead(500).end("broken inside");
	if (name === "echo" && message.params.arguments?.special === "resume") {
		resumed = await server.answer(message, {});
		response.writeHead(200, { "content-type": "text/event-stream" });
		return response.end("id: resume-1\nretry: 20\ndata:\n\n");
	}
	if (name === "echo" && message.params.arguments?.special === "flood") {
		response.writeHead(200, { "content-type": "text/event-stream" });
		response.write("\n".repeat(20 * 1024 * 1024));
		return response.end(event(await server.answer(message, {})));
	}
	if (name === "garbage") return response.writeHead(200, { "content-type": "application/json" }).end("{not json");
	if (name === "oversized") return response.writeHead(200, { "content-type": "application/json" }).end(JSON.stringify("x".repeat(17 * 1024 * 1024)));
	if (name === "crash") {
		response.writeHead(200, { "content-type": "application/json", "content-length": "1000" });
		response.write('{"jsonrpc"');
		return setTimeout(() => response.destroy(), 20);
	}
	if (name === "hang") {
		request.socket.on("close", () => server.cancelled.push("disconnected"));
		return undefined;
	}
	const streamed = name === "progress" || url.pathname === "/sse";
	if (!streamed) return json(response, await server.answer(message, httpIo(undefined)));
	response.writeHead(200, { "content-type": "text/event-stream; charset=utf-8" });
	response.write(": hello\r\n\r\n");
	response.end(event(await server.answer(message, httpIo(response))));
	return undefined;
}

function httpIo(response) {
	return {
		notify: (method, params) => response?.write(event({ jsonrpc: "2.0", method, params })),
		broadcast: (method) => {
			for (const stream of streams) stream.write(event({ jsonrpc: "2.0", method }));
		},
	};
}

function json(response, message) {
	response.writeHead(200, { "content-type": "application/json" }).end(JSON.stringify(message));
}

async function handle(request, response) {
	const url = new URL(request.url, "http://localhost");
	if (request.method === "POST") return post(request, response, url);
	if (request.method === "DELETE") {
		if (url.pathname === "/silent") return undefined;
		sessions.delete(request.headers["mcp-session-id"]);
		return response.writeHead(200).end();
	}
	if (request.headers["last-event-id"] === "resume-1" && resumed) {
		response.writeHead(200, { "content-type": "text/event-stream" });
		response.end(event(resumed));
		resumed = undefined;
		return undefined;
	}
	if (url.pathname === "/no-stream") return response.writeHead(405).end();
	response.writeHead(200, { "content-type": "text/event-stream" });
	response.write(": open\n\n");
	streams.add(response);
	response.on("close", () => streams.delete(response));
	return undefined;
}

const listener = (request, response) => {
	handle(request, response).catch((error) => {
		console.error(error);
		response.destroy();
	});
};
let certificate = "";
let web;
if (process.argv[2] === "tls") {
	const pem = execFileSync("openssl", ["req", "-x509", "-newkey", "ec", "-pkeyopt", "ec_paramgen_curve:prime256v1", "-nodes", "-days", "2", "-subj", "/CN=localhost", "-addext", "subjectAltName=DNS:localhost", "-addext", "basicConstraints=critical,CA:FALSE", "-keyout", "-", "-out", "-"], { stdio: ["ignore", "pipe", "ignore"] }).toString();
	certificate = pem.slice(pem.indexOf("-----BEGIN CERTIFICATE-----"));
	web = createHttpsServer({ key: pem, cert: certificate, minVersion: "TLSv1.3" }, listener);
} else {
	web = createHttpServer(listener);
}
web.listen(0, "127.0.0.1", () => console.log(JSON.stringify({ port: web.address().port, certificate })));
