import {
	type AssistantMessage,
	type AssistantMessageEvent,
	EventStream,
	type Message,
	mergeClientIdentity,
	normalizeContext,
	type SystemMessage,
	type ThinkingLevel,
	type ToolResultMessage,
	toToolDeclaration,
	validateToolArguments,
} from "@earendil-works/pi-ai";
import { type AgentEventSink, DEFAULT_AGENT_IDENTITY, type RunToolCallOptions } from "./agent-loop.ts";
import { getDefaultStreamFn } from "./stream-fn.ts";
import type {
	AgentContext,
	AgentEvent,
	AgentLoopConfig,
	AgentLoopTurnUpdate,
	AgentMessage,
	AgentTool,
	AgentToolCall,
	AgentToolCallOutcome,
	AgentToolResult,
	AgentTurnContext,
	StreamFn,
} from "./types.ts";

type ToolCallHooks = Pick<AgentLoopConfig, "beforeToolCall" | "afterToolCall" | "missingToolError">;
type FinalizedToolCallOutcome = AgentToolCallOutcome;
type PreparedToolCall = {
	kind: "prepared";
	toolCall: AgentToolCall;
	tool: AgentTool<any>;
	args: unknown;
};

interface HandleStore {
	add(value: unknown): number;
	get<T>(id: number): T;
}

function createHandleStore(): HandleStore {
	const handles = new Map<number, unknown>();
	const ids = new Map<object, number>();
	let next = 1;
	return {
		add(value) {
			if (typeof value === "object" && value !== null) {
				const existing = ids.get(value);
				if (existing !== undefined) return existing;
				const id = next;
				next += 1;
				handles.set(id, value);
				ids.set(value, id);
				return id;
			}
			const id = next;
			next += 1;
			handles.set(id, value);
			return id;
		},
		get<T>(id: number): T {
			if (!handles.has(id)) throw new Error(`Unknown blood handle ${id}`);
			return handles.get(id) as T;
		},
	};
}

interface WorkerLike {
	postMessage(message: unknown): void;
	ref(): void;
	unref(): void;
	on(event: "message", listener: (message: WorkerMessage) => void): void;
	on(event: "error", listener: (error: Error) => void): void;
	on(event: "exit", listener: (code: number) => void): void;
	terminate(): Promise<number>;
}

interface NodeWorkerThreads {
	Worker: new (source: string, options: { eval: boolean; workerData: unknown }) => WorkerLike;
}

interface NodeFs {
	readFileSync(path: URL): Uint8Array;
}

type WorkerMessage =
	| { type: "host"; seq: number; req: string }
	| { type: "done"; result: string }
	| { type: "error"; message: string };

const PROTOCOL_HEADER_BYTES = 16;
const PROTOCOL_DATA_BYTES = 64 * 1024;

const WORKER_SOURCE = `
const { parentPort, workerData } = require("node:worker_threads");
const ctrl = new Int32Array(workerData.sab, 0, 4);
const shared = new Uint8Array(workerData.sab, 16);
const decoder = new TextDecoder();
let instance = null;
let compiled = null;
let seq = 0;
function hostCall(inPtr, inLen, outPtr, outLen) {
  const memory = new Uint8Array(instance.exports.memory.buffer);
  const start = inPtr >>> 0;
  const length = inLen >>> 0;
  const request = decoder.decode(memory.subarray(start, start + length));
  seq += 1;
  const mySeq = seq;
  Atomics.store(ctrl, 0, 0);
  parentPort.postMessage({ type: "host", seq: mySeq, req: request });
  while (true) {
    const value = Atomics.load(ctrl, 0);
    if (value === mySeq) break;
    Atomics.wait(ctrl, 0, value);
  }
  const errorFlag = Atomics.load(ctrl, 2);
  const replyLength = Atomics.load(ctrl, 1);
  if (errorFlag !== 0) {
    throw new Error(decoder.decode(shared.subarray(0, replyLength)));
  }
  const outputStart = outPtr >>> 0;
  const outputCapacity = outLen >>> 0;
  if (replyLength > outputCapacity) {
    throw new Error("Blood host reply exceeds output buffer");
  }
  const reply = shared.slice(0, replyLength);
  const liveMemory = new Uint8Array(instance.exports.memory.buffer);
  liveMemory.set(reply, outputStart);
  return replyLength;
}
async function run(entry, args) {
  try {
    if (!compiled) compiled = await WebAssembly.compile(workerData.wasmBytes);
    const created = await WebAssembly.instantiate(compiled, { env: { host_call: hostCall } });
    instance = created;
    const exports = instance.exports;
    if (exports.__wasm_call_ctors) exports.__wasm_call_ctors();
    const fn = exports[entry];
    if (typeof fn !== "function") throw new Error("Missing blood entry " + entry);
    const result = fn(...args.map((value) => BigInt(value)));
    parentPort.postMessage({ type: "done", result: String(result) });
  } catch (error) {
    const message = error && error.message ? error.message : String(error);
    parentPort.postMessage({ type: "error", message });
  }
}
parentPort.on("message", (message) => {
  if (!message || message.type !== "run") return;
  seq = 0;
  Atomics.store(ctrl, 0, 0);
  void run(message.entry, message.args);
});
`;

const textEncoder = new TextEncoder();
let wasmBytesCache: Uint8Array | undefined;

function nodeModule<T>(name: string): T {
	const processValue = (
		globalThis as {
			process?: { getBuiltinModule?: (id: string) => unknown };
		}
	).process;
	if (!processValue?.getBuiltinModule) throw new Error("Blood implementation requires Node.js");
	const loaded = processValue.getBuiltinModule(name);
	if (!loaded) throw new Error(`Node builtin module ${name} is unavailable`);
	return loaded as T;
}

