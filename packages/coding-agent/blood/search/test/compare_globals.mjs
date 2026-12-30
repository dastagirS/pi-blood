import { spawnSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir, userInfo } from "node:os";
import { dirname, isAbsolute, join, relative } from "node:path";

const [probe, fd, countText = "600", seedText = "1"] = process.argv.slice(2);
if (!probe || !fd) throw new Error("usage: compare_globals.mjs <search probe> <fd> [count] [seed]");
if (`${realpathSync(tmpdir())}/`.startsWith(`${realpathSync(userInfo().homedir)}/`)) throw new Error("TMPDIR must lie outside the home folder");
const count = Number(countText);
const scratch = realpathSync(mkdtempSync(join(tmpdir(), "pi-find-globals-")));
process.on("exit", () => rmSync(scratch, { recursive: true, force: true }));
const SEARCHES_PER_TREE = 4;
const SHOWN_DIFFERENCES = 15;

let state = Number(seedText) >>> 0;
function below(limit) {
	state = (Math.imul(state, 1664525) + 1013904223) >>> 0;
	return Math.floor((state / 2 ** 32) * limit);
}
const pick = (items) => items[below(items.length)];
const chance = (parts) => below(parts) === 0;

const NAMES = ["a", "b", "c", "a.ts", "b.ts", "c.js", "k.log", "x.log", ".env", "build", "é.ts", "a b", "trail "];
const FOLDERS = ["src", "lib", "build", "a", "deep", ".cfg"];
const RULES = ["*.log", "build", "build/", "/build", "/src", "src/", "/a", "a", "/root/a", "/root/src/", "root/a", "root/src/*.ts", "src/*.ts", "src/a", "*.ts", "!a.ts", "!*.log", "!/src", "**/lib", "lib/**", "[ab].ts", "{a,b}", "sub[/]a", "src[!x]a", "trail\\ ", "trail ", "# x", ".env", "/*", "*", "!*/", "/tree/root/a", "tree/root/*.ts", "root", "/root", "é.ts", "../root/a", "./a", "!", "src\\/", "!\\/"];
const AGREED = ["in a global file, the rule / hides the working folder itself in fd and nothing in find, and !/ after * shows it only in fd", "GIT_CONFIG_GLOBAL and GIT_CONFIG_SYSTEM are not read by find"];
const LINE_ENDS = ["\n", "\n", "\n", "\r\n"];
const VALUES = [
	"~/ignored", "~/ignored", "~/ignored", '"~/ignored"', "HOME/ignored", '"HOME/ignored"', "~/missing", "~/Sub/Ignored", "ignored", "~", "~/a~b", "HOME/a~b", "HOME/~/ignored", "~me/ignored", "~/with space", '"~/with space"',
	"'~/ignored'", '" ~/ignored "', "~/ignored # note", "~/ignored ; note", "~/ignored#x", "$HOME/ignored", "%(prefix)/ignored", "", '""', '"~/ignored', '~/ignored"', "~/folder", "~/ign\\\nored", "~/broken", "~/bom", "~/late",
];
const KEYS = ["excludesFile", "excludesFile", "excludesfile", "EXCLUDESFILE", "ExcludesFile"];
const HEADS = ["[core]\n", "[core]\n", "[CORE]\n", "[other]\n", "", '[core "x"]\n', "[core] "];

const rulesText = () => Array.from({ length: 1 + below(3) }, () => pick(RULES)).join(pick(LINE_ENDS)) + (chance(4) ? "" : "\n");
function put(path, text) {
	mkdirSync(dirname(path), { recursive: true });
	writeFileSync(path, text);
}
function configText(home) {
	const entry = () => `${pick(["\t", "", "  "])}${pick(["", "", "", "", "", "# ", ";"])}${pick(KEYS)}${pick([" = ", "=", " =", "\t=\t"])}${pick(VALUES).replace("HOME", home)}${pick(["", "", " ", "\t"])}`;
	return pick(HEADS) + ["\tname = x", ...Array.from({ length: chance(4) ? 2 : 1 }, entry)].slice(below(2)).join(pick(LINE_ENDS)) + (chance(4) ? "" : "\n") + (chance(8) ? "[include]\n\tpath = other\n" : "");
}

