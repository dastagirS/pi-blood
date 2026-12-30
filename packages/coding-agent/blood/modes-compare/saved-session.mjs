export const at = "2026-01-02T03:04:05.000Z";
const usage = { input: 1, output: 1, cacheRead: 0, cacheWrite: 0, totalTokens: 2, cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 } };
const declared = (name) => ({ name, description: `saved ${name}`, parameters: { type: "object", properties: {} } });
export const names = (text) => text.split(" ").filter(Boolean);
export const system = (added, removed = [], sections) => ({ role: "system", content: "", ...(sections ? { sections } : {}), ...(added.length ? { toolsAdded: added.map(declared) } : {}), ...(removed.length ? { toolsRemoved: removed.map((name) => ({ name })) } : {}) });
export const user = (text) => ({ role: "user", content: [{ type: "text", text }] });
export const reply = (text) => ({ role: "assistant", content: [{ type: "text", text }], api: "openai-completions", provider: "mock", model: "mock-a", usage, stopReason: "stop" });
export const saved = (text) => [system(names(text)), user("one"), reply("first")];
export const idAt = (index) => (index + 2).toString(16).padStart(8, "0");

export function sessionText(work, messages, id = "saved") {
	const lines = [{ type: "session", version: 3, id, timestamp: at, cwd: work }, { type: "model_change", id: "000000ff", parentId: null, timestamp: at, provider: "mock", modelId: "mock-a" }, { type: "thinking_level_change", id: "000000fe", parentId: "000000ff", timestamp: at, thinkingLevel: "medium" }];
	for (const { parent, ...message } of messages) {
		const entry = { id: (lines.length - 1).toString(16).padStart(8, "0"), parentId: parent ?? lines.at(-1).id, timestamp: at };
		lines.push(message.type ? { ...message, ...entry } : { type: "message", ...entry, message: { ...message, timestamp: lines.length } });
	}
	return `${lines.map((line) => JSON.stringify(line)).join("\n")}\n`;
}

const sharedNames = { run_command: "bash", list: "ls" };
const nameOf = (item) => sharedNames[item.function?.name ?? item.name] ?? item.function?.name ?? item.name;
export const offered = (body) => (body ? (body.tools ?? []).map(nameOf).sort().join(" ") : "no request");
export const linesOf = (text) => text.trimEnd().split("\n").map((line) => JSON.parse(line));
