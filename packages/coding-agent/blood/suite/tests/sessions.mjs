import { createHash } from "node:crypto";
import { chmodSync, existsSync, mkdirSync, readdirSync, readFileSync, symlinkSync, utimesSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { sleep } from "../screen.mjs";

const limitMs = 20000;
const keyPauseMs = 400;

const folderOf = (cwd) => `--${cwd.replace(/^\//, "").replace(/[/:]/g, "-")}--`;
const line = (value) => `${JSON.stringify(value)}\n`;
const stamp = (day, second) => `2025-01-0${day}T00:00:0${second}.000Z`;

function session(place, id, cwd, day, { version = 3, hasLevel = true } = {}) {
	const folder = join(place.agent, "sessions", folderOf(cwd));
	mkdirSync(folder, { recursive: true });
	const path = join(folder, `2025-01-0${day}T00-00-00-000Z_${id}.jsonl`);
	const head = { type: "session", ...(version > 1 ? { version } : {}), id, timestamp: stamp(day, 0), cwd };
	const at = Date.parse(stamp(day, 1));
	const link = version > 1 ? { id: "aaaaaaa1", parentId: hasLevel ? "aaaaaaa0" : null } : {};
	const model = { type: "model_change", id: "aaaaaaaf", parentId: null, timestamp: stamp(day, 0), provider: "anthropic", modelId: "claude-sonnet-4-5" };
	const level = { type: "thinking_level_change", id: "aaaaaaa0", parentId: "aaaaaaaf", timestamp: stamp(day, 0), thinkingLevel: "low" };
	writeFileSync(path, line(head) + (hasLevel ? line(model) + line(level) : "") + line({ type: "message", ...link, timestamp: stamp(day, 1), message: { role: "user", content: `question of ${id}`, timestamp: at } }));
	utimesSync(path, new Date(at), new Date(at));
	return path;
}

function prepare(t, name) {
	const made = t.place();
	const base = made.home;
	const place = { made, base, agent: made.agent, work: made.work, other: join(base, "other"), gone: join(base, "gone") };
	for (const folder of [place.other, join(place.work, "sub")]) mkdirSync(folder, { recursive: true });
	for (const file of ["models.json", "settings.json"]) writeFileSync(join(place.agent, file), file === "settings.json" ? JSON.stringify({ theme: "dark", quietStartup: true }) : "{}");
	place.here1 = session(place, "here-1", place.work, 2);
	place.here2 = session(place, "here-2", place.work, 1);
	place.there = session(place, "there-1", place.other, 3);
	place.lost = session(place, "lost-1", place.gone, 4);
	place.old = session(place, "old-1", place.work, 5, { version: 1, hasLevel: false });
	place.bare = session(place, "bare-1", place.work, 6, { hasLevel: false });
	for (const path of [place.old, place.bare]) utimesSync(path, new Date(0), new Date(0));
	utimesSync(place.here1, new Date(Date.parse("2025-02-01")), new Date(Date.parse("2025-02-01")));
	writeFileSync(join(place.work, "junk.jsonl"), "junk\n");
	writeFileSync(join(place.work, "empty.jsonl"), "");
	if (name.includes("refused")) {
		for (const file of ["locked.jsonl", "locked-empty.jsonl"]) writeFileSync(join(place.work, file), "");
		chmodSync(join(place.work, "locked.jsonl"), 0o000);
		chmodSync(join(place.work, "locked-empty.jsonl"), 0o444);
		mkdirSync(join(place.work, "closed"), { mode: 0o555 });
	}
	if (name.includes("link")) symlinkSync(join(place.work, "nowhere.html"), join(place.work, "link.html"));
	return place;
}

function files(place) {
	const found = {};
	for (const area of ["work", "agent/sessions", "other"]) {
		const top = join(place.base, area);
		if (!existsSync(top)) continue;
		for (const entry of readdirSync(top, { recursive: true, withFileTypes: true })) {
			if (!entry.isFile()) continue;
			const path = join(entry.parentPath, entry.name);
			if (entry.name === "locked.jsonl") continue;
			found[path.slice(place.base.length)] = readFileSync(path, "utf8");
		}
	}
	return found;
}

const plain = (text, place) => text.replaceAll(place.base, "BASE").replaceAll(place.base.replace(/^\//, "").replace(/[/:]/g, "-"), "BASE")
	.replace(/[0-9a-f]{8}-[0-9a-f]{4}-7[0-9a-f]{3}-[0-9a-f]{4}-[0-9a-f]{12}/g, "UUID")
	.replace(/20(?:2[6-9]|[3-9]\d)-\d\d-\d\dT\d\d[-:]\d\d[-:]\d\d[-.]\d{3}Z/g, "NOW");

function describe(before, after, place) {
	const changes = [];
	for (const [path, text] of Object.entries(after)) {
		const old = before[path];
		if (old === text) continue;
		const added = old === undefined ? text : text.startsWith(old) ? text.slice(old.length) : text;
		const word = old === undefined ? "new" : text.startsWith(old) ? "added" : "REWRITTEN";
		changes.push(plain(`${word} ${path} ${kinds(added)}`, place));
	}
	for (const path of Object.keys(before)) if (!(path in after)) changes.push(plain(`gone ${path}`, place));
	return changes.sort();
}

function kinds(text) {
	if (text.startsWith("<!DOCTYPE")) return page(text);
	return text.trim().split("\n").filter(Boolean).map((row) => {
		try {
			const entry = JSON.parse(row);
			if (entry.type === "session") return JSON.stringify([entry.type, entry.version, entry.id, entry.cwd, entry.parentSession ?? null]);
			return JSON.stringify([entry.type, entry.name ?? entry.message?.content ?? null]);
		} catch { return row; }
	}).join(" ");
}

function page(text) {
	const data = JSON.parse(Buffer.from(text.match(/id="session-data" type="application\/json">([^<]*)/)[1], "base64").toString());
	const migrated = data.entries.map(({ id, parentId, ...rest }) => rest);
	const [head, variables, rest] = text.split(/(:root \{[^}]*\})/);
	const sorted = variables.split("\n").map((row) => row.trim()).sort().join("\n");
	const shell = [head, sorted, rest.replace(/(id="session-data" type="application\/json">)[^<]*/, "$1")].join("\n");
	return JSON.stringify([data.header, migrated, data.leafId === null, "systemPrompt" in data, createHash("sha256").update(shell).digest("hex")]);
}

const plainRuns = {
	"id not found": [() => ["-p", "--session", "nope", "x"]],
	"other project, no input": [() => ["-p", "--session", "there", "x"]],
	"other project, no": [() => ["-p", "--session", "there-1", "x"], { input: "n\n" }],
	"missing folder": [(p) => ["-p", "--session", p.lost, "x"]],
	"missing folder in json": [(p) => ["--mode", "json", "--session", p.lost, "x"]],
	"missing folder by session id": [(p) => ["--mode", "rpc", "--session", p.lost]],
	"empty name": [() => ["-p", "--name", " ", "x"]],
	"fork conflicts": [() => ["-p", "--fork", "a", "--session", "b", "-c", "-r", "--no-session"]],
	"session id conflicts": [() => ["-p", "--session-id", "a", "--session", "b", "-c", "-r"]],
	"session id wrong": [() => ["-p", "--session-id", "a/b", "x"]],
	"session id empty": [() => ["-p", "--session-id", "", "x"]],
	"fork taken id": [() => ["-p", "--fork", "here-1", "--session-id", "here-2", "x"]],
	"fork missing file": [() => ["-p", "--fork", "none.jsonl", "x"]],
	"fork junk": [() => ["-p", "--fork", "junk.jsonl", "x"]],
	"fork not found": [() => ["-p", "--fork", "nope", "x"]],
	"open junk": [() => ["-p", "--session", "junk.jsonl", "x"]],
	"open folder": [() => ["-p", "--session", "sub/", "x"]],
	"export default name": [(p) => ["--export", p.here1]],
	"export named": [(p) => ["--export", p.here1, "page.html"]],
	"export named jsonl": [(p) => ["--export", p.here1, "copy.jsonl"]],
	"export empty file": [() => ["--export", "empty.jsonl"]],
	"export version 1": [(p) => ["--export", p.old]],
	"export missing": [() => ["--export", "none.jsonl"]],
	"export junk": [() => ["--export", "junk.jsonl"]],
	"export folder": [() => ["--export", "sub"]],
	"export into missing folder": [(p) => ["--export", p.here1, "no/x.html"]],
	"export onto folder": [(p) => ["--export", p.here1, "sub"]],
	"export without a path": [() => ["--export", "", "-p", "--session", "nope", "x"]],
	"export named with a tilde": [(p) => ["--export", p.here1, "~page.html"]],
	"export through a dangling link": [(p) => ["--export", p.here1, "link.html"]],
	"export refused file": [() => ["--export", "locked.jsonl"]],
	"export into refused folder": [(p) => ["--export", p.here1, "closed/page.html"]],
	"open refused file": [() => ["-p", "--session", "locked.jsonl", "x"]],
	"open refused empty file": [() => ["-p", "--session", "locked-empty.jsonl", "x"]],
	"fork refused file": [() => ["-p", "--fork", "locked.jsonl", "x"]],
	"fork into refused folder": [(p) => ["-p", "--fork", p.here1, "--session-dir", join(p.work, "closed"), "x"]],
	"export into the sessions folder": [(p) => ["--export", p.here1, p.here2]],
};

const startRuns = {
	"start by path": [(p) => ["--session", p.here1]],
	"start by id": [() => ["--session", "here-2"]],
	"start by prefix": [() => ["--session", "here"]],
	"start without a saved level": [(p) => ["--session", p.bare]],
	"start continue": [() => ["-c"]],
	"start continue in session dir": [(p) => ["-c", "--session-dir", join(p.agent, "sessions", folderOf(p.other))]],
	"start session id known": [() => ["--session-id", "here-2"]],
	"start session id new": [() => ["--session-id", "fresh-1"]],
	"start fork": [() => ["--fork", "there"]],
	"start fork with id": [() => ["--fork", "here-2", "--session-id", "copy-1"]],
	"start other project, yes": [() => ["--session", "there"], ["Fork this session", "y\r"]],
	"start other project by path": [(p) => ["--session", p.there]],
	"start named": [() => ["--session", "here-1", "--name", "called so"]],
	"start in memory": [() => ["--no-session", "--name", "nowhere"]],
	"start missing folder, continue": [(p) => ["--session", p.lost], ["Session cwd does not exist", "\r"]],
	"start missing folder, fork": [(p) => ["--session", p.lost], ["Session cwd does not exist", "\x1b[B\r"]],
	"start missing folder, cancel": [(p) => ["--session", p.lost], ["Session cwd does not exist", "\x1b"], true],
	"start resume, choose": [() => ["-r"], ["question of here-1", "there\x7f\x7f\x7f\x7f\x7fhere-2\r"]],
	"start resume, close": [() => ["-r"], ["question of here-1", "\x1b"], true],
	"start resume, all, choose": [() => ["-r"], ["question of here-1", "\t"], false, ["question of there-1", "there\r"]],
};

async function start(t, place, args, first, ends, second) {
	const session = await t.open({ place: place.made, args: args(place), cols: 200, waits: false });
	const { screen } = session;
	const reached = [];
	for (const step of [first, second].filter(Boolean)) {
		reached.push(await screen.shows(step[0], limitMs));
		await screen.settled();
		await sleep(keyPauseMs);
		for (const key of step[1].match(/\x1b\[.|[\s\S]/g)) { screen.send(key); await sleep(keyPauseMs); }
	}
	if (!ends) {
		await screen.until(() => /│|╭|────/.test(screen.text()), limitMs);
		await screen.settled();
		await sleep(1500);
	}
	const text = plain(screen.text(), place);
	const shown = ends ? [] : [...new Set(text.match(/question of [a-z]+-\d/g) ?? [])];
	const folder = text.match(/^\s*(BASE\S*( • .*?)?)\s*$/m)?.[1] ?? "";
	if (!ends) { screen.send("/quit"); await sleep(keyPauseMs); screen.send("\r"); }
	await screen.until(() => screen.ended, limitMs);
	await screen.settled();
	return { reached, shown, folder, note: ends ? plain(screen.text(), place).includes("No session selected") : null, code: screen.ended?.ended ?? null, leftovers: screen.leftovers() };
}

const env = { PI_CODING_AGENT_SESSION_DIR: undefined };
export const defaults = { noScreen: true, options: { env } };
export const tests = {
	...Object.fromEntries(Object.entries(plainRuns).map(([name, [args, { input = "" } = {}]]) => [name, async (t) => {
		const place = prepare(t, name);
		const before = files(place);
		const { code, out, err } = await t.run(args(place), { place: place.made, input });
		t.same("answer", { code, out: plain(out.replaceAll("@HOME@", place.base), place), err: plain(err.replaceAll("@HOME@", place.base), place) });
		t.same("files", describe(before, files(place), place));
	}])),
	...Object.fromEntries(Object.entries(startRuns).map(([name, [args, first, ends, second]]) => [name, async (t) => {
		const place = prepare(t, name);
		const before = files(place);
		t.same("screen", await start(t, place, args, first, ends, second));
		t.same("files", describe(before, files(place), place));
	}])),
	...Object.fromEntries([true, false].map((isKept) => [isKept ? "a chat is saved" : "--no-session writes nothing", { pi: false, async run(t) {
		const place = t.place();
		const session = await t.open({ place, args: isKept ? [] : ["--no-session"], cols: 200 });
		const { screen } = session;
		for (const [text, wanted] of [["hello there", "heard there"], ["!echo out-$((40+2))", "out-42"], ["/name short lived", "Session name set: short lived"]]) {
			await session.command(text);
			t.check(text, (await screen.shows(wanted, limitMs)) ? "" : `no "${wanted}"`);
			await screen.settled();
		}
		await session.quit();
		const folder = join(place.agent, "sessions");
		const found = existsSync(folder) ? readdirSync(folder, { recursive: true }).filter((file) => file.endsWith(".jsonl")) : [];
		t.check("files", found.length === (isKept ? 1 : 0) ? "" : found.join(" "));
	} }])),
};
