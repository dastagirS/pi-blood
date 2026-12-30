import { spawn } from "node:child_process";
import { mkdirSync, mkdtempSync, readFileSync, readdirSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { createServer } from "node:http";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { zstdDecompressSync } from "node:zlib";

const [appPath, piPath] = process.argv.slice(2);
if (!appPath || !piPath) {
	console.error("usage: node strict-tools.mjs <app> <path to pi's dist/bundle/cli.js>");
	process.exit(2);
}
const LIMIT_MS = 30000;
const SHOWN = 400;
const root = realpathSync(mkdtempSync(join(tmpdir(), "pi-strict-")));
const pi = resolve(piPath);
const encoded = (value) => Buffer.from(JSON.stringify(value)).toString("base64url");
const codexKey = `${encoded({ alg: "none" })}.${encoded({ "https://api.openai.com/auth": { chatgpt_account_id: "test" } })}.x`;
const bedrock = { env: { AWS_BEDROCK_SKIP_AUTH: "1", AWS_REGION: "us-east-1", AWS_BEDROCK_FORCE_HTTP1: "1" }, model: "anthropic.claude-sonnet-5" };
const refusal = "Too many strict tools (32). The maximum number of strict tools supported is 20.";
const claudeError = (message) => JSON.stringify({ type: "error", error: { type: "invalid_request_error", message } });
const claude = { api: "anthropic-messages", model: "claude-x", compat: { supportsStrictTools: true } };
const mcpServer = join(dirname(fileURLToPath(import.meta.url)), "../../mcp/test/mock-stdio.mjs");
const GENERATED_TOOLS = 150;
let seed = 7;
const below = (limit) => {
	seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0;
	return Math.floor((seed / 2 ** 32) * limit);
};
const pick = (items) => items[below(items.length)];
const KEYWORDS = [["minimum", 1], ["maxItems", 3], ["minItems", 1], ["minItems", 2], ["format", "email"], ["format", "phone"], ["pattern", "^a"], ["$ref", "#/x"], ["oneOf", []], ["not", {}], ["description", "text \"q\" \u00e9"], ["default", null], ["enum", ["a", null]], ["enum", ["a", 1.50, 1e21]], ["const", null], ["title", "t"]];
function schemaOf(depth) {
	const schema = {};
	const kind = pick(["string", "number", "boolean", "null", "object", "object", "array", "union", "list", "none"]);
	if (kind === "union") schema.anyOf = Array.from({ length: below(4) }, () => schemaOf(depth + 1));
	else if (kind === "list") schema.type = pick([["string", "null"], ["object", "null"], ["number"]]);
	else if (kind !== "none") schema.type = kind;
	if (kind === "object" && depth < 3) Object.assign(schema, objectOf(depth + 1));
	if (kind === "array" && below(5) > 0) schema.items = below(12) === 0 ? [schemaOf(depth + 1)] : schemaOf(depth + 1);
	if (below(7) === 0) Object.assign(schema, Object.fromEntries([pick(KEYWORDS)]));
	return below(40) === 0 ? pick([true, false]) : schema;
}
function objectOf(depth) {
	const names = ["b", "a", "10", "2", "x y", "\u00e9"].filter(() => below(2) === 0);
	const properties = Object.fromEntries(names.map((name) => [name, schemaOf(depth)]));
	const required = below(3) === 0 ? {} : { required: names.filter(() => below(2) === 0).concat(below(25) === 0 ? ["other"] : []) };
	return { ...(below(12) === 0 ? {} : { properties }), ...required, ...(below(4) === 0 ? { additionalProperties: pick([false, false, false, true, { type: "string" }]) } : {}) };
}
const extensionOf = (tools) => `export default function (pi) { for (const tool of ${JSON.stringify(tools)}) pi.registerTool({ label: tool.name, description: "d", execute: async () => ({ content: [] }), ...tool }); }`;
const plainSchema = { type: "object", properties: { a: { type: "string" }, b: { type: "number" } }, required: ["a"] };
const ask = (strict) => ({ type: "json_schema", strict });
const VALUES = [ask("prefer"), ask("require"), ask("PREFER"), ask(7), ask(null), { type: "json_schema" }, { strict: "prefer" }, { type: "other", strict: "require" }, false, null, true, "prefer", 5, [], {}, [ask("prefer")]];
const valueTools = VALUES.map((constrainedSampling, index) => ({ name: `value_${index}`, parameters: plainSchema, constrainedSampling }));
const generated = Array.from({ length: GENERATED_TOOLS }, (_, index) => ({ name: `made_${index}`, parameters: { type: "object", ...objectOf(0) }, constrainedSampling: ask("prefer") }));
const strictModel = { api: "openai-completions", compat: { supportsStrictMode: true } };
const REASONS = [
	{ type: "string" }, {}, { type: "object", properties: { a: true } }, { type: "object", properties: { a: [] } }, { type: "object", properties: { a: { type: "array", items: [{ type: "string" }] } } },
	{ type: "object", properties: { a: { $ref: "x" } } }, { type: "object", properties: { a: { anyOf: [] } } }, { type: "object", properties: { a: { anyOf: [{ type: "object" }] } } }, { type: "object", properties: { a: {} } },
	{ type: "object", additionalProperties: true }, { type: "object", properties: [] }, { type: "object", required: "a" }, { type: "object", required: ["b"], properties: { a: { type: "string" } } },
	{ type: "object", properties: { a: { type: "string", properties: {} }, b: { oneOf: [] } } }, { type: "object", properties: { b: { oneOf: [] }, a: { type: "string", properties: {} } } },
];
const requireTool = (parameters) => [{ name: "needs", parameters, constrainedSampling: ask("require") }];
const cases = [
	{ ...strictModel, name: "values of extensions", tools: valueTools },
	{ api: "openai-completions", name: "values without strict mode", tools: valueTools.filter((tool) => tool.constrainedSampling?.strict !== "require" || tool.constrainedSampling.type !== "json_schema") },
	{ api: "pi-messages", name: "values passed on", tools: valueTools },
	{ api: "anthropic-messages", model: "claude-x", compat: { supportsStrictTools: true }, name: "values, refused", tools: valueTools, body: JSON.stringify({ type: "error", error: { type: "invalid_request_error", message: "The compiled grammar is too large" } }) },
	{ ...strictModel, name: "generated schemas", tools: generated },
	{ api: "anthropic-messages", model: "claude-x", compat: { supportsStrictTools: true }, name: "generated schemas", tools: generated },
	{ api: "openai-completions", name: "required without strict mode", tools: requireTool(plainSchema) },
	{ api: "anthropic-messages", model: "claude-x", compat: { supportsStrictTools: true }, name: "required, refused keyword", tools: requireTool({ type: "object", properties: { a: { type: "number", minimum: 1 } } }) },
	...REASONS.map((parameters) => ({ ...strictModel, name: `required ${JSON.stringify(parameters)}`, tools: requireTool(parameters) })),
	{ ...strictModel, name: "MCP tools", mcp: true },
	{ api: "anthropic-messages", model: "claude-x", compat: { supportsStrictTools: true }, name: "schema not followed, retried", unfollowed: true, prompts: ["one", "two"], retry: true },
	...[undefined, true, false].flatMap((flag) => {
		const compat = flag === undefined ? undefined : { supportsStrictMode: flag };
		return [
			{ api: "openai-completions", compat }, { api: "openai-responses", compat }, { api: "openai-codex-responses", compat, key: codexKey }, { api: "azure-openai-responses", compat },
			{ api: "google-generative-ai", compat, model: "gemini-2.5-flash" }, { api: "google-generative-ai", compat, model: "gemini-3-pro" }, { api: "google-interactions", compat, model: "gemini-3-pro", modelHeaders: { Authorization: "Bearer test" } },
			{ api: "bedrock-converse-stream", compat, ...bedrock }, { api: "mistral-conversations", compat, model: "mistral-large-latest" }, { api: "pi-messages", compat },
		];
	}),
	{ api: "anthropic-messages", model: "claude-x" },
	claude,
	{ ...claude, name: "refused, then answered", body: claudeError(refusal), prompts: ["one", "two"] },
	{ ...claude, name: "another error", body: claudeError("messages: this field is wrong") },
	{ api: "bedrock-converse-stream", compat: { supportsStrictMode: true }, ...bedrock, name: "refused", body: JSON.stringify({ message: refusal }), headers: { "x-amzn-errortype": "ValidationException" } },
];

let entry;
let bodies = [];
const server = createServer((request, response) => {
	const parts = [];
	request.on("data", (data) => parts.push(data));
	request.on("end", () => {
		const bytes = Buffer.concat(parts);
		const text = (request.headers["content-encoding"] === "zstd" ? zstdDecompressSync(bytes) : bytes).toString("utf8");
		if (!text.startsWith("{")) return void response.writeHead(404).end();
		const body = JSON.parse(text);
		bodies.push(body);
		const isStrict = JSON.stringify(body.tools ?? body.toolConfig ?? "").includes('"strict":true');
		if (entry.prompts && (!isStrict || entry.unfollowed)) {
			response.writeHead(200, { "content-type": "text/event-stream" });
			for (const event of [{ type: "message_start", message: { id: "m", model: "claude-x", usage: { input_tokens: 1, output_tokens: 0 } } }, { type: "content_block_start", index: 0, content_block: { type: "text", text: "" } }, { type: "content_block_delta", index: 0, delta: { type: "text_delta", text: "ok" } }, { type: "content_block_stop", index: 0 }, { type: "message_delta", delta: { stop_reason: isStrict ? "schema_enforcement_failed" : "end_turn" }, usage: { output_tokens: 1 } }, { type: "message_stop" }]) response.write(`event: ${event.type}\ndata: ${JSON.stringify(event)}\n\n`);
			return void response.end();
		}
		response.writeHead(400, { "content-type": "application/json", ...entry.headers }).end(entry.body ?? '{"error":{"message":"refused"}}');
	});
});
await new Promise((done) => server.listen(0, "127.0.0.1", done));
const url = `http://127.0.0.1:${server.address().port}/v1`;

const strictParts = ({ name, description, parameters, parametersJsonSchema, input_schema: input, inputSchema, strict, constrainedSampling }) => ({ name, description, schema: parameters ?? parametersJsonSchema ?? input ?? inputSchema?.json, strict, constrainedSampling });
function toolsOf(body) {
	const system = body.context?.messages.find((message) => message.toolsAdded);
	const tools = system?.toolsAdded ?? body.toolConfig?.tools?.map((tool) => tool.toolSpec) ?? body.tools?.[0]?.functionDeclarations ?? body.tools?.map((tool) => tool.function ?? tool) ?? [];
	return { tools: tools.map(strictParts).sort((first, second) => (first.name < second.name ? -1 : 1)), mode: body.toolConfig?.functionCallingConfig };
}

async function run(kind) {
	const folder = join(root, kind);
	const [agent, work, temporary] = ["agent", "work", "tmp"].map((name) => join(folder, name));
	for (const path of [agent, work, temporary]) mkdirSync(path, { recursive: true });
	const model = { id: entry.model ?? "mock-a", name: "Mock", reasoning: false, input: ["text"], contextWindow: 200000, maxTokens: 4096, cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 }, ...(entry.compat && { compat: entry.compat }), ...(entry.modelHeaders && { headers: entry.modelHeaders }) };
	writeFileSync(join(agent, "models.json"), JSON.stringify({ providers: { mock: { baseUrl: url, apiKey: entry.key ?? "test", api: entry.api, models: [model] } } }));
	writeFileSync(join(agent, "settings.json"), JSON.stringify({ defaultProvider: "mock", defaultModel: model.id, retry: { enabled: entry.retry === true, baseDelayMs: 20 } }));
	if (entry.tools) {
		mkdirSync(join(agent, "extensions"));
		writeFileSync(join(agent, "extensions/tools.js"), extensionOf(entry.tools));
	}
	if (entry.mcp) writeFileSync(join(agent, "mcp.json"), JSON.stringify({ mcpServers: { mock: { command: process.execPath, args: [mcpServer], exposure: "direct" } } }));
	const env = { HOME: folder, USER: "test", PATH: `${dirname(process.execPath)}:/usr/bin:/bin`, TMPDIR: temporary, LANG: "en_US.UTF-8", PI_CODING_AGENT_DIR: agent, PI_OFFLINE: "1", PI_CLAUDE_CLI_COMMAND: "/nonexistent/claude", PI_PACKAGE_DIR: dirname(dirname(dirname(pi))), ...entry.env };
	bodies = [];
	const args = ["--tools", `read,bash,edit,write,ls,${entry.mcp ? "mcp__*" : "value_*,made_*,needs"}`, "-p", ...(entry.prompts ?? ["hi"])];
	const child = spawn(kind === "pi" ? process.execPath : resolve(appPath), kind === "pi" ? [pi, ...args] : args, { cwd: work, env, stdio: ["ignore", "ignore", "pipe"] });
	let errors = "";
	child.stderr.on("data", (data) => { errors += data; });
	const timer = setTimeout(() => child.kill("SIGKILL"), LIMIT_MS);
	const code = await new Promise((done) => child.on("close", done));
	clearTimeout(timer);
	const saved = readdirSync(join(agent, "sessions"), { recursive: true }).filter((name) => name.endsWith(".jsonl")).flatMap((name) => readFileSync(join(agent, "sessions", name), "utf8").split("\n").filter(Boolean).map((line) => JSON.parse(line)));
	const declared = saved.flatMap((line) => line.message?.toolsAdded ?? []).map((tool) => [tool.name, tool.constrainedSampling]).sort();
	rmSync(folder, { recursive: true, force: true });
	const reason = /Tool "needs" requires[^\n]*/.exec(errors)?.[0] ?? "";
	return { code, errors, reason, sent: bodies.map(toolsOf), declared };
}

