import { spawnSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, realpathSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir, userInfo } from "node:os";
import { dirname, isAbsolute, join, relative } from "node:path";

const [probe, fd, countText = "600", seedText = "1"] = process.argv.slice(2);
if (!probe || !fd) throw new Error("usage: compare_find.mjs <search probe> <fd> [count] [seed]");
const count = Number(countText);
if (`${realpathSync(tmpdir())}/`.startsWith(`${realpathSync(userInfo().homedir)}/`)) throw new Error("TMPDIR must lie outside the home folder");
const scratch = realpathSync(mkdtempSync(join(tmpdir(), "pi-find-")));
process.on("exit", () => rmSync(scratch, { recursive: true, force: true }));
const home = join(scratch, "home");
mkdirSync(home);
const environment = { HOME: home, PATH: "/usr/bin:/bin", LC_ALL: "C" };
const UNLIMITED = 100_000;
const SEARCHES_PER_TREE = 12;

let state = Number(seedText) >>> 0;
function below(limit) {
	state = (Math.imul(state, 1664525) + 1013904223) >>> 0;
	return Math.floor((state / 2 ** 32) * limit);
}
const pick = (items) => items[below(items.length)];
const chance = (parts) => below(parts) === 0;

const NAMES = [
	"a", "b", "ab", "abc", "B", "Makefile", "a.ts", "b.ts", "index.ts", "A.TS", "x.test.ts", "c.js", "d.json", "notes.md", ".env", ".hidden.ts",
	"a b", "it's", "[z", "a{b", "b,c", "x*y", "q\\r", "#h", "!i", "é.ts", "É.md", "漢.ts", "-f", "--help", " lead", "trail ", "build", "src", "lib", "node_modules", "dist.log", "k.log",
];
const FOLDERS = ["src", "lib", "pkg", "build", "node_modules", ".cfg", "a", "deep", "É dir", "[x]", "{y}", "test", "out"];
const RULES = [
	"*.log", "build", "build/", "/build", "/src", "src/", "node_modules/", "*.ts", "!a.ts", "!*.ts", "/a", "a", "src/a.ts", "src/*.ts", "**/lib", "lib/**", "**/deep/*.ts", "!src/",
	"!build/", "a*", "[ab].ts", "[!a]*.ts", "*.{ts,js}", "{a,b}", "?.ts", "\\!i", "\\#h", "# comment", "", "  ", "trail\\ ", "trail ", "É*", ".env", ".*", "!.env", "/*", "!/src", "pkg/**/a.ts", "x\\*y", "*", "!*/", "/pkg/lib/",
	"a.ts/", "./a", "foo[", "**", "dist.*", ".cfg/", "out/b",
	"src[/]a", "src[!x]*", "/lib[!x]a.ts", "**[/]b", "s*[!x]*.ts", "{src[!x]a,b}", "!src[/]a.ts", "[!x]", "{src/**,b}", "{**/a,b}", "src/**/", "trail\\  ", "a\t",
];
const RULE_FILES = [".gitignore", ".gitignore", ".gitignore", ".ignore", ".fdignore"];

function writeRules(folder) {
	writeFileSync(join(folder, pick(RULE_FILES)), Array.from({ length: 1 + below(4) }, () => pick(RULES)).join(chance(8) ? "\r\n" : "\n") + (chance(4) ? "" : "\n"));
}
function makeRepository(folder) {
	const git = join(folder, ".git");
	if (existsSync(git)) return;
	mkdirSync(join(git, "info"), { recursive: true });
	writeFileSync(join(git, "HEAD"), "ref: refs/heads/main\n");
	if (chance(2)) writeFileSync(join(git, "info", "exclude"), `${pick(RULES)}\n${pick(RULES)}\n`);
}
function makeTree(index) {
	const outer = join(scratch, `t${index}`);
	const root = join(outer, pick(["root", "É [r]", "a{b}", "Root*"]));
	mkdirSync(root, { recursive: true });
	const folders = [root];
	for (let made = 2 + below(9); made > 0; made--) {
		const folder = join(pick(folders), pick(FOLDERS));
		if (!existsSync(folder)) folders.push(folder);
		mkdirSync(folder, { recursive: true });
	}
	for (const folder of folders) {
		for (let made = below(7); made > 0; made--) {
			const file = join(folder, pick(NAMES));
			if (!existsSync(file)) writeFileSync(file, "");
		}
		if (chance(3)) writeRules(folder);
		if (chance(7)) makeRepository(folder);
		if (chance(6)) {
			const link = join(folder, "link");
			if (!existsSync(link)) symlinkSync(pick([".", "..", "missing", "src", root]), link);
		}
	}
	if (chance(3)) writeRules(outer);
	if (chance(4)) makeRepository(outer);
	return { root, folders };
}

