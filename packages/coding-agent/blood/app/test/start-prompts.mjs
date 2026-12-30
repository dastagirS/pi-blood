import { existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { createServer } from "node:http";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { Screen, sleep } from "../../screen-bench/screen.mjs";

const [app, piFolder, modules] = process.argv.slice(2, 5).map((path) => resolve(path));
if (!modules) throw new Error("usage: node start-prompts.mjs <app> <folder of the pi package> <folder with node_modules>");
const here = dirname(fileURLToPath(import.meta.url));
const root = realpathSync(mkdtempSync(join(tmpdir(), "prompts-")));
const programs = { pi: [process.execPath, join(piFolder, "dist/bundle/cli.js")], app: [app] };
const SLOW_SECONDS = 1.5;
const EARLY_MS = 1000;
const STEP_LIMIT_MS = 15000;
const PRINT = 'echo "$PI_SESSION_ID|$PI_SESSION_FILE|$PI_PROVIDER|$PI_MODEL|$PI_REASONING_LEVEL|$PI_CODING_AGENT_DIR|$PI_OFFLINE"';
const SLOW_EXTENSION = `export default async function (pi) {
	await new Promise((done) => setTimeout(done, ${SLOW_SECONDS * 1000}));
	pi.registerTool({ name: "late", description: "late", parameters: { type: "object", properties: {} }, execute: async () => ({ content: [] }) });
	pi.on("tool_call", () => undefined);
}
`;
let requests = [];
let failures = 0;

function check(name, ok, detail) {
	if (!ok) failures += 1;
	console.log(`${ok ? "ok  " : "FAIL"} ${name}${ok ? "" : ` (${JSON.stringify(detail)})`}`);
}

const textOf = (content) => (typeof content === "string" ? content : (content ?? []).map((part) => part.text ?? "").join(""));
const server = createServer((request, response) => {
	let body = "";
	request.on("data", (data) => { body += data; });
	request.on("end", () => {
		const { messages, tools = [] } = JSON.parse(body);
		const last = messages.at(-1);
		const text = textOf(last.content);
		const names = tools.map((tool) => tool.function.name);
		requests.push({ role: last.role, text, names });
		response.writeHead(200, { "content-type": "text/event-stream" });
		const send = (delta, finish = null) => response.write(`data: ${JSON.stringify({ id: "c", object: "chat.completion.chunk", created: 1, model: "alpha", choices: [{ index: 0, delta, finish_reason: finish }] })}\n\n`);
		send({ role: "assistant", content: "Reply." });
		if (text.includes("hang please")) return;
		const wantsVariables = last.role === "user" && text.includes("variables please");
		if (wantsVariables) send({ tool_calls: [{ index: 0, id: "call_1", type: "function", function: { name: "bash", arguments: JSON.stringify({ command: `${PRINT} > model.txt` }) } }] });
		send({}, wantsVariables ? "tool_calls" : "stop");
		response.end("data: [DONE]\n\n");
	});
});
await new Promise((done) => server.listen(0, "127.0.0.1", done));

async function start(name, scenario, args, { files = {}, settings = {}, env = {} } = {}, act) {
	const folder = join(root, `${scenario}-${name}`);
	const [home, agent, work, temporary] = ["home", "agent", "work", "tmp"].map((part) => join(folder, part));
	const models = { providers: { mock: { baseUrl: `http://127.0.0.1:${server.address().port}/v1`, api: "openai-completions", apiKey: "k", models: [{ id: "alpha", reasoning: true }] } } };
	const all = { "agent/models.json": JSON.stringify(models), "agent/settings.json": JSON.stringify({ defaultProvider: "mock", defaultModel: "alpha", defaultThinkingLevel: "low", theme: "dark", quietStartup: true, ...settings }), ...files };
	for (const part of [home, agent, work, temporary]) mkdirSync(part, { recursive: true });
	for (const [path, text] of Object.entries(all)) {
		mkdirSync(dirname(join(folder, path)), { recursive: true });
		writeFileSync(join(folder, path), text);
	}
	requests = [];
	const variables = { HOME: home, PATH: `${dirname(process.execPath)}:/usr/bin:/bin`, TMPDIR: temporary, TERM: "xterm-256color", COLORTERM: "truecolor", LANG: "en_US.UTF-8", PI_CODING_AGENT_DIR: agent, PI_CODING_AUTO_APPROVE: "1", PI_TELEMETRY: "0", PI_CLAUDE_CLI_COMMAND: "/nonexistent/claude", PI_PACKAGE_DIR: piFolder, PI_OFFLINE: "1", ...env };
	const screen = new Screen(modules, { command: [...programs[name], ...args], cwd: work, root: folder, cols: 110, rows: 40, env: variables });
	try {
		await screen.first;
		return await act(screen, { folder, agent, work });
	} finally {
		await screen.close();
	}
}

const prompts = () => requests.filter(({ role }) => role === "user").map(({ text }) => text);
const reaches = (screen, count) => screen.until(() => prompts().length >= count, STEP_LIMIT_MS);
const slowServer = { mcpServers: { slow: { command: "/bin/sh", args: ["-c", `sleep ${SLOW_SECONDS}; exec node "$0" normal`, join(here, "../../mcp/test/mock-stdio.mjs")], exposure: "direct" } } };

async function readVariables(path, agent) {
	const [id, file, ...rest] = readFileSync(path, "utf8").trim().split("|");
	return { hasId: id.length > 0 && id !== "outer", hasFile: file.startsWith(`${agent}/sessions/`) && file.endsWith(`_${id}.jsonl`), outer: [id, file].map((value) => value === "outer"), rest: rest.map((value) => value.replace(agent, "<agent>")) };
}

const scenarios = {
	async order(name) {
		return start(name, "order", ["@note.txt", "first", "second", "third"], { files: { "work/note.txt": "a note\n" } }, async (screen, { work }) => {
			await reaches(screen, 3);
			await screen.settled();
			return prompts().map((text) => text.replaceAll(work, "<work>"));
		});
	},
	async trust(name) {
		return start(name, "trust", ["after the question"], { files: { "work/.pi/extensions/late.js": SLOW_EXTENSION } }, async (screen) => {
			const asks = await screen.shows("Trust project folder?", STEP_LIMIT_MS);
			await sleep(EARLY_MS);
			const early = prompts().length;
			screen.send("\r");
			await reaches(screen, 1);
			return { asks, early, prompts: prompts(), hasTool: requests[0]?.names.includes("late") };
		});
	},
	async extension(name) {
		return start(name, "extension", ["with a slow extension"], { files: { "agent/extensions/late.js": SLOW_EXTENSION } }, async (screen) => {
			await reaches(screen, 1);
			return { prompts: prompts(), hasTool: requests[0]?.names.includes("late") };
		});
	},
	async mcp(name) {
		return start(name, "mcp", ["with a slow server"], { files: { "agent/mcp.json": JSON.stringify(slowServer) } }, async (screen) => {
			await reaches(screen, 1);
			return { prompts: prompts(), hasTool: requests[0]?.names.includes("mcp__slow__echo") };
		});
	},
	async escape(name) {
		return start(name, "escape", ["hang please", "after it"], {}, async (screen) => {
			await reaches(screen, 1);
			await screen.shows("Reply.", STEP_LIMIT_MS);
			await sleep(EARLY_MS);
			const early = prompts().length;
			screen.send("\x1b");
			await reaches(screen, 2);
			await screen.settled();
			return { early, prompts: prompts() };
		});
	},
	async variables(name) {
		const outer = Object.fromEntries(["ID", "FILE"].map((part) => [`PI_SESSION_${part}`, "outer"]).concat(["PROVIDER", "MODEL", "REASONING_LEVEL"].map((part) => [`PI_${part}`, "outer"])));
		return start(name, "variables", ["--offline", "variables please"], { env: { ...outer, PI_OFFLINE: "" } }, async (screen, { agent, work }) => {
			const [ofModel, ofUser] = ["model.txt", "user.txt"].map((file) => join(work, file));
			await screen.until(() => requests.length >= 2, STEP_LIMIT_MS);
			await screen.settled();
			screen.send(`!${PRINT} > user.txt`);
			await sleep(300);
			screen.send("\r");
			await screen.until(() => existsSync(ofUser) && readFileSync(ofUser, "utf8").endsWith("\n"), STEP_LIMIT_MS);
			return { model: await readVariables(ofModel, agent), user: await readVariables(ofUser, agent) };
		});
	},
};
const wanted = {
	order: (seen) => seen.length === 3 && seen[0].startsWith('<file name="') && seen[0].endsWith("first") && seen[1] === "second" && seen[2] === "third",
	trust: (seen) => seen.asks && seen.early === 0 && seen.prompts.length === 1 && seen.hasTool,
	extension: (seen) => seen.prompts.length === 1 && seen.hasTool,
	mcp: (seen) => seen.prompts.length === 1 && seen.hasTool,
	escape: (seen) => seen.early === 1 && seen.prompts.length === 2,
	variables: (seen) => seen.model.hasId && seen.model.hasFile && seen.model.rest.join() === "mock,alpha,low,<agent>,1" && seen.user.outer.every(Boolean) && seen.user.rest.join() === "outer,outer,outer,<agent>,1",
};

try {
	for (const [scenario, run] of Object.entries(scenarios)) {
		const own = await run("app");
		check(`${scenario}: the app does what is expected`, wanted[scenario](own), own);
		const pi = await run("pi");
		check(`${scenario}: pi does the same`, JSON.stringify(pi) === JSON.stringify(own), { pi, own });
	}
	for (const [scenario, sign, files] of [["stop-mcp", "never sent", { "agent/mcp.json": JSON.stringify(slowServer) }], ["stop-extension", "Loading extensions", { "agent/extensions/late.js": SLOW_EXTENSION }]]) {
		const sent = await start("app", scenario, ["never sent"], { files }, async (screen) => {
			await screen.shows(sign, STEP_LIMIT_MS);
			screen.send("\x1b");
			await sleep(SLOW_SECONDS * 2000);
			return { sent: prompts(), text: screen.text().includes("aborted") };
		});
		check(`${scenario}: Escape stops a prompt that still waits`, sent.sent.length === 0 && sent.text, sent);
	}
} finally {
	server.closeAllConnections();
	server.close();
	rmSync(root, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
}
console.log(failures ? `${failures} failed` : "all passed");
process.exitCode = failures ? 1 : 0;
