import { sleep } from "./screen.mjs";

const letters = "ABCDEFGHJKLMNPQRSTUVWXYZ";
const lineClear = "\x15";
const idleSeconds = 10;
const roundsOpened = 100;
const extensionGrowth = 64;
const startRounds = 5;
const down = "\x1b[B";
const frameMs = 16;
const animated = { place: "aboveEditor", count: 3, animateMs: frameMs, quiet: true };
const pick = (values, part) => values[Math.min(values.length - 1, Math.floor(values.length * part))];
const middle = (values) => pick(values.toSorted((a, b) => a - b), 0.5);
const uneven = (index) => 40 + ((index * 37) % 70);

function word(index) {
	return Array.from({ length: 8 }, (_, at) => String.fromCharCode(97 + ((index * 7 + at * 3) % 26))).join("");
}

function summary(times) {
	const seen = times.filter((time) => time !== null).sort((a, b) => a - b);
	if (seen.length === 0) return { missed: times.length };
	return { median: pick(seen, 0.5), high: pick(seen, 0.99), longest: seen.at(-1), missed: times.length - seen.length };
}

export function typing(count) {
	const keys = [];
	let line = "";
	for (let index = 0; index < count; index += 1) {
		if (line.length >= letters.length) { keys.push({ data: lineClear, rest: 100 }); line = ""; }
		const letter = letters[(index * 5) % letters.length];
		line += letter;
		keys.push({ data: letter, mark: line.slice(-4), rest: line.length === 1 ? 200 : uneven(index) });
	}
	return keys;
}

function windowKeys(count, data) {
	return Array.from({ length: count }, (_, index) => ({ data, mark: word(index + 1), rest: uneven(index) }));
}

function report(t, name, times, limit) {
	const found = summary(times);
	t.measure(name, { median: found.median, "99%": found.high }, { unit: "ms", limit, problem: found.missed ? `${found.missed} of ${times.length} keys never reached the screen` : "", note: `longest ${found.longest?.toFixed(1)}` });
}

async function typeInChat(t, name, limit) {
	report(t, name, await t.session.screen.press(typing(t.keys)), limit);
}

const idleTyping = { median: 1.6, "99%": frameMs };
const replyTyping = { median: 2.2, "99%": frameMs };
const oneFrame = { median: frameMs, "99%": 2 * frameMs };

async function measureIdle(t, name, limit) {
	await sleep(1500);
	const before = t.session.seconds();
	const begun = performance.now();
	await sleep(idleSeconds * 1000);
	const after = t.session.seconds();
	const share = (part) => ((after[part] - before[part]) * 100000) / (performance.now() - begun);
	t.measure(name, { app: share("app"), "with extensions": share("total") }, { unit: "%", limit });
}

