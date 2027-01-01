import { execFileSync, spawn } from "node:child_process";
import { chmodSync, copyFileSync, existsSync, lstatSync, mkdirSync, readdirSync, readFileSync, rmSync, symlinkSync, utimesSync, writeFileSync } from "node:fs";
import { dirname, join, relative } from "node:path";
import { closedIn } from "../lab.mjs";
import { sleep } from "../screen.mjs";

const team = "git:git@host.example:team/pack";
const builtinCount = 4;
const afterKeyMs = 200;
const settleMs = 200;
const startMs = 800;
const runLimitMs = 20000;
const staleMs = 600000;
const pollMs = 20;
const keys = { up: "\x1b[A", down: "\x1b[B", pageUp: "\x1b[5~", pageDown: "\x1b[6~", tab: "\t", space: " ", enter: "\r", escape: "\x1b", interrupt: "\x03", erase: "\x7f" };

function put(path, text) {
	mkdirSync(dirname(path), { recursive: true });
	writeFileSync(path, text);
}

function environment(base, offline) {
	return {
		HOME: join(base, "home"), PATH: `${join(base, "bin")}:${dirname(process.execPath)}:/usr/bin:/bin`, TMPDIR: join(base, "tmp"), LANG: "en_US.UTF-8",
		PI_CODING_AGENT_DIR: join(base, "home/.pi/agent"), PI_CLAUDE_CLI_COMMAND: "/nonexistent/claude", PI_SKIP_VERSION_CHECK: "1", FAKE_NPM_DIR: join(base, "npm-state"),
		...(offline ? { PI_OFFLINE: "1" } : {}),
		GIT_CONFIG_NOSYSTEM: "1", GIT_ALLOW_PROTOCOL: "file", GIT_CONFIG_COUNT: "1",
		GIT_CONFIG_KEY_0: `url.file://${join(base, "repos")}/.insteadOf`, GIT_CONFIG_VALUE_0: "git@host.example:",
		GIT_AUTHOR_NAME: "t", GIT_AUTHOR_EMAIL: "t@example.com", GIT_COMMITTER_NAME: "t", GIT_COMMITTER_EMAIL: "t@example.com",
		GIT_AUTHOR_DATE: "2026-01-01T00:00:00Z", GIT_COMMITTER_DATE: "2026-01-01T00:00:00Z",
	};
}

function git(base, folder, ...args) { execFileSync("git", args, { cwd: folder, env: environment(base, false), stdio: "ignore" }); }

function commit(base, text) {
	const repo = join(base, "repos/team/pack");
	put(join(repo, "extensions/main.ts"), `export default () => "${text}";\n`);
	if (!existsSync(join(repo, ".git"))) git(base, repo, "init", "-q", "-b", "main");
	git(base, repo, "add", "-A");
	git(base, repo, "commit", "-q", "-m", text);
}

function prepare(base) {
	for (const folder of ["home/.pi/agent", "work", "tmp", "bin", "npm-state"]) mkdirSync(join(base, folder), { recursive: true });
	copyFileSync(join(import.meta.dirname, "../../packages/test/fake-npm.sh"), join(base, "bin/npm"));
	chmodSync(join(base, "bin/npm"), 0o755);
	put(join(base, "npm-state/version"), "1.0.0");
	put(join(base, "npm-state/log"), "");
	put(join(base, "local/extensions/a.ts"), "export default () => {}\n");
	put(join(base, "work/file.ts"), "export default () => {}\n");
	put(join(base, "home/.pi/agent/settings.json"), '{\n  "theme": "dark",\n  "extensions": [\n    "-builtin:mcp"\n  ],\n  "unknown": {\n    "kept": [\n      1,\n      2\n    ]\n  }\n}');
	commit(base, "one");
	git(base, join(base, "repos/team/pack"), "tag", "v1");
	commit(base, "two");
}

function files(base) {
	const found = {};
	const pending = [join(base, "home/.pi"), join(base, "work"), join(base, "local")];
	while (pending.length) {
		const folder = pending.pop();
		for (const name of existsSync(folder) ? readdirSync(folder) : []) {
			const path = join(folder, name);
			const stat = lstatSync(path);
			if (name === ".git" && stat.isDirectory()) { found[`${relative(base, path)}/HEAD`] = execFileSync("git", ["rev-parse", "HEAD"], { cwd: folder }).toString().trim(); continue; }
			if (stat.isDirectory()) { found[relative(base, path)] = "folder"; pending.push(path); } else found[relative(base, path)] = readFileSync(path, "utf8").replaceAll(base, "@HOME@");
		}
	}
	return Object.fromEntries(Object.entries(found).sort(([a], [b]) => (a < b ? -1 : 1)));
}

