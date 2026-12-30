import { readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { check, finish, home, run } from "./lab.mjs";
import { at, linesOf, reply, sessionText, user } from "./saved-session.mjs";

const asked = [user("one")];
const answered = [user("one"), reply("first")];
const change = (provider, modelId) => ({ type: "model_change", provider, modelId });
const level = (thinkingLevel) => ({ type: "thinking_level_change", thinkingLevel });
const none = { defaultProvider: undefined, defaultModel: undefined };
const cases = [
	["no model entry", asked],
	["no model entry, another default", asked, { settings: { defaultModel: "mock-b" } }],
	["no model entry and no default", asked, { settings: none }],
	["no model entry and an unknown default", asked, { settings: { defaultModel: "gone" } }],
	["no model entry and a default level", asked, { settings: { defaultThinkingLevel: "high" } }],
	["no model entry and a level for the model", asked, { settings: { modelThinkingLevels: { "mock/mock-a": "low" } } }],
	["no model entry but a level", [level("high"), ...asked]],
	["no model entry but a reply", answered, { settings: { defaultModel: "mock-b" } }],
	["no model entry and --model", asked, { args: ["--model", "mock/mock-b"] }],
	["no model entry and --thinking", asked, { args: ["--thinking", "high"] }],
	["an unknown model", [change("mock", "gone"), ...asked]],
	["an unknown model and no default", [change("mock", "gone"), ...asked], { settings: none }],
	["an unknown provider", [change("nowhere", "gone"), ...asked]],
	["a file with only its header", []],
];

function textWithout(work, messages) {
	const [header, , , ...rest] = linesOf(sessionText(work, messages));
	const lines = [header];
	for (const entry of rest) lines.push({ ...entry, parentId: lines.length > 1 ? lines.at(-1).id : null, timestamp: at });
	return `${lines.map((line) => JSON.stringify(line)).join("\n")}\n`;
}

try {
	for (const [name, messages, { settings, args = [] } = {}] of cases) {
		const found = [];
		for (const isPi of [false, true]) {
			const place = home("http://127.0.0.1:9/v1", { settings });
			const path = join(place.folder, "saved.jsonl");
			const text = textWithout(place.work, messages);
			writeFileSync(path, text);
			const { bodies, code, out, err } = await run(isPi, "plain", ["--session", path, ...args, "-p", "hi"], { place });
			const after = readFileSync(path, "utf8");
			const added = linesOf(after).slice(linesOf(text).length).map((entry) => [entry.type, entry.modelId ?? entry.thinkingLevel ?? entry.message?.role]);
			found.push({ code, out, err: err.trim(), model: bodies.at(-1)?.model, effort: bodies.at(-1)?.reasoning_effort, added, isKept: after.startsWith(text) });
		}
		const [own, theirs] = found.map((item) => JSON.stringify(item));
		check(name, found[0].isKept && found[0].model !== undefined && own === theirs, `  app ${own}\n  pi  ${theirs}`);
	}
} finally {
	finish();
}
