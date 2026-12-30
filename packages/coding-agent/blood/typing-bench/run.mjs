import { execFileSync, spawn } from "node:child_process";
import { createServer } from "node:http";
import { existsSync, mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { parseArgs } from "node:util";

const here = import.meta.dirname;
const { values } = parseArgs({
	options: {
		app: { type: "string", default: join(here, "../bin/pi-coding-agent") },
		pi: { type: "string" },
		keys: { type: "string", default: "200" },
		rounds: { type: "string", default: "1" },
		scene: { type: "string", multiple: true },
	},
});
const wordPauseMs = 15;
const replyWords = 6000;
const sessionTurns = 4000;
const fake = resolve(here, "../claude_cli/test/fake-claude.mjs");
const pi = values.pi && resolve(values.pi);
const packageFolder = pi && [resolve(dirname(pi), ".."), resolve(dirname(pi), "../..")].find((folder) => existsSync(join(folder, "package.json")));
if (pi && !packageFolder) throw new Error(`No package.json above ${pi}`);

const mock = createServer((request, response) => {
	let body = "";
	request.on("data", (data) => { body += data; });
	request.on("end", async () => {
		const { messages } = JSON.parse(body);
		response.writeHead(200, { "content-type": "text/event-stream" });
		const send = (delta, reason = null) => response.write(`data: ${JSON.stringify({ id: "c", object: "chat.completion.chunk", created: 1, model: "mock-a", choices: [{ index: 0, delta, finish_reason: reason }] })}\n\n`);
		if (JSON.stringify(messages.at(-1).content).includes("command")) {
			const name = "bash";
			send({ role: "assistant", content: "Running it." });
			send({ tool_calls: [{ index: 0, id: "call_1", type: "function", function: { name, arguments: JSON.stringify({ command: "echo streaming-now; sleep 60" }) } }] });
			send({}, "tool_calls");
			response.end("data: [DONE]\n\n");
			return;
		}
		send({ role: "assistant", content: "streaming-now " });
		for (let index = 0; index < replyWords && !response.destroyed; index += 1) {
			send({ content: index % 40 === 39 ? "end.\n\n" : "some reply words " });
			await new Promise((done) => setTimeout(done, wordPauseMs));
		}
		send({}, "stop");
		response.end("data: [DONE]\n\n");
	});
});
await new Promise((done) => mock.listen(0, "127.0.0.1", done));

const root = realpathSync(mkdtempSync(join(tmpdir(), "pi-typing-")));
const floor = join(root, "floor");
try { execFileSync("cc", ["-O2", "-o", floor, join(here, "floor.c")]); } catch { console.log("No C compiler: the smallest possible program is left out"); }

const scenes = {
	idle: {},
	session: { hasSession: true },
	reply: { prompt: "go" },
	"session-reply": { hasSession: true, prompt: "go" },
	command: { prompt: "command" },
	claude: { prompt: "drip", isClaude: true },
	extension: { prompt: "go", hasExtension: true },
};

function longSession(cwd) {
	const lines = [{ type: "session", version: 3, id: "typing-session", timestamp: "2026-01-01T00:00:00.000Z", cwd }];
	const paragraph = "A paragraph of ordinary text with `code` and **bold** words that wraps over a few rows. ".repeat(12);
	for (let index = 0; index < sessionTurns; index += 1) {
		const role = index % 2 ? "assistant" : "user";
		const reply = { api: "openai-completions", provider: "mock", model: "mock-a", stopReason: "stop", usage: { input: 1, output: 1, cacheRead: 0, cacheWrite: 0, totalTokens: 2, cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 } } };
		lines.push({ type: "message", id: index.toString(16).padStart(8, "0"), parentId: index ? (index - 1).toString(16).padStart(8, "0") : null, timestamp: "2026-01-01T00:00:00.000Z", message: { role, content: [{ type: "text", text: paragraph }], timestamp: index, ...(role === "assistant" && reply) } });
	}
	return `${lines.map((line) => JSON.stringify(line)).join("\n")}\n`;
}

