import { existsSync, readdirSync, readFileSync } from "node:fs";
import { createServer } from "node:http";
import { join } from "node:path";
import { keys, sleep } from "../lab.mjs";

const limitMs = 8000;
const quietMs = 3500;
const png = "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==";
const prices = { input: 3, output: 15, cacheRead: 0.3, cacheWrite: 3.75 };
const claude = { id: "claude-x", name: "Claude X", reasoning: true, input: ["text", "image"], contextWindow: 1_000_000, maxTokens: 4096, cost: prices, promptCache: { short: 12, long: 3600 }, compat: { forceAdaptiveThinking: true } };

async function startClaude(t, { cached = 400_000, status = 200, slowMs = 0 } = {}) {
	const bodies = [];
	const betas = [];
	const server = createServer((request, response) => {
		let text = "";
		request.on("data", (data) => { text += data; });
		request.on("end", async () => {
			const body = JSON.parse(text);
			bodies.push(body);
			betas.push(request.headers["anthropic-beta"] ?? "");
			const isRefresh = body.max_tokens === 1;
			if (isRefresh && slowMs) await sleep(slowMs);
			if (isRefresh && status !== 200) return void response.writeHead(status, { "content-type": "application/json" }).end('{"error":{"message":"refused"}}');
			const wanted = /^use (\w+) (\{.*\})/.exec(JSON.stringify(body.messages.at(-1).content).includes("use ls") && !JSON.stringify(body.messages.at(-1).content).includes("tool_result") ? 'use ls {"path":"."}' : "");
			const block = wanted ? [{ type: "tool_use", id: `call_${bodies.length}`, name: wanted[1], input: {} }, { type: "input_json_delta", partial_json: wanted[2] }] : [{ type: "text", text: "" }, { type: "text_delta", text: isRefresh ? "x" : `answer ${bodies.filter((sent) => sent.max_tokens !== 1).length}` }];
			response.writeHead(200, { "content-type": "text/event-stream" });
			for (const event of [
				{ type: "message_start", message: { id: "m", model: "claude-x", usage: { input_tokens: 10, output_tokens: 0, cache_read_input_tokens: cached, cache_creation_input_tokens: 500, cache_creation: { ephemeral_5m_input_tokens: 400, ephemeral_1h_input_tokens: 100 } } } },
				{ type: "content_block_start", index: 0, content_block: block[0] }, { type: "content_block_delta", index: 0, delta: block[1] }, { type: "content_block_stop", index: 0 },
				{ type: "message_delta", delta: { stop_reason: wanted ? "tool_use" : "end_turn" }, usage: { output_tokens: isRefresh ? 1 : 20 } }, { type: "message_stop" },
			]) response.write(`event: ${event.type}\ndata: ${JSON.stringify(event)}\n\n`);
			response.end();
		});
	});
	await new Promise((done) => server.listen(0, "127.0.0.1", done));
	t.atEnd(() => { server.closeAllConnections(); server.close(); });
	return { bodies, betas, url: `http://127.0.0.1:${server.address().port}` };
}

