import { spawn } from "node:child_process";
import { readFileSync, writeFileSync } from "node:fs";
import { createServer } from "node:http";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { app, check, finish, home, limitMs } from "./lab.mjs";
import { linesOf, reply, saved, sessionText, system, user } from "./saved-session.mjs";

const fakeClaude = join(dirname(fileURLToPath(import.meta.url)), "../claude_cli/test/fake-claude.mjs");
const preamble = "You are a coding assistant running inside pi";
const oldText = "OLD PROMPT TEXT";
const encoded = (value) => Buffer.from(JSON.stringify(value)).toString("base64url");
const codexKey = `${encoded({ alg: "none" })}.${encoded({ "https://api.openai.com/auth": { chatgpt_account_id: "test" } })}.x`;
const drivers = [
	["openai-completions"],
	["openai-responses"],
	["openai-codex-responses", { key: codexKey }],
	["azure-openai-responses"],
	["anthropic-messages", { model: "claude-sonnet-5" }],
	["google-generative-ai", { model: "gemini-2.5-flash" }],
	["google-vertex", { model: "gemini-2.5-flash" }],
	["google-interactions", { model: "gemini-3-pro" }],
	["bedrock-converse-stream", { model: "anthropic.claude-sonnet-5", env: { AWS_BEDROCK_SKIP_AUTH: "1", AWS_REGION: "us-east-1" } }],
	["mistral-conversations", { model: "mistral-large-latest" }],
	["pi-messages"],
];
const messages = [
	system(["read", "bash"], [], { preamble: oldText, extra: `<extra>\n${oldText}\n</extra>` }), user("one"), reply("first"),
	{ type: "compaction", summary: "summary", firstKeptEntryId: "00000004", tokensBefore: 10, systemMessage: { ...system(["read", "bash"], [], { preamble: oldText }), timestamp: 1 } },
	user("two"), system([], ["bash"], { preamble: `${oldText} again` }), reply("second"),
];

const bodies = [];
const server = createServer((request, response) => {
	const parts = [];
	request.on("data", (data) => parts.push(data));
	request.on("end", () => {
		bodies.push(Buffer.concat(parts).toString("utf8"));
		response.writeHead(400, { "content-type": "application/json" }).end('{"error":{"message":"refused"}}');
	});
});
await new Promise((done) => server.listen(0, "127.0.0.1", done));
const url = `http://127.0.0.1:${server.address().port}/v1`;

function prepare(api, model, key) {
	const spec = { id: model, name: model, reasoning: false, input: ["text"], contextWindow: 200000, maxTokens: 4096, cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 } };
	const place = home(url, { files: { "agent/models.json": JSON.stringify({ providers: { mock: { baseUrl: url, apiKey: key, api, models: [spec] } } }) } });
	const path = join(place.folder, "saved.jsonl");
	writeFileSync(path, sessionText(place.work, messages));
	return { place, path };
}

async function send(place, args, env = {}) {
	const child = spawn(app, [...args, "-p", "hi"], { cwd: place.work, env: { ...place.env, ...env }, stdio: ["ignore", "ignore", "pipe"], timeout: limitMs });
	let err = "";
	child.stderr.on("data", (data) => { err += data; });
	await new Promise((done) => child.on("close", done));
	return err;
}

const count = (text, part) => text.split(part).length - 1;

function checkSent(name, sent, path, err) {
	const [prompts, old] = [count(sent, preamble), count(sent, oldText)];
	check(`${name}: one prompt, the present one`, prompts === 1 && old === 0 && sent.includes("summary") && sent.includes("second"), `  ${prompts} present, ${old} old, ${sent.length} bytes ${err.slice(0, 300)}`);
	const added = linesOf(readFileSync(path, "utf8")).slice(messages.length + 3).filter((entry) => entry.message?.role === "system");
	check(`${name}: the change is saved once`, added.length === 1 && added[0].message.sections.preamble.startsWith(preamble) && added[0].message.sections.extra === undefined, `  ${added.length}`);
}

try {
	for (const [api, { model = "mock-a", key = "test", env } = {}] of drivers) {
		bodies.length = 0;
		const { place, path } = prepare(api, model, key);
		const err = await send(place, ["--session", path, "--model", `mock/${model}`], env);
		check(`${api}: one request`, bodies.length === 1, `  ${bodies.length} ${err.slice(0, 300)}`);
		checkSent(api, bodies[0] ?? "", path, err);
	}
	const { place, path } = prepare("openai-completions", "mock-a", "test");
	const err = await send(place, ["--session", path, "--model", "pi-claude-cli/claude-haiku-4-5"], { PI_CLAUDE_CLI_COMMAND: fakeClaude, FAKE_CLAUDE_DIR: place.folder });
	const log = linesOf(readFileSync(join(place.folder, "log.jsonl"), "utf8"));
	const starts = log.filter((entry) => entry.event === "start" && entry.prompt);
	check("claude cli: one process with a prompt", starts.length === 1, `  ${starts.length} ${err.slice(0, 300)}`);
	check("claude cli: one prompt, the present one", count(starts[0]?.prompt ?? "", preamble) === 1 && !JSON.stringify(log).includes(oldText), `  ${JSON.stringify(starts[0])?.slice(0, 300)}`);
} finally {
	server.closeAllConnections();
	server.close();
	finish();
}
