import { spawn } from "node:child_process";
import { mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { createServer } from "node:http";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";

const [appPath, piPath] = process.argv.slice(2);
if (!appPath || !piPath) throw new Error("usage: compare.mjs <app> <path to pi's dist/bundle/cli.js>");
export const app = resolve(appPath);
export const pi = resolve(piPath);
export const root = realpathSync(mkdtempSync(join(tmpdir(), "pi-modes-")));
export const limitMs = 30000;
const signalAfterMs = 300;
const shownDifferences = 4;
const longPieces = 40;
const longPieceBytes = 100_000;
const outputTokensMax = 4096;
let homes = 0;
let failures = 0;

export function mock(scenario) {
	let calls = 0;
	const bodies = [];
	const server = createServer((request, response) => {
		let body = "";
		request.on("data", (data) => { body += data; });
		request.on("end", () => {
			calls += 1;
			bodies.push(JSON.parse(body));
			const { messages } = bodies.at(-1);
			const last = messages.at(-1);
			const isFirst = last.role === "user";
			const send = (delta, finish = null, usage) => response.write(`data: ${JSON.stringify({ id: "c", object: "chat.completion.chunk", created: 1, model: "mock-a", choices: [{ index: 0, delta, finish_reason: finish }], usage })}\n\n`);
			const end = (reason) => {
				const output = reason === "length" ? outputTokensMax : 34;
				send({}, reason, { prompt_tokens: 1200, completion_tokens: output, total_tokens: 1200 + output });
				response.end("data: [DONE]\n\n");
			};
			const refuse = (status, message) => response.writeHead(status, { "content-type": "application/json" }).end(JSON.stringify({ error: { message } }));
			if (scenario === "refuse") return void refuse(400, "refused");
			if (scenario === "overloaded" || (scenario === "retry" && calls < 3)) return void refuse(529, "overloaded");
			response.writeHead(200, { "content-type": "text/event-stream" });
			if (scenario === "hang") return void send({ role: "assistant", content: "Partial" });
			if (scenario === "think") {
				send({ role: "assistant", reasoning_content: "First thought." });
				send({ reasoning_content: " Second." });
				send({ content: "Thought \u2028 about it." });
				return end("stop");
			}
			const command = { tool: "printf 'a\\nb\\n'", danger: "echo ran > proof.txt", sleep: "echo $$ > shell.pid; sleep 60" }[scenario];
			if (isFirst && command) {
				send({ role: "assistant", content: "Using a tool." });
				send({ tool_calls: [{ index: 0, id: "call_1", type: "function", function: { name: "bash", arguments: "" } }] });
				send({ tool_calls: [{ index: 0, function: { arguments: JSON.stringify({ command }) } }] });
				return end("tool_calls");
			}
			if (isFirst && scenario === "two") {
				const read = (index, id, path) => ({ index, id, type: "function", function: { name: "read", arguments: JSON.stringify({ path }) } });
				send({ tool_calls: [read(0, "call_a", "notes.txt"), read(1, "call_b", "none.txt")] });
				return end("tool_calls");
			}
			send({ role: "assistant", content: `answer ${messages.filter((message) => message.role === "user").length}` });
			for (let piece = 0; scenario === "long" && piece < longPieces; piece += 1) send({ content: "x".repeat(longPieceBytes) });
			end(scenario === "length" ? "length" : "stop");
		});
	});
	return new Promise((done) => server.listen(0, "127.0.0.1", () => done({
		calls: () => calls,
		bodies,
		url: `http://127.0.0.1:${server.address().port}/v1`,
		close: () => { server.closeAllConnections(); server.close(); },
	})));
}

export function home(url, { settings = {}, extension, project, files = {}, models = [], isRepository = true } = {}) {
	homes += 1;
	const folder = join(root, `home${homes}`);
	const [agent, work, temporary] = ["agent", "work", "tmp"].map((name) => join(folder, name));
	for (const path of [isRepository ? join(work, ".git") : work, temporary, join(agent, "prompts"), join(agent, "extensions")]) mkdirSync(path, { recursive: true });
	const model = (id, name, reasoning) => ({ id, name, reasoning, input: ["text"], contextWindow: 128000, maxTokens: outputTokensMax, cost: { input: 1, output: 2, cacheRead: 0.5, cacheWrite: 0 } });
	writeFileSync(join(agent, "models.json"), JSON.stringify({ providers: { mock: { baseUrl: url, apiKey: "test", api: "openai-completions", models: [model("mock-a", "Mock A", true), model("mock-b", "Mock B", false), ...models.map((change) => ({ ...model("mock-c", "Mock C", false), ...change }))] } } }));
	writeFileSync(join(agent, "settings.json"), JSON.stringify({ defaultProvider: "mock", defaultModel: "mock-a", defaultThinkingLevel: "medium", retry: { baseDelayMs: 50 }, ...settings }));
	writeFileSync(join(agent, "prompts/fix.md"), "---\ndescription: Fix it\n---\nFix $1\n");
	writeFileSync(join(work, "notes.txt"), "alpha\n");
	if (extension) writeFileSync(join(agent, "extensions/ask.js"), extension);
	if (project) {
		mkdirSync(join(work, ".pi/extensions"), { recursive: true });
		writeFileSync(join(work, ".pi/extensions/project.js"), project);
	}
	for (const [name, text] of Object.entries(files)) {
		mkdirSync(dirname(join(folder, name)), { recursive: true });
		writeFileSync(join(folder, name), text);
	}
	const env = { HOME: folder, USER: "test", PATH: `${dirname(process.execPath)}:/usr/bin:/bin`, TMPDIR: temporary, LANG: "en_US.UTF-8", TERM: "xterm-256color", PI_CODING_AGENT_DIR: agent, PI_OFFLINE: "1", PI_CLAUDE_CLI_COMMAND: "/nonexistent/claude", PI_PACKAGE_DIR: dirname(dirname(dirname(pi))) };
	return { folder, agent, work, env };
}

function pointTo({ agent }, url) {
	const path = join(agent, "models.json");
	const config = JSON.parse(readFileSync(path, "utf8"));
	config.providers.mock.baseUrl = url;
	writeFileSync(path, JSON.stringify(config));
}

export async function run(isPi, scenario, args, options = {}) {
	const model = await mock(scenario);
	const place = options.place ?? home(model.url, options);
	if (options.place) pointTo(place, model.url);
	const child = spawn(isPi ? process.execPath : app, isPi ? [pi, ...args] : args, { cwd: place.work, env: { ...place.env, ...options.env }, stdio: ["pipe", "pipe", "pipe"] });
	let out = "";
	let err = "";
	child.stdout.setEncoding("utf8");
	if (!options.isUnread) child.stdout.on("data", (data) => { out += data; });
	child.stderr.on("data", (data) => { err += data; });
	child.stdin.on("error", () => {});
	const ended = new Promise((done) => child.on("close", (code, signal) => done({ code, signal })));
	const begun = performance.now();
	const timer = setTimeout(() => child.kill("SIGKILL"), limitMs);
	const until = async (accept) => {
		while (!accept(out) && child.exitCode === null && performance.now() - begun < limitMs) await new Promise((done) => setTimeout(done, 10));
	};
	const say = (record) => child.stdin.write(typeof record === "string" ? record : `${JSON.stringify(record)}\n`);
	const isAsked = async () => {
		await until(() => model.calls() > 0);
		await new Promise((done) => setTimeout(done, signalAfterMs));
	};
	if (options.talk) await options.talk({ until, say, text: () => out });
	child.stdin.end(options.input);
	if (options.signal) {
		await isAsked();
		child.kill(options.signal);
	}
	if (options.isUnread) {
		await isAsked();
		child.stdout.destroy();
	}
	const { code, signal } = await ended;
	clearTimeout(timer);
	model.close();
	return { out, err, code, signal, ms: Math.round(performance.now() - begun), place, bodies: model.bodies };
}

export const both = async (scenario, args, options) => [await run(false, scenario, args, options), await run(true, scenario, args, options)];

export function check(name, ok, detail = "") {
	if (!ok) failures += 1;
	console.log(`${ok ? "ok  " : "FAIL"} ${name}${ok || !detail ? "" : `\n${detail}`}`);
}

export function same(name, own, theirs) {
	const lines = [];
	for (let index = 0; index < Math.max(own.length, theirs.length) && lines.length < shownDifferences; index += 1) {
		const [first, second] = [JSON.stringify(own[index]), JSON.stringify(theirs[index])];
		if (first !== second) lines.push(`  ${index} app ${first}\n  ${index} pi  ${second}`);
	}
	check(name, own.length > 0 && lines.length === 0, lines.join("\n"));
}

export function finish() {
	rmSync(root, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
	console.log(failures ? `${failures} failed` : "all passed");
	process.exitCode = failures ? 1 : 0;
}