export const speed = {
	async open(t) {
		const { screen } = t.session;
		t.session.prepare([{ id: "one", options: { width: 40 }, quiet: true }]);
		const times = [];
		for (let round = 0; round < Math.max(10, Math.round(t.keys / 5)); round += 1) {
			screen.send("/open-panel");
			await screen.settled(1500);
			times.push(...(await screen.press([{ data: "\r", mark: word(0) }], 10000)));
			await sleep(100);
			screen.send("Q");
			await screen.until(() => !screen.text().includes(word(0)), 5000);
		}
		t.measure("first window", { once: times[0] ?? undefined }, { unit: "ms", limit: { once: 1000 }, problem: times[0] === null ? "the window never came" : "" });
		report(t, "open a window", times.slice(1), oneFrame);
	},
	async "open the next window"(t) {
		const { screen } = t.session;
		const times = [];
		for (let round = 0; round < Math.max(10, Math.round(t.keys / 10)); round += 1) {
			await t.window([{ id: "one", options: { width: 20 }, quiet: true, next: { id: "two", options: { width: 20 }, quiet: true } }]);
			times.push(...(await screen.press([{ data: "Q", mark: "two " }], 5000)));
			await t.dismiss();
			await screen.until(() => !screen.text().includes("two "), 3000);
		}
		report(t, "closing key to the next window", times, { median: 2 * frameMs, "99%": 4 * frameMs });
	},
	...Object.fromEntries([1, 40, 200].map((count) => [`key in ${count} lines`, async (t) => {
		await t.window([{ id: "one", options: { width: 60 }, count, everyLineChanges: true, quiet: true }]);
		report(t, `key to screen, ${count} lines`, await t.session.screen.press(windowKeys(t.keys, "a")), oneFrame);
		await t.dismiss();
	}])),
	async "scroll 1000 lines"(t) {
		await t.window([{ id: "one", options: { width: 60 }, list: 1000, quiet: true }]);
		report(t, "scroll a list of 1,000 lines", await t.session.screen.press(windowKeys(t.keys, down)), oneFrame);
		await t.dismiss();
	},
	async "typing alone"(t) { await typeInChat(t, "typing, no widget", idleTyping); },
	async "typing, widget"(t) {
		await t.window([{ id: "wave", ...animated }]);
		await typeInChat(t, "typing, widget at 60 per second", idleTyping);
	},
	async "typing, reply"(t) {
		await t.session.command("stream");
		await t.session.screen.shows("streaming-now", 15000);
		await typeInChat(t, "typing during a reply, no widget", replyTyping);
		await t.stopReply();
	},
	async "typing, reply and widget"(t) {
		await t.window([{ id: "wave", ...animated }]);
		await t.session.command("stream");
		await t.session.screen.shows("streaming-now", 15000);
		await typeInChat(t, "typing during a reply, widget at 60 per second", replyTyping);
		await t.stopReply();
	},
	async "idle, still widget"(t) {
		await t.window([{ id: "still", place: "aboveEditor", quiet: true }]);
		await measureIdle(t, "idle CPU, still widget", { app: 1 });
	},
	async "idle, animated widget"(t) {
		await t.window([{ id: "wave", ...animated }]);
		await measureIdle(t, "idle CPU, widget at 60 per second", {});
	},
	async "memory of 100 windows"(t) {
		const { session } = t;
		const rounds = async () => {
			session.forget();
			await session.panel([{ id: "again", repeat: { times: roundsOpened, openMs: 30, pauseMs: 10 } }], { waits: false });
			const isDone = await session.screen.until(() => session.events().filter((entry) => entry.disposed).length >= roundsOpened, 40000);
			await sleep(1500);
			return isDone;
		};
		await t.window([{ id: "warm" }]);
		await t.dismiss();
		await sleep(1000);
		const [start, isFirstDone, first, isSecondDone, second] = [session.memory(), await rounds(), session.memory(), await rounds(), session.memory()];
		const problem = isFirstDone && isSecondDone ? "" : "not every window was opened and closed";
		t.measure("memory of the app", { "before": start.app, "after 100": first.app, "after 200": second.app }, { unit: "MB", limit: { "after 200": start.app + 10 }, problem });
		t.measure("memory with extensions", { "before": start.total, "after 100": first.total, "after 200": second.total }, { unit: "MB", limit: { "after 200": start.total + extensionGrowth }, problem });
	},
	async "extension that draws nothing"(t) {
		const found = {};
		for (const [name, extensions] of [["none", {}], ["one", { quiet: "quiet" }]]) {
			const [starts, own, all] = [[], [], []];
			for (let round = 0; round < startRounds; round += 1) {
				await t.reopen({ extensions });
				starts.push(t.session.firstMs);
				await sleep(1000);
				const memory = t.session.memory();
				own.push(memory.app);
				all.push(memory.total);
			}
			found[name] = { start: middle(starts), app: middle(own), total: middle(all) };
		}
		t.measure("start, extension that draws nothing", { "without": found.none.start, "with": found.one.start }, { unit: "ms", limit: { with: found.none.start + 50 } });
		t.measure("memory, extension that draws nothing", { "app without": found.none.app, "app with": found.one.app, "all processes with": found.one.total }, { unit: "MB", limit: { "app with": found.none.app + 5 } });
	},
};
