import { spawn } from "node:child_process";
import { chmodSync, lstatSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, readlinkSync, realpathSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { createServer } from "node:http";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";

const [appPath, piPath, countText = "400", seedText = "1", searchTools = ""] = process.argv.slice(2);
if (!appPath || !piPath) {
	console.error("usage: node app-compare.mjs <app> <path to pi's dist/bundle/cli.js> [calls] [seed] [folder with rg and fd]");
	process.exit(2);
}
const LIMIT_MS = 240000;
const SHOWN = 15;
const TEXT_SHOWN = 300;
const CALLS_PER_RUN = 40;

let state = Number(seedText) >>> 0;
const below = (limit) => {
	state = (Math.imul(state, 1664525) + 1013904223) >>> 0;
	return Math.floor((state / 2 ** 32) * limit);
};
const pick = (items) => items[below(items.length)];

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
const SLOW = [["bash", { command: "echo first; sleep 30", timeout: 1 }], ["bash", { command: "(while true; do echo x; sleep 0.2; done) & exit 4", timeout: 1.5 }], ["bash", { command: "seq 1 2200; sleep 30", timeout: 1 }]];

function madeCalls(count) {
	const names = ["read", "read", "read", "edit", "edit", "edit", "write", "write", "bash", "bash", "ls", "grep", "find"];
	const calls = Array.from({ length: count }, () => {
		const name = pick(names);
		return [name, makers[name]("@WORK@")];
	});
	return [...calls, ...SLOW, ["read", "{\"path\":"], ["edit", "[1]"], ["list", {}], ["run_command", { command: "echo no" }]];
}

function mock(calls) {
	let next = 0;
	const requests = [];
	const server = createServer((request, response) => {
		let body = "";
		request.on("data", (data) => { body += data; });
		request.on("end", () => {
			requests.push(JSON.parse(body));
			response.writeHead(200, { "content-type": "text/event-stream" });
			const send = (delta, finish = null, usage) => response.write(`data: ${JSON.stringify({ id: "c", object: "chat.completion.chunk", created: 1, model: "mock-a", choices: [{ index: 0, delta, finish_reason: finish }], usage })}\n\n`);
			const call = calls[next];
			if (call) {
				const text = typeof call[1] === "string" ? call[1] : JSON.stringify(call[1]);
				send({ role: "assistant", tool_calls: [{ index: 0, id: `call_${next}`, type: "function", function: { name: call[0], arguments: text } }] });
				next += 1;
			} else send({ role: "assistant", content: "done" });
			send({}, call ? "tool_calls" : "stop", { prompt_tokens: 100, completion_tokens: 5, total_tokens: 105 });
			response.end("data: [DONE]\n\n");
		});
	});
	return new Promise((done) => server.listen(0, "127.0.0.1", () => done({ url: `http://127.0.0.1:${server.address().port}/v1`, requests, close: () => { server.closeAllConnections(); server.close(); } })));
}

const root = realpathSync(mkdtempSync(join(tmpdir(), "pi-tools-app-")));
const pi = resolve(piPath);

function snapshot(folder) {
	const found = {};
	const waiting = [""];
	while (waiting.length > 0) {
		const name = waiting.pop();
		const path = join(folder, name);
		const stat = lstatSync(path);
		const mode = (stat.mode & 0o777).toString(8);
		if (stat.isSymbolicLink()) found[name] = `link ${readlinkSync(path)}`;
		else if (stat.isDirectory()) {
			found[name] = `folder ${mode}`;
			for (const entry of readdirSync(path)) waiting.push(join(name, entry));
		} else found[name] = `file ${mode} ${stat.mode & 0o400 ? readFileSync(path).toString("base64") : "unreadable"}`;
	}
	return found;
}

async function run(kind, calls) {
	const folder = join(root, kind);
	const [agent, work, temporary] = ["agent", "work", "tmp"].map((name) => join(folder, name));
	for (const path of [agent, work, temporary]) mkdirSync(path, { recursive: true });
	fill(work);
	const placed = JSON.parse(JSON.stringify(calls).replaceAll("@WORK@", work));
	const model = await mock(placed);
	writeFileSync(join(agent, "models.json"), JSON.stringify({ providers: { mock: { baseUrl: model.url, apiKey: "test", api: "openai-completions", models: [{ id: "mock-a", name: "Mock A", reasoning: false, input: ["text", "image"], contextWindow: 100000000, maxTokens: 4096, cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 } }] } } }));
	writeFileSync(join(agent, "settings.json"), JSON.stringify({ defaultProvider: "mock", defaultModel: "mock-a" }));
	const env = { HOME: folder, USER: "test", PATH: [dirname(process.execPath), searchTools, "/usr/bin", "/bin"].filter(Boolean).join(":"), TMPDIR: temporary, LANG: "en_US.UTF-8", TERM: "xterm-256color", PI_CODING_AGENT_DIR: agent, PI_OFFLINE: "1", PI_CLAUDE_CLI_COMMAND: "/nonexistent/claude", PI_PACKAGE_DIR: dirname(dirname(dirname(pi))) };
	const args = ["--mode", "json", "--tools", "read,bash,edit,write,ls,grep,find", "go"];
	const child = spawn(kind === "pi" ? process.execPath : resolve(appPath), kind === "pi" ? [pi, ...args] : args, { cwd: work, env, stdio: ["ignore", "pipe", "pipe"] });
	const pieces = [];
	const errors = [];
	child.stdout.on("data", (data) => pieces.push(data));
	child.stderr.on("data", (data) => errors.push(data));
	const timer = setTimeout(() => child.kill("SIGKILL"), LIMIT_MS);
	const code = await new Promise((done) => child.on("close", done));
	clearTimeout(timer);
	model.close();
	const records = Buffer.concat(pieces).toString("utf8").split("\n").filter(Boolean).map((line) => JSON.parse(line));
	const sessions = [];
	const waiting = [join(agent, "sessions")];
	while (waiting.length > 0) {
		const path = waiting.pop();
		for (const entry of readdirSync(path, { withFileTypes: true })) {
			if (entry.isDirectory()) waiting.push(join(path, entry.name));
			else if (entry.name.endsWith(".jsonl")) sessions.push(...readFileSync(join(path, entry.name), "utf8").split("\n").filter(Boolean).map((line) => JSON.parse(line)));
		}
	}
	const result = {
		code, errors: Buffer.concat(errors).toString("utf8"), files: snapshot(work), folder,
		specs: (model.requests[0]?.tools ?? []).map((tool) => ({ name: tool.function.name, description: tool.function.description, parameters: tool.function.parameters })),
		ends: records.filter((record) => record.type === "tool_execution_end"),
		saved: sessions.filter((entry) => entry.message?.role === "toolResult").map((entry) => entry.message),
		sent: model.requests.at(-1)?.messages.filter((message) => message.role === "tool").map((message) => message.content) ?? [],
	};
	chmodSync(join(work, "denied.txt"), 0o600);
	chmodSync(join(work, "locked"), 0o755);
	rmSync(folder, { recursive: true, force: true });
	return result;
}

