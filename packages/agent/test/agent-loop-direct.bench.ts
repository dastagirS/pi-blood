import type {
	AssistantMessage,
	AssistantMessageEvent,
	AssistantMessageEventStream,
	Message,
	Model,
} from "@earendil-works/pi-ai";
import { obj, str } from "@earendil-works/pi-schema";
import { bench, describe } from "vitest";
import * as typescript from "../src/agent-loop.ts";
import type {
	AgentContext,
	AgentLoopConfig,
	AgentMessage,
	AgentTool,
	AgentToolResult,
	AgentTurnDecision,
	StreamFn,
} from "../src/types.ts";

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

const usage: NonNullable<AssistantMessage["usage"]> = {
	input: 0,
	output: 0,
	cacheRead: 0,
	cacheWrite: 0,
	totalTokens: 0,
	cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 },
};

function assistantMessage(
	content: AssistantMessage["content"],
	stopReason: AssistantMessage["stopReason"],
): AssistantMessage {
	return {
		role: "assistant",
		content,
		api: "openai-responses",
		provider: "openai",
		model: "mock",
		usage,
		stopReason,
		timestamp: 0,
	};
}

const doneEvent: Promise<IteratorResult<AssistantMessageEvent>> = Promise.resolve({
	done: true,
	value: undefined as unknown as AssistantMessageEvent,
});

function staticStreamFn(message: AssistantMessage): StreamFn {
	const iterator: AsyncIterator<AssistantMessageEvent> = {
		next: () => doneEvent,
	};
	const result = Promise.resolve(message);
	const stream = {
		[Symbol.asyncIterator]: () => iterator,
		result: () => result,
	} as unknown as AssistantMessageEventStream;
	return () => stream;
}

const convertToLlm = (messages: AgentMessage[]): Message[] => messages as unknown as Message[];
const noopEmit = () => {};

const textMessage = assistantMessage([{ type: "text", text: "hi" }], "stop");
const toolCallMessage = assistantMessage(
	[{ type: "toolCall", id: "call_1", name: "echo", arguments: { value: "x" } }],
	"toolUse",
);
const textStreamFn = staticStreamFn(textMessage);
const toolStreamFn = staticStreamFn(toolCallMessage);

const toolSchema = obj({ value: str() });
const toolResult: AgentToolResult<{ value: string }> = {
	content: [{ type: "text", text: "echoed: x" }],
	details: { value: "x" },
};
const echoTool: AgentTool<typeof toolSchema, { value: string }> = {
	name: "echo",
	label: "Echo",
	description: "Echo tool",
	parameters: toolSchema,
	async execute() {
		return toolResult;
	},
};

const prompts: AgentMessage[] = [{ role: "user", content: "hello", timestamp: 0 }];
const tools: AgentTool[] = [echoTool];
const textContext: AgentContext = { messages: [] };
const toolContext: AgentContext = { messages: [], tools };
const textConfig: AgentLoopConfig = { model, convertToLlm };
const endDecision: AgentTurnDecision = { action: "end" };
const toolConfig: AgentLoopConfig = {
	model,
	convertToLlm,
	finishTurn: () => endDecision,
};

describe("direct minimal host", () => {
	bench("typescript single text turn", async () => {
		await typescript.runAgentLoop(prompts, textContext, textConfig, noopEmit, undefined, textStreamFn);
	});
	bench("typescript tool turn", async () => {
		await typescript.runAgentLoop(prompts, toolContext, toolConfig, noopEmit, undefined, toolStreamFn);
	});
});
