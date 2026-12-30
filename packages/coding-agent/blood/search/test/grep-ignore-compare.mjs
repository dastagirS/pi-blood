import { spawnSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir, userInfo } from "node:os";
import { join, relative } from "node:path";

const [searchApp, ripgrep, countText = "300", seedText = "1"] = process.argv.slice(2);
if (!searchApp || !ripgrep) {
	console.error("usage: node grep-ignore-compare.mjs <search app> <ripgrep> [repositories] [seed]");
	process.exit(2);
}
if (`${realpathSync(tmpdir())}/`.startsWith(`${realpathSync(userInfo().homedir)}/`)) throw new Error("TMPDIR must lie outside the home folder");
const root = realpathSync(mkdtempSync(join(tmpdir(), "pi-grep-ignore-")));
const env = { HOME: join(root, "home"), PATH: "/usr/bin:/bin", GIT_CONFIG_GLOBAL: "/dev/null", GIT_CONFIG_SYSTEM: "/dev/null" };
const SHOWN = 20;
const OUTPUT_BYTES_MAX = 2 ** 28;
const FOLDERS = ["src", "lib", "build", "a", "deep"];
const NAMES = ["a", "b", "a.ts", "b.ts", "c.js", "x.log", "build", "a b", "#h", "!i", "trail ", "x*y", "{a,b}", "[z", "é.ts"];
const RULES = ["*.log", "build", "build/", "/build", "src/", "*.ts", "!a.ts", "/a", "a", "src/*.ts", "**/lib", "lib/**", "a/**/b", "**/deep/*", "!src/", "a*", "[ab].ts", "[!a]*", "?.ts", "\\!i", "\\#h", "# x", "trail\\ ", "trail ", "/*", "!/src", "x\\*y", "*", "!*/", "{a,b}", "*.{ts,js}", "[z", "a/", "src/deep", "**", "/**/a", "[[:alpha:]]", "é*"];

let state = Number(seedText) >>> 0;
const below = (limit) => {
	state = (Math.imul(state, 1664525) + 1013904223) >>> 0;
	return Math.floor((state / 2 ** 32) * limit);
};
const pick = (items) => items[below(items.length)];

function run(command, args, cwd, input) {
	const done = spawnSync(command, args, { cwd, env, input, encoding: "utf8", maxBuffer: OUTPUT_BYTES_MAX });
	if (done.error) throw done.error;
	return done.stdout;
}

function repository(index) {
	const place = join(root, `r${index}`);
	mkdirSync(place);
	run("git", ["init", "-q", place], root);
	const folders = [place];
	for (let left = 1 + below(7); left > 0; left--) {
		const folder = join(pick(folders), pick(FOLDERS));
		if (existsSync(folder)) continue;
		mkdirSync(folder);
		folders.push(folder);
	}
	const files = [];
	const rules = {};
	for (const folder of folders) {
		for (let left = 1 + below(6); left > 0; left--) {
			const file = join(folder, pick(NAMES));
			if (existsSync(file)) continue;
			writeFileSync(file, "x\n");
			files.push(relative(place, file));
		}
		if (below(3) > 0) continue;
		const text = `${Array.from({ length: 1 + below(4) }, () => pick(RULES)).join("\n")}\n`;
		writeFileSync(join(folder, ".gitignore"), text);
		files.push(relative(place, join(folder, ".gitignore")));
		rules[relative(place, folder) || "."] = text;
	}
	return { place, files, rules };
}

try {
	const repositories = Array.from({ length: Number(countText) }, (_, index) => repository(index));
	const caseFile = join(root, "cases.jsonl");
	writeFileSync(caseFile, repositories.map(({ place }) => JSON.stringify({ pattern: "^", path: place, glob: "!/.git", limit: 1_000_000 })).join("\n"));
	const answers = run(searchApp, [root, caseFile], root).trimEnd().split("\n").map((line) => JSON.parse(line));
	if (answers.length !== repositories.length) throw new Error("not every search was answered");
	const counts = { repositories: repositories.length, files: 0, ignored: 0, differFromGit: 0, sameAsRipgrep: 0 };
	for (const [index, { place, files, rules }] of repositories.entries()) {
		const ignored = new Set(run("git", ["check-ignore", "-z", "--stdin"], place, `${files.join("\0")}\0`).split("\0").filter(Boolean));
		const wanted = files.filter((file) => !ignored.has(file)).sort();
		const shown = [...new Set(answers[index].output.split("\n").map((line) => /^(.*?):\d+: /.exec(line)?.[1]).filter(Boolean))].sort();
		counts.files += files.length;
		counts.ignored += ignored.size;
		if (JSON.stringify(wanted) === JSON.stringify(shown)) continue;
		const original = run(ripgrep, ["--no-config", "--hidden", "--files-with-matches", "--glob", "!/.git", "--", "^", "."], place).split("\n").filter(Boolean).map((line) => line.replace(/^\.\//, "")).sort();
		counts.differFromGit++;
		const isSame = JSON.stringify(original) === JSON.stringify(shown);
		if (isSame) counts.sameAsRipgrep++;
		if (counts.differFromGit <= SHOWN || !isSame) console.log(JSON.stringify({ rules, onlyGit: wanted.filter((file) => !shown.includes(file)), onlyGrep: shown.filter((file) => !wanted.includes(file)), isSameAsRipgrep: isSame }));
	}
	console.log(JSON.stringify({ seed: Number(seedText), ...counts }));
	process.exitCode = counts.differFromGit > counts.sameAsRipgrep ? 1 : 0;
} finally {
	rmSync(root, { recursive: true, force: true });
}
