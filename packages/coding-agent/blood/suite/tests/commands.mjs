import { execFileSync } from "node:child_process";
import { existsSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { ctrl, keys } from "../lab.mjs";
import { contentText } from "../mock.mjs";
import { linesOf, reply as savedReply, sessionText, user } from "../saved-session.mjs";
import { sleep } from "../screen.mjs";

const limitMs = 6000;
const steadyMs = { blood: 100, pi: 400 };
const lookMs = 20;
const clearMs = 550;
const guardMs = 400;
const retryMs = 4000;
const spinner = /[⠋⠙⠹⠸⠼⠴⠦⠧⠇⠏]/;
const heldTool = { command: "echo tool-began; while [ ! -e go ]; do sleep 0.05; done; echo tool-over" };
const countdown = /Retrying \((\d+)\/(\d+)\) in \d+s/g;
const refusal = /Error: (HTTP )?503.*/;
const share = /\d+\.\d%\//;
const cleared = "\x03";
const isUser = (message) => message.role === "user";
const isPrompt = (message) => message.role === "system" || message.role === "developer";

async function answer({ last, text, released, messages }, reply) {
	const asked = contentText(messages.findLast(isUser)?.content);
	if (text.includes("<conversation>") || /summar/i.test(text)) {
		await released();
		reply.text("SUMMARY-DONE");
	} else if (isUser(last) && text.startsWith("hold")) {
		reply.text(text.includes("link") ? "Partial answer with a [linkword](https://example.com/first)" : "Partial answer");
		await released();
		reply.send({ content: " and its end" });
	} else if (isUser(last) && text.startsWith("ask")) {
		reply.text("Partial answer");
		await released();
		reply.call("bash", { command: "echo allowed" });
		reply.end("tool_calls");
		return;
	} else if (isUser(last) && text.startsWith("tool")) {
		reply.text("Using a tool.");
		reply.call("bash", heldTool);
		reply.end("tool_calls");
		return;
	} else if (isUser(last) && text.startsWith("retry") && !this.hasFailed) {
		this.hasFailed = true;
		reply.refuse(503, "overloaded");
		return;
	} else reply.text(last.role === "tool" ? "tool-finished" : `heard ${asked.split(" ").at(-1).slice(0, 40)}`);
	if (!reply.isGone) reply.end();
}

function screenOf(t, options) {
	const shown = t.session.snapshot(options);
	return { ...shown, rows: shown.rows.map((row) => row.replace(countdown, "Retrying ($1/$2) in Ns").replace(refusal, "Error: 503").replace(share, "N%/")) };
}

const isIdle = (t) => !spinner.test(t.session.screen.text());

/** Waits until the screen stays the same but for the spinner and running clocks. */
async function steady(t) {
	let before = "";
	let since = performance.now();
	await t.session.screen.until(() => {
		const now = screenOf(t, { looks: false }).rows.join("\n");
		if (now !== before) { before = now; since = performance.now(); }
		return performance.now() - since >= steadyMs[t.app];
	}, limitMs);
}

async function type(t, text) {
	t.send(text);
	await steady(t);
	t.send(keys.enter);
	await sleep(lookMs);
	await steady(t);
}

async function press(t, ...sent) {
	for (const data of sent) { t.send(data); await sleep(lookMs); await steady(t); }
}

const states = {
	"while replying": async (t) => { t.mock.isHeld = true; await type(t, "hold please"); await t.sees("Partial answer", limitMs); },
	"while running a tool": async (t) => { await type(t, "tool please"); await t.sees("tool-began", limitMs); },
	"while retrying": async (t) => { await type(t, "retry please"); await t.sees("Retrying", limitMs); },
	"while compacting": async (t) => { t.mock.isHeld = true; await type(t, "/compact"); await t.sees("Compacting", limitMs); },
};

function sessionFiles({ agent }) {
	const folder = join(agent, "sessions");
	return existsSync(folder) ? readdirSync(folder, { recursive: true }).filter((name) => name.endsWith(".jsonl")).sort().map((name) => join(folder, name)) : [];
}

function entryKind(entry) {
	const { message } = entry;
	if (!message) return [entry.type, entry.modelId ?? entry.thinkingLevel ?? entry.name ?? entry.summary ?? entry.label ?? ""].join(" ").trim();
	if (message.role === "system") return `system ${Object.keys(message.sections ?? {}).sort().join(",")}`;
	const calls = Array.isArray(message.content) ? message.content.filter((part) => part.type === "toolCall").length : 0;
	return [message.role, contentText(message.content).slice(0, 60).replaceAll("\n", "/"), calls ? `${calls} calls` : "", message.role === "assistant" ? message.stopReason : "", message.role === "assistant" ? message.model : ""].filter(Boolean).join(" | ");
}

function fileProblem(path) {
	const [head, ...entries] = linesOf(readFileSync(path, "utf8"));
	if (head.type !== "session" || !head.id) return "no head";
	const known = new Set();
	const calls = new Set();
	for (const entry of entries) {
		if (known.has(entry.id)) return `${entry.id} is there twice`;
		if (entry.parentId !== null && !known.has(entry.parentId)) return `${entry.id} has no parent`;
		known.add(entry.id);
		const { message } = entry;
		if (message?.role === "assistant") for (const part of message.content) if (part.type === "toolCall") calls.add(part.id);
		if (message?.role === "toolResult" && !calls.has(message.toolCallId)) return `${entry.id} is a result without its call`;
	}
	return "";
}

const isSummary = ({ text }) => /^# Conversation|<conversation>/.test(text);
const sent = (request) => ({ model: request.body.model, ...(isSummary(request) ? {} : { effort: request.body.reasoning_effort ?? null }), messages: request.messages.filter((message) => !isPrompt(message)).map((message) => `${message.role}: ${contentText(message.content).slice(0, 60).replaceAll("\n", "/")}`) });

/** The chat above an open picker whose own rows are not ported yet. */
function chatOf(t) {
	const { rows } = screenOf(t);
	const border = rows.findIndex((row) => /^──/.test(row));
	return rows.slice(0, border).filter((row) => /^ (say|heard|hold|Partial)/.test(row));
}

/** Plays steps in every one of `states`, in one session, then checks that a prompt works, that the files are valid and that the session opens again. */
function busy(state, steps, { options = {}, last } = {}) {
	return { options: { settings: { retry: { baseDelayMs: retryMs } }, ...options }, async run(t) {
		await type(t, "say first");
		await t.sees("heard first", limitMs);
		withOther(t);
		await states[state](t);
		for (const [name, act, { part, looks = false } = {}] of steps) {
			await (typeof act === "function" ? act(t) : press(t, ...act));
			if (part) {
				await t.sees(part, limitMs);
				t.same(name, chatOf(t));
			} else t.same(name, looks ? screenOf(t) : screenOf(t).rows);
		}
		await finish(t, last);
	} };
}

async function finish(t, last = "heard again") {
	t.mock.isHeld = false;
	writeFileSync(join(t.session.work, "go"), "");
	await t.session.screen.until(() => isIdle(t), limitMs);
	await steady(t);
	t.same("later", chatOf(t));
	await press(t, cleared);
	await type(t, "say again");
	await t.sees(last, limitMs);
	await steady(t);
	t.same("requests", t.mock.requests.map(sent));
	const paths = sessionFiles(t.session);
	t.check("every file is valid", paths.map(fileProblem).join(""));
	t.same("files", paths.map((path) => linesOf(readFileSync(path, "utf8")).map(entryKind)));
	const { place } = t.session;
	await t.session.quit();
	const { code, err } = await t.run(["--continue", "-p", "say reopened"], { place });
	t.check("the session opens again", code === 0 ? "" : err);
	t.same("reopened", sent(t.mock.requests.at(-1)));
}

const line = (text, options) => [text, (t) => type(t, text), options];
const key = (name, ...sentKeys) => [name, sentKeys];
const picker = (text, options) => [line(text, options), key(`${text} closed`, keys.escape)];
const looks = { looks: true };
const levelChange = [line("/thinking high"), key("level", keys.enter)];
const modelChange = [line("/model", { part: "Only showing models" }), key("model", "mock-b", keys.enter)];
const unharmed = [...levelChange, line("/copy"), ...picker("/trust"), ...picker("/tree"), line("/reload", looks), ...modelChange];

const functionKeys = { "app.session.new": "f5", "app.session.tree": "f6", "app.session.fork": "f7", "app.session.resume": "f8" };
const bound = { options: { settings: { retry: { baseDelayMs: retryMs } }, files: { "agent/keybindings.json": functionKeys } } };
const shortcuts = [key("ctrl+t", ctrl("t")), key("ctrl+t again", ctrl("t")), key("ctrl+o", ctrl("o")), key("shift+tab", "\x1b[Z"), key("ctrl+p", ctrl("p")), key("shift+tab without thinking", "\x1b[Z"), key("shift+ctrl+p", "\x1b[112;6u"), ["ctrl+l", (t) => press(t, ctrl("l")), { part: "Only showing models" }], key("model", "mock-b", keys.enter)];
const sessionKeys = [key("tree", "\x1b[17~"), key("tree closed", keys.escape), key("fork", "\x1b[18~"), key("fork closed", keys.escape), key("resume", "\x1b[19~"), key("resume closed", keys.escape), key("new", "\x1b[15~")];

/** Suspends the app, looks at the modes of the terminal it left and wakes it again. */
const suspended = ["resumed", async (t) => {
	const { screen } = t.session;
	t.send(ctrl("z"));
	const isStopped = () => t.session.rowsOfTree().some((row) => row.pid === screen.pid) && execFileSync("ps", ["-o", "stat=", "-p", String(screen.pid)], { encoding: "utf8" }).startsWith("T");
	t.check("the app is stopped", (await screen.until(isStopped, limitMs)) ? "" : screen.text());
	await screen.settled();
	t.same("the terminal while suspended", { screen: screen.terminal.buffer.active.type, keyboard: screen.kittyDepth, isCursorHidden: screen.isCursorHidden, modes: [...screen.modes].sort((a, b) => a - b) });
	screen.signal("SIGCONT");
	await screen.until(() => screen.terminal.buffer.active.type === "alternate", limitMs);
	await steady(t);
}];

const quickEditor = `#!/bin/sh\nfor file; do :; done\necho 'edited text' > "$file"\n`;
const recorder = `#!/bin/sh\nfor last; do :; done\necho "$last" >> "$HOME/opened.log"\n`;
const helped = { env: { EDITOR: "quick-editor", VISUAL: "", PI_HYPERLINKS: "1" }, files: { "bin/quick-editor": quickEditor, ...Object.fromEntries(["open", "xdg-open"].map((name) => [`bin/${name}`, recorder])) } };
const isEditorBack = (t) => t.session.screen.until(() => t.session.screen.terminal.buffer.active.type === "alternate" && t.session.screen.text().includes("edited text"), limitMs);

/** Types a command and sends its Enter and more text in one write. */
const typedOn = (name, enter, sign) => [name, async (t) => {
	t.send(name);
	await steady(t);
	t.send(`${enter}next words`);
	await t.sees(sign, limitMs);
	await t.sees("next words", limitMs);
	await steady(t);
}];

function withOther(t) {
	const text = sessionText(t.session.work, [user("other question"), savedReply("other answer")], "other");
	writeFileSync(join(t.session.work, "other.jsonl"), text);
	const [open] = sessionFiles(t.session);
	writeFileSync(join(dirname(open), "2026-01-02T03-04-05-000Z_other.jsonl"), text);
}

const importing = [line("/import other.jsonl"), key("imported", keys.enter)];
const forking = [line("/fork"), key("forked", keys.enter)];
const resuming = [line("/resume"), key("resumed", "other", keys.enter)];
const queue = [line("queued one"), line("queued two")];
const emptied = key("emptied", cleared);
const lineEmptied = key("emptied", "\x15");
const leaving = { "/clone": [line("/clone")], "/resume": resuming, "/new": [line("/new")], "/import": importing, "/fork": forking };

/** Queues a prompt, replaces the session and notes what stands in the editor then. */
function queued(state, names) {
	return { options: { settings: { retry: { baseDelayMs: retryMs } } }, async run(t) {
		await type(t, "say first");
		await t.sees("heard first", limitMs);
		withOther(t);
		for (const name of names) {
			await states[state](t);
			for (const text of ["queued one", "queued two"]) await type(t, text);
			for (const [, act] of leaving[name]) await (typeof act === "function" ? act(t) : press(t, ...act));
			await steady(t);
			const { rows } = screenOf(t);
			const borders = rows.flatMap((row, index) => (/^──/.test(row) ? [index] : []));
			t.same(`${name}: the editor`, rows.slice(borders.at(-2) + 1, borders.at(-1)));
			await press(t, cleared);
			await sleep(clearMs);
		}
		await finish(t);
	} };
}

const again = (state, name) => [name, states[state]];

const fake = join(import.meta.dirname, "../../claude_cli/test/fake-claude.mjs");
const ownModels = `export default function (pi) {
	const stream = async function* (model) {
		const message = { role: "assistant", content: [{ type: "text", text: "" }], api: "own", provider: "own", model: model.id, usage: { input: 1, output: 1, cacheRead: 0, cacheWrite: 0, totalTokens: 2, cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 } }, stopReason: "stop", timestamp: 1 };
		yield { type: "start", partial: message };
		yield { type: "text_start", contentIndex: 0, partial: message };
		message.content[0].text = "PARTIAL";
		yield { type: "text_delta", contentIndex: 0, delta: "PARTIAL", partial: message };
		await new Promise(() => {});
	};
	pi.registerProvider("own", { baseUrl: "http://127.0.0.1:9", apiKey: "k", api: "own", streamSimple: stream, models: [{ id: "own-a", name: "Own A", reasoning: true, input: ["text"], cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 }, contextWindow: 200000, maxTokens: 8000 }] });
}`;

/** A picker, a direct command, a new model and a new session while a model of another kind replies. */
function otherModel(model, settings, files, env = () => ({})) {
	return { pi: false, noScreen: true, options: { settings, files }, async run(t) {
		const place = t.place();
		Object.assign(place.env, env(place));
		t.session = await t.open({ place, waits: false });
		await t.session.screen.first;
		await steady(t);
		if (!t.session.screen.text().includes(model)) {
			await t.sees("(mock)", limitMs);
			await type(t, `/model own/${model}`);
			await press(t, keys.enter);
			await t.sees(`Model: ${model}`, limitMs);
		}
		await type(t, "hang");
		await t.sees("PARTIAL", limitMs);
		await type(t, "/thinking");
		await t.sees("Thinking Level", limitMs);
		await press(t, keys.escape);
		await t.sees("Working", limitMs);
		await type(t, "/name My session");
		await t.sees("Session name set: My session", limitMs);
		await type(t, "/model mock/mock-b");
		await press(t, keys.enter);
		await t.sees("Model: mock-b", limitMs);
		t.check("the reply goes on", t.session.screen.text().includes("Working") ? "" : t.session.screen.text());
		await type(t, "/new");
		await t.sees("New session started", limitMs);
		await type(t, "say next");
		await t.sees("heard next", limitMs);
		const files = sessionFiles(t.session);
		t.check("every file is valid", files.map(fileProblem).join(""));
		const kinds = files.map((path) => linesOf(readFileSync(path, "utf8")).map(entryKind).join("\n"));
		t.check("the stopped reply names its own model", kinds.some((text) => new RegExp(`PARTIAL \\| aborted \\| ${model}`).test(text)) ? "" : kinds.join("\n\n"));
		t.check("the new session has the new model", kinds.some((text) => text.includes("heard next | stop | mock-b")) ? "" : kinds.join("\n\n"));
	} };
}

export const defaults = { answer };
export const tests = {
	"while replying: pickers of settings": busy("while replying", [...picker("/settings", { part: "Auto-compact" }), ...picker("/scoped-models", { part: "Model Configuration" }), ...picker("/thinking", looks), ...picker("/trust", looks), ...picker("/login", looks), ...picker("/bug", { part: "Report a bug" })]),
	"while replying: pickers of sessions": busy("while replying", [...picker("/fork", looks), ...picker("/tree", looks), ...picker("/resume", looks), line("/import other.jsonl", looks), key("/import refused", keys.escape)]),
	"while replying: a name, a copy and a refused reload": busy("while replying", [line("/copy", looks), line("/name"), line("/name My session", looks), line("/logout"), line("/reload", looks)]),
	"while replying: long texts": busy("while replying", [line("/session", { part: "Session Info" }), line("/changelog", { part: "Fixed fullscreen losing the scroll position" }), line("/hotkeys", { part: "Run bash command" })]),
	"while replying: another level and model": busy("while replying", [...levelChange, ...modelChange, line("/model mock/mock-a"), key("model by name", keys.enter)]),
	"while running a tool: commands beside it": busy("while running a tool", unharmed),
	"while retrying: commands beside it": busy("while retrying", modelChange),
	"while compacting: commands beside it": busy("while compacting", unharmed),
	"while replying: another session": busy("while replying", [...forking, emptied, again("while replying", "second reply"), ...importing, again("while replying", "third reply"), line("/new"), again("while replying", "fourth reply"), ...resuming]),
	"while replying: a copy": busy("while replying", [line("/clone")]),
	"while replying: a compaction": busy("while replying", [...queue, line("/compact"), ["released", async (t) => { t.mock.isHeld = false; await t.session.screen.until(() => isIdle(t) && t.session.screen.text().includes("[compaction]"), limitMs); await steady(t); }]], { last: "heard two" }),
	"while running a tool: a copy": busy("while running a tool", [line("/clone")]),
	"while running a tool: a compaction": busy("while running a tool", [line("/compact")]),
	"while running a tool: another session": busy("while running a tool", [...forking, emptied, again("while running a tool", "second tool"), ...resuming, again("while running a tool", "third tool"), ...importing, again("while running a tool", "fourth tool"), line("/new")]),
	"while retrying: another session": busy("while retrying", [line("/reload"), line("/new")]),
	"while compacting: another session": busy("while compacting", [line("/clone"), again("while compacting", "second compaction"), ...importing, again("while compacting", "third compaction"), line("/new")]),
	"while compacting: another compaction and place": busy("while compacting", [line("/tree"), ["refused", async (t) => { await press(t, "say first", keys.enter); if (t.app === "pi") await press(t, keys.enter); }], line("/compact")]),
	"while replying: queued prompts and a copy": queued("while replying", ["/clone", "/resume", "/new"]),
	"while replying: queued prompts and an import": queued("while replying", ["/fork", "/import"]),
	"while compacting: queued prompts and a copy": queued("while compacting", ["/clone", "/fork"]),
	"while compacting: queued prompts and an import": queued("while compacting", ["/resume", "/import", "/new"]),
	"while compacting: queued prompts and another compaction": { async run(t) {
		await type(t, "say first");
		await t.sees("heard first", limitMs);
		await states["while compacting"](t);
		for (const text of ["queued one", "queued two", "/compact"]) await type(t, text);
		await t.sees("Compaction cancelled", limitMs);
		t.mock.isHeld = false;
		await t.session.screen.until(() => isIdle(t) && t.session.screen.text().includes("heard two"), limitMs);
		await steady(t);
		const [path] = sessionFiles(t.session);
		t.check("the file is valid", fileProblem(path));
		t.same("file", linesOf(readFileSync(path, "utf8")).map(entryKind));
		const { place } = t.session;
		await t.session.quit();
		const { code, err } = await t.runPi(["--continue", "-p", "say reopened"], { place });
		t.check("pi opens it", code === 0 ? "" : err);
	} },
	...Object.fromEntries(["while replying", "while running a tool", "while compacting"].flatMap((state) => [
		[`${state}: shortcuts`, busy(state, shortcuts, bound)],
		[`${state}: shortcuts of sessions and suspending`, busy(state, [suspended, ...sessionKeys], bound)],
	])),
	"while replying: more text in one write after a new model and a compaction": busy("while replying", [typedOn("/model mock-b", "\r\r", "Model: mock-b"), lineEmptied, typedOn("/compact", "\r", "Compacting")]),
	"while replying: more text in one write after a new session": busy("while replying", [typedOn("/new", "\r", "New session started")]),
	"while replying: the external editor, a picker and a new session": busy("while replying", [
		line("/thinking"), key("ctrl+g in the picker", ctrl("g")), key("closed", keys.escape),
		["ctrl+g", async (t) => { t.send(ctrl("g")); t.check("the editor comes back", (await isEditorBack(t)) ? "" : t.session.screen.text()); await steady(t); }],
		lineEmptied, line("/new"),
	], { options: helped }),
	"while replying: a link beside a picker": { options: helped, async run(t) {
		t.mock.isHeld = true;
		await type(t, "hold the link");
		await t.sees("linkword", limitMs);
		await type(t, "/thinking");
		await t.sees("Thinking Level", limitMs);
		const lines = t.session.screen.lines();
		const row = lines.findIndex((text) => text.includes("linkword"));
		const column = lines[row].indexOf("linkword") + 2;
		t.send(`\x1b[<0;${column};${row + 1}M\x1b[<0;${column};${row + 1}m`);
		const log = join(t.session.home, "opened.log");
		await t.session.screen.until(() => existsSync(log), limitMs);
		await steady(t);
		t.same("opened", existsSync(log) ? readFileSync(log, "utf8") : "nothing");
		t.same("the picker stays", screenOf(t).rows);
		await press(t, keys.escape);
		t.check("the reply goes on", isIdle(t) ? t.session.screen.text() : "");
	} },
	"while replying: a text of the clipboard": { pi: false, async run(t) {
		await states["while replying"](t);
		writeFileSync(join(t.session.home, "clipboard"), "clip words");
		t.send(ctrl("v"));
		await t.sees("clip words", limitMs);
		t.check("the reply goes on", isIdle(t) ? t.session.screen.text() : "");
	} },
	"a question waits for an open picker": { pi: false, options: { approves: false }, async run(t) {
		t.mock.isHeld = true;
		await type(t, "ask please");
		await type(t, "/thinking");
		await t.sees("Thinking Level", limitMs);
		t.mock.isHeld = false;
		await t.session.screen.until(() => t.session.screen.text().includes("echo allowed"), limitMs);
		await press(t, "y");
		t.check("the picker got the key", /^> y/m.test(t.session.screen.text()) ? "" : t.session.screen.text());
		t.check("the question is not there yet", t.session.screen.text().includes("Allow bash?") ? "it is" : "");
		await press(t, keys.escape);
		await t.sees("Allow bash?", limitMs);
		await sleep(guardMs);
		await press(t, "y");
		await t.sees("tool-finished", limitMs);
	} },
	"with a Claude model": otherModel("claude-haiku-4-5", { defaultProvider: "pi-claude-cli", defaultModel: "claude-haiku-4-5", retry: { enabled: false } }, { "fake/start-delay": "0" }, ({ home }) => ({ PI_CLAUDE_CLI_COMMAND: fake, FAKE_CLAUDE_DIR: join(home, "fake") })),
	"with a model of an extension": otherModel("own-a", { retry: { enabled: false } }, { "agent/extensions/own.js": ownModels }),
};