function wasmBytes(): Uint8Array {
	if (wasmBytesCache === undefined) {
		const fs = nodeModule<NodeFs>("node:fs");
		wasmBytesCache = fs.readFileSync(new URL("./blood/agent-loop.wasm", import.meta.url));
	}
	return wasmBytesCache;
}

function errorMessage(error: unknown): string {
	return error instanceof Error ? error.message : String(error);
}

interface ActiveRun {
	handleRequest: (request: string) => Promise<string>;
	resolve: (value: number) => void;
	reject: (error: unknown) => void;
	settled: boolean;
}

interface WorkerRecord {
	worker: WorkerLike;
	ctrl: Int32Array;
	shared: Uint8Array;
	active: ActiveRun | undefined;
	disposed: boolean;
}

const idleWorkers: WorkerRecord[] = [];

function encodeReply(record: WorkerRecord, seq: number, payload: string, isError: boolean): void {
	let bytes = textEncoder.encode(payload);
	let errorFlag = isError ? 1 : 0;
	if (bytes.length > record.shared.length) {
		bytes = textEncoder.encode("Blood host reply exceeds shared buffer");
		errorFlag = 1;
	}
	record.shared.set(bytes);
	Atomics.store(record.ctrl, 1, bytes.length);
	Atomics.store(record.ctrl, 2, errorFlag);
	Atomics.store(record.ctrl, 0, seq);
	Atomics.notify(record.ctrl, 0, 1);
}

function disposeWorker(record: WorkerRecord): void {
	if (record.disposed) return;
	record.disposed = true;
	const index = idleWorkers.indexOf(record);
	if (index >= 0) idleWorkers.splice(index, 1);
	void record.worker.terminate();
}

function settleRun(record: WorkerRecord, operation: () => void, reusable: boolean): void {
	const active = record.active;
	if (!active || active.settled) return;
	active.settled = true;
	record.active = undefined;
	if (reusable && !record.disposed) {
		record.worker.unref();
		idleWorkers.push(record);
	} else {
		disposeWorker(record);
	}
	operation();
}

function attachWorker(record: WorkerRecord): void {
	record.worker.on("message", (message) => {
		if (message.type === "host") {
			const active = record.active;
			if (!active) return;
			void active.handleRequest(message.req).then(
				(response) => encodeReply(record, message.seq, response, false),
				(error) => encodeReply(record, message.seq, errorMessage(error), true),
			);
			return;
		}
		const active = record.active;
		if (message.type === "done") {
			if (!active) return;
			const value = Number(message.result);
			settleRun(record, () => active.resolve(value), true);
			return;
		}
		if (!active) {
			disposeWorker(record);
			return;
		}
		settleRun(record, () => active.reject(new Error(message.message)), false);
	});
	record.worker.on("error", (error) => {
		const active = record.active;
		if (!active) {
			disposeWorker(record);
			return;
		}
		settleRun(record, () => active.reject(error), false);
	});
	record.worker.on("exit", (code) => {
		const active = record.active;
		if (active) {
			settleRun(
				record,
				() => active.reject(new Error(`Blood worker exited with code ${code} before a result`)),
				false,
			);
			return;
		}
		disposeWorker(record);
	});
}

function createWorkerRecord(): WorkerRecord {
	const threads = nodeModule<NodeWorkerThreads>("node:worker_threads");
	const sab = new SharedArrayBuffer(PROTOCOL_HEADER_BYTES + PROTOCOL_DATA_BYTES);
	const record: WorkerRecord = {
		worker: new threads.Worker(WORKER_SOURCE, {
			eval: true,
			workerData: { wasmBytes: wasmBytes(), sab },
		}),
		ctrl: new Int32Array(sab, 0, 4),
		shared: new Uint8Array(sab, PROTOCOL_HEADER_BYTES),
		active: undefined,
		disposed: false,
	};
	attachWorker(record);
	return record;
}

function acquireWorker(): WorkerRecord {
	while (idleWorkers.length > 0) {
		const record = idleWorkers.pop();
		if (!record || record.disposed) continue;
		record.worker.ref();
		return record;
	}
	return createWorkerRecord();
}

async function runBloodEntry(
	entry: string,
	args: number[],
	handleRequest: (request: string) => Promise<string>,
): Promise<number> {
	const record = acquireWorker();
	return await new Promise<number>((resolve, reject) => {
		const active: ActiveRun = { handleRequest, resolve, reject, settled: false };
		record.active = active;
		record.worker.postMessage({ type: "run", entry, args: args.map((value) => String(value)) });
	});
}

interface RawExecution {
	ok: boolean;
	result?: unknown;
	isError?: boolean;
	errorText?: string;
	durationMs: number;
}

interface ParallelRawResult {
	source: number;
	raw: RawExecution;
}

interface ParallelWaiter {
	resolve: (value: string) => void;
	reject: (error: unknown) => void;
}

interface HostSession {
	store: HandleStore;
	emit: AgentEventSink;
	signal: AbortSignal | undefined;
	streamFn: StreamFn;
	signatures: WeakMap<object, string>;
	parallelResults: ParallelRawResult[];
	parallelWaiters: ParallelWaiter[];
	parallelErrors: unknown[];
}

interface PreparedStream {
	iterator: AsyncIterator<AssistantMessageEvent>;
	result: () => Promise<AssistantMessage>;
}

function encodeRawResult(store: HandleStore, raw: RawExecution): string {
	if (raw.ok) {
		return `ok ${store.add(raw.result)} ${raw.isError === true ? 1 : 0} ${raw.durationMs}`;
	}
	return `error ${store.add(raw.errorText)} ${raw.durationMs}`;
}

function encodeParallelResult(store: HandleStore, result: ParallelRawResult): string {
	return `${result.source} ${encodeRawResult(store, result.raw)}`;
}

