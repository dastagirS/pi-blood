import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { homedir, tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { parseArgs } from "node:util";
import { packageFolder } from "./lab.mjs";
import { Results, shownDifferences } from "./results.mjs";
import { Test } from "./test.mjs";

const here = import.meta.dirname;
const testSeconds = 120;
const usage = `Draws the real app in a test terminal and compares it with saved results of pi.

  node suite/run.mjs [words]           run the tests whose name holds one of the words, or all
  --list                               show the names
  --show                               print every screen that is compared
  --on-pi [--pi <cli.js>]              run the tests on pi itself
  --app <path>                         another build of the app
  --jobs <number>                      tests at the same time (6)
  --speed                              the timing tests, alone and one after the other
  --record [--pi <cli.js>]             run pi and save its results
  --search-tools <folder>              the original rg and fd, which pi needs for the search tests
  --record --dry                       only show what would change
  --accept <reason>                    save the app's own result where it differs on purpose`;
const { values, positionals } = parseArgs({
	allowPositionals: true,
	options: {
		app: { type: "string", default: join(here, "../bin/pi-coding-agent") },
		pi: { type: "string" },
		modules: { type: "string", default: join(here, "../../../..") },
		jobs: { type: "string", default: "6" },
		accept: { type: "string" },
		"search-tools": { type: "string" },
		...Object.fromEntries(["list", "show", "speed", "record", "dry", "on-pi", "help"].map((name) => [name, { type: "boolean", default: false }])),
	},
});
if (values.help) { console.log(usage); process.exit(0); }

const files = readdirSync(join(here, "tests")).filter((name) => name.endsWith(".mjs")).map((name) => name.slice(0, -4)).sort();
const all = [];
for (const file of files) {
	const { tests, defaults = {} } = await import(`./tests/${file}.mjs`);
	for (const [name, entry] of Object.entries(tests)) {
		const own = typeof entry === "function" ? { run: entry } : entry;
		all.push({ file, name, ...defaults, ...own, options: { ...defaults.options, ...(typeof own.options === "function" ? own.options() : own.options) } });
	}
}
const chosen = all.filter((entry) => Boolean(entry.speed) === values.speed && (positionals.length === 0 || positionals.some((word) => `${entry.file} ${entry.name}`.includes(word))) && !(values.record && entry.pi === false));
if (values.list) { for (const { file, name } of chosen) console.log(`${file} | ${name}`); process.exit(0); }

const results = new Map(files.map((file) => [file, new Results(here, file)]));
const versionPath = join(here, "pi-version.json");
const wantedVersion = JSON.parse(readFileSync(versionPath, "utf8")).version;
const savedVersions = [...new Set([...results.values()].map(({ saved }) => saved.pi).filter(Boolean))];
const needsSaved = !values.record && !values.speed && chosen.some((entry) => entry.pi !== false);
const releases = join(homedir(), ".pi/agent/install/releases");
const installed = join(releases, wantedVersion, "node_modules/@earendil-works/pi-coding-agent/dist/bundle/cli.js");
const pi = values.pi ? resolve(values.pi) : existsSync(installed) ? installed : undefined;
const version = pi && existsSync(pi) ? JSON.parse(readFileSync(join(packageFolder(pi), "package.json"), "utf8")).version : undefined;
const jobs = Number(values.jobs);
const isPi = values.record || values["on-pi"];
const problem = chosen.length === 0 ? "No test has such a name. --list shows all"
	: !Number.isInteger(jobs) || jobs < 1 ? "--jobs needs a number from 1"
	: !version ? `Install pi ${wantedVersion} or give --pi <path to its cli.js>. Extensions run in it, and the saved results are its own`
	: !values.record && version !== wantedVersion ? `This is pi ${version}, the suite is for ${wantedVersion}. Move with --record`
	: needsSaved && savedVersions.length === 0 ? "The results of pi in suite/saved are missing. Restore them from git, or record all tests with --record --search-tools <folder with the original rg and fd>"
	: needsSaved && savedVersions.some((saved) => saved !== wantedVersion) ? `The saved results are of pi ${savedVersions.join(" and ")}, the suite is for ${wantedVersion}. Record all tests again with --record`
	: values.record && !values.dry && positionals.length > 0 && [wantedVersion, ...savedVersions].some((other) => other !== version) ? `The suite is for pi ${wantedVersion}, the saved results are of ${savedVersions.join(" and ") || "none"}. Record all tests to use ${version}`
	: isPi && chosen.some((entry) => entry.needsSearchTools) && !["rg", "fd"].every((tool) => existsSync(join(values["search-tools"] ?? "", tool))) ? "pi needs --search-tools <folder with the original rg and fd> for these tests"
	: !isPi && !existsSync(values.app) ? `Not found: ${values.app}`
	: !existsSync(join(values.modules, "node_modules/@xterm/headless")) ? "Run npm install --ignore-scripts at the repository root" : "";
if (problem) { console.error(problem); process.exit(2); }

const base = join(realpathSync(tmpdir()), "pi-blood-tests");
mkdirSync(base, { recursive: true });
const root = mkdtempSync(join(base, "suite-"));
if (root.startsWith(`${realpathSync(homedir())}/`)) { console.error("The temporary folder must lie outside the home folder"); process.exit(2); }
const program = isPi ? "pi" : "blood";
const command = isPi ? [process.execPath, pi] : [resolve(values.app)];
const running = new Set();
const counts = {};
const recorded = new Map(files.map((file) => [file, new Map()]));
let isStopping = false;
let started = 0;

async function play(entry) {
	started += 1;
	const test = new Test({ entry, program, command, pi, modules: resolve(values.modules), root, number: started, searchTools: values["search-tools"] && resolve(values["search-tools"]) });
	running.add(test);
	let timer;
	const work = test.play();
	try {
		await Promise.race([work, new Promise((_, fail) => { timer = setTimeout(() => fail(new Error(`it took over ${entry.limit ?? testSeconds} s`)), (entry.limit ?? testSeconds) * 1000); })]);
	} catch (cause) {
		test.note("ERROR", "did not finish", String(cause.message ?? cause));
	} finally {
		clearTimeout(timer);
		test.isOver = true;
		await test.close();
		work.catch(() => {});
		running.delete(test);
	}
	return test;
}

function judge(entry, test) {
	const { saved, accepted } = results.get(entry.file);
	const start = `${entry.name} | `;
	for (const key of Object.keys(saved.results)) if (key.startsWith(start) && !test.values.has(key.slice(start.length))) test.note("FAIL", key.slice(start.length), "pi has this result, the test gave none");
	for (const [name, found] of test.values) {
		const key = `${entry.name} | ${name}`;
		if (!(key in saved.results)) { test.note("FAIL", name, "nothing is saved for it. --record does that"); continue; }
		const wanted = saved.results[key];
		const agreed = accepted[key];
		const apart = shownDifferences(wanted, found);
		if (apart.length === 0) { test.note(agreed ? "FAIL" : "PASS", name, agreed ? "it equals pi now, so its entry in accepted/ can go" : ""); continue; }
		const since = agreed ? shownDifferences(agreed.value, found) : null;
		if (since?.length === 0) { test.note("KNOWN", name, agreed.reason); continue; }
		if (values.accept) { accepted[key] = { reason: values.accept, value: found }; test.note("KNOWN", name, `accepted: ${values.accept}`); continue; }
		test.note("FAIL", name, `${since ? "changed since it was accepted" : "differs from pi"}\n${(since ?? apart).map((line) => `      ${line}`).join("\n")}`);
	}
}

function keep(entry, first, second) {
	const into = recorded.get(entry.file);
	for (const test of [first, second]) for (const { word, name, detail } of test.notes) if (word === "ERROR") counts.failed = report(entry, "ERROR", name, detail, counts.failed);
	for (const [name, value] of first.values) {
		const text = JSON.stringify(value);
		const apart = second.values.has(name) ? shownDifferences(value, second.values.get(name)) : ["it was there only once"];
		if (apart.length > 0) counts.unstable = report(entry, "UNSTABLE", name, apart.join("\n      "), counts.unstable);
		else if (text.includes(root) || text.includes(tmpdir())) counts.unstable = report(entry, "UNSTABLE", name, "it holds a path of this machine", counts.unstable);
		else into.set(`${entry.name} | ${name}`, value);
	}
}

function report(entry, word, name, detail, count = 0) {
	console.log(`${word.padEnd(9)}${entry.file} | ${entry.name} | ${name}${detail ? `: ${detail}` : ""}`);
	return count + 1;
}

async function handle(entry) {
	const test = await play(entry);
	if (isStopping) return;
	if (values.record) { keep(entry, test, await play(entry)); return; }
	judge(entry, test);
	if (values.show) for (const [name, value] of test.values) console.log(`--- ${entry.name} | ${name}\n${value?.rows ? value.rows.join("\n") : JSON.stringify(value, null, 1)}`);
	const bad = test.notes.filter(({ word }) => word === "FAIL" || word === "ERROR");
	for (const { word } of test.notes) counts[word] = (counts[word] ?? 0) + 1;
	console.log(`${bad.length ? "FAIL" : "ok  "} ${entry.file} | ${entry.name} (${(test.ms / 1000).toFixed(1)} s)`);
	for (const { word, name, detail } of test.notes) if (bad.length && word !== "PASS" && word !== "KNOWN" || entry.speed) console.log(`  ${word.padEnd(6)}${name}${detail ? `: ${detail}` : ""}`);
}

function finishRecording() {
	const found = { same: 0, changed: 0, new: 0, gone: 0 };
	for (const file of files) {
		const own = results.get(file);
		const isWhole = positionals.length === 0;
		const next = isWhole ? {} : { ...own.saved.results };
		for (const [key, value] of recorded.get(file)) {
			const apart = key in own.saved.results ? shownDifferences(own.saved.results[key], value) : null;
			const word = apart === null ? "new" : apart.length > 0 ? "changed" : "same";
			found[word] += 1;
			if (word === "changed") console.log(`${file} | ${key}\n      ${apart.join("\n      ")}`);
			next[key] = value;
		}
		if (isWhole) for (const key of Object.keys(own.saved.results)) if (!(key in next)) { found.gone += 1; console.log(`${file} | ${key}: no longer recorded`); }
		if (values.dry || recorded.get(file).size === 0) continue;
		own.saved = { pi: version, results: next };
		own.writeSaved();
	}
	if (!values.dry && positionals.length === 0) writeFileSync(versionPath, `${JSON.stringify({ version }, null, "\t")}\n`);
	console.log(`\npi ${savedVersions.join(" and ") || "nothing"} -> ${version}: ${found.same} same, ${found.changed} changed, ${found.new} new, ${found.gone} gone, ${counts.unstable ?? 0} unstable, ${counts.failed ?? 0} failed${values.dry ? ". Nothing was written" : ""}`);
	return !counts.unstable && !counts.failed;
}

async function stop(signal) {
	if (isStopping) return;
	isStopping = true;
	console.log(`Stopped by ${signal}`);
	await Promise.all([...running].map((test) => test.close()));
	rmSync(root, { recursive: true, force: true });
	process.exit(130);
}
for (const signal of ["SIGINT", "SIGTERM", "SIGHUP"]) process.on(signal, () => stop(signal));
process.on("exit", () => rmSync(root, { recursive: true, force: true }));

const begun = performance.now();
const waiting = [...chosen].sort((first, second) => Number(Boolean(first.alone)) - Number(Boolean(second.alone)));
const together = waiting.filter((entry) => !entry.alone && !values.speed);
const alone = waiting.filter((entry) => entry.alone || values.speed);
await Promise.all(Array.from({ length: Math.min(jobs, together.length) }, async () => { while (together.length > 0 && !isStopping) await handle(together.shift()); }));
for (const entry of alone) if (!isStopping) await handle(entry);
const seconds = ((performance.now() - begun) / 1000).toFixed(0);
let isFine;
if (values.record) isFine = finishRecording();
else {
	if (values.accept) for (const file of new Set(chosen.map((entry) => entry.file))) results.get(file).writeAccepted();
	console.log(`\n${chosen.length} tests in ${seconds} s against pi ${wantedVersion}: ${Object.entries(counts).map(([word, count]) => `${count} ${word}`).join(", ")}`);
	isFine = !counts.FAIL && !counts.ERROR;
}
process.exitCode = isFine ? 0 : 1;
