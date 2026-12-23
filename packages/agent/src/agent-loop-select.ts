import type { EventStream } from "@earendil-works/pi-ai";
import type { AgentEventSink, RunToolCallOptions } from "./agent-loop.ts";
import * as typescript from "./agent-loop.ts";
import * as blood from "./agent-loop-blood.ts";
import type {
	AgentContext,
	AgentEvent,
	AgentLoopConfig,
	AgentMessage,
	AgentToolCall,
	AgentToolCallOutcome,
	StreamFn,
} from "./types.ts";

function usesBlood(name: string): boolean {
	const processValue = (
		globalThis as {
			process?: { env?: Record<string, string | undefined> };
		}
	).process;
	const configured = processValue?.env?.PI_BLOOD;
	if (!configured) return false;
	for (const part of configured.split(",")) {
		const trimmed = part.trim();
		if (trimmed === "all" || trimmed === name) return true;
	}
	return false;
}

export function agentLoop(
	prompts: AgentMessage[],
	context: AgentContext,
	config: AgentLoopConfig,
	signal: AbortSignal | undefined,
	streamFn: StreamFn,
): EventStream<AgentEvent, AgentMessage[]> {
	if (usesBlood("agent-loop")) return blood.agentLoop(prompts, context, config, signal, streamFn);
	return typescript.agentLoop(prompts, context, config, signal, streamFn);
}

export function agentLoopContinue(
	context: AgentContext,
	config: AgentLoopConfig,
	signal: AbortSignal | undefined,
	streamFn: StreamFn,
): EventStream<AgentEvent, AgentMessage[]> {
	if (usesBlood("agent-loop")) return blood.agentLoopContinue(context, config, signal, streamFn);
	return typescript.agentLoopContinue(context, config, signal, streamFn);
}

export function runAgentLoop(
	prompts: AgentMessage[],
	context: AgentContext,
	config: AgentLoopConfig,
	emit: AgentEventSink,
	signal: AbortSignal | undefined,
	streamFn: StreamFn,
): Promise<AgentMessage[]> {
	if (usesBlood("agent-loop")) {
		return blood.runAgentLoop(prompts, context, config, emit, signal, streamFn);
	}
	return typescript.runAgentLoop(prompts, context, config, emit, signal, streamFn);
}

export function runAgentLoopContinue(
	context: AgentContext,
	config: AgentLoopConfig,
	emit: AgentEventSink,
	signal: AbortSignal | undefined,
	streamFn: StreamFn,
): Promise<AgentMessage[]> {
	if (usesBlood("agent-loop")) {
		return blood.runAgentLoopContinue(context, config, emit, signal, streamFn);
	}
	return typescript.runAgentLoopContinue(context, config, emit, signal, streamFn);
}

export function runToolCall(toolCall: AgentToolCall, options: RunToolCallOptions): Promise<AgentToolCallOutcome> {
	if (usesBlood("agent-loop")) return blood.runToolCall(toolCall, options);
	return typescript.runToolCall(toolCall, options);
}
