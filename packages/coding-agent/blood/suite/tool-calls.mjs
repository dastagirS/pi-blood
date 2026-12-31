import { lstatSync, readdirSync, readFileSync, readlinkSync } from "node:fs";
import { join } from "node:path";

const nameLength = 110;
const readableBit = 0o400;
const permissionBits = 0o777;
const isSearch = (name) => name === "grep" || name === "find";
const isBitmap = (args) => /bmp/.test(typeof args === "string" ? args : JSON.stringify(args));

export function answer(_request, reply) {
	const call = this.calls[this.asked];
	if (!call) { reply.text("done"); reply.end(); return; }
	reply.call(call[0], call[1], 0, `call_${this.asked}`);
	this.asked += 1;
	reply.end("tool_calls");
}

const records = (text) => text.split("\n").filter(Boolean).map((line) => JSON.parse(line));

function savedResults(agent) {
	return readdirSync(join(agent, "sessions"), { recursive: true }).filter((name) => name.endsWith(".jsonl")).flatMap((name) => records(readFileSync(join(agent, "sessions", name), "utf8"))).filter((entry) => entry.message?.role === "toolResult").map((entry) => entry.message);
}

function comparable(name, args, { content, details, isError }) {
	if (isSearch(name) && details?.truncation) return { cutTo: details.truncation.totalLines, isError };
	const parts = (content ?? []).map((part) => {
		if (part.type === "image" && isBitmap(args)) return { ...part, data: "a PNG, which other encoders write with other bytes" };
		if (part.type === "text") return { ...part, text: (isSearch(name) ? part.text.split("\n").sort().join("\n") : part.text).replace(/pi-bash-[0-9a-f]{16}\.log/g, "pi-bash-ID.log").replace(/after 0(\.\d)? seconds, but/g, "after N seconds, but") };
		return part;
	});
	return { content: parts, details: details && JSON.parse(JSON.stringify(details).replace(/pi-bash-[0-9a-f]{16}\.log/g, "pi-bash-ID.log")), isError };
}

export async function callTools(t, place, calls, { tools = "read,bash,edit,write,ls,grep,find", skips = () => false, runs = {} } = {}) {
	t.calls = JSON.parse(JSON.stringify(calls).replaceAll("@WORK@", place.work));
	t.asked = 0;
	const { code, out, err } = await t.run(["--mode", "json", "--tools", tools, "go"], { place, ...runs });
	const ends = records(out).filter((record) => record.type === "tool_execution_end");
	const saved = savedResults(place.agent);
	const sent = t.mock.requests.at(-1)?.messages.filter((message) => message.role === "tool") ?? [];
	t.check("every call is answered", ends.length === calls.length && code === 0 ? "" : `${ends.length} of ${calls.length}, exit code ${code} ${err.slice(0, 300)}`);
	for (const [index, [name, args]] of calls.entries()) {
		if (skips(name, args)) continue;
		const [end, kept] = [ends[index], saved[index]];
		if (!end || !kept) continue;
		const label = `${index} ${name} ${typeof args === "string" ? args : JSON.stringify(args)}`.slice(0, nameLength);
		const event = comparable(name, args, { ...end.result, isError: end.isError });
		t.same(label, event);
		t.check(`${label}: the session file has the same`, JSON.stringify(event) === place.plain(JSON.stringify(comparable(name, args, kept))) && kept.toolName === name ? "" : JSON.stringify(kept).slice(0, 300));
		const text = JSON.stringify(sent[index]?.content ?? "");
		const wanted = (kept.content ?? []).find((part) => part.type === "text")?.text ?? "";
		if (wanted !== "") t.check(`${label}: the model gets the same`, text.includes(JSON.stringify(wanted).slice(1, -1)) ? "" : text.slice(0, 300));
	}
	return t.mock.requests[0]?.body.tools ?? [];
}

export function filesOf(folder) {
	const found = {};
	const waiting = [""];
	while (waiting.length > 0) {
		const name = waiting.pop();
		const path = join(folder, name);
		const stat = lstatSync(path);
		const mode = (stat.mode & permissionBits).toString(8);
		if (stat.isSymbolicLink()) found[name || "."] = `link ${readlinkSync(path)}`;
		else if (stat.isDirectory()) {
			found[name || "."] = `folder ${mode}`;
			for (const entry of readdirSync(path)) waiting.push(join(name, entry));
		} else found[name] = `file ${mode} ${stat.mode & readableBit ? readFileSync(path).toString("latin1") : "unreadable"}`;
	}
	return Object.fromEntries(Object.entries(found).sort(([first], [second]) => (first < second ? -1 : 1)));
}
