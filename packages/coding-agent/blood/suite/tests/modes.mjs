import { existsSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { RpcClient } from "../../../src/modes/rpc/rpc-client.ts";

const parseErrorStart = 24;
const outputTokensMax = 8000;
const longPieces = 40;
const longPieceBytes = 100_000;
const signalAfterMs = 300;
const secret = "sk-only-in-memory";
const commands = { tool: "printf 'a\\nb\\n'", danger: "echo ran > proof.txt", sleep: "echo $$ > shell.pid; sleep 60" };

const answers = (scenario) => ({ last, count, messages }, reply) => {
	const isFirst = last.role === "user";
	if (scenario === "refuse") return reply.refuse(400, "refused");
	if (scenario === "overloaded" || (scenario === "retry" && count < 3)) return reply.refuse(529, "overloaded");
	if (scenario === "hang") return reply.text("Partial");
	if (scenario === "think") {
		reply.think("First thought.");
		reply.send({ reasoning_content: " Second." });
		reply.send({ content: "Thought \u2028 about it." });
		return reply.end();
	}
	if (isFirst && commands[scenario]) {
		reply.text("Using a tool.");
		reply.call("bash", "");
		reply.more(JSON.stringify({ command: commands[scenario] }));
		return reply.end("tool_calls");
	}
	if (isFirst && scenario === "two") {
		reply.call("read", { path: "notes.txt" }, 0, "call_a");
		reply.call("read", { path: "none.txt" }, 1, "call_b");
		return reply.end("tool_calls");
	}
	reply.text(`answer ${messages.filter((message) => message.role === "user").length}`);
	for (let piece = 0; scenario === "long" && piece < longPieces; piece += 1) reply.send({ content: "x".repeat(longPieceBytes) });
	return scenario === "length" ? reply.end("length", outputTokensMax) : reply.end();
};

const records = (text) => text.split("\n").filter(Boolean).map((line) => JSON.parse(line));
function normalSystem({ role, content, sections = {}, toolsAdded = [], toolsRemoved = [] }) {
	const texts = Object.entries(sections).map(([name, text]) => {
		const shown = text ?? null;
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
		return pathFields.has(key) ? "PATH" : value;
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


const noEscape = (t, { out, err }) => t.check("no escape sequence is written", /[\x1b\x07\x9b]/.test(out + err) ? JSON.stringify(out + err).slice(0, 300) : "");
const problem = (text) => (/529|400/.test(text) ? "provider error" : text.trim());
const savedFiles = ({ agent }) => {
	const folder = join(agent, "sessions");
	return existsSync(folder) ? readdirSync(folder, { recursive: true }).filter((name) => name.endsWith(".jsonl")).map((name) => join(folder, name)) : [];
};
const files = { "work/notes.txt": "alpha\n", "agent/prompts/fix.md": "---\ndescription: Fix it\n---\nFix $1\n" };
const test = (scenario, run, options = {}) => ({ noScreen: true, answer: answers(scenario), options: { repository: true, files, settings: { quietStartup: undefined, compaction: undefined }, ...options }, run });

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
const answersOf = ({ work }) => (existsSync(join(work, "answers.json")) ? JSON.parse(readFileSync(join(work, "answers.json"), "utf8")) : null);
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
const withFile = (name, text) => ({ files: { ...files, [name]: text } });
const isRunning = (pid) => { try { process.kill(pid, 0); return true; } catch { return false; } };
const after = (ms) => { let begun; return () => { begun ??= performance.now(); return performance.now() - begun > ms; }; };

const texts = [["plain", "hi"], ["plain", "one", "two"], ["plain", "/fix it"], ["plain"], ["refuse", "hi"], ["overloaded", "hi"], ["length", "hi"], ["think", "hi"], ["tool", "hi"]];
const jsons = [["plain", "hi"], ["plain", "one", "two"], ["think", "hi"], ["tool", "hi"], ["two", "hi"], ["refuse", "hi"], ["retry", "hi"], ["overloaded", "hi"], ["length", "hi"]];
const talks = [["every command", "plain", talkIdle], ["commands while a reply streams", "hang", talkBusy], ["input closed during a reply", "hang", talkAndLeave]];

export const tests = {
	...Object.fromEntries(texts.map(([scenario, ...prompts]) => [`text, ${scenario}: ${prompts.join(" ")}`, test(scenario, async (t) => {
		const ended = await t.run(["-p", ...prompts]);
		t.same("output", { code: ended.code, out: ended.out, err: problem(ended.err) });
		noEscape(t, ended);
	})])),
	...Object.fromEntries(jsons.map(([scenario, ...prompts]) => [`json, ${scenario}: ${prompts.join(" ")}`, test(scenario, async (t) => {
		const ended = await t.run(["--mode", "json", ...prompts]);
		t.same("events", events(ended.out));
		t.same("exit code", ended.code);
		noEscape(t, ended);
	})])),
	...Object.fromEntries(talks.map(([name, scenario, talk]) => [`rpc, ${name}`, test(scenario, async (t) => {
		const ended = await t.run(["--mode", "rpc"], { talk });
		t.same("events", events(ended.out));
		t.same("exit code", [ended.code, ended.signal]);
		t.check("the session is saved", savedFiles(ended.place).some((path) => readFileSync(path, "utf8").includes('"role":"user"')) ? "" : "no file has the prompt");
		noEscape(t, ended);
	})])),
	...Object.fromEntries([["-p", "hi"], ["--mode", "json", "hi"]].map((args) => [`questions of extensions with ${args[0]} ${args[1]}`, test("plain", async (t) => {
		const found = answersOf((await t.run(args)).place);
		t.check("never answered with yes", found?.confirm === false ? "" : JSON.stringify(found));
		t.same("answers", found);
	}, withFile("agent/extensions/ask.js", asking))])),
	...Object.fromEntries([["given", (request) => (request.method === "confirm" ? { confirmed: true } : { value: "mine" })], ["cancelled", () => ({ cancelled: true })], ["empty", () => ({})]].map(([name, make]) => [`rpc, ${name} answers reach the extension`, test("plain", async (t) => {
		const ended = await t.run(["--mode", "rpc"], { talk: answering(make) });
		t.same("answers", answersOf(ended.place));
		t.same("requests", requestsOf(ended.out).map((record) => normal(record)));
	}, withFile("agent/extensions/ask.js", asking))])),
	...Object.fromEntries([[true, ["-p", "hi"]], [true, ["--mode", "json", "hi"]], [false, ["-p", "hi"]]].map(([isAsked, args]) => [`tool approval ${isAsked ? "on" : "off"} with ${args[0]}`, { ...test("danger", async (t) => {
		const { code, place } = await t.run(args);
		t.check(isAsked ? "the tool does not run" : "the tool runs", existsSync(join(place.work, "proof.txt")) !== isAsked && code === 0 ? "" : `exit code ${code}`);
	}, { approves: !isAsked }), pi: false }])),
	...Object.fromEntries(["ask", "always", "never"].map((trust) => [`project trust "${trust}" without a user`, test("plain", async (t) => {
		const ran = existsSync(join((await t.run(["-p", "hi"])).place.work, "project-ran.txt"));
		t.check("only a trusted project runs its extension", ran === (trust === "always") ? "" : `ran: ${ran}`);
		t.same("ran", ran);
	}, { ...withFile("work/.pi/extensions/project.js", projectExtension), repository: false, settings: { defaultProjectTrust: trust } })])),
	...Object.fromEntries(["SIGTERM", "SIGHUP"].flatMap((signal) => [["-p", "hi"], ["--mode", "json", "hi"]].map((args) => [`${signal} with ${args[0]}`, test("hang", async (t) => {
		const isLate = after(signalAfterMs);
		t.same("exit code", (await t.run(args, { signal, signalWhen: () => t.mock.requests.length > 0 && isLate() })).code);
	})]))),
	"SIGTERM ends the shell of a tool": { ...test("sleep", async (t) => {
		const place = t.place();
		const file = join(place.work, "shell.pid");
		const { code } = await t.run(["-p", "hi"], { place, signalWhen: () => existsSync(file) && readFileSync(file, "utf8").endsWith("\n") });
		t.check("no shell is left", code === 143 && !isRunning(Number(readFileSync(file, "utf8"))) ? "" : `exit code ${code}`);
	}), pi: false },
	"a reader that goes away": { ...test("long", async (t) => {
		const { code, place } = await t.run(["--mode", "json", "hi"], { leavesWhen: () => t.mock.requests.length > 0 });
		t.check("the app ends and the session is saved", code === 1 && savedFiles(place).length === 1 ? "" : `exit code ${code}, ${savedFiles(place).length} files`);
	}), pi: false },
	...Object.fromEntries([["--mode", "json", "hi"], ["-p", "hi"]].map((args) => [`--model wins over the opened session, ${args[0]}`, test("plain", async (t) => {
		const { place } = await t.run(args);
		const { out } = await t.run(["--continue", "--model", "mock/mock-b", "--mode", "json", "again"], { place });
		t.same("model", records(out).findLast((record) => record.message?.role === "assistant")?.message.model);
	})])),
	...Object.fromEntries(["json", "rpc"].flatMap((mode) => ["plain", "refuse"].map((scenario) => [`the key of --api-key is written nowhere, ${mode} ${scenario}`, { ...test(scenario, async (t) => {
		const talk = async (client) => {
			const ask = asker(client);
			await ask("prompt", { message: "hi" });
			await client.until(settled(1));
			for (const type of ["get_state", "get_messages", "get_available_models", "get_entries", "get_tree", "cycle_model", "get_state"]) await ask(type);
		};
		const ended = await t.run(["--mode", mode, "--model", "mock/mock-a", "--api-key", secret, ...(mode === "json" ? ["hi"] : [])], mode === "rpc" ? { talk } : {});
		const all = ended.out + ended.err + savedFiles(ended.place).map((path) => readFileSync(path, "utf8")).join("");
		t.check("nowhere", !ended.out.includes("agent_settled") ? "it did not finish" : all.includes(secret) ? "it is written" : "");
	}), pi: false }]))),
	...Object.fromEntries([["-p", "arg"], ["-p", "@notes.txt", "arg"], ["--mode", "json", "one", "two"]].map((args) => [`piped input with ${args.join(" ")}`, test("plain", async (t) => {
		const { code, place } = await t.run(args, { input: "from standard input\n" });
		const prompts = readFileSync(savedFiles(place)[0], "utf8").trimEnd().split("\n").map((line) => JSON.parse(line)).filter((entry) => entry.message?.role === "user").map((entry) => place.plain(entry.message.content[0].text));
		t.same("prompts", { code, prompts });
	})])),
	"pi's own rpc client": { ...test("tool", async (t) => {
		const place = t.place();
		const wrapper = join(place.home, "start.mjs");
		writeFileSync(wrapper, `import { spawn } from "node:child_process";
const child = spawn(${JSON.stringify(resolve(t.command[0]))}, process.argv.slice(2), { stdio: "inherit" });
process.on("SIGTERM", () => child.kill("SIGTERM"));
child.on("exit", (code) => process.exit(code ?? 1));
`);
		const client = new RpcClient({ cliPath: wrapper, cwd: place.work, env: place.env });
		const step = (name, ok) => t.check(name, ok ? "" : "wrong answer");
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
		}
	}), pi: false },
};
