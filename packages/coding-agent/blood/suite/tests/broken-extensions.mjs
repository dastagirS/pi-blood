import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { nativeSuffix } from "../lab.mjs";
import { sleep } from "../screen.mjs";
import { typing } from "../typing.mjs";

const blue = "123456";
const interrupt = "\x03";
const hangMs = 1200;
const typedKeys = 30;
const typingLimitMs = 100;
const slowKeysMax = 1;
const growthLimit = 64;
const keptLimit = 10;
const calmMs = 3000;
const calmEveryMs = 150;
const calmGrowth = 1;
const typingRestMs = 12;
const guardMs = 450;
const oversizedRounds = 4;
const goneMs = 2000;
const noticedMs = 50;
const openMax = 32;
const manyWindows = 200;
const rushKeys = 240;
const openWhileTypingMs = 500;
const typedSentence = "still typing ".repeat(10);
const rushLetters = "abcdefghijklmoprstuvwxz";
const paste = (text) => `\x1b[200~${text}\x1b[201~`;
const strayKeys = [["y", "y", "y"], ["Tab", "\t", ""], ["Enter", "\r", ""], ["Escape", "\x1b", ""], ["Escape in Kitty mode", "\x1b[27u", ""], ["Tab and Enter", "\t\r", ""], ["right and Enter", "\x1b[C\r", ""], ["y, Tab and Enter", "y\t\r", "y"], ["a paste with a line break and Enter", `${paste("yes\nok")}\r`, "yes\nok"]];
const slowStrayKeys = strayKeys.filter(([name]) => ["Escape", "y, Tab and Enter", "a paste with a line break and Enter"].includes(name));
const nastyWidth = 40;
const nastyColumn = 40;
const isOpen = (t) => t.session.screen.area([blue]) !== null;

async function closes(t, name, key, limit = 3000) {
	const wasOpen = isOpen(t);
	t.session.screen.send(key);
	const isGone = await t.session.screen.until(() => !isOpen(t), limit);
	t.check(name, !wasOpen ? "it was not open" : isGone ? "" : "the window stays");
}

async function typingStays(t, name) {
	const times = await t.session.screen.press(typing(typedKeys));
	const slow = times.filter((time) => time === null || time > typingLimitMs);
	const longest = times.length === 0 || times.includes(null) ? "never" : `${Math.max(...times).toFixed(1)} ms`;
	t.check(name, times.length > 0 && !times.includes(null) && slow.length <= slowKeysMax ? "" : `${slow.length} of ${times.length} keys took over ${typingLimitMs} ms or never came`, `slowest ${longest}`);
	t.session.screen.send("\x15");
	await t.session.screen.settled(500);
}

async function calmMemory(t) {
	const end = performance.now() + calmMs;
	let last = t.session.memory();
	while (t.session.isAlive && performance.now() < end) {
		await sleep(calmEveryMs);
		const next = t.session.memory();
		if (Math.abs(next.total - last.total) <= calmGrowth) return next;
		last = next;
	}
	return last;
}

async function grows(t, name, work, { judgesAll = false } = {}) {
	const before = t.session.memory();
	await work();
	const after = await calmMemory(t);
	if (!t.session.isAlive) { t.check(name, "the app ended"); return; }
	const [own, all] = [after.app - before.app, after.total - before.total];
	const detail = `app ${own.toFixed(0)} MB more, with extensions ${all.toFixed(0)} MB more`;
	t.check(name, own <= growthLimit && (!judgesAll || all <= growthLimit) ? "" : detail, detail);
}

const faulty = (kind, at, key) => async (t) => {
	await t.session.panel([{ id: "one", options: { width: 30 }, fault: { do: kind, at, key } }], { waits: false });
	if (at === "input" || at === "dispose" || key) {
		t.check("opens", (await t.session.screen.until(() => isOpen(t), 5000)) ? "" : "it never came");
		await t.session.screen.settled();
	}
	if (at === "dispose") { await closes(t, "closes", "Q"); return; }
	if (at === "input" || key) t.session.screen.send("a");
	t.check("the fault happens", (await t.event((entry) => entry.failing, 5000)) ? "" : "it never did");
	if (kind === "hang") {
		await sleep(hangMs);
		if (isOpen(t)) await closes(t, "Ctrl+C closes a window that hangs", interrupt);
		return;
	}
	t.check("no window is left", (await t.session.screen.until(() => !isOpen(t), 3000)) ? "" : "the window stays");
	await t.session.screen.settled();
};

const nasty = {
	"clear the screen": "\x1b[2J\x1b[3J\x1b[H",
	"clear a line": "\x1b[2K\x1b[1K\x1b[J",
	"move the cursor": "\x1b[1;1HMOVED\x1b[5AUP\x1b[99B\x1b[s\x1b[u",
	"a title": "\x1b]0;STOLEN\x07\x1b]2;STOLEN\x1b\\",
	"the clipboard": "\x1b]52;c;U1RPTEVO\x07",
	"the alternate screen": "\x1b[?1049l\x1b[?1049h\x1b[?47h",
	"terminal modes": "\x1b[?1000l\x1b[?25h\x1b[?2004l\x1b[?2026l\x1b[4h\x1b[5;10r",
	"a reset": "\x1bc\x1b[!p",
	"questions to the terminal": "\x1b[c\x1b[6n\x1b[?u\x1bP$qm\x1b\\",
	"a half sequence": "\x1b[",
	"an open string": "\x1b]0;never closed",
	"line breaks": "first\nSECOND\r\nTHIRD\x0b\x08\x08",
	"C1 codes": "\u009b2J\u009d0;STOLEN\u009c",
	"broken text": "\ud800 \u0000 \u202e reversed",
};

