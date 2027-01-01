import { chmodSync, existsSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { keys } from "../lab.mjs";
import { browser, mocks, startOauth } from "../sign-in.mjs";

const limitMs = 8000;
/** The server under a short name, so that no screen shows where the repository lies. */
const program = { "bin/mock-server": `#!/bin/sh\nexec "${process.execPath}" "${join(mocks, "mock-stdio.mjs")}" "$@"\n` };
const stdio = (more = {}, mode = "normal") => ({ command: "mock-server", args: [mode], ...more });
/** The lines from the window or the editor down. What stands in the chat above is not compared. */
function windowOf(t) {
	const { rows, looks } = t.session.snapshot();
	const top = rows.findLastIndex((row, index) => /^─+$/.test(row) && rows.slice(index).filter((other) => /^─+$/.test(other)).length === 2);
	return { rows: rows.slice(top), looks: looks.slice(top) };
}
const compares = (t, name) => t.same(name, windowOf(t));

const servers = { normal: stdio(), some: stdio({ exposure: "direct", toolExposure: { "e*": "hidden" } }), off: stdio({ enabled: false }), gone: { command: "/nonexistent/server" } };
const file = (entries, more = {}) => `${JSON.stringify({ future: [1, { a: null }], ...more, mcpServers: entries }, null, "\t")}\n`;
const savedFiles = (t) => Object.fromEntries(["agent/mcp.json", "work/.pi/mcp.json"].map((name) => [name, join(t.session.home, name)]).filter(([, path]) => existsSync(path)).map(([name, path]) => [name, t.session.place.plain(readFileSync(path, "utf8"))]));
const withServers = (entries = servers, more = {}) => ({ cols: 130, files: { ...program, "agent/mcp.json": file(entries), ...more } });

/** Waits until no server connects any more. A window can arrive in two parts, so a quiet screen is looked at once more. */
async function connected(t) {
	const isDone = () => !/connecting…|starting/.test(t.session.screen.text());
	for (let round = 0; round < 3; round += 1) {
		await t.session.screen.until(isDone, limitMs);
		await t.settle();
		if (isDone()) return;
	}
}

async function opens(t, ...rows) {
	await t.session.command("/mcp");
	t.check("the list opens", await t.session.screen.until(() => /^ MCP servers\s*$/m.test(t.session.screen.text()), limitMs) ? "" : t.session.screen.text());
	await connected(t);
	for (const row of rows) { await t.press(keys.enter); await t.sees(row, limitMs); }
}

/** Goes to the row that starts with `label` and chooses it. */
async function picks(t, label) {
	for (let step = 0; step < 20 && !t.session.screen.text().includes(`→ ${label}`); step += 1) await t.press(keys.down);
	await t.press(keys.enter);
}

const changes = (server, labels, options = withServers()) => ({ options, async run(t) {
	await opens(t);
	await picks(t, server);
	compares(t, "menu");
	for (const [index, label] of labels.entries()) {
		await picks(t, label);
		await connected(t);
		compares(t, `${index} ${label}`);
		t.same(`${index} ${label}: files`, savedFiles(t));
	}
	await t.press(keys.escape);
	compares(t, "list");
	await t.press(keys.escape);
	compares(t, "closed");
} });

const project = { ...withServers(servers, { "agent/trust.json": "{}" }), settings: { defaultProjectTrust: "always" }, files: { ...program, "agent/mcp.json": file(servers), "work/.pi/settings.json": "{}" } };
const overridden = { ...project, files: { ...project.files, "work/.pi/mcp.json": file({ normal: { enabled: false }, own: stdio() }) } };

export const tests = {
	"the list": { options: withServers(), async run(t) { await opens(t); compares(t, "list"); await t.press(keys.up); compares(t, "up"); await t.press(keys.escape); compares(t, "closed"); } },
	"the report at the start": { options: { ...withServers({ ...servers, other: { command: "/nonexistent/other" } }), cols: 130 }, async run(t) {
		await t.sees("Run /mcp to fix.", limitMs);
		await t.settle();
		t.matchesPi("start");
	} },
	"the report of a damaged file": { options: { cols: 130, files: { ...program, "agent/mcp.json": "{ broken" } }, async run(t) { await t.sees("Run /mcp to fix.", limitMs); await t.settle(); t.matchesPi("start"); } },
	"no report when all is well": { options: withServers({ off: stdio({ enabled: false }) }), async run(t) { await t.settle(); t.matchesPi("start"); } },
	"no servers": { options: withServers({}), async run(t) { await opens(t); compares(t, "list"); await t.press(keys.enter); compares(t, "enter"); } },
	"a damaged file": { options: { cols: 130, files: { ...program, "agent/mcp.json": file({ normal: stdio(), "bad name": stdio(), wrong: { command: 5 } }) } }, async run(t) { await opens(t); compares(t, "list"); } },
	"narrow": { options: { ...withServers(), cols: 60, rows: 24 }, async run(t) { await opens(t); compares(t, "list"); await picks(t, "normal"); compares(t, "menu"); } },
	"tools": { options: withServers(), async run(t) {
		for (const name of ["normal", "some"]) {
			await opens(t);
			await picks(t, name);
			await picks(t, "Tools");
			compares(t, `tools of ${name}`);
			await t.press("\x1b[6~");
			compares(t, `page of ${name}`);
			await t.press(keys.enter);
			compares(t, `back to ${name}`);
			await t.press(keys.escape, keys.escape);
		}
	} },
	"exposure": { options: withServers(), async run(t) {
		await opens(t);
		await picks(t, "normal");
		for (const choice of ["deferred", "direct", "codemode"]) {
			await picks(t, "Exposure");
			compares(t, `before ${choice}`);
			for (let step = 0; step < 5 && !new RegExp(`→ (✓ | +)${choice}`).test(t.session.screen.text()); step += 1) await t.press(keys.down);
			await t.press(keys.enter);
			compares(t, `after ${choice}`);
			t.same(`files after ${choice}`, savedFiles(t));
		}
		await picks(t, "Exposure");
		await t.press(keys.escape);
		compares(t, "left");
	} },
	"disable and enable": changes("normal", ["Disable", "Enable"]),
	"enable one that is off": changes("off", ["Enable"]),
	"a server that fails": changes("gone", ["Reconnect", "Disable"]),
	"reconnect": changes("normal", ["Reconnect"]),
	"disable in this project": changes("normal", ["Disable in this project", "Enable", "Disable"], project),
	"an override of the project": changes("normal", ["Enable"], overridden),
	"a server of the project": changes("own", ["Disable"], overridden),
	"the file cannot be written": { pi: false, options: withServers(), async run(t) {
		await opens(t);
		await picks(t, "normal");
		writeFileSync(join(t.session.agent, "mcp.json"), "{ broken");
		chmodSync(join(t.session.agent, "mcp.json"), 0o444);
		await picks(t, "Disable");
		await t.sees("Could not update", limitMs);
		t.check("the file is left alone", readFileSync(join(t.session.agent, "mcp.json"), "utf8") === "{ broken" ? "" : "it changed");
	} },
	"completion": { options: withServers(), async run(t) {
		await opens(t);
		await t.press(keys.escape);
		for (const text of ["/mcp ", "/mcp lo", "/mcp reconnect ", "/mcp reconnect n", "/mcp login ", "/mcp other ", "/mcp reconnect normal "]) {
			t.send(text);
			await t.settle();
			compares(t, text);
			await t.press(keys.escape, "\x15");
		}
	} },
	"commands": { options: withServers(), async run(t) {
		await opens(t);
		await t.press(keys.escape);
		for (const text of ["/mcp nope", "/mcp reconnect off", "/mcp reconnect nosuch", "/mcp login", "/mcp logout normal", "/mcp reconnect a b"]) {
			await t.session.command(text);
			await t.settle();
			compares(t, text);
			await t.press(keys.escape, "\x15");
		}
	} },
	"reconnect by command": { options: withServers(), async run(t) {
		await opens(t);
		await t.press(keys.escape);
		await t.session.command("/mcp reconnect normal");
		await t.settle();
		compares(t, "first enter");
		await t.press(keys.enter);
		await t.sees("Reconnected to MCP server", limitMs);
		await t.settle();
		compares(t, "done");
	} },
	"sign in and out from the menu": { options: { cols: 140 }, noScreen: true, async run(t) {
		const server = await startOauth({});
		try {
			t.session = await t.open({ files: { ...browser, ...program, "agent/mcp.json": file({ issues: { url: server.url } }) }, cols: 140 });
			await opens(t, "needs sign-in");
			const shown = () => windowOf(t).rows.map((row) => row.replace(/127\.0\.0\.1:\d+/g, "@HOST@"));
			t.same("needs sign-in", shown());
			await picks(t, "Sign in");
			await t.sees("Sign out", limitMs);
			await t.settle();
			t.same("signed in", shown());
			await picks(t, "Sign out");
			await t.sees("Sign in", limitMs);
			await t.settle();
			t.same("signed out", shown());
		} finally { server.stop(); }
	} },
};