function npmCalls(base) {
	const lines = readFileSync(join(base, "npm-state/log"), "utf8").replaceAll(base, "@HOME@").split("\n");
	return { calls: lines.filter((line) => !line.startsWith("view ")), lookups: lines.filter((line) => line.startsWith("view ")).sort() };
}

const settings = (base, scope = "home/.pi/agent") => join(base, scope, "settings.json");
const setVersion = (version) => (base) => put(join(base, "npm-state/version"), version);
const failNpm = (base) => put(join(base, "npm-state/fail"), "");

function placeOf(t, make) {
	const place = t.place();
	for (const folder of ["agent", "work"]) rmSync(join(place.home, folder), { recursive: true });
	make(place.home);
	return place;
}

const inPlace = (place, offline) => ({ work: place.work, env: environment(place.home, offline), plain: (text) => place.plain(text) });

async function step(t, place, args, offline = false) {
	const { code, out, err } = await t.run(args, { place: inPlace(place, offline) });
	return { code, out, err, files: files(place.home), npm: npmCalls(place.home) };
}

const scenarios = {
	"local": [["install", "../local"], ["install", "../local/"], ["list"], ["install", "./file.ts"], ["list"], ["remove", "../local/"], ["remove", "../local"], ["install", "../missing"], ["uninstall", "./file.ts"], ["list"]],
	"local project": [["install", "-l", "../local"], ["list"], ["install", "../local", "--local"], ["install", "~/x"], ["remove", "-l", "../local"], ["list"]],
	"trust": [(base) => put(settings(base, "work/.pi"), '{"packages":["../../local"]}'), ["list"], ["list", "--approve"], ["list", "-na"], ["install", "-l", "../local"], ["install", "-l", "-a", "npm:one"], ["list", "-a"], ["remove", "-l", "npm:one"], ["remove", "-l", "-a", "npm:one"]],
	"npm": [["install", "npm:one"], ["install", "npm:@me/two@1.0.0"], ["list"], ["install", "npm:one@^1"], ["remove", "npm:one"], ["remove", "npm:one"], ["list"], ["remove", "npm:@me/two"], ["list"]],
	"npm project": [["install", "-l", "npm:one"], ["list"], ["install", "npm:one"], ["list"], ["remove", "-l", "npm:one"], ["list"]],
	"npm update": [["install", "npm:one"], ["install", "npm:@me/two@1.0.0"], ["install", "npm:three"], ["update", "--extensions"], setVersion("1.2.0"), ["update", "--extensions"], ["update", "npm:one"], ["update", "one"], ["update", "npm:gone"], { args: ["update", "--extensions"], offline: true }],
	"npm failure": [failNpm, { args: ["install", "npm:one"] }],
	"npm command": [(base) => put(settings(base), JSON.stringify({ npmCommand: ["/usr/bin/env", "npm"] })), ["install", "npm:one"], ["install", team], ["list"]],
	"git": [["install", team], ["list"], ["install", team], (base) => commit(base, "three"), ["update", team], ["update", "--extensions"], ["install", `${team}@v1`], ["list"], ["update", "--extensions"], ["update", "host.example/team/pack"], ["remove", team], ["list"]],
	"git project": [["install", "-l", `${team}@v1`], ["list"], ["install", team], ["list"], ["remove", "-l", team], ["list"]],
	"git dependencies": [(base) => put(join(base, "repos/team/pack/package.json"), '{"dependencies":{"x":"1"}}'), (base) => commit(base, "deps"), ["install", team], ["list"]],
	"git clone failure": [["install", "git:git@host.example:team/none"], ["install", "git:git@host.example:team/pack@none"], ["list"]],
	"filtered": [(base) => put(settings(base), '{"packages":[{"source":"npm:one@1.0.0","skills":[],"extra":1},"../../../local"]}'), ["list"], ["install", "npm:one@2.0.0"], ["list"], ["remove", "../local"]],
	"arguments": [["install"], ["remove"], ["install", "a", "b"], ["install", "--what"], ["list", "-l"], ["list", "x"], ["update", "--extension"], ["update", "--all", "--self"], ["update", "--models", "x"], ["update", "--extension", "a", "b"], ["update", "--extension", "a", "--extension", "b"], ["update", "--self", "a"], ["install", "-h"], ["remove", "--help"], ["uninstall", "-h"], ["list", "-h"], ["config", "-h"], ["config", "--what"], ["config", "x"], ["config", "-l", "-na"], ["install", "-l", "-na", "../local"]],
	...Object.fromEntries(["npm:--global", "npm:../../x", `${team}@--force`].map((source) => [`refused ${source}`, [["install", source]]])),
	"update help": [{ args: ["update", "-h"] }],
	"update self": [{ args: ["update", "self"], offline: true }],
	"update pi": [{ args: ["update", "pi"], offline: true }],
	"update models": [{ args: ["update", "--models"], offline: true }],
	"damaged settings": [(base) => put(settings(base), "{ broken"), { args: ["install", "../local"] }],

};

