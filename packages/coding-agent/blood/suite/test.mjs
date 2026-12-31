import { createHash } from "node:crypto";
import { Place, runProgram, Session, sleep, startMock } from "./lab.mjs";

const longText = 2000;
const keptText = 300;
const guardRestMs = 250;
const format = (value) => (value === undefined || Number.isNaN(value) ? "-" : value >= 100 ? value.toFixed(0) : value.toFixed(1));

function brief(value) {
	if (typeof value === "string") return value.length <= longText ? value : { start: value.slice(0, keptText), end: value.slice(-keptText), length: value.length, sha256: createHash("sha256").update(value).digest("hex") };
	if (typeof value !== "object" || value === null) return value;
	if (Array.isArray(value)) return value.map(brief);
	return Object.fromEntries(Object.entries(value).map(([name, item]) => [name, brief(item)]));
}

/** Ends a test after its first failed check: what follows would only wait for things that cannot come. */
export class Stopped extends Error {}

export class Test {
	constructor({ entry, program, command, pi, modules, root, number, searchTools, goesOn }) {
		Object.assign(this, { entry, app: program, command, pi, modules, root, number, searchTools, goesOn });
		this.values = new Map();
		this.notes = [];
		this.places = [];
		this.sessions = new Set();
		this.opened = [];
		this.endings = [];
		this.keys = 200;
		this.isOver = false;
	}

	async play() {
		this.options = this.entry.options;
		this.mock = await startMock(this.entry.answer?.bind(this));
		if (!this.entry.noScreen) await this.reopen();
		await this.entry.run(this);
		if (this.entry.ends) await this.ending();
		if (this.mock.requests.failure) throw this.mock.requests.failure;
	}

	place(options = {}) {
		const place = new Place(this.root, `t${String(this.number).padStart(4, "0")}x${this.places.length + 1}`, { mock: this.mock, program: this.app, pi: this.pi, searchTools: this.entry.needsSearchTools && this.searchTools, ...this.options, ...options });
		this.places.push(place);
		return place;
	}

	async open(options = {}) {
		if (this.isOver) throw new Error("the test is over");
		const { cols = 120, rows = 40, args = [], waits = true } = { ...this.options, ...options };
		const session = new Session({ place: options.place ?? this.place(options), program: this.app, command: [...this.command, ...args], modules: this.modules, cols, rows, mock: this.mock });
		this.sessions.add(session);
		if (waits) await session.start();
		return session;
	}

	async reopen(options = {}) {
		if (this.session) { this.sessions.delete(this.session); await this.session.close(); }
		this.session = await this.open(options);
	}

	run(args, { place = this.place(), ...options } = {}) { return runProgram({ place, command: this.command, args, ...options }).then((ended) => ({ ...ended, place })); }

	runPi(args, { place, ...options }) { return runProgram({ place, command: [process.execPath, this.pi], args, ...options }); }

	send(data) { this.session.screen.send(data); }
	settle(limit) { return this.session.screen.settled(limit); }

	async press(...sent) {
		for (const data of sent) { this.send(data); await this.settle(); }
	}

	async say(text) {
		await this.session.command(text);
		await this.settle();
	}

	async sees(text, limit) { this.check(`shows "${text}"`, (await this.session.screen.shows(text, limit)) ? "" : `${this.session.isAlive ? "not in" : "the app ended"}\n${this.session.screen.text().trimEnd()}`); }

	note(word, name, detail = "") { if (!this.isOver || word === "ERROR" || word === "FAIL" || word === "PASS" || word === "KNOWN") this.notes.push({ word, name, detail }); }
	check(name, problem, detail) {
		if (this.isOver) return;
		this.note(problem ? "FAIL" : "PASS", name, problem || detail);
		if (problem && !this.goesOn) throw new Stopped(name);
	}
	known(name, detail) { if (!this.isOver) this.note("KNOWN", name, detail); }

	same(name, value) {
		if (this.isOver) return;
		if (this.values.has(name)) throw new Error(`two results are called "${name}"`);
		this.values.set(name, brief(JSON.parse(JSON.stringify(value ?? null))));
	}

	matchesPi(name, options) { this.same(name, this.session.snapshot(options)); }
	compare(name) { this.matchesPi(name); }
	base() {}

	measure(name, found, { unit, limit = {}, problem = "", note = "" }) {
		const over = Object.entries(limit).filter(([part, most]) => found[part] === undefined || found[part] > most).map(([part, most]) => `${part} is over ${format(most)} ${unit}`);
		const text = `${Object.entries(found).map(([part, value]) => `${part} ${format(value)}`).join(", ")} ${unit}${note ? `, ${note}` : ""}`;
		const isBad = problem || over.length > 0;
		this.note(isBad ? "FAIL" : "PASS", name, [text, problem, ...over].filter(Boolean).join("; "));
	}

	colorsIn(background) { return [...new Set(this.session.screen.cells().flat().filter((cell) => cell.background === background && cell.text.trim()).map((cell) => cell.look))].sort().join(); }

	async window(specs, name = "the window") {
		const isShown = await this.session.panel(specs);
		this.opened = specs;
		if (!isShown) this.check(`${name} opens`, this.session.isAlive ? "it never came" : "the app ended");
		if (!specs.at(-1).quiet) await sleep(guardRestMs);
		return isShown;
	}

	async dismiss() {
		const id = this.opened.at(-1)?.id;
		this.send("Q");
		if (!await this.session.screen.until(() => !this.session.screen.text().includes(`${id} `), 3000)) this.check(`${id} closes`, "it stays");
		await this.settle();
	}

	async event(test, limit) {
		const found = () => this.session.events().find(test);
		await this.session.screen.until(() => found() !== undefined, limit);
		return found();
	}

	async stopReply() {
		this.send("\x15");
		await this.settle(300);
		this.send("\x1b");
		await this.settle(5000);
	}

	async ending() {
		this.check("the chat can be used", await this.session.chatWorks());
		const isAlive = this.session.isAlive;
		const found = await this.session.quit();
		this.check("quits when asked", !isAlive ? `it had already ended with code ${found.code}` : found.hasEnded ? "" : "it still runs after 6 s");
		this.check("the terminal is as before", found.hasEnded ? found.leftovers.join(", ") : "it did not quit");
		this.check("no process is left", found.processes.join(", "));
	}

	/** Runs `work` when the test is over, however it ended. */
	atEnd(work) { this.endings.push(work); }

	async close() {
		for (const work of this.endings.splice(0)) work();
		await Promise.all([...this.sessions].map((session) => session.close()));
		this.mock?.close();
		await Promise.all(this.places.map((place) => place.remove()));
	}
}

export { sleep };