const optionsOf = (server, { change = {}, settings = {}, key = "test", env = {}, files = {} } = {}) => ({ env, files: {
	...files,
	"agent/models.json": { providers: { mine: { baseUrl: server.url, apiKey: key, api: "anthropic-messages", models: [{ ...claude, ...change }, { ...claude, id: "claude-y", name: "Claude Y" }] } } },
	"agent/settings.json": { defaultProvider: "mine", defaultModel: "claude-x", defaultThinkingLevel: "medium", theme: "dark", quietStartup: true, tuiMode: "fullscreen", compaction: { enabled: false, keepRecentTokens: 1 }, retry: { baseDelayMs: 50 }, warnings: { anthropicExtraUsage: false }, ...settings },
} });
const plainBody = (place, body) => {
	const plain = JSON.parse(place.plain(JSON.stringify({ ...body, metadata: undefined })));
	const tools = plain.tools?.map(({ eager_input_streaming, cache_control, ...tool }) => tool).sort((first, second) => (first.name < second.name ? -1 : 1));
	return { ...plain, tools, toolMarks: plain.tools?.map((tool) => tool.cache_control ?? null) };
};
const toolsSent = (body) => body.tools?.map(({ name, eager_input_streaming: eager }) => ({ name, eager }));
const entries = (place) => {
	const folder = join(place.agent, "sessions");
	return (existsSync(folder) ? readdirSync(folder, { recursive: true }).filter((name) => name.endsWith(".jsonl")) : []).flatMap((name) => readFileSync(join(folder, name), "utf8").trim().split("\n").map((line) => JSON.parse(line)));
};
const rounded = (usage) => ({ ...usage, cost: Object.fromEntries(Object.entries(usage.cost).map(([part, value]) => [part, typeof value === "number" ? Number(value.toFixed(9)) : value])) });
const marksOf = (body) => (JSON.stringify(body).match(/"cache_control"/g) ?? []).length;

const bodies = (more, ...args) => ({ noScreen: true, async run(t) {
	const server = await startClaude(t);
	const place = t.place(optionsOf(server, more));
	const { code, out, err } = await t.run(["-p", ...args], { place });
	t.same("answer", { code, out: out.trim(), err });
	t.same("sent", server.bodies.map((body) => plainBody(place, body)));
	t.same("tools as sent", { tools: server.bodies.map(toolsSent), betas: server.betas });
	t.check("at most four marks", server.bodies.every((body) => marksOf(body) <= 4) ? "" : "too many");
	t.same("usage", entries(place).filter((entry) => entry.message?.usage).map((entry) => rounded(entry.message.usage)));
} });

const hasRefresh = (server, count = 1) => () => server.bodies.filter((body) => body.max_tokens === 1).length >= count;
async function waits(accept, limit) { const end = performance.now() + limit; while (!accept() && performance.now() < end) await sleep(20); return accept(); }

