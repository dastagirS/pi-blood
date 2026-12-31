import { appendFileSync, existsSync, readFileSync } from "node:fs";
import { basename, dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import type { ExtensionAPI, ExtensionContext, Theme } from "@earendil-works/pi-coding-agent";
import { matchesKey, type OverlayHandle, type OverlayOptions, type TUI, truncateToWidth, visibleWidth } from "@earendil-works/pi-tui";

type Fault = "hang" | "throw" | "exit";
type Moment = "render" | "input" | "dispose" | "factory";
type Start = number | string;
type Step = { after: Start; do: "hide" | "show" | "focus" | "unfocus" | "change" | "close" | "reload" | "theme" };

interface Spec {
	id: string;
	place?: "overlay" | "editor" | "aboveEditor" | "belowEditor";
	options?: OverlayOptions;
	visibleFrom?: number;
	optionsAsFunction?: boolean;
	color?: string;
	count?: number;
	text?: string[];
	plain?: string[];
	list?: number;
	everyLineChanges?: boolean;
	animateMs?: number;
	releases?: boolean;
	ignoresKeys?: boolean;
	quiet?: boolean;
	fault?: { do: Fault; at: Moment; key?: string };
	flood?: number;
	blow?: { characters: number; unit: string };
	steps?: Step[];
	closeTwice?: boolean;
	drawAfterClose?: boolean;
	after?: Start;
	next?: Spec;
	asksToWrite?: boolean;
	slowMs?: number;
	repeat?: { times: number; openMs: number; pauseMs: number };
}

const folder = dirname(fileURLToPath(import.meta.url));
const name = basename(folder);
const closeKey = "Q";
const wordLetters = 8;
const listRows = 18;
const mouseTypes = new Set(["press", "release", "click", "wheel", "drag"]);
const signalMs = 5;
const signalWaitMs = 30_000;
const pause = (ms: number) => new Promise((done) => setTimeout(done, ms));

function word(index: number): string {
	return Array.from({ length: wordLetters }, (_, at) => String.fromCharCode(97 + ((index * 7 + at * 3) % 26))).join("");
}

const signals = new Map<string, Promise<void>>();

async function given(file: string): Promise<void> {
	const end = Date.now() + signalWaitMs;
	while (!existsSync(file) && Date.now() < end) await pause(signalMs);
}

/** Waits a time, or for the test to give the signal of that name. All that wait for one signal go on in their order. */
async function reached(start: Start, work: string): Promise<void> {
	if (typeof start === "number") { await pause(start); return; }
	const file = join(work, `signal-${start}`);
	const signal = signals.get(file) ?? given(file);
	signals.set(file, signal);
	await signal;
}

function fail(kind: Fault, log: (entry: object) => void): void {
	log({ failing: kind });
	if (kind === "throw") throw new Error("the fixture failed on purpose");
	if (kind === "exit") process.exit(3);
	const end = Date.now() + 600_000;
	while (Date.now() < end) {}
}

class Panel {
	wantsKeyRelease: boolean;
	focused = false;
	private hits = 0;
	private selected = 0;
	private isClosed = false;
	private isDrawn = false;
	private isAllowed = false;
	private timer: ReturnType<typeof setInterval> | undefined;

	constructor(private spec: Spec, private tui: TUI, private theme: Theme, private log: (entry: object) => void, private done: (result: string) => void, private drawn: () => void) {
		this.wantsKeyRelease = spec.releases ?? false;
		if (spec.fault?.at === "factory") fail(spec.fault.do, this.log);
		if (spec.animateMs) this.timer = setInterval(() => this.change(), spec.animateMs);
		if (spec.flood) void this.runFlood(spec.flood);
	}

	private async runFlood(changes: number) {
		for (let index = 0; index < changes && !this.isClosed; index += 1) {
			this.change();
			if (index % 100 === 99) await new Promise((done) => setImmediate(done));
		}
		this.log({ flooded: this.hits });
	}

	change() {
		this.hits += 1;
		this.tui.requestRender();
	}

	private content(): string[] {
		const { spec, theme } = this;
		const title = `${spec.id} ${word(this.hits)} ${this.hits}`;
		if (spec.blow) return [title, spec.blow.unit.repeat(Math.ceil(spec.blow.characters / spec.blow.unit.length)), "last"];
		if (spec.text) return [title, ...spec.text];
		if (spec.list) {
			const first = Math.max(0, Math.min(this.selected - Math.floor(listRows / 2), spec.list - listRows));
			return [title, ...Array.from({ length: listRows }, (_, row) => (first + row === this.selected ? theme.fg("accent", `> item ${first + row}`) : `  item ${first + row}`))];
		}
		const colors = ["accent", "muted", "success", "warning", "error"] as const;
		return Array.from({ length: spec.count ?? 4 }, (_, row) => (row === 0 ? theme.bold(title) : theme.fg(colors[row % colors.length], `row ${row}${spec.everyLineChanges ? ` ${word(this.hits + row)}` : ""}`)));
	}

	render(width: number): string[] {
		const { spec } = this;
		if (!this.isDrawn) this.drawn();
		this.isDrawn = true;
		if (spec.fault?.at === "render" && (!spec.fault.key || this.hits > 0)) fail(spec.fault.do, this.log);
		if (spec.blow) return this.content();
		const background = `\x1b[48;2;${spec.color ?? "18;52;86"}m`;
		return this.content().map((line) => {
			const cut = visibleWidth(line) > width ? truncateToWidth(line, width, "") : line;
			return `${background}${cut}${background}${" ".repeat(Math.max(0, width - visibleWidth(cut)))}\x1b[0m`;
		});
	}

	handleInput(data: string): void {
		const { spec } = this;
		if (!spec.quiet) this.log({ key: data.length > 4000 ? `${data.length} characters` : data });
		if (spec.ignoresKeys) return;
		if (spec.fault?.at === "input" && (!spec.fault.key || spec.fault.key === data)) fail(spec.fault.do, this.log);
		const end = Date.now() + (spec.slowMs ?? 0);
		while (Date.now() < end) {}
		if (spec.asksToWrite) {
			if (matchesKey(data, "tab") || matchesKey(data, "right")) this.isAllowed = !this.isAllowed;
			if (matchesKey(data, "enter")) this.close(this.isAllowed ? "allowed" : "denied");
			if (matchesKey(data, "escape")) this.close("denied");
		}
		if (data === closeKey) { this.close("closed by key"); return; }
		if (matchesKey(data, "down")) this.selected = Math.min(this.selected + 1, (spec.list ?? 1) - 1);
		if (matchesKey(data, "up")) this.selected = Math.max(this.selected - 1, 0);
		if (data === "y" || data === "n") this.close(data === "y" ? "yes" : "no");
		this.change();
	}

	handleMouse(event: { type: string; button: string; x: number; y: number; width: number; height: number }) {
		if (mouseTypes.has(event.type)) this.log({ mouse: [event.type, event.button, event.x, event.y, event.width, event.height] });
		return { handled: true };
	}

	invalidate(): void {}

	close(result: string): void {
		this.done(result);
		if (this.spec.closeTwice) this.done("second close");
		if (this.spec.drawAfterClose) for (let index = 0; index < 50; index += 1) setTimeout(() => this.change(), index * 10);
	}

	dispose(): void {
		this.isClosed = true;
		clearInterval(this.timer);
		if (!this.spec.quiet) this.log({ disposed: true });
		if (this.spec.fault?.at === "dispose") fail(this.spec.fault.do, this.log);
	}
}

export default function (pi: ExtensionAPI) {
	async function open(spec: Spec, ctx: ExtensionContext & { reload?: () => Promise<void> }): Promise<string | undefined> {
		const file = join(ctx.cwd, "events.log");
		const log = (entry: object) => appendFileSync(file, `${JSON.stringify({ id: spec.id, ...entry })}\n`);
		const drawn = () => appendFileSync(join(ctx.cwd, "drawn.log"), `${spec.id}\n`);
		if (spec.after) await reached(spec.after, ctx.cwd);
		if (spec.plain) { ctx.ui.setWidget(spec.id, spec.plain, { placement: spec.place === "belowEditor" ? "belowEditor" : "aboveEditor" }); drawn(); return; }
		let panel: Panel | undefined;
		if (spec.place === "aboveEditor" || spec.place === "belowEditor") {
			ctx.ui.setWidget(spec.id, (tui, theme) => { panel = new Panel(spec, tui, theme, log, () => ctx.ui.setWidget(spec.id, undefined), drawn); return panel; }, { placement: spec.place });
		}
		let handle: OverlayHandle | undefined;
		const run = async () => {
			for (const step of spec.steps ?? []) {
				await reached(step.after, ctx.cwd);
				if (step.do === "hide") handle?.setHidden(true);
				if (step.do === "show") handle?.setHidden(false);
				if (step.do === "focus") handle?.focus();
				if (step.do === "unfocus") handle?.unfocus();
				if (step.do === "change") panel?.change();
				if (step.do === "close") panel?.close("closed by timer");
				if (step.do === "reload") await ctx.reload?.();
				const themed = step.do === "theme" ? ctx.ui.setTheme("light") : undefined;
				log({ step: step.do, ...(themed && { themed }) });
			}
		};
		run().catch((cause) => log({ failed: cause instanceof Error ? cause.message : String(cause) }));
		if (panel) return;
		const { visibleFrom } = spec;
		const options: OverlayOptions = { ...spec.options, ...(visibleFrom !== undefined && { visible: (columns: number) => columns >= visibleFrom }) };
		const { times, openMs, pauseMs } = spec.repeat ?? { times: 1, openMs: 0, pauseMs: 0 };
		let result: string | undefined;
		for (let round = 0; round < times; round += 1) {
			if (openMs) setTimeout(() => panel?.close("closed by timer"), openMs);
			try {
				result = await ctx.ui.custom<string>((tui, theme, _keys, done) => { panel = new Panel(spec, tui, theme, log, done, drawn); return panel; }, {
					overlay: spec.place !== "editor",
					overlayOptions: spec.optionsAsFunction ? () => options : options,
					onHandle: (given) => { handle = given; },
				});
				if (!spec.quiet) log({ result });
			} catch (cause) {
				log({ rejected: cause instanceof Error ? cause.message : String(cause) });
			}
			if (result === "allowed") appendFileSync(join(ctx.cwd, "written.log"), "written\n");
			if (spec.next) return open(spec.next, ctx);
			if (pauseMs) await pause(pauseMs);
		}
		return result;
	}

	const read = (file: string): Spec[] => (existsSync(file) ? JSON.parse(readFileSync(file, "utf8")) : []);
	const openAll = (specs: Spec[], ctx: ExtensionContext) => Promise.all(specs.map((spec) => open(spec, ctx)));

	pi.registerCommand(`open-${name}`, {
		description: "Open what case.json asks for",
		handler: async (_args, ctx) => {
			appendFileSync(join(ctx.cwd, "events.log"), `${JSON.stringify({ pid: process.pid })}\n`);
			void openAll(read(join(ctx.cwd, `case-${name}.json`)), ctx);
		},
	});
	pi.registerTool({
		name: `ask_${name}`,
		label: "Ask",
		description: "Ask in a window",
		parameters: { type: "object", properties: {} } as never,
		execute: async (_id, _input, _signal, _update, ctx) => ({ content: [{ type: "text", text: `the window said ${await open({ id: "tool" }, ctx)}` }], details: {} }),
	});
	if (existsSync(join(folder, "start.json"))) pi.on("session_start", (_event, ctx) => { void openAll(read(join(folder, "start.json")), ctx); });
	if (existsSync(join(folder, "guard.json"))) {
		pi.on("tool_call", async (event, ctx) => {
			if (event.toolName !== "bash") return;
			const answer = await open(read(join(folder, "guard.json"))[0], ctx);
			if (answer !== "yes") return { block: true, reason: `the window said ${answer}` };
		});
	}
}
