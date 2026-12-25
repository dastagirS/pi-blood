import { createServer } from "node:http";

const markdown = "# Title\n\nHello **bold**, *italic* and `code` with a [link](https://example.com).\n\n- one\n- two\n  - nested\n\n1. first\n2. second\n\n> quoted text\n\n```js\nconst answer = 42;\n```\n\n| Name | Value |\n| --- | --- |\n| a | 1 |\n";

function toolCall(tools, wanted) {
	const names = new Set(tools.map((tool) => tool.function.name));
	const shell = names.has("bash") ? "bash" : "run_command";
	const list = names.has("ls") ? "ls" : "list";
	switch (wanted) {
		case "read": return ["read", { path: "notes.txt" }];
		case "shell": return [shell, { command: "printf 'a\\nb\\nc\\n'" }];
		case "long": return [shell, { command: "seq 1 40" }];
		case "fail": return [shell, { command: "echo broken; exit 3" }];
		case "list": return [list, { path: "." }];
		case "write": return ["write", { path: "new.txt", content: "first\nsecond\n" }];
		case "edit": return ["edit", shell === "bash" ? { path: "notes.txt", edits: [{ oldText: "beta", newText: "BETA" }] } : { path: "notes.txt", old_text: "beta", new_text: "BETA" }];
		default: throw new Error(`unknown tool scenario ${wanted}`);
	}
}

export async function startMockModel() {
	const server = createServer((request, response) => {
		let body = "";
		request.on("data", (data) => { body += data; });
		request.on("end", () => {
			const { messages, tools = [] } = JSON.parse(body);
			const last = messages.at(-1);
			const text = typeof last.content === "string" ? last.content : (last.content ?? []).map((part) => part.text ?? "").join("");
			if (last.role === "user" && text.includes("fail please")) {
				response.writeHead(400, { "content-type": "application/json" });
				response.end(JSON.stringify({ error: { message: "The mock refused this request" } }));
				return;
			}
			response.writeHead(200, { "content-type": "text/event-stream" });
			const send = (delta, finish = null, usage) => response.write(`data: ${JSON.stringify({ id: "c", object: "chat.completion.chunk", created: 1, model: "mock-a", choices: [{ index: 0, delta, finish_reason: finish }], usage })}\n\n`);
			const finish = (reason) => {
				send({}, reason, { prompt_tokens: 1200, completion_tokens: 34, total_tokens: 1234 });
				response.end("data: [DONE]\n\n");
			};
			const wanted = last.role === "user" ? /tool:(\w+)/.exec(text)?.[1] : undefined;
			if (wanted) {
				const [name, args] = toolCall(tools, wanted);
				send({ role: "assistant", content: "Using a tool." });
				send({ tool_calls: [{ index: 0, id: "call_1", type: "function", function: { name, arguments: JSON.stringify(args) } }] });
				finish("tool_calls");
				return;
			}
			if (text.includes("think please")) {
				send({ role: "assistant", reasoning_content: "First thought.\nSecond thought." });
				send({ content: "Thought about it." });
			} else if (text.includes("hang please")) {
				send({ role: "assistant", content: "Partial answer" });
				return;
			} else if (text.includes("wait please")) {
				response.flushHeaders();
				return;
			} else if (text.includes("markdown please")) {
				send({ role: "assistant", content: markdown });
			} else {
				send({ role: "assistant", content: last.role === "tool" ? "The tool is done." : "A short answer." });
			}
			finish("stop");
		});
	});
	await new Promise((done) => server.listen(0, "127.0.0.1", done));
	return { url: `http://127.0.0.1:${server.address().port}/v1`, close: () => { server.closeAllConnections(); server.close(); } };
}