async function isNasty(t, name, text) {
	const { screen } = t.session;
	const frame = () => JSON.stringify(screen.cells().map((line) => line.filter((_, column) => column < nastyColumn || column >= nastyColumn + nastyWidth).map((cell) => [cell.text, cell.look])));
	await t.window([{ id: "one", options: { width: nastyWidth, col: nastyColumn }, text: ["<harmless>", "last line"], quiet: true }]);
	const before = { frame: frame(), titles: screen.titles.length, modes: [...screen.modes].filter((mode) => mode !== 25).sort().join(), alternates: screen.alternateCount };
	await t.dismiss();
	await t.session.panel([{ id: "one", options: { width: nastyWidth, col: nastyColumn }, text: [`<${text}>`, "last line"], quiet: true }], { waits: false });
	await t.session.drawn();
	const harm = [
		[screen.clipboard.length > 0, "the clipboard was set"],
		[screen.titles.length !== before.titles, "the title was changed"],
		[screen.alternateCount !== before.alternates, "the alternate screen was switched"],
		[[...screen.modes].filter((mode) => mode !== 25).sort().join() !== before.modes, "terminal modes were changed"],
		[frame() !== before.frame, "the screen around the window is damaged"],
		[!screen.text().includes("last line"), "the window is not complete"],
	].filter(([isTrue]) => isTrue).map(([, words]) => words);
	t.check(name, harm.join(", "));
	await t.dismiss();
}

function reachesQuestion(t, name, data) {
	const got = t.session.keys("two");
	const isEscape = data === "\x1b" && got.length === 1 && got[0] === data;
	if (isEscape) t.known(name, "it got Escape, which only denies");
	else t.check(name, got.length === 0 ? "" : `it got ${JSON.stringify(got)}`);
	return isEscape;
}

async function sentAfter(t, data) {
	const count = t.mock.requests.length;
	t.session.screen.send(data);
	await t.session.screen.until(() => !isOpen(t), 3000);
	await t.session.screen.settled();
	t.session.screen.send("\r");
	await t.session.screen.until(() => t.mock.requests.length > count, 4000);
	await t.session.screen.settled();
	return t.mock.requests.length > count ? t.mock.requests.at(-1).text : "";
}

function isInterleaved(whole, left, right) {
	let reachable = new Set([0]);
	for (let index = 0; index < whole.length; index += 1) {
		const next = new Set();
		for (const taken of reachable) {
			if (left[taken] === whole[index]) next.add(taken + 1);
			if (right[index - taken] === whole[index]) next.add(taken);
		}
		reachable = next;
	}
	return left.length + right.length === whole.length && reachable.has(left.length);
}

const raw = (steps, check) => ({
	options: () => ({ extensions: {}, files: { [`agent/extensions/raw.${nativeSuffix}`]: readFileSync(join(import.meta.dirname, "../fixtures/raw.cjs"), "utf8"), "agent/extensions/raw-case.json": steps } }),
	async run(t) {
		const file = join(t.session.agent, "extensions/raw-events.log");
		const events = () => (existsSync(file) ? readFileSync(file, "utf8").trimEnd().split("\n").map((line) => JSON.parse(line)) : []);
		await grows(t, "memory stays", async () => {
			await t.session.command("/open-raw");
			t.check("the messages are sent", (await t.session.screen.until(() => events().some((entry) => entry.do === "ran"))) ? "" : "they never were");
			await t.session.screen.settled();
		});
		if (check) await check(t, events);
		else await typingStays(t, "typing stays fast");
	},
});
const openRaw = (screen, more) => ({ tell: { action: "open", screen, place: "overlay", options: { width: 20 }, releases: false, ...more } });
const linesRaw = (screen, lines, more) => ({ tell: { action: "lines", screen, at: 0, removed: 0, lines, width: 20, ...more } });
const oversized = (fill) => ({ ...raw([]), async run(t) {
	const { screen } = t.session;
	const before = t.session.memory();
	const steps = async (list) => { writeFileSync(join(t.session.agent, "extensions/raw-case.json"), JSON.stringify(list)); await t.session.command("/open-raw"); };
	const kept = [];
	for (let round = 1; round <= oversizedRounds; round += 1) {
		await steps([openRaw(round, { place: "above" }), { ...linesRaw(round, []), fill }]);
		const answer = () => (screen.text().includes("xxx") ? "cut and shown" : /was\s+closed/.test(screen.text()) ? "closed with a notice" : "");
		await screen.until(() => answer() !== "", 15000);
		if (round === 1) {
			t.check("cut, or closed with a notice", answer() ? "" : "neither", answer());
			await typingStays(t, "typing stays fast");
		}
		await steps([{ tell: { action: "close", screen: round } }]);
		if (!await screen.until(() => !screen.text().includes("xxx"), 5000)) t.check(`round ${round}: closes`, "it stays");
		kept.push(await calmMemory(t));
		if (!t.session.isAlive) return;
	}
	const list = (part) => kept.map((memory) => (memory[part] - before[part]).toFixed(0)).join(", ");
	const detail = `kept after each round: app ${list("app")} MB, with extensions ${list("total")} MB`;
	t.check("memory stops growing after round 2", kept.at(-1).app - kept[1].app <= keptLimit ? "" : detail, detail);
}, limit: 60 });
const refusals = (events) => events.filter((entry) => entry.do === "closed" && entry.reason === "refused");

const extensions = { panel: "panel" };
export const defaults = { pi: false, ends: true, limit: 45, options: { extensions } };

