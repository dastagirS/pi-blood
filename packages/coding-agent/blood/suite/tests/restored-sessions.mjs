import { readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { at, linesOf, names, offered, reply, saved, sessionText, system, user } from "../saved-session.mjs";

const mcpServer = join(import.meta.dirname, "../../mcp/test/mock-stdio.mjs");
const tool = (name, more = "") => `pi.registerTool({ name: "${name}", label: "${name}", description: "${name}", parameters: { type: "object", properties: {} }, ${more} execute: async () => ({ content: [{ type: "text", text: "ok" }] }) });`;
const extension = (body) => `export default function (pi) { ${body} }`;
const ownAndIdle = extension(tool("own") + tool("idle", "defaultActive: false,"));
const late = extension(`${tool("own")} pi.on("session_start", () => { ${tool("later")} ${tool("lazy", "defaultActive: false,")} });`);
const mcp = { "agent/mcp.json": JSON.stringify({ mcpServers: { one: { command: process.execPath, args: [mcpServer], exposure: "direct", toolExposure: { "*": "hidden", echo: "direct", "a-b": "direct" } } } }) };
const all = "read bash edit write";
const compaction = (tools) => ({ type: "compaction", summary: "summary", firstKeptEntryId: "00000004", tokensBefore: 10, systemMessage: { ...system(names(tools)), timestamp: 1 } });

const toolCases = [
	["no record", [user("one"), reply("first")]],
	["no record and ls", [user("one"), reply("first")], ["--tools", "+ls"]],
	["the four defaults", saved(all)],
	["only read", saved("read")],
	["read and ls", saved("read ls")],
	["a record without tools", [{ role: "system", content: "", sections: { preamble: "p" } }, user("one"), reply("first")]],
	["tools taken away later", [...saved(all), system([], ["bash", "write"]), user("two"), reply("second")]],
	["tools taken away and added again", [...saved(all), system([], ["bash"]), user("two"), reply("second"), system(["bash", "ls"], ["read"]), user("three"), reply("third")]],
	["an unknown tool", saved("read nothing")],
	["read with +bash", saved("read"), ["--tools", "+bash"]],
	["all with -bash", saved(all), ["--tools", "-bash"]],
	["read with +ls and -read", saved("read"), ["--tools", "+ls,-read"]],
	["read with names", saved("read"), ["--tools", "bash,ls"]],
	["read with a pattern", saved("read"), ["--tools", "e*"]],
	["all without bash", saved(all), ["--exclude-tools", "bash"]],
	["read and ls without ls", saved("read ls"), ["--exclude-tools", "l*"]],
	["read with --no-tools", saved("read"), ["--no-tools"]],
	["read with --no-builtin-tools", saved("read"), ["--no-builtin-tools"]],
	["read with --no-tools and +bash", saved("read"), ["--no-tools", "--tools", "+bash"]],
	["read over defaultTools", saved("read"), [], { settings: { defaultTools: ["bash", "ls"] } }],
	["defaultTools without a record", [user("one"), reply("first")], [], { settings: { defaultTools: ["bash", "ls"] } }],
	["new extension tools", saved("read"), [], { extension: ownAndIdle }],
	["an extension tool that was on", saved("read own"), [], { extension: ownAndIdle }],
	["an extension tool that is off by default was on", saved("read own idle"), [], { extension: ownAndIdle }],
	["an extension tool that was taken away", [...saved("read own"), system([], ["own"]), user("two"), reply("second")], [], { extension: ownAndIdle }],
	["a taken away extension tool with +own", [...saved("read own"), system([], ["own"]), user("two"), reply("second")], ["--tools", "+own"], { extension: ownAndIdle }],
	["a new extension tool with -own", saved("read"), ["--tools", "-own"], { extension: ownAndIdle }],
	["an extension tool that was on with -own", saved("read own"), ["--tools", "-own"], { extension: ownAndIdle }],
	["an idle tool with +idle", saved("read"), ["--tools", "+idle"], { extension: ownAndIdle }],
	["an extension tool that is excluded", saved("read own"), ["--exclude-tools", "own"], { extension: ownAndIdle }],
	["an extension tool in place of read", saved("bash read"), [], { extension: extension(tool("read")) }],
	["an extension tool in place of read that was off", saved("bash"), [], { extension: extension(tool("read")) }],
	["tools registered later were on", saved("read later lazy"), [], { extension: late }],
	["tools registered later are new", saved("read"), [], { extension: late }],
	["a tool registered later was taken away", [...saved("read later"), system([], ["later"]), user("two"), reply("second")], [], { extension: late }],
	["a tool registered later with -later", saved("read later"), ["--tools", "-later"], { extension: late }],
	["a tool registered later is excluded", saved("read later"), ["--exclude-tools", "later"], { extension: late }],
	["an extension chooses the tools", saved("read bash own"), [], { extension: extension(`${tool("own")} pi.on("session_start", () => pi.setActiveTools(["own", "edit"]));`) }],
	["an extension takes a restored tool away before others come", saved("read bash later"), [], { extension: extension(`pi.on("session_start", () => { pi.setActiveTools(["read"]); ${tool("later")} });`) }],
	["an extension adds a tool before others come", saved("read later"), [], { extension: extension(`pi.on("session_start", () => { pi.setActiveTools(["read", "bash"]); ${tool("later")} });`) }],
	["MCP tools were on", saved("read mcp__one__echo"), [], { files: mcp }],
	["MCP tools are new", saved("read"), [], { files: mcp }],
	["an MCP tool was taken away", [...saved("read mcp__one__echo mcp__one__a-b"), system([], ["mcp__one__echo"]), user("two"), reply("second")], [], { files: mcp }],
	["an MCP tool with -name", saved("read mcp__one__echo"), ["--tools", "-mcp__one__echo"], { files: mcp }],
	["MCP tools are excluded", saved("read mcp__one__echo"), ["--exclude-tools", "mcp__*"], { files: mcp }],
	["MCP tools without a record", [user("one"), reply("first")], [], { files: mcp }],
	["a compaction", [...saved("read ls"), user("two"), compaction("read ls"), user("three"), reply("third")]],
	["a compaction and a later change", [...saved("read ls"), user("two"), compaction("read ls"), user("three"), system(["bash"], ["ls"]), reply("third")]],
	["a tool taken away before a compaction", [...saved("read own"), system([], ["own"]), user("two"), compaction("read"), user("three"), reply("third")], [], { extension: ownAndIdle }],
];
const systemsAfter = (path, count) => linesOf(readFileSync(path, "utf8")).slice(count).filter((entry) => entry.message?.role === "system").map(({ message }) => message);

function recorded(path) {
	const tools = new Set();
	for (const message of systemsAfter(path, 0)) {
		for (const item of message.toolsRemoved ?? []) tools.delete(item.name);
		for (const item of message.toolsAdded ?? []) tools.add(item.name);
	}
	return [...tools].sort().join(" ");
}

const settled = (count) => (text) => text.split('"agent_settled"').length > count;
const responded = (id) => (text) => text.includes(`"id":"${id}","type":"response"`);
const options = ({ extension: own, files, ...more } = {}) => ({ repository: true, files: { "work/notes.txt": "alpha\n", ...files, ...(own && { "agent/extensions/ask.js": own }) }, ...more });

const asked = [user("one")];
const answered = [user("one"), reply("first")];
const change = (provider, modelId) => ({ type: "model_change", provider, modelId });
const level = (thinkingLevel) => ({ type: "thinking_level_change", thinkingLevel });
const none = { defaultProvider: undefined, defaultModel: undefined };
const modelCases = [
	["no model entry", asked],
	["no model entry, another default", asked, { settings: { defaultModel: "mock-b" } }],
	["no model entry and no default", asked, { settings: none }],
	["no model entry and an unknown default", asked, { settings: { defaultModel: "gone" } }],
	["no model entry and a default level", asked, { settings: { defaultThinkingLevel: "high" } }],
	["no model entry and a level for the model", asked, { settings: { modelThinkingLevels: { "mock/mock-a": "low" } } }],
	["no model entry but a level", [level("high"), ...asked]],
	["no model entry but a reply", answered, { settings: { defaultModel: "mock-b" } }],
	["no model entry and --model", asked, { args: ["--model", "mock/mock-b"] }],
	["no model entry and --thinking", asked, { args: ["--thinking", "high"] }],
	["an unknown model", [change("mock", "gone"), ...asked]],
	["an unknown model and no default", [change("mock", "gone"), ...asked], { settings: none }],
	["an unknown provider", [change("nowhere", "gone"), ...asked]],
	["a file with only its header", []],
];
function textWithout(work, messages) {
	const [header, , , ...rest] = linesOf(sessionText(work, messages));
	const lines = [header];
	for (const entry of rest) lines.push({ ...entry, parentId: lines.length > 1 ? lines.at(-1).id : null, timestamp: at });
	return `${lines.map((line) => JSON.stringify(line)).join("\n")}\n`;
}

function save(place, text, name = "saved") {
	const path = join(place.home, `${name}.jsonl`);
	writeFileSync(path, text);
	return path;
}

export const defaults = { noScreen: true };
export const tests = {
	...Object.fromEntries(toolCases.map(([name, messages, args = [], more]) => [`tools: ${name}`, { options: options(more), async run(t) {
		const place = t.place();
		const text = sessionText(place.work, messages);
		const path = save(place, text);
		const { code, err } = await t.run(["--session", path, ...args, "-p", "hi"], { place });
		const tools = offered(t.mock.requests.at(-1)?.body);
		t.same("offered", { code, tools });
		t.same("recorded", recorded(path));
		t.check("the record is what was offered", code === 0 && recorded(path) === tools ? "" : `${recorded(path)}, offered ${tools} ${err}`);
		t.check("the old lines stay", readFileSync(path, "utf8").startsWith(text) ? "" : "they changed");
		t.check("one more system message at most", systemsAfter(path, messages.length + 3).length <= 1 ? "" : "there are more");
	} }])),
	...Object.fromEntries([[], ["--tools", "+ls"], ["--exclude-tools", "bash"], ["--tools", "read"]].map((args) => [`switching sessions with ${args.join(" ") || "no option"}`, { options: options({ extension: ownAndIdle }), async run(t) {
		const place = t.place();
		const paths = [["first", saved("read idle")], ["second", [...saved(all), system([], ["write"]), user("two"), reply("second")]], ["plain", [user("one"), reply("first")]]].map(([name, messages]) => save(place, sessionText(place.work, messages, name), name));
		const talk = async ({ say, until }) => {
			let turns = 0;
			let count = 0;
			const ask = async (record) => { count += 1; say({ id: `r${count}`, ...record }); await until(responded(`r${count}`)); };
			const turn = async () => { turns += 1; await ask({ type: "prompt", message: "go" }); await until(settled(turns)); };
			await turn();
			for (const path of [...paths, paths[0]]) { await ask({ type: "switch_session", sessionPath: path }); await turn(); }
			for (const command of [{ type: "clone" }, { type: "fork", entryId: "00000003" }, { type: "new_session" }]) { await ask(command); await turn(); }
		};
		await t.run(["--mode", "rpc", ...args], { place, talk });
		t.same("offered", t.mock.requests.map(({ body }) => offered(body)));
	} }])),
	...Object.fromEntries(modelCases.map(([name, messages, { settings, args = [] } = {}]) => [`model: ${name}`, { options: options({ settings }), async run(t) {
		const place = t.place();
		const text = textWithout(place.work, messages);
		const path = save(place, text);
		const { code, out, err } = await t.run(["--session", path, ...args, "-p", "hi"], { place });
		const after = readFileSync(path, "utf8");
		const added = linesOf(after).slice(linesOf(text).length).map((entry) => [entry.type, entry.modelId ?? entry.thinkingLevel ?? entry.message?.role]);
		const body = t.mock.requests.at(-1)?.body;
		t.same("answer", { code, out, err: err.trim(), model: body?.model, effort: body?.reasoning_effort, added });
		t.check("the old lines stay", after.startsWith(text) ? "" : "they changed");
	} }])),
};
