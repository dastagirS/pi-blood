import { mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

if (!process.argv[2]) throw new Error("usage: node resource-choice.mjs <folder of the pi package> [generated cases]");
const GENERATED_COUNT = Number(process.argv[3] ?? 260);
const ENTRIES_MAX = 4;
const root = realpathSync(mkdtempSync(join(tmpdir(), "resources-")));
process.env.HOME = join(root, "home");
process.env.PI_CODING_AGENT_DIR = join(root, "home/.pi/agent");
process.env.PI_OFFLINE = "1";
const load = (file) => import(pathToFileURL(join(resolve(process.argv[2]), "dist", file)).href);
const { DefaultResourceLoader } = await load("core/resource-loader.js");
const { DefaultPackageManager } = await load("core/package-manager.js");
const { SettingsManager } = await load("core/settings-manager.js");

const skill = (name) => `---\nname: ${name}\ndescription: about ${name}\n---\nText\n`;
const AGENT = "home/.pi/agent";
const files = {
	...Object.fromEntries([`${AGENT}/skills/one`, `${AGENT}/skills/deep/two`, "work/.pi/skills/three", "home/.agents/skills/four", "work/.agents/skills/five", "extra/skills/six", "extra/skills/seven"].map((path) => [`${path}/SKILL.md`, skill(path.split("/").at(-1))])),
	"extra/loose.md": skill("loose"),
	"extra/text.txt": "text",
	...Object.fromEntries([`${AGENT}/prompts/ask`, "work/.pi/prompts/local", "extra/prompts/first", "extra/prompts/second"].map((path) => [`${path}.md`, "Do it\n"])),
	...Object.fromEntries([`${AGENT}/extensions/user`, `${AGENT}/extensions/folder/index`, "work/.pi/extensions/project", "extra/extensions/named"].map((path) => [`${path}.ts`, "export default () => {};\n"])),
	[`${AGENT}/SYSTEM.md`]: "user system",
	[`${AGENT}/APPEND_SYSTEM.md`]: "user addition",
	"work/.pi/SYSTEM.md": "project system",
	"extra/system.md": "\ufeffgiven system",
	"extra/empty.md": "",
};
for (const [path, text] of Object.entries(files)) {
	mkdirSync(dirname(join(root, path)), { recursive: true });
	writeFileSync(join(root, path), text);
}

const PLAIN = {
	skills: ["<root>/extra/skills", "<root>/extra/skills/six", "<root>/extra/loose.md", "../../../extra/skills/seven", "skills", "<root>/gone"],
	prompts: ["<root>/extra/prompts", "<root>/extra/prompts/first.md", "prompts/ask.md", "<root>/gone.md"],
	extensions: ["<root>/extra/extensions/named.ts", "<root>/extra/extensions", "extensions/user.ts", "<root>/gone.ts"],
};
const TARGETS = {
	skills: ["skills/one", "skills/one/SKILL.md", "./skills/one", "skills/deep/two", "skills/three", "skills/four", "skills/five", "<root>/extra/skills/six", "one", "*", "**/two", "skills/*", "**", "t*", "SKILL.md", "~/.agents/skills/four"],
	prompts: ["prompts/ask.md", "./prompts/ask.md", "prompts/local.md", "<root>/extra/prompts/first.md", "ask.md", "*.md", "**/f*", "prompts/*"],
	extensions: ["extensions/user.ts", "./extensions/user.ts", "extensions/project.ts", "extensions/folder/index.ts", "*.ts", "**/*.ts", "builtin:mcp", "builtin:codemode", "builtin:*", "*", "**"],
};
const GIVEN = {
	skills: ["<root>/extra/skills/six", "<root>/extra/skills", "<root>/extra/loose.md", "<root>/extra/text.txt", "<root>/gone"],
	prompts: ["<root>/extra/prompts", "<root>/extra/prompts/first.md", "<root>/extra/text.txt", "<root>/gone"],
	extensions: ["<root>/extra/extensions/named.ts", "<root>/extra/extensions", "builtin:mcp", "<root>/gone.ts"],
};
const SYSTEM = ["some text", "", "<root>/extra/system.md", "<root>/extra/empty.md", "<root>/gone.md"];
let seed = 20261230;
function random(count) {
	seed = (seed + 0x6d2b79f5) | 0;
	let mixed = Math.imul(seed ^ (seed >>> 15), seed | 1);
	mixed ^= mixed + Math.imul(mixed ^ (mixed >>> 7), mixed | 61);
	return Math.floor((((mixed ^ (mixed >>> 14)) >>> 0) / 4294967296) * count);
}
const pick = (from) => from[random(from.length)];
const some = (make) => Array.from({ length: random(ENTRIES_MAX) }, make);
const entry = (kind) => (random(3) ? `${pick(["!", "+", "-"])}${pick(TARGETS[kind])}` : pick(PLAIN[kind]));

function base(kind) {
	return { kind, user: [], project: [], given: [], off: false, trusted: true, system: null, append: [] };
}
const cases = [];
for (const kind of Object.keys(TARGETS)) {
	cases.push(base(kind), { ...base(kind), trusted: false }, { ...base(kind), off: true });
	for (const target of TARGETS[kind]) for (const mark of ["!", "+", "-"]) for (const side of ["user", "project"]) cases.push({ ...base(kind), [side]: [`${mark}${target}`] });
	for (const value of PLAIN[kind]) cases.push({ ...base(kind), user: [value] });
	for (const value of GIVEN[kind]) cases.push({ ...base(kind), given: [value] }, { ...base(kind), given: [value], off: true });
}
for (const value of [null, ...SYSTEM]) for (const trusted of [true, false]) cases.push({ ...base("system"), trusted, system: value }, { ...base("system"), trusted, append: value === null ? [] : [value, "more"] });
for (let count = 0; count < GENERATED_COUNT; count += 1) {
	const kind = pick(Object.keys(TARGETS));
	cases.push({ ...base(kind), user: some(() => entry(kind)), project: some(() => entry(kind)), given: random(3) ? [] : some(() => pick(GIVEN[kind])), off: random(5) === 0, trusted: random(4) > 0 });
}

const placed = (value) => value.replaceAll("<root>", root);
const shown = (value) => value.replaceAll(root, "<root>");
async function answer({ kind, user, project, given, off, trusted, system, append }) {
	const settings = { [kind === "system" ? "skills" : kind]: user.map(placed) };
	const own = { [kind === "system" ? "skills" : kind]: project.map(placed) };
	writeFileSync(join(root, AGENT, "settings.json"), JSON.stringify(settings));
	writeFileSync(join(root, "work/.pi/settings.json"), JSON.stringify(own));
	const [cwd, agentDir] = [join(root, "work"), join(root, AGENT)];
	const settingsManager = SettingsManager.create(cwd, agentDir, { projectTrusted: trusted });
	if (kind === "extensions") {
		const manager = new DefaultPackageManager({ cwd, agentDir, settingsManager, builtinExtensions: ["codemode", "mcp"] });
		const enabled = ({ extensions }) => extensions.filter((one) => one.enabled).map((one) => one.path);
		const named = enabled(await manager.resolveExtensionSources(given.map(placed), { temporary: true }));
		return { found: [...new Set([...named, ...(off ? [] : enabled(await manager.resolve()))])].map(shown).sort(), problems: [] };
	}
	const loader = new DefaultResourceLoader({
		cwd, agentDir, settingsManager, noExtensions: true, noThemes: true, noContextFiles: true,
		additionalSkillPaths: kind === "skills" ? given.map(placed) : [], additionalPromptTemplatePaths: kind === "prompts" ? given.map(placed) : [],
		noSkills: kind === "skills" && off, noPromptTemplates: kind === "prompts" && off,
		systemPrompt: system === null ? undefined : placed(system), appendSystemPrompt: append.length > 0 ? append.map(placed) : undefined,
	});
	await loader.reload();
	if (kind === "system") return { found: [loader.getSystemPrompt() ?? "", loader.getAppendSystemPrompt().join("\n\n")].map(shown), problems: [] };
	const { diagnostics, ...rest } = kind === "skills" ? loader.getSkills() : loader.getPrompts();
	return { found: (rest.skills ?? rest.prompts).map((one) => shown(one.filePath)).sort(), problems: diagnostics.map(({ message, path }) => `${message}: ${shown(path)}`).sort() };
}

try {
	const lines = [];
	for (const one of new Map(cases.map((value) => [JSON.stringify(value), value])).values()) lines.push(JSON.stringify({ ...one, ...(await answer(one)) }));
	const listed = JSON.stringify({ files: Object.entries(files).map(([path, text]) => ({ path, text })) });
	writeFileSync(join(dirname(fileURLToPath(import.meta.url)), "resource-choice.jsonl"), `${listed}\n${lines.join("\n")}\n`);
	console.log(`${lines.length} cases`);
} finally {
	rmSync(root, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
}
