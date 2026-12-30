import { readFileSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { check, finish, home, run } from "./lab.mjs";
import { linesOf, names, offered, reply, saved, sessionText, system, user } from "./saved-session.mjs";

const casesMin = 30;
const mcpServer = join(dirname(fileURLToPath(import.meta.url)), "../mcp/test/mock-stdio.mjs");
const knownDifferences = [
	"Tools that this app does not have (powershell, grep, find, codemode, tool_search) are not in the saved sessions here.",
	"The order of the tools is not compared.",
];

const tool = (name, more = "") => `pi.registerTool({ name: "${name}", label: "${name}", description: "${name}", parameters: { type: "object", properties: {} }, ${more} execute: async () => ({ content: [{ type: "text", text: "ok" }] }) });`;
const extension = (body) => `export default function (pi) { ${body} }`;
const ownAndIdle = extension(tool("own") + tool("idle", "defaultActive: false,"));
const late = extension(`${tool("own")} pi.on("session_start", () => { ${tool("later")} ${tool("lazy", "defaultActive: false,")} });`);
const mcp = { "agent/mcp.json": JSON.stringify({ mcpServers: { one: { command: process.execPath, args: [mcpServer], exposure: "direct", toolExposure: { "*": "hidden", echo: "direct", "a-b": "direct" } } } }) };
const all = "read bash edit write";
const compaction = (tools) => ({ type: "compaction", summary: "summary", firstKeptEntryId: "00000004", tokensBefore: 10, systemMessage: { ...system(names(tools)), timestamp: 1 } });

const cases = [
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

async function compareCases() {
	check(`at least ${casesMin} cases`, cases.length >= casesMin, `  ${cases.length}`);
	for (const [name, messages, args = [], options = {}] of cases) {
		const found = [];
		for (const isPi of [false, true]) {
			const place = home("http://127.0.0.1:9/v1", options);
			const path = join(place.folder, "saved.jsonl");
			const text = sessionText(place.work, messages);
			writeFileSync(path, text);
			const result = await run(isPi, "plain", ["--session", path, ...args, "-p", "hi"], { place });
			found.push({ tools: offered(result.bodies.at(-1)), saved: recorded(path), count: systemsAfter(path, messages.length + 3).length, kept: readFileSync(path, "utf8").startsWith(text), code: result.code, err: result.err });
		}
		const [own, theirs] = found;
		check(name, own.code === 0 && own.tools === theirs.tools && own.tools !== "no request", `  app ${own.code} ${own.tools} ${own.err.slice(0, 200)}\n  pi  ${theirs.code} ${theirs.tools} ${theirs.err.slice(0, 200)}`);
		check(`${name}: what is recorded`, own.kept && own.saved === theirs.saved && own.saved === own.tools, `  app ${own.saved}\n  pi  ${theirs.saved}`);
		check(`${name}: one more system message at most`, own.count <= 1 && own.count >= Math.min(theirs.count, 1), `  app ${own.count}, pi ${theirs.count}`);
	}
}

const settled = (count) => (text) => text.split('"agent_settled"').length > count;
const answered = (id) => (text) => text.includes(`"id":"${id}","type":"response"`);

async function compareSwitches() {
	for (const args of [[], ["--tools", "+ls"], ["--exclude-tools", "bash"], ["--tools", "read"]]) {
		const requests = [];
		for (const isPi of [false, true]) {
			const place = home("http://127.0.0.1:9/v1", { extension: ownAndIdle });
			const paths = [["first", saved("read idle")], ["second", [...saved(all), system([], ["write"]), user("two"), reply("second")]], ["plain", [user("one"), reply("first")]]].map(([name, messages]) => {
				const path = join(place.folder, `${name}.jsonl`);
				writeFileSync(path, sessionText(place.work, messages, name));
				return path;
			});
			const talk = async ({ say, until }) => {
				let turns = 0;
				let count = 0;
				const ask = async (record) => { count += 1; say({ id: `r${count}`, ...record }); await until(answered(`r${count}`)); };
				const turn = async () => { turns += 1; await ask({ type: "prompt", message: "go" }); await until(settled(turns)); };
				await turn();
				for (const path of [...paths, paths[0]]) { await ask({ type: "switch_session", sessionPath: path }); await turn(); }
				await ask({ type: "clone" });
				await turn();
				await ask({ type: "fork", entryId: "00000003" });
				await turn();
				await ask({ type: "new_session" });
				await turn();
			};
			const result = await run(isPi, "plain", ["--mode", "rpc", ...args], { place, talk });
			requests.push(result.bodies.map(offered));
		}
		const [own, theirs] = requests;
		check(`switch_session, clone, fork and new_session with ${args.join(" ") || "no option"}`, own.length === 8 && JSON.stringify(own) === JSON.stringify(theirs), `  app ${own.join(" | ")}\n  pi  ${theirs.join(" | ")}`);
	}
}

for (const line of knownDifferences) console.log(`KNOWN ${line}`);
try {
	for (const part of [compareCases, compareSwitches]) await part();
} finally {
	finish();
}
