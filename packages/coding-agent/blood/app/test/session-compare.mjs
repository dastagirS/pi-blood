import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, realpathSync, rmSync, symlinkSync, utimesSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { Screen, sleep } from "../../screen-bench/screen.mjs";

const app = resolve(process.argv[2]);
const pi = resolve(process.argv[3]);
const only = process.argv[4] ?? "";
const here = dirname(fileURLToPath(import.meta.url));
const modules = resolve(here, "../../../..");
const root = realpathSync(mkdtempSync(join(tmpdir(), "pi-session-")));
const limitMs = 20000;
const keyPauseMs = 400;
const programs = { pi: [process.execPath, pi], blood: [app] };
const known = {
	"start without a saved level": { reason: "pi adds the missing thinking level when it opens a session, Pi Blood with the next message", differs: /^added .*thinking_level_change/ },
	"export empty file": { reason: "pi writes a header into the exported file, Pi Blood leaves it", differs: /^added \/work\/empty\.jsonl/ },
	"export version 1": { reason: "pi rewrites the exported file, Pi Blood leaves it", differs: /^REWRITTEN .*old-1/ },
	"export into the sessions folder": { reason: "Pi Blood never replaces a saved session with a page" },
	"export through a dangling link": { reason: "pi creates the file the link names, Pi Blood refuses the link" },
};
let failures = 0;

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

