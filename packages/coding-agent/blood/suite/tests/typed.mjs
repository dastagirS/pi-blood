import { existsSync } from "node:fs";
import { join } from "node:path";
import { keys } from "../lab.mjs";
import { sleep } from "../screen.mjs";

const delays = [0, 1, 5, 50];
const paste = (text) => `\x1b[200~${text}\x1b[201~`;
const lineClear = "\x15";
const guardMs = 450;
const humanMs = 30;
const typingRounds = 3;
const notes = { "work/notes.txt": "alpha\nbeta\n" };
const asker = `export default function (pi) {
	pi.registerCommand("ask", { description: "Asks twice", handler: async (_, ctx) => {
		const first = await ctx.ui.confirm("First?", "one");
		const second = await ctx.ui.confirm("Second?", "two");
		ctx.ui.notify(\`answers \${first} \${second}\`);
	} });
	pi.registerCommand("both", { description: "Asks both at once", handler: async (_, ctx) => {
		const answers = await Promise.all([ctx.ui.confirm("First?", "one"), ctx.ui.confirm("Second?", "two")]);
		ctx.ui.notify(\`answers \${answers.join(" ")}\`);
	} });
	pi.registerCommand("quick", { description: "Prints", handler: async (_, ctx) => { ctx.ui.notify("quick-ran"); } });
}
`;
const asks = { files: { "agent/extensions/ask.js": asker } };

const typedAt = (t, first, second, rest) => t.session.screen.press(rest === 0 ? [{ data: `${first}${second}` }] : [{ data: first }, { data: second, rest }]);