function pushParallelResult(session: HostSession, result: ParallelRawResult): void {
	const waiter = session.parallelWaiters.shift();
	if (waiter) waiter.resolve(encodeParallelResult(session.store, result));
	else session.parallelResults.push(result);
}

function pushParallelError(session: HostSession, error: unknown): void {
	const waiter = session.parallelWaiters.shift();
	if (waiter) waiter.reject(error);
	else session.parallelErrors.push(error);
}

function waitForParallelCompletion(session: HostSession): Promise<string> {
	if (session.parallelErrors.length > 0) {
		const error = session.parallelErrors.shift();
		return Promise.reject(error);
	}
	if (session.parallelResults.length > 0) {
		const result = session.parallelResults.shift();
		if (result) return Promise.resolve(encodeParallelResult(session.store, result));
	}
	return new Promise<string>((resolve, reject) => {
		session.parallelWaiters.push({ resolve, reject });
	});
}

function hexEncode(value: string): string {
	const bytes = textEncoder.encode(value);
	let out = "";
	for (const byte of bytes) {
		out += byte.toString(16).padStart(2, "0");
	}
	return out;
}

function nameToken(value: string): string {
	const encoded = hexEncode(value);
	return encoded === "" ? "-" : encoded;
}

function declarationSignature(session: HostSession, tool: AgentTool<any>): string {
	const cached = session.signatures.get(tool);
	if (cached !== undefined) return cached;
	const signature = hexEncode(JSON.stringify(toToolDeclaration(tool)));
	session.signatures.set(tool, signature);
	return signature;
}

function declarationsMatch(session: HostSession, left: AgentTool<any>, right: AgentTool<any>): boolean {
	return declarationSignature(session, left) === declarationSignature(session, right);
}

async function runRawToolExecution(
	prepared: PreparedToolCall,
	signal: AbortSignal | undefined,
	onUpdate: (partialResult: AgentToolResult<any>) => Promise<void> | void,
): Promise<RawExecution> {
	const updateEvents: Promise<void>[] = [];
	let acceptingUpdates = true;
	const startedAt = performance.now();
	const elapsed = () => Math.round(performance.now() - startedAt);
	try {
		const result = await prepared.tool.execute(
			prepared.toolCall.id,
			prepared.args as never,
			signal,
			(partialResult: AgentToolResult<any>) => {
				if (!acceptingUpdates) return;
				updateEvents.push(Promise.resolve(onUpdate(partialResult)));
			},
		);
		const durationMs = elapsed();
		acceptingUpdates = false;
		await Promise.all(updateEvents);
		return { ok: true, result, isError: result.isError === true, durationMs };
	} catch (error) {
		const durationMs = elapsed();
		acceptingUpdates = false;
		await Promise.all(updateEvents);
		return { ok: false, errorText: errorMessage(error), durationMs };
	} finally {
		acceptingUpdates = false;
	}
}

function numberToken(token: string | undefined): number {
	if (token === undefined) throw new Error("Missing blood protocol token");
	const value = Number(token);
	if (!Number.isSafeInteger(value) || value < 0) throw new Error(`Invalid blood handle token: ${token}`);
	return value;
}

function handleList(tokens: string[], start: number): { handles: number[]; next: number } {
	const count = numberToken(tokens[start]);
	if (tokens.length < start + 1 + count) throw new Error("Truncated blood handle list");
	const handles: number[] = [];
	for (let index = 0; index < count; index++) {
		handles.push(numberToken(tokens[start + 1 + index]));
	}
	return { handles, next: start + 1 + count };
}

function encodeHandleList(handles: number[]): string {
	if (handles.length === 0) return "0";
	return `${handles.length} ${handles.join(" ")}`;
}

function createSession(emit: AgentEventSink, signal: AbortSignal | undefined, streamFn: StreamFn): HostSession {
	return {
		store: createHandleStore(),
		emit,
		signal,
		streamFn,
		signatures: new WeakMap<object, string>(),
		parallelResults: [],
		parallelWaiters: [],
		parallelErrors: [],
	};
}

function errorTextResult(text: string): AgentToolResult<any> {
	return { content: [{ type: "text", text }], details: {} };
}

function findToolByName(tools: readonly AgentTool<any>[] | undefined, name: string): AgentTool<any> | undefined {
	return tools?.find((tool) => tool.name === name);
}

