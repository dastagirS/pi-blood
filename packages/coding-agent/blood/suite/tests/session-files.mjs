import { existsSync, mkdirSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import { createServer } from "node:http";
import { join } from "node:path";
import { contentText } from "../mock.mjs";
import { idAt, linesOf, offered, reply, saved, sessionText, system, user } from "../saved-session.mjs";
import { sleep } from "../screen.mjs";

const fakeClaude = join(import.meta.dirname, "../../claude_cli/test/fake-claude.mjs");
const preamble = "You are a coding assistant running inside pi";
const oldText = "OLD PROMPT TEXT";
const defaultTools = "bash edit read write";
const limitMs = 15000;
const longPromptBytes = 50_000;
const sections = (text) => ({ preamble: text, extra: `<extra>\n${text}\n</extra>` });
const isPrompt = (message) => message.role === "system" || message.role === "developer";
const promptsOf = (body) => (body?.messages ?? []).filter(isPrompt).map((message) => contentText(message.content));
const texts = (body) => (body?.messages ?? []).filter((message) => !isPrompt(message)).map(({ content }) => contentText(content));
const settled = (count) => (text) => text.split('"agent_settled"').length > count;
const responded = (id) => (text) => text.includes(`"id":"${id}","type":"response"`);

const sessionFiles = ({ agent }) => {
	const folder = join(agent, "sessions");
	return existsSync(folder) ? readdirSync(folder, { recursive: true }).filter((name) => name.endsWith(".jsonl")).map((name) => join(folder, name)) : [];
};
const entriesOf = (path) => linesOf(readFileSync(path, "utf8"));
const systemsOf = (path) => entriesOf(path).filter((entry) => entry.message?.role === "system").map((entry) => entry.message);

function change(entries) {
	const found = entries.filter((entry) => entry.message?.role === "system").map(({ message }) => ({ added: (message.toolsAdded ?? []).map((tool) => tool.name).sort(), removed: (message.toolsRemoved ?? []).map((tool) => tool.name).sort(), gone: Object.entries(message.sections ?? {}).filter(([, text]) => text === null).map(([name]) => name) }));
	return found.map(({ added, removed, gone }) => ({ added: added.filter((name) => !removed.includes(name)), removed: removed.filter((name) => !added.includes(name)), gone }));
}

const twoBranches = [
	system(["read", "bash"], [], sections("old")), user("alpha one"), reply("alpha answer"),
	system(["edit"], ["bash"], { preamble: "new" }), user("beta two"), reply("beta answer"),
	{ ...system(["ls"], [], { extra: null }), parent: idAt(2) }, user("gamma three"), reply("gamma answer"),
];

function pageData(path) {
	const html = readFileSync(path, "utf8");
	const data = /<script id="session-data"[^>]*>([^<]*)<\/script>/.exec(html)?.[1] ?? "";
	return JSON.parse(Buffer.from(data, "base64").toString("utf8"));
}

function replay(messages) {
	const sections = new Map();
	const tools = new Map();
	for (const message of messages) {
		for (const [name, text] of Object.entries(message.sections ?? {})) {
			if (text === null) sections.delete(name);
			else sections.set(name, text);
		}
		for (const { name } of message.toolsRemoved ?? []) tools.delete(name);
		for (const tool of message.toolsAdded ?? []) tools.set(tool.name, tool);
	}
	return { sections: [...sections.keys()].sort().join(" "), texts: [...sections.values()], tools: [...tools.keys()].sort().join(" ") };
}

const adding = `export default function (pi) {
	pi.registerTool({ name: "own", label: "own", description: "own", promptSnippet: "Own tool", parameters: { type: "object", properties: {} }, execute: async () => ({ content: [] }) });
	pi.on("before_agent_start", (event) => { event.systemPromptOptions.sections.extra = "ADDED"; });
	pi.on("context_with_system", (event) => ({ messages: [...event.messages, { role: "system", content: "NAMELESS", timestamp: 1 }] }));
}`;
const forcing = 'export default function (pi) { pi.on("before_agent_start", () => ({ systemPrompt: "FORCED" })); }';

const changing = `export default function (pi) {
	pi.on("before_agent_start", (event) => {
		if (event.prompt !== "first") return;
		event.systemPromptOptions.sections.extra = "ONCE";
		event.systemPromptOptions.sections.rules = "ONE RULE";
	});
}`;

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
const oldMessages = [
	system(["read", "bash"], [], { preamble: oldText, extra: `<extra>\n${oldText}\n</extra>` }), user("one"), reply("first"),
	{ type: "compaction", summary: "summary", firstKeptEntryId: "00000004", tokensBefore: 10, systemMessage: { ...system(["read", "bash"], [], { preamble: oldText }), timestamp: 1 } },
	user("two"), system([], ["bash"], { preamble: `${oldText} again` }), reply("second"),
];


function save(place, text, name = "saved") {
	const path = join(place.home, `${name}.jsonl`);
	writeFileSync(path, text);
	return path;
}

async function turn(t, name, args, place, { tools = defaultTools, isPi = false } = {}) {
	const { code, err } = await (isPi ? t.runPi([...args, "-p", "hi"], { place }) : t.run([...args, "-p", "hi"], { place }));
	const body = t.mock.requests.at(-1)?.body;
	const prompts = promptsOf(body);
	t.check(`${name}: one prompt at the head`, code === 0 && prompts.length === 1 && isPrompt(body.messages[0]) ? "" : `exit code ${code}, ${prompts.length} prompts ${err}`);
	t.check(`${name}: the right tools`, offered(body) === tools ? "" : offered(body));
	return prompts[0] ?? "";
}

function checkFile(t, name, path, prompt) {
	const state = replay(systemsOf(path));
	const missing = state.texts.filter((text) => !prompt.includes(text));
	const extra = state.texts.reduce((rest, text) => rest.replace(text, ""), prompt).trim();
	t.check(`${name}: the saved state is the prompt that was sent`, state.texts.length > 0 && missing.length === 0 && extra === "" ? "" : `${missing.length} missing, left over ${extra.slice(0, 200)}`);
}

const screenOptions = { cols: 160, rows: 45, settings: { branchSummary: { skipPrompt: true }, compaction: undefined } };
function openOn(t, messages, name = "saved") {
	const place = t.place();
	return { place, path: save(place, sessionText(place.work, messages), name) };
}

async function ask(t, text) {
	const known = t.mock.requests.length;
	await t.say(text);
	await t.session.screen.until(() => t.mock.requests.length > known, limitMs);
	await t.settle();
	return t.mock.requests.at(-1)?.body;
}

export const defaults = { noScreen: true };
export const tests = {
	"a new session, then changes": { pi: false, async run(t) {
		const place = t.place();
		const prompt = await turn(t, "new", [], place);
		const [path] = sessionFiles(place);
		const kinds = entriesOf(path).map((entry) => entry.message?.role ?? entry.type);
		t.check("the system message stands before the first prompt", kinds.indexOf("system") > 0 && kinds.indexOf("system") === kinds.indexOf("user") - 1 ? "" : kinds.join(" "));
		checkFile(t, "new", path, prompt);
		await turn(t, "nothing changed", ["--continue"], place);
		t.check("nothing changed: no second system message", systemsOf(path).length === 1 ? "" : `${systemsOf(path).length}`);
		await turn(t, "another model", ["--continue", "--model", "mock/mock-b"], place);
		const change = systemsOf(path).at(-1);
		t.check("another model: only the model section is written", systemsOf(path).length === 2 && Object.keys(change.sections).join() === "model" && !change.toolsAdded && !change.toolsRemoved ? "" : JSON.stringify(change).slice(0, 300));
		await turn(t, "fewer tools", ["--continue", "--model", "mock/mock-b", "--tools", "read"], place, { tools: "read" });
		t.check("fewer tools: the others are removed", systemsOf(path).at(-1).toolsRemoved?.map((tool) => tool.name).sort().join(" ") === "bash edit write" ? "" : "wrong record");
	} },
	"--fork copies the system message once": { pi: false, async run(t) {
		const place = t.place();
		await turn(t, "new", [], place);
		const [path] = sessionFiles(place);
		await turn(t, "fork", ["--fork", path], place);
		const forked = sessionFiles(place).find((name) => name !== path);
		t.check("once", systemsOf(forked).length === 1 ? "" : `${systemsOf(forked).length}`);
	} },
	"our session in pi and back": { pi: false, async run(t) {
		const place = t.place();
		await turn(t, "new", [], place);
		const [path] = sessionFiles(place);
		const before = readFileSync(path, "utf8");
		await turn(t, "in pi", ["--session", path], place, { isPi: true });
		const after = readFileSync(path, "utf8");
		t.check("nothing we wrote is changed", after.startsWith(before) && after.length > before.length ? "" : "it changed");
		const prompt = await turn(t, "back", ["--session", path], place);
		t.check("what pi wrote stays", readFileSync(path, "utf8").startsWith(after) ? "" : "it changed");
		checkFile(t, "back", path, prompt);
	} },
	"a session of pi in this app": { pi: false, async run(t) {
		const place = t.place();
		await turn(t, "in pi", [], place, { isPi: true });
		const [path] = sessionFiles(place);
		const before = readFileSync(path, "utf8");
		const prompt = await turn(t, "here", ["--session", path], place);
		t.check("nothing is rewritten", readFileSync(path, "utf8").startsWith(before) ? "" : "it changed");
		checkFile(t, "here", path, prompt);
		t.check("prompt and tools are equal, so no second system message", systemsOf(path).length === 1 ? "" : `${systemsOf(path).length}`);
	} },
	"compaction and clone keep one prompt": { pi: false, options: { settings: { compaction: { enabled: true, reserveTokens: 100, keepRecentTokens: 1 } } }, async run(t) {
		const place = t.place();
		const talk = async ({ say, until }) => {
			const send = async (id, message, count) => { say({ id, type: "prompt", message }); await until(settled(count)); };
			for (const [index, message] of ["one", "two", "three"].entries()) await send(`p${index}`, message, index + 1);
			say({ id: "c", type: "compact" });
			await until(responded("c"));
			await send("p3", "four", 4);
			say({ id: "k", type: "clone" });
			await until(responded("k"));
			await send("p4", "five", 5);
		};
		const { out } = await t.run(["--mode", "rpc"], { place, talk });
		t.check("the compaction worked", linesOf(out).find((record) => record.id === "c")?.success === true ? "" : "it failed");
		const turns = t.mock.requests.map(({ body }) => body).filter((body) => body.tools?.length > 0);
		t.check("every turn has the same prompt once", turns.length === 5 && turns.every((body) => promptsOf(body).length === 1) && new Set(turns.map((body) => promptsOf(body)[0])).size === 1 ? "" : turns.map((body) => promptsOf(body).length).join(" "));
		for (const [index, path] of sessionFiles(place).entries()) {
			const state = replay([entriesOf(path).find((line) => line.type === "compaction")?.systemMessage ?? {}]);
			t.check(`file ${index}: the entry of the compaction holds the whole state`, state.tools === defaultTools && state.texts.length > 0 && systemsOf(path).length === 1 ? "" : `${state.sections} | ${state.tools}`);
		}
	} },
	"sections and tools of extensions are saved": { pi: false, options: { files: { "agent/extensions/ask.js": adding } }, async run(t) {
		const place = t.place();
		const { code, err } = await t.run(["-p", "hi"], { place });
		const prompt = promptsOf(t.mock.requests.at(-1)?.body).join("");
		const [path] = sessionFiles(place);
		t.check("it works", code === 0 ? "" : err);
		t.check("a named section is sent and saved", prompt.includes("<extra>\nADDED\n</extra>") && systemsOf(path)[0].sections.extra === "<extra>\nADDED\n</extra>" ? "" : "it is not");
		t.check("text without a name is sent and not saved", prompt.includes("NAMELESS") && !readFileSync(path, "utf8").includes("NAMELESS") ? "" : "wrong");
		t.check("the tool is saved", systemsOf(path)[0].toolsAdded.some((tool) => tool.name === "own") ? "" : "it is not");
	} },
	"a forced prompt is not saved": { pi: false, options: { files: { "agent/extensions/ask.js": forcing } }, async run(t) {
		const place = t.place();
		const prompt = await turn(t, "new", [], place);
		t.check("sent and not saved", prompt === "FORCED" && !readFileSync(sessionFiles(place)[0], "utf8").includes("FORCED") ? "" : prompt.slice(0, 200));
	} },
	"sections of an extension come and go": { options: { files: { "agent/extensions/ask.js": changing } }, async run(t) {
		const { place } = await t.run(["-p", "first", "second", "third"]);
		t.same("saved", systemsOf(sessionFiles(place)[0]).map(({ sections: own }) => ({ extra: own.extra, rules: own.rules, model: own.model })));
		t.same("sent", t.mock.requests.map(({ body }) => [promptsOf(body)[0].includes("ONCE"), promptsOf(body)[0].includes("ONE RULE")]));
	} },
	...Object.fromEntries([["/clone", twoBranches, { type: "clone" }], ["/fork before the prompt after a change", twoBranches.slice(0, 6), { type: "fork", entryId: idAt(4) }], ["/fork on another branch", twoBranches, { type: "fork", entryId: idAt(7) }], ["/fork before the first prompt", twoBranches, { type: "fork", entryId: idAt(1) }]].map(([name, messages, command]) => [name, async (t) => {
		const { place, path } = openOn(t, messages);
		const source = readFileSync(path, "utf8");
		const talk = async ({ say, until }) => {
			say({ id: "c", ...command });
			await until(responded("c"));
			say({ id: "p", type: "prompt", message: "go on" });
			await until(settled(1));
		};
		await t.run(["--mode", "rpc", "--session", path], { place, talk });
		const body = t.mock.requests.at(-1)?.body;
		t.same("answer", { tools: offered(body), texts: texts(body), prompts: promptsOf(body).length, systems: change(sessionFiles(place).flatMap(entriesOf)), isSame: readFileSync(path, "utf8") === source });
	}])),
	...Object.fromEntries([["the end of the first part", "alpha answer"], ["the prompt after the change", "beta two"], ["the end of the other branch", "beta answer"], ["the first prompt", "alpha one"]].map(([name, target]) => [`/tree to ${name}`, { options: screenOptions, async run(t) {
		const { place, path } = openOn(t, twoBranches);
		const before = readFileSync(path, "utf8");
		t.session = await t.open({ place, args: ["--session", path] });
		await t.say("/tree");
		await t.press(target, "\r", "\x15");
		const body = await ask(t, "go on");
		await t.session.screen.until(() => readFileSync(path, "utf8").length > before.length, limitMs);
		const text = readFileSync(path, "utf8");
		t.same("answer", { tools: offered(body), texts: texts(body), prompts: promptsOf(body).length, change: change(linesOf(text.slice(before.length))), kept: text.startsWith(before) });
	} }])),
	"/import with several system messages": { options: screenOptions, async run(t) {
		const { place, path } = openOn(t, [...saved("read bash"), system(["ls"], ["bash"], sections("x")), user("two"), reply("second"), system([], ["read"], { extra: null }), user("three"), reply("third")], "brought");
		t.session = await t.open({ place });
		await t.say(`/import ${path}`);
		await t.press("\r");
		const body = await ask(t, "go on");
		const source = readFileSync(path, "utf8");
		const copy = sessionFiles(place).map((file) => readFileSync(file, "utf8")).find((text) => text.startsWith(source)) ?? "";
		t.same("answer", { tools: offered(body), texts: texts(body), prompts: promptsOf(body).length, change: copy ? change(linesOf(copy.slice(source.length))) : null });
	} },
	"/export as a page and as JSONL": { options: screenOptions, async run(t) {
		const { place, path } = openOn(t, twoBranches);
		t.session = await t.open({ place, args: ["--session", path] });
		for (const name of ["page.html", "copy.jsonl"]) await t.say(`/export ${name}`);
		await t.session.screen.until(() => existsSync(join(place.work, "copy.jsonl")), limitMs);
		const { entries, leafId } = pageData(join(place.work, "page.html"));
		const kept = (entry) => entry.message ?? entry.type;
		t.same("page", { entries: entries.map(kept), leafId });
		t.same("copy", entriesOf(join(place.work, "copy.jsonl")).slice(1).map(({ id, parentId, ...entry }) => [id, parentId, kept(entry)]));
	} },
	"/resume lists titles and counts and searches no prompt": { options: screenOptions, async run(t) {
		const place = t.place();
		const folder = join(place.agent, "sessions", `--${place.work.slice(1).replaceAll("/", "-")}--`);
		mkdirSync(folder, { recursive: true });
		const hidden = sections(`hiddenword ${"rule ".repeat(longPromptBytes / 5)}`);
		for (const [name, word, extra] of [["a", "zebra", []], ["b", "quokka", [system([], ["bash"]), user("later"), reply("again")]]]) writeFileSync(join(folder, `${name}.jsonl`), sessionText(place.work, [system(["read", "bash"], [], hidden), user(`${word} question`), reply(`${word} answer`), ...extra], name));
		t.session = await t.open({ place });
		await t.say("/resume");
		await t.sees("quokka question", limitMs);
		const rows = () => ["zebra", "quokka"].map((word) => t.session.screen.lines().find((line) => line.includes(`${word} question`)) ?? "").map((line) => /question\s+(\d+)\s/.exec(line)?.[1] ?? "-").join(" ");
		const lists = [rows()];
		for (const word of ["zebra", "hiddenword"]) {
			await t.press(word);
			await sleep(400);
			lists.push(rows());
			await t.press("\x7f".repeat(word.length));
		}
		t.same("rows", lists);
	} },
	"a file without a system message": { pi: false, async run(t) {
		const { place, path } = openOn(t, [user("old question"), reply("old answer")]);
		const text = readFileSync(path, "utf8");
		const prompt = await turn(t, "open", ["--session", path], place);
		t.check("one is added at its end", readFileSync(path, "utf8").startsWith(text) && systemsOf(path).length === 1 ? "" : `${systemsOf(path).length}`);
		checkFile(t, "open", path, prompt);
	} },
	...Object.fromEntries(drivers.map(([api, { model = "mock-a", key = "test", env } = {}]) => [`one prompt with ${api}`, { pi: false, async run(t) {
		const bodies = [];
		const server = createServer((request, response) => {
			const pieces = [];
			request.on("data", (data) => pieces.push(data));
			request.on("end", () => { bodies.push(Buffer.concat(pieces).toString("utf8")); response.writeHead(400, { "content-type": "application/json" }).end('{"error":{"message":"refused"}}'); });
		});
		await new Promise((done) => server.listen(0, "127.0.0.1", done));
		try {
			const url = `http://127.0.0.1:${server.address().port}/v1`;
			const spec = { id: model, name: model, reasoning: false, input: ["text"], contextWindow: 200000, maxTokens: 4096, cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 } };
			const place = t.place({ env, files: { "agent/models.json": { providers: { mock: { baseUrl: url, apiKey: key, api, models: [spec] } } } } });
			const path = save(place, sessionText(place.work, oldMessages));
			const { err } = await t.run(["--session", path, "--model", `mock/${model}`, "-p", "hi"], { place });
			const sent = bodies[0] ?? "";
			t.check("one request with the present prompt", bodies.length === 1 && sent.split(preamble).length === 2 && !sent.includes(oldText) && sent.includes("summary") && sent.includes("second") ? "" : `${bodies.length} requests ${err.slice(0, 300)}`);
			const added = entriesOf(path).slice(oldMessages.length + 3).filter((entry) => entry.message?.role === "system");
			t.check("the change is saved once", added.length === 1 && added[0].message.sections.preamble.startsWith(preamble) ? "" : `${added.length}`);
		} finally { server.closeAllConnections(); server.close(); }
	} }])),
	"one prompt with the Claude CLI": { pi: false, async run(t) {
		const place = t.place();
		Object.assign(place.env, { PI_CLAUDE_CLI_COMMAND: fakeClaude, FAKE_CLAUDE_DIR: place.home });
		const path = save(place, sessionText(place.work, oldMessages));
		const { err } = await t.run(["--session", path, "--model", "pi-claude-cli/claude-haiku-4-5", "-p", "hi"], { place });
		const log = entriesOf(join(place.home, "log.jsonl"));
		const starts = log.filter((entry) => entry.event === "start" && entry.prompt);
		t.check("one process with the present prompt", starts.length === 1 && starts[0].prompt.split(preamble).length === 2 && !JSON.stringify(log).includes(oldText) ? "" : `${starts.length} ${err.slice(0, 300)}`);
	} },
};