const after = (command, text, { before = async () => {}, sign, ready, compare = (t, name) => t.matchesPi(name), rests = delays, options = {}, needsSearchTools = false } = {}) => ({
	options,
	needsSearchTools,
	async run(t) {
		for (const rest of rests) {
			if (rest !== rests[0]) await t.reopen();
			await before(t);
			for (let round = 0; round < typingRounds; round += 1) {
				t.send(command);
				if (!ready || await t.session.screen.shows(ready, 1000)) break;
				t.send(lineClear);
			}
			await t.settle();
			await typedAt(t, keys.enter, text, rest);
			if (sign) await t.sees(sign);
			await t.sees(text.replace(/\x1b\[20[01]~/g, "").split("\n").at(-1));
			await t.settle();
			compare(t, `${rest} ms`);
		}
	},
});
const talked = async (t) => { await t.say("hi there"); await t.sees("heard there"); await t.settle(); };

export const tests = {
	prompt: after("say one", "next words", { sign: "heard one" }),
	"prompt that calls a tool": after("use bash", "next words", { sign: "tool-finished" }),
	"command that prints": after("/name", "next words"),
	"command that opens a picker": after("/settings", "theme"),
	"model picker": after("/model", "mock-b", { compare: (t, name) => t.same(name, t.session.screen.lines().filter((line) => line.includes("mock-b"))) }),
	"/new": after("/new", "next words", { before: talked, sign: "New session started" }),
	"/reload": after("/reload", "next words", { sign: "Reloaded", rests: delays.slice(1) }),
	"text in one write with the Enter of /reload": { pi: false, async run(t) {
		t.send("/reload");
		await t.settle();
		t.send("\rnext words");
		await t.sees("Reloaded");
		await t.sees("next words");
	} },
	"/compact": after("/compact", "next words", { before: async (t) => { await talked(t); await talked(t); }, sign: "Compacted" }),
	"extension command": after("/quick", "next words", { options: asks, sign: "quick-ran" }),
	"shell command": after("!echo from-the-shell", "next words", { sign: "from-the-shell" }),
	"command completion": after("/nam", "next words", { ready: "Set session" }),
	"file completion": after("@no", "next words", { options: { files: notes }, needsSearchTools: true, ready: "notes.txt" }),
	paste: after("say one", paste("two\nlines"), { sign: "heard one" }),
	"several lines in one write": async (t) => {
		t.send("say a\rsay b\rsay c\r");
		await t.sees("heard c");
		await t.settle();
		t.same("requests", t.mock.requests.map((request) => request.text));
		t.matchesPi("end");
	},
	"characters cut in the middle": async (t) => {
		const bytes = [...Buffer.from("漢🙂é")].map((byte) => (byte < 128 ? String.fromCharCode(byte) : String.fromCharCode(0xdc00 + byte)));
		await t.session.screen.press([{ data: "say one\r" }, ...bytes.map((data) => ({ data, rest: 5 }))]);
		await t.sees("heard one");
		await t.sees("漢🙂é");
		await t.settle();
		t.matchesPi("end");
	},
	"escape sequences cut in the middle": async (t) => {
		await t.session.screen.press([{ data: "say one\rab\x1b[" }, { data: "DX", rest: 5 }]);
		await t.sees("heard one");
		await t.sees("aXb");
		await t.settle();
		t.matchesPi("end");
	},
	"Escape and text in one write during a reply": async (t) => {
		await t.session.command("hang please");
		await t.sees("Partial answer");
		t.send("\x1b[27unext words");
		await t.sees("Operation aborted");
		await t.sees("next words");
		await t.settle();
		t.matchesPi("end");
	},
	"two questions of an extension": { options: asks, async run(t) {
		for (const rest of delays) {
			if (rest !== delays[0]) await t.reopen();
			await t.session.command("/ask");
			await t.sees("First?");
			await t.settle();
			await typedAt(t, keys.enter, keys.enter, rest);
			await t.session.screen.until(() => /Second\?|answers/.test(t.session.screen.text()));
			await t.settle();
			const waits = t.session.screen.text().includes("Second?");
			if (rest === 0) t.check("0 ms: the second one waits", waits ? "" : "a key typed before answered it");
			else if (waits && t.app !== "pi" && rest < humanMs) t.known(`${rest} ms: both are answered`, "the key came before the extension opened the second one, which waits");
			else t.check(`${rest} ms: both are answered`, waits ? "the second Enter is lost" : "");
			if (waits) {
				await sleep(guardMs);
				t.send(keys.enter);
			}
			await t.sees("answers true true");
		}
	} },
	"two questions that wait together": { pi: false, options: asks, async run(t) {
		await t.session.command("/both");
		await t.sees("First?");
		await t.settle();
		t.send("\r\ryes");
		await t.sees("Second?");
		await sleep(guardMs);
		t.check("the second one waits", t.session.screen.text().includes("Second?") ? "" : "a key typed before answered it");
		t.send(keys.enter);
		await t.sees("answers true true");
		await t.sees("yes");
	} },
	"text in one write with the answer to a question": { options: asks, async run(t) {
		await t.session.command("/ask");
		await t.sees("First?");
		await t.settle();
		t.send("\rnext words");
		await t.sees("Second?");
		await t.settle();
		t.send(keys.enter);
		await t.sees("answers true true");
		await t.sees("next words");
		await t.settle();
		t.matchesPi("end");
	} },
	"two questions of the app": { pi: false, options: { approves: false }, answer({ last }, reply) {
		if (last.role === "tool") { reply.text("tool-finished"); reply.end(); return; }
		for (const [index, name] of ["one", "two"].entries()) reply.call("bash", { command: `echo ran >> ${name}.log` }, index);
		reply.end("tool_calls");
	}, async run(t) {
		const ran = (name) => existsSync(join(t.session.work, `${name}.log`));
		await t.session.command("run both");
		await t.sees("Allow bash?");
		await sleep(guardMs);
		t.send("y\ryes y");
		t.check("the first one is answered", (await t.session.screen.until(() => ran("one"), 3000)) ? "" : "it did not run");
		await t.sees("Allow bash?");
		await sleep(guardMs);
		t.check("the second one waits", ran("two") ? "a key typed before answered it" : "");
		t.send("y");
		await t.sees("tool-finished");
		t.check("the second one can be answered", ran("two") ? "" : "it did not run");
		await t.sees("yes y");
	} },
};
