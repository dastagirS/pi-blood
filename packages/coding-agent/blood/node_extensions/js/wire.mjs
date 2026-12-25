import { readSync, writeSync } from "node:fs";

export const PROTOCOL = 1;
const NEWLINE = 10;
const READ_BYTES = 65536;
const LINE_CHARS_MAX = 8 * 1024 * 1024;
const RETRY_MS_MIN = 0.05;
const RETRY_MS_MAX = 5;

const sleeper = new Int32Array(new SharedArrayBuffer(4));
const readBuffer = Buffer.allocUnsafe(READ_BYTES);
const answers = new Map();
const received = [];
let partial = [];
let lastAskId = 0;
let handle = () => {};
let beforeSend = () => {};

function pause(ms) {
	Atomics.wait(sleeper, 0, 0, ms);
}

function writeLine(line) {
	const bytes = Buffer.from(`${line}\n`);
	let sent = 0;
	let wait = RETRY_MS_MIN;
	while (sent < bytes.length) {
		try {
			sent += writeSync(1, bytes, sent);
			wait = RETRY_MS_MIN;
		} catch (cause) {
			if (cause.code === "EPIPE") process.exit(0);
			if (cause.code !== "EAGAIN") throw cause;
			pause(wait);
			wait = Math.min(wait * 2, RETRY_MS_MAX);
		}
	}
}

function post(message) {
	const line = JSON.stringify(message);
	if (line.length <= LINE_CHARS_MAX) return writeLine(line);
	const error = `The extension sent ${line.length} characters at once. The limit is ${LINE_CHARS_MAX}.`;
	if (message.type !== "result") throw new Error(error);
	writeLine(JSON.stringify({ type: "result", id: message.id, error }));
}

export function send(message) {
	beforeSend();
	post(message);
}

export function sendDirect(message) {
	post(message);
}

export const tell = (extension, name, params) => send({ type: "tell", extension, name, params });

function feed(chunk) {
	let start = 0;
	let end = chunk.indexOf(NEWLINE);
	while (end >= 0) {
		partial.push(chunk.subarray(start, end));
		const line = Buffer.concat(partial).toString("utf8");
		partial = [];
		if (line) received.push(JSON.parse(line));
		start = end + 1;
		end = chunk.indexOf(NEWLINE, start);
	}
	if (start < chunk.length) partial.push(Buffer.from(chunk.subarray(start)));
}

function drain() {
	while (received.length > 0) {
		const message = received.shift();
		if (message.type !== "answer") {
			handle(message);
			continue;
		}
		const waiting = answers.get(message.id);
		answers.delete(message.id);
		if (!waiting) continue;
		if (message.error) waiting.reject(new Error(message.error));
		else waiting.resolve(message.result);
	}
}

export function ask(extension, name, params = {}) {
	const id = ++lastAskId;
	const answer = new Promise((resolve, reject) => answers.set(id, { resolve, reject }));
	send({ type: "ask", id, extension, name, params });
	return { id, answer };
}

export function askNow(extension, name, params = {}) {
	const id = ++lastAskId;
	send({ type: "ask", id, extension, name, params });
	let wait = RETRY_MS_MIN;
	for (;;) {
		const at = received.findIndex((message) => message.type === "answer" && message.id === id);
		if (at >= 0) {
			const [message] = received.splice(at, 1);
			if (received.length > 0) setImmediate(drain);
			if (message.error) throw new Error(message.error);
			return message.result;
		}
		let count = 0;
		try {
			count = readSync(0, readBuffer);
			if (count === 0) process.exit(0);
			wait = RETRY_MS_MIN;
		} catch (cause) {
			if (cause.code === "EOF") process.exit(0);
			if (cause.code !== "EAGAIN") throw cause;
			pause(wait);
			wait = Math.min(wait * 2, RETRY_MS_MAX);
		}
		feed(readBuffer.subarray(0, count));
	}
}

export function listen(onMessage, onBeforeSend) {
	handle = onMessage;
	beforeSend = onBeforeSend;
	process.stdin.on("data", (chunk) => {
		feed(chunk);
		drain();
	});
	process.stdin.on("end", () => process.exit(0));
}