async function handleRequest(session: HostSession, request: string): Promise<string> {
	const tokens = request.split(" ");
	const command = tokens[0];
	const store = session.store;
	switch (command) {
		case "emit": {
			const kind = tokens[1];
			if (kind === "agent_start") {
				await session.emit({ type: "agent_start" });
				return "ok";
			}
			if (kind === "turn_start") {
				await session.emit({ type: "turn_start" });
				return "ok";
			}
			if (kind === "message_start") {
				const message = store.get<AgentMessage>(numberToken(tokens[2]));
				const snapshot = numberToken(tokens[3]) !== 0;
				await session.emit({ type: "message_start", message: snapshot ? { ...message } : message });
				return "ok";
			}
			if (kind === "message_update") {
				const assistantMessageEvent = store.get<AssistantMessageEvent>(numberToken(tokens[2]));
				const partial = store.get<AgentMessage>(numberToken(tokens[3]));
				await session.emit({ type: "message_update", assistantMessageEvent, message: { ...partial } });
				return "ok";
			}
			if (kind === "message_end") {
				const message = store.get<AgentMessage>(numberToken(tokens[2]));
				await session.emit({ type: "message_end", message });
				return "ok";
			}
			if (kind === "tool_start") {
				const toolCall = store.get<AgentToolCall>(numberToken(tokens[2]));
				await session.emit({
					type: "tool_execution_start",
					toolCallId: toolCall.id,
					toolName: toolCall.name,
					args: toolCall.arguments,
				});
				return "ok";
			}
			if (kind === "tool_end") {
				const finalized = store.get<FinalizedToolCallOutcome>(numberToken(tokens[2]));
				await session.emit({
					type: "tool_execution_end",
					toolCallId: finalized.toolCall.id,
					toolName: finalized.toolCall.name,
					result: finalized.result,
					isError: finalized.isError,
					...(finalized.durationMs === undefined ? {} : { durationMs: finalized.durationMs }),
				});
				return "ok";
			}
			if (kind === "turn_end") {
				const message = store.get<AgentMessage>(numberToken(tokens[2]));
				const toolResults = store.get<unknown[]>(numberToken(tokens[3])) as ToolResultMessage[];
				await session.emit({ type: "turn_end", message, toolResults });
				return "ok";
			}
			if (kind === "agent_end") {
				const messages = store.get<unknown[]>(numberToken(tokens[2])) as AgentMessage[];
				await session.emit({ type: "agent_end", messages });
				return "ok";
			}
			throw new Error(`Unknown blood emit kind ${kind}`);
		}
		case "arr_items": {
			const items = store.get<unknown[]>(numberToken(tokens[1]));
			return encodeHandleList(items.map((item) => store.add(item)));
		}
		case "arr_of": {
			const { handles } = handleList(tokens, 1);
			return String(store.add(handles.map((id) => store.get<unknown>(id))));
		}
		case "arr_push": {
			const items = store.get<unknown[]>(numberToken(tokens[1]));
			items.push(store.get<unknown>(numberToken(tokens[2])));
			return "ok";
		}
		case "ctx_copy": {
			const context = store.get<AgentContext>(numberToken(tokens[1]));
			return String(store.add({ ...context }));
		}
		case "ctx_with_messages": {
			const context = store.get<AgentContext>(numberToken(tokens[1]));
			const { handles } = handleList(tokens, 2);
			const messages = handles.map((id) => store.get<AgentMessage>(id));
			return String(store.add({ ...context, messages: [...context.messages, ...messages] }));
		}
		case "ctx_push": {
			const context = store.get<AgentContext>(numberToken(tokens[1]));
			context.messages.push(store.get<AgentMessage>(numberToken(tokens[2])));
			return "ok";
		}
		case "ctx_set_last": {
			const context = store.get<AgentContext>(numberToken(tokens[1]));
			context.messages[context.messages.length - 1] = store.get<AgentMessage>(numberToken(tokens[2]));
			return "ok";
		}
		case "ctx_messages": {
			const context = store.get<AgentContext>(numberToken(tokens[1]));
			return encodeHandleList(context.messages.map((message) => store.add(message)));
		}
		case "ctx_tool_declarations": {
			const context = store.get<AgentContext>(numberToken(tokens[1]));
			return encodeHandleList((context.tools ?? []).map((tool) => store.add(tool)));
		}
		case "msg_is_system": {
			const message = store.get<{ role: string }>(numberToken(tokens[1]));
			return message.role === "system" ? "1" : "0";
		}
		case "system_tools_added": {
			const message = store.get<SystemMessage>(numberToken(tokens[1]));
			const tools = message.toolsAdded ?? [];
			return encodeHandleList(tools.map((tool) => store.add(tool)));
		}
		case "system_tools_removed": {
			const message = store.get<SystemMessage>(numberToken(tokens[1]));
			const names = (message.toolsRemoved ?? []).map((reference) => nameToken(reference.name));
			if (names.length === 0) return "0";
			return `${names.length} ${names.join(" ")}`;
		}
		case "decl_name": {
			const tool = store.get<AgentTool<any>>(numberToken(tokens[1]));
			return nameToken(tool.name);
		}
		case "decl_same": {
			const left = store.get<AgentTool<any>>(numberToken(tokens[1]));
			const right = store.get<AgentTool<any>>(numberToken(tokens[2]));
			return declarationsMatch(session, left, right) ? "1" : "0";
		}
		case "system_with_tool_changes": {
			const pending = store.get<SystemMessage>(numberToken(tokens[1]));
			const addedList = handleList(tokens, 2);
			const removedList = handleList(tokens, addedList.next);
			const added = addedList.handles.map((id) => toToolDeclaration(store.get<AgentTool<any>>(id)));
			const removed = removedList.handles.map((id) => ({ name: store.get<AgentTool<any>>(id).name }));
			const message: SystemMessage = { ...pending };
			delete message.toolsAdded;
			delete message.toolsRemoved;
			if (added.length > 0) message.toolsAdded = added;
			if (removed.length > 0) message.toolsRemoved = removed;
			return String(store.add(message));
		}
		case "new_system_tool_changes": {
			const addedList = handleList(tokens, 1);
			const removedList = handleList(tokens, addedList.next);
			const added = addedList.handles.map((id) => toToolDeclaration(store.get<AgentTool<any>>(id)));
			const removed = removedList.handles.map((id) => ({ name: store.get<AgentTool<any>>(id).name }));
			const message: SystemMessage = {
				role: "system",
				content: "",
				timestamp: Date.now(),
				...(added.length > 0 ? { toolsAdded: added } : {}),
				...(removed.length > 0 ? { toolsRemoved: removed } : {}),
			};
			return String(store.add(message));
		}
		case "turn_context": {
			const message = store.get<AssistantMessage>(numberToken(tokens[1]));
			const toolResults = store.get<unknown[]>(numberToken(tokens[2])) as ToolResultMessage[];
			const context = store.get<AgentContext>(numberToken(tokens[3]));
			const newMessages = store.get<unknown[]>(numberToken(tokens[4])) as AgentMessage[];
			const turn: AgentTurnContext = { message, toolResults, context, newMessages };
			return String(store.add(turn));
		}
		case "get_steering": {
			const config = store.get<AgentLoopConfig>(numberToken(tokens[1]));
			const messages = (await config.getSteeringMessages?.()) || [];
			return encodeHandleList(messages.map((message) => store.add(message)));
		}
		case "get_followup": {
			const config = store.get<AgentLoopConfig>(numberToken(tokens[1]));
			const messages = (await config.getFollowUpMessages?.()) || [];
			return encodeHandleList(messages.map((message) => store.add(message)));
		}
		case "finish_turn": {
			const turn = store.get<AgentTurnContext>(numberToken(tokens[1]));
			const config = store.get<AgentLoopConfig>(numberToken(tokens[2]));
			const decision = await config.finishTurn?.(turn, session.signal);
			if (decision?.action === "end") return "end";
			if (decision?.action === "continue") return "continue";
			return "none";
		}
		case "config_reasoning": {
			const config = store.get<AgentLoopConfig>(numberToken(tokens[1]));
			return config.reasoning ?? "none";
		}
		case "config_tool_execution": {
			const config = store.get<AgentLoopConfig>(numberToken(tokens[1]));
			return config.toolExecution ?? "none";
		}
		case "invoke_prepare_request": {
			const context = store.get<AgentContext>(numberToken(tokens[1]));
			const config = store.get<AgentLoopConfig>(numberToken(tokens[2]));
			const level = tokens[3] as ThinkingLevel;
			const update = await config.prepareRequest?.(
				{ context, model: config.model, thinkingLevel: level },
				session.signal,
			);
			if (!update) return "0";
			return String(store.add(update));
		}
		case "invoke_prepare_next_turn": {
			const turn = store.get<AgentTurnContext>(numberToken(tokens[1]));
			const config = store.get<AgentLoopConfig>(numberToken(tokens[2]));
			const snapshot = await config.prepareNextTurn?.(turn);
			if (!snapshot) return "0";
			return String(store.add(snapshot));
		}
		case "update_context": {
			const update = store.get<AgentLoopTurnUpdate>(numberToken(tokens[1]));
			if (update.context === undefined || update.context === null) return "0";
			return String(store.add(update.context));
		}
		case "update_model": {
			const update = store.get<AgentLoopTurnUpdate>(numberToken(tokens[1]));
			if (update.model === undefined || update.model === null) return "0";
			return String(store.add(update.model));
		}
		case "update_thinking_level": {
			const update = store.get<AgentLoopTurnUpdate>(numberToken(tokens[1]));
			if (update.thinkingLevel === undefined) return "absent";
			return update.thinkingLevel;
		}
		case "update_messages": {
			const update = store.get<AgentLoopTurnUpdate>(numberToken(tokens[1]));
			if (update.messages === undefined || update.messages === null) return "0";
			return encodeHandleList(update.messages.map((message) => store.add(message)));
		}
		case "config_updated": {
			const config = store.get<AgentLoopConfig>(numberToken(tokens[1]));
			const modelHandle = numberToken(tokens[2]);
			const reasoningToken = tokens[3];
			const model = modelHandle === 0 ? config.model : store.get<AgentLoopConfig["model"]>(modelHandle);
			const reasoning: ThinkingLevel | undefined =
				reasoningToken === "none" ? undefined : (reasoningToken as ThinkingLevel);
			return String(store.add({ ...config, model, reasoning }));
		}
		case "ctx_message_list": {
			const context = store.get<AgentContext>(numberToken(tokens[1]));
			return String(store.add(context.messages));
		}
		case "has_transform_context": {
			const config = store.get<AgentLoopConfig>(numberToken(tokens[1]));
			return config.transformContext ? "1" : "0";
		}
		case "invoke_transform_context": {
			const config = store.get<AgentLoopConfig>(numberToken(tokens[1]));
			const messages = store.get<AgentMessage[]>(numberToken(tokens[2]));
			const transformed = await config.transformContext?.(messages, session.signal);
			return String(store.add(transformed));
		}
		case "invoke_convert_to_llm": {
			const config = store.get<AgentLoopConfig>(numberToken(tokens[1]));
			const messages = store.get<AgentMessage[]>(numberToken(tokens[2]));
			const llmMessages = await config.convertToLlm(messages);
			return String(store.add(llmMessages));
		}
		case "make_transcript_context": {
			const llmMessages = store.get<Message[]>(numberToken(tokens[1]));
			return String(store.add(normalizeContext({ messages: llmMessages })));
		}
		case "invoke_get_api_key": {
			const config = store.get<AgentLoopConfig>(numberToken(tokens[1]));
			if (!config.getApiKey) return "0";
			const value = await config.getApiKey(config.model.provider);
			if (value === undefined || value === null) return "0";
			return String(store.add(value));
		}
		case "config_api_key": {
			const config = store.get<AgentLoopConfig>(numberToken(tokens[1]));
			if (config.apiKey === undefined || config.apiKey === null) return "0";
			return String(store.add(config.apiKey));
		}
		case "text_len": {
			const handle = numberToken(tokens[1]);
			if (handle === 0) return "0";
			const value = store.get<unknown>(handle);
			return String(typeof value === "string" ? value.length : 0);
		}
		case "open_stream": {
			const config = store.get<AgentLoopConfig>(numberToken(tokens[1]));
			const llmContext = store.get<Parameters<StreamFn>[1]>(numberToken(tokens[2]));
			const apiKeyHandle = numberToken(tokens[3]);
			const apiKey = apiKeyHandle === 0 ? undefined : store.get<string>(apiKeyHandle);
			const response = await session.streamFn(config.model, llmContext, {
				...config,
				apiKey,
				identity: mergeClientIdentity(DEFAULT_AGENT_IDENTITY, config.identity),
				signal: session.signal,
			});
			const thinkingLevel = config.reasoning ?? "off";
			const prepared: PreparedStream = {
				iterator: response[Symbol.asyncIterator](),
				result: async () => Object.assign(await response.result(), { thinkingLevel }),
			};
			return String(store.add(prepared));
		}
		case "stream_next": {
			const prepared = store.get<PreparedStream>(numberToken(tokens[1]));
			const next = await prepared.iterator.next();
			if (next.done) return "end";
			const event = next.value;
			if (event.type === "start") return `start ${store.add(event.partial)}`;
			if (event.type === "done" || event.type === "error") return "end";
			return `update ${store.add(event)} ${store.add(event.partial)}`;
		}
		case "stream_result": {
			const prepared = store.get<PreparedStream>(numberToken(tokens[1]));
			const message = await prepared.result();
			return String(store.add(message));
		}
		case "stop_reason": {
			const message = store.get<AssistantMessage>(numberToken(tokens[1]));
			return message.stopReason;
		}
		case "tool_calls": {
			const message = store.get<AssistantMessage>(numberToken(tokens[1]));
			const calls = message.content.filter((content): content is AgentToolCall => content.type === "toolCall");
			return encodeHandleList(calls.map((call) => store.add(call)));
		}
		case "tool_result_message": {
			const finalized = store.get<FinalizedToolCallOutcome>(numberToken(tokens[1]));
			const message: ToolResultMessage = {
				role: "toolResult",
				toolCallId: finalized.toolCall.id,
				toolName: finalized.toolCall.name,
				content: finalized.result.content ?? [],
				details: finalized.result.details,
				usage: finalized.result.usage,
				isError: finalized.isError,
				...(finalized.durationMs === undefined ? {} : { durationMs: finalized.durationMs }),
				timestamp: Date.now(),
			};
			return String(store.add(message));
		}
		case "truncated_error_finalized": {
			const toolCall = store.get<AgentToolCall>(numberToken(tokens[1]));
			const finalized: FinalizedToolCallOutcome = {
				toolCall,
				result: errorTextResult(
					`Tool call "${toolCall.name}" was not executed: the response hit the output token limit, so its arguments may be truncated. Re-issue the tool call with complete arguments.`,
				),
				isError: true,
			};
			return String(store.add(finalized));
		}
		case "finalized_terminate": {
			const finalized = store.get<AgentToolCallOutcome>(numberToken(tokens[1]));
			return finalized.result.terminate === true ? "1" : "0";
		}
		case "is_aborted":
			return session.signal?.aborted ? "1" : "0";
		case "tool_lookup_for_context": {
			const context = store.get<AgentContext>(numberToken(tokens[1]));
			const toolCall = store.get<AgentToolCall>(numberToken(tokens[2]));
			const tool = findToolByName(context.tools, toolCall.name);
			return tool ? String(store.add(tool)) : "0";
		}
		case "tool_lookup_for_options": {
			const options = store.get<RunToolCallOptions>(numberToken(tokens[1]));
			const toolCall = store.get<AgentToolCall>(numberToken(tokens[2]));
			const tool = findToolByName(options.tools, toolCall.name);
			return tool ? String(store.add(tool)) : "0";
		}
		case "tool_execution_mode": {
			const tool = store.get<AgentTool<any>>(numberToken(tokens[1]));
			return tool.executionMode ?? "none";
		}
		case "missing_tool_text": {
			const toolCall = store.get<AgentToolCall>(numberToken(tokens[1]));
			const hooks = store.get<ToolCallHooks>(numberToken(tokens[2]));
			const text = hooks.missingToolError?.(toolCall) ?? `Tool ${toolCall.name} not found`;
			return String(store.add(text));
		}
		case "constant_text": {
			const kind = numberToken(tokens[1]);
			if (kind === 0) return String(store.add("Operation aborted"));
			if (kind === 1) return String(store.add("Tool execution was blocked"));
			throw new Error(`Unknown blood text constant ${kind}`);
		}
		case "error_result_from_text": {
			const text = store.get<string>(numberToken(tokens[1]));
			return String(store.add(errorTextResult(text)));
		}
		case "result_set_terminate": {
			const result = store.get<AgentToolResult<any>>(numberToken(tokens[1]));
			result.terminate = true;
			return "ok";
		}
		case "call_prepare_arguments": {
			const tool = store.get<AgentTool<any>>(numberToken(tokens[1]));
			const toolCall = store.get<AgentToolCall>(numberToken(tokens[2]));
			if (!tool.prepareArguments) return "absent";
			try {
				const prepared = tool.prepareArguments(toolCall.arguments);
				if (prepared === toolCall.arguments) return "same";
				return `args ${store.add(prepared)}`;
			} catch (error) {
				return `error ${store.add(errorMessage(error))}`;
			}
		}
		case "tool_call_copy_arguments": {
			const toolCall = store.get<AgentToolCall>(numberToken(tokens[1]));
			const args = store.get<AgentToolCall["arguments"]>(numberToken(tokens[2]));
			const next: AgentToolCall = { ...toolCall, arguments: args };
			return String(store.add(next));
		}
		case "validate_tool_arguments": {
			const tool = store.get<AgentTool<any>>(numberToken(tokens[1]));
			const toolCall = store.get<AgentToolCall>(numberToken(tokens[2]));
			try {
				const validated = validateToolArguments(tool, toolCall);
				return `ok ${store.add(validated)}`;
			} catch (error) {
				return `error ${store.add(errorMessage(error))}`;
			}
		}
		case "invoke_before_tool_call": {
			const toolCall = store.get<AgentToolCall>(numberToken(tokens[1]));
			const assistantMessage = store.get<AssistantMessage>(numberToken(tokens[2]));
			const context = store.get<AgentContext>(numberToken(tokens[3]));
			const hooks = store.get<ToolCallHooks>(numberToken(tokens[4]));
			const args = store.get<unknown>(numberToken(tokens[5]));
			if (!hooks.beforeToolCall) return "absent";
			try {
				const beforeResult = await hooks.beforeToolCall(
					{ assistantMessage, toolCall, args, context },
					session.signal,
				);
				const block = beforeResult?.block ? 1 : 0;
				const reasonHandle = beforeResult?.block && beforeResult.reason ? store.add(beforeResult.reason) : 0;
				const terminate = beforeResult?.terminate === true ? 1 : 0;
				return `ok ${block} ${reasonHandle} ${terminate}`;
			} catch (error) {
				return `error ${store.add(errorMessage(error))}`;
			}
		}
		case "prepared_new": {
			const toolCall = store.get<AgentToolCall>(numberToken(tokens[1]));
			const tool = store.get<AgentTool<any>>(numberToken(tokens[2]));
			const args = store.get<unknown>(numberToken(tokens[3]));
			const prepared: PreparedToolCall = { kind: "prepared", toolCall, tool, args };
			return String(store.add(prepared));
		}
		case "prepared_tool_call": {
			const prepared = store.get<PreparedToolCall>(numberToken(tokens[1]));
			return String(store.add(prepared.toolCall));
		}
		case "execute_tool_raw_for_loop": {
			const prepared = store.get<PreparedToolCall>(numberToken(tokens[1]));
			const raw = await runRawToolExecution(prepared, session.signal, (partialResult) =>
				session.emit({
					type: "tool_execution_update",
					toolCallId: prepared.toolCall.id,
					toolName: prepared.toolCall.name,
					args: prepared.toolCall.arguments,
					partialResult,
				}),
			);
			return encodeRawResult(store, raw);
		}
		case "execute_tool_raw_for_run_tool_call": {
			const prepared = store.get<PreparedToolCall>(numberToken(tokens[1]));
			const options = store.get<RunToolCallOptions>(numberToken(tokens[2]));
			const raw = await runRawToolExecution(prepared, options.signal, options.onUpdate ?? (() => {}));
			return encodeRawResult(store, raw);
		}
		case "invoke_after_tool_call": {
			const context = store.get<AgentContext>(numberToken(tokens[1]));
			const assistantMessage = store.get<AssistantMessage>(numberToken(tokens[2]));
			const prepared = store.get<PreparedToolCall>(numberToken(tokens[3]));
			const hooks = store.get<ToolCallHooks>(numberToken(tokens[4]));
			const result = store.get<AgentToolResult<any>>(numberToken(tokens[5]));
			const isError = numberToken(tokens[6]) !== 0;
			if (!hooks.afterToolCall) return "absent";
			try {
				const afterResult = await hooks.afterToolCall(
					{
						assistantMessage,
						toolCall: prepared.toolCall,
						args: prepared.args,
						result,
						isError,
						context,
					},
					session.signal,
				);
				if (!afterResult) return "empty";
				const hasContent = afterResult.content !== undefined && afterResult.content !== null;
				const contentHandle = hasContent ? store.add(afterResult.content) : 0;
				const hasDetails = afterResult.details !== undefined && afterResult.details !== null;
				const detailsHandle = hasDetails ? store.add(afterResult.details) : 0;
				const hasStructured = afterResult.structuredContent !== undefined && afterResult.structuredContent !== null;
				const structuredHandle = hasStructured ? store.add(afterResult.structuredContent) : 0;
				const hasUsage = afterResult.usage !== undefined && afterResult.usage !== null;
				const usageHandle = hasUsage ? store.add(afterResult.usage) : 0;
				const hasTerminate = afterResult.terminate !== undefined && afterResult.terminate !== null;
				const terminateFlag = afterResult.terminate === true ? 1 : 0;
				const hasIsError = afterResult.isError !== undefined && afterResult.isError !== null;
				const isErrorFlag = afterResult.isError === true ? 1 : 0;
				return `ok ${hasContent ? 1 : 0} ${contentHandle} ${hasDetails ? 1 : 0} ${detailsHandle} ${hasStructured ? 1 : 0} ${structuredHandle} ${hasUsage ? 1 : 0} ${usageHandle} ${hasTerminate ? 1 : 0} ${terminateFlag} ${hasIsError ? 1 : 0} ${isErrorFlag}`;
			} catch (error) {
				return `error ${store.add(errorMessage(error))}`;
			}
		}
		case "result_info": {
			const result = store.get<AgentToolResult<any>>(numberToken(tokens[1]));
			const contentHandle = store.add(result.content);
			const detailsHandle = store.add(result.details);
			const usageHandle = result.usage === undefined ? 0 : store.add(result.usage);
			const terminateState =
				result.terminate === undefined || result.terminate === null ? 0 : result.terminate ? 2 : 1;
			const structuredState = result.structuredContent === undefined ? 0 : 1;
			const structuredHandle = structuredState !== 0 ? store.add(result.structuredContent) : 0;
			return `${contentHandle} ${detailsHandle} ${usageHandle} ${terminateState} ${structuredState} ${structuredHandle}`;
		}
		case "result_merge": {
			const result = store.get<AgentToolResult<any>>(numberToken(tokens[1]));
			const content = store.get<AgentToolResult<any>["content"]>(numberToken(tokens[2]));
			const details = store.get<AgentToolResult<any>["details"]>(numberToken(tokens[3]));
			const usageHandle = numberToken(tokens[4]);
			const terminateState = numberToken(tokens[5]);
			const structuredState = numberToken(tokens[6]);
			const structuredHandle = numberToken(tokens[7]);
			const merged: AgentToolResult<any> = {
				...result,
				content,
				details,
				usage: usageHandle === 0 ? undefined : store.get<NonNullable<AgentToolResult<any>["usage"]>>(usageHandle),
				terminate: terminateState === 2 ? true : terminateState === 1 ? false : undefined,
			};
			if (structuredState === 0) delete merged.structuredContent;
			else merged.structuredContent = store.get<AgentToolResult<any>["structuredContent"]>(structuredHandle);
			return String(store.add(merged));
		}
		case "finalized_create": {
			const toolCall = store.get<AgentToolCall>(numberToken(tokens[1]));
			const result = store.get<AgentToolResult<any>>(numberToken(tokens[2]));
			const isError = numberToken(tokens[3]) !== 0;
			const hasDuration = numberToken(tokens[4]) !== 0;
			const durationMs = numberToken(tokens[5]);
			const finalized: FinalizedToolCallOutcome = {
				toolCall,
				result,
				isError,
				...(hasDuration ? { durationMs } : {}),
			};
			return String(store.add(finalized));
		}
		case "parallel_start": {
			const prepared = store.get<PreparedToolCall>(numberToken(tokens[1]));
			const source = numberToken(tokens[2]);
			void runRawToolExecution(prepared, session.signal, (partialResult) =>
				session.emit({
					type: "tool_execution_update",
					toolCallId: prepared.toolCall.id,
					toolName: prepared.toolCall.name,
					args: prepared.toolCall.arguments,
					partialResult,
				}),
			).then(
				(raw) => pushParallelResult(session, { source, raw }),
				(error) => pushParallelError(session, error),
			);
			return "ok";
		}
		case "parallel_wait":
			return await waitForParallelCompletion(session);
		case "rc_options_fields": {
			const options = store.get<RunToolCallOptions>(numberToken(tokens[1]));
			return `${store.add(options.context)} ${store.add(options.assistantMessage)}`;
		}
		default:
			throw new Error(`Unknown blood host command ${command}`);
	}
}