const STARS = ["*", "**", "*.ts", "*.js", "a*", "*.{ts,js}", "{a,b}*", "[ab]*", "[!a]*", "?.ts", "index.*", ".*", "*.TS", "É*", "é*", "*é*", "a.ts", "Makefile", "makefile", "--help", "-f", "\\[z", "a\\{b", "[[]z", "x\\*y", "*b*", "???", "{src,lib}", "build", "link", "* *", "a{,b}", "漢*", "**.ts", "[a-c].ts", "*[!s]"];
function givenPattern(tree) {
	const name = pick(STARS);
	switch (below(10)) {
		case 0: return `./${name}`;
		case 1: return `**/${name}`;
		case 2: return `${pick(FOLDERS.slice(0, 4))}/${name}`;
		case 3: return `${pick(["*", "**", "{src,lib}", "s*", "?*"])}/${name}`;
		case 4: return `./${pick(["src", "**", "pkg"])}/${pick(["**", "*"])}/${name}`;
		case 5: return `${tree.root.replace(/[\\*?[\]{}]/g, "\\$&")}/${pick(["**", "*", "src"])}/${name}`;
		case 6: return pick(["src/**", "**/src/**", "**/", "src/", "/", "**/**", "src/**/**/a.ts", "../*", "", "./", "[", "{a", "a}", "[z-a]", "x\\", "src/[", "{a,{b,c}}", "**/*.ts/**"]);
		default: return name;
	}
}

function fdArguments(pattern, searchPath, maxResults) {
	if (!isAbsolute(searchPath) || relative(scratch, searchPath).startsWith("..")) throw new Error(`refused search path: ${searchPath}`);
	const options = ["--color=never", "--hidden"];
	let isInside = false;
	for (let at = searchPath; !isInside && dirname(at) !== at; at = dirname(at)) isInside = existsSync(join(at, ".git"));
	if (!isInside) options.push("--no-require-git");
	let glob = pattern.replace(/^(?:\.\/)+/, "");
	const ignoreCase = glob === glob.toLowerCase();
	const isPath = glob.includes("/");
	options.push("--glob", "--max-results", String(maxResults));
	if (isPath) options.push("--full-path");
	if (isPath && !isAbsolute(glob)) {
		glob = `${searchPath.replace(/\/+$/, "").replace(/[\\*?[\]{}]/g, "\\$&")}/${glob}`;
		if (ignoreCase) options.push("--ignore-case");
	}
	return [...options, "--", glob, searchPath];
}
function fdAnswer(question) {
	const run = spawnSync(fd, fdArguments(question.pattern, question.path, UNLIMITED), { cwd: question.cwd, env: environment, encoding: "utf8", maxBuffer: 1 << 28 });
	if (run.error) throw run.error;
	const results = run.stdout.split(/\r\n|[\n\r\u2028\u2029]/).map((line) => line.trim()).filter(Boolean).map((line) => {
		const shown = isAbsolute(line) ? relative(question.path, line) : line;
		return line.endsWith("/") && !shown.endsWith("/") ? `${shown}/` : shown;
	});
	if (run.status !== 0 && results.length === 0) return { error: run.stderr.trim() || `fd exited with code ${run.status}` };
	return { results: results.sort() };
}

const questions = [];
let tree;
for (let index = 0; index < count; index++) {
	if (index % SEARCHES_PER_TREE === 0) tree = makeTree(index);
	const path = chance(4) ? pick(tree.folders) : tree.root;
	questions.push({ pattern: givenPattern(tree), path, limit: chance(6) ? 1 + below(4) : 1000, cwd: chance(2) ? tree.root : scratch, home, config: "" });
}
const run = spawnSync(probe, ["find"], { input: questions.map((question) => JSON.stringify(question)).join("\n"), env: environment, encoding: "utf8", maxBuffer: 1 << 28 });
if (run.status !== 0) throw new Error(`probe exited with ${run.status}: ${run.stderr}`);
const answers = run.stdout.trimEnd().split("\n").map((line) => JSON.parse(line));
if (answers.length !== count) throw new Error(`expected ${count} answers, got ${answers.length}`);

const totals = { withResults: 0, empty: 0, refused: 0, limited: 0, results: 0 };
let differences = 0;
questions.forEach((question, index) => {
	const actual = answers[index];
	const wanted = fdAnswer(question);
	const [listing, ...notice] = actual.output.split("\n\n");
	const shown = actual.is_error || actual.output === "No files found matching pattern" ? [] : listing.split("\n");
	let problem;
	if (wanted.error !== undefined) {
		totals.refused++;
		if (!actual.is_error || actual.output !== wanted.error) problem = { wanted: wanted.error, actual: actual.output };
	} else if (actual.is_error) problem = { wanted: wanted.results.slice(0, 5), actual: actual.output };
	else if (wanted.results.length > question.limit) {
		totals.limited++;
		const note = `[${question.limit} results limit reached. Use limit=${question.limit * 2} for more, or refine pattern]`;
		const isSubset = shown.length === question.limit && shown.every((line) => wanted.results.includes(line));
		if (!isSubset || notice.join("\n\n") !== note) problem = { wanted: wanted.results.slice(0, 8), actual: actual.output };
	} else {
		totals[wanted.results.length > 0 ? "withResults" : "empty"]++;
		totals.results += wanted.results.length;
		const missing = wanted.results.filter((line) => !shown.includes(line));
		const extra = shown.filter((line) => !wanted.results.includes(line));
		if (missing.length + extra.length > 0 || shown.length !== wanted.results.length || notice.length > 0) problem = { missing: missing.slice(0, 5), extra: extra.slice(0, 5) };
	}
	if (!problem) return;
	differences++;
	if (differences <= 15) console.log(JSON.stringify({ index, pattern: question.pattern, path: question.path.slice(scratch.length), limit: question.limit, ...problem }));
});
console.log(`${count} searches, ${differences} differences`, totals);
process.exitCode = differences > 0 ? 1 : 0;
