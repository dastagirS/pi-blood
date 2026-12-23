import {
	type AssistantMessage,
	type AssistantMessageEventStream,
	createAssistantMessageEventStream,
	type Message,
	type Model,
} from "@earendil-works/pi-ai";
import { bench, describe } from "vitest";
import * as typescript from "../src/agent-loop.ts";
import * as blood from "../src/agent-loop-blood.ts";
import type { AgentContext, AgentLoopConfig, AgentMessage, StreamFn } from "../src/types.ts";

const model: Model<"openai-responses"> = {
	id: "mock",
	name: "mock",
	api: "openai-responses",
	provider: "openai",
	baseUrl: "https://example.invalid",
	reasoning: false,
	input: ["text"],
	cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 },
	contextWindow: 8192,
	maxTokens: 2048,
};

function createUsage(): AssistantMessage["usage"] {
	return {
		input: 0,
		output: 0,
		cacheRead: 0,
		cacheWrite: 0,
		totalTokens: 0,
		cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 },
	};
}

function createPartial(text: string): AssistantMessage {
	return {
		role: "assistant",
		content: [{ type: "text", text }],
		api: "openai-responses",
		provider: "openai",
		model: "mock",
		usage: createUsage(),
		stopReason: "stop",
		timestamp: 0,
	};
}

const finalMessage = createPartial("hi");

const streamFn: StreamFn = () => {
	const stream: AssistantMessageEventStream = createAssistantMessageEventStream();
	stream.push({ type: "start", partial: createPartial("") });
	stream.push({ type: "text_start", contentIndex: 0, partial: createPartial("") });
	stream.push({ type: "text_delta", contentIndex: 0, delta: "hi", partial: createPartial("hi") });
	stream.push({ type: "text_end", contentIndex: 0, content: "hi", partial: createPartial("hi") });
	stream.push({ type: "done", reason: "stop", message: finalMessage });
	return stream;
};

const config: AgentLoopConfig = {
	model,
	convertToLlm: (messages: AgentMessage[]) =>
		messages.filter(
			(message): message is Message =>
				message.role === "system" ||
				message.role === "user" ||
				message.role === "assistant" ||
				message.role === "toolResult",
		),
};

const prompt: AgentMessage = { role: "user", content: "hello", timestamp: 0 };

async function runLoop(implementation: { runAgentLoop: typeof typescript.runAgentLoop }): Promise<void> {
	const context: AgentContext = { messages: [] };
	await implementation.runAgentLoop([prompt], context, config, () => {}, undefined, streamFn);
}

describe("agent loop single text turn", () => {
	bench("typescript", async () => {
		await runLoop(typescript);
	});
	bench("blood", async () => {
		await runLoop(blood);
	});
});
