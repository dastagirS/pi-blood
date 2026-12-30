import { spawnSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir, userInfo } from "node:os";
import { join, relative } from "node:path";

const [probe, fd, countText = "200", seedText = "1"] = process.argv.slice(2);
if (!probe || !fd) throw new Error("usage: compare_git.mjs <search probe> <fd> [count] [seed]");
if (`${realpathSync(tmpdir())}/`.startsWith(`${realpathSync(userInfo().homedir)}/`)) throw new Error("TMPDIR must lie outside the home folder");
const scratch = realpathSync(mkdtempSync(join(tmpdir(), "pi-find-git-")));
process.on("exit", () => rmSync(scratch, { recursive: true, force: true }));
const environment = { HOME: join(scratch, "home"), PATH: "/usr/bin:/bin", GIT_CONFIG_GLOBAL: "/dev/null", GIT_CONFIG_SYSTEM: "/dev/null" };
let state = Number(seedText) >>> 0;
function below(limit) {
	state = (Math.imul(state, 1664525) + 1013904223) >>> 0;
	return Math.floor((state / 2 ** 32) * limit);
}
const pick = (items) => items[below(items.length)];
const FOLDERS = ["src", "lib", "build", "a", "deep"];
const NAMES = ["a", "b", "a.ts", "b.ts", "c.js", "x.log", "build", "a b", "#h", "!i", "trail ", "x*y", "{a,b}", "[z"];
const RULES = ["*.log", "build", "build/", "/build", "src/", "*.ts", "!a.ts", "/a", "a", "src/*.ts", "**/lib", "lib/**", "a/**/b", "**/deep/*", "!src/", "a*", "[ab].ts", "[!a]*", "?.ts", "\\!i", "\\#h", "# x", "trail\\ ", "trail ", "/*", "!/src", "x\\*y", "*", "!*/", "{a,b}", "*.{ts,js}", "[z", "a/", "src/deep", "**", "/**/a", "[[:alpha:]]"];

function run(command, args, folder, input) {
	const done = spawnSync(command, args, { cwd: folder, env: environment, input, encoding: "utf8", maxBuffer: 1 << 26 });
	if (done.error) throw done.error;
	return done;
}
const trees = [];
for (let index = 0; index < Number(countText); index++) {
	const root = join(scratch, `t${index}`);
	mkdirSync(root);
	run("git", ["init", "-q", root], scratch);
	const folders = [root];
	const rules = {};
	for (let made = 1 + below(7); made > 0; made--) {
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
		if (below(3) > 0) continue;
		const text = `${Array.from({ length: 1 + below(4) }, () => pick(RULES)).join("\n")}\n`;
		writeFileSync(join(folder, ".gitignore"), text);
		rules[relative(root, folder) || "."] = text;
	}
	trees.push({ root, rules });
}
const questions = trees.map(({ root }) => JSON.stringify({ pattern: "*", path: root, limit: 100_000, cwd: root, home: environment.HOME, config: "" }));
const answers = run(probe, ["find"], scratch, questions.join("\n")).stdout.trimEnd().split("\n").map((line) => JSON.parse(line).output);
if (answers.length !== trees.length) throw new Error("the probe did not answer every search");
const isShown = (line) => line !== "" && !line.startsWith(".git/") && !line.endsWith("/");
let differences = 0;
let sameAsFd = 0;
trees.forEach(({ root, rules }, index) => {
	const listed = run("git", ["ls-files", "-z", "--others", "--exclude-standard"], root).stdout.split("\0").filter(Boolean).map((line) => line.trim()).sort();
	const shown = answers[index].split("\n").filter(isShown).filter((line) => line !== "No files found matching pattern").sort();
	if (JSON.stringify(listed) === JSON.stringify(shown)) return;
	const original = run(fd, ["--color=never", "--hidden", "--glob", "--", "*", root], root).stdout.split("\n").filter(Boolean).map((line) => relative(root, line) + (line.endsWith("/") ? "/" : "")).map((line) => line.trim()).filter(isShown).sort();
	const follows = JSON.stringify(original) === JSON.stringify(shown);
	differences++;
	if (follows) sameAsFd++;
	if (differences <= 25) console.log(JSON.stringify({ rules, onlyGit: listed.filter((line) => !shown.includes(line)), onlyFind: shown.filter((line) => !listed.includes(line)), fdAgreesWithFind: follows }));
});
console.log(`${trees.length} repositories, ${differences} differ from git, ${sameAsFd} of those are the same in fd`);
process.exitCode = differences > sameAsFd ? 1 : 0;
