#!/usr/bin/env node
const { appendFileSync, readFileSync } = require("node:fs");
const { dirname, join } = require("node:path");
const { createInterface } = require("node:readline");

const folder = dirname(process.argv[1]);
const write = (value) => process.stdout.write(`${typeof value === "string" ? value : JSON.stringify(value)}\n`);
let index = 0;

function run(step) {
	if ("raw" in step) { write(step.raw); return; }
	for (let round = 0; round < (step.times ?? 1); round += 1) {
		const params = { ...step.tell };
		if (step.times) params.screen = (params.screen ?? 1) + round;
		if (step.fill) params.lines = Array.from({ length: step.fill.lines }, () => "x".repeat(step.fill.characters));
		write({ type: "tell", extension: index, name: "screen", params });
	}
}

createInterface({ input: process.stdin }).on("line", (line) => {
	const message = JSON.parse(line);
	if (message.type === "start") {
		const own = message.extensions[0];
		index = own.index;
		write({ type: "ready", protocol: 1, extensions: [{ path: own.path, error: "", tools: [], commands: [{ name: "open-raw", description: "Send raw messages" }], events: [], missing: [], providers: [], environment: [] }] });
	}
	if (message.type === "ping") write({ type: "pong" });
	if (message.type === "screen") appendFileSync(join(folder, "raw-events.log"), `${line}\n`);
	if (message.type === "call") {
		if (message.name === "command") for (const step of JSON.parse(readFileSync(join(folder, "raw-case.json"), "utf8"))) run(step);
		if (message.name === "command") appendFileSync(join(folder, "raw-events.log"), `${JSON.stringify({ do: "ran" })}\n`);
		write({ type: "result", id: message.id, result: {} });
	}
}).on("close", () => process.exit(0));
