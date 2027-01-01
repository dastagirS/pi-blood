import { readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { ctrl, keys } from "../lab.mjs";
import { contentText } from "../mock.mjs";
import { linesOf } from "../saved-session.mjs";

const limitMs = 6000;
const priced = { models: [{ id: "mock-c", name: "Mock C", cost: { input: 3, output: 15, cacheRead: 0.3, cacheWrite: 3.75 } }] };
const isSummary = (text) => text.includes("<conversation>");

async function answer({ last, text, released }, reply) {
	if (isSummary(text)) {
		await released();
		if (reply.isGone) return;
		if (this.summaryFails) { reply.refuse(400, "no summary today"); return; }
		if (this.isCut) { reply.text("half a sum"); reply.end("length"); return; }
		reply.text("SUMMARY of the branch");
	} else if (last.role === "tool") reply.text("tool-finished");
	else if (text.startsWith("write")) { reply.text("Writing."); reply.call("write", { path: "made.txt", content: "new" }); reply.call("read", { path: "here.txt" }, 1); reply.end("tool_calls"); return; }
	else reply.text(`heard ${text.split(" ").at(-1)}`);
	reply.end();
}

async function asks(t, text, shown = `heard ${text.split(" ").at(-1)}`) {
	await t.session.command(text);
	await t.sees(shown, limitMs);
	await t.settle();
}

async function startsTwo(t) {
	await asks(t, "say one");
	await asks(t, "write a file", "tool-finished");
	await asks(t, "say three");
}

/** Opens the tree and chooses the entry that `words` find. */
async function chooses(t, words) {
	await t.say("/tree");
	await t.press(words, keys.enter);
}

function entries(t) {
	const folder = join(t.session.agent, "sessions");
	const [name] = readdirSync(folder, { recursive: true }).filter((file) => file.endsWith(".jsonl"));
	const lines = linesOf(readFileSync(join(folder, name), "utf8"));
	const places = new Map(lines.map(({ id }, index) => [id, index]));
	return lines.filter(({ type }) => type === "branch_summary").map(({ id, parentId, fromId, timestamp, ...rest }) => ({ ...rest, parent: lines[places.get(parentId)]?.message?.role ?? null, from: lines[places.get(fromId)]?.message?.content?.at(-1)?.text ?? fromId, keys: Object.keys(lines[places.get(id)]), isTimed: !Number.isNaN(Date.parse(timestamp)) }));
}

const asked = (t) => t.mock.requests.filter(({ text }) => isSummary(text)).map(({ body, messages }) => ({ texts: messages.map(({ role, content }) => [role, contentText(content)]), tools: (body.tools ?? []).length, body: Object.fromEntries(Object.entries(body).filter(([name]) => name !== "messages" && name !== "prompt_cache_key")) }));
const sent = (t) => t.mock.requests.at(-1).messages.filter(({ role }) => role !== "system" && role !== "developer").map(({ role, content }) => [role, contentText(content)]);

const summarizes = (words, ...chosen) => async (t) => {
	await startsTwo(t);
	await chooses(t, words);
	t.matchesPi("question");
	await t.press(...chosen);
	await t.sees("Navigated to selected point", limitMs);
	await t.settle();
	t.matchesPi("after");
	t.same("entry", entries(t));
	t.same("asked", asked(t));
	await t.press("\x15");
	await asks(t, "say next");
	t.same("sent", sent(t));
	await t.reopen({ place: t.session.place, args: ["--continue"] });
	t.matchesPi("opened again");
};

const stops = (prepare, shown, act = async () => {}) => async (t) => {
	await startsTwo(t);
	prepare(t);
	await chooses(t, "say one");
	await t.session.screen.shows("Summarize branch?", limitMs);
	t.send(keys.down);
	await t.sees("→ Summarize", limitMs);
	t.send(keys.enter);
	await act(t);
	await t.sees(shown, limitMs);
	await t.settle();
	t.same("after", t.session.snapshot().rows.filter((row) => row.trim()).map((row) => row.replace(/failed: .*400.*/, "failed: 400")));
	t.same("entry", entries(t));
};

export const defaults = { answer, options: { files: { "work/here.txt": "x\n" }, settings: { retry: { enabled: false } } } };
export const tests = {
	"summary of a branch": { run: summarizes("say one", keys.down, keys.enter) },
	"summary to a reply": { run: summarizes("heard one", keys.down, keys.enter) },
	"summary with own instructions": { run: summarizes("heard one", keys.down, keys.down, keys.enter, "Name the files.", keys.enter) },
	"summary with empty instructions": { run: summarizes("heard one", keys.down, keys.down, keys.enter, keys.enter) },
	"no summary": { run: summarizes("heard one", keys.enter) },
	"what a summary costs": { options: { ...priced, settings: { defaultModel: "mock-c", notices: { compactionCosts: true }, retry: { enabled: false } } }, run: summarizes("heard one", keys.down, keys.enter) },
	"going back from the questions": { async run(t) {
		await startsTwo(t);
		await chooses(t, "heard one");
		await t.press(keys.down, keys.down, keys.enter);
		t.matchesPi("instructions");
		await t.press("some words", keys.escape);
		t.matchesPi("question again");
		await t.press(keys.escape);
		t.matchesPi("tree again");
		await t.press(keys.escape);
		t.matchesPi("chat again");
	} },
	"instructions from another editor": { options: { files: { "work/here.txt": "x\n", "bin/fake-editor": "#!/bin/sh\nfor file in \"$@\"; do :; done\ncat \"$file\" > \"$HOME/got\"\n[ -e \"$HOME/broken\" ] && exit 3\nprintf 'Name the files.\\nAnd the tools.\\n' > \"$file\"\n" }, env: { VISUAL: "fake-editor" } }, async run(t) {
		await startsTwo(t);
		await chooses(t, "heard one");
		await t.press(keys.down, keys.down, keys.enter, "old words");
		writeFileSync(join(t.session.home, "broken"), "");
		t.send(ctrl("g"));
		await t.sees("External editor exited with code 3", limitMs);
		await t.settle();
		t.matchesPi("a failed editor");
		rmSync(join(t.session.home, "broken"));
		t.send(ctrl("g"));
		await t.sees("And the tools.", limitMs);
		await t.settle();
		t.matchesPi("edited");
		t.same("given", readFileSync(join(t.session.home, "got"), "utf8"));
		await t.press(keys.enter);
		await t.sees("Navigated to selected point", limitMs);
		t.same("asked", asked(t));
	} },
	"the place itself": { async run(t) { await startsTwo(t); await chooses(t, "heard three"); t.matchesPi("after"); } },
	"a stopped summary": { run: stops((t) => { t.mock.isHeld = true; }, "Branch summarization cancelled", async (t) => { await t.sees("Summarizing branch...", limitMs); t.send(keys.escape); }) },
	"a new session during a summary": { pi: false, async run(t) {
		await startsTwo(t);
		t.mock.isHeld = true;
		await chooses(t, "say one");
		await t.press(keys.down);
		t.send(keys.enter);
		await t.sees("Summarizing branch...", limitMs);
		await t.session.command("/new");
		await t.sees("New session started", limitMs);
		await t.settle();
		t.check("no window is open", t.session.screen.text().includes("Session Tree") ? t.session.screen.text() : "");
		t.mock.isHeld = false;
		await asks(t, "say fresh");
	} },
	"a refused summary": { run: stops((t) => { t.summaryFails = true; }, "Branch summarization failed") },
	"a summary that was cut": { run: stops((t) => { t.isCut = true; }, "the summary is incomplete") },
	"summary of a summary": { async run(t) {
		await startsTwo(t);
		for (const words of ["heard one", "say one"]) {
			await chooses(t, words);
			await t.press(keys.down, keys.enter);
			await t.sees("Navigated to selected point", limitMs);
			await t.settle();
			await t.press("\x15");
			await asks(t, `say after ${words.replace(" ", "")}`);
		}
		t.same("entries", entries(t));
		t.same("asked", asked(t));
		t.matchesPi("screen");
	} },
};
