import { chmodSync, existsSync, mkdirSync, symlinkSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { chooser } from "../random.mjs";
import { answer, callTools } from "../tool-calls.mjs";

const treesPerTest = 5;
const searchesPerTree = 8;
const callsPerTest = 100;
const unlimited = 100_000;
let { below, pick, chance } = chooser(1);
const seeded = (seed, make) => { ({ below, pick, chance } = chooser(seed)); return make(); };

const grepCases = [
	["plain", { pattern: "needle" }],
	["nothing found", { pattern: "absent" }],
	["glob", { pattern: "needle", glob: "*.ts" }],
	["glob ./", { pattern: "needle", glob: "./src/*.ts" }],
	["glob !./", { pattern: "needle", glob: "!./src/*.ts" }],
	["folder", { pattern: "needle", path: "src" }],
	["one file", { pattern: "needle", path: "src/a.ts" }],
	["outside", { pattern: "needle", path: "@WORK@/../outside" }],
	["outside by ..", { pattern: "needle", path: "../outside" }],
	["linked folder", { pattern: "needle", path: "link" }],
	["linked file", { pattern: "needle", path: "link.ts" }],
	["dead link", { pattern: "needle", path: "dead" }],
	["missing path", { pattern: "needle", path: "nowhere" }],
	["file as folder", { pattern: "needle", path: "src/a.ts/x" }],
	["path with @", { pattern: "needle", path: "@src/a.ts" }],
	["other space", { pattern: "needle", path: "a\u00a0b.txt" }],
	["empty path", { pattern: "needle", path: "" }],
	["home", { pattern: "needle", path: "~/home.txt" }],
	["bad file url", { pattern: "needle", path: "file://host/x" }],
	["context", { pattern: "needle", path: "long.txt", context: 2 }],
	["context overlap", { pattern: "line [34]\\b", path: "long.txt", context: 1 }],
	["context below zero", { pattern: "line 5\\b", path: "long.txt", context: -3 }],
	["context not whole", { pattern: "line 5\\b", path: "long.txt", context: 1.9 }],
	["context huge", { pattern: "line 5\\b", path: "long.txt", context: 1e30 }],
	["limit", { pattern: "line", path: "long.txt", limit: 3 }],
	["limit and context", { pattern: "line", path: "long.txt", limit: 3, context: 2 }],
	["limit exact", { pattern: "needle", path: "long.txt", limit: 1 }],
	["limit zero", { pattern: "line", path: "long.txt", limit: 0 }],
	["limit not whole", { pattern: "line", path: "long.txt", limit: 2.9 }],
	["limit default", { pattern: "line", path: "long.txt" }],
	["bytes limit", { pattern: "wide", path: "wide.txt", limit: 1000 }],
	["cut lines", { pattern: "cut", path: "cut.txt" }],
	["cut at emoji", { pattern: "smile", path: "cut.txt" }],
	["literal", { pattern: "a.b(", literal: true, path: "signs.txt" }],
	["ignore case", { pattern: "NEEDLE", ignoreCase: true, path: "src/a.ts" }],
	["crlf", { pattern: "end$", path: "crlf.txt" }],
	["lone cr", { pattern: "lone", path: "crlf.txt" }],
	["bad utf-8", { pattern: "raw", path: "raw.txt" }],
	["utf-16", { pattern: "needle", path: "wide16.txt" }],
	["binary in a folder", { pattern: "binneedle" }],
	["binary named", { pattern: "binneedle", path: "bin.dat" }],
	["ignored file named", { pattern: "needle", path: "ignored.log" }],
	["bad regex", { pattern: "(" }],
	["bad range", { pattern: "[z-a]" }],
	["newline in regex", { pattern: "a\\nb" }],
	["look-ahead", { pattern: "a(?=b)" }],
	["back reference", { pattern: "(a)\\1" }],
	["bad glob", { pattern: "needle", glob: "[" }],
	["empty pattern", { pattern: "", path: "src/a.ts" }],
	["pattern like an option", { pattern: "--files", path: "signs.txt" }],
	["unreadable file", { pattern: "needle", path: "locked.txt" }],
	["unreadable inside", { pattern: "needle", path: "locked" }],
	["number as pattern", { pattern: 42, path: "long.txt" }],
	["fraction as pattern", { pattern: 1.5, path: "signs.txt" }],
	["null as pattern", { pattern: null, path: "signs.txt" }],
	["texts for others", { pattern: "LINE 7\\b", path: "long.txt", ignoreCase: "true", context: "1", limit: "2" }],
	["numbers for flags", { pattern: "LINE 7\\b", path: "long.txt", ignoreCase: 1, literal: 0 }],
	["nulls", { pattern: "needle", path: "src/a.ts", glob: null, ignoreCase: null, context: null, limit: null }],
	["unknown argument", { pattern: "needle", path: "src/a.ts", extra: 1 }],
	["no pattern", { path: "src" }],
	["list as pattern", { pattern: ["needle"] }],
	["object as path", { pattern: "needle", path: { a: 1 } }],
	["word as limit", { pattern: "needle", limit: "many", ignoreCase: "maybe" }],
	["hex as limit", { pattern: "line", path: "long.txt", limit: "0x2" }],
	["blank as limit", { pattern: "line", path: "long.txt", limit: "" }],
	["list as arguments", "[1]"],
	["no arguments", ""],
	["loose backslash", '{"pattern":"line \\d\\b","path":"long.txt"}'],
	["raw tab", '{"pattern":"a\tb","path":"signs.txt"}'],
	["invalid JSON", '{"pattern":'],
];
function makeGrepFiles(place) {
	const { work } = place;
	const outside = join(place.home, "outside");
	for (const folder of [work, join(work, "src/deep"), outside, join(work, "locked"), join(work, ".git")]) mkdirSync(folder, { recursive: true });
	const put = (name, data) => writeFileSync(join(work, name), data);
	put(".gitignore", "*.log\n");
	put("ignored.log", "needle\n");
	put("src/a.ts", "one\nneedle here\nlast needle");
	put("src/deep/b.ts", "  needle\n");
	put("src/c.js", "needle();\n");
	put("a b.txt", "needle in a name with a space\n");
	put("long.txt", Array.from({ length: 200 }, (_, index) => (index === 99 ? "needle\n" : `line ${index + 1}\n`)).join(""));
	put("wide.txt", `wide ${"w".repeat(400)}\n`.repeat(300));
	put("cut.txt", `cut ${"c".repeat(900)}\nsmile${"s".repeat(494)}\u{1f600}${"s".repeat(20)}\ncut short\n`);
	put("signs.txt", "a.b(c)\naxb(c)\n--files\n1.5\n1x5\nnull\na\tb\n");
	put("crlf.txt", "the end\r\nlone\rcarriage\r\nend\n");
	put("raw.txt", Buffer.from([0x72, 0x61, 0x77, 0x20, 0xff, 0xc3, 0x28, 0x0a]));
	put("wide16.txt", Buffer.from("\ufeffneedle wide\n", "utf16le"));
	put("bin.dat", Buffer.concat([Buffer.from("binneedle\n"), Buffer.from([0, 1, 2]), Buffer.from("\nbinneedle\n")]));
	put("locked.txt", "nothing\n");
	put("locked/x", "nothing\n");
	writeFileSync(join(outside, "o.txt"), "needle outside\n");
	writeFileSync(join(place.home, "home.txt"), "needle at home\n");
	symlinkSync("src", join(work, "link"));
	symlinkSync("src/a.ts", join(work, "link.ts"));
	symlinkSync("gone", join(work, "dead"));
}

const NUMBERS = ["0", "-0", "1", "-1", "2.7", "-2.7", "0.4", "1e3", "1E3", "1e-7", "0.000001", "1e15", "1e16", "123456789012345678", "1e20", "1e21", "1.5e300", "1e400", "-1e400", "9007199254740991", "9007199254740993", "5e-324", "100", "3.0"];
const TEXTS = ["needle", "", " ", "0x10", "0X1f", "0b101", "0o17", "010", "1e3", "Infinity", "-Infinity", "NaN", "12n", "-12n", "012n", "9007199254740993n", " 5 ", "+5", "+0x10", "5.", ".5", "1_000", "5abc", "true", "TRUE", "False", "yes", "null", "undefined", "-3", "2.9", "\u00a07\u00a0", "\ufeff8", "\u0661", "é", "😀", "a\nb", "a\\d", '"', "9007199254740993", "1e400", "--5", "e5", "0x", "0xg", ".", "-", "1,5", "\u2028", "\u00855", "\u30009", "\u007f", "<a>&"];
const text = () => JSON.stringify(pick(TEXTS));
const simple = () => pick([text, text, () => pick(NUMBERS), () => pick(["true", "false", "null"])])();
const value = () => (below(8) > 0 ? simple() : pick([() => `[${simple()}]`, () => "[]", () => "{}", () => `{"b":${simple()},"2":${simple()},"a":[${simple()},{}]}`])());
const GOOD = { pattern: text, path: text, glob: text, ignoreCase: () => pick(["true", "false"]), literal: () => pick(["true", "false"]), context: () => pick(NUMBERS), limit: () => pick(NUMBERS) };
const ARGUMENT_NAMES = [...Object.keys(GOOD), "extra", "10", "9", "Pattern"];

function argumentsText() {
	const fields = [];
	if (below(12) > 0) fields.push(`"pattern":${below(3) > 0 ? text() : value()}`);
	for (let left = below(5); left > 0; left--) {
		const name = pick(ARGUMENT_NAMES);
		fields.push(`${JSON.stringify(name)}:${GOOD[name] && below(2) > 0 ? GOOD[name]() : value()}`);
	}
	const json = `{${fields.join(pick([",", ", ", ",\n  "]))}}`;
	if (below(5) > 0) return json;
	const at = below(json.length + 1);
	return pick([
		() => json.slice(0, at),
		() => json.slice(0, at) + pick(["\\", "\\d", "\t", "\n", ",", "}", "]", '"', "x", "\\u12", "é", "\u0001", "01", "'", "//c"]) + json.slice(at),
		() => `${json}${pick([" ", "\n", "x", "{}", ","])}`,
		() => pick(["", " ", "null", "[]", "[1]", "5", '"a"', "true", "undefined", "NaN", "{"]),
		() => json.slice(0, at) + json.slice(at + 1 + below(3)),
	])();
}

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
function makeTree(work, index) {
	const outer = join(work, `t${index}`);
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

const GREP_FOLDERS = ["src", "lib", ".hidden", "build", "a b", "node_modules", "deep", "x.ts", "é"];
const GREP_FILES = ["a.ts", "b.js", ".env", "README.md", "log.txt", "x.min.js", "Makefile", "[odd].ts", "ü.txt", "build", "c.TS", "a,b.ts"];
const WORDS = ["needle", "Needle", "foo", "bar", "foo.bar", "x", "", "  ", "straße", "ÉTÉ", "été", "123", "a\rb", "日本", "😀", "(x)", "[1]", "K", "ſ", "\t"];
const GREP_RULES = ["*.js", "!a.ts", "build/", "/src", "*.txt", "!log.txt", "node_modules", "**/deep", "deep/**", "a?ts", "[ab].*", "\\!x", "# comment", "", "src/*.ts", "!src/", "*", "!*/", "!*.md", "/a b/", "log.txt  ", ".env", "x.ts/", "*.{js,md}", "lib/**/a.ts"];
const GLOBS = ["*.ts", "!*.ts", "*.{ts,js}", "src/*.ts", "./src/**/*.ts", "**/deep/**", "!./src/**", "src", "build", "!build", "*", "/a.ts", "**/a.ts", "[ab].*", ".*", "*.TS", "\\[odd\\].ts", "[[]odd].ts", "src/", "!src/", "a?ts", "x.ts", "!.env", "deep/*", "{src,lib}/*", "[!a]*", "a*b*", "", "!"];
const PATTERNS = ["needle", "foo", "x", "foo.bar", "^foo", "bar$", "^$", "\\bfoo\\b", "\\w+", "\\d{3}", "[a-c]", "(foo|bar)", "f(o+)", ".*", "a.b", "\\s$", "\\(x\\)", "é", "É", "\\p{Lu}", "k", "s", "straSSe", "(?i)NEEDLE", "[^a-z ]", "^\\s*$", "o{2}", "foo.*?bar", "\\r", "日", "^.$", "[[:digit:]]", "\\Afoo", "bar\\z", "needle|", "\\x41", "\\u00e9", "[\\w--o]", "(?x) f o o", "\\B1", "😀", "x*", "(", "[z-a]", "a\\nb", "*", "+a", "a{2", "\\q", "(?<n>foo)"];


function grepText() {
	const end = pick(["\n", "\n", "\r\n"]);
	const text = Array.from({ length: 1 + below(14) }, () => Array.from({ length: below(4) }, () => pick(WORDS)).join(pick([" ", "", ","])) + end).join("");
	switch (below(16)) {
		case 0: return Buffer.from(`\uFEFF${text}`, "utf16le");
		case 1: return Buffer.from(`\uFEFF${text}`, "utf16le").swap16();
		case 2: return Buffer.from(`\uFEFF${text}`, "utf8");
		case 3: return Buffer.concat([Buffer.from(text), Buffer.from([0, 10]), Buffer.from("needle foo\n")]);
		case 4: return Buffer.concat([Buffer.from([0xff, 0xfe - below(2) * 2, 0x80, 32]), Buffer.from(text)]);
		case 5: return Buffer.concat([Buffer.from(text), Buffer.from([0xe2, 0x82, 10, 0xf0, 0x9f, 0x98]), Buffer.from("foo\n")]);
		case 6: return Buffer.from(text.replace(/\r?\n$/, ""));
		default: return Buffer.from(text);
	}
}

function makeGrepTree(work, index) {
	const root = join(work, `g${index}`);
	mkdirSync(root);
	const folders = [root];
	for (let left = 1 + below(8); left > 0; left -= 1) {
		const folder = join(pick(folders), pick(GREP_FOLDERS));
		mkdirSync(folder, { recursive: true });
		folders.push(folder);
	}
	const write = (file, data) => { if (!existsSync(file)) writeFileSync(file, data); };
	for (let left = 3 + below(14); left > 0; left -= 1) write(join(pick(folders), pick(GREP_FILES)), grepText());
	for (const name of [".gitignore", ".ignore", ".rgignore"]) for (const folder of folders) if (chance(7)) write(join(folder, name), `${Array.from({ length: 1 + below(4) }, () => pick(GREP_RULES)).join("\n")}${pick(["\n", "", "\r\n"])}`);
	if (below(4) > 0) makeRepository(root);
	return { root, folders };
}

const place = (t) => t.place();
const shown = (path, work) => path.replace(work, "@WORK@");
const globalRules = ["*.log", "build", "build/", "/src", "src/", "/a", "*.ts", "!a.ts", "**/lib", "lib/**", "[ab].ts", "# x"];
const gitConfigs = ["[core]\n\texcludesFile = ~/ignored\n", "[CORE]\nEXCLUDESFILE=\"~/ignored\"\n", "[core]\n\texcludesfile = ~/missing\n", "[other]\n\texcludesFile = ~/ignored\n", "[core]\n\t# excludesFile = ~/ignored\n", "[core]\n\texcludesFile = ~/ignored ; note\n"];

export const defaults = { noScreen: true, answer, needsSearchTools: true, options: { settings: { quietStartup: undefined, compaction: undefined } } };
export const tests = {
	"grep, chosen calls": async (t) => {
		const own = place(t);
		makeGrepFiles(own);
		for (const file of ["locked.txt", "locked/x"]) chmodSync(join(own.work, file), 0);
		try {
			const [tool] = (await callTools(t, own, grepCases.map(([, args]) => ["grep", args]), { tools: "grep,find" })).filter((item) => item.function.name === "grep");
			t.same("description", tool);
		} finally { for (const file of ["locked.txt", "locked/x"]) chmodSync(join(own.work, file), 0o600); }
	},
	...Object.fromEntries([1, 2, 3].map((seed) => [`arguments ${seed}`, async (t) => {
		const own = place(t);
		writeFileSync(join(own.work, "a.txt"), "needle\n1e3 true\n");
		const calls = seeded(seed, () => Array.from({ length: callsPerTest }, () => [pick(["grep", "grep", "find"]), argumentsText().toWellFormed()]));
		await callTools(t, own, calls.filter(([, text]) => !/"path":\s*"(?:\/|~|\.\.)/.test(text)));
	}])),
	...Object.fromEntries([1, 2, 3, 4, 5].map((seed) => [`find in generated folders ${seed}`, async (t) => {
		const own = place(t);
		const calls = seeded(seed, () => Array.from({ length: treesPerTest }, (_, index) => makeTree(own.work, index)).flatMap((tree) => Array.from({ length: searchesPerTree }, () => ["find", { pattern: givenPattern(tree).replace(own.work, "@WORK@"), path: shown(chance(4) ? pick(tree.folders) : tree.root, own.work), limit: unlimited }])));
		await callTools(t, own, calls);
	}])),
	...Object.fromEntries([1, 2, 3, 4, 5].map((seed) => [`grep in generated folders ${seed}`, async (t) => {
		const own = place(t);
		const calls = seeded(seed, () => Array.from({ length: treesPerTest }, (_, index) => makeGrepTree(own.work, index)).flatMap((tree) => Array.from({ length: searchesPerTree }, () => {
			const given = { pattern: pick(PATTERNS), path: shown(chance(3) ? pick(tree.folders) : tree.root, own.work), limit: unlimited };
			if (chance(2)) given.glob = pick(GLOBS);
			if (chance(4)) given.ignoreCase = true;
			if (chance(5)) given.literal = true;
			if (chance(3)) given.context = 1 + below(3);
			return ["grep", given];
		})));
		await callTools(t, own, calls);
	}])),
	...Object.fromEntries(gitConfigs.map((config, index) => [`global ignore files ${index + 1}`, async (t) => {
		const own = place(t);
		const calls = seeded(index + 1, () => {
			const rules = () => `${Array.from({ length: 1 + below(3) }, () => pick(globalRules)).join("\n")}\n`;
			const put = (path, text) => { mkdirSync(dirname(join(own.home, path)), { recursive: true }); writeFileSync(join(own.home, path), text); };
			put("ignored", rules());
			put(".gitconfig", config);
			if (index % 2) put(".config/git/ignore", rules());
			if (index % 3 === 0) put(".config/fd/ignore", rules());
			const tree = makeTree(own.work, 0);
			return ["*", "**/*", "*.ts", "src/**"].map((pattern) => ["find", { pattern, path: shown(tree.root, own.work), limit: unlimited }]);
		});
		await callTools(t, own, calls);
	}])),
};
