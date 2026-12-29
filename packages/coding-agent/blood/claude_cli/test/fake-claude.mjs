#!/usr/bin/env node
import { appendFileSync, existsSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";

const folder = process.env.FAKE_CLAUDE_DIR;
if (!folder) {
	console.error("FAKE_CLAUDE_DIR is not set");
	process.exit(9);
}
const args = process.argv.slice(2);
const read = (name, fallback) => (existsSync(join(folder, name)) ? readFileSync(join(folder, name), "utf8").trim() : fallback);
const has = (name) => existsSync(join(folder, name));
const log = (event, fields = {}) => appendFileSync(join(folder, "log.jsonl"), `${JSON.stringify({ event, pid: process.pid, at: Date.now(), ...fields })}\n`);
const pause = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

if (args[0] === "--version") {
	log("version");
	await pause(Number(read("version-delay", "0")));
	console.log(`${read("version", "2.1.332")} (Claude Code)`);
	process.exit(0);
}
if (args[0] === "auth") {
	log("auth", { hasKey: "ANTHROPIC_API_KEY" in process.env });
	const login = read("login.json", '{"loggedIn":true,"subscriptionType":"max","email":"person@example.invalid"}');
	console.log(login);
	process.exit(login.includes('"loggedIn":true') ? 0 : 1);
}
if (args[0] === "update") {
	log("update");
	if (has("update-fails")) {
		console.error("update: no permission");
		process.exit(1);
	}
	writeFileSync(join(folder, "version"), read("next-version", "2.1.400"));
	console.log("updated");
	process.exit(0);
}

const flag = (name) => args[args.indexOf(name) + 1];
const controlled = ["ANTHROPIC_", "CLAUDE_CODE_", "CLAUDE_CONFIG", "DISABLE_", "ENABLE_", "MAX_MCP", "MCP_TOOL"];
log("start", {
	args,
	cwd: process.cwd(),
	prompt: args.includes("--system-prompt-file") ? readFileSync(flag("--system-prompt-file"), "utf8") : null,
	env: Object.fromEntries(Object.entries(process.env).filter(([name]) => controlled.some((start) => name.startsWith(start)))),
});
if (!process.env.FAKE_CLAUDE_KEEP) {
	const owner = process.ppid;
	setInterval(() => process.ppid !== owner && process.exit(7), 200).unref();
	setTimeout(() => process.exit(8), 120_000).unref();
}

const emit = (value) => process.stdout.write(`${JSON.stringify(value)}\n`);
const stream = (event) => emit({ type: "stream_event", event });
const server = args.includes("--mcp-config") ? Object.keys(JSON.parse(flag("--mcp-config")).mcpServers)[0] : undefined;
const waiting = new Map();
let requests = 0, rpc = 0, messages = 0, calls = 0, tools = [], turn, active = false, ignoresAll = false;
let messageId, flags = {};
const totals = { inputTokens: 0, outputTokens: 0, cacheReadInputTokens: 0, cacheCreationInputTokens: 0 };

const request = (body) => new Promise((resolve) => {
	const id = `fake-${++requests}`;
	waiting.set(id, resolve);
	emit({ type: "control_request", request_id: id, request: body });
});
const mcp = async (method, params, notification = false) => {
	const message = { jsonrpc: "2.0", method, ...(params ? { params } : {}), ...(notification ? {} : { id: rpc++ }) };
	return (await request({ subtype: "mcp_message", server_name: server, message }))?.mcp_response;
};
const listTools = async () => {
	tools = (await mcp("tools/list")).result.tools;
	log("tools", { tools });
};
const ready = (async () => {
	await pause(Number(read("start-delay", "0")));
	if (!server) return;
	await mcp("initialize", { protocolVersion: "2025-06-18", capabilities: {}, clientInfo: { name: "fake", version: "1" } });
	await mcp("notifications/initialized", undefined, true);
	await listTools();
})();

const begin = () => {
	messageId = `msg_${process.pid}_${++messages}`;
	stream({ type: "message_start", message: { id: messageId, usage: { input_tokens: 5, output_tokens: 0, cache_read_input_tokens: 100, cache_creation_input_tokens: 7, cache_creation: { ephemeral_1h_input_tokens: 7 } } } });
	totals.inputTokens += 5;
	totals.cacheReadInputTokens += 100;
	totals.cacheCreationInputTokens += 7;
};
const record = (block) => emit({ type: "assistant", message: { id: messageId, role: "assistant", content: [block] } });
const text = (index, value) => {
	stream({ type: "content_block_start", index, content_block: { type: "text", text: "" } });
	stream({ type: "content_block_delta", index, delta: { type: "text_delta", text: value } });
	record({ type: "text", text: flags.mismatch ? `${value}?` : value });
	stream({ type: "content_block_stop", index });
};
const thought = (index) => {
	stream({ type: "content_block_start", index, content_block: { type: "thinking", thinking: "", signature: "" } });
	stream({ type: "content_block_delta", index, delta: { type: "thinking_delta", thinking: "FAKE-THOUGHT" } });
	stream({ type: "content_block_delta", index, delta: { type: "signature_delta", signature: "FAKE-SIGNATURE" } });
	stream({ type: "content_block_stop", index });
};
const finish = (reason, details = null) => {
	stream({ type: "message_delta", delta: { stop_reason: reason, stop_details: details }, usage: { output_tokens: 3 } });
	totals.outputTokens += 3;
	stream({ type: "message_stop" });
	emit({ type: "rate_limit_event", rate_limit_info: { status: "allowed", rateLimitType: "five_hour", isUsingOverage: Boolean(flags.overage) } });
};
const result = (fields = {}) => {
	active = false;
	turn = undefined;
	emit({ type: "result", subtype: "success", is_error: false, usage: { input_tokens: 5, output_tokens: 3 }, modelUsage: { fake: totals }, ...fields });
};
const reply = (value) => { begin(); text(0, value); finish("end_turn"); result(); };

const listedName = (name) => tools.find((tool) => tool.name === name)?.name ?? tools.find((tool) => tool.name.startsWith(`${name.replace(/[^a-zA-Z0-9_-]/g, "_")}_`))?.name ?? name;
const useTools = async (wanted) => {
	const uses = wanted.map(({ name, input }, index) => ({ index, name: listedName(name), input, id: `toolu_${process.pid}_${++calls}` }));
	begin();
	if (flags.think) thought(0);
	const shift = flags.think ? 1 : 0;
	for (const use of uses) {
		const full = `mcp__${server}__${use.name}`;
		stream({ type: "content_block_start", index: use.index + shift, content_block: { type: "tool_use", id: use.id, name: full, input: {} } });
		stream({ type: "content_block_delta", index: use.index + shift, delta: { type: "input_json_delta", partial_json: JSON.stringify(use.input) } });
		record({ type: "tool_use", id: use.id, name: full, input: use.input });
		stream({ type: "content_block_stop", index: use.index + shift });
	}
	const interrupted = new Promise((_, reject) => { turn = reject; });
	interrupted.catch(() => {});
	finish("tool_use");
	const allowed = await Promise.race([Promise.all(uses.map((use) => request({ subtype: "can_use_tool", tool_name: `mcp__${server}__${use.name}`, input: use.input }))), interrupted]);
	log("allowed", { answers: allowed });
	if (allowed.some((answer) => answer?.behavior !== "allow")) return void (await interrupted);
	const answers = await Promise.race([Promise.all(uses.map((use) => mcp("tools/call", { name: use.name, arguments: use.input, _meta: { "claudecode/toolUseId": use.id } }))), interrupted]);
	log("results", { answers });
	const shown = answers.map((answer) => answer.result.content.map((block) => block.text ?? "<image>").join("")).join("|");
	const next = /then:(\S+)/.exec(flags.text);
	if (next && !flags.chained) {
		flags.chained = true;
		return useTools([{ name: next[1], input: {} }]);
	}
	reply(`TOOL-DONE ${shown.slice(0, 200)}`);
};

const start = async (value) => {
	active = true;
	flags = { text: value, overage: value.includes("overage"), mismatch: value.includes("mismatch"), think: value.includes("think") };
	log("turn", { text: value.slice(0, 200) });
	if (value.startsWith("<conversation>") || value.startsWith("# Conversation")) return reply("FAKE-SUMMARY");
	const many = /tools:(\S+)/.exec(value);
	const one = /tool:(\S+)(?: (\{.*\}))?/s.exec(value);
	const long = /long:(\d+)/.exec(value);
	if (many || one) {
		const wanted = many ? many[1].split(",").map((name) => ({ name, input: {} })) : [{ name: one[1], input: one[2] ? JSON.parse(one[2]) : { path: "a.txt" } }];
		return useTools(wanted).catch(() => result({ subtype: "error_during_execution", is_error: true }));
	}
	if (value.includes("silent") || value.includes("hang")) {
		turn = () => result({ subtype: "error_during_execution", is_error: true });
		if (value.includes("hang")) {
			begin();
			stream({ type: "content_block_start", index: 0, content_block: { type: "text", text: "" } });
			stream({ type: "content_block_delta", index: 0, delta: { type: "text_delta", text: "PARTIAL" } });
		}
		ignoresAll = value.includes("stubborn");
		return;
	}
	if (value.includes("chatter")) {
		for (let count = 0; count < 6; count++) {
			await pause(100);
			void mcp("ping");
		}
		return reply("CHATTER-DONE");
	}
	if (value.includes("die")) {
		begin();
		process.stderr.write("fake: simulated crash\n");
		return void setTimeout(() => process.exit(3), 20);
	}
	if (value.includes("refuse")) {
		begin();
		finish("refusal", { explanation: "FAKE-REFUSAL" });
		return result();
	}
	if (value.includes("cut-off")) {
		begin();
		text(0, "half");
		finish("max_tokens");
		return result();
	}
	if (value.includes("overflow")) return result({ is_error: true, subtype: "error_during_execution", result: "prompt is too long: 214315 tokens > 200000 maximum" });
	if (value.includes("busy-once") && !has("was-busy")) {
		writeFileSync(join(folder, "was-busy"), "1");
		return result({ is_error: true, subtype: "error_during_execution", result: "API Error: 529 Overloaded." });
	}
	if (value.includes("late-text")) return result({ result: "ONLY IN RESULT" });
	if (long) {
		begin();
		stream({ type: "content_block_start", index: 0, content_block: { type: "text", text: "" } });
		const line = "The quick brown fox jumps over the lazy dog, again and again.\n";
		for (let sent = 0; sent < Number(long[1]); sent += line.length) stream({ type: "content_block_delta", index: 0, delta: { type: "text_delta", text: line } });
		stream({ type: "content_block_stop", index: 0 });
		finish("end_turn");
		return result();
	}
	if (value.includes("drip")) {
		begin();
		stream({ type: "content_block_start", index: 0, content_block: { type: "text", text: "" } });
		stream({ type: "content_block_delta", index: 0, delta: { type: "text_delta", text: "streaming-now " } });
		for (let index = 0; index < 6000; index++) {
			stream({ type: "content_block_delta", index: 0, delta: { type: "text_delta", text: index % 40 === 39 ? "end.\n\n" : "some reply words " } });
			await pause(15);
		}
		stream({ type: "content_block_stop", index: 0 });
		finish("end_turn");
		return result();
	}
	if (value.includes("think")) {
		begin();
		thought(0);
		text(1, "FAKE-REPLY");
		finish("end_turn");
		return result();
	}
	reply("FAKE-REPLY");
};

const lastText = (content) => (typeof content === "string" ? content : (content.filter((block) => block.type === "text").at(-1)?.text ?? ""));
const answerModels = () => {
	const answers = JSON.parse(read("models.json", '[[{"value":"default","resolvedModel":"claude-sonnet-5","displayName":"Default"},{"value":"haiku","resolvedModel":"claude-haiku-4-5-20251001","displayName":"Haiku"}]]'));
	const count = Number(read("models-asked", "0"));
	writeFileSync(join(folder, "models-asked"), String(count + 1));
	return answers[Math.min(count, answers.length - 1)];
};
let confirming = false;
const handle = (message) => {
	if (ignoresAll) return;
	if (message.type === "control_response") {
		waiting.get(message.response.request_id)?.(message.response.response);
		return void waiting.delete(message.response.request_id);
	}
	if (message.type === "control_request") {
		log("control", { request: message.request });
		const succeed = (response) => emit({ type: "control_response", response: { subtype: "success", request_id: message.request_id, response } });
		if (message.request.subtype === "initialize") return succeed({ models: answerModels() });
		if (message.request.subtype === "interrupt") {
			succeed();
			return void turn?.(new Error("interrupted"));
		}
		if (message.request.subtype === "mcp_message") {
			succeed();
			return void (has("ignore-tools") || listTools());
		}
		if (has("refuse-control")) return emit({ type: "control_response", response: { subtype: "error", request_id: message.request_id, error: "no" } });
		return succeed();
	}
	log("message", { type: message.type, held: message.shouldQuery === false, model: message.message.model ?? null, content: message.message.content });
	if (message.type === "assistant") return;
	if (message.shouldQuery === false && !has("query-held")) {
		if (confirming) return;
		confirming = true;
		return void ready.then(() => setTimeout(() => {
			confirming = false;
			emit({ type: "result", subtype: "success", is_error: false, num_turns: 0 });
		}, 5));
	}
	void ready.then(() => start(lastText(message.message.content)));
};

let buffered = "";
process.stdin.setEncoding("utf8");
process.stdin.on("data", (chunk) => {
	buffered += chunk;
	const lines = buffered.split("\n");
	buffered = lines.pop();
	for (const line of lines) handle(JSON.parse(line));
});
process.stdin.on("end", () => {
	log("stdin-closed", { active });
	const leave = () => {
		if (active || ignoresAll) return void setTimeout(leave, 50);
		log("exit");
		process.exit(0);
	};
	leave();
});
process.stdout.on("error", () => process.exit(6));