let failures = 0;
try {
	for (entry of cases) {
		const [theirs, own] = [await run("pi"), await run("app")];
		const name = `${entry.api} ${entry.model ?? ""} ${JSON.stringify(entry.compat ?? {})} ${entry.name ?? ""}`;
		const problems = [];
		if (theirs.sent.length === 0 && !theirs.reason) problems.push(`pi sent nothing: ${theirs.errors.slice(0, SHOWN)}`);
		if (theirs.sent.length !== own.sent.length) problems.push(`requests: pi ${theirs.sent.length}, app ${own.sent.length} ${own.errors.slice(0, SHOWN)}`);
		if (theirs.code !== own.code) problems.push(`exit code: pi ${theirs.code}, app ${own.code}`);
		for (const key of ["reason", "sent", "declared"]) {
			const [first, second] = [JSON.stringify(theirs[key]), JSON.stringify(own[key])];
			let at = 0;
			while (at < first.length && first[at] === second[at]) at += 1;
			if (first !== second) problems.push(`${key}\n    pi  ${first.slice(Math.max(0, at - 60), at + SHOWN)}\n    app ${second.slice(Math.max(0, at - 60), at + SHOWN)}`);
		}
		if (problems.length > 0) failures += 1;
		const strict = theirs.sent.map(({ tools }) => tools.filter((tool) => tool.strict === true).length).join(", ");
		console.log(`${problems.length === 0 ? "ok  " : "FAIL"} ${name} (requests ${theirs.sent.length}, strict tools ${strict})${problems.map((problem) => `\n  ${problem}`).join("")}`);
	}
} finally {
	server.closeAllConnections();
	server.close();
	rmSync(root, { recursive: true, force: true });
}
console.log(failures ? `${failures} failed` : "all passed");
process.exitCode = failures ? 1 : 0;
