import { existsSync, rmSync } from "node:fs";
import { join, resolve } from "node:path";
import { parseArgs } from "node:util";
import { breaking } from "./break.mjs";
import { Lab, startMock } from "./lab.mjs";
import { looks } from "./looks.mjs";
import { speed } from "./speed.mjs";

const caseSeconds = 120;
const shownDifferences = 3;
const groups = { speed, looks, break: breaking };
const topics = {
	closing: ["typing while a window opens and closes", "text sent together with the closing key", "closing key, text and Enter in one go", "closing key and a stopping key during a reply", "closing key and a paste in one go", "closing key opens the next window", "keys typed before a question answer nothing", "stray keys never allow a write", "a slow window closes under a newer question", "a slow window closes under the app's own question", "closing key above an older window", "keys typed before the app's own question", "keys during a crash"],
	widgets: ["widgets", "widget heights", "widget moved"].flatMap((name) => ["120x40", "80x24", "40x12"].map((size) => `${name} ${size}`)).concat("resize"),
};
const { values } = parseArgs({
	options: {
		app: { type: "string" },
		pi: { type: "string" },
		modules: { type: "string", default: join(import.meta.dirname, "../../../..") },
		group: { type: "string", multiple: true },
		case: { type: "string", multiple: true },
		topic: { type: "string", multiple: true },
		keys: { type: "string", default: "200" },
		list: { type: "boolean", default: false },
	},
});
const all = Object.entries(groups).flatMap(([group, cases]) => Object.entries(cases).map(([name, entry]) => ({ group, name, ...(typeof entry === "function" ? { run: entry } : entry) })));
if (values.list) {
	for (const { group, name, skipsPi } of all) console.log(`${group.padEnd(7)}${name}${skipsPi ? `  (not in pi: ${skipsPi})` : ""}`);
	process.exit(0);
}
const wanted = values.case || values.topic ? [...(values.case ?? []), ...(values.topic ?? []).flatMap((name) => topics[name] ?? [])] : null;
const unknown = [...(values.topic ?? []).filter((name) => !topics[name]), ...(values.group ?? []).filter((name) => !groups[name]), ...(wanted ?? []).filter((name) => !all.some((entry) => entry.name === name))];
const missing = [values.app, values.pi].filter((file) => file && !existsSync(file));
const problem = unknown.length ? `Unknown: ${unknown.join(", ")}. --list shows all cases` : missing.length ? `Not found: ${missing.join(", ")}` : !values.app && !values.pi ? "Give --app <Pi Blood>, --pi <pi's cli.js> or both" : !existsSync(join(values.modules, "node_modules/@xterm/headless")) ? "Run npm install --ignore-scripts at the repository root, or give --modules <a folder with node_modules/@xterm/headless>" : "";
if (problem) {
	console.error(problem);
	process.exit(2);
}
const chosen = all.filter(({ group, name }) => (!values.group || values.group.includes(group)) && (!wanted || wanted.includes(name)));
const commands = { ...(values.pi && { pi: [process.execPath, resolve(values.pi)] }), ...(values.app && { blood: [resolve(values.app)] }) };
const mock = await startMock();
const lab = new Lab({ mock, modules: resolve(values.modules), commands });
const counts = {};
let isStopping = false;

function say(status, app, name, detail) {
	if (isStopping) return;
	const word = app === "pi" && status === "FAIL" ? "PI" : status;
	counts[app] ??= {};
	counts[app][word] = (counts[app][word] ?? 0) + 1;
	console.log(`  ${word.padEnd(6)}${app.padEnd(6)}${name}${detail ? `: ${detail}` : ""}`);
}

const format = (value) => (value === undefined || Number.isNaN(value) ? "-" : value >= 100 ? value.toFixed(0) : value.toFixed(1));

class Trial {
	constructor(entry, app, records) {
		Object.assign(this, { entry, app, records, mock, keys: Number(values.keys), opened: [], baseCells: null, isOver: false });
	}

	async reopen(options = {}) {
		if (this.isOver) throw new Error("the case is over");
		await this.session?.close();
		this.session = await lab.open(this.app, { ...(typeof this.entry.options === "function" ? this.entry.options() : this.entry.options), ...options });
	}

	check(name, problem, detail) {
		if (this.isOver) return;
		const since = problem && this.app === "blood" && this.entry.since ? ` (${this.entry.since})` : "";
		say(problem ? "FAIL" : "PASS", this.app, name, problem ? `${problem}${since}` : detail);
	}

	known(name, detail) { if (!this.isOver) say(this.app === "pi" ? "FAIL" : "KNOWN", this.app, name, detail); }

	same(name, value, known) {
		if (this.app === "pi") { this.records.set(name, value); return; }
		if (!this.records.has(name)) { say("SKIP", this.app, name, "nothing from pi to compare with"); return; }
		if (known && this.records.get(name) !== value) { say("KNOWN", this.app, name, `${value} instead of ${this.records.get(name)}, ${known}`); return; }
		this.check(name, this.records.get(name) === value ? "" : `${value} instead of ${this.records.get(name)}`);
	}

