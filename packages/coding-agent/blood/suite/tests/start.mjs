import { existsSync, readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { linesOf } from "../saved-session.mjs";
import { sleep } from "../screen.mjs";

const mcpServer = join(import.meta.dirname, "../../mcp/test/mock-stdio.mjs");
const slowSeconds = 1.5;
const earlyMs = 1000;
const limitMs = 15000;
const print = 'echo "$PI_SESSION_ID|$PI_SESSION_FILE|$PI_PROVIDER|$PI_MODEL|$PI_REASONING_LEVEL|$PI_CODING_AGENT_DIR|$PI_OFFLINE"';
const slowExtension = `export default async function (pi) {
	await new Promise((done) => setTimeout(done, ${slowSeconds * 1000}));
	pi.registerTool({ name: "late", label: "late", description: "late", parameters: { type: "object", properties: {} }, execute: async () => ({ content: [] }) });
	pi.on("tool_call", () => undefined);
}
`;
const slowServer = { mcpServers: { slow: { command: "/bin/sh", args: ["-c", `sleep ${slowSeconds}; exec "$0" "$1" normal`, process.execPath, mcpServer], exposure: "direct", toolExposure: { "*": "hidden", echo: "direct" } } } };
const extension = { "agent/extensions/late.js": slowExtension };
const server = { "agent/mcp.json": slowServer };
const outer = Object.fromEntries(["SESSION_ID", "SESSION_FILE", "PROVIDER", "MODEL", "REASONING_LEVEL"].map((name) => [`PI_${name}`, "outer"]));

const prompts = (t) => t.mock.requests.filter(({ role }) => role === "user").map(({ text }) => t.session.place.plain(text));
const reaches = (t, count) => t.session.screen.until(() => prompts(t).length >= count, limitMs);
const hasTool = (t, name) => t.mock.requests[0]?.tools.includes(name);
const savedKinds = ({ agent }) => {
	const folder = join(agent, "sessions");
	const files = existsSync(folder) ? readdirSync(folder, { recursive: true }).filter((name) => name.endsWith(".jsonl")) : [];
	return files.flatMap((name) => linesOf(readFileSync(join(folder, name), "utf8"))).map((entry) => entry.message?.role ?? entry.type).filter((kind) => kind !== "session_info");
};

async function start(t, args) {
	t.session = await t.open({ args, waits: false });
	await t.session.screen.first;
}

function variables(text, agent) {
	const [id, file, ...rest] = text.trim().split("|");
	return { hasId: id.length > 0 && id !== "outer", hasFile: file.startsWith(`${agent}/sessions/`) && file.endsWith(`_${id}.jsonl`), outer: [id, file].map((value) => value === "outer"), rest: rest.map((value) => value.replace(agent, "<agent>")) };
}

export const defaults = { noScreen: true };
export const tests = {
	"prompts of the command line keep their order": { options: { files: { "work/note.txt": "a note\n" } }, async run(t) {
		await start(t, ["@note.txt", "first", "second", "third"]);
		await reaches(t, 3);
		await t.settle();
		t.check("three are sent", prompts(t).length === 3 ? "" : JSON.stringify(prompts(t)));
		t.same("prompts", prompts(t));
	} },
	"a prompt waits for the question about trust": { options: { files: { "work/.pi/extensions/late.js": slowExtension } }, async run(t) {
		await start(t, ["after the question"]);
		await t.sees("Trust project folder?", limitMs);
		await sleep(earlyMs);
		const early = prompts(t).length;
		t.send("\r");
		await reaches(t, 1);
		t.check("nothing is sent before the answer", early === 0 ? "" : `${early} prompts`);
		t.same("answer", { early, prompts: prompts(t), hasTool: hasTool(t, "late") });
	} },
	...Object.fromEntries([["an extension", extension, "late"], ["an MCP server", server, "mcp__slow__echo"], ["both", { ...extension, ...server }, "late"]].flatMap(([name, files, tool]) => [
		[`a prompt of the command line waits for ${name}`, { options: { files }, async run(t) {
			await start(t, ["with something slow"]);
			await reaches(t, 1);
			t.check("the tool is there", hasTool(t, tool) ? "" : "it is missing");
			t.same("answer", { prompts: prompts(t), tools: t.mock.requests[0]?.tools.toSorted() });
		} }],
		[`a typed prompt waits for ${name}`, { options: { files }, async run(t) {
			await start(t, []);
			await t.settle();
			await t.session.command("early question");
			await reaches(t, 1);
			await t.session.screen.until(() => savedKinds(t.session.place).includes("assistant"), limitMs);
			t.same("answer", { tools: t.mock.requests[0]?.tools.toSorted(), saved: savedKinds(t.session.place) });
		} }],
	])),
	"Escape goes on to the next prompt": async (t) => {
		await start(t, ["hang please", "after it"]);
		await t.sees("Partial answer", limitMs);
		await sleep(earlyMs);
		const early = prompts(t).length;
		t.send("\x1b");
		await reaches(t, 2);
		t.same("answer", { early, prompts: prompts(t) });
	},
	...Object.fromEntries([["an MCP server", "never sent", server], ["an extension", "Loading extensions", extension]].map(([name, sign, files]) => [`Escape stops a prompt that waits for ${name}`, { pi: false, options: { files }, async run(t) {
		await start(t, ["never sent"]);
		await t.sees(sign, limitMs);
		t.send("\x1b");
		await sleep(slowSeconds * 2000);
		t.check("it is not sent", prompts(t).length === 0 && t.session.screen.text().includes("aborted") ? "" : t.session.screen.text());
	} }])),
	"variables of commands": {
		options: { env: { ...outer, PI_OFFLINE: "" } },
		answer({ last, text }, reply) {
			const isAsked = last.role === "user" && text.includes("variables");
			reply.text("Reply.");
			if (isAsked) reply.call("bash", { command: `${print} > model.txt` });
			reply.end(isAsked ? "tool_calls" : "stop");
		},
		async run(t) {
			await start(t, ["--offline", "variables please"]);
			await t.session.screen.until(() => t.mock.requests.length >= 2, limitMs);
			await t.settle();
			const { agent, work } = t.session;
			await t.session.command(`!${print} > user.txt`);
			const file = join(work, "user.txt");
			await t.session.screen.until(() => existsSync(file) && readFileSync(file, "utf8").endsWith("\n"), limitMs);
			t.same("answer", Object.fromEntries(["model", "user"].map((name) => [name, variables(readFileSync(join(work, `${name}.txt`), "utf8"), agent)])));
		},
	},
};
