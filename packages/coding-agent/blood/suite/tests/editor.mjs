import { execFileSync } from "node:child_process";
import { existsSync, mkdirSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { ctrl } from "../lab.mjs";
import { reply, sessionText, user } from "../saved-session.mjs";

const program = `#!/bin/sh
for file; do :; done
printf '%s\\n' "$@" | sed 's|/.*/pi-editor-[A-Za-z0-9]*/|FOLDER/|' > "$HOME/editor-arguments"
pwd > "$HOME/editor-folder"
stty -a > "$HOME/editor-terminal"
ls -ld "$(dirname "$file")" | cut -c1-10 > "$HOME/editor-rights"
printf '%s %s\\n' "$PI_CODING_AGENT" "$AI_AGENT" > "$HOME/editor-marks"
cp "$file" "$HOME/editor-got"
echo $$ > "$HOME/editor-pid"
echo editor-is-open
while [ ! -e "$HOME/editor-go" ]; do sleep 0.02; done
rm "$HOME/editor-go"
. "$HOME/editor-steps"
`;
const files = { "bin/fake-editor": program };
const options = { files, env: { EDITOR: "fake-editor", VISUAL: "" } };
const words = "long paste line\n".repeat(20);
const paste = (text) => `\x1b[200~${text}\x1b[201~`;
const edited = `printf 'edited text\\nsecond line\\n' > "$file"`;
const undo = "\x1f";
const picture = "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==";
const fakeClaude = join(import.meta.dirname, "../../claude_cli/test/fake-claude.mjs");
const questionMs = 700;
const busyMs = 600;
const summaryMs = 1500;
const dripMs = 1200;
const retryMs = 1500;
const longTurns = 1000;
const longLimitMs = 3000;

function saveLongChat(place) {
	const folder = join(place.agent, "sessions", `--${place.work.replaceAll("/", "-").slice(1)}--`);
	mkdirSync(folder, { recursive: true });
	const text = "A paragraph with `code` and **bold** words that wraps over a few rows. ".repeat(8);
	const messages = Array.from({ length: longTurns }, (_, index) => (index % 2 ? reply(`answer-${index} ${text}`) : user(`question-${index} ${text}`)));
	writeFileSync(join(folder, "2026-01-02T03-04-05-000Z_saved.jsonl"), sessionText(place.work, messages));
}

const home = (t, name) => join(t.session.home, name);
const read = (t, name) => (existsSync(home(t, name)) ? readFileSync(home(t, name), "utf8") : null);
const leftFolders = (t) => readdirSync(t.session.place.temporary).filter((name) => name.startsWith("pi-editor-"));
const isRunning = (pid) => { try { process.kill(pid, 0); return true; } catch { return false; } };

function terminalSettings(t) {
	const name = execFileSync("ps", ["-o", "tty=", "-p", String(t.session.screen.pid)], { encoding: "utf8" }).trim();
	return execFileSync("/bin/sh", ["-c", 'stty -a < "$1"', "sh", `/dev/${name}`], { encoding: "utf8" });
}

function watchModifiedKeys(t) {
	const { screen } = t.session;
	screen.modifiedKeys = "never set";
	screen.terminal.parser.registerCsiHandler({ prefix: ">", final: "m" }, (params) => { screen.modifiedKeys = params.join(";"); return false; });
}

const modes = ({ session: { screen } }) => ({ modes: [...screen.modes].sort((a, b) => a - b), keyboard: screen.kittyDepth, modifiedKeys: screen.modifiedKeys, screen: screen.terminal.buffer.active.type, isCursorHidden: screen.isCursorHidden });

function everything(t) {
	const { normal } = t.session.screen.terminal.buffer;
	const rows = Array.from({ length: normal.length }, (_, row) => t.session.place.plainRow(normal.getLine(row).translateToString(true)).trimEnd());
	return rows.slice(0, rows.findLastIndex((row) => row !== "") + 1);
}

async function openEditor(t) {
	t.send(ctrl("g"));
	t.check("the editor opens", (await t.session.screen.shows("editor-is-open", 4000)) ? "" : t.session.screen.text().trimEnd());
	await t.settle();
}

async function closeEditor(t, steps, settleMs) {
	writeFileSync(home(t, "editor-steps"), `${steps}\n`);
	writeFileSync(home(t, "editor-go"), "");
	t.check("the app comes back", (await t.session.screen.until(() => t.session.screen.terminal.buffer.active.type === "alternate", 4000)) ? "" : t.session.screen.text().trimEnd());
	await t.settle(settleMs);
	t.check("no folder is left", leftFolders(t).join(", "));
}

async function throughEditor(t, name, typed, steps) {
	for (const part of typed) await t.press(part);
	await openEditor(t);
	t.matchesPi(`${name}, open`);
	t.same(`${name}, text in the file`, read(t, "editor-got"));
	await closeEditor(t, steps);
	t.matchesPi(`${name}, afterwards`);
	await t.press("X");
	t.matchesPi(`${name}, typed on`);
}

const roundTrips = (cases, more = {}) => ({
	options: { ...options, ...more },
	async run(t) {
		for (const [index, [name, typed, steps]] of cases.entries()) {
			if (index > 0) await t.press(ctrl("c"));
			await throughEditor(t, name, typed, steps);
		}
	},
});

/** Counts what reaches the terminal, so that a drawing over the editor is seen even when it changes nothing. */
function watchOutput(t) {
	const seen = { bytes: 0 };
	t.session.screen.bridge.stdout.on("data", (data) => { seen.bytes += data.length; });
	return seen;
}

/** Opens the editor, lets `meanwhile` happen and checks that the app neither draws nor takes the keys of the editor. */
async function whileOpen(t, meanwhile, steps = edited) {
	const seen = watchOutput(t);
	await openEditor(t);
	t.send("y\r");
	await t.session.screen.shows("editor-is-open\ny", 2000);
	await t.settle();
	const before = seen.bytes;
	await meanwhile();
	await t.settle();
	t.check("nothing is drawn over the editor", seen.bytes === before ? "" : `${seen.bytes - before} bytes\n${t.session.screen.text().trimEnd()}`);
	await closeEditor(t, `read line; [ "$line" = y ] && touch "$HOME/editor-has-key"; ${steps}`, busyMs);
	t.check("the editor got its key", existsSync(home(t, "editor-has-key")) ? "" : "it did not");
}

async function work({ last, text, count, released }, reply) {
	if (last.role === "user" && text.startsWith("work")) {
		reply.text("First part. ");
		await released();
		reply.text("Second part.");
		reply.call("bash", { command: "echo ran-meanwhile > tool-ran.txt; echo tool-output" }, 0, `call_${count}`);
		reply.end("tool_calls");
		return;
	}
	reply.text(last.role === "tool" ? "All done." : `heard ${text.split(" ").at(-1)}`);
	reply.end();
}

export const tests = {
	"external editor changes the text": roundTrips([
		["no text", [], `printf 'new\\n' > "$file"`],
		["changed", ["first try"], edited],
		["left", ["same text"], ":"],
		["emptied", ["gone soon"], `: > "$file"`],
	]),
	"external editor saves unusual text": roundTrips([
		["byte order mark and tabs", ["x"], `printf '\\357\\273\\277marked\\ttext\\n\\n' > "$file"`],
		["line ends of Windows", ["x"], `printf 'one\\r\\ntwo\\r\\n' > "$file"`],
		["bytes that are no text", ["x"], `printf 'a\\377b\\n' > "$file"`],
	]),
	"external editor with a paste and commands": roundTrips([
		["long paste", ["before ", paste(words), " after"], `printf 'more\\n' >> "$file"`],
		["shell mode", ["!ls"], `printf '!!echo hi\\n' > "$file"`],
		["out of shell mode", ["!ls"], `printf 'plain words\\n' > "$file"`],
		["command", ["x"], `printf '/mod\\n' > "$file"`],
	]),
	"external editor fails": roundTrips([
		["code", ["kept text"], `echo lost > "$file"; exit 3`],
		["killed", ["kept text"], "kill -KILL $$"],
		["terminated", ["kept text"], "kill -TERM $$"],
	]),
	"external editor spoils the file": roundTrips([
		["no file", ["kept text"], `rm "$file"`],
		["no folder", ["kept text"], `rm -r "$(dirname "$file")"`],
		["unreadable", ["kept text"], `chmod 000 "$file"`],
		["a folder instead", ["kept text"], `rm "$file"; mkdir "$file"; echo x > "$file/inner"`],
	], { cols: 240 }),
	"external editor does not start": {
		options: { files, cols: 240 },
		noScreen: true,
		async run(t) {
			const cases = [
				["missing", { EDITOR: "no-such-editor --wait" }, "Failed to launch"],
				["no program", { EDITOR: "/etc" }, "Failed to launch"],
				["space first", { EDITOR: " fake-editor" }, "prompt unchanged"],
				["no temporary folder", { TMPDIR: "/nonexistent/folder" }, "prompt unchanged"],
			];
			for (const [name, env, message] of cases) {
				await t.reopen({ env: { ...options.env, ...env } });
				await t.press("kept text");
				t.send(ctrl("g"));
				await t.sees(message, 4000);
				await t.settle();
				t.matchesPi(`${name}, the message`);
				t.same(`${name}, in the normal screen`, everything(t));
				t.same(`${name}, modes`, modes(t));
				t.check("no folder is left", leftFolders(t).join(", "));
				await t.press("X");
				t.matchesPi(`${name}, typed on`);
			}
		},
	},
	"external editor is chosen": {
		options,
		noScreen: true,
		async run(t) {
			const cases = [
				["setting", { files, settings: { externalEditor: "fake-editor --of-setting  two" }, env: { EDITOR: "wrong", VISUAL: "wrong" } }, "--of-setting"],
				["VISUAL", { files, settings: { externalEditor: " " }, env: { EDITOR: "wrong", VISUAL: "fake-editor --visual" } }, "--visual"],
				["default", { files: { "bin/nano": program }, env: { EDITOR: "", VISUAL: "" } }, "nano"],
			];
			for (const [name, more, wanted] of cases) {
				await t.reopen(more);
				await openEditor(t);
				t.same(`${name}, arguments`, read(t, "editor-arguments"));
				t.matchesPi(`${name}, open`);
				t.check("the wanted one runs", t.session.screen.text().includes(wanted) ? "" : t.session.screen.text().trimEnd());
				await closeEditor(t, ":");
			}
		},
	},
	"external editor below a chat": {
		options: { ...options, rows: 24 },
		async run(t) {
			await t.say("markdown please");
			await t.say("think please");
			await t.say(`use bash ${JSON.stringify({ command: "echo a; echo b" })}`);
			await t.press("typed below");
			for (const name of ["first time", "second time"]) {
				await openEditor(t);
				t.matchesPi(name);
				t.same(`everything the ${name}`, everything(t));
				await closeEditor(t, `echo "${name}" > "$file"`);
				t.matchesPi(`after the ${name}`);
			}
		},
	},
	"external editor with an image in the prompt": {
		options: { files: { ...files, "work/dot.png": Buffer.from(picture, "base64") }, env: options.env, models: [{ id: "mock-c", input: ["text", "image"] }], settings: { defaultModel: "mock-c" } },
		pi: false,
		async run(t) {
			await t.press(paste(join(t.session.work, "dot.png")));
			const shown = /\[Image [^\]]*\]/.exec(t.session.screen.text())?.[0];
			t.check("the prompt has a marker", shown ? "" : t.session.screen.text().trimEnd());
			await openEditor(t);
			t.check("the file has the same marker", read(t, "editor-got").includes(shown) ? "" : read(t, "editor-got"));
			await closeEditor(t, `printf ' and more\\n' >> "$file"`);
			await t.sees(`${shown}`);
			await t.sees("and more");
			t.send("\r");
			await t.session.screen.until(() => t.mock.requests.length === 1);
			t.check("the image is sent", t.mock.requests[0]?.whole.includes("data:image/png") ? "" : t.mock.requests[0]?.whole.slice(-600));
		},
	},
	"external editor in a long saved chat": {
		options,
		noScreen: true,
		pi: false,
		async run(t) {
			const place = t.place();
			saveLongChat(place);
			t.session = await t.open({ place, args: ["--continue"] });
			const begun = performance.now();
			await openEditor(t);
			const ms = performance.now() - begun;
			const all = everything(t).join("\n");
			t.check("the end is there", all.includes(`answer-${longTurns - 1}`) && all.includes("Launching external editor") ? "" : all.slice(-600));
			t.check("it opens soon", ms < longLimitMs ? "" : `${ms.toFixed(0)} ms`, `${ms.toFixed(0)} ms`);
			await closeEditor(t, edited);
			await t.sees("second line");
		},
	},
	"external editor gets the terminal as it was": {
		options,
		async run(t) {
			watchModifiedKeys(t);
			const before = { ...modes(t), modifiedKeys: "", settings: terminalSettings(t) };
			await openEditor(t);
			t.same("modes in the editor", modes(t));
			t.same("rights of the folder", read(t, "editor-rights"));
			t.same("marks of pi", read(t, "editor-marks"));
			t.same("arguments", read(t, "editor-arguments"));
			t.check("it runs in the working folder", read(t, "editor-folder")?.trim() === t.session.work ? "" : read(t, "editor-folder"));
			const inside = read(t, "editor-terminal");
			t.check("line input, echo and signals are on", / icanon/.test(inside) && / echo /.test(inside) && / isig/.test(inside) ? "" : inside);
			await closeEditor(t, `printf '\\033[?1000h\\033[?2004l\\033[?25h'; stty raw -echo; ${edited}`);
			const after = { ...modes(t), modifiedKeys: "", settings: terminalSettings(t) };
			t.check("the modes are those of before", JSON.stringify(after.modes) === JSON.stringify([...new Set([...before.modes, 1000])].sort((a, b) => a - b)) && after.keyboard === before.keyboard && after.screen === before.screen && after.isCursorHidden === before.isCursorHidden ? "" : `${JSON.stringify(before)} -> ${JSON.stringify(after)}`);
			t.check("the settings are those of before", after.settings === before.settings ? "" : `${before.settings}\n${after.settings}`);
			t.same("modes afterwards", modes(t));
			if (t.app !== "blood") return;
			await openEditor(t);
			await closeEditor(t, "stty raw -echo; kill -KILL $$");
			t.check("the chat works", await t.session.chatWorks());
			const found = await t.session.quit();
			t.check("the terminal is as before the app", found.hasEnded ? found.leftovers.join(", ") : "it did not quit");
			t.check("no process is left", found.processes.join(", "));
		},
	},
	"external editor owns the keys": {
		options,
		async run(t) {
			await t.press("mine");
			t.send(`${ctrl("g")}lost`);
			await t.sees("editor-is-open", 4000);
			await t.settle();
			t.same("text in the file", read(t, "editor-got"));
			t.send("for the editor\r");
			await t.settle();
			await closeEditor(t, `read line; echo "$line" > "$file"`);
			t.matchesPi("the editor read the keys");
			await t.press(undo);
			t.matchesPi("undone");
		},
	},
	"external editor while the window changes": {
		options,
		async run(t) {
			await t.say("markdown please");
			await t.press("some text");
			await openEditor(t);
			t.session.screen.resize(90, 30);
			await t.settle();
			await closeEditor(t, edited);
			t.matchesPi("smaller");
			await openEditor(t);
			t.matchesPi("open again");
			await closeEditor(t, ":");
		},
	},
	"external editor while a reply arrives": {
		options,
		answer: work,
		async run(t) {
			t.mock.isHeld = true;
			await t.session.command("work please");
			await t.sees("First part.");
			t.send("next prompt");
			await t.sees("next prompt");
			await openEditor(t);
			t.matchesPi("open during the reply");
			await closeEditor(t, edited, busyMs);
			t.matchesPi("closed, the reply goes on");
			await whileOpen(t, async () => {
				t.mock.isHeld = false;
				const isDone = await t.session.screen.until(() => t.mock.requests.length === 2, 4000);
				t.check("the reply and its tool go on", isDone && existsSync(join(t.session.work, "tool-ran.txt")) ? "" : `${t.mock.requests.length} requests`);
				await t.settle();
				t.matchesPi("still open");
			});
			await t.sees("All done.");
			await t.settle();
			t.matchesPi("afterwards");
			t.check("the chat works", await t.session.chatWorks());
		},
	},
	"external editor when the app is ended": {
		options,
		async run(t) {
			await openEditor(t);
			t.send(ctrl("c"));
			t.same("a key ends the app", await t.session.screen.until(() => !t.session.isAlive, 3000));
			t.same("its code", t.session.screen.ended?.ended);
			if (t.app !== "blood") return;
			t.check("no folder is left", leftFolders(t).join(", "));
			await t.reopen();
			await openEditor(t);
			const pid = Number(read(t, "editor-pid"));
			t.session.screen.signal("SIGTERM");
			const found = await t.session.exited();
			t.check("the app ends", found.hasEnded ? "" : "it still runs");
			t.check("the terminal is as before", found.leftovers.join(", "));
			t.check("the editor ends too", isRunning(pid) || found.processes.length > 0 ? found.processes.join(", ") : "");
			t.check("no folder is left after a signal", leftFolders(t).join(", "));
		},
	},
	"external editor and a tool question": {
		options: { ...options, approves: false },
		pi: false,
		async run(t) {
			const { screen } = t.session;
			const count = () => t.mock.requests.length;
			t.mock.isHeld = true;
			await t.session.command("use slow bash");
			await t.sees("Using a tool.");
			await whileOpen(t, async () => {
				t.mock.isHeld = false;
				await screen.until(() => false, questionMs);
			});
			await t.sees("Allow bash?");
			t.check("the question is unanswered", count() === 1 ? "" : `${count()} requests`);
			t.send(ctrl("g"));
			await t.settle(busyMs);
			t.check("the key opens no editor over the question", screen.text().includes("Allow bash?") && screen.terminal.buffer.active.type === "alternate" ? "" : screen.text().trimEnd());
			t.check("the question is still unanswered", count() === 1 ? "" : `${count()} requests`);
			t.send("y");
			await t.sees("tool-finished");
			await t.sees("second line");
			t.check("the chat works", await t.session.chatWorks());
		},
	},
	"external editor during a retry countdown": {
		options: { ...options, settings: { retry: { baseDelayMs: retryMs } } },
		answer({ count }, reply) {
			if (count === 1) { reply.refuse(529, "overloaded"); return; }
			reply.text("Second attempt.");
			reply.end();
		},
		async run(t) {
			await t.session.command("try please");
			await t.sees("Retrying (1/");
			await whileOpen(t, async () => t.check("it is asked again meanwhile", (await t.session.screen.until(() => t.mock.requests.length === 2, 4000)) ? "" : "no second request"));
			await t.sees("Second attempt.");
			await t.settle();
			t.same("afterwards", t.session.snapshot().rows.filter((row) => !row.startsWith(" Error: ")));
		},
	},
	"external editor during /compact": {
		options,
		async run(t) {
			await t.say("say one");
			await t.say("say two");
			const count = t.mock.requests.length;
			t.mock.isHeld = true;
			await t.session.command("/compact");
			t.check("the summary is asked for", (await t.session.screen.until(() => t.mock.requests.length > count, 4000)) ? "" : "no request");
			await whileOpen(t, async () => {
				t.mock.isHeld = false;
				await t.session.screen.until(() => false, summaryMs);
			});
			await t.sees("Compacted");
			await t.settle();
			t.matchesPi("afterwards");
			t.check("the chat works", await t.session.chatWorks());
		},
	},
	"external editor during a Claude reply": {
		options: { files: { ...files, "fake/start-delay": "0" }, settings: { defaultProvider: "pi-claude-cli", defaultModel: "claude-haiku-4-5" } },
		noScreen: true,
		pi: false,
		async run(t) {
			const place = t.place();
			Object.assign(place.env, options.env, { PI_CLAUDE_CLI_COMMAND: fakeClaude, FAKE_CLAUDE_DIR: join(place.home, "fake") });
			t.session = await t.open({ place, waits: false });
			await t.session.screen.first;
			await t.settle();
			await t.session.command("drip");
			await t.sees("streaming-now", 8000);
			const ends = () => t.session.screen.text().split("end.").length;
			const before = ends();
			await whileOpen(t, () => t.session.screen.until(() => false, dripMs));
			t.check("the reply went on", (await t.session.screen.until(() => ends() > before, 1000)) ? "" : t.session.screen.text().trimEnd());
			await t.sees("second line");
			t.send("\x1b");
			t.check("Escape stops it", (await t.session.screen.until(() => !t.session.screen.text().includes("Working"), 3000)) ? "" : "it goes on");
			await t.press(ctrl("c"));
			const found = await t.session.quit();
			t.check("no process is left", found.hasEnded ? found.processes.join(", ") : "it did not quit");
		},
	},
	"external editor and an extension window": {
		options: { ...options, extensions: { panel: "panel" } },
		async run(t) {
			await t.session.panel([{ id: "strip", place: "aboveEditor", steps: [{ after: "strip", do: "change" }] }, { id: "one", options: { width: 30 }, after: "one" }], { waits: false });
			await t.sees("strip ");
			t.session.forget();
			await whileOpen(t, async () => {
				t.session.release("strip");
				await t.event((entry) => entry.step === "change", 4000);
				t.session.release("one");
				await t.session.screen.until(() => false, questionMs);
			});
			await t.sees("one ");
			await t.settle();
			t.matchesPi("the window came meanwhile");
			t.check("it got no key of the editor", t.session.keys().length === 0 ? "" : JSON.stringify(t.session.keys()));
			t.send(ctrl("g"));
			await t.event((entry) => entry.key === ctrl("g"), 2000);
			await t.settle();
			t.same("the key belongs to the window", t.session.keys());
			t.matchesPi("no editor over the window");
			t.send("Q");
			await t.session.screen.until(() => !t.session.screen.text().includes("one "), 3000);
			await t.settle();
			t.matchesPi("the window is closed");
		},
	},
};
