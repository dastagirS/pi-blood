import { mkdirSync, readFileSync, readdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { check, finish, home, run } from "./lab.mjs";

const defaultTools = "bash edit read write";
const oldTime = "2026-01-02T03:04:05.000Z";

const isPrompt = (message) => message.role === "system" || message.role === "developer";
const textOf = (content) => (typeof content === "string" ? content : content.map((part) => part.text).join(""));
const promptsOf = (body) => body.messages.filter(isPrompt).map((message) => textOf(message.content));
const offered = (body) => (body.tools ?? []).map((tool) => tool.function.name).sort().join(" ");
const sessionFiles = ({ agent }) => readdirSync(join(agent, "sessions"), { recursive: true }).filter((name) => name.endsWith(".jsonl")).map((name) => join(agent, "sessions", name));
const linesOf = (path) => readFileSync(path, "utf8").trimEnd().split("\n").map((line) => JSON.parse(line));
const systemsOf = (path) => linesOf(path).filter((entry) => entry.message?.role === "system").map((entry) => entry.message);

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

async function turn(name, isPi, args, place, tools = defaultTools) {
	const result = await run(isPi, "plain", [...args, "-p", "hi"], { place });
	const body = result.bodies.at(-1);
	const prompts = body ? promptsOf(body) : [];
	check(`${name}: one prompt at the head`, result.code === 0 && prompts.length === 1 && isPrompt(body.messages[0]), `  code ${result.code}, ${prompts.length} prompts ${result.err}`);
	check(`${name}: the right tools`, body !== undefined && offered(body) === tools, `  ${body && offered(body)}`);
	return { result, body, prompt: prompts[0] ?? "" };
}

function checkFile(name, path, prompt) {
	const state = replay(systemsOf(path));
	const missing = state.texts.filter((text) => !prompt.includes(text));
	const extra = state.texts.reduce((rest, text) => rest.replace(text, ""), prompt).trim();
	check(`${name}: the saved state is the prompt that was sent`, state.texts.length > 0 && missing.length === 0 && extra === "", `  missing ${missing.length}, left over ${JSON.stringify(extra.slice(0, 200))}`);
	return state;
}

async function startSession(options = {}, args = [], tools = defaultTools) {
	const place = home("http://127.0.0.1:9/v1", options);
	const first = await turn("new session", false, args, place, tools);
	const [path] = sessionFiles(place);
	return { place, path, first };
}

async function checkOwnFile() {
	const { place, path, first } = await startSession();
	const kinds = linesOf(path).map((entry) => entry.message?.role ?? entry.type);
	check("new session: the system message stands before the first prompt", kinds.indexOf("system") > 0 && kinds.indexOf("system") === kinds.indexOf("user") - 1, `  ${kinds}`);
	checkFile("new session", path, first.prompt);
	await turn("nothing changed", false, ["--continue"], place);
	check("nothing changed: no second system message", systemsOf(path).length === 1, `  ${systemsOf(path).length}`);
	await turn("another model", false, ["--continue", "--model", "mock/mock-b"], place);
	const change = systemsOf(path).at(-1);
	check("another model: only the model section is written", systemsOf(path).length === 2 && Object.keys(change.sections).join() === "model" && !change.toolsAdded && !change.toolsRemoved, `  ${JSON.stringify(change).slice(0, 300)}`);
	await turn("fewer tools", false, ["--continue", "--model", "mock/mock-b", "--tools", "read"], place, "read");
	check("fewer tools: the others are removed", systemsOf(path).at(-1).toolsRemoved?.map((tool) => tool.name).sort().join(" ") === "bash edit write", `  ${JSON.stringify(systemsOf(path).at(-1)).slice(0, 300)}`);
}

async function checkInPi() {
	const { place, path } = await startSession();
	const before = readFileSync(path, "utf8");
	await turn("our session in pi", true, ["--session", path], place);
	const after = readFileSync(path, "utf8");
	check("our session in pi: nothing we wrote is changed", after.startsWith(before) && after.length > before.length);
	const count = systemsOf(path).length;
	const back = await turn("and back in this app", false, ["--session", path], place);
	check("and back in this app: what pi wrote stays", readFileSync(path, "utf8").startsWith(after));
	checkFile("and back in this app", path, back.prompt);
	await turn("once more in this app", false, ["--session", path], place);
	check("once more in this app: nothing new is written", systemsOf(path).length <= count + 1, `  ${count} then ${systemsOf(path).length}`);
}

async function checkPiFile() {
	const place = home("http://127.0.0.1:9/v1");
	await turn("a session of pi", true, [], place);
	const [path] = sessionFiles(place);
	const before = readFileSync(path, "utf8");
	const own = await turn("a session of pi in this app", false, ["--session", path], place);
	check("a session of pi in this app: nothing is rewritten", readFileSync(path, "utf8").startsWith(before));
	checkFile("a session of pi in this app", path, own.prompt);
	check("a session of pi in this app: prompt and tools are equal, so no second system message", systemsOf(path).length === 1, `  ${JSON.stringify(systemsOf(path).slice(1)).slice(0, 300)}`);
}

async function checkOldFile() {
	const place = home("http://127.0.0.1:9/v1");
	const folder = join(place.agent, "sessions", "old");
	mkdirSync(folder, { recursive: true });
	const path = join(folder, "old.jsonl");
	const entries = [{ type: "session", version: 3, id: "old", timestamp: oldTime, cwd: place.work }, { type: "model_change", id: "00000002", parentId: null, timestamp: oldTime, provider: "mock", modelId: "mock-a" }, { type: "message", id: "00000001", parentId: "00000002", timestamp: oldTime, message: { role: "user", content: "before", timestamp: 1 } }];
	const text = `${entries.map((entry) => JSON.stringify(entry)).join("\n")}\n`;
	writeFileSync(path, text);
	const own = await turn("a file without a system message", false, ["--session", path], place);
	check("a file without a system message: one is added at its end", readFileSync(path, "utf8").startsWith(text) && systemsOf(path).length === 1, `  ${systemsOf(path).length}`);
	checkFile("a file without a system message", path, own.prompt);
}

async function checkCopies() {
	const { place, path } = await startSession();
	await turn("fork", false, ["--fork", path], place);
	const forked = sessionFiles(place).find((name) => name !== path);
	check("fork: the copy has the system message once", systemsOf(forked).length === 1, `  ${systemsOf(forked).length}`);
	const none = home("http://127.0.0.1:9/v1");
	await turn("--no-session", false, ["--no-session"], none);
	let files = [];
	try { files = sessionFiles(none); } catch { files = []; }
	check("--no-session: no file is written", files.length === 0);
}

const settled = (count) => (text) => text.split('"agent_settled"').length > count;
const answered = (id) => (text) => text.includes(`"id":"${id}","type":"response"`);

async function checkCompaction() {
	const place = home("http://127.0.0.1:9/v1", { settings: { compaction: { enabled: true, reserveTokens: 100, keepRecentTokens: 1 } } });
	const talk = async ({ say, until }) => {
		for (const [index, message] of ["one", "two", "three"].entries()) {
			say({ id: `p${index}`, type: "prompt", message });
			await until(settled(index + 1));
		}
		say({ id: "c", type: "compact" });
		await until(answered("c"));
		say({ id: "p3", type: "prompt", message: "four" });
		await until(settled(4));
		say({ id: "k", type: "clone" });
		await until(answered("k"));
		say({ id: "p4", type: "prompt", message: "five" });
		await until(settled(5));
		say({ id: "m", type: "get_messages" });
		await until(answered("m"));
	};
	const result = await run(false, "plain", ["--mode", "rpc"], { place, talk });
	const answers = result.out.split("\n").filter(Boolean).map((line) => JSON.parse(line));
	const compacted = answers.find((record) => record.id === "c");
	check("compaction: it worked", compacted?.success === true, `  ${JSON.stringify(compacted)?.slice(0, 300)}`);
	const turns = result.bodies.filter((body) => body.tools?.length > 0);
	check("compaction and clone: every turn has one prompt at the head", turns.length === 5 && turns.every((body) => promptsOf(body).length === 1 && isPrompt(body.messages[0])), `  ${turns.map((body) => promptsOf(body).length)}`);
	check("compaction and clone: the prompt stays the same", new Set(turns.map((body) => promptsOf(body)[0])).size === 1);
	const messages = answers.find((record) => record.id === "m")?.data.messages ?? [];
	check("compaction and clone: get_messages has one system message", messages.filter((message) => message.role === "system").length === 1 && messages[0].role === "system", `  ${messages.map((message) => message.role)}`);
	for (const path of sessionFiles(place)) {
		const entries = linesOf(path);
		const entry = entries.find((line) => line.type === "compaction");
		const state = replay([entry?.systemMessage ?? {}]);
		check("compaction: the entry holds the whole state", state.tools === defaultTools && state.texts.every((text) => promptsOf(turns[0])[0].includes(text)) && state.texts.length > 0, `  ${state.sections} | ${state.tools}`);
		check("compaction: the system message is there once", systemsOf(path).length === 1, `  ${systemsOf(path).length}`);
	}
	const [path] = sessionFiles(place);
	await turn("a compacted session in pi", true, ["--session", path], place);
	await turn("a compacted session again in this app", false, ["--session", path], place);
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

async function compareSections() {
	const found = [];
	for (const isPi of [false, true]) {
		const place = home("http://127.0.0.1:9/v1", { extension: changing });
		const { bodies } = await run(isPi, "plain", ["-p", "first", "second", "third"], { place });
		const systems = systemsOf(sessionFiles(place)[0]).map(({ sections }) => ({ ...sections, preamble: undefined, tools: undefined, docs: undefined, cwd: undefined, rules: sections.rules?.replaceAll("Use run_command ", "Use bash ") }));
		found.push({ systems, sent: bodies.map((body) => [promptsOf(body).at(0).includes("ONCE"), promptsOf(body).at(0).includes("ONE RULE")]) });
	}
	const [own, theirs] = found.map((item) => JSON.stringify(item));
	check("sections of an extension come, stay away and are taken back as in pi", found[0].systems.length === 2 && found[0].systems[1].extra === null && own === theirs, `  app ${own}\n  pi  ${theirs}`);
}

async function checkExtensions() {
	const added = await startSession({ extension: adding }, [], "bash edit own read write");
	const text = readFileSync(added.path, "utf8");
	check("a named section of an extension is sent and saved", added.first.prompt.includes("<extra>\nADDED\n</extra>") && systemsOf(added.path)[0].sections.extra === "<extra>\nADDED\n</extra>");
	check("text of an extension without a name is sent and not saved", added.first.prompt.includes("NAMELESS") && !text.includes("NAMELESS"));
	check("tools of an extension are saved with the first message", systemsOf(added.path).length === 1 && systemsOf(added.path)[0].toolsAdded.some((tool) => tool.name === "own"), `  ${systemsOf(added.path).length}`);
	const forced = await startSession({ extension: forcing });
	check("a forced prompt is sent and not saved", forced.first.prompt === "FORCED" && !readFileSync(forced.path, "utf8").includes("FORCED") && replay(systemsOf(forced.path)).sections.includes("preamble"));
}

try {
	for (const part of [checkOwnFile, checkInPi, checkPiFile, checkOldFile, checkCopies, checkCompaction, checkExtensions, compareSections]) await part();
} finally {
	finish();
}
