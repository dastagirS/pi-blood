import { spawn } from "node:child_process";
import { chmodSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, realpathSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { createServer } from "node:http";
import { tmpdir, userInfo } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { Screen } from "../../screen-bench/screen.mjs";

const [appPath, piPath, ripgrepPath] = process.argv.slice(2);
if (!appPath || !piPath || !ripgrepPath) {
	console.error("usage: node grep-pi-compare.mjs <app> <pi's dist/bundle/cli.js> <ripgrep>");
	process.exit(2);
}
if (`${realpathSync(tmpdir())}/`.startsWith(`${realpathSync(userInfo().homedir)}/`)) throw new Error("TMPDIR must lie outside the home folder");
const root = realpathSync(mkdtempSync(join(tmpdir(), "pi-grep-pi-")));
const modules = resolve(dirname(fileURLToPath(import.meta.url)), "../../../..");
const TURN_LIMIT_MS = 300_000;
const OUTSIDE = join(root, "outside");
const work = join(root, "work");
const DONE = "every call was answered";

const AGREED = {};

const cases = [
	["plain", { pattern: "needle" }],
	["nothing found", { pattern: "absent" }],
	["glob", { pattern: "needle", glob: "*.ts" }],
	["glob ./", { pattern: "needle", glob: "./src/*.ts" }],
	["glob !./", { pattern: "needle", glob: "!./src/*.ts" }],
	["folder", { pattern: "needle", path: "src" }],
	["one file", { pattern: "needle", path: "src/a.ts" }],
	["outside", { pattern: "needle", path: OUTSIDE }],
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

function makeFiles() {
	for (const folder of [work, join(work, "src/deep"), OUTSIDE, join(root, "home"), join(work, "locked"), join(work, ".git")]) mkdirSync(folder, { recursive: true });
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
	writeFileSync(join(OUTSIDE, "o.txt"), "needle outside\n");
	writeFileSync(join(root, "home", "home.txt"), "needle at home\n");
	symlinkSync("src", join(work, "link"));
	symlinkSync("src/a.ts", join(work, "link.ts"));
	symlinkSync("gone", join(work, "dead"));
}

const textOf = (content) => (typeof content === "string" ? content : (content ?? []).map((part) => part.text ?? "").join(""));

async function startModel() {
	const results = new Map();
	let specs;
	let finished;
	const whole = new Promise((done) => { finished = done; });
	const server = createServer((request, response) => {
		let body = "";
		request.on("data", (data) => { body += data; });
		request.on("end", () => {
			const { messages, tools } = JSON.parse(body);
			specs ??= tools?.filter((tool) => tool.function.name === "grep");
			for (const message of messages) if (message.role === "tool") results.set(message.tool_call_id, textOf(message.content));
			response.writeHead(200, { "content-type": "text/event-stream" });
			const send = (delta, reason = null, usage) => response.write(`data: ${JSON.stringify({ id: "c", object: "chat.completion.chunk", created: 1, model: "mock-a", choices: [{ index: 0, delta, finish_reason: reason }], usage })}\n\n`);
			const index = results.size;
			if (index < cases.length) {
				const given = cases[index][1];
				send({ role: "assistant", tool_calls: [{ index: 0, id: `call_${index}`, type: "function", function: { name: "grep", arguments: typeof given === "string" ? given : JSON.stringify(given) } }] });
			} else send({ role: "assistant", content: DONE });
			send({}, index < cases.length ? "tool_calls" : "stop", { prompt_tokens: 10, completion_tokens: 3, total_tokens: 13 });
			response.end("data: [DONE]\n\n");
			if (index >= cases.length) finished();
		});
	});
	await new Promise((done) => server.listen(0, "127.0.0.1", done));
	return { url: `http://127.0.0.1:${server.address().port}/v1`, results, whole, specs: () => specs, close: () => { server.closeAllConnections(); server.close(); } };
}

async function answers(name, start) {
	const model = await startModel();
	const agent = join(root, `agent-${name}`);
	const temporary = join(root, `tmp-${name}`);
	mkdirSync(agent, { recursive: true });
	mkdirSync(temporary);
	writeFileSync(join(agent, "models.json"), JSON.stringify({ providers: { mock: { baseUrl: model.url, apiKey: "test", api: "openai-completions", models: [{ id: "mock-a", name: "Mock A", reasoning: false, input: ["text"], contextWindow: 10_000_000, maxTokens: 4096, cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 } }] } } }));
	writeFileSync(join(agent, "settings.json"), JSON.stringify({ defaultProvider: "mock", defaultModel: "mock-a", quietStartup: true, theme: "dark" }));
	const env = { HOME: join(root, "home"), USER: "test", PATH: `${dirname(resolve(ripgrepPath))}:${dirname(process.execPath)}:/usr/bin:/bin`, TMPDIR: temporary, LANG: "en_US.UTF-8", TERM: "xterm-256color", PI_CODING_AGENT_DIR: agent, PI_OFFLINE: "1", PI_CLAUDE_CLI_COMMAND: "/nonexistent/claude" };
	const stop = await start(env);
	const timer = setTimeout(() => { console.error(`${name} did not finish`); process.exitCode = 1; model.close(); }, TURN_LIMIT_MS);
	await model.whole;
	clearTimeout(timer);
	await stop();
	model.close();
	return { results: model.results, specs: model.specs(), agent };
}

const filesBelow = (folder) => readdirSync(folder, { recursive: true, withFileTypes: true }).filter((entry) => entry.isFile()).map((entry) => join(entry.parentPath, entry.name));

function detailsOf(agent) {
	const found = new Map();
	for (const file of filesBelow(join(agent, "sessions")).filter((path) => path.endsWith(".jsonl"))) {
		for (const line of readFileSync(file, "utf8").split("\n").filter(Boolean)) {
			const { message } = JSON.parse(line);
			if (message?.role === "toolResult") found.set(message.toolCallId, { details: message.details ?? null, isError: message.isError });
		}
	}
	return found;
}

const sorted = (text) => text.split("\n").sort().join("\n");

try {
	makeFiles();
	chmodSync(join(work, "locked.txt"), 0);
	chmodSync(join(work, "locked/x"), 0);
	const wanted = await answers("pi", async (env) => {
		const child = spawn(process.execPath, [resolve(piPath), "--tools", "grep", "-p", "go"], { cwd: work, env, stdio: ["ignore", "ignore", "inherit"] });
		const ended = new Promise((done) => child.on("close", done));
		return () => ended;
	});
	const got = await answers("app", async (env) => {
		const screen = new Screen(modules, { command: [resolve(appPath), "--tools", "grep"], cwd: work, root: join(root, "tmp-app"), cols: 100, rows: 30, env });
		await screen.first;
		await screen.settled();
		screen.send("go");
		await screen.settled();
		screen.send("\r");
		return async () => { await screen.settled(); await screen.close(); };
	});
	const wantedDetails = detailsOf(wanted.agent);
	const gotDetails = detailsOf(got.agent);
	const counts = { cases: cases.length, same: 0, sameInOtherOrder: 0, agreed: 0, differs: 0, detailsOrErrorDiffer: 0 };
	for (const [index, [name]] of cases.entries()) {
		const id = `call_${index}`;
		const [want, have] = [wanted.results.get(id), got.results.get(id)];
		if (want === have) counts.same++;
		else if (sorted(want ?? "") === sorted(have ?? "missing")) counts.sameInOtherOrder++;
		else {
			if (AGREED[name]) counts.agreed++; else counts.differs++;
			console.log(JSON.stringify({ name, agreed: AGREED[name], pi: want?.slice(0, 700), app: have?.slice(0, 700) }));
		}
		const [left, right] = [JSON.stringify(wantedDetails.get(id)), JSON.stringify(gotDetails.get(id))];
		if (left !== right && !AGREED[name]) {
			counts.detailsOrErrorDiffer++;
			console.log(JSON.stringify({ name, piDetails: left?.replace(/"content":"(?:[^"\\]|\\.)*"/, '"content":"..."'), appDetails: right?.slice(0, 300) }));
		}
	}
	const isSpecSame = JSON.stringify(wanted.specs) === JSON.stringify(got.specs);
	if (!isSpecSame) console.log(JSON.stringify({ piSpec: wanted.specs, appSpec: got.specs }));
	console.log(JSON.stringify({ ...counts, isSpecSame }));
	process.exitCode = counts.differs > 0 ? 1 : process.exitCode;
} finally {
	chmodSync(join(work, "locked.txt"), 0o600);
	rmSync(root, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
}
