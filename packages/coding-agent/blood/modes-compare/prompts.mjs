import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { both, check, finish } from "./lab.mjs";

const shownBytes = 160;
const casesMin = 30;
const mcpServer = join(dirname(fileURLToPath(import.meta.url)), "../mcp/test/mock-stdio.mjs");
const mcpNames = (body) => body.tools.map((item) => item.function.name).filter((name) => name.startsWith("mcp__")).sort().join(" ");
const knownDifferences = [
	"docs: this app leaves the section out when the package folder has no README.md, docs and examples.",
	"MCP tools are compared with direct exposure. This app offers every MCP tool directly and has no mcp_servers section. A tool with a parameter name that providers reject is hidden in that case, as pi turns on codemode for it.",
	"Tools that this app does not have (powershell, grep, find, codemode, tool_search) are not compared.",
];

const skill = (name, description, more = "") => `---\nname: ${name}\ndescription: ${description}\n${more}---\nSteps.\n`;
const agents = { "agent/AGENTS.md": "User rules.\n" };
const skills = { "agent/skills/pdf/SKILL.md": skill("pdf", "Read <PDF> & \"more\""), "agent/skills/hidden/SKILL.md": skill("hidden", "Not shown", "disable-model-invocation: true\n") };
const tool = (name, more = "") => `pi.registerTool({ name: "${name}", label: "${name}", description: "The ${name} tool", parameters: { type: "object", properties: {} }, ${more} execute: async () => ({ content: [{ type: "text", text: "ok" }] }) });`;
const extension = (body) => `export default function (pi) { ${body} }`;
const sectionsOf = (sections) => extension(`pi.on("before_agent_start", (event) => { Object.assign(event.systemPromptOptions.sections, ${JSON.stringify(sections)}); });`);
const trusted = { settings: { defaultProjectTrust: "always" } };

