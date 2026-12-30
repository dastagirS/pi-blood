import { spawnSync } from "node:child_process";
import { copyFileSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { basename, dirname, join, relative, resolve } from "node:path";

const [searchApp, ripgrep, caseCountText = "600", seedText = "1"] = process.argv.slice(2);
if (!searchApp || !ripgrep) {
	console.error("usage: node grep-compare.mjs <search app> <ripgrep> [searches] [seed]");
	process.exit(2);
}
const caseCount = Number(caseCountText);
const SEARCHES_PER_FOLDER = 20;
const LIMIT = 1_000_000;
const root = realpathSync(mkdtempSync(join(tmpdir(), "pi-grep-compare-")));
const home = join(root, "home");
const env = { PATH: "/usr/bin:/bin", HOME: home, GIT_CONFIG_GLOBAL: "/dev/null", GIT_CONFIG_SYSTEM: "/dev/null" };

let state = Number(seedText) >>> 0;
const random = (below) => {
	state = (Math.imul(state, 1664525) + 1013904223) >>> 0;
	return Math.floor((state / 2 ** 32) * below);
};
const pick = (items) => items[random(items.length)];
const chance = (percent) => random(100) < percent;

const FOLDERS = ["src", "lib", ".hidden", "build", "a b", "node_modules", "deep", "x.ts", "é"];
const FILES = ["a.ts", "b.js", ".env", "README.md", "log.txt", "x.min.js", "Makefile", "[odd].ts", "ü.txt", "build", "c.TS", "a,b.ts"];
const WORDS = ["needle", "Needle", "foo", "bar", "foo.bar", "x", "", "  ", "straße", "ÉTÉ", "été", "123", "a\rb", "日本", "😀", "(x)", "[1]", "K", "ſ", "\t"];
const RULES = ["*.js", "!a.ts", "build/", "/src", "*.txt", "!log.txt", "node_modules", "**/deep", "deep/**", "a?ts", "[ab].*", "\\!x", "# comment", "", "src/*.ts", "!src/", "*", "!*/", "!*.md", "/a b/", "log.txt  ", ".env", "x.ts/", "*.{js,md}", "lib/**/a.ts"];
const GLOBS = ["*.ts", "!*.ts", "*.{ts,js}", "src/*.ts", "./src/**/*.ts", "**/deep/**", "!./src/**", "src", "build", "!build", "*", "/a.ts", "**/a.ts", "[ab].*", ".*", "*.TS", "\\[odd\\].ts", "[[]odd].ts", "src/", "!src/", "a?ts", "x.ts", "!.env", "deep/*", "{src,lib}/*", "[!a]*", "a*b*", "", "!"];
const PATTERNS = ["needle", "foo", "x", "foo.bar", "^foo", "bar$", "^$", "\\bfoo\\b", "\\w+", "\\d{3}", "[a-c]", "(foo|bar)", "f(o+)", ".*", "a.b", "\\s$", "\\(x\\)", "é", "É", "\\p{Lu}", "k", "s", "straSSe", "(?i)NEEDLE", "[^a-z ]", "^\\s*$", "o{2}", "foo.*?bar", "\\r", "日", "^.$", "[[:digit:]]", "\\Afoo", "bar\\z", "needle|", "\\x41", "\\u00e9", "[\\w--o]", "(?x) f o o", "\\B1", "😀", "x*", "(", "[z-a]", "a\\nb", "*", "+a", "a{2", "\\q", "(?<n>foo)"];

const lineEnd = () => pick(["\n", "\n", "\n", "\r\n"]);
function content() {
	const kind = random(20);
	const lines = [];
	for (let left = random(30); left >= 0; left--) lines.push(Array.from({ length: random(4) }, () => pick(WORDS)).join(pick([" ", "", ","])) + lineEnd());
	let text = lines.join("");
	if (chance(30)) text = text.replace(/\r?\n$/, "");
	if (kind === 0) return Buffer.from(`\uFEFF${text}`, "utf16le");
	if (kind === 1) return Buffer.from(`\uFEFF${text}`, "utf16le").swap16();
	if (kind === 2) return Buffer.from(`\uFEFF${text}`, "utf8");
	if (kind === 3) return Buffer.concat([Buffer.from(text), Buffer.from([0, 10]), Buffer.from("needle foo\n")]);
	if (kind === 4) return Buffer.concat([Buffer.from([0xff, 0xfe - random(2) * 2, 0x80, 32]), Buffer.from(text)]);
	if (kind === 5) return Buffer.from(`${text}${"long ".repeat(random(60_000))}needle\n${text}`);
	if (kind === 6) return Buffer.concat([Buffer.from(`foo needle ${"y".repeat(50)}\n`.repeat(random(4_000))), Buffer.from([0]), Buffer.from("foo\nx\n")]);
	if (kind === 7) return Buffer.concat([Buffer.from(text), Buffer.from([0xe2, 0x82, 10, 0xf0, 0x9f, 0x98]), Buffer.from("foo\n")]);
	return Buffer.from(text);
}

function makeFolder(path) {
	mkdirSync(path, { recursive: true });
	const folders = [path];
	for (let left = 1 + random(8); left > 0; left--) {
		const folder = join(pick(folders), pick(FOLDERS));
		mkdirSync(folder, { recursive: true });
		folders.push(folder);
	}
	const write = (file, data) => {
		try {
			writeFileSync(file, data);
		} catch (error) {
			if (error.code !== "EISDIR") throw error;
		}
	};
	for (let left = 3 + random(14); left > 0; left--) write(join(pick(folders), pick(FILES)), content());
	for (const name of [".gitignore", ".ignore", ".rgignore"]) {
		for (const folder of folders) if (chance(15)) write(join(folder, name), Array.from({ length: 1 + random(4) }, () => pick(RULES)).join("\n") + pick(["\n", "", "\r\n"]));
	}
	if (chance(20)) symlinkSync(pick(["src", "a.ts", "gone"]), join(path, "link"));
	if (chance(75)) {
		spawnSync("git", ["init", "-q", path], { env });
		if (chance(30)) writeFileSync(join(path, ".git", "info", "exclude"), `${pick(RULES)}\n`);
	}
	if (chance(10)) spawnSync("git", ["init", "-q", pick(folders)], { env });
	return folders;
}

function decoded(data) {
	return data.text ?? Buffer.from(data.bytes, "base64").toString("utf8");
}

function expected(search) {
	const isFolder = search.isFolder;
	const args = ["--no-config", "--json", "--line-number", "--color=never", "--hidden"];
	if (search.ignore_case) args.push("--ignore-case");
	if (search.literal) args.push("--fixed-strings");
	if (search.glob) args.push("--glob", search.glob.replace(/^(!?)(?:\.\/)+/, "$1"));
	if (search.context > 0) args.push("--context", String(search.context));
	args.push("--", search.pattern, isFolder ? "." : search.path);
	const run = spawnSync(ripgrep, args, { cwd: isFolder ? search.path : root, env, encoding: "utf8", maxBuffer: 2 ** 30 });
	if (run.status !== 0 && run.status !== 1) return { error: run.stderr.trim() };
	const rows = [];
	for (const line of run.stdout.split("\n")) {
		if (!line) continue;
		const event = JSON.parse(line);
		if (event.type !== "match" && event.type !== "context") continue;
		const path = decoded(event.data.path);
		const shown = isFolder ? relative(search.path, resolve(search.path, path)) : basename(path);
		const text = decoded(event.data.lines).replace(/\r?\n?$/, "");
		const sign = event.type === "match" ? ":" : "-";
		const end = text.length > 500 ? (/[\ud800-\udbff]/.test(text[499]) && /[\udc00-\udfff]/.test(text[500]) ? 499 : 500) : text.length;
		rows.push({ file: shown, text: `${shown}${sign}${event.data.line_number}${sign} ${text.slice(0, end)}${end < text.length ? "... [truncated]" : ""}` });
	}
	const byFile = new Map();
	for (const row of rows) byFile.set(row.file, [...(byFile.get(row.file) ?? []), row.text]);
	return { files: byFile };
}

function matchesAlone(search, file) {
	const place = mkdtempSync(join(root, "alone-"));
	try {
		copyFileSync(join(search.path, file), join(place, "file"));
		return (expected({ ...search, path: place, glob: "" }).files?.get("file") ?? []).map((line) => file + line.slice("file".length));
	} finally {
		rmSync(place, { recursive: true, force: true });
	}
}

function agreesFileByFile(search, got, total, isCut) {
	const glob = search.glob ? ["--glob", search.glob.replace(/^(!?)(?:\.\/)+/, "$1")] : [];
	const listed = spawnSync(ripgrep, ["--no-config", "--files", "--null", "--hidden", ...glob, "."], { cwd: search.path, env, encoding: "utf8" }).stdout.split("\0").filter(Boolean).map((file) => file.replace(/^\.\//, ""));
	const left = new Map(listed.map((file) => [file, matchesAlone(search, file)]).filter(([, lines]) => lines.length > 0));
	if ([...left.values()].flat().length !== total) return false;
	let at = 0;
	while (at < got.length) {
		const found = [...left].find(([, lines]) => lines.slice(0, got.length - at).every((line, index) => line === got[at + index]));
		if (!found) return false;
		at += found[1].length;
		left.delete(found[0]);
	}
	return isCut || (at === got.length && left.size === 0);
}

const files = [];
try {
	mkdirSync(join(home, ".config", "git"), { recursive: true });
	writeFileSync(join(home, ".config", "git", "ignore"), "*.global\nMakefile\n");
	const searches = [];
	let folders = [];
	let place = root;
	for (let index = 0; index < caseCount; index++) {
		if (index % SEARCHES_PER_FOLDER === 0) {
			place = join(root, `work${index}`);
			folders = makeFolder(place);
		}
		const isFolder = !chance(15);
		let path = chance(65) ? place : pick(folders);
		if (!isFolder) {
			const names = spawnSync("find", [path, "-type", "f", "-not", "-path", "*/.git/*"], { encoding: "utf8" }).stdout.split("\n").filter(Boolean);
			if (names.length === 0) continue;
			path = pick(names);
		}
		if (relative(root, path).startsWith("..")) throw new Error(`outside the test folder: ${path}`);
		const search = { pattern: pick(PATTERNS), path, isFolder, glob: chance(45) ? pick(GLOBS) : "", ignore_case: chance(25), literal: chance(20), context: chance(30) ? 1 + random(3) : 0, limit: LIMIT };
		searches.push(search);
	}
	const caseFile = join(root, "cases.jsonl");
	writeFileSync(caseFile, searches.map(({ isFolder: _isFolder, ...search }) => JSON.stringify(search)).join("\n"));
	const run = spawnSync(searchApp, [root, caseFile, "100", "0"], { env, encoding: "utf8", maxBuffer: 2 ** 30 });
	const answers = run.stdout.split("\n").filter(Boolean).map((line) => JSON.parse(line));
	if (answers.length !== searches.length) throw new Error(`${answers.length} answers for ${searches.length} searches: ${run.stderr}`);
	const counts = { same: 0, ripgrepAloneAgrees: 0, sameErrorOtherText: 0, matches: 0, differs: 0 };
	for (const [index, search] of searches.entries()) {
		const want = expected(search);
		const answer = answers[index];
		const show = (why, detail) => {
			counts.differs++;
			files.push({ index, why, search: { ...search, path: relative(root, search.path) }, detail });
		};
		if (want.error !== undefined || answer.is_error) {
			if (want.error === undefined || !answer.is_error) show("only one side fails", { ripgrep: want.error ?? "ok", ours: answer.output.slice(0, 300) });
			else if (want.error === answer.output) counts.same++;
			else {
				counts.sameErrorOtherText++;
				files.push({ index, why: "error text", ripgrep: want.error, ours: answer.output });
			}
			continue;
		}
		const wanted = [...want.files.values()].flat();
		const body = answer.output === "No matches found" ? "" : answer.output.replace(/\n\n\[[^\n]*\]$/, "");
		const isCut = answer.output.includes("50.0KB limit reached");
		const details = answer.details ? JSON.parse(answer.details) : {};
		const total = details.truncation?.totalLines ?? (body === "" && wanted.length === 0 ? 0 : body.split("\n").length);
		const wantedText = new Set(wanted);
		const got = body === "" && wanted.length === 0 ? [] : body.split("\n");
		const unexpected = got.filter((line) => !wantedText.has(line));
		const missing = isCut ? [] : wanted.filter((line) => !new Set(got).has(line));
		const fileOrder = [...new Set(got.map((line) => [...want.files.entries()].find(([, rows]) => rows.includes(line))?.[0]))];
		const inOrder = isCut || fileOrder.flatMap((file) => want.files.get(file) ?? []).join("\n") === body;
		counts.matches += wanted.length;
		if (total === wanted.length && unexpected.length === 0 && missing.length === 0 && (inOrder || new Set(wanted).size !== wanted.length)) counts.same++;
		else if (search.isFolder && agreesFileByFile(search, got, total, isCut)) {
			counts.ripgrepAloneAgrees++;
			console.log(JSON.stringify({ index, why: "ripgrep finds the same as we do when it searches each file alone", ripgrep: wanted.length, ours: total }));
		} else show("lines", { ripgrep: wanted.length, ours: total, missing: missing.slice(0, 4), unexpected: unexpected.slice(0, 4) });
	}
	for (const item of files) if (item.why !== "error text") console.log(JSON.stringify(item));
	const texts = new Map(files.filter((item) => item.why === "error text").map((item) => [item.ripgrep, item]));
	for (const item of texts.values()) console.log(JSON.stringify(item));
	console.log(JSON.stringify({ searches: searches.length, seed: Number(seedText), ...counts }));
	process.exitCode = counts.differs > 0 ? 1 : 0;
} finally {
	rmSync(root, { recursive: true, force: true });
}
