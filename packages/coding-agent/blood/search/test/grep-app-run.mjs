import { spawn, spawnSync } from "node:child_process";
import { closeSync, ftruncateSync, mkdirSync, mkdtempSync, openSync, readdirSync, readFileSync, realpathSync, rmSync, writeFileSync, writeSync } from "node:fs";
import { createServer } from "node:http";
import { loadavg, tmpdir, userInfo } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { Screen, sleep } from "../../screen-bench/screen.mjs";

const [appPath, ripgrepPath] = process.argv.slice(2);
if (!appPath || !ripgrepPath) {
	console.error("usage: node grep-app-run.mjs <app> <ripgrep>");
	process.exit(2);
}
if (`${realpathSync(tmpdir())}/`.startsWith(`${realpathSync(userInfo().homedir)}/`)) throw new Error("TMPDIR must lie outside the home folder");
const root = realpathSync(mkdtempSync(join(tmpdir(), "pi-grep-app-")));
const modules = resolve(dirname(fileURLToPath(import.meta.url)), "../../../..");
const work = join(root, "work");
const SPARSE_BYTES = 4 * 2 ** 30;
const TEXT_BYTES = 100 * 2 ** 20;
const TREE_FILES = 50_000;
const TREE_FOLDERS = 500;
const CANCEL_LIMIT_MS = 100;
const SEARCH_LIMIT_MS = 120_000;
const CANCEL_AFTER_MS = 400;
const MEMORY_EVERY_MS = 50;
const MEMORY_GROWTH_MAX = 100;
const MEASURED = ["tree", "tree", "sparse", "sparse", "lines", "many"];
const HOSTILE_ROUNDS = 10;
const HOSTILE_FILES = 40;
const QUIT_LIMIT_MS = 1500;
const ESCAPE = "\x1b[27u";
const ABORTED = "Operation aborted";
const TYPED = "typed while it searches";
const HOSTILE = "^(?:[a-z ]{0,900}[a-y ]{0,900}){1,10}[A-Z]{2}$";
const calls = {
	hostile: { pattern: HOSTILE, path: "hostile" },
	manyhostile: { pattern: HOSTILE, path: "manyhostile" },
	tree: { pattern: "needle", path: "tree" },
	treeslow: { pattern: "(\\w+\\s+){3,9}zzz", path: "tree" },
	sparse: { pattern: "needle", path: "sparse/zeros" },
	lines: { pattern: "needle", path: "lines/big.txt" },
	many: { pattern: "ordinary", path: "lines/big.txt" },
};
let failures = 0;
const check = (name, ok, detail) => {
	if (!ok) failures++;
	console.log(`${ok ? "ok  " : "FAIL"} ${name} (${detail})`);
};

function makeFiles() {
	for (const folder of ["tree", "hostile", "manyhostile", "sparse", "lines"]) mkdirSync(join(work, folder), { recursive: true });
	const filesPerFolder = TREE_FILES / TREE_FOLDERS;
	for (let folder = 0; folder < TREE_FOLDERS; folder++) {
		const place = join(work, "tree", `d${folder % 25}`, `e${folder}`);
		mkdirSync(place, { recursive: true });
		for (let file = 0; file < filesPerFolder; file++) {
			const isLast = folder === TREE_FOLDERS - 1 && file === filesPerFolder - 1;
			writeFileSync(join(place, `f${file}.ts`), `export const value${file} = ${folder};\n${"some ordinary text of a source file\n".repeat(20)}${isLast ? "the needle\n" : ""}`);
		}
	}
	const line = `${"a".repeat(5000)}Z\n`;
	writeFileSync(join(work, "hostile/line"), line);
	for (let file = 0; file < HOSTILE_FILES; file++) writeFileSync(join(work, "manyhostile", `line${file}`), line);
	const sparse = openSync(join(work, "sparse/zeros"), "w");
	ftruncateSync(sparse, SPARSE_BYTES);
	writeSync(sparse, "\nthe needle at the end\n", SPARSE_BYTES);
	closeSync(sparse);
	const lines = openSync(join(work, "lines/big.txt"), "w");
	const block = Buffer.from("an ordinary line of a large log file, number 12345\n".repeat(20_000));
	for (let size = 0; size < TEXT_BYTES; size += block.length) writeSync(lines, block);
	writeSync(lines, "the needle at the end\n");
	closeSync(lines);
}