function makeCase(index) {
	const outer = join(scratch, `t${index}`);
	const home = join(outer, pick(["home", "home", "ho~me"]));
	const tree = join(outer, "tree");
	const root = join(tree, "root");
	const beside = join(tree, "beside");
	for (const folder of [root, beside, home, join(home, "folder")]) mkdirSync(folder, { recursive: true });
	for (const name of ["ignored", "Sub/Ignored", "a~b", "~/ignored", "with", "with space", "ignored#x"]) put(join(home, name), rulesText());
	put(join(home, "broken"), Buffer.concat([Buffer.from(`${rulesText()}\n`), Buffer.from([0xff, 0x0a]), Buffer.from("b\n")]));
	put(join(home, "bom"), `\ufeff${rulesText()}`);
	put(join(home, "late"), "\n\n#x\n*.ts\n!a.ts");
		const cwd = pick([root, root, tree, beside, join(root, "src"), outer, join(tree, "roo"), "/"]);
	mkdirSync(cwd, { recursive: true });
	const config = pick(["", "", "", join(outer, "xdg"), join(outer, "xdg"), join(outer, "none"), ...(cwd === "/" ? [] : ["relative", "./relative"])]);
	const places = [join(home, ".config"), ...(config ? [isAbsolute(config) ? config : join(cwd, config)] : [])].filter((place) => !place.endsWith("none"));
	for (const place of places) {
		if (chance(2)) put(join(place, "git/ignore"), rulesText());
		if (chance(3)) put(join(place, "git/config"), configText(home));
		if (chance(2)) put(join(place, "fd/ignore"), rulesText());
	}
	if (chance(2)) put(join(home, ".gitconfig"), chance(8) ? Buffer.concat([Buffer.from("x = "), Buffer.from([0xff, 0x0a]), Buffer.from(configText(home))]) : configText(home));
	for (const base of [cwd, home]) if (base !== "/" && chance(3)) put(join(base, "ignored"), rulesText());
	const folders = [root];
	for (let made = 1 + below(6); made > 0; made--) {
		const folder = join(pick(folders), pick(FOLDERS));
		if (existsSync(folder)) continue;
		mkdirSync(folder);
		folders.push(folder);
	}
	for (const folder of folders) {
		for (let made = 1 + below(6); made > 0; made--) {
			const file = join(folder, pick(NAMES));
			if (!existsSync(file)) writeFileSync(file, "");
		}
		if (chance(5)) put(join(folder, pick([".gitignore", ".gitignore", ".ignore", ".fdignore", ".gitignore", ".ignore", ".GITIGNORE", ".Ignore"])), rulesText());
	}
	const repositories = [[], [], [root], [root], [tree], [pick(folders)], [root, pick(folders)]];
	for (const folder of pick(repositories)) makeRepository(folder, outer, cwd);
	return { home, config, cwd, root, folders };
}
function makeRepository(folder, outer, cwd) {
	const git = join(folder, ".git");
	if (existsSync(git)) return;
	const kind = below(6);
	if (kind < 2) mkdirSync(join(folder, chance(4) ? ".JJ/repo" : ".jj/repo"), { recursive: true });
	if (kind === 0) return;
	if (kind === 2) {
		const shared = join(outer, "main/.git");
		const own = join(shared, "worktrees/w");
		put(join(own, "commondir"), pick(["../..\n", "../..", "../..\n", `${shared}\n`, "missing\n", "", "\n", "../.. \n"]));
		put(join(own, "info/exclude"), rulesText());
		put(join(shared, "info/exclude"), rulesText());
		put(git, pick([`gitdir: ${own}\n`, `gitdir: ${own}`, `gitdir: ${relative(folder, own)}\n`, `gitdir: ${relative(cwd, own)}\n`, `gitdir: ${own}\r\n`, `gitdir:${own}`, "gitdir: missing\n", "text\n"]));
		return;
	}
	put(join(git, "HEAD"), "ref: refs/heads/main\n");
	if (chance(2)) put(join(git, "info/exclude"), rulesText());
}