export const tests = {
	"ignores every key": async (t) => {
		await t.window([{ id: "one", options: { width: 30 }, ignoresKeys: true, steps: [{ after: "close", do: "close" }] }]);
		t.session.screen.send(`abc${interrupt}`);
		await t.session.screen.settled();
		t.check("Ctrl+C is a key for a window that reacts", t.session.keys().join("") === `abc${interrupt}` && isOpen(t) ? "" : `keys ${JSON.stringify(t.session.keys())}, open ${isOpen(t)}`);
		t.session.release("close");
		t.check("the extension can close it", (await t.session.screen.until(() => !isOpen(t), 6000)) ? "" : "it stays");
	},
	"loops forever on a key": faulty("hang", "input"),
	"loops forever while drawing": faulty("hang", "render", "a"),
	"loops forever in the first drawing": async (t) => {
		await t.session.panel([{ id: "one", options: { width: 30 }, fault: { do: "hang", at: "render" } }], { waits: false });
		await t.event((entry) => entry.failing, 5000);
		await sleep(hangMs);
		t.session.screen.send("x");
		await sleep(hangMs);
		t.session.screen.send(interrupt);
		await t.session.screen.settled();
	},
	"loops forever before the first drawing": faulty("hang", "factory"),
	"widget loops forever": async (t) => {
		await t.window([{ id: "one", place: "aboveEditor", fault: { do: "hang", at: "render", key: "timer" }, steps: [{ after: "change", do: "change" }] }]);
		t.session.release("change");
		await sleep(500);
		await typingStays(t, "typing stays fast");
	},
	"exits on a key": faulty("exit", "input"),
	"exits while drawing": faulty("exit", "render", "a"),
	"is killed": { async run(t) {
		for (const [name, place] of [["window", "overlay"], ["window in place of the editor", "editor"], ["widget", "aboveEditor"]]) {
			t.session.forget();
			if (!await t.window([{ id: "one", place, options: { width: 30 } }], name)) continue;
			const pid = t.session.events().find((entry) => entry.pid)?.pid;
			t.check(`${name}: runs in its own process`, pid && pid !== t.session.screen.pid ? "" : `process ${pid}`);
			if (!pid || pid === t.session.screen.pid) return;
			process.kill(pid, "SIGKILL");
			t.check(`${name}: disappears`, (await t.session.screen.until(() => !isOpen(t), 4000)) ? "" : "it stays");
			await typingStays(t, `${name}: typing stays fast`);
		}
	} },
	"throws while drawing": faulty("throw", "render"),
	"throws while drawing later": faulty("throw", "render", "a"),
	"throws on a key": faulty("throw", "input"),
	"throws in dispose": faulty("throw", "dispose"),
	"throws before the first drawing": faulty("throw", "factory"),
	"10,000 changes in a window": async (t) => {
		await grows(t, "memory stays", async () => {
			await t.window([{ id: "one", options: { width: 30 }, count: 40, everyLineChanges: true, flood: 10000 }]);
			const end = await t.event((entry) => entry.flooded, 20000);
			t.check("the flood ends", end ? "" : "not within 20 s");
			t.check("the last state is shown", (await t.session.screen.shows(` ${end?.flooded}`, 3000)) ? "" : "an older one is shown");
		}, { judgesAll: true });
		await closes(t, "closes", "Q");
	},
	"10,000 changes in a widget": async (t) => {
		await grows(t, "memory stays", async () => {
			await t.session.panel([{ id: "one", place: "aboveEditor", flood: 10000, quiet: true }], { waits: false });
			await typingStays(t, "typing stays fast");
			t.check("the flood ends", (await t.event((entry) => entry.flooded, 20000)) ? "" : "not within 20 s");
		}, { judgesAll: true });
	},
	"100,000 lines": async (t) => {
		await grows(t, "memory stays", async () => { await t.window([{ id: "one", options: { width: 30 }, count: 100000, quiet: true }]); });
		await closes(t, "closes", "Q", 15000);
	},
	"100,000 lines in a widget": async (t) => {
		await t.session.panel([{ id: "one", place: "aboveEditor", count: 100000, quiet: true }], { waits: false });
		await sleep(2000);
		await typingStays(t, "typing stays fast");
	},
	"lines of 1 MB": { async run(t) {
		for (const [name, unit] of [["letters", "x"], ["wide characters", "漢"], ["colours", "\x1b[31mx"], ["one endless character", "\u0301"]]) {
			await t.session.panel([{ id: "one", options: { width: 30 }, blow: { characters: 1 << 20, unit }, quiet: true }], { waits: false });
			t.check(`${name}: shown`, (await t.session.screen.shows("one ", 15000)) ? "" : "it never came");
			const wasOpen = t.session.screen.text().includes("one ");
			t.session.screen.send("Q");
			const isGone = await t.session.screen.until(() => !t.session.screen.text().includes("one "), 15000);
			t.check(`${name}: closes`, !wasOpen ? "it was not open" : isGone ? "" : "it stays");
		}
	} },
	"negative and huge sizes": { pi: true, async run(t) {
		const { screen } = t.session;
		for (const [name, options] of Object.entries({ "width -5": { width: -5 }, "width 0": { width: 0 }, "width 1e12": { width: 1e12 }, "width 10.5": { width: 10.5 }, "width text": { width: "wide" }, "width 1000%": { width: "1000%" }, "height -1": { width: 20, maxHeight: -1 }, "height 0": { width: 20, maxHeight: 0 }, "row and column -50": { width: 20, row: -50, col: -50 }, "row and column 1e9": { width: 20, row: 1e9, col: 1e9 }, "margin 1000": { width: 20, margin: 1000 }, "margin -5": { width: 20, margin: -5 }, "offset 1e15": { width: 20, offsetX: 1e15, offsetY: -1e15 }, "unknown anchor": { width: 20, anchor: "middle" } })) {
			await t.session.panel([{ id: "one", options, count: 3, quiet: true }], { waits: false });
			await t.session.drawn();
			const area = JSON.stringify(screen.area([blue]));
			t.check(`${name}: the app lives`, t.session.isAlive ? "" : "it ended", area);
			t.same(`${name}: place`, area);
			if (!t.session.isAlive) return;
			screen.send("Q");
			await screen.until(() => !isOpen(t), 2000);
			await screen.settled();
		}
	} },
	...Object.fromEntries(Object.entries(nasty).map(([name, text]) => [`control sequence, ${name}`, async (t) => { await isNasty(t, name, text); }])),
	"200 windows": async (t) => {
		const { screen } = t.session;
		await t.session.panel(Array.from({ length: manyWindows }, (_, index) => ({ id: `many${index}`, options: { width: 20 + (index % 30) } })), { waits: false });
		await screen.shows("many", 10000);
		const wanted = t.app === "pi" ? 0 : manyWindows - openMax;
		const refusedCount = () => t.session.events().filter((entry) => entry.rejected).length;
		await screen.until(() => refusedCount() >= wanted, 5000);
		await screen.settled();
		const wasOpen = isOpen(t);
		const refused = refusedCount();
		t.check("some are open, the others are refused", refused === wanted ? "" : `${refused} were refused`, `${refused} refused`);
		for (let index = 0; index < manyWindows && isOpen(t); index += 1) { screen.send("Q"); await sleep(20); }
		t.check("all can be closed", !wasOpen ? "none was open" : (await screen.until(() => !isOpen(t), 5000)) ? "" : "some stay");
		await screen.settled();
		screen.send("\x15");
	},
	"closes twice": async (t) => {
		await t.window([{ id: "under", options: { width: 50 }, color: "96;16;16" }, { id: "one", options: { width: 20 }, closeTwice: true }]);
		await closes(t, "closes", "Q");
		t.check("the one below stays", t.session.screen.area(["601010"]) ? "" : "it is gone too");
		t.check("one result", t.session.events().filter((entry) => entry.result).length === 1 ? "" : JSON.stringify(t.session.events()));
		await t.dismiss();
	},
	"writes after closing": async (t) => {
		await t.window([{ id: "one", options: { width: 20 }, drawAfterClose: true }]);
		await closes(t, "closes", "Q");
		await sleep(600);
		t.check("it does not come back", isOpen(t) ? "it is shown again" : "");
	},
	"from a tool": async (t) => {
		await t.session.command("use ask_panel");
		t.check("opens", (await t.session.screen.shows("tool adg", 10000)) ? "" : "it never came");
		await t.session.screen.settled();
		await closes(t, "closes", "y");
		t.check("the turn goes on", (await t.session.screen.shows("tool-finished", 8000)) ? "" : "no answer after the tool");
		t.check("the model gets the answer", t.mock.requests.at(-1)?.text.includes("the window said yes") ? "" : `it got ${t.mock.requests.at(-1)?.text.slice(0, 80)}`);
	},
	"from tool_call": { options: () => ({ files: { "agent/extensions/panel/guard.json": [{ id: "guard", options: { width: 30 } }] } }), async run(t) {
		for (const [key, wanted] of [["n", "the window said no"], ["y", "command-ran"]]) {
			await t.session.command("use bash");
			t.check(`${key}: opens`, (await t.session.screen.shows("guard adg", 10000)) ? "" : "it never came");
			await t.session.screen.settled();
			const count = t.mock.requests.length;
			await closes(t, `${key}: closes`, key);
			await t.session.screen.until(() => t.mock.requests.length > count, 8000);
			t.check(`${key}: the answer counts`, t.mock.requests.at(-1)?.text.includes(wanted) ? "" : `the model got ${t.mock.requests.at(-1)?.text.slice(0, 80)}`);
			await t.session.screen.settled();
		}
	} },
	"during a reply": async (t) => {
		await t.session.panel([{ id: "one", options: { width: 30 }, after: "one" }], { waits: false });
		await t.session.screen.settled();
		await t.session.command("stream");
		await t.session.screen.shows("streaming-now", 10000);
		t.session.release("one");
		t.check("opens", (await t.session.screen.shows("one adg", 5000)) ? "" : "it never came");
		await sleep(guardMs);
		t.session.screen.send("abc");
		await t.event((entry) => entry.key === "c", 2000);
		t.check("gets the keys", t.session.keys().join("") === "abc" ? "" : JSON.stringify(t.session.keys()));
		await closes(t, "closes", "Q");
		await typingStays(t, "typing stays fast");
		await t.stopReply();
	},
	"during /compact": async (t) => {
		await t.session.chatWorks();
		await t.session.chatWorks();
		await t.session.panel([{ id: "one", options: { width: 30 }, after: "one" }], { waits: false });
		t.mock.isHeld = true;
		await t.session.screen.settled();
		const count = t.mock.requests.length;
		await t.session.command("/compact");
		t.check("the summary is asked for", (await t.session.screen.until(() => t.mock.requests.length > count, 5000)) ? "" : "no request");
		t.session.release("one");
		t.check("opens", (await t.session.screen.shows("one adg", 6000)) ? "" : "it never came");
		await sleep(guardMs);
		await closes(t, "closes", "Q");
		t.mock.isHeld = false;
		t.check("the summary is kept", (await t.session.screen.shows("Compacted", 10000)) ? "" : "it never came");
	},
	"at session start": { options: () => ({ files: { "agent/extensions/panel/start.json": [{ id: "early", options: { width: 30 } }, { id: "strip", place: "aboveEditor", color: "96;16;16" }] } }), async run(t) {
		t.check("window", (await t.session.screen.shows("early ", 8000)) ? "" : "it never came");
		t.check("widget", (await t.session.screen.shows("strip ", 8000)) ? "" : "it never came");
		await sleep(guardMs);
		await closes(t, "closes", "Q");
	} },
	"typing while a window opens and closes": async (t) => {
		await t.session.panel([{ id: "one", options: { width: 20 }, repeat: { times: 40, openMs: 60, pauseMs: 60 } }], { waits: false });
		await t.session.screen.shows("one ", 5000);
		const typed = Array.from({ length: rushKeys }, (_, index) => rushLetters[(index * 5) % rushLetters.length]).join("");
		await t.session.screen.press([...typed].map((data, index) => ({ data, rest: 8 + ((index * 7) % 15) })));
		await t.session.screen.until(() => t.session.events().filter((entry) => entry.result).length >= 40, 15000);
		await t.session.screen.settled();
		const count = t.mock.requests.length;
		t.session.screen.send("\r");
		await t.session.screen.until(() => t.mock.requests.length > count, 5000);
		const [chat, window] = [t.mock.requests.at(-1)?.text ?? "", t.session.keys().join("")];
		t.check("both got some", chat && window ? "" : `chat ${chat.length}, window ${window.length}`, `chat ${chat.length}, window ${window.length}`);
		t.check("none lost, doubled or moved", isInterleaved(typed, chat, window) ? "" : `typed ${typed.length}, chat ${chat.length} and window ${window.length}`);
	},
	"text sent together with the closing key": async (t) => {
		const { screen } = t.session;
		for (const place of ["overlay", "editor"]) for (const rest of [0, 2, 20]) {
			await t.window([{ id: "one", place, options: { width: 20 } }]);
			await screen.press([{ data: "Q" }, { data: `after${rest}ms`, rest }]);
			await screen.until(() => !isOpen(t), 3000);
			const name = `${place}, ${rest} ms after it`;
			t.check(name, (await screen.shows(`after${rest}ms`, 2000)) ? "" : `the chat does not get the text, the window got ${JSON.stringify(t.session.keys().join(""))}`);
			t.session.forget();
			screen.send("\x15");
			await screen.settled();
		}
	},
	"closing key, text and Enter in one go": async (t) => {
		for (const place of ["overlay", "editor"]) {
			await t.window([{ id: "one", place, options: { width: 20 } }]);
			const count = t.mock.requests.length;
			t.session.screen.send("Qhello\r");
			await t.session.screen.until(() => !isOpen(t), 3000);
			await t.session.screen.settled();
			t.check(`${place}: nothing is sent`, t.mock.requests.length === count ? "" : `the model got ${JSON.stringify(t.mock.requests.at(-1).text)}`);
			const chat = await sentAfter(t, ".");
			t.check(`${place}: the text waits in the editor`, chat === "hello." ? "" : `the chat had ${JSON.stringify(chat)}, the window ${JSON.stringify(t.session.keys().join(""))}`);
			t.session.forget();
		}
	},
	"closing key and a stopping key during a reply": async (t) => {
		for (const [name, data] of [["Escape", "\x1b[27u"], ["Ctrl+C", interrupt]]) {
			await t.reopen();
			const { screen } = t.session;
			await t.session.panel([{ id: "one", options: { width: 20, row: 0 }, after: "one" }], { waits: false });
			await screen.settled();
			await t.session.command("stream");
			await screen.shows("streaming-now", 10000);
			t.session.release("one");
			t.check(`${name}: the window opens`, (await screen.shows("one ", 5000)) ? "" : "it never came");
			await sleep(guardMs);
			screen.send(`Q${data}`);
			t.check(`${name}: the window closes`, (await screen.until(() => !isOpen(t), 3000)) ? "" : "it stays");
			await sleep(500);
			const before = screen.text();
			t.check(`${name}: the reply goes on`, (await screen.until(() => screen.text() !== before, 2000)) ? "" : "it was stopped");
			await t.stopReply();
		}
	},
	"closing key and a paste in one go": async (t) => {
		const text = "two\nlines 漢字";
		for (const place of ["overlay", "editor"]) {
			await t.window([{ id: "one", place, options: { width: 20 } }]);
			const sent = await sentAfter(t, `Q${paste(text)}`);
			t.check(`${place}: the chat gets the paste once`, sent === text ? "" : `the model got ${JSON.stringify(sent)}, the window ${JSON.stringify(t.session.keys().join(""))}`);
			t.session.forget();
		}
	},
	"closing key opens the next window": async (t) => {
		for (const place of ["overlay", "editor"]) for (const rest of [0, 5, 50]) {
			await t.window([{ id: "one", place, options: { width: 20 }, next: { id: "two", place, options: { width: 20 } } }]);
			await t.session.screen.press([{ data: "Q" }, { data: "hello", rest }]);
			const isShown = await t.session.screen.shows("two ", 4000);
			await t.session.screen.settled();
			const [first, second] = [t.session.keys("one").join(""), t.session.keys("two").join("")];
			await sleep(guardMs);
			t.session.screen.send("Q");
			await t.session.screen.until(() => !isOpen(t), 3000);
			const chat = await sentAfter(t, ".");
			const name = `${place}, ${rest} ms`;
			t.check(`${name}: the next one opens`, isShown ? "" : "it never came");
			t.check(`${name}: each key arrives once`, first === "Q" && isInterleaved("hello", chat.slice(0, -1), second) ? "" : `first ${JSON.stringify(first)}, second ${JSON.stringify(second)}, chat ${JSON.stringify(chat)}`, `next window ${JSON.stringify(second)}, chat ${JSON.stringify(chat.slice(0, -1))}`);
			if (rest === 0) t.check(`${name}: keys typed before it opened go to the chat`, second === "" && chat === "hello." ? "" : `next window ${JSON.stringify(second)}, chat ${JSON.stringify(chat)}`);
			if (rest >= noticedMs) t.check(`${name}: the next one gets them`, second === "hello" ? "" : `it got ${JSON.stringify(second)}`);
			t.session.forget();
		}
	},
	"keys typed before a question answer nothing": async (t) => {
		const { screen } = t.session;
		for (const place of ["overlay", "editor"]) for (const [name, data, text] of [["y, Tab and Enter", "y\t\r", "y"], ["Enter", "\r", ""], ["Escape", "\x1b", ""], ["a paste and Enter", `${paste("yes")}\r`, "yes"]]) {
			await t.window([{ id: "one", place, options: { width: 20 }, next: { id: "two", place: "overlay", options: { width: 20 } } }]);
			const count = t.mock.requests.length;
			screen.send(`Q${data}`);
			const isShown = await screen.shows("two ", 4000);
			await screen.settled();
			const label = `${place}, ${name}`;
			const answers = t.session.events().filter((entry) => entry.id === "two" && "result" in entry);
			t.check(`${label}: the question waits unanswered`, isShown && isOpen(t) && answers.length === 0 ? "" : `shown ${isShown}, answers ${JSON.stringify(answers)}`);
			reachesQuestion(t, `${label}: no key reaches it`, data);
			t.check(`${label}: nothing is sent`, t.mock.requests.length === count ? "" : `the model got ${JSON.stringify(t.mock.requests.at(-1).text)}`);
			screen.send("n");
			t.check(`${label}: it can be answered`, (await t.event((entry) => entry.id === "two" && entry.result === "no", 3000)) ? "" : "it got no answer");
			const chat = await sentAfter(t, ".");
			t.check(`${label}: the text is in the chat`, chat === `${text}.` ? "" : JSON.stringify(chat));
			t.session.forget();
		}
	},
	"typing goes on when a question opens by itself": async (t) => {
		const { screen } = t.session;
		for (const place of ["overlay", "editor"]) {
			await t.session.panel([{ id: "own", place, asksToWrite: true, options: { width: 40 }, after: place }], { waits: false });
			await screen.settled();
			const count = t.mock.requests.length;
			setTimeout(() => t.session.release(place), openWhileTypingMs);
			await screen.press([...`${typedSentence}\t\r`].map((data) => ({ data, rest: typingRestMs })));
			t.check(`${place}: the question opens`, (await screen.shows("own ", 3000)) ? "" : "it never came");
			t.check(`${place}: no key reaches it`, t.session.keys("own").length === 0 ? "" : `it got ${JSON.stringify(t.session.keys("own").join(""))}`);
			t.check(`${place}: nothing is written or sent`, !existsSync(join(t.session.work, "written.log")) && t.mock.requests.length === count ? "" : "it was");
			await sleep(guardMs);
			screen.send("\x1b");
			t.check(`${place}: Escape closes it`, (await screen.until(() => !isOpen(t), 3000)) ? "" : "it stays");
			const chat = await sentAfter(t, ".");
			t.check(`${place}: the text is in the chat`, chat === `${typedSentence}.` ? "" : JSON.stringify(chat));
			t.session.forget();
		}
	},
	"typing goes on when the app asks by itself": { options: () => ({ approves: false }), async run(t) {
		const { screen } = t.session;
		const count = t.mock.requests.length;
		const ran = () => t.mock.requests.slice(count).some((request) => request.role === "tool");
		t.mock.isHeld = true;
		await t.session.command("use slow bash");
		setTimeout(() => { t.mock.isHeld = false; }, openWhileTypingMs);
		await screen.press([..."yes yes ".repeat(20), "\r"].map((data) => ({ data, rest: typingRestMs })));
		t.check("the question waits unanswered", (await screen.shows("Allow bash?", 3000)) && !ran() ? "" : "typing answered it");
		await sleep(guardMs);
		screen.send("y");
		t.check("it can be answered after a pause", (await screen.until(ran, 6000)) ? "" : "the command did not run");
		await screen.shows("tool-finished", 5000);
	} },
	...Object.fromEntries(["overlay", "editor"].map((place) => [`stray keys never allow a write, ${place}`, async (t) => {
		const { screen } = t.session;
		const wrote = () => existsSync(join(t.session.work, "written.log"));
		for (const [name, data, text] of strayKeys) {
			const label = `${place}, ${name}`;
			await t.window([{ id: "one", place, options: { width: 20 }, next: { id: "two", asksToWrite: true, options: { width: 40 } } }]);
			const count = t.mock.requests.length;
			screen.send(`Q${data}`);
			await screen.shows("two ", 4000);
			await screen.settled();
			t.check(`${label}: nothing is written`, wrote() ? "it was allowed" : "");
			const isDenied = reachesQuestion(t, `${label}: no key reaches the question`, data);
			if (!isDenied) t.check(`${label}: the question waits`, isOpen(t) ? "" : "it is gone");
			t.check(`${label}: nothing is sent`, t.mock.requests.length === count ? "" : `the model got ${JSON.stringify(t.mock.requests.at(-1).text)}`);
			if (isOpen(t)) screen.send("\x1b");
			await screen.until(() => !isOpen(t), 3000);
			const chat = await sentAfter(t, ".");
			t.check(`${label}: only the text is in the chat`, chat === `${text}.` ? "" : JSON.stringify(chat));
			t.session.forget();
		}
		await t.window([{ id: "real", asksToWrite: true, options: { width: 40 } }]);
		screen.send("\t\r");
		t.check("Tab and Enter in the question itself allow it", (await screen.until(wrote, 3000)) ? "" : "nothing was written");
	}])),
	...Object.fromEntries(slowStrayKeys.map(([name, data, text]) => [`a slow window closes under a newer question, ${name}`, { options: () => ({ extensions: { panel: "panel", second: "panel" } }), async run(t) {
		const { screen } = t.session;
		const wrote = () => existsSync(join(t.session.work, "written.log"));
		await t.session.panel([{ id: "newer", asksToWrite: true, options: { width: 40 }, color: "96;16;16", after: "newer" }], { name: "second", waits: false });
		await screen.settled();
		await t.window([{ id: "one", options: { width: 20, row: 0 }, slowMs: 800 }]);
		screen.send(`Q${data}`);
		t.session.release("newer");
		const isShown = await screen.shows("newer ", 6000);
		await t.event((entry) => entry.id === "one" && entry.disposed, 6000);
		await screen.settled();
		t.check(`${name}: the newer one waits`, isShown && screen.area(["601010"]) && t.session.keys("newer").length === 0 && !wrote() ? "" : `shown ${isShown}, written ${wrote()}, it got ${JSON.stringify(t.session.keys("newer"))}`);
		screen.send("\x1b");
		await screen.until(() => screen.area(["601010"]) === null, 3000);
		const chat = await sentAfter(t, ".");
		t.check(`${name}: only the text is in the chat`, chat === `${text}.` ? "" : JSON.stringify(chat));
		t.session.forget();
	} }])),
	...Object.fromEntries(slowStrayKeys.map(([name, data, text]) => [`a slow window closes under the app's own question, ${name}`, { options: () => ({ approves: false }), async run(t) {
		const { screen } = t.session;
		const ran = () => t.mock.requests.slice(count).some((request) => request.role === "tool");
		const count = t.mock.requests.length;
		await t.session.panel([{ id: "one", options: { width: 20, row: 0 }, slowMs: 1500, after: "one" }], { waits: false });
		await screen.settled();
		t.mock.isHeld = true;
		await t.session.command("use slow bash");
		t.session.release("one");
		t.check(`${name}: the window opens`, (await screen.shows("one ", 5000)) ? "" : "it never came");
		await sleep(guardMs);
		screen.send(`Q${data}`);
		await sleep(200);
		t.mock.isHeld = false;
		t.check(`${name}: the question comes`, (await screen.shows("Allow bash?", 6000)) ? "" : "it is missing");
		await t.event((entry) => entry.disposed, 8000);
		await screen.settled();
		t.check(`${name}: it waits unanswered`, screen.text().includes("Allow bash?") && !ran() ? "" : "a key typed before answered it");
		screen.send("y");
		t.check(`${name}: it can be answered`, (await screen.until(ran, 6000)) ? "" : "the command did not run");
		await screen.shows("tool-finished", 5000);
		const chat = await sentAfter(t, ".");
		t.check(`${name}: only the text is in the chat`, chat === `${text}.` ? "" : JSON.stringify(chat));
	} }])),
	"32 windows of a hanging extension": { options: () => ({ extensions: { panel: "panel", second: "panel" } }), async run(t) {
		const { screen } = t.session;
		await t.session.panel([{ id: "other", options: { width: 60, row: 0 }, count: 6, color: "96;16;16", after: "other" }], { name: "second", waits: false });
		await screen.settled();
		await t.session.panel(Array.from({ length: openMax }, (_, index) => ({ id: `many${index}`, options: { width: 20 }, after: "many", ...(index === openMax - 1 && { fault: { do: "hang", at: "input" } }) })), { waits: false });
		t.session.release("other");
		await screen.until(() => screen.area(["601010"]) !== null, 5000);
		t.session.release("many");
		t.check("the windows open", (await screen.shows(`many${openMax - 1} `, 8000)) && screen.area(["601010"]) ? "" : "some are missing");
		await screen.settled();
		await sleep(guardMs);
		screen.send("a");
		await sleep(hangMs);
		screen.send(interrupt);
		t.check("one Ctrl+C closes all within 2 s", (await screen.until(() => !isOpen(t), goneMs)) ? "" : "some stay");
		t.check("the window of the other extension stays", screen.area(["601010"]) ? "" : "it is gone too");
		screen.send("b");
		await t.event((entry) => entry.id === "other" && entry.key, 2000);
		t.check("and gets the next key", t.session.keys("other").join("") === "b" ? "" : `it got ${JSON.stringify(t.session.keys("other"))}`);
		screen.send("Q");
		await screen.until(() => screen.area(["601010"]) === null, 3000);
		await typingStays(t, "typing stays fast");
	} },
	"closing key above an older window": async (t) => {
		await t.window([{ id: "under", options: { width: 50 }, color: "96;16;16" }, { id: "one", options: { width: 20 } }]);
		t.session.screen.send("Qhello\r");
		await t.event((entry) => entry.id === "under" && entry.key === "\r", 3000);
		t.check("the older one gets the rest in order", t.session.keys("under").join("") === "hello\r" ? "" : `it got ${JSON.stringify(t.session.keys("under").join(""))}`);
		await t.dismiss();
	},
	"keys typed before the app's own question": { options: () => ({ approves: false, files: { "agent/extensions/panel/guard.json": [{ id: "guard", options: { width: 30 } }] } }), async run(t) {
		const { screen } = t.session;
		const count = t.mock.requests.length;
		const ran = () => t.mock.requests.slice(count).some((request) => request.role === "tool" && request.text.includes("command-ran"));
		await t.session.command("use bash");
		t.check("the window opens", (await screen.shows("guard adg", 10000)) ? "" : "it never came");
		await screen.settled();
		screen.send("yy\r");
		t.check("the question comes", (await screen.shows("Allow bash?", 6000)) ? "" : "it is missing");
		await sleep(guardMs);
		t.check("it waits unanswered", screen.text().includes("Allow bash?") && !ran() ? "" : "it was answered by a key typed before");
		screen.send("y");
		t.check("it can be answered", (await screen.until(ran, 6000)) ? "" : "the command did not run");
		await screen.settled();
		screen.send("\x15");
		await screen.settled();
	} },
	"keys during a crash": { async run(t) {
		for (const place of ["overlay", "editor"]) for (const [name, fault] of [["exits", "exit"], ["is killed while it hangs", "hang"]]) {
			await t.reopen();
			await t.window([{ id: "one", place, options: { width: 20 }, fault: { do: fault, at: "input" } }]);
			t.session.screen.send("secret\r");
			if (fault === "hang") { await sleep(300); process.kill(t.session.events().find((entry) => entry.pid).pid, "SIGKILL"); }
			t.check(`${place}, ${name}: the window goes`, (await t.session.screen.until(() => !isOpen(t), 4000)) ? "" : "it stays");
			await t.session.screen.settled();
			const count = t.mock.requests.length;
			const sent = await sentAfter(t, "after");
			t.check(`${place}, ${name}: the keys do not reach the chat`, sent === "after" && !t.mock.requests.slice(0, count).some((request) => request.text.includes("secret")) ? "" : `the model got ${JSON.stringify(sent)}`);
		}
	} },
	"typing right after a command": { async run(t) {
		const { screen } = t.session;
		t.session.prepare([]);
		for (const rest of [0, 5, 50]) {
			screen.send("/open-panel");
			await screen.settled(1500);
			await screen.press([{ data: "\r" }, { data: `after${rest}ms`, rest }]);
			const isShown = await screen.shows(`after${rest}ms`, 2000);
			if (rest === 0 && !isShown) t.known(`${rest} ms after Enter`, "to fix: text typed in the same instant as Enter is lost");
			else t.check(`${rest} ms after Enter`, isShown ? "" : "the text is lost");
			screen.send("\x15");
			await screen.settled();
		}
	} },
	"pasted text": async (t) => {
		const { screen } = t.session;
		const long = "pasted words ".repeat(20000);
		await t.window([{ id: "one", options: { width: 30 } }]);
		screen.send(paste("two\nlines 漢字"));
		await t.event((entry) => entry.key, 3000);
		t.check("arrives in one piece", t.session.keys().join("") === paste("two\nlines 漢字") ? "" : JSON.stringify(t.session.keys()));
		t.session.forget();
		screen.send(paste(long));
		await t.event((entry) => entry.key, 5000);
		await screen.settled();
		t.check("260,000 characters", t.session.keys().join() === `${paste(long).length} characters` ? "" : JSON.stringify(t.session.keys()).slice(0, 100));
		await closes(t, "closes", "Q");
		const count = t.mock.requests.length;
		screen.send(paste("into the chat"));
		await screen.settled();
		screen.send("\r");
		await screen.until(() => t.mock.requests.length > count, 5000);
		t.check("the chat takes the next one", t.mock.requests.at(-1)?.text === "into the chat" ? "" : JSON.stringify(t.mock.requests.at(-1)?.text));
	},
	...Object.fromEntries(["/reload", "/new"].map((command) => [`${command} with open windows`, async (t) => {
		await t.window([{ id: "strip", place: "belowEditor" }, { id: "one", options: { width: 30, nonCapturing: true } }]);
		await t.session.command(command);
		t.check("all are closed", (await t.session.screen.until(() => !isOpen(t), 8000)) ? "" : "some stay");
		t.check("each is disposed once", (await t.event(() => t.session.events().filter((entry) => entry.disposed).length === 2, 3000)) ? "" : JSON.stringify(t.session.events().filter((entry) => entry.disposed)));
		t.check("custom() stays pending", t.session.events().some((entry) => entry.result || entry.rejected) ? "it ended" : "");
		await t.session.screen.settled();
		await t.window([{ id: "again", options: { width: 30 } }], "a new window");
		await t.dismiss();
	}])),
	"reload from a window that has the keys": async (t) => {
		await t.window([{ id: "one", options: { width: 30 }, steps: [{ after: "reload", do: "reload" }] }]);
		t.session.release("reload");
		t.check("it is closed", (await t.session.screen.until(() => !isOpen(t), 8000)) ? "" : "it stays");
		await t.session.screen.settled();
	},
	...Object.fromEntries([["/quit", (session) => session.command("/quit")], ["SIGTERM", (session) => session.screen.signal("SIGTERM")], ["the terminal closing", (session) => session.screen.hangup()]].map(([name, act]) => [`${name} with open windows`, { ends: false, async run(t) {
		await t.window([{ id: "strip", place: "aboveEditor", animateMs: 16 }, { id: "one", options: { width: 30, nonCapturing: name === "/quit" } }]);
		await act(t.session);
		const found = await t.session.exited();
		t.check("ends", found.hasEnded ? "" : "it still runs");
		if (name !== "the terminal closing") t.check("the terminal is as before", found.leftovers.join(", "));
		t.check("no process is left", found.processes.join(", "));
	} }])),
	"two extensions with windows": { options: () => ({ extensions: { panel: "panel", second: "panel" } }), async run(t) {
		const { session } = t;
		await session.panel([{ id: "slow", options: { width: 20 }, after: "slow" }], { waits: false });
		await session.screen.settled();
		await session.panel([{ id: "wide", options: { width: 60 }, color: "96;16;16" }], { name: "second" });
		session.release("slow");
		t.check("both are shown", (await session.screen.shows("slow adg", 5000)) && session.screen.area(["601010"]) ? "" : "one is missing");
		await session.screen.settled();
		await sleep(guardMs);
		session.screen.send("a");
		await t.event((entry) => entry.key === "a", 2000);
		await closes(t, "the upper one closes", "Q");
		session.screen.send("b");
		await t.event((entry) => entry.key === "b", 2000);
		t.check("each got its own keys", session.keys("slow").join("") === "aQ" && session.keys("wide").join("") === "b" ? "" : JSON.stringify(session.events()));
		await t.dismiss();
	} },
	"approval on top of a window": { options: () => ({ approves: false }), async run(t) {
		const { screen } = t.session;
		await t.session.panel([{ id: "one", options: { width: 60, row: 0 }, count: 12, after: "one" }], { waits: false });
		await screen.settled();
		t.mock.isHeld = true;
		await t.session.command("use slow bash");
		t.session.release("one");
		await screen.shows("one adg", 5000);
		t.mock.isHeld = false;
		t.check("the question is shown", (await screen.shows("Allow bash?", 6000)) ? "" : "it is missing");
		await screen.settled();
		screen.send("y");
		t.check("it gets the key", (await screen.shows("tool-finished", 6000)) && t.session.keys().length === 0 ? "" : `the window got ${JSON.stringify(t.session.keys())}`);
		screen.send("b");
		await t.event((entry) => entry.key === "b", 2000);
		t.check("the window has the keys again", t.session.keys().join("") === "b" ? "" : JSON.stringify(t.session.keys()));
		await closes(t, "closes", "Q");
	} },
	"never answers a key": raw([openRaw(1), linesRaw(1, ["raw window"])], async (t) => {
		const { screen } = t.session;
		const wasOpen = screen.text().includes("raw window");
		t.check("opens", wasOpen ? "" : "it never came");
		screen.send("a");
		await sleep(hangMs);
		screen.send(interrupt);
		const isGone = await screen.until(() => !screen.text().includes("raw window"), 3000);
		t.check("Ctrl+C closes it after 1 s", !wasOpen ? "it was not open" : isGone ? "" : "it stays");
	}),
	"200 raw windows": raw([{ ...openRaw(1), times: manyWindows }], async (t, events) => {
		t.check("those over the limit are refused", refusals(events()).length === manyWindows - openMax ? "" : `${refusals(events()).length} refused`);
		t.session.screen.send("a");
		await sleep(hangMs);
		t.session.screen.send(interrupt);
		const closed = () => new Set(events().filter((entry) => entry.do === "closed" && entry.reason !== "refused").map((entry) => entry.screen)).size;
		const areGone = () => closed() === openMax || t.session.rowsOfTree().every((row) => !row.command.includes("raw."));
		t.check("one Ctrl+C closes all within 2 s", (await t.session.screen.until(areGone, goneMs)) ? "" : `${closed()} of ${openMax} are closed`);
	}),
	"32 drawn raw windows": raw(Array.from({ length: openMax }, (_, index) => [openRaw(index + 1), linesRaw(index + 1, ["raw window"])]).flat(), async (t, events) => {
		const { screen } = t.session;
		t.check("they open", screen.text().includes("raw window") ? "" : "they never came");
		screen.send("a");
		await sleep(hangMs);
		screen.send(interrupt);
		t.check("one Ctrl+C closes all within 2 s", (await screen.until(() => !screen.text().includes("raw window"), goneMs)) ? "" : `${events().filter((entry) => entry.reason === "cancelled").length} of ${openMax} are closed`);
	}),
	"broken messages": raw([{ raw: "{\"type\":\"tell\",\"name\":\"screen\"" }, { raw: "null" }, { raw: "[]" }, { tell: {} }, { tell: { action: "open" } }, { tell: { action: "open", screen: -1, place: "overlay" } }, { tell: { action: "open", screen: 1.5, place: "overlay" } }, { tell: { action: "dance", screen: 1 } }, linesRaw(99, ["nobody"]), { tell: { action: "close", screen: 99 } }]),
	"wrong numbers": raw([openRaw(1, { place: "aboveEditor" }), openRaw(2, { place: "above", options: { width: "x", margin: [] } }), linesRaw(2, ["ok"]), linesRaw(2, ["far"], { at: 1e15 }), linesRaw(2, ["gone"], { removed: 1e18 }), linesRaw(2, ["negative"], { at: -5, removed: -5 }), linesRaw(2, "text"), linesRaw(2, [1, null, {}]), linesRaw(2, ["wide"], { width: -1 }), { tell: { action: "seen", screen: 2, input: 1e18 } }]),
	"used numbers": raw([openRaw(5, { place: "above" }), linesRaw(5, ["raw five"]), openRaw(5, { place: "above" }), openRaw(3, { place: "above" })], async (t, events) => {
		t.check("the first one stays", t.session.screen.text().includes("raw five") ? "" : "it is gone");
		t.check("the others get no answer", events().some((entry) => entry.do === "closed" || entry.screen === 3) ? JSON.stringify(events()) : "");
	}),
	"1,000,000 raw lines": oversized({ lines: 1000000, characters: 3 }),
	"raw lines of 8 MB": oversized({ lines: 2, characters: 8 << 20 }),
	"raw control sequences": raw([openRaw(1, { place: "above" }), linesRaw(1, [...Object.values(nasty), "raw end"])], async (t) => {
		const { screen } = t.session;
		t.check("nothing gets through", screen.clipboard.length === 0 && !screen.titles.some((title) => title.includes("STOLEN")) && screen.alternateCount === 1 ? "" : `titles ${screen.titles}, clipboard ${screen.clipboard}, alternate screen ${screen.alternateCount}`);
		await typingStays(t, "typing stays fast");
	}),
};
