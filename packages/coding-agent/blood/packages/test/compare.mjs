import { execFileSync, spawn, spawnSync } from "node:child_process";
import { chmodSync, copyFileSync, existsSync, lstatSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, realpathSync, rmSync, symlinkSync, utimesSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, relative, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const [app, pi] = process.argv.slice(2).map((path) => resolve(path));
if (!app || !pi) throw new Error("usage: compare.mjs <app> <path to pi's dist/bundle/cli.js>");
const here = dirname(fileURLToPath(import.meta.url));
const root = realpathSync(mkdtempSync(join(tmpdir(), "pi-packages-")));
const runLimitMs = 60000;
const staleMs = 600000;
const pollMs = 20;
const team = "git:git@host.example:team/pack";
const programs = { pi: [process.execPath, pi], app: [app] };
let failures = 0;
let sameCount = 0;
let differentCount = 0;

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
	copyFileSync(join(here, "fake-npm.sh"), join(base, "bin/npm"));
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
			if (stat.isDirectory()) { found[relative(base, path)] = "folder"; pending.push(path); } else found[relative(base, path)] = readFileSync(path, "utf8").replaceAll(base, "<base>");
		}
	}
	return Object.fromEntries(Object.entries(found).sort(([a], [b]) => (a < b ? -1 : 1)));
}

function run(kind, base, args, { offline = false, cwd = "work" } = {}) {
	const [command, ...first] = programs[kind];
	const done = spawnSync(command, [...first, ...args], { cwd: join(base, cwd), env: environment(base, offline), encoding: "utf8", timeout: runLimitMs, stdio: ["ignore", "pipe", "pipe"] });
	const clean = (text) => text.replaceAll(base, "<base>");
	return { code: done.status, stdout: clean(done.stdout), stderr: clean(done.stderr) };
}

function differences(left, right) {
	return [...new Set([...Object.keys(left), ...Object.keys(right)])].filter((key) => JSON.stringify(left[key]) !== JSON.stringify(right[key])).map((key) => `${key}\n    pi : ${JSON.stringify(left[key])}\n    app: ${JSON.stringify(right[key])}`);
}


function npmCalls(base) {
	const lines = readFileSync(join(base, "npm-state/log"), "utf8").replaceAll(base, "<base>").split("\n");
	return { calls: lines.filter((line) => !line.startsWith("view ")), lookups: lines.filter((line) => line.startsWith("view ")).sort() };
}

function scenario(name, steps) {
	const bases = Object.fromEntries(Object.keys(programs).map((kind) => [kind, join(root, name.replaceAll(/\W+/g, "-"), kind)]));
	for (const base of Object.values(bases)) prepare(base);
	for (const [index, step] of steps.entries()) {
		if (typeof step === "function") { for (const base of Object.values(bases)) step(base); continue; }
		const { args, agreed, ...options } = Array.isArray(step) ? { args: step } : step;
		const [left, right] = Object.keys(programs).map((kind) => run(kind, bases[kind], args, options));
		const found = [...differences(left, right), ...differences(files(bases.pi), files(bases.app)), ...differences(npmCalls(bases.pi), npmCalls(bases.app))];
		const label = `${name} ${index + 1}: pi ${args.join(" ")}`;
		if (agreed) {
			const problem = agreed.test({ left, right, base: bases.app });
			if (!problem && found.length > 0) { differentCount += 1; console.log(`diff ${label}\n    agreed: ${agreed.why}`); return; }
			failures += 1;
			console.log(`FAIL ${label}\n    ${problem || "expected a difference and found none"}`);
			return;
		}
		if (found.length === 0) { sameCount += 1; continue; }
		failures += 1;
		console.log(`FAIL ${label}\n  ${found.join("\n  ")}`);
		return;
	}
	console.log(`ok   ${name}`);
}

const settings = (base, scope = "home/.pi/agent") => join(base, scope, "settings.json");
const setVersion = (version) => (base) => put(join(base, "npm-state/version"), version);
const failNpm = (base) => put(join(base, "npm-state/fail"), "");
const refused = { why: "a source that could become an option or leave the package folder is refused before npm or git starts", test: ({ right, base }) => (right.code === 1 && right.stderr.includes("Refusing to install") && !existsSync(join(base, "home/.pi/agent/npm")) && !existsSync(join(base, "home/.pi/agent/git")) ? "" : JSON.stringify(right)) };
const own = (code, text) => ({ why: "this pi is built from source: it never updates itself and has no catalogs to refresh", test: ({ right }) => (right.code === code && (right.stdout + right.stderr).includes(text) ? "" : JSON.stringify(right)) });