const results = [];
const asked = [];
const textOf = (content) => (typeof content === "string" ? content : (content ?? []).map((part) => part.text ?? "").join(""));
const model = createServer((request, response) => {
	let body = "";
	request.on("data", (data) => { body += data; });
	request.on("end", () => {
		const last = JSON.parse(body).messages.at(-1);
		const text = textOf(last.content);
		const wanted = last.role === "user" ? /call (\w+)/.exec(text)?.[1] : undefined;
		if (last.role === "tool") results.push({ text, at: performance.now() });
		response.writeHead(200, { "content-type": "text/event-stream" });
		const send = (delta, reason = null, usage) => response.write(`data: ${JSON.stringify({ id: "c", object: "chat.completion.chunk", created: 1, model: "mock-a", choices: [{ index: 0, delta, finish_reason: reason }], usage })}\n\n`);
		if (wanted) {
			send({ role: "assistant", tool_calls: [{ index: 0, id: `call_${asked.length}`, type: "function", function: { name: "grep", arguments: JSON.stringify(calls[wanted]) } }] });
			asked.push({ wanted, at: performance.now() });
		} else send({ role: "assistant", content: `answered ${results.length}` });
		send({}, wanted ? "tool_calls" : "stop", { prompt_tokens: 10, completion_tokens: 3, total_tokens: 13 });
		response.end("data: [DONE]\n\n");
	});
});

const MEMORY_PROGRAM = `
import ctypes, sys, time
lib = ctypes.CDLL("/usr/lib/libproc.dylib")
info = (ctypes.c_uint64 * 12)()
while lib.proc_pidinfo(int(sys.argv[1]), 4, ctypes.c_uint64(0), info, 96) > 0:
    print(info[1] // 1048576, flush=True)
    time.sleep(${MEMORY_EVERY_MS / 1000})
`;

function watchMemory(pid) {
	const watch = { now: 0, peak: 0 };
	spawn("/usr/bin/python3", ["-I", "-c", MEMORY_PROGRAM, String(pid)], { stdio: ["ignore", "pipe", "inherit"] }).stdout.on("data", (data) => {
		watch.now = Number(String(data).trim().split("\n").at(-1));
		watch.peak = Math.max(watch.peak, watch.now);
	});
	return watch;
}

function ripgrepMs(name) {
	const { pattern, path } = calls[name];
	const isFolder = name === "tree";
	const args = ["--no-config", "--json", "--line-number", "--color=never", "--hidden", "--", pattern, isFolder ? "." : join(work, path)];
	const begun = performance.now();
	const run = spawnSync(resolve(ripgrepPath), args, { cwd: isFolder ? join(work, path) : work, env: { PATH: "/usr/bin:/bin", HOME: join(root, "home") }, stdio: "ignore" });
	if (run.status !== 0 && run.status !== 1) throw new Error(`ripgrep ended with ${run.status}`);
	return Math.round(performance.now() - begun);
}

