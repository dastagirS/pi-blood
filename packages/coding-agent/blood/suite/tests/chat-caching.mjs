import { createServer } from "node:http";

const png = "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==";
const long = { PI_CACHE_RETENTION: "long" };
const megabytes = (count) => "many words é ".repeat(count * 74_000);
const chatEvents = (delta, reason) => [{ id: "c", object: "chat.completion.chunk", created: 1, model: "m", choices: [{ index: 0, delta, finish_reason: null }] }, { id: "c", object: "chat.completion.chunk", created: 1, model: "m", choices: [{ index: 0, delta: {}, finish_reason: reason }], usage: { prompt_tokens: 20, completion_tokens: 3, total_tokens: 23 } }];
const callOf = (path) => ({ tool_calls: [{ index: 0, id: "call_1", type: "function", function: { name: "read", arguments: JSON.stringify({ path }) } }] });

const claudeEvents = (text) => [
	{ type: "message_start", message: { id: "m", model: "m", usage: { input_tokens: 10, output_tokens: 0 } } }, { type: "content_block_start", index: 0, content_block: { type: "text", text: "" } },
	{ type: "content_block_delta", index: 0, delta: { type: "text_delta", text } }, { type: "content_block_stop", index: 0 }, { type: "message_delta", delta: { stop_reason: "end_turn" }, usage: { output_tokens: 5 } }, { type: "message_stop" },
];
const responsesEvents = (text) => {
	const item = { type: "message", id: "msg", role: "assistant", status: "completed", content: [{ type: "output_text", text, annotations: [] }] };
	return [
		{ type: "response.created", response: { id: "r", status: "in_progress" } }, { type: "response.output_item.added", output_index: 0, item: { ...item, status: "in_progress", content: [] } }, { type: "response.content_part.added", item_id: "msg", output_index: 0, content_index: 0, part: { type: "output_text", text: "", annotations: [] } },
		{ type: "response.output_text.delta", item_id: "msg", output_index: 0, content_index: 0, delta: text }, { type: "response.output_item.done", output_index: 0, item }, { type: "response.completed", response: { id: "r", status: "completed", output: [item], usage: { input_tokens: 9, output_tokens: 2, total_tokens: 11 } } },
	];
};
const googleEvents = (text) => [{ candidates: [{ content: { role: "model", parts: [{ text }] }, finishReason: "STOP" }], usageMetadata: { promptTokenCount: 9, candidatesTokenCount: 2, totalTokenCount: 11 } }];

/** Answers each request with the next list of events, or refuses it when there is none. */
async function serve(t, replies) {
	const bodies = [];
	const server = createServer((request, response) => {
		const pieces = [];
		request.on("data", (data) => pieces.push(data));
		request.on("end", () => {
			const text = Buffer.concat(pieces).toString("utf8");
			if (!text.startsWith("{")) return void response.writeHead(404).end();
			bodies.push(JSON.parse(text));
			const events = replies[bodies.length - 1];
			if (!events) return void response.writeHead(400, { "content-type": "application/json" }).end('{"error":{"message":"refused"},"message":"refused"}');
			response.writeHead(200, { "content-type": "text/event-stream" });
			for (const event of events) response.write(`${event.type ? `event: ${event.type}\n` : ""}data: ${JSON.stringify(event)}\n\n`);
			response.end(events[0].object ? "data: [DONE]\n\n" : undefined);
		});
	});
	await new Promise((done) => server.listen(0, "127.0.0.1", done));
	t.atEnd(() => { server.closeAllConnections(); server.close(); });
	return { bodies, url: `http://127.0.0.1:${server.address().port}` };
}

async function asks(t, { provider = "mine", api = "openai-completions", model = {}, env = {}, path = "", files = {}, replies = [], prompts = ["one"] }) {
	const server = await serve(t, replies);
	const place = t.place({ env, files: {
		...files,
		"agent/models.json": { providers: { [provider]: { baseUrl: `${server.url}${path}`, apiKey: "test", api, models: [{ id: "m", name: "M", reasoning: false, input: ["text", "image"], contextWindow: 9_000_000, maxTokens: 4096, cost: { input: 1, output: 1, cacheRead: 1, cacheWrite: 1 }, ...model }] } } },
		"agent/settings.json": { defaultProvider: provider, defaultModel: model.id ?? "m", retry: { enabled: false }, images: { autoResize: false } },
	} });
	const { code, out, err } = await t.run(["-p", ...prompts], { place });
	const plain = server.bodies.map((body) => JSON.parse(place.plain(JSON.stringify(body))));
	return { code, out: out.trim(), err, bodies: plain.map(({ session_id, prompt_cache_key: key, ...body }) => ({ ...body, hasKey: key !== undefined })) };
}