const plain = (value, folder) => JSON.stringify(value ?? null)
	.replaceAll(folder, "@HOME@")
	.replace(/pi-bash-[0-9a-f]{16}\.log/g, "pi-bash-ID.log")
	.replace(/after 0(\.\d)? seconds, but/g, "after N seconds, but");
const known = [
	["The number of lines that a command with a time limit wrote is not the same twice", (call) => /while true/.test(call[1]?.command ?? "")],
];
const isSearch = (call) => call[0] === "grep" || call[0] === "find";
const standIn = /(^|")b(grep|fd): /;
const knownSearch = "grep and find: the rg and fd given to pi may be stand-ins, so lines are compared without their order and their own error texts are not";
const knownPicture = "A converted BMP: the PNG encoders write other bytes, so its data is not compared";
function comparable(call, end) {
	const content = structuredClone(end.result?.content ?? end.content ?? []);
	for (const part of content) {
		if (part.type === "image" && /bmp/.test(JSON.stringify(call[1]))) part.data = "PNG";
		if (part.type === "text" && isSearch(call)) part.text = part.text.split("\n").sort().join("\n");
	}
	return content;
}
const knownSent = "An empty result: pi's chat completions driver sends \"(no tool output)\", the one of this app an empty text";
const cut = (text) => (text.length > TEXT_SHOWN ? `${text.slice(0, TEXT_SHOWN)}... (${text.length})` : text);

const counts = { calls: 0, tools: {}, errors: 0, differs: 0, known: 0, structured: 0 };
let shown = 0;
const report = (name, theirs, own) => {
	counts.differs += 1;
	shown += 1;
	if (shown <= SHOWN) console.log(`${name}\n  pi  ${cut(theirs)}\n  app ${cut(own)}`);
};
const compare = (name, theirs, own) => {
	if (theirs === own) return true;
	let at = 0;
	while (theirs[at] === own[at]) at += 1;
	const from = Math.max(0, at - 60);
	report(name, theirs.slice(from), own.slice(from));
	return false;
};

try {
	for (let left = Number(countText), round = 0; left > 0; left -= CALLS_PER_RUN, round += 1) {
		const calls = madeCalls(Math.min(left, CALLS_PER_RUN)).slice(0, round === 0 ? undefined : Math.min(left, CALLS_PER_RUN));
		const [theirs, own] = [await run("pi", calls), await run("app", calls)];
		if (round === 0) for (const spec of theirs.specs) compare(`spec ${spec.name}`, JSON.stringify(spec), JSON.stringify(own.specs.find((item) => item.name === spec.name) ?? null));
		if (theirs.ends.length !== calls.length || own.ends.length !== calls.length) report(`round ${round}: calls answered of ${calls.length}`, `${theirs.ends.length} ${theirs.errors}`, `${own.ends.length} code ${own.code} ${own.errors}`);
		for (const [index, call] of calls.entries()) {
			counts.calls += 1;
			counts.tools[call[0]] = (counts.tools[call[0]] ?? 0) + 1;
			const [left_, right] = [theirs.ends[index], own.ends[index]];
			if (!left_ || !right) continue;
			if (left_.isError) counts.errors += 1;
			if (left_.result.structuredContent !== undefined && right.result.structuredContent === undefined) counts.structured += 1;
			if (known.some(([, accepts]) => accepts(call))) {
				counts.known += 1;
				continue;
			}
			const label = `round ${round} call ${index} ${call[0]} ${cut(JSON.stringify(call[1]))}`;
			if (isSearch(call) && standIn.test(JSON.stringify(left_.result.content)) && right.isError && JSON.stringify(right.result.details) === "{}") {
				counts.known += 1;
				continue;
			}
			const parts = (side, end) => plain({ text: comparable(call, end), details: end.result.details, isError: end.isError }, side.folder);
			if (!compare(`${label}: event`, parts(theirs, left_), parts(own, right))) continue;
			const kept = (side) => plain({ text: comparable(call, side.saved[index] ?? {}), details: side.saved[index]?.details, isError: side.saved[index]?.isError, name: side.saved[index]?.toolName }, side.folder);
			if (!compare(`${label}: session file`, kept(theirs), kept(own))) continue;
			if (isSearch(call) || /bmp/.test(JSON.stringify(call[1]))) continue;
			if (theirs.sent[index] === "(no tool output)" && own.sent[index] === "") counts.known += 1;
			else compare(`${label}: sent to the model`, plain(theirs.sent[index], theirs.folder), plain(own.sent[index], own.folder));
		}
		for (const name of new Set([...Object.keys(theirs.files), ...Object.keys(own.files)])) compare(`round ${round} file ${name || "."}`, String(theirs.files[name]), String(own.files[name]));
	}
	for (const text of [...known.map(([reason]) => reason), knownSearch, knownPicture, knownSent]) console.log(`known: ${text}`);
	console.log(JSON.stringify(counts));
	process.exitCode = counts.differs > 0 ? 1 : 0;
} finally {
	rmSync(root, { recursive: true, force: true });
}
