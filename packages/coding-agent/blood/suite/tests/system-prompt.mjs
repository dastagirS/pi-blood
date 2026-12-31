import { join } from "node:path";
import { contentText } from "../mock.mjs";

const mcpServer = join(import.meta.dirname, "../../mcp/test/mock-stdio.mjs");
const isPrompt = (message) => message.role === "system" || message.role === "developer";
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
	["MCP tools", [], { files: { "agent/mcp.json": JSON.stringify({ mcpServers: { mock: { command: process.execPath, args: [mcpServer], exposure: "direct", toolExposure: { bad: "hidden" } } } }) } }],
];

const options = ({ extension: own, files, models = [], ...more } = {}) => ({ repository: more.isRepository !== false, files: { "work/notes.txt": "alpha\n", ...files, ...(own && { "agent/extensions/ask.js": own }) }, models: models.map((change) => ({ reasoning: false, ...change })), ...more });

export const defaults = { noScreen: true };
export const tests = Object.fromEntries(cases.map(([name, args = [], more]) => [name, { options: options(more), async run(t) {
	const { err } = await t.run([...args, "-p", "hi"]);
	const body = t.mock.requests.at(-1)?.body;
	if (!body) { t.check("a request is sent", err); return; }
	const sent = body.messages.filter(isPrompt).map((message) => t.places[0].plain(contentText(message.content)));
	t.check("one prompt is sent", sent.length === 1 ? "" : `${sent.length} prompts`);
	t.same("prompt", sent.join("\n=====\n").split("\n"));
	t.same("tools", (body.tools ?? []).map((item) => item.function.name).sort());
} }]));