const cases = [
	["nothing special"],
	["another model", ["--model", "mock/mock-b"]],
	["a model whose name is its id", ["--model", "mock/mock-c"], { models: [{ name: "mock-c" }] }],
	["a model without a name", ["--model", "mock/mock-c"], { models: [{ name: undefined }] }],
	["a model with signs in its name", ["--model", "mock/mock-c"], { models: [{ name: "A <b> & \"c\"" }] }],
	["only read", ["--tools", "read"]],
	["only bash", ["--tools", "bash"]],
	["only write", ["--tools", "write"]],
	["edit and read", ["--tools", "edit,read"]],
	["bash and ls", ["--tools", "bash,ls"]],
	["ls added", ["--tools", "+ls"]],
	["bash left out", ["--tools", "-bash"]],
	["bash excluded", ["--exclude-tools", "bash"]],
	["no tools", ["--no-tools"]],
	["no built-in tools", ["--no-builtin-tools"]],
	["defaultTools in another order", [], { settings: { defaultTools: ["write", "bash", "read"] } }],
	["defaultTools with changes", [], { settings: { defaultTools: ["+ls", "-edit"] } }],
	["user AGENTS.md", [], { files: agents }],
	["user and project AGENTS.md", [], { files: { ...agents, "work/AGENTS.md": "Project rules.\n\n<b>&\n" } }],
	["AGENTS.md of a folder above", [], { files: { "AGENTS.md": "Above.", "work/CLAUDE.md": "Claude rules." }, isRepository: false }],
	["skills", [], { files: skills }],
	["skills without read", ["--tools", "bash"], { files: skills }],
	["skills without a reader", ["--tools", "write"], { files: skills }],
	["only a hidden skill", [], { files: { "agent/skills/hidden/SKILL.md": skills["agent/skills/hidden/SKILL.md"] } }],
	["project skill", [], { ...trusted, files: { ...skills, "work/.pi/skills/ship/SKILL.md": skill("ship", "Ship it") } }],
	["untrusted project files", [], { files: { "work/.pi/SYSTEM.md": "No.", "work/.pi/APPEND_SYSTEM.md": "No." } }],
	["SYSTEM.md", [], { files: { "agent/SYSTEM.md": "Custom base.\n" } }],
	["SYSTEM.md with a byte order mark", [], { files: { "agent/SYSTEM.md": "\ufeffCustom base." } }],
	["an empty SYSTEM.md", [], { files: { "agent/SYSTEM.md": "" } }],
	["SYSTEM.md of the project", [], { ...trusted, files: { "agent/SYSTEM.md": "User.", "work/.pi/SYSTEM.md": "Project." } }],
	["APPEND_SYSTEM.md", [], { files: { "agent/APPEND_SYSTEM.md": "More.\n\nAnd more.\n" } }],
	["APPEND_SYSTEM.md of the project", [], { ...trusted, files: { "agent/APPEND_SYSTEM.md": "User.", "work/.pi/APPEND_SYSTEM.md": "Project." } }],
	["everything", [], { files: { ...agents, ...skills, "agent/SYSTEM.md": "Base.", "agent/APPEND_SYSTEM.md": "End." } }],
	["an extension tool with snippet and guidelines", [], { extension: extension(tool("own", 'promptSnippet: "  Does\\n  things ", promptGuidelines: [" Use own. ", "Use own.", "", "Be concise in your responses"],')) }],
	["an extension tool without a snippet", [], { extension: extension(tool("own", 'promptGuidelines: ["Use own."],')) }],
	["an extension tool in place of read", [], { files: skills, extension: extension(tool("read", 'promptSnippet: "Another reader",')) }],
	["an extension tool that is off", [], { extension: extension(tool("own", 'promptSnippet: "Off", promptGuidelines: ["Never."], defaultActive: false,')) }],
	["an extension tool that is named", ["--tools", "own,read"], { extension: extension(tool("own", 'promptSnippet: "Own", promptGuidelines: ["Use own."],')) }],
	["an extension that chooses the tools", [], { extension: extension(`${tool("own", 'promptSnippet: "Own",')} pi.on("session_start", () => pi.setActiveTools(["own", "read"]));`) }],
	["a prompt forced by an extension", [], { extension: extension('pi.on("before_agent_start", () => ({ systemPrompt: "Forced." }));') }],
	["a section added by an extension", [], { extension: extension('pi.on("before_agent_start", (event) => { event.systemPromptOptions.sections.extra = "Extra."; });') }],
	["a section in place of rules", [], { extension: sectionsOf({ rules: "Only this rule." }) }],
	["sections in place of several and a new one", [], { files: { ...agents, ...skills }, extension: sectionsOf({ last: "Last.", tools: "No tools.", skills: "None.", model: "Some model.", cwd: "/elsewhere" }) }],
	["a section named tools with SYSTEM.md", [], { files: { "agent/SYSTEM.md": "Base." }, extension: sectionsOf({ tools: "Own tools." }) }],
	["empty sections and a number", [], { extension: sectionsOf({ rules: "", number: 7 }) }],
	["two extensions and one section", [], { extension: sectionsOf({ extra: "First.", rules: "First rule." }), files: { "agent/extensions/second.js": extension('pi.on("before_agent_start", (event) => { const { sections } = event.systemPromptOptions; sections.extra += " Second."; delete sections.rules; });') } }],
	["MCP tools", [], { files: { "agent/mcp.json": JSON.stringify({ mcpServers: { mock: { command: process.execPath, args: [mcpServer], exposure: "direct", toolExposure: { bad: "hidden" } } } }) }, compares: mcpNames }],
];

const isPrompt = (message) => message.role === "system" || message.role === "developer";
const textOf = (content) => (typeof content === "string" ? content : content.map((part) => part.text).join(""));

function promptOf(result) {
	const prompts = result.bodies.at(-1)?.messages.filter(isPrompt).map((message) => textOf(message.content)) ?? [];
	let text = prompts.join("\n=====\n").replaceAll(result.place.folder, "HOME");
	return { text, count: prompts.length };
}

function difference(first, second) {
	let at = 0;
	while (at < first.length && first[at] === second[at]) at += 1;
	return `  at ${at}\n  app ${JSON.stringify(first.slice(at, at + shownBytes))}\n  pi  ${JSON.stringify(second.slice(at, at + shownBytes))}`;
}

for (const line of knownDifferences) console.log(`KNOWN ${line}`);
try {
	check(`at least ${casesMin} cases`, cases.length >= casesMin, `  ${cases.length}`);
	for (const [name, args = [], options = {}] of cases) {
		const [own, theirs] = await both("plain", [...args, "-p", "hi"], options);
		const [first, second] = [promptOf(own), promptOf(theirs)];
		if (options.compares) {
			const [offered, wanted] = [own, theirs].map((result) => options.compares(result.bodies.at(-1)));
			check(`${name}: the same are offered`, offered !== "" && offered === wanted, `  app ${offered}\n  pi  ${wanted}`);
		}
		check(name, second.count === 1 && first.count === 1 && first.text === second.text, `${difference(first.text, second.text)}\n  ${own.err.trim()}\n  ${theirs.err.trim()}`);
	}
} finally {
	finish();
}