async function measure(name, scene, command) {
	const home = mkdtempSync(join(root, "home-"));
	const [agent, work, state] = ["agent", "work", "claude"].map((folder) => join(home, folder));
	for (const folder of [work, state, join(agent, "extensions")]) mkdirSync(folder, { recursive: true });
	const model = { id: "mock-a", name: "Mock A", reasoning: false, input: ["text"], contextWindow: 200000000, maxTokens: 8000, cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 } };
	writeFileSync(join(agent, "models.json"), JSON.stringify({ providers: { mock: { baseUrl: `http://127.0.0.1:${mock.address().port}/v1`, apiKey: "test", api: "openai-completions", models: [model] } } }));
	writeFileSync(join(agent, "settings.json"), JSON.stringify({ defaultProvider: scene.isClaude ? "pi-claude-cli" : "mock", defaultModel: scene.isClaude ? "claude-haiku-4-5" : "mock-a", theme: "dark", quietStartup: true, compaction: { enabled: false } }));
	if (scene.hasExtension) writeFileSync(join(agent, "extensions/listener.ts"), 'export default (pi) => { for (const event of ["tool_call", "message_update", "agent_start"]) pi.on(event, () => {}); };\n');
	const steps = [];
	if (scene.hasSession) {
		const folder = join(agent, "sessions", `--${work.slice(1).replaceAll("/", "-")}--`);
		mkdirSync(folder, { recursive: true });
		writeFileSync(join(folder, "2026-01-01T00-00-00-000Z_typing-session.jsonl"), longSession(work));
		steps.push({ send: "/resume", calm: 0.6 }, { send: "\r", until: "Resume Session", calm: 1.5, limit: 20 }, { send: "\r", calm: 2, limit: 40 });
	}
	if (scene.prompt) steps.push({ send: scene.prompt, calm: 0.5 }, { send: "\r", until: "streaming-now", live: true, limit: 30 });
	const env = { HOME: home, USER: "test", PATH: `${dirname(process.execPath)}:/usr/bin:/bin`, TMPDIR: home, TERM: "xterm-256color", COLORTERM: "truecolor", LANG: "en_US.UTF-8", PI_CODING_AGENT_DIR: agent, PI_OFFLINE: "1", PI_CODING_AUTO_APPROVE: "1", PI_CLAUDE_CLI_COMMAND: scene.isClaude ? fake : "/nonexistent/claude", FAKE_CLAUDE_DIR: state };
	if (name !== "pi" && pi) env.PI_PACKAGE_DIR = packageFolder;
	const file = join(home, "spec.json");
	writeFileSync(file, JSON.stringify({ cols: 143, rows: 50, keys: Number(values.keys), gap: [0.04, 0.11], cwd: work, command, steps, env }));
	const child = spawn("python3", ["-I", join(here, "drive.py"), file], { stdio: ["ignore", "pipe", "inherit"] });
	let output = "";
	child.stdout.on("data", (data) => { output += data; });
	await new Promise((done) => child.once("close", done));
	mock.closeAllConnections();
	rmSync(home, { recursive: true, force: true });
	return output ? JSON.parse(output) : { setup: "the app ended" };
}

console.log("Milliseconds from a key press to the finished redraw\n");
console.log(`${"scene".padEnd(15)}${"app".padEnd(8)}${"median".padStart(8)}${"95%".padStart(8)}${"99%".padStart(8)}${"longest".padStart(9)}${"missed".padStart(8)}${"CPU".padStart(7)}`);
let failures = 0;
try {
	for (const name of values.scene ?? Object.keys(scenes)) {
		const scene = scenes[name];
		if (!scene) throw new Error(`Unknown scene ${name}. Scenes: ${Object.keys(scenes).join(", ")}`);
		const apps = [];
		if (name === "idle" && existsSync(floor)) apps.push(["floor", [floor]]);
		if (!scene.hasExtension || pi) apps.push(["blood", [resolve(values.app)]]);
		if (pi && !scene.isClaude) apps.push(["pi", [process.execPath, pi]]);
		for (let round = 0; round < Number(values.rounds); round += 1) for (const [app, command] of apps) {
			const found = await measure(app, scene, command);
			if (found.setup || found.missed) failures += 1;
			const cells = [found.p50, found.p95, found.p99].map((value) => String(value ?? "-").padStart(8)).join("");
			console.log(`${name.padEnd(15)}${app.padEnd(8)}${cells}${String(found.max ?? "-").padStart(9)}${String(found.missed ?? "-").padStart(8)}${`${((found.cpu_ms_per_s ?? 0) / 10).toFixed(1)}%`.padStart(7)}${found.setup ? `  ${found.setup}` : ""}`);
		}
	}
} finally {
	mock.closeAllConnections();
	mock.close();
	rmSync(root, { recursive: true, force: true });
}
process.exitCode = failures ? 1 : 0;
