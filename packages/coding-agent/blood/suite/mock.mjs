import { createServer } from "node:http";
import { replies } from "./code-samples.mjs";
import { sleep } from "./screen.mjs";

const wordPauseMs = 15;
const replyWords = 8000;
const summaryMs = 1000;
const slowToolMs = 300;
const heldEveryMs = 5;
const markdown = "# Title\n\nHello **bold**, *italic* and `code` with a [link](https://example.com).\n\n- one\n- two\n  - nested\n\n1. first\n2. second\n\n> quoted text\n\n```js\nconst answer = 42;\n```\n\n| Name | Value |\n| --- | --- |\n| a | 1 |\n";

export const contentText = (content) => (typeof content === "string" ? content : (content ?? []).map((part) => part.text ?? "").join(""));

class Reply {
	constructor(response) { this.response = response; }

	get isGone() { return this.response.destroyed; }

	send(delta, reason = null, usage) {
		if (!this.response.headersSent) this.response.writeHead(200, { "content-type": "text/event-stream" });
		this.response.write(`data: ${JSON.stringify({ id: "c", object: "chat.completion.chunk", created: 1, model: "mock-a", choices: [{ index: 0, delta, finish_reason: reason }], usage })}\n\n`);
	}

	text(content) { this.send({ role: "assistant", content }); }
	think(content) { this.send({ role: "assistant", reasoning_content: content }); }

	call(name, args, index = 0, id = `call_${index + 1}`) {
		this.send({ tool_calls: [{ index, id, type: "function", function: { name, arguments: typeof args === "string" ? args : JSON.stringify(args) } }] });
	}

	more(args, index = 0) { this.send({ tool_calls: [{ index, function: { arguments: args } }] }); }

	end(reason = "stop", output = 34) {
		this.send({}, reason, { prompt_tokens: 1200, completion_tokens: output, total_tokens: 1200 + output });
		this.response.end("data: [DONE]\n\n");
	}

	refuse(status, message) { this.response.writeHead(status, { "content-type": "application/json" }).end(JSON.stringify({ error: { message } })); }
	wait() { this.response.writeHead(200, { "content-type": "text/event-stream" }).flushHeaders(); }
}

async function usual({ last, text, count, released }, reply) {
	const isUser = last.role === "user";
	const wanted = isUser ? /^use (slow )?(\w+)(?: (\{.*\}))?/s.exec(text) : null;
	if (wanted) {
		reply.text("Using a tool.");
		if (wanted[1]) { await sleep(slowToolMs); await released(); }
		reply.call(wanted[2], wanted[3] ?? (wanted[2] === "bash" ? { command: "echo command-ran" } : {}), 0, `call_${count}`);
		reply.end("tool_calls");
	} else if (isUser && text.startsWith("stream")) {
		reply.text("streaming-now ");
		for (let index = 0; index < replyWords && !reply.isGone; index += 1) {
			reply.send({ content: index % 40 === 39 ? "end.\n\n" : "some reply words " });
			await sleep(wordPauseMs);
		}
		reply.end();
	} else if (text.includes("<conversation>") || /summar/i.test(text)) {
		await sleep(summaryMs);
		await released();
		reply.text("SUMMARY-DONE");
		reply.end();
	} else if (isUser && text.includes("fail please")) reply.refuse(400, "The mock refused this request");
	else if (isUser && text.includes("think please")) {
		reply.think("First thought.\nSecond thought.");
		reply.send({ content: "Thought about it." });
		reply.end();
	} else if (isUser && text.includes("hang please")) reply.text("Partial answer");
	else if (isUser && text.includes("wait please")) reply.wait();
	else if (isUser && text.includes("code please")) { reply.text(replies); reply.end(); }
	else if (isUser && text.includes("markdown please")) { reply.text(markdown); reply.end(); }
	else {
		reply.text(last.role === "tool" ? "tool-finished" : `heard ${text.split(" ").at(-1).slice(0, 40)}`);
		reply.end();
	}
}

/** While `isHeld` is set, slow tool calls and summaries wait. */
export async function startMock(answer = usual) {
	const requests = [];
	const server = createServer((request, response) => {
		let body = "";
		request.on("data", (data) => { body += data; });
		request.on("end", async () => {
			const sent = JSON.parse(body);
			const last = sent.messages.at(-1);
			const text = contentText(last.content);
			requests.push({ role: last.role, text, whole: body, messages: sent.messages, tools: (sent.tools ?? []).map((tool) => tool.function.name), body: sent });
			const reply = new Reply(response);
			const failed = await Promise.resolve().then(() => answer({ released: async () => { while (mock.isHeld && !reply.isGone) await sleep(heldEveryMs); }, last, text, count: requests.length, requests, messages: sent.messages }, reply)).then(() => null, (cause) => cause);
			if (failed && !reply.isGone) { requests.failure ??= failed; response.destroy(); }
		});
	});
	await new Promise((done) => server.listen(0, "127.0.0.1", done));
	const mock = { isHeld: false, url: `http://127.0.0.1:${server.address().port}/v1`, requests, close: () => { server.closeAllConnections(); server.close(); } };
	return mock;
}