function prepare(name, program) {
	const base = join(root, `${name.replace(/[^a-z0-9]+/gi, "-")}-${program}`);
	const place = { base, home: join(base, "home"), agent: join(base, "agent"), work: join(base, "work"), other: join(base, "other"), gone: join(base, "gone"), temporary: join(base, "tmp") };
	for (const folder of [place.home, place.agent, place.work, place.other, place.temporary, join(place.work, "sub")]) mkdirSync(folder, { recursive: true });
	writeFileSync(join(place.agent, "settings.json"), JSON.stringify({ theme: "dark", quietStartup: true }));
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

function environment(place, extra = {}) {
	return { HOME: place.home, USER: "test", PATH: `${dirname(process.execPath)}:/usr/bin:/bin`, TMPDIR: place.temporary, TERM: "xterm-256color", COLORTERM: "truecolor", LANG: "en_US.UTF-8", PI_CODING_AGENT_DIR: place.agent, PI_OFFLINE: "1", PI_CLAUDE_CLI_COMMAND: "/nonexistent/claude", ...extra };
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

const plain = (text, place) => text.replaceAll(place.base, "BASE").replaceAll(place.base.replace(/^\//, "").replaceAll("/", "-"), "BASE")
	.replace(/[0-9a-f]{8}-[0-9a-f]{4}-7[0-9a-f]{3}-[0-9a-f]{4}-[0-9a-f]{12}/g, "UUID")
	.replace(/2026-\d\d-\d\dT\d\d[-:]\d\d[-:]\d\d[-.]\d{3}Z/g, "NOW");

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

const run = (program, place, args, { input = "", env = {} } = {}) => {
	const [command, ...first] = programs[program];
	const ended = spawnSync(command, [...first, ...args(place)], { cwd: place.work, env: environment(place, env), input, encoding: "utf8", timeout: limitMs });
	return { code: ended.status, out: plain(ended.stdout, place), err: plain(ended.stderr, place) };
};

function compare(name, results) {
	const { reason, differs } = known[name] ?? {};
	const shown = (value, hides) => JSON.stringify(hides ? { ...value, changes: value.changes.filter((change) => !differs.test(change)) } : value, null, 1);
	const isSame = shown(results.pi) === shown(results.blood);
	const isFine = reason ? !isSame && (!differs || shown(results.pi, true) === shown(results.blood, true)) : isSame;
	report(name, isFine, reason && `known difference: ${reason}`);
	if (!isFine) console.log(`--- pi\n${shown(results.pi)}\n--- blood\n${shown(results.blood)}`);
}

function report(name, isFine, detail) {
	if (!isFine) failures += 1;
	console.log(`${isFine ? "ok  " : "FAIL"} ${name}${detail ? ` (${detail})` : ""}`);
}

const plainRuns = {
	"id not found": [(p) => ["-p", "--session", "nope", "x"]],
	"other project, no input": [(p) => ["-p", "--session", "there", "x"]],
	"other project, no": [(p) => ["-p", "--session", "there-1", "x"], { input: "n\n" }],
	"missing folder": [(p) => ["-p", "--session", p.lost, "x"]],
	"missing folder in json": [(p) => ["--mode", "json", "--session", p.lost, "x"]],
	"missing folder by session id": [(p) => ["--mode", "rpc", "--session", p.lost]],
	"empty name": [(p) => ["-p", "--name", " ", "x"]],
	"fork conflicts": [(p) => ["-p", "--fork", "a", "--session", "b", "-c", "-r", "--no-session"]],
	"session id conflicts": [(p) => ["-p", "--session-id", "a", "--session", "b", "-c", "-r"]],
	"session id wrong": [(p) => ["-p", "--session-id", "a/b", "x"]],
	"session id empty": [(p) => ["-p", "--session-id", "", "x"]],
	"fork taken id": [(p) => ["-p", "--fork", "here-1", "--session-id", "here-2", "x"]],
	"fork missing file": [(p) => ["-p", "--fork", "none.jsonl", "x"]],
	"fork junk": [(p) => ["-p", "--fork", "junk.jsonl", "x"]],
	"fork not found": [(p) => ["-p", "--fork", "nope", "x"]],
	"open junk": [(p) => ["-p", "--session", "junk.jsonl", "x"]],
	"open folder": [(p) => ["-p", "--session", "sub/", "x"]],
	"export default name": [(p) => ["--export", p.here1]],
	"export named": [(p) => ["--export", p.here1, "page.html"]],
	"export named jsonl": [(p) => ["--export", p.here1, "copy.jsonl"]],
	"export empty file": [(p) => ["--export", "empty.jsonl"]],
	"export version 1": [(p) => ["--export", p.old]],
	"export missing": [(p) => ["--export", "none.jsonl"]],
	"export junk": [(p) => ["--export", "junk.jsonl"]],
	"export folder": [(p) => ["--export", "sub"]],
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
	"start by id": [(p) => ["--session", "here-2"]],
	"start by prefix": [(p) => ["--session", "here"]],
	"start without a saved level": [(p) => ["--session", p.bare]],
	"start continue": [(p) => ["-c"]],
	"start continue in session dir": [(p) => ["-c", "--session-dir", join(p.agent, "sessions", folderOf(p.other))]],
	"start session id known": [(p) => ["--session-id", "here-2"]],
	"start session id new": [(p) => ["--session-id", "fresh-1"]],
	"start fork": [(p) => ["--fork", "there"]],
	"start fork with id": [(p) => ["--fork", "here-2", "--session-id", "copy-1"]],
	"start other project, yes": [(p) => ["--session", "there"], ["Fork this session", "y\r"]],
	"start other project by path": [(p) => ["--session", p.there]],
	"start named": [(p) => ["--session", "here-1", "--name", "called so"]],
	"start in memory": [(p) => ["--no-session", "--name", "nowhere"]],
	"start missing folder, continue": [(p) => ["--session", p.lost], ["Session cwd does not exist", "\r"]],
	"start missing folder, fork": [(p) => ["--session", p.lost], ["Session cwd does not exist", "\x1b[B\r"]],
	"start missing folder, cancel": [(p) => ["--session", p.lost], ["Session cwd does not exist", "\x1b"], true],
	"start resume, choose": [(p) => ["-r"], ["question of here-1", "there\x7f\x7f\x7f\x7f\x7fhere-2\r"]],
	"start resume, close": [(p) => ["-r"], ["question of here-1", "\x1b"], true],
	"start resume, all, choose": [(p) => ["-r"], ["question of here-1", "\t"], false, ["question of there-1", "there\r"]],
};

async function start(program, place, args, first, ends, second) {
	const [command, ...rest] = programs[program];
	let seen;
	const screen = new Screen(modules, { command: [command, ...rest, ...args(place)], cwd: place.work, root: place.base, cols: 200, rows: 40, env: environment(place) });
	try {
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
		const last = plain(screen.text(), place);
		seen = { reached, shown, folder, note: ends ? last.includes("No session selected") : null };
	} finally {
		await screen.close();
	}
	return { ...seen, code: screen.ended?.ended ?? null, leftovers: screen.leftovers() };
}

try {
	for (const [name, [args, options]] of Object.entries(plainRuns)) {
		if (!name.includes(only)) continue;
		const results = {};
		for (const program of ["pi", "blood"]) {
			const place = prepare(name, program);
			const before = files(place);
			const ended = run(program, place, args, options);
			results[program] = { ...ended, changes: describe(before, files(place), place) };
			rmSync(place.base, { recursive: true, force: true });
		}
		compare(name, results);
	}
	for (const [name, [args, first, ends, second]] of Object.entries(startRuns)) {
		if (!name.includes(only)) continue;
		const results = {};
		for (const program of ["pi", "blood"]) {
			const place = prepare(name, program);
			const before = files(place);
			const ended = await start(program, place, args, first, ends, second);
			results[program] = { ...ended, changes: describe(before, files(place), place) };
			rmSync(place.base, { recursive: true, force: true });
		}
		compare(name, results);
	}
	for (const isKept of [true, false]) {
		const name = isKept ? "control: a chat is saved" : "no session: a chat, a shell command and a name write nothing";
		if (!name.includes(only)) continue;
		const place = prepare(name, "blood");
		const before = files(place);
		const screen = new Screen(modules, { command: [app, ...(isKept ? [] : ["--no-session"])], cwd: place.work, root: place.base, cols: 200, rows: 40, env: environment(place) });
		try {
			await screen.first;
			await screen.settled();
			const seen = [];
			for (const [text, wanted] of [["hello there", "hello there"], ["!echo out-$((40+2))", "out-42"], ["/name short lived", "Session name set: short lived"]]) {
				screen.send(text);
				await sleep(keyPauseMs);
				screen.send("\r");
				seen.push(await screen.shows(wanted, limitMs));
				await sleep(1500);
				await screen.settled();
			}
			screen.send("/quit");
			await sleep(keyPauseMs);
			screen.send("\r");
			await screen.until(() => screen.ended, limitMs);
			const changes = describe(before, files(place), place);
			report(name, seen.every(Boolean) && (changes.length > 0) === isKept, `${seen.join(" ")}, ${changes.length} changed files${isKept ? "" : `: ${changes.join("; ") || "none"}`}`);
		} finally {
			await screen.close();
		}
	}
} finally {
	rmSync(root, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
}
console.log(failures ? `${failures} failed` : "all as expected");
process.exitCode = failures ? 1 : 0;
