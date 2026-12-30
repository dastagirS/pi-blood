import { existsSync, readFileSync, readdirSync, writeFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { isDeepStrictEqual } from "node:util";
import { app, both, check, finish, home, limitMs, mock, run, same } from "./lab.mjs";

const here = dirname(fileURLToPath(import.meta.url));
const parseErrorStart = 24;

const knownDifferences = [
	"System messages: tools are compared by name, as their descriptions and parameters are this app's own. The order of the tools is not compared.",
	"structuredContent of tool_execution_end is only in pi's events and is not compared.",
	"message_start of a reply and usage of message_update: pi shares one object, so text and usage that arrived meanwhile show up. This app reports what was known at that moment. Neither is compared.",
	"tool_execution_update: pi begins with an empty one and limits how often they come. They are not compared.",
	"Several tool calls in one reply: pi runs them at the same time, this app one after the other. tool_execution_end is compared by call.",
	"Provider errors: pi writes `529: {...}`, this app `HTTP 529: ...`. Only that there is one is compared.",
	"JSON syntax errors: the text after `Failed to parse command: ` is that of JavaScript's parser in pi.",
	"get_commands: pi lists its built-in extensions /llama and /mcp.",
	"A reply cut off below the model's own output limit: pi leaves it out, compacts and asks once more. This app has no such recovery in any mode, so it prints what came and ends with 1. The comparison uses a reply that reached the limit.",
	"get_entries and get_tree of a session without a file: pi already has its model and thinking level entries, this app makes them with the file. These two entries are left out then.",
	"SIGINT: pi dies of the signal, this app cleans up and ends with 130. Not compared.",
];

const records = (text) => text.split("\n").filter(Boolean).map((line) => JSON.parse(line));

function normalSystem({ role, content, sections = {}, toolsAdded = [], toolsRemoved = [] }) {
	const texts = Object.entries(sections).map(([name, text]) => {
		const shown = text?.replace(/home\d+/g, "HOME") ?? null;
		return [name, shown];
	});
	return { role, content, sections: texts, added: toolsAdded.map((tool) => tool.name).sort(), removed: toolsRemoved.map((tool) => tool.name).sort() };
}
const idFields = new Set(["id", "entryId", "parentId", "targetId", "leafId", "sessionId", "firstKeptEntryId"]);
const pathFields = new Set(["cwd", "path", "sessionFile", "baseDir", "parentSession"]);
const timeFields = new Set(["timestamp", "durationMs"]);
const isFixedId = (id) => /^(call_|c$|mock|r\d)/.test(id);

function normal(value, key = "") {
	if (Array.isArray(value)) return value.map((item) => normal(item));
	if (value?.role === "system") return normalSystem(value);
	if (typeof value === "string") {
		if ((key === "errorMessage" || key === "finalError") && /529|400/.test(value)) return "provider error";
		if (idFields.has(key) && !isFixedId(value)) return "ID";
		if (key === "timestamp") return "TIME";
		if (key === "baseUrl") return "URL";
		return pathFields.has(key) ? "PATH" : value.replace(/\/home\d+\//g, "/HOME/");
	}
	if (typeof value === "number") return timeFields.has(key) ? "TIME" : Number(value.toPrecision(12));
	if (typeof value !== "object" || value === null) return value;
	return Object.fromEntries(Object.entries(value).map(([name, item]) => [name, normal(item, name)]));
}

function withoutStructure(value) {
	if (typeof value !== "object" || value === null) return value;
	if (Array.isArray(value)) return value.map(withoutStructure);
	return Object.fromEntries(Object.entries(value).filter(([name]) => name !== "structuredContent").map(([name, item]) => [name, withoutStructure(item)]));
}

function compared(record) {
	const found = withoutStructure(normal(record));
	if (found.type === "message_update") delete found.usage;
	if (found.type === "message_start" && found.message.stopReason === "pending") found.message.content = [];
	if (found.command === "parse") found.error = found.error.slice(0, parseErrorStart);
	return found;
}

const isChoice = (entry) => entry.type === "model_change" || entry.type === "thinking_level_change";

function withoutChoices(record) {
	const { entries, tree } = record.data ?? {};
	if (entries?.length && entries.every(isChoice)) return { ...record, data: { entries: [], leafId: null } };
	if (tree?.length === 1 && isChoice(tree[0].entry) && tree[0].children.every((node) => isChoice(node.entry) && node.children.length === 0)) return { ...record, data: { tree: [], leafId: null } };
	return record;
}

function events(text) {
	const kept = records(text).filter((record) => record.type !== "tool_execution_update").map(compared).map(withoutChoices);
	const ends = kept.filter((record) => record.type === "tool_execution_end").sort((first, second) => (first.toolCallId < second.toolCallId ? -1 : 1));
	return kept.map((record) => (record.type === "tool_execution_end" ? ends.shift() : record));
}

const noEscape = (name, result) => check(`${name}: no escape sequence is written`, !/[\x1b\x07\x9b]/.test(result.out + result.err));
const savedFiles = ({ place }) => {
	const folder = join(place.agent, "sessions");
	return existsSync(folder) ? readdirSync(folder, { recursive: true }).filter((name) => name.endsWith(".jsonl")).map((name) => join(folder, name)) : [];
};

async function compareText() {
	const cases = [["plain", "hi"], ["plain", "one", "two"], ["plain", "/fix it"], ["plain"], ["refuse", "hi"], ["overloaded", "hi"], ["length", "hi"], ["think", "hi"], ["tool", "hi"]];
	for (const [scenario, ...prompts] of cases) {
		const [own, theirs] = await both(scenario, ["-p", ...prompts]);
		const name = `text ${scenario} ${prompts.join(" ")}`.trim();
		const problem = (text) => (/529|400/.test(text) ? "provider error" : text.trim());
		const shown = (result) => `${result.code} ${JSON.stringify(result.out.slice(0, 200))} ${JSON.stringify(result.err)}`;
		check(name, own.out === theirs.out && own.code === theirs.code && problem(own.err) === problem(theirs.err), `  app ${shown(own)}\n  pi  ${shown(theirs)}`);
		noEscape(name, own);
	}
}

async function compareJson() {
	const cases = [["plain", "hi"], ["plain", "one", "two"], ["think", "hi"], ["tool", "hi"], ["two", "hi"], ["refuse", "hi"], ["retry", "hi"], ["overloaded", "hi"], ["length", "hi"]];
	for (const [scenario, ...prompts] of cases) {
		const [own, theirs] = await both(scenario, ["--mode", "json", ...prompts]);
		const name = `json ${scenario} ${prompts.join(" ")}`;
		same(name, events(own.out), events(theirs.out));
		check(`${name}: exit code`, own.code === theirs.code, `  app ${own.code}, pi ${theirs.code}`);
		noEscape(name, own);
	}
}

const settled = (count) => (text) => text.split('"agent_settled"').length > count;
const answered = (id) => (text) => text.includes(`"id":"${id}","type":"response"`);
const asker = ({ say, until }) => {
	let count = 0;
	return async (type, fields = {}) => {
		count += 1;
		say({ id: `r${count}`, type, ...fields });
		await until(answered(`r${count}`));
	};
};

async function talkIdle(client) {
	const ask = asker(client);
	await ask("get_state");
	await ask("prompt", { message: "hello \u2028 there" });
	await client.until(settled(1));
	for (const type of ["get_messages", "get_fork_messages", "get_last_assistant_text", "cycle_model"]) await ask(type);
	await ask("set_model", { provider: "mock", modelId: "mock-a" });
	await ask("set_model", { provider: "x", modelId: "y" });
	await ask("set_thinking_level", { level: "high" });
	for (const type of ["cycle_thinking_level", "get_available_thinking_levels", "get_available_models"]) await ask(type);
	for (const type of ["set_steering_mode", "set_follow_up_mode"]) await ask(type, { mode: "all" });
	for (const type of ["set_auto_compaction", "set_auto_retry"]) await ask(type, { enabled: false });
	await ask("abort_retry");
	await ask("bash", { command: "echo out; exit 3" });
	await ask("bash", { command: "echo hidden", excludeFromContext: true });
	await ask("abort_bash");
	await ask("set_session_name", { name: "  a name " });
	await ask("set_session_name", { name: " " });
	for (const type of ["get_state", "compact"]) await ask(type);
	await ask("fork", { entryId: "nope" });
	await ask("get_entries", { since: "nope" });
	await ask("nope");
	await ask("steer", { message: "steered" });
	await ask("follow_up", { message: "later" });
	await ask("prompt", { message: "go" });
	await client.until(settled(2));
	for (const type of ["clear_queue", "clone", "new_session", "clone", "get_entries", "get_tree", "abort"]) await ask(type);
	client.say("5\r\n");
	await client.until((text) => text.includes("Unknown command: undefined"));
	client.say("not json\n");
	await client.until((text) => text.includes("Failed to parse command"));
}

async function talkBusy(client) {
	const ask = asker(client);
	await ask("prompt", { message: "go" });
	await client.until((text) => text.includes("Partial"));
	await ask("prompt", { message: "refused" });
	await ask("prompt", { message: "steered", streamingBehavior: "steer" });
	await ask("prompt", { message: "later", streamingBehavior: "followUp" });
	await ask("bash", { command: "echo meanwhile" });
	await ask("clear_queue");
	await ask("abort");
	await ask("get_last_assistant_text");
}

async function talkAndLeave(client) {
	await asker(client)("prompt", { message: "go" });
	await client.until((text) => text.includes("Partial"));
}

async function compareRpc() {
	for (const [name, scenario, talk] of [["every command", "plain", talkIdle], ["commands while a reply streams", "hang", talkBusy], ["input closed during a reply", "hang", talkAndLeave]]) {
		const [own, theirs] = await both(scenario, ["--mode", "rpc"], { talk });
		same(`rpc: ${name}`, events(own.out), events(theirs.out));
		check(`rpc: ${name}: exit code`, own.code === theirs.code && own.signal === theirs.signal, `  app ${own.code} ${own.signal}, pi ${theirs.code} ${theirs.signal}`);
		check(`rpc: ${name}: the session is saved`, savedFiles(own).some((path) => readFileSync(path, "utf8").includes('"role":"user"')));
		noEscape(`rpc: ${name}`, own);
	}
}

const asking = `import { writeFileSync } from "node:fs";
export default function (pi) {
	pi.on("before_agent_start", async (event, ctx) => {
		const answers = { mode: ctx.mode, hasUI: ctx.hasUI };
		answers.confirm = await ctx.ui.confirm("Sure?", "Really?");
		answers.select = (await ctx.ui.select("Pick", ["yes", "no"])) ?? null;
		answers.input = (await ctx.ui.input("Name?", "here")) ?? null;
		answers.editor = (await ctx.ui.editor("Edit", "text")) ?? null;
		writeFileSync("answers.json", JSON.stringify(answers));
	});
}
`;
const projectExtension = 'import { writeFileSync } from "node:fs"; export default function () { writeFileSync("project-ran.txt", "x"); }';
const questionCount = 4;

const answersOf = ({ place }) => {
	const path = join(place.work, "answers.json");
	return existsSync(path) ? JSON.parse(readFileSync(path, "utf8")) : null;
};
const requestsOf = (text) => records(text.slice(0, text.lastIndexOf("\n") + 1)).filter((record) => record.type === "extension_ui_request");

const answering = (make) => async (client) => {
	client.say({ id: "r1", type: "prompt", message: "go" });
	for (let index = 0; index < questionCount; index += 1) {
		await client.until((text) => requestsOf(text).length > index);
		const request = requestsOf(client.text())[index];
		if (!request) return;
		client.say({ type: "extension_ui_response", id: request.id, ...make(request) });
	}
	await client.until(settled(1));
};

async function checkQuestions() {
	for (const args of [["-p", "hi"], ["--mode", "json", "hi"]]) {
		const [own, theirs] = await both("plain", args, { extension: asking });
		const [first, second] = [answersOf(own), answersOf(theirs)];
		check(`${args.join(" ")}: questions of extensions are never answered with yes`, first?.confirm === false && isDeepStrictEqual(first, second), `  app ${JSON.stringify(first)} ${own.err}\n  pi  ${JSON.stringify(second)}`);
	}
	const kinds = [["given", (request) => (request.method === "confirm" ? { confirmed: true } : { value: "mine" })], ["cancelled", () => ({ cancelled: true })], ["empty", () => ({})]];
	for (const [name, make] of kinds) {
		const [own, theirs] = await both("plain", ["--mode", "rpc"], { extension: asking, talk: answering(make) });
		const [first, second] = [answersOf(own), answersOf(theirs)];
		check(`rpc: ${name} answers reach the extension`, first !== null && isDeepStrictEqual(first, second), `  app ${JSON.stringify(first)} ${own.err}\n  pi  ${JSON.stringify(second)}`);
		same(`rpc: ${name} answers: the requests`, requestsOf(own.out).map((record) => normal(record)), requestsOf(theirs.out).map((record) => normal(record)));
	}
	for (const [isAsked, args] of [[true, ["-p", "hi"]], [true, ["--mode", "json", "hi"]], [false, ["-p", "hi"]]]) {
		const result = await run(false, "danger", args, { env: isAsked ? { PI_CODING_AUTO_APPROVE: "0" } : {} });
		const ran = existsSync(join(result.place.work, "proof.txt"));
		check(`${args[0]} ${isAsked ? "with tool approval on, the tool does not run" : "by default, the tool runs"}`, ran !== isAsked && result.code === 0, `  ran ${ran}, ${result.code} ${result.err}`);
	}
	for (const [trust, isTrusted] of [["ask", false], ["always", true], ["never", false]]) {
		const [own, theirs] = await both("plain", ["-p", "hi"], { project: projectExtension, isRepository: false, settings: { defaultProjectTrust: trust } });
		const [first, second] = [own, theirs].map(({ place }) => existsSync(join(place.work, "project-ran.txt")));
		check(`project trust "${trust}" without a user`, first === isTrusted && second === isTrusted, `  app ${first}, pi ${second}`);
	}
}

const isRunning = (pid) => { try { process.kill(pid, 0); return true; } catch { return false; } };

async function checkEnds() {
	for (const signal of ["SIGTERM", "SIGHUP"]) {
		for (const args of [["-p", "hi"], ["--mode", "json", "hi"]]) {
			const [own, theirs] = await both("hang", args, { signal });
			check(`${signal} ${args.join(" ")}: exit code`, own.code === theirs.code, `  app ${own.code} ${own.signal}, pi ${theirs.code} ${theirs.signal}`);
		}
	}
	const sleeping = await run(false, "sleep", ["-p", "hi"], { signal: "SIGTERM" });
	const pidFile = join(sleeping.place.work, "shell.pid");
	const shell = existsSync(pidFile) ? Number(readFileSync(pidFile, "utf8")) : 0;
	check("SIGTERM ends the shell of a tool", shell > 0 && sleeping.code === 143 && !isRunning(shell), `  code ${sleeping.code}, shell ${shell}`);
	const unread = await run(false, "long", ["--mode", "json", "hi"], { isUnread: true });
	check("a closed reader ends the app and the session is saved", unread.code === 1 && unread.ms < limitMs && savedFiles(unread).length === 1, `  ${unread.code} ${unread.signal} after ${unread.ms} ms, ${savedFiles(unread).length} files ${unread.err}`);
}

const secret = "sk-only-in-memory";

async function checkOptions() {
	for (const args of [["--mode", "json", "hi"], ["-p", "hi"]]) {
		const [first, second] = await both("plain", args);
		const next = ["--continue", "--model", "mock/mock-b", "--mode", "json", "again"];
		const [own, theirs] = [await run(false, "plain", next, { place: first.place }), await run(true, "plain", next, { place: second.place })];
		const model = (result) => records(result.out).findLast((record) => record.message?.role === "assistant")?.message.model;
		check(`${args[0]}: --model wins over the model of the session that --continue opens`, model(own) === "mock-b" && model(theirs) === "mock-b", `  app ${model(own)}, pi ${model(theirs)}`);
	}
	const talk = async (client) => {
		const ask = asker(client);
		await ask("prompt", { message: "hi" });
		await client.until(settled(1));
		for (const type of ["get_state", "get_messages", "get_available_models", "get_entries", "get_tree", "cycle_model", "get_state"]) await ask(type);
	};
	const key = ["--model", "mock/mock-a", "--api-key", secret];
	for (const [scenario, args, options] of [["plain", ["--mode", "json", ...key, "hi"]], ["refuse", ["--mode", "json", ...key, "hi"]], ["plain", ["--mode", "rpc", ...key], { talk }], ["refuse", ["--mode", "rpc", ...key], { talk }]]) {
		const own = await run(false, scenario, args, options);
		const files = savedFiles(own).map((path) => readFileSync(path, "utf8")).join("");
		check(`${args[1]} ${scenario}: the key of --api-key is written nowhere`, own.out.includes("agent_settled") && !(own.out + own.err + files).includes(secret));
	}
	for (const args of [["-p", "arg"], ["-p", "@notes.txt", "arg"], ["--mode", "json", "one", "two"]]) {
		const [own, theirs] = await both("plain", args, { input: "from standard input\n" });
		const prompts = (result) => readFileSync(savedFiles(result)[0], "utf8").split("\n").filter(Boolean).map((line) => JSON.parse(line)).filter((entry) => entry.message?.role === "user").map((entry) => entry.message.content[0].text.replaceAll(result.place.folder, ""));
		check(`piped input with ${args.join(" ")}`, own.code === theirs.code && isDeepStrictEqual(prompts(own), prompts(theirs)), `  app ${JSON.stringify(prompts(own))}\n  pi  ${JSON.stringify(prompts(theirs))}`);
	}
}

async function checkClient() {
	const model = await mock("tool");
	const place = home(model.url);
	const wrapper = join(place.folder, "start.mjs");
	writeFileSync(wrapper, `import { spawn } from "node:child_process";
const child = spawn(${JSON.stringify(app)}, process.argv.slice(2), { stdio: "inherit" });
process.on("SIGTERM", () => child.kill("SIGTERM"));
child.on("exit", (code) => process.exit(code ?? 1));
`);
	const { RpcClient } = await import(pathToFileURL(resolve(here, "../../src/modes/rpc/rpc-client.ts")).href);
	const client = new RpcClient({ cliPath: wrapper, cwd: place.work, env: place.env });
	const step = (name, ok) => check(`pi's rpc-client.ts: ${name}`, ok);
	await client.start();
	try {
		const seen = await client.promptAndWait("use a tool");
		step("prompt", seen.at(-1)?.type === "agent_settled" && seen.some((event) => event.type === "tool_execution_end"));
		const state = await client.getState();
		step("state", state.model?.id === "mock-a" && state.isStreaming === false);
		step("bash", (await client.bash("echo hi")).output === "hi\n");
		step("messages", (await client.getMessages()).filter((message) => message.role === "assistant").length === 2);
		const [prompt] = await client.getForkMessages();
		step("fork", (await client.fork(prompt.entryId)).text === "use a tool");
		step("commands", (await client.getCommands()).some((command) => command.name === "fix"));
		await client.promptAndWait("again");
		const { entries, leafId } = await client.getEntries();
		step("entries", entries.at(-1).id === leafId && (await client.getEntries(leafId)).entries.length === 0);
		step("export", existsSync(join(place.work, (await client.exportHtml("page.html")).path)));
	} finally {
		await client.stop();
		model.close();
	}
}

for (const line of knownDifferences) console.log(`KNOWN ${line}`);
try {
	for (const part of [compareText, compareJson, compareRpc, checkOptions, checkQuestions, checkEnds, checkClient]) await part();
} finally {
	finish();
}