const PATTERNS = ["*", "*", "*", "**/*", "*.ts", "a*", "src/**", "*.log"];
function fdAnswer({ pattern, path, cwd, home, config }) {
	if (!isAbsolute(path) || relative(scratch, path).startsWith("..")) throw new Error(`refused search path: ${path}`);
	const options = ["--color=never", "--hidden"];
	let isInside = false;
	for (let at = path; !isInside && dirname(at) !== at; at = dirname(at)) isInside = existsSync(join(at, ".git"));
	if (!isInside) options.push("--no-require-git");
	options.push("--glob");
	if (pattern.includes("/")) options.push("--full-path", "--ignore-case");
	const run = spawnSync(fd, [...options, "--", pattern.includes("/") ? `${path.replace(/[\\*?[\]{}]/g, "\\$&")}/${pattern}` : pattern, path], { cwd, env: { HOME: home, PATH: "/usr/bin:/bin", LC_ALL: "C", ...(config && { XDG_CONFIG_HOME: config }) }, encoding: "utf8", maxBuffer: 1 << 28 });
	if (run.error) throw run.error;
	if (run.status !== 0) throw new Error(run.stderr);
	return run.stdout.split("\n").map((line) => line.trim()).filter(Boolean).map((line) => `${relative(path, line)}${line.endsWith("/") ? "/" : ""}`).sort();
}

const questions = [];
let tree;
for (let index = 0; index < count; index++) {
	if (index % SEARCHES_PER_TREE === 0) tree = makeCase(index);
	questions.push({ pattern: pick(PATTERNS), path: chance(4) ? pick(tree.folders) : tree.root, limit: 1000, cwd: tree.cwd, home: tree.home, config: tree.config });
}
const run = spawnSync(probe, ["find"], { cwd: scratch, input: questions.map((question) => JSON.stringify(question)).join("\n"), env: { HOME: scratch, PATH: "/usr/bin:/bin" }, encoding: "utf8", maxBuffer: 1 << 28 });
if (run.status !== 0) throw new Error(`probe exited with ${run.status}: ${run.stderr}`);
const answers = run.stdout.trimEnd().split("\n").map((line) => JSON.parse(line));
if (answers.length !== count) throw new Error(`expected ${count} answers, got ${answers.length}`);
let differences = 0;
let changed = 0;
let listed = 0;
questions.forEach((question, index) => {
	const wanted = fdAnswer(question);
	const shown = answers[index].output === "No files found matching pattern" ? [] : answers[index].output.split("\n").sort();
	const plain = fdAnswer({ ...question, home: join(scratch, "nobody"), config: "" });
	if (JSON.stringify(plain) !== JSON.stringify(wanted)) changed++;
	listed += wanted.length;
	if (!answers[index].is_error && JSON.stringify(wanted) === JSON.stringify(shown)) return;
	differences++;
	if (differences <= SHOWN_DIFFERENCES) console.log(JSON.stringify({ index, ...question, home: relative(scratch, question.home), path: relative(scratch, question.path), cwd: relative(scratch, question.cwd), config: question.config.replace(scratch, ""), missing: wanted.filter((line) => !shown.includes(line)), extra: shown.filter((line) => !wanted.includes(line)) }));
	if (process.env.KEEP_FOLDER) spawnSync("cp", ["-R", join(scratch, relative(scratch, question.home).split("/")[0]), process.env.KEEP_FOLDER]);
});
console.log(`${count} searches, ${differences} differences, global files change ${changed} of them, ${listed} results`);
for (const difference of AGREED) console.log(`not in the generated cases: ${difference}`);
process.exitCode = differences > 0 ? 1 : 0;