const warms = (more, run, serverOptions) => ({ noScreen: true, async run(t) {
	const server = await startClaude(t, serverOptions);
	const options = optionsOf(server, more);
	t.session = await t.open({ ...options, rows: 60, waits: false });
	await t.sees("claude-x", limitMs);
	await t.settle();
	await run(t, server);
} });
const statusOf = async (t) => { await t.say("/session"); return t.session.snapshot({ looks: false }).rows.join("\n").match(/Cache Warming[\s\S]*?(?=\n\s*\n)/)?.at(0).replace(/Decision in [\dhms ]+\(/, "Decision in <time> (") ?? "no status"; };
const staysQuiet = (more, shown, serverOptions) => warms(more, async (t, server) => {
	await t.say("one");
	await t.sees("answer 1", limitMs);
	await sleep(quietMs);
	t.same("requests", server.bodies.map((body) => body.max_tokens));
	t.same("status", await statusOf(t));
}, serverOptions);
const ended = (action) => warms({}, async (t, server) => {
	await t.say("one");
	await t.sees("answer 1", limitMs);
	await action(t, server);
	await sleep(quietMs);
	t.same("refreshes", server.bodies.filter((body) => body.max_tokens === 1).length);
});

export const tests = {
	"marks, a key": bodies({}, "one", "two"),
	"marks, tools": bodies({}, "use ls please", "two"),
	"marks, no marks on tools": bodies({ change: { compat: { supportsCacheControlOnTools: false } } }, "one"),
	"marks, tools that are not streamed": bodies({ change: { compat: { supportsEagerToolInputStreaming: false } } }, "one"),
	"marks, long": bodies({ env: { PI_CACHE_RETENTION: "long" } }, "one"),
	"marks, long not supported": bodies({ env: { PI_CACHE_RETENTION: "long" }, change: { compat: { supportsLongCacheRetention: false } } }, "one"),
	"marks, a picture": { noScreen: true, async run(t) {
		const server = await startClaude(t);
		const place = t.place(optionsOf(server, { files: { "work/dot.png": Buffer.from(png, "base64") }, settings: { images: { autoResize: false } } }));
		const { code } = await t.run(["-p", "@dot.png", "look"], { place });
		t.same("sent", { code, bodies: server.bodies.map((body) => plainBody(place, body)) });
	} },
	"warms while idle": warms({ settings: { notices: { cacheWarming: true } } }, async (t, server) => {
		await t.say("one");
		await t.sees("answer 1", limitMs);
		t.check("a refresh comes", await waits(hasRefresh(server), limitMs) ? "" : "none");
		await t.sees("Cache warmed", limitMs);
		const [first, second] = server.bodies;
		t.same("the same request but for the limit", { changed: Object.keys({ ...first, ...second }).filter((name) => JSON.stringify(first[name]) !== JSON.stringify(second[name])), limits: [first.max_tokens, second.max_tokens] });
		const usage = entries(t.session.place).find((entry) => entry.type === "usage");
		t.same("saved", { ...usage, id: undefined, parentId: undefined, timestamp: undefined, usage: rounded(usage.usage) });
		t.check("a second one comes", await waits(hasRefresh(server, 2), limitMs) ? "" : "none");
		await t.say("two");
		await t.sees("answer 2", limitMs);
	}),
	"status before the first request": warms({}, async (t) => t.same("status", await statusOf(t))),
	"status while planned": warms({ change: { promptCache: { short: 300 } } }, async (t) => { await t.say("one"); await t.sees("answer 1", limitMs); await t.settle(); t.same("status", await statusOf(t)); }),
	"off": staysQuiet({ settings: { cacheWarming: "off" } }),
	"streaming only": staysQuiet({ settings: { cacheWarming: "streaming" } }),
	"too little to save": staysQuiet({}, "", { cached: 1000 }),
	"no prices": staysQuiet({ change: { cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 } } }),
	"no known lifetime": staysQuiet({ change: { promptCache: undefined } }),
	"a lifetime over the idle limit": staysQuiet({ change: { promptCache: { short: 3600 } } }),
	"a thinking budget": staysQuiet({ change: { compat: {} } }),
	"refused once": warms({}, async (t, server) => { await t.say("one"); await waits(hasRefresh(server), limitMs); await sleep(800); t.same("requests", server.bodies.map((body) => body.max_tokens)); t.same("saved", entries(t.session.place).filter((entry) => entry.type === "usage").length); await t.say("two"); await t.sees("answer 2", limitMs); }, { status: 503 }),
	"ends with /new": ended((t) => t.say("/new")),
	"ends with another model": ended(async (t) => { await t.session.command("/model mine/claude-y"); await t.settle(); await t.press(keys.enter); }),
	"ends with the setting": ended(async (t) => { await t.session.command("/settings"); await t.sees("Auto-compact", limitMs); await t.press("cache warming", keys.enter, keys.escape); }),
	"a prompt during a slow refresh": warms({}, async (t, server) => { await t.say("one"); await t.sees("answer 1", limitMs); t.check("a refresh comes", await waits(hasRefresh(server), limitMs) ? "" : "none"); const start = performance.now(); await t.say("two"); await t.sees("answer 2", 2500); t.check("it does not wait", performance.now() - start < 2500 ? "" : "slow"); }, { slowMs: 6000 }),
	"quitting during a slow refresh": warms({}, async (t, server) => { await t.say("one"); await t.sees("answer 1", limitMs); t.check("a refresh comes", await waits(hasRefresh(server), limitMs) ? "" : "none"); const start = performance.now(); const { hasEnded } = await t.session.quit(); t.check("it is quick", hasEnded && performance.now() - start < 2500 ? "" : `${performance.now() - start} ms`); }, { slowMs: 9000 }),
};