function prepareConfig(base) {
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
const look = (screen, place) => {
	const cells = screen.cells();
	const rows = screen.lines().map((line, index) => ({ line: place.plainRow(line.trimEnd()), look: cells[index].filter((cell) => cell.text.trim()).map((cell) => cell.look).join(",") }));
	const kept = withoutBuiltin(rows.filter(({ line }) => !/^ {2}\(\d+\/\d+\)$/.test(line)));
	return kept.slice(0, kept.findLastIndex(({ line }) => line !== "") + 1);
};
const idleMs = 400;
const configs = {
	"user scope": { args: ["-a"], typed: ["space", "down", "space", "space", "down", "enter", "down", "down", "down", "space", "down", "space", "escape"] },
	"own resources": { args: ["-na"], typed: ["pageDown", "up", "up", "up", "up", "space", "up", "space", "tab", "interrupt"] },
	"project scope": { args: ["-l", "-a"], typed: ["space", "space", "space", "down", "space", "down", "space", "space", "tab", "tab", "escape"] },
	"search": { args: ["-a"], typed: ["b", "e", "t", "space", "erase", "erase", "erase", "z", "z", "z", "space", "escape"] },
	"project search": { args: ["-l", "-a"], typed: ["b", "e", "t", "space", "space", "space", "erase", "erase", "erase", "l", "o", "c", "space", "space", "escape"] },
};
function startAway(t, place, args) {
	const [program, ...rest] = closedIn([...t.command, ...args]);
	return spawn(program, rest, { cwd: place.work, env: environment(place.home, false), stdio: "ignore", detached: true });
}
const ended = (child) => new Promise((done) => (child.exitCode === null && child.signalCode === null ? child.once("exit", done) : done()));

export const defaults = { noScreen: true };
export const tests = {
	...Object.fromEntries(Object.entries(scenarios).map(([name, steps]) => [name, async (t) => {
		const place = placeOf(t, prepare);
		let before = {};
		for (const [index, entry] of steps.entries()) {
			if (typeof entry === "function") { entry(place.home); continue; }
			const { args, offline } = Array.isArray(entry) ? { args: entry } : entry;
			const { files: now, ...answer } = await step(t, place, args, offline);
			const changed = Object.fromEntries([...new Set([...Object.keys(before), ...Object.keys(now)])].filter((file) => before[file] !== now[file] && !(now[file] === "{}" && /(auth|models-store)\.json$/.test(file))).map((file) => [file, now[file] ?? "gone"]));
			t.same(`${index} ${args.join(" ")}`, { ...answer, changed });
			before = now;
		}
	}])),
	...Object.fromEntries(Object.entries(configs).map(([name, { args, typed }]) => [`config, ${name}`, async (t) => {
		const place = placeOf(t, prepareConfig);
		Object.assign(place.env, { HOME: join(place.home, "home"), PI_CODING_AGENT_DIR: join(place.home, "home/.pi/agent") });
		const { screen } = await t.open({ place, args: ["config", ...args], cols: 100, rows: 60, waits: false });
		await screen.until(() => screen.text().trim() !== "");
		await screen.settled(startMs);
		t.same("start", look(screen, place));
		const drawnAt = screen.changedAt;
		await sleep(idleMs);
		t.check("writes nothing while idle", screen.changedAt === drawnAt ? "" : "it wrote to the terminal without a key");
		for (const [index, key] of typed.entries()) {
			screen.send(keys[key] ?? key);
			if (key === "pageDown" && t.app === "pi") for (let count = 0; count < builtinCount; count += 1) { await sleep(afterKeyMs); screen.send(keys.up); }
			await sleep(afterKeyMs);
			await screen.settled(settleMs);
			t.same(`${index + 1} ${key}`, look(screen, place));
		}
		t.same("settings", ["home/.pi/agent/settings.json", "work/.pi/settings.json"].map((file) => place.plain(readFileSync(join(place.home, file), "utf8"))));
	}])),
	"packages shared with pi": { pi: false, async run(t) {
		const place = placeOf(t, prepare);
		for (const [index, [kind, args]] of [["pi", ["install", "npm:one"]], ["pi", ["install", team]], ["app", ["update", "--extensions"]], ["app", ["remove", "npm:one"]], ["pi", ["remove", team]], ["app", ["install", team]], ["app", ["install", "npm:one"]], ["pi", ["update", "--extensions"]], ["pi", ["remove", "npm:one"]], ["app", ["remove", team]]].entries()) {
			const own = { place: inPlace(place, false) };
			const { code, err } = await (kind === "pi" ? t.runPi(args, own) : t.run(args, own));
			t.check(`${index} ${kind} ${args.join(" ")}`, code === 0 ? "" : err);
		}
		t.check("nothing is left in the settings", JSON.stringify(JSON.parse(readFileSync(settings(place.home), "utf8")).packages) === "[]" ? "" : "packages are left");
	} },
	"a removal follows no link out of the package folder": { pi: false, async run(t) {
		const place = placeOf(t, prepare);
		const outside = join(place.home, "elsewhere/pack/keep.txt");
		put(outside, "keep");
		mkdirSync(join(place.home, "home/.pi/agent/git/host.example"), { recursive: true });
		symlinkSync(join(place.home, "elsewhere"), join(place.home, "home/.pi/agent/git/host.example/team"));
		const { code } = await t.run(["remove", team], { place: inPlace(place, false) });
		t.check("it is refused", existsSync(outside) && code === 1 ? "" : `exit code ${code}, kept: ${existsSync(outside)}`);
	} },
	"a killed install is put back": { pi: false, async run(t) {
		const place = placeOf(t, prepare);
		const agent = join(place.home, "home/.pi/agent");
		const manifest = join(agent, "npm/node_modules/one/package.json");
		const versionOfOne = () => /"version":"([^"]*)"\}/.exec(existsSync(manifest) ? readFileSync(manifest, "utf8") : "")?.[1] ?? "";
		await step(t, place, ["install", "npm:one"]);
		const saved = readFileSync(settings(place.home), "utf8");
		put(join(place.home, "npm-state/version"), "2.0.0");
		put(join(place.home, "npm-state/slow"), "");
		const child = startAway(t, place, ["install", "npm:one@2.0.0"]);
		for (const until = Date.now() + runLimitMs; versionOfOne() !== "2.0.0" && Date.now() < until;) await sleep(pollMs);
		t.check("the install was under way", versionOfOne() === "2.0.0" ? "" : versionOfOne());
		process.kill(-child.pid, "SIGKILL");
		await ended(child);
		rmSync(join(place.home, "npm-state/slow"));
		const longAgo = new Date(Date.now() - staleMs);
		utimesSync(join(agent, "npm.lock"), longAgo, longAgo);
		const { code } = await step(t, place, ["list"]);
		t.check("the next command puts it back", code === 0 && versionOfOne() === "1.0.0" && readFileSync(settings(place.home), "utf8") === saved && readdirSync(agent).sort().join(" ") === "npm settings.json" ? "" : `${code} ${versionOfOne()} ${readdirSync(agent)}`);
	} },
	"installs at the same time": { pi: false, async run(t) {
		const place = placeOf(t, prepare);
		const wanted = ["one", "two", "three", "four"];
		const children = wanted.map((name) => startAway(t, place, ["install", `npm:${name}`]));
		await Promise.all(children.map(ended));
		const installed = readdirSync(join(place.home, "home/.pi/agent/npm/node_modules")).sort();
		t.check("all are there", children.every((child) => child.exitCode === 0) && installed.join(" ") === wanted.toSorted().join(" ") && readdirSync(join(place.home, "home/.pi/agent")).sort().join(" ") === "npm settings.json" ? "" : `${children.map((child) => child.exitCode)} ${installed}`);
	} },
};