const marks = (options) => ({ noScreen: true, async run(t) {
	const { code, bodies } = await asks(t, options);
	t.check("something was sent", bodies.length > 0 ? "" : "nothing");
	t.same("sent", { code, bodies });
} });
const claude = { provider: "openrouter", model: { id: "anthropic/claude-x" } };
const picture = { "work/dot.png": Buffer.from(png, "base64") };
const withImage = { files: picture, replies: [chatEvents(callOf("dot.png"), "tool_calls"), chatEvents({ content: "seen" }, "stop"), chatEvents({ content: "done" }, "stop")], prompts: ["look", "two"] };
const bedrock = (id, name = id, env = {}) => marks({ api: "bedrock-converse-stream", model: { id, name }, env: { AWS_BEDROCK_SKIP_AUTH: "1", AWS_REGION: "us-east-1", AWS_BEDROCK_FORCE_HTTP1: "1", ...env } });
const large = (options) => ({ noScreen: true, async run(t) { const { code, out, err } = await asks(t, options); t.same("answer", { code, out, err }); } });

export const tests = {
	"openrouter claude": marks({ ...claude, replies: [chatEvents({ content: "first" }, "stop"), chatEvents({ content: "second" }, "stop")], prompts: ["one", "two"] }),
	"openrouter claude, a tool with a picture": marks({ ...claude, ...withImage }),
	"openrouter claude that sees no pictures": marks({ ...claude, model: { ...claude.model, input: ["text"] }, ...withImage }),
	"openrouter claude, a picture in the prompt": marks({ ...claude, files: picture, prompts: ["@dot.png", "what is it"] }),
	"openrouter claude, long": marks({ ...claude, env: long }),
	"openrouter, another model": marks({ provider: "openrouter", model: { id: "other/model" } }),
	"a model that asks for marks": marks({ model: { compat: { cacheControlFormat: "anthropic" } } }),
	"a model that asks for marks, no long ones": marks({ model: { compat: { cacheControlFormat: "anthropic", supportsLongCacheRetention: false } }, env: long }),
	"no marks, long": marks({ env: long }),
	"bedrock claude 5": bedrock("anthropic.claude-sonnet-5"),
	"bedrock claude 5, long": bedrock("anthropic.claude-sonnet-5", "S", long),
	"bedrock claude 4": bedrock("us.anthropic.claude-opus-4-1-20250805-v1:0"),
	"bedrock claude 3 opus": bedrock("anthropic.claude-3-opus-20240229-v1:0"),
	"bedrock nova": bedrock("amazon.nova-pro-v1:0"),
	"bedrock profile with a name": bedrock("arn:aws:bedrock:us-east-1:1:application-inference-profile/abc", "Claude Sonnet 4.5"),
	"bedrock profile, forced": bedrock("arn:aws:bedrock:us-east-1:1:application-inference-profile/abc", "Mine", { AWS_BEDROCK_FORCE_CACHE: "1" }),
	"3 MB in one piece": large({ replies: [chatEvents({ content: megabytes(3) }, "stop")] }),
	"5 MB in one piece": large({ replies: [chatEvents({ content: megabytes(5) }, "stop")] }),
	"3 MB in one piece, anthropic": large({ api: "anthropic-messages", replies: [claudeEvents(megabytes(3))] }),
	"3 MB in one piece, responses": large({ api: "openai-responses", replies: [responsesEvents(megabytes(3))] }),
	"3 MB in one piece, google": large({ api: "google-generative-ai", replies: [googleEvents(megabytes(3))] }),
	"many short paragraphs": { pi: false, answer({ text }, reply) { reply.text(text.includes("paragraphs") ? `${"some words\n\n".repeat(160_000)}END-OF-IT` : `heard ${text.split(" ").at(-1)}`); reply.end(); }, async run(t) {
		await t.session.command("show paragraphs");
		await t.sees("END-OF-IT", 8000);
		t.check("the chat can be used", await t.session.chatWorks());
	} },
	"a long tool call in one piece": large({ replies: [chatEvents({ tool_calls: [{ index: 0, id: "call_1", type: "function", function: { name: "write", arguments: JSON.stringify({ path: "big.txt", content: megabytes(2) }) } }] }, "tool_calls"), chatEvents({ content: "written" }, "stop")] }),
};
