import assert from "node:assert/strict";
import { execFileSync, spawnSync } from "node:child_process";
import { mkdtempSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, test } from "node:test";

const here = import.meta.dirname;
const app = process.env.SUITE_APP ?? join(here, "../bin/pi-coding-agent");
const folder = mkdtempSync(join(realpathSync(tmpdir()), "pi-suite-self-test-"));
const longWaitMs = 25_000;
after(() => rmSync(folder, { recursive: true, force: true }));

function run(limitSeconds, ...args) {
	const begun = performance.now();
	const { status, stdout, stderr } = spawnSync(process.execPath, [join(here, "run.mjs"), ...args], { encoding: "utf8" });
	const seconds = (performance.now() - begun) / 1000;
	assert.ok(seconds < limitSeconds, `it took ${seconds.toFixed(1)} s`);
	assert.doesNotMatch(execFileSync("ps", ["-axo", "command="], { encoding: "utf8", maxBuffer: 1 << 25 }), /pi-blood-tests\/suite-/);
	return { status, text: stdout + stderr };
}

function brokenApp(name, script) {
	const file = join(folder, name);
	writeFileSync(file, `#!/bin/sh\n${script}\n`, { mode: 0o755 });
	return file;
}
const afterVersion = (script) => `[ "$1" = --version ] && exit 0\n${script}`;

for (const [name, script, limitSeconds, message] of [
	["does not start", "echo boom >&2; exit 3", 3, /does not start: code 3 boom/],
	["ends at once", afterVersion("echo gone; exit 1"), 5, /did not start: gone[\s\S]*does not work at all/],
	["hangs", afterVersion("exec sleep 600"), 25, /did not finish[\s\S]*does not work at all/],
]) test(`an app that ${name}`, () => {
	const { status, text } = run(limitSeconds, "--app", brokenApp(name.replaceAll(" ", "-"), script));
	assert.notEqual(status, 0);
	assert.match(text, message);
});

test("tests that fail in every way", () => {
	writeFileSync(join(folder, "broken.mjs"), `export const defaults = { pi: false };
export const tests = {
	"app killed": async (t) => { setTimeout(() => process.kill(t.session.screen.pid, "SIGKILL"), 300); await t.sees("never", ${longWaitMs}); },
	"mock breaks": { answer: () => { throw new Error("mock broke"); }, run: async (t) => { await t.session.command("hi"); await t.sees("never", ${longWaitMs}); } },
	"test hangs": { limit: 2, run: () => new Promise(() => {}) },
	"check fails": async (t) => { t.check("first", "wrong"); await t.sees("never", ${longWaitMs}); },
	"command hangs": { noScreen: true, run: (t) => t.run([], { command: ["/bin/sleep", "600"], limitMs: 500 }) },
};
`);
	const { status, text } = run(10, "--app", app, "--tests", folder);
	assert.equal(status, 1);
	for (const message of [/app killed[\s\S]*the app ended/, /mock breaks[\s\S]*mock broke/, /test hangs[\s\S]*it took over 2 s/, /check fails[\s\S]*wrong/, /command hangs[\s\S]*did not end within 0.5 s/]) assert.match(text, message);
});

test("the run stops after too many failures", () => {
	writeFileSync(join(folder, "broken.mjs"), "export const defaults = { pi: false, noScreen: true };\nexport const tests = Object.fromEntries(Array.from({ length: 200 }, (_, index) => [`test ${index}`, async (t) => { await new Promise((done) => setTimeout(done, 50)); t.check(\"one\", \"wrong\"); }]));\n");
	const { status, text } = run(10, "--app", app, "--tests", folder, "--max-fails", "3");
	assert.equal(status, 1);
	assert.match(text, /Stopped after 3 failed tests/);
});