	measure(name, found, { unit, limit = {}, problem = "", note = "" }) {
		const over = Object.entries(limit).filter(([part, most]) => found[part] === undefined || found[part] > most).map(([part, most]) => `${part} is over ${format(most)} ${unit}`);
		const text = `${Object.entries(found).map(([part, value]) => `${part} ${format(value)}`).join(", ")} ${unit}${note ? `, ${note}` : ""}`;
		say(problem || over.length ? "FAIL" : "PASS", this.app, name, [text, problem, ...over].filter(Boolean).join("; "));
	}

	base() { this.baseCells = this.session.screen.cells(); }

	compare(name, known) {
		const cells = this.session.screen.cells();
		if (this.app === "pi") { this.records.set(`cells ${name}`, { cells, base: this.baseCells }); return; }
		const other = this.records.get(`cells ${name}`);
		if (!other) { say("SKIP", this.app, name, "nothing from pi to compare with"); return; }
		const isSame = (left, right) => left?.text === right?.text && left?.look === right?.look;
		const differences = [];
		let before = 0;
		cells.forEach((line, row) => line.forEach((cell, column) => {
			const wanted = other.cells[row]?.[column];
			if (isSame(cell, wanted)) return;
			const [ownBase, otherBase] = [this.baseCells?.[row]?.[column], other.base?.[row]?.[column]];
			if (ownBase && otherBase && !isSame(ownBase, otherBase) && isSame(cell, ownBase) && isSame(wanted, otherBase)) { before += 1; return; }
			differences.push(`row ${row} column ${column} "${cell.text}" ${cell.look} instead of "${wanted?.text}" ${wanted?.look}`);
		}));
		if (known && differences.length) { say("KNOWN", this.app, name, `${differences.length} cells differ, ${known}`); return; }
		this.check(name, differences.length ? `${differences.length} cells differ, ${differences.slice(0, shownDifferences).join("; ")}` : "", before ? `${before} cells differed before the window opened` : "");
	}

	colorsIn(background) { return [...new Set(this.session.screen.cells().flat().filter((cell) => cell.background === background && cell.text.trim()).map((cell) => cell.look))].sort().join(); }

	async window(specs, name = "the window") {
		const isShown = await this.session.panel(specs);
		this.opened = specs;
		if (!isShown) this.check(`${name} opens`, this.session.isAlive ? "it never came" : "the app ended");
		return isShown;
	}

	async dismiss() {
		const id = this.opened.at(-1)?.id;
		this.session.screen.send("Q");
		if (!await this.session.screen.until(() => !this.session.screen.text().includes(`${id} `), 3000)) this.check(`${id} closes`, "it stays");
		await this.session.screen.settled();
	}

	async event(test, limit) {
		const found = () => this.session.events().find(test);
		await this.session.screen.until(() => found() !== undefined, limit);
		return found();
	}

	async stopReply() {
		this.session.screen.send("\x15");
		await this.session.screen.settled(300);
		this.session.screen.send("\x1b");
		await this.session.screen.settled(5000);
	}

	async ending() {
		this.check("the chat can be used", await this.session.chatWorks());
		const isAlive = this.session.isAlive;
		const found = await this.session.quit();
		this.check("quits when asked", !isAlive ? `it had already ended with code ${found.code}` : found.hasEnded ? "" : "it still runs after 6 s");
		this.check("the terminal is as before", found.hasEnded ? found.leftovers.join(", ") : "it did not quit");
		this.check("no process is left", found.processes.join(", "));
	}
}

let hasBroken = false;
async function stop(signal) {
	if (isStopping) return;
	isStopping = true;
	console.log(`\nStopped by ${signal}`);
	await lab.close();
	process.exit(130);
}
for (const signal of ["SIGINT", "SIGTERM", "SIGHUP"]) process.on(signal, () => stop(signal));
process.on("exit", () => rmSync(lab.root, { recursive: true, force: true }));

try {
	for (const entry of chosen) {
		console.log(`\n${entry.group} | ${entry.name}`);
		const records = new Map();
		for (const app of Object.keys(commands)) {
			if (app === "pi" && entry.skipsPi) { say("SKIP", app, "cannot run there", entry.skipsPi); continue; }
			const trial = new Trial(entry, app, records);
			const seconds = entry.limit ?? caseSeconds;
			let timer;
			const work = (async () => {
				await trial.reopen();
				await entry.run(trial);
				if (entry.group === "break" && !entry.endsItself) await trial.ending();
			})();
			try {
				await Promise.race([work, new Promise((_, reject) => { timer = setTimeout(() => reject(new Error(`the case took over ${seconds} s`)), seconds * 1000); })]);
			} catch (cause) {
				if (isStopping) break;
				hasBroken = true;
				say("ERROR", app, "the case did not finish", cause.message);
			} finally {
				clearTimeout(timer);
				trial.isOver = true;
				await trial.session?.close();
				work.catch(() => {});
			}
		}
	}
} finally {
	if (!isStopping) await lab.close();
}
console.log();
for (const [app, found] of Object.entries(counts)) console.log(`${app}: ${Object.entries(found).map(([word, count]) => `${count} ${word}`).join(", ")}`);
process.exitCode = hasBroken || counts.blood?.FAIL ? 1 : 0;