try {
	makeFiles();
	await new Promise((done) => model.listen(0, "127.0.0.1", done));
	const [agent, home, temporary] = ["agent", "home", "tmp"].map((name) => join(root, name));
	for (const folder of [agent, home, temporary]) mkdirSync(folder);
	writeFileSync(join(agent, "models.json"), JSON.stringify({ providers: { mock: { baseUrl: `http://127.0.0.1:${model.address().port}/v1`, apiKey: "test", api: "openai-completions", models: [{ id: "mock-a", name: "Mock A", reasoning: false, input: ["text"], contextWindow: 1_000_000, maxTokens: 4096, cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 } }] } } }));
	writeFileSync(join(agent, "settings.json"), JSON.stringify({ defaultProvider: "mock", defaultModel: "mock-a", quietStartup: true, theme: "dark", defaultTools: ["+grep"] }));
	const env = { HOME: home, USER: "test", PATH: "/usr/bin:/bin", TMPDIR: temporary, LANG: "en_US.UTF-8", TERM: "xterm-256color", PI_CODING_AGENT_DIR: agent, PI_OFFLINE: "1", PI_CLAUDE_CLI_COMMAND: "/nonexistent/claude" };
	const screen = new Screen(modules, { command: [resolve(appPath)], cwd: work, root, cols: 110, rows: 40, env });
	const saved = () => readdirSync(join(agent, "sessions"), { recursive: true, withFileTypes: true })
		.filter((entry) => entry.isFile() && entry.name.endsWith(".jsonl"))
		.flatMap((entry) => readFileSync(join(entry.parentPath, entry.name), "utf8").split("\n").filter(Boolean).map((line) => JSON.parse(line).message))
		.filter((message) => message?.role === "toolResult")
		.map((message) => textOf(message.content));
	const ask = async (name) => {
		const before = asked.length;
		screen.send(`call ${name}`);
		await screen.settled();
		screen.send("\r");
		if (!await screen.until(() => asked.length > before, SEARCH_LIMIT_MS)) throw new Error(`the model was not asked for ${name}\n${screen.text()}`);
	};
	const cancel = async (name) => {
		await ask(name);
		await sleep(CANCEL_AFTER_MS);
		const count = saved().length;
		const shown = screen.text().split(ABORTED).length;
		const isRunning = count === asked.length - 1;
		const begun = performance.now();
		screen.send(ESCAPE);
		await screen.until(() => saved().length > count || !isRunning, SEARCH_LIMIT_MS);
		const ms = Math.round(performance.now() - begun);
		const isShown = await screen.until(() => screen.text().split(ABORTED).length > shown || !isRunning, 1000);
		await screen.settled();
		return { ms, isRunning, isShown, answer: saved().at(-1) ?? "" };
	};
	try {
		await screen.first;
		await screen.settled();
		await sleep(500);
		const memory = watchMemory(screen.pid);
		await screen.until(() => memory.now > 0);
		const memoryBefore = memory.now;
		console.log(JSON.stringify({ load: loadavg().map((value) => value.toFixed(1)), memoryBefore }));
		for (const name of ["sparse", "treeslow", ...Array(HOSTILE_ROUNDS).fill("hostile"), "manyhostile", "manyhostile", "manyhostile", "tree"]) {
			const end = await cancel(name);
			check(`Escape stops ${name}`, end.isRunning && end.isShown && end.answer === ABORTED && end.ms <= CANCEL_LIMIT_MS, `${end.ms} ms, was running: ${end.isRunning}, ${JSON.stringify(end.answer.slice(0, 60))}`);
		}
		await ask("treeslow");
		await sleep(CANCEL_AFTER_MS);
		const count = saved().length;
		const times = [];
		for (const letter of TYPED) times.push(...await screen.press([{ data: letter, mark: letter }]));
		const isRunning = count === asked.length - 1 && saved().length === count;
		await screen.shows(TYPED);
		check("keys typed during a search reach the editor", isRunning && screen.text().includes(TYPED), `still searching: ${isRunning}`);
		const shown = times.filter((time) => time !== null).sort((left, right) => left - right);
		console.log(JSON.stringify({ keysTyped: TYPED.length, keysSeen: shown.length, keyToScreenMs: { median: shown[Math.floor(shown.length / 2)]?.toFixed(1), longest: shown.at(-1)?.toFixed(1) } }));
		screen.send(ESCAPE);
		await screen.until(() => saved().length > count, SEARCH_LIMIT_MS);
		await screen.settled();
		for (const [place, name] of MEASURED.entries()) {
			const before = results.length;
			await ask(name);
			memory.peak = memory.now;
			await screen.until(() => results.length > before, SEARCH_LIMIT_MS);
			await screen.settled();
			const answer = results.at(-1);
			console.log(JSON.stringify({ search: name, callToAnswerMs: Math.round(answer.at - asked.at(-1).at), ripgrepMs: [ripgrepMs(name), ripgrepMs(name)], peakMegabytes: memory.peak, answer: answer.text.slice(0, 80) }));
			if (!MEASURED.slice(place + 1).some((later) => calls[later].path === calls[name].path)) rmSync(join(work, calls[name].path), { recursive: true });
			check(`${name} is answered with little memory`, results.length > before && memory.peak < memoryBefore + MEMORY_GROWTH_MAX, `${memory.peak} MB, ${memoryBefore} MB before`);
		}
		await cancel("hostile");
		screen.send("/quit");
		await screen.settled();
		const begun = performance.now();
		screen.send("\r");
		const hasEnded = await screen.until(() => screen.ended !== undefined, SEARCH_LIMIT_MS);
		const quitMs = Math.round(performance.now() - begun);
		check("quitting does not wait for a cancelled search", hasEnded && screen.ended.ended === 0 && screen.ended.restored && quitMs < QUIT_LIMIT_MS, `${quitMs} ms, ${JSON.stringify(screen.ended)}`);
	} finally {
		await screen.close();
	}
	console.log(JSON.stringify({ loadAfter: loadavg().map((value) => value.toFixed(1)) }));
} finally {
	model.closeAllConnections();
	model.close();
	rmSync(root, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
}
console.log(failures ? `${failures} failed` : "all passed");
process.exitCode = failures ? 1 : 0;