try {
	scenario("local", [["install", "../local"], ["install", "../local/"], ["list"], ["install", "./file.ts"], ["list"], ["remove", "../local/"], ["remove", "../local"], ["install", "../missing"], ["uninstall", "./file.ts"], ["list"]]);
	scenario("local project", [["install", "-l", "../local"], ["list"], ["install", "../local", "--local"], ["install", "~/x"], ["remove", "-l", "../local"], ["list"]]);
	scenario("trust", [(base) => put(settings(base, "work/.pi"), '{"packages":["../../local"]}'), ["list"], ["list", "--approve"], ["list", "-na"], ["install", "-l", "../local"], ["install", "-l", "-a", "npm:one"], ["list", "-a"], ["remove", "-l", "npm:one"], ["remove", "-l", "-a", "npm:one"]]);
	scenario("npm", [["install", "npm:one"], ["install", "npm:@me/two@1.0.0"], ["list"], ["install", "npm:one@^1"], ["remove", "npm:one"], ["remove", "npm:one"], ["list"], ["remove", "npm:@me/two"], ["list"]]);
	scenario("npm project", [["install", "-l", "npm:one"], ["list"], ["install", "npm:one"], ["list"], ["remove", "-l", "npm:one"], ["list"]]);
	scenario("npm update", [["install", "npm:one"], ["install", "npm:@me/two@1.0.0"], ["install", "npm:three"], ["update", "--extensions"], setVersion("1.2.0"), ["update", "--extensions"], ["update", "npm:one"], ["update", "one"], ["update", "npm:gone"], { args: ["update", "--extensions"], offline: true }]);
	scenario("npm failure", [failNpm, { args: ["install", "npm:one"], agreed: { why: "a failed install leaves no half installed package behind", test: ({ left, right, base }) => (left.code === right.code && left.stderr === right.stderr && left.stdout === right.stdout && !existsSync(join(base, "home/.pi/agent/npm/node_modules")) ? "" : JSON.stringify({ left, right })) } }]);
	scenario("npm command", [(base) => put(settings(base), JSON.stringify({ npmCommand: ["/usr/bin/env", "npm"] })), ["install", "npm:one"], ["install", team], ["list"]]);
	scenario("git", [["install", team], ["list"], ["install", team], (base) => commit(base, "three"), ["update", team], ["update", "--extensions"], ["install", `${team}@v1`], ["list"], ["update", "--extensions"], ["update", "host.example/team/pack"], ["remove", team], ["list"]]);
	scenario("git project", [["install", "-l", `${team}@v1`], ["list"], ["install", team], ["list"], ["remove", "-l", team], ["list"]]);
	scenario("git dependencies", [(base) => put(join(base, "repos/team/pack/package.json"), '{"dependencies":{"x":"1"}}'), (base) => commit(base, "deps"), ["install", team], ["list"]]);
	scenario("git clone failure", [["install", "git:git@host.example:team/none"], ["install", "git:git@host.example:team/pack@none"], ["list"]]);
	scenario("filtered", [(base) => put(settings(base), '{"packages":[{"source":"npm:one@1.0.0","skills":[],"extra":1},"../../../local"]}'), ["list"], ["install", "npm:one@2.0.0"], ["list"], ["remove", "../local"]]);
	scenario("arguments", [["install"], ["remove"], ["install", "a", "b"], ["install", "--what"], ["list", "-l"], ["list", "x"], ["update", "--extension"], ["update", "--all", "--self"], ["update", "--models", "x"], ["update", "--extension", "a", "b"], ["update", "--extension", "a", "--extension", "b"], ["update", "--self", "a"], ["install", "-h"], ["remove", "--help"], ["uninstall", "-h"], ["list", "-h"], ["config", "-h"], ["config", "--what"], ["config", "x"], ["config", "-l", "-na"], ["install", "-l", "-na", "../local"]]);
	for (const source of ["npm:--global", "npm:../../x", `${team}@--force`]) scenario(`refused ${source}`, [{ args: ["install", source], agreed: refused }]);
	scenario("update help", [{ args: ["update", "-h"], agreed: own(0, "cannot update itself") }]);
	scenario("update self", [{ args: ["update", "self"], offline: true, agreed: own(1, "cannot update itself") }]);
	scenario("update pi", [{ args: ["update", "pi"], offline: true, agreed: own(1, "cannot update itself") }]);
	scenario("update models", [{ args: ["update", "--models"], offline: true, agreed: own(0, "part of this pi") }]);
	scenario("damaged settings", [(base) => put(settings(base), "{ broken"), { args: ["install", "../local"], agreed: { why: "pi reports success without saving; here nothing is changed and the command fails", test: ({ right, base }) => (right.code === 1 && right.stderr.includes("damaged") && readFileSync(settings(base), "utf8") === "{ broken" ? "" : JSON.stringify(right)) } }]);

	const shared = join(root, "shared");
	prepare(shared);
	for (const [kind, args] of [["pi", ["install", "npm:one"]], ["pi", ["install", team]], ["app", ["update", "--extensions"]], ["app", ["remove", "npm:one"]], ["pi", ["remove", team]], ["app", ["install", team]], ["app", ["install", "npm:one"]], ["pi", ["update", "--extensions"]], ["pi", ["remove", "npm:one"]], ["app", ["remove", team]]]) {
		const done = run(kind, shared, args);
		if (done.code !== 0) { failures += 1; console.log(`FAIL shared: ${kind} ${args.join(" ")}\n    ${JSON.stringify(done)}`); }
	}
	const left = readdirSync(join(shared, "home/.pi/agent")).sort().join(" ");
	const isClean = JSON.stringify(JSON.parse(readFileSync(settings(shared), "utf8")).packages) === "[]";
	console.log(`${isClean ? "ok  " : "FAIL"} shared installs (${left})`);
	if (!isClean) failures += 1;

	const outside = join(root, "outside");
	prepare(outside);
	put(join(outside, "elsewhere/pack/keep.txt"), "keep");
	mkdirSync(join(outside, "home/.pi/agent/git/host.example"), { recursive: true });
	symlinkSync(join(outside, "elsewhere"), join(outside, "home/.pi/agent/git/host.example/team"));
	const removal = run("app", outside, ["remove", team]);
	const isKept = existsSync(join(outside, "elsewhere/pack/keep.txt")) && removal.code === 1;
	console.log(`${isKept ? "ok  " : "FAIL"} removal does not follow a link out of the package folder`);
	if (!isKept) failures += 1;

	const check = (name, isFine, shown) => { console.log(`${isFine ? "ok  " : "FAIL"} ${name}${isFine ? "" : `\n    ${JSON.stringify(shown)}`}`); if (!isFine) failures += 1; };
	const start = (base, args) => spawn(app, args, { cwd: join(base, "work"), env: environment(base, false), stdio: "ignore", detached: true });
	const ended = (child) => new Promise((done) => (child.exitCode === null && child.signalCode === null ? child.once("exit", done) : done()));

	const killed = join(root, "killed");
	prepare(killed);
	const agent = join(killed, "home/.pi/agent");
	const versionOfOne = () => JSON.parse(readFileSync(join(agent, "npm/node_modules/one/package.json"), "utf8")).version;
	run("app", killed, ["install", "npm:one"]);
	const saved = readFileSync(settings(killed), "utf8");
	put(join(killed, "npm-state/version"), "2.0.0");
	put(join(killed, "npm-state/slow"), "");
	const child = start(killed, ["install", "npm:one@2.0.0"]);
	const until = Date.now() + runLimitMs;
	while (versionOfOne() !== "2.0.0" && Date.now() < until) await new Promise((done) => setTimeout(done, pollMs));
	const wasChanged = versionOfOne() === "2.0.0";
	process.kill(-child.pid, "SIGKILL");
	await ended(child);
	rmSync(join(killed, "npm-state/slow"));
	const longAgo = new Date(Date.now() - staleMs);
	utimesSync(join(agent, "npm.lock"), longAgo, longAgo);
	const listed = run("app", killed, ["list"]);
	const names = readdirSync(agent).sort();
	check("a killed install is put back by the next command", wasChanged && listed.code === 0 && versionOfOne() === "1.0.0" && readFileSync(settings(killed), "utf8") === saved && names.join(" ") === "npm settings.json", { wasChanged, listed, names, version: versionOfOne() });

	const together = join(root, "together");
	prepare(together);
	const wanted = ["one", "two", "three", "four"];
	const children = wanted.map((name) => start(together, ["install", `npm:${name}`]));
	await Promise.all(children.map(ended));
	const installed = readdirSync(join(together, "home/.pi/agent/npm/node_modules")).sort();
	const leftBehind = readdirSync(join(together, "home/.pi/agent")).sort();
	const codes = children.map((each) => each.exitCode);
	check("installs at the same time do not delete each other's packages", codes.every((code) => code === 0) && installed.join(" ") === wanted.toSorted().join(" ") && leftBehind.join(" ") === "npm settings.json", { codes, installed, leftBehind });
	console.log(`     entries saved by them: ${JSON.stringify(JSON.parse(readFileSync(settings(together), "utf8")).packages)}`);
} finally {
	rmSync(root, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
}
console.log(`${sameCount} steps the same, ${differentCount} agreed differences, ${failures} failures`);
process.exitCode = failures ? 1 : 0;