function createAgentStream(): EventStream<AgentEvent, AgentMessage[]> {
	return new EventStream<AgentEvent, AgentMessage[]>(
		(event) => event.type === "agent_end",
		(event) => (event.type === "agent_end" ? event.messages : []),
	);
}

export function agentLoop(
	prompts: AgentMessage[],
	context: AgentContext,
	config: AgentLoopConfig,
	signal: AbortSignal | undefined,
	streamFn: StreamFn,
): EventStream<AgentEvent, AgentMessage[]> {
	const stream = createAgentStream();
	void runAgentLoop(
		prompts,
		context,
		config,
		async (event) => {
			stream.push(event);
		},
		signal,
		streamFn,
	).then((messages) => {
		stream.end(messages);
	});
	return stream;
}

export function agentLoopContinue(
	context: AgentContext,
	config: AgentLoopConfig,
	signal: AbortSignal | undefined,
	streamFn: StreamFn,
): EventStream<AgentEvent, AgentMessage[]> {
	if (context.messages.length === 0) {
		throw new Error("Cannot continue: no messages in context");
	}
	if (context.messages[context.messages.length - 1].role === "assistant") {
		throw new Error("Cannot continue from message role: assistant");
	}
	const stream = createAgentStream();
	void runAgentLoopContinue(
		context,
		config,
		async (event) => {
			stream.push(event);
		},
		signal,
		streamFn,
	).then((messages) => {
		stream.end(messages);
	});
	return stream;
}

