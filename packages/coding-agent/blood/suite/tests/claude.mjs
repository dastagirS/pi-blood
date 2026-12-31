import { createHash } from "node:crypto";
import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { sleep } from "../screen.mjs";

const fake = join(import.meta.dirname, "../../claude_cli/test/fake-claude.mjs");
const limitMs = 8000;
const stopLimitMs = 3000;
const guardMs = 450;
const newVersion = "2.1.400";
const isRunning = (pid) => { try { process.kill(pid, 0); return true; } catch { return false; } };
const isWorking = (session) => /[⠋⠙⠹⠸⠼⠴⠦⠧⠇⠏] Working/.test(session.screen.text());
const settings = { defaultProvider: "pi-claude-cli", defaultModel: "claude-haiku-4-5", compaction: { keepRecentTokens: 10 }, retry: { enabled: false } };

function claude(run, files = {}) {
	return { options: { approves: false, settings, files: Object.fromEntries(Object.entries({ "start-delay": "0", ...files }).map(([name, text]) => [name.startsWith(".") ? name : `fake/${name}`, text])) }, async run(t) {
		const place = t.place();
		Object.assign(place.env, { PI_CLAUDE_CLI_COMMAND: fake, FAKE_CLAUDE_DIR: join(place.home, "fake") });
		t.session = await t.open({ place, waits: false });
		await t.session.screen.first;
		await t.settle();
		const entries = () => (existsSync(join(place.home, "fake/log.jsonl")) ? readFileSync(join(place.home, "fake/log.jsonl"), "utf8").trimEnd().split("\n").map((line) => JSON.parse(line)) : []);
		const log = (event) => entries().filter((entry) => entry.event === event);
		await run(t, { log, reaches: (event, count) => t.session.screen.until(() => log(event).length >= count, limitMs) });
		if (t.session.isAlive) await t.session.quit();
		const pids = () => entries().map((entry) => entry.pid).filter(isRunning);
		await t.session.screen.until(() => pids().length === 0, limitMs, { outlivesApp: true });
		t.check("no process is left", pids().join(" "));
	} };
}

async function escape(t, name) {
	t.check(`${name}: it was working`, isWorking(t.session) ? "" : t.session.screen.text());
	t.send("\x1b");
	t.check(`${name}: Escape stops it`, (await t.session.screen.until(() => !isWorking(t.session), stopLimitMs)) ? "" : "it goes on");
	await t.settle();
}

const starts = (log) => log("start").filter((entry) => entry.prompt).length;
const installation = createHash("sha256").update(`${fake}\0`).digest("hex").slice(0, 12);

export const defaults = { noScreen: true, pi: false };
export const tests = {
	turns: claude(async (t, { log, reaches }) => {
		await t.session.command("hello");
		await t.sees("FAKE-REPLY", limitMs);
		await t.session.command('tool:write {"path":"made.txt","content":"one"}');
		await t.sees("Allow", limitMs);
		t.check("the process waits while the question is open", log("exit").length === 0 && log("results").length === 0 ? "" : "it went on");
		await t.settle();
		t.send("y");
		await t.sees("TOOL-DONE", limitMs);
		await t.session.command("third");
		await reaches("turn", 3);
		await t.settle();
		t.check("all turns ran on one process", starts(log) === 1 && log("turn").length === 3 ? "" : `${starts(log)} processes, ${log("turn").length} turns`);
		await t.session.command("/compact");
		await t.sees("ompacted", limitMs);
		const before = starts(log);
		await t.session.command("after");
		await t.session.screen.until(() => log("turn").some((entry) => entry.text === "after"), limitMs);
		t.check("the next turn starts a process with the summary", starts(log) === before + 1 && log("message").some((entry) => JSON.stringify(entry.content).includes("FAKE-SUMMARY")) ? "" : `${starts(log)} processes`);
		await t.session.command("die");
		await t.sees("simulated crash", limitMs);
		await t.session.command("back");
		t.check("the turn after a crash works", (await t.session.screen.until(() => log("turn").some((entry) => entry.text === "back"), limitMs)) ? "" : "no answer");
		await t.settle();
	}),
	"Escape during a reply and a tool": claude(async (t, { reaches }) => {
		await t.session.command("silent");
		await reaches("turn", 1);
		await t.session.screen.until(() => isWorking(t.session), limitMs);
		await escape(t, "a silent reply");
		await t.session.command("hang");
		await t.sees("PARTIAL", limitMs);
		await escape(t, "a half shown reply");
		await t.session.command('tool:bash {"command":"sleep 30"}');
		await t.sees("Allow", limitMs);
		await t.settle();
		t.send("y");
		await t.session.screen.until(() => isWorking(t.session), limitMs);
		await escape(t, "a running tool");
		await t.session.command("hello again");
		await t.sees("FAKE-REPLY", limitMs);
	}),
	"Escape while the CLI starts": claude(async (t, { reaches }) => {
		await t.session.command("hello");
		await reaches("start", 1);
		await t.session.screen.until(() => isWorking(t.session), limitMs);
		await escape(t, "starting");
	}, { "start-delay": "20000" }),
	"Escape while the version is asked": claude(async (t, { reaches }) => {
		await t.session.command("hello");
		await reaches("version", 1);
		await t.session.screen.until(() => isWorking(t.session), limitMs);
		await escape(t, "asking");
	}, { "version-delay": "20000" }),
	"commands and updates": claude(async (t, { log }) => {
		await t.sees("Update Claude Code?", limitMs);
		await sleep(guardMs);
		await t.press("\x1b[B", "\r");
		await t.sees(`${newVersion} skipped`, limitMs);
		t.check("No runs no update", log("update").length === 0 ? "" : "it ran");
		for (const [command, sign] of [["status", "Claude max subscription"], ["models", "lists 3 models"], ["update", "Run `claude update` now?"]]) {
			await t.session.command(`/pi-claude-cli-${command}`);
			await t.sees(sign, limitMs);
		}
		await t.settle();
		t.send("\r");
		await t.sees(`updated to ${newVersion}`, limitMs);
		t.check("Yes runs the update once", log("update").length === 1 ? "" : `${log("update").length} times`);
	}, { version: "2.1.265", [`.local/state/pi-claude-cli/cli-update-${installation}.json`]: JSON.stringify({ checkedAt: Date.now(), latest: newVersion }) }),
	...Object.fromEntries([["SIGTERM", (session) => session.screen.signal("SIGTERM")], ["a closed terminal", (session) => session.screen.hangup()]].map(([name, end]) => [`${name} during a held tool call`, claude(async (t, { log }) => {
		await t.session.command('tool:bash {"command":"sleep 30"}');
		await t.sees("Allow", limitMs);
		t.check("the CLI runs", log("start").some((entry) => isRunning(entry.pid)) ? "" : "it does not");
		end(t.session);
		await t.session.screen.until(() => !t.session.isAlive, limitMs);
	})])),
};
