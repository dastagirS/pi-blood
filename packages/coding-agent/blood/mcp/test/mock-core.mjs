import { setTimeout as sleep } from "node:timers/promises";

const LIFETIME_MS = 60_000;
const OWNER_CHECK_MS = 100;
const OVERSIZED_BYTES = 17 * 1024 * 1024;

const tool = (name, extra = {}) => ({ name, description: `Runs ${name}`, inputSchema: { type: "object", properties: {} }, ...extra });
const text = (value) => ({ content: [{ type: "text", text: value }] });

export function exitWithOwner(ownerPid) {
	setTimeout(() => process.exit(9), LIFETIME_MS);
	setInterval(() => {
		try {
			process.kill(ownerPid, 0);
		} catch {
			process.exit(9);
		}
	}, OWNER_CHECK_MS);
}

export function createServer(options = {}) {
	const cancelled = [];
	let clientInfo;
	const pages = [
		[tool("echo", { annotations: { readOnlyHint: true, title: "Echo" } }), tool("a-b"), tool("a_b")],
		[tool("bare", { description: undefined, inputSchema: {} }), tool("bad", { inputSchema: { type: "object", properties: { $x: { type: "string" } } } })],
		["progress", "fail", "rpc_error", "hang", "cancelled", "crash", "garbage", "oversized", "big", "env", "roots", "add_tool", "links", "pid"].map((name) => tool(name)),
	];

	async function call(params, io) {
		const args = params.arguments ?? {};
		switch (params.name) {
			case "echo":
				return text(JSON.stringify(args.special === "client" ? clientInfo : args));
			case "a-b":
				return text("dash");
			case "a_b":
				return text("underscore");
			case "bare":
				return { structuredContent: { ok: true } };
			case "progress":
				for (let step = 1; step <= 4; step++) {
					await sleep(args.delay ?? 10);
					io.notify("notifications/progress", { progressToken: params._meta.progressToken, progress: step, total: 4, ...(step === 4 ? { message: "almost" } : {}) });
				}
				await sleep(args.delay ?? 10);
				return text("progressed");
			case "fail":
				return { ...text("it broke"), isError: true };
			case "rpc_error":
				throw { code: -32602, message: "bad arguments" };
			case "hang":
				return new Promise(() => {});
			case "cancelled":
				return text(JSON.stringify(cancelled));
			case "crash":
				return io.crash();
			case "garbage":
				io.raw("this is not json");
				return text("after garbage");
			case "oversized":
				io.raw("x".repeat(OVERSIZED_BYTES));
				return text("after oversized");
			case "big":
				return text(`${"é".repeat(20_000)}\nend`);
			case "env":
				return text(String(process.env.MCP_TEST_VALUE));
			case "roots":
				return text(JSON.stringify([await io.ask("roots/list"), await io.ask("ping"), await io.ask("sampling/createMessage")]));
			case "add_tool":
				pages[2].push(tool("added"));
				io.broadcast("notifications/tools/list_changed");
				return text("added");
			case "links":
				return { content: [
					{ type: "resource_link", uri: "mock://one", name: "One", size: 2048 },
					{ type: "image", data: "AAAA", mimeType: "image/png" },
					{ type: "resource", resource: { uri: "mock://j", mimeType: "application/json", blob: Buffer.from("{}").toString("base64") } },
				] };
			case "pid":
				return text(String(options.childPid ?? process.pid));
			default:
				throw { code: -32602, message: `unknown tool ${params.name}` };
		}
	}

	async function result(method, params, io) {
		switch (method) {
			case "initialize":
				clientInfo = params.clientInfo;
				return {
					protocolVersion: options.version ?? params.protocolVersion,
					capabilities: { tools: { listChanged: true }, resources: {} },
					serverInfo: { name: "mock", version: "1.2.3" },
					instructions: "Mock rules:\nServes tests.",
				};
			case "ping":
				return {};
			case "tools/list": {
				const index = params?.cursor === undefined ? 0 : Number(params.cursor);
				if (options.loop) return { tools: [], nextCursor: "0" };
				return { tools: pages[index], ...(index + 1 < pages.length ? { nextCursor: String(index + 1) } : {}) };
			}
			case "tools/call":
				return call(params, io);
			case "resources/list":
				return params?.cursor === undefined
					? { resources: [{ uri: "mock://one", name: "One", _meta: {}, icons: [] }, { uri: "ui://app", name: "App" }], nextCursor: "next" }
					: { resources: [{ uri: "mock://two", name: "Two" }] };
			case "resources/read":
				return { contents: [{ uri: params.uri, text: `contents of ${params.uri}` }] };
			default:
				throw { code: -32601, message: `Method not found: ${method}` };
		}
	}

	return {
		cancelled,
		async answer(message, io) {
			try {
				return { jsonrpc: "2.0", id: message.id, result: await result(message.method, message.params, io) };
			} catch (error) {
				return { jsonrpc: "2.0", id: message.id, error: { code: error.code ?? -32603, message: error.message ?? "failed" } };
			}
		},
		notified(message) {
			if (message.method === "notifications/cancelled") cancelled.push(message.params.reason);
		},
	};
}