export async function runAgentLoop(
	prompts: AgentMessage[],
	context: AgentContext,
	config: AgentLoopConfig,
	emit: AgentEventSink,
	signal: AbortSignal | undefined,
	streamFn: StreamFn,
): Promise<AgentMessage[]> {
	const resolvedStreamFn = streamFn ?? getDefaultStreamFn();
	const session = createSession(emit, signal, resolvedStreamFn);
	const promptsHandle = session.store.add(prompts);
	const contextHandle = session.store.add(context);
	const configHandle = session.store.add(config);
	const resultHandle = await runBloodEntry(
		"blood_run_agent_loop",
		[promptsHandle, contextHandle, configHandle],
		(request) => handleRequest(session, request),
	);
	return session.store.get<AgentMessage[]>(resultHandle);
}

export async function runAgentLoopContinue(
	context: AgentContext,
	config: AgentLoopConfig,
	emit: AgentEventSink,
	signal: AbortSignal | undefined,
	streamFn: StreamFn,
): Promise<AgentMessage[]> {
	if (context.messages.length === 0) {
		throw new Error("Cannot continue: no messages in context");
	}
	if (context.messages[context.messages.length - 1].role === "assistant") {
		throw new Error("Cannot continue from message role: assistant");
	}
	const resolvedStreamFn = streamFn ?? getDefaultStreamFn();
	const session = createSession(emit, signal, resolvedStreamFn);
	const contextHandle = session.store.add(context);
	const configHandle = session.store.add(config);
	const resultHandle = await runBloodEntry("blood_run_agent_loop_continue", [contextHandle, configHandle], (request) =>
		handleRequest(session, request),
	);
	return session.store.get<AgentMessage[]>(resultHandle);
}

export async function runToolCall(toolCall: AgentToolCall, options: RunToolCallOptions): Promise<AgentToolCallOutcome> {
	const session = createSession(
		async () => {},
		options.signal,
		() => {
			throw new Error("runToolCall session has no stream function");
		},
	);
	const optionsHandle = session.store.add(options);
	const toolCallHandle = session.store.add(toolCall);
	const resultHandle = await runBloodEntry("blood_run_tool_call", [optionsHandle, toolCallHandle], (request) =>
		handleRequest(session, request),
	);
	return session.store.get<AgentToolCallOutcome>(resultHandle);
}
