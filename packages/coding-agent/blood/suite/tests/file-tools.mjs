import { chmodSync, mkdirSync, symlinkSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { chooser } from "../random.mjs";
import { answer, callTools, filesOf } from "../tool-calls.mjs";

const callsPerTest = 40;
const editsPerTest = 75;
const foldersPerTest = 40;
let { below, pick } = chooser(21);

const PNG = Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==", "base64");
const GIF = Buffer.from("R0lGODlhAQABAIAAAAAAAP///yH5BAEAAAAALAAAAAABAAEAAAIBRAA7", "base64");
function bitmap() {
	const bytes = Buffer.alloc(62);
	bytes.write("BM");
	for (const [value, at] of [[62, 2], [54, 10], [40, 14], [1, 18], [2, 22], [8, 34]]) bytes.writeUInt32LE(value, at);
	bytes.writeUInt16LE(1, 26);
	bytes.writeUInt16LE(24, 28);
	return bytes;
}
const numbered = (count) => Array.from({ length: count }, (_, index) => `line ${index + 1}`).join("\n");

function fill(work) {
	for (const folder of ["src/deep", "empty", ".hidden", "locked"]) mkdirSync(join(work, folder), { recursive: true });
	const files = {
		"notes.txt": "alpha\nbeta\ngamma\n", "crlf.txt": "one\r\ntwo\r\nthree\r\n", "bom.txt": "\ufefffirst\nsecond\n", "long.txt": numbered(2600), "wide.txt": `${"w".repeat(60000)}\nend\n`,
		"bytes.txt": Array.from({ length: 900 }, (_, index) => `${index} ${"b".repeat(80)}`).join("\n"), "quotes.txt": "say \u201chi\u201d \u2014 now  \nkeep\u00a0this\n", "empty.txt": "", "src/a.ts": "const a = 1;\nconst b = 2;\n", "src/deep/b.ts": "x\ny\nx\n",
		".env": "SECRET=0\n", "Read Me.md": "# Read\n", "it\u2019s.txt": "curly\n", "raw.bin": Buffer.from([0x61, 0xff, 0x62, 0xe2, 0x82, 0x0a, 0x00, 0x63]), "dot.png": PNG, "dot.gif": GIF, "dot.bmp": bitmap(), "fake.png": "no image", "broken.png": PNG.subarray(0, 30), "denied.txt": "no\n", "readonly.txt": "fixed\n", "run.sh": "echo run\n",
	};
	for (const [name, content] of Object.entries(files)) writeFileSync(join(work, name), content);
	symlinkSync("notes.txt", join(work, "link.txt"));
	symlinkSync("none", join(work, "dangling"));
	symlinkSync("src", join(work, "folder-link"));
	symlinkSync("loop", join(work, "loop"));
	chmodSync(join(work, "denied.txt"), 0o000);
	chmodSync(join(work, "readonly.txt"), 0o444);
	chmodSync(join(work, "run.sh"), 0o755);
	chmodSync(join(work, "locked"), 0o555);
}

const FILES = ["notes.txt", "crlf.txt", "bom.txt", "long.txt", "wide.txt", "bytes.txt", "quotes.txt", "empty.txt", "src/a.ts", "src/deep/b.ts", ".env", "Read Me.md", "it's.txt", "raw.bin", "link.txt", "run.sh", "readonly.txt"];
const ODD = ["none.txt", "src", "dangling", "loop", "denied.txt", "", " ", "notes.txt/x", "src/none/x.txt", "~/home.txt", "~", "dot.png", "dot.gif", "dot.bmp", "fake.png", "broken.png", "folder-link/a.ts", "../work/notes.txt", "./src/../notes.txt", "file:///none%20here.txt"];
const place = (work, name) => pick([name, name, name, `./${name}`, join(work, name)]);
const anyFile = (work) => (below(4) > 0 ? place(work, pick(FILES)) : pick(ODD));
const NUMBERS = [0, 1, 2, 3, 10, 1999, 2000, 2001, 2600, 9999, -1, -3, 1.5, "5", null, "x", true];

const makers = {
	read: (work) => ({ path: anyFile(work), ...(below(2) ? { offset: pick(NUMBERS) } : {}), ...(below(2) ? { limit: pick(NUMBERS) } : {}) }),
	ls: (work) => ({ ...(below(5) ? { path: pick([".", "src", "empty", ".hidden", work, "folder-link", "~", "/none", "notes.txt", "dangling", "locked", ""]) } : {}), ...(below(3) ? {} : { limit: pick([0, 1, 5, 7.5, -2, "3", null]) }) }),
	write: (work) => ({ path: pick([() => `new${below(9)}.txt`, () => `made/${below(4)}/file.txt`, () => place(work, pick(FILES)), () => pick(["src", "notes.txt/x", "notes.txt/a/x", "locked/x.txt", "", "~/home.txt", "dangling", "link.txt", "loop", "loop/x"])])(), content: pick(["", "text\n", "two\nlines", "\r\nmixed\n", "\u00e9\u{1f600}\n", 12, null]) }),
	edit: (work) => {
		const path = anyFile(work);
		const texts = ["alpha", "beta", "gamma\n", "one\ntwo", "first", "say \"hi\" - now", "const a = 1;", "x", "line 7\n", "line 1500", "missing", "", "echo run", "\n", "text", "keep this"];
		const one = () => ({ oldText: pick(texts), newText: pick(["", "changed", "a\nb\n", "alpha", "tab\there"]) });
		const edits = Array.from({ length: pick([1, 1, 1, 2, 3, 0]) }, one);
		return pick([{ path, edits }, { path, edits }, { path, edits }, { path, edits: JSON.stringify(edits) }, { path, ...one() }, { path, edits: one() }, { path, edits: 5 }, { edits }]);
	},
	bash: () => ({ command: pick(["echo hi", "echo out; echo err >&2", "exit 3", "false", "true", "  ", "printf 'a\\nb'", "seq 1 2500", "seq 1 2000", "head -c 70000 /dev/zero | tr '\\0' z", "awk 'BEGIN{for(i=0;i<1500;i++)printf \"%d %060d\\n\",i,i}'", "printf 'a\\xffb\\xe2\\x82'", "printf '\\033[31mred\\033[0m\\r\\n'", "kill -9 $$", "sh -c 'kill -TERM $PPID'; sleep 1", "echo made > by-bash.txt", "cat notes.txt", "pwd", "none-such-command", "(sleep 20 &) ; echo left", "ls -a | wc -l", "cd src && ls", "echo $((1/0))", "cat", "seq 1 3000; exit 5", "printf 'x\\n\\n\\n'"]), ...(below(5) ? {} : { timeout: pick([5, "4", 0, -1, 3000000, null, 7.25]) }) }),
	grep: () => ({ pattern: pick(["alpha", "const", "[", "none-such", "line 1.*0"]), ...(below(2) ? { path: pick(["src", "none", "notes.txt"]) } : {}), ...(below(4) ? {} : { limit: pick([1, "2", "x"]) }) }),
	find: () => ({ pattern: pick(["*.ts", "**/*.txt", "none", "*"]), ...(below(3) ? {} : { path: pick(["src", "none"]) }) }),
};

function madeCalls(count) {
	const names = ["read", "read", "read", "edit", "edit", "edit", "write", "write", "bash", "bash", "ls", "grep", "find"];
	const calls = Array.from({ length: count }, () => {
		const name = pick(names);
		return [name, makers[name]("@WORK@")];
	});
	return calls;
}

const WORDS = ["alpha", "beta", "x", "return", "{", "}", "if (a) {", "\u201cquoted\u201d", "it\u2019s", "a\u2014b", "a\u00a0b", "e\u0301", "\u00e9", "\ufb01n", "\uff21\uff22", "\u2460", "\u{1f600}", "\u1100\u1161\u11a8", "\uac01", "\t", "  ", "''", '"', "-", "\u3000", "\ufeff", "\u0085", "\u2028", "\u000b", "a\u0323\u0301", "\u0958", "0", ""];
const ENDS = ["\n", "\n", "\n", "\n", "\r\n", "\r"];
const madeLine = () => Array.from({ length: below(5) }, () => pick(WORDS)).join(pick([" ", " ", ""])) + pick(["", "", "", " ", "  ", "\t"]);
function madeText() {
	const count = pick([1, 2, 3, 5, 8, 12, 40, 90, 200]);
	const end = pick(ENDS);
	const isMixed = below(6) === 0;
	const isNumbered = below(3) > 0;
	const lines = Array.from({ length: count }, (_, index) => (isNumbered && below(8) > 0 ? `${madeLine()} ${index}` : madeLine()) + (isMixed ? pick(ENDS) : end));
	const text = lines.join("");
	return (below(12) === 0 ? "\ufeff" : "") + (below(3) === 0 ? text.replace(/[\r\n]+$/, "") : text);
}

const plain = (text) => text.normalize("NFKC").replace(/[\u201c\u201d]/g, '"').replace(/\u2019/g, "'").replace(/\u2014/g, "-").replace(/\u00a0/g, " ");
function madeEdit(text) {
	const from = below(text.length + 1);
	let old = text.slice(from, from + 1 + below(pick([4, 12, 40, 120, 400])));
	if (below(4) === 0) old = plain(old);
	if (below(4) === 0) old = old.replace(/[ \t]+(?=\r?\n|$)/g, "");
	if (below(5) === 0) old = old.replace(/\r\n?/g, "\n");
	if (below(25) === 0) old = pick(["", " ", "\n", "missing", "\u3000", "\r"]);
	const fresh = pick([() => "", () => madeLine(), () => `${madeLine()}${pick(ENDS)}${madeLine()}`, () => old.replace(/a/g, "A"), () => `${old}${pick(ENDS)}${madeLine()}`, () => `${madeLine()}\n`, () => old])();
	return { oldText: old.toWellFormed(), newText: fresh.toWellFormed() };
}

const ASCII = [..."abcABCxyzZ0129 _-.,;!?'\"()[]{}@*&#%`^+<=>|~$"];
const LATIN = [..."àáâäãåæçèéêëìíîïñòóôöõøùúûüýÿßœÀÉÖÜÑØþðłđıšžčřğ", "e\u0301", "a\u0323\u0302"];
const OTHER = [..."αβγδωΩабвгдяЯ日本語中文字あいうアイウ한국어글אבגدجबकกข①②½№™ﬁａＡ…–—“”‘’€£¥°§¶•→←✓★😀🎉🚀🇮🇳👍🏽\u200d\u00a0\u3000"];
const madeName = () => {
	const pool = pick([ASCII, ASCII, [...ASCII, ...LATIN], LATIN, [...ASCII, ...OTHER], OTHER]);
	const text = Array.from({ length: 1 + below(pick([2, 4, 9])) }, () => pick(pool)).join("");
	return text === "." || text === ".." || Buffer.byteLength(text) > 200 ? "plain" : text;
};


const seeded = (seed, make) => { ({ below, pick } = chooser(seed)); return make(); };
const options = (more) => ({ models: [{ id: "mock-c", input: ["text", "image"] }], settings: { defaultModel: "mock-c", quietStartup: undefined, compaction: undefined }, ...more });

function unlock({ work }) {
	chmodSync(join(work, "denied.txt"), 0o600);
	chmodSync(join(work, "locked"), 0o755);
}

export const defaults = { noScreen: true, answer, options: options() };
export const tests = {
	...Object.fromEntries([1, 2, 3, 4, 5].map((seed) => [`calls ${seed}`, async (t) => {
		const place = t.place();
		fill(place.work);
		try {
			await callTools(t, place, seeded(seed * 1000, () => madeCalls(callsPerTest).filter(([name]) => name !== "grep" && name !== "find")));
			t.same("files", filesOf(place.work));
		} finally { unlock(place); }
	}])),
	"odd calls and descriptions": async (t) => {
		const place = t.place();
		fill(place.work);
		try {
			const calls = [["read", "{\"path\":"], ["edit", "[1]"], ["list", {}], ["run_command", { command: "echo no" }], ["bash", { command: "seq 1 2200; sleep 30", timeout: 1 }], ["bash", { command: "echo first; sleep 30", timeout: 1 }]];
			const tools = await callTools(t, place, calls);
			for (const { function: tool } of tools) t.same(`description of ${tool.name}`, tool);
		} finally { unlock(place); }
	},
	...Object.fromEntries([1, 2, 3, 4].map((seed) => [`generated edits ${seed}`, async (t) => {
		const place = t.place();
		const calls = seeded(seed, () => Array.from({ length: editsPerTest }, (_, index) => {
			const text = madeText().toWellFormed();
			writeFileSync(join(place.work, `f${index}.txt`), text);
			return ["edit", { path: `f${index}.txt`, edits: Array.from({ length: pick([1, 1, 1, 2, 2, 3, 5]) }, () => madeEdit(text)) }];
		}));
		await callTools(t, place, calls);
		t.same("files", filesOf(place.work));
	}])),
	...Object.fromEntries([1, 2, 3].map((seed) => [`generated folders ${seed}`, async (t) => {
		const place = t.place();
		const calls = seeded(seed, () => Array.from({ length: foldersPerTest }, (_, index) => {
			const folder = join(place.work, `f${index}`);
			mkdirSync(folder);
			for (let left = pick([0, 1, 5, 20, 60, 60, 520]); left > 0; left -= 1) {
				const path = join(folder, madeName());
				const make = pick([() => writeFileSync(path, "x"), () => writeFileSync(path, "x"), () => mkdirSync(path), () => symlinkSync(pick(["none", ".", place.work]), path)]);
				try { make(); } catch (error) { if (!["EEXIST", "EISDIR", "ENOENT", "ENOTDIR", "EILSEQ", "ELOOP"].includes(error.code)) throw error; }
			}
			const path = pick([`f${index}`, `@WORK@/f${index}`, `./f${index}/`, `f${index}/../f${index}`, `none${index}`, `f${index}/x/y`]);
			return ["ls", { path, ...(below(3) === 0 ? { limit: pick([0, 1, 3, 7.9, -2, 100, "12", null, 1e20]) } : {}) }];
		}));
		await callTools(t, place, calls);
	}])),
};
