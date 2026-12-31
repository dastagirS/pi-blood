import { readdirSync, readFileSync } from "node:fs";
import { createServer } from "node:http";
import { join } from "node:path";
import { zstdDecompressSync } from "node:zlib";

const encoded = (value) => Buffer.from(JSON.stringify(value)).toString("base64url");
const codexKey = `${encoded({ alg: "none" })}.${encoded({ "https://api.openai.com/auth": { chatgpt_account_id: "test" } })}.x`;
const bedrock = { env: { AWS_BEDROCK_SKIP_AUTH: "1", AWS_REGION: "us-east-1", AWS_BEDROCK_FORCE_HTTP1: "1" }, model: "anthropic.claude-sonnet-5" };
const refusal = "Too many strict tools (32). The maximum number of strict tools supported is 20.";
const claudeError = (message) => JSON.stringify({ type: "error", error: { type: "invalid_request_error", message } });
const claude = { api: "anthropic-messages", model: "claude-x", compat: { supportsStrictTools: true } };
const mcpServer = join(import.meta.dirname, "../../mcp/test/mock-stdio.mjs");
const GENERATED_TOOLS = 60;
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

const strictParts = ({ name, description, parameters, parametersJsonSchema, input_schema: input, inputSchema, strict, constrainedSampling }) => ({ name, description, schema: parameters ?? parametersJsonSchema ?? input ?? inputSchema?.json, strict, constrainedSampling });
function toolsOf(body) {
	const system = body.context?.messages.find((message) => message.toolsAdded);
	const tools = system?.toolsAdded ?? body.toolConfig?.tools?.map((tool) => tool.toolSpec) ?? body.tools?.[0]?.functionDeclarations ?? body.tools?.map((tool) => tool.function ?? tool) ?? [];
	return { tools: tools.map(strictParts).sort((first, second) => (first.name < second.name ? -1 : 1)), mode: body.toolConfig?.functionCallingConfig };
}


async function startServer(entry) {
	const bodies = [];
	const server = createServer((request, response) => {
		const pieces = [];
		request.on("data", (data) => pieces.push(data));
		request.on("end", () => {
			const bytes = Buffer.concat(pieces);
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
	return { bodies, url: `http://127.0.0.1:${server.address().port}/v1`, close: () => { server.closeAllConnections(); server.close(); } };
}

export const defaults = { noScreen: true };
export const tests = Object.fromEntries(cases.map((entry) => [`${entry.api} ${entry.model ?? ""} ${JSON.stringify(entry.compat ?? {})} ${entry.name ?? ""}`.replaceAll(/ +/g, " ").trim(), async (t) => {
	const server = await startServer(entry);
	try {
		const model = { id: entry.model ?? "mock-a", name: "Mock", reasoning: false, input: ["text"], contextWindow: 200000, maxTokens: 4096, cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 }, ...(entry.compat && { compat: entry.compat }), ...(entry.modelHeaders && { headers: entry.modelHeaders }) };
		const place = t.place({ env: entry.env, files: {
			"agent/models.json": { providers: { mock: { baseUrl: server.url, apiKey: entry.key ?? "test", api: entry.api, models: [model] } } },
			"agent/settings.json": { defaultProvider: "mock", defaultModel: model.id, retry: { enabled: entry.retry === true, baseDelayMs: 20 } },
			...(entry.tools && { "agent/extensions/tools.js": extensionOf(entry.tools) }),
			...(entry.mcp && { "agent/mcp.json": { mcpServers: { mock: { command: process.execPath, args: [mcpServer], exposure: "direct" } } } }),
		} });
		const { code, err } = await t.run(["--tools", `read,bash,edit,write,ls,${entry.mcp ? "mcp__*" : "value_*,made_*,needs"}`, "-p", ...(entry.prompts ?? ["hi"])], { place });
		const saved = readdirSync(join(place.agent, "sessions"), { recursive: true }).filter((name) => name.endsWith(".jsonl")).flatMap((name) => readFileSync(join(place.agent, "sessions", name), "utf8").split("\n").filter(Boolean).map((line) => JSON.parse(line)));
		const reason = /Tool "needs" requires[^\n]*/.exec(err)?.[0] ?? "";
		t.check("something was sent or refused", server.bodies.length > 0 || reason ? "" : err.slice(0, 400));
		t.same("answer", { code, reason });
		t.same("sent", server.bodies.map(toolsOf));
		t.same("saved", saved.flatMap((line) => line.message?.toolsAdded ?? []).map((tool) => [tool.name, tool.constrainedSampling ?? null]).sort());
	} finally {
		server.close();
	}
}]));
