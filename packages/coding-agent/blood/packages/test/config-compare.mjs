import { mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { Screen, sleep } from "../../screen-bench/screen.mjs";

const [app, pi] = process.argv.slice(2).map((path) => resolve(path));
if (!app || !pi) throw new Error("usage: config-compare.mjs <app> <path to pi's dist/bundle/cli.js>");
const repository = resolve(process.argv[4] ?? resolve(dirname(fileURLToPath(import.meta.url)), "../../../../.."));
const root = realpathSync(mkdtempSync(join(tmpdir(), "pi-config-")));
const programs = { pi: [process.execPath, pi], app: [app] };
const keys = { up: "\x1b[A", down: "\x1b[B", pageUp: "\x1b[5~", pageDown: "\x1b[6~", tab: "\t", space: " ", enter: "\r", escape: "\x1b", interrupt: "\x03", erase: "\x7f" };
const builtinCount = 4;
const afterKeyMs = 250;
let failures = 0;

function put(path, text) {
	mkdirSync(dirname(path), { recursive: true });
	writeFileSync(path, text);
}

function prepare(base) {
	for (const folder of ["tmp", "work"]) mkdirSync(join(base, folder), { recursive: true });
	const agent = join(base, "home/.pi/agent");
	for (const name of ["one.ts", "two/index.ts"]) put(join(agent, "extensions", name), "export default () => {}\n");
	for (const name of ["alpha", "beta"]) put(join(agent, "skills", name, "SKILL.md"), `---\nname: ${name}\ndescription: ${name}\n---\n`);
	put(join(agent, "prompts/review.md"), "Review");
	put(join(base, "home/.agents/skills/shared/SKILL.md"), "---\nname: shared\ndescription: shared\n---\n");
	for (const name of ["extensions/p.ts", "prompts/a.md", "prompts/b.md", "themes/t.json", "skills/deep/SKILL.md"]) put(join(base, "pack", name), "");
	put(join(base, "work/.pi/prompts/local.md"), "Local");
	put(join(agent, "settings.json"), JSON.stringify({ theme: "dark", extensions: ["-builtin:mcp"], packages: ["../../../pack"], keep: { x: 1 } }, null, 2));
	put(join(base, "work/.pi/settings.json"), JSON.stringify({ packages: [], other: true }, null, 2));
}

const withoutBuiltin = (rows) => {
	const start = rows.findIndex(({ line }) => line.trim().startsWith("Built-in"));
	if (start < 0) return rows;
	const next = rows.findIndex(({ line }, index) => index > start && (/^ {2}\S/.test(line) || line.trim() === ""));
	return [...rows.slice(0, start), ...rows.slice(next)];
};
const look = (screen, base) => {
	const cells = screen.cells();
	const rows = screen.lines().map((line, index) => ({ line: line.replaceAll(base, "<base>").trimEnd(), look: cells[index].filter((cell) => cell.text.trim()).map((cell) => cell.look).join(",") }));
	return withoutBuiltin(rows.filter(({ line }) => !/^ {2}\(\d+\/\d+\)$/.test(line)));
};
const shape = (rows) => rows.map(({ line }) => line).join("\n").trimEnd();

async function play(name, { args, typed, cols = 100, rows = 60 }) {
	const seen = {};
	for (const [kind, command] of Object.entries(programs)) {
		const base = join(root, name.replaceAll(/\W+/g, "-"), kind);
		prepare(base);
		const env = { HOME: join(base, "home"), PATH: `${dirname(process.execPath)}:/usr/bin:/bin`, TMPDIR: join(base, "tmp"), TERM: "xterm-256color", COLORTERM: "truecolor", LANG: "en_US.UTF-8", PI_CODING_AGENT_DIR: join(base, "home/.pi/agent"), PI_OFFLINE: "1", PI_CLAUDE_CLI_COMMAND: "/nonexistent/claude" };
		const screen = new Screen(repository, { command: [...command, "config", ...args], cwd: join(base, "work"), root: base, cols, rows, env });
		const shots = [];
		try {
			await screen.first;
			await screen.settled();
			shots.push(look(screen, base));
			for (const key of typed) {
				screen.send(keys[key] ?? key);
				if (key === "pageDown" && kind === "pi") for (let step = 0; step < builtinCount; step += 1) { await sleep(afterKeyMs); screen.send(keys.up); }
				await sleep(afterKeyMs);
				await screen.settled();
				shots.push(look(screen, base));
			}
		} finally { await screen.close(); }
		const saved = ["home/.pi/agent/settings.json", "work/.pi/settings.json"].map((file) => readFileSync(join(base, file), "utf8").replaceAll(base, "<base>"));
		seen[kind] = { shots, saved, ended: screen.ended?.code ?? screen.ended?.status };
	}
	const problems = [];
	for (let index = 0; index < seen.pi.shots.length; index += 1) {
		const [left, right] = [seen.pi.shots[index], seen.app.shots[index]];
		if (shape(left) !== shape(right)) { problems.push(`screen after ${index ? typed.slice(0, index).join(" ") : "the start"}\n--- pi\n${shape(left)}\n--- app\n${shape(right)}`); break; }
		const row = left.findIndex(({ line, look: color }, at) => line && color !== right[at].look);
		if (row >= 0) { problems.push(`colours of "${left[row].line}"\n--- pi  ${left[row].look}\n--- app ${right[row].look}`); break; }
	}
	if (JSON.stringify(seen.pi.saved) !== JSON.stringify(seen.app.saved)) problems.push(`settings\n--- pi\n${seen.pi.saved.join("\n")}\n--- app\n${seen.app.saved.join("\n")}`);
	if (seen.pi.ended !== seen.app.ended) problems.push(`exit ${seen.pi.ended} and ${seen.app.ended}`);
	failures += problems.length ? 1 : 0;
	console.log(`${problems.length ? "FAIL" : "ok  "} ${name}${problems.length ? `\n${problems.join("\n")}` : ""}`);
}

try {
	await play("user scope", { args: ["-a"], typed: ["space", "down", "space", "space", "down", "enter", "down", "down", "down", "space", "down", "space", "escape"] });
	await play("own resources", { args: ["-na"], typed: ["pageDown", "up", "up", "up", "up", "space", "up", "space", "tab", "interrupt"] });
	await play("project scope", { args: ["-l", "-a"], typed: ["space", "space", "space", "down", "space", "down", "space", "space", "tab", "tab", "escape"] });
	await play("search", { args: ["-a"], typed: ["b", "e", "t", "space", "erase", "erase", "erase", "z", "z", "z", "space", "escape"] });
	await play("project search", { args: ["-l", "-a"], typed: ["b", "e", "t", "space", "space", "space", "erase", "erase", "erase", "l", "o", "c", "space", "space", "escape"] });
} finally {
	rmSync(root, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
}
console.log(failures ? `${failures} failed` : "all passed");
process.exitCode = failures ? 1 : 0;
