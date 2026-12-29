import { tell } from "./wire.mjs";

const SCREENS_MAX = 32;
const TOO_MANY_SCREENS = `Extensions can show at most ${SCREENS_MAX} widgets and windows at once`;
const LINES_MAX = 1000;
const LINE_BYTES_MAX = 64 * 1024;
const PART_CHARS_MAX = 1024 * 1024;
const COMPONENTS_MAX = 10_000;
const RENDER_INTERVAL_MS = 16;
const WIDGET_LINES_MAX = 10;
const TAB = "   ";
const DEFAULT_COLUMNS = 80;
const DEFAULT_ROWS = 24;
const CHALK_LEVELS = { truecolor: 3, "256color": 2 };
const THEME_FILE = "modes/interactive/theme/theme.js";
const THEME_KEYS = [Symbol.for("@earendil-works/pi-coding-agent:theme"), Symbol.for("@mariozechner/pi-coding-agent:theme")];
const OPTION_FIELDS = ["width", "minWidth", "maxHeight", "anchor", "offsetX", "offsetY", "row", "col", "margin", "nonCapturing"];
const MARGIN_SIDES = ["top", "right", "bottom", "left"];
const RENDERING_MOUSE_EVENTS = new Set(["press", "click", "drag", "wheel"]);

const plainTheme = new Proxy({}, {
	get: (_target, name) => {
		if (typeof name === "symbol" || name === "then") return undefined;
		if (name === "getFgAnsi" || name === "getBgAnsi") return () => "";
		if (name === "getThinkingBorderColor" || name === "getBashModeBorderColor") return () => String;
		if (name === "style") return String;
		if (name === "name") return "plain";
		return (...values) => String(values.at(-1) ?? "");
	},
});

function isSameColors(known = {}, colors = {}) {
	const names = Object.keys(known);
	return names.length === Object.keys(colors).length && names.every((name) => known[name] === colors[name]);
}

function isSameTheme(known, theme) {
	if (!known || !theme) return known === theme;
	return known.name === theme.name && known.mode === theme.mode && isSameColors(known.fg, theme.fg) && isSameColors(known.bg, theme.bg);
}

function copyMargin(margin) {
	if (typeof margin !== "object" || margin === null) return margin;
	const copy = {};
	for (const side of MARGIN_SIDES) if (margin[side] !== undefined) copy[side] = margin[side];
	return copy;
}

function copyOptions(options = {}) {
	const copy = {};
	for (const name of OPTION_FIELDS) if (options[name] !== undefined) copy[name] = name === "margin" ? copyMargin(options.margin) : options[name];
	return copy;
}

function isSameMargin(known, margin) {
	if (typeof known !== "object" || typeof margin !== "object" || known === null || margin === null) return Object.is(known, margin);
	return MARGIN_SIDES.every((side) => Object.is(known[side], margin[side]));
}

function isSameOptions(known, options = {}) {
	return OPTION_FIELDS.every((name) => (name === "margin" ? isSameMargin(known.margin, options.margin) : Object.is(known[name], options[name])));
}

function dispose(component) {
	try {
		component.dispose?.();
	} catch (cause) {
		console.error("An extension component failed in dispose():", cause);
	}
}

function changedParts(known, lines) {
	const parts = [];
	const shorter = Math.min(known.length, lines.length);
	let start = 0;
	while (start < shorter && known[start] === lines[start]) start += 1;
	let same = 0;
	while (same < shorter - start && known[known.length - 1 - same] === lines[lines.length - 1 - same]) same += 1;
	const knownEnd = known.length - same;
	const end = lines.length - same;
	const paired = Math.min(knownEnd, end);
	let part;
	let chars = 0;
	for (let index = start; index < end; index += 1) {
		if (index < paired && known[index] === lines[index]) {
			part = undefined;
			continue;
		}
		if (!part || chars + lines[index].length > PART_CHARS_MAX) {
			part = { at: index, removed: 0, lines: [] };
			chars = 0;
			parts.push(part);
		}
		part.lines.push(lines[index]);
		chars += lines[index].length;
		if (index < paired) part.removed += 1;
	}
	if (knownEnd > end) parts.push({ at: end, removed: knownEnd - end, lines: [] });
	return parts;
}

export class Screens {
	constructor({ getModules, getState }) {
		this.getModules = getModules;
		this.getState = getState;
		this.open = new Map();
		this.widgets = new Map();
		this.retired = new Set();
		this.errors = new WeakMap();
		this.lastId = 0;
		this.lastFlushAt = 0;
		this.isRequested = false;
		this.isDrawing = false;
		this.hasForeignOverlay = false;
		this.size = { columns: DEFAULT_COLUMNS, rows: DEFAULT_ROWS };
		for (const key of THEME_KEYS) {
			Object.defineProperty(globalThis, key, { configurable: true, get: () => this.currentTheme(), set: (theme) => { this.themeInUse = theme; } });
		}
	}

	currentTheme() {
		this.themeInUse ??= this.buildTheme();
		return this.themeInUse;
	}

	buildTheme() {
		const source = this.getState().ui?.theme;
		if (!source) return plainTheme;
		try {
			const modules = this.getModules();
			const { Theme } = modules.piFile(THEME_FILE);
			const { THEME_TOKENS } = modules.piFile("modes/interactive/theme/theme-tokens.js");
			const colors = { foreground: {}, background: {} };
			for (const [name, { slot, fallback }] of Object.entries(THEME_TOKENS)) {
				const color = (slot === "background" ? source.bg : source.fg)?.[name];
				if (color !== undefined || fallback === undefined) colors[slot][name] = color ?? "";
			}
			modules.piRequire("chalk").default.level = CHALK_LEVELS[source.mode] ?? CHALK_LEVELS.truecolor;
			return new Theme(colors.foreground, colors.background, source.mode, { name: source.name });
		} catch (cause) {
			console.error("The theme could not be used for extensions:", cause);
			return plainTheme;
		}
	}

	uiTheme() {
		return this.currentTheme() === plainTheme ? plainTheme : this.getModules().piFile(THEME_FILE).theme;
	}

	loadTerminal() {
		if (this.terminal) return this.terminal;
		const modules = this.getModules();
		const terminal = { ...modules.tuiFile("index.js"), dispatchMouseEvent: modules.tuiFile("tui.js").dispatchMouseEvent };
		[this.cursorStart, this.cursorEnd] = terminal.renderFakeCursor("\0").split("\0");
		const loadKeys = () => this.loadKeybindings();
		terminal.setKeybindings(new Proxy({}, {
			get: (_target, name) => {
				const value = loadKeys()[name];
				return typeof value === "function" ? value.bind(loadKeys()) : value;
			},
			getPrototypeOf: () => Object.getPrototypeOf(loadKeys()),
		}));
		this.terminal = terminal;
		this.applyTerminalState();
		return terminal;
	}

	loadKeybindings() {
		if (!this.keybindings) {
			this.keybindings = this.getModules().piFile("core/keybindings.js").KeybindingsManager.create();
			this.terminal.setKeybindings(this.keybindings);
		}
		return this.keybindings;
	}

	applyTerminalState() {
		const { ui } = this.getState();
		this.terminal.setKittyProtocolActive(ui?.kitty === true);
		this.terminal.setCapabilityOverrides({ images: null, ...(ui?.theme && { trueColor: ui.theme.mode === "truecolor" }) });
	}

	updateState(previous) {
		const { ui } = this.getState();
		if (!ui) return;
		this.hasForeignOverlay = ui.hasOverlay === true && !this.hasOwnOverlay();
		this.resize(ui);
		if (this.terminal) this.applyTerminalState();
		if (isSameTheme(previous.ui?.theme, ui.theme)) return;
		this.themeInUse = undefined;
		for (const screen of [...this.open.values()]) this.attempt(screen, () => screen.component.invalidate?.());
		this.request();
	}

	resize({ columns, rows }) {
		if (!(columns > 0 && rows > 0) || (columns === this.size.columns && rows === this.size.rows)) return;
		this.size = { columns, rows };
		this.request();
	}

	tuiFor(extension) {
		if (extension.tui) return extension.tui;
		const screens = this;
		extension.tui = {
			mode: "fullscreen",
			terminal: {
				get columns() { return screens.size.columns; },
				get rows() { return screens.size.rows; },
				get kittyProtocolActive() { return screens.getState().ui?.kitty === true; },
			},
			get fullRedraws() { return screens.getState().ui?.fullRedraws ?? 0; },
			requestRender: () => this.request(),
			renderNow: () => this.flush(),
			hasOverlay: () => this.hasForeignOverlay || this.hasOwnOverlay(),
			showOverlay: (component, options) => this.handleFor(this.show(extension, component, "overlay", options)),
			setFocus: (component) => this.setFocus(component),
		};
		return extension.tui;
	}

	custom(extension, factory, options) {
		const isOverlay = options?.overlay === true;
		return new Promise((resolve, reject) => {
			let component;
			let screen;
			let isSettled = false;
			let isDisposed = false;
			const release = () => {
				if (isDisposed || !component) return;
				isDisposed = true;
				dispose(component);
			};
			const settle = (finish, value) => {
				if (isSettled) return;
				isSettled = true;
				if (screen) this.close(screen);
				release();
				finish(value);
			};
			const show = (created) => {
				component = created;
				if (isSettled) return release();
				const chosen = typeof options?.overlayOptions === "function" ? options.overlayOptions() : options?.overlayOptions;
				const placing = chosen ?? (component.width ? { width: component.width } : undefined);
				screen = this.show(extension, component, isOverlay ? "overlay" : "editor", isOverlay ? placing : undefined, (cause) => (cause ? settle(reject, cause) : release()));
				if (isOverlay) options.onHandle?.(this.handleFor(screen));
			};
			this.loadTerminal();
			const created = factory(this.tuiFor(extension), this.uiTheme(), this.loadKeybindings(), (result) => settle(resolve, result));
			Promise.resolve(created).then(show).catch((cause) => settle(reject, cause));
		});
	}

	setWidget(extension, key, content, options) {
		const old = this.widgets.get(key);
		const isLast = old !== undefined && this.lastWidget(old.place) === old;
		if (old) {
			this.widgets.delete(key);
			this.open.delete(old.id);
			this.retired.add(old);
			dispose(old.component);
		}
		try {
			if (content === undefined) return this.closeRetired(old);
			if (this.open.size >= SCREENS_MAX) throw new Error(TOO_MANY_SCREENS);
			this.loadTerminal();
			const component = Array.isArray(content) ? this.textWidget(content) : content(this.tuiFor(extension), this.uiTheme());
			const place = options?.placement === "belowEditor" ? "below" : "above";
			const canStay = isLast && old.place === place && old.extension === extension && this.retired.has(old) && typeof component?.render === "function" && old.releases === (component.wantsKeyRelease === true);
			this.widgets.set(key, canStay ? this.refill(old, component) : this.replace(old, extension, key, component, place));
		} catch (cause) {
			this.closeRetired(old);
			throw cause;
		}
	}

	lastWidget(place) {
		return [...this.widgets.values()].findLast((screen) => screen.place === place);
	}

	refill(screen, component) {
		this.retired.delete(screen);
		Object.assign(screen, { component, target: component, mouseTarget: undefined });
		this.open.set(screen.id, screen);
		this.applyFocus(screen, screen.isFocused);
		this.isRequested = true;
		this.schedule();
		return screen;
	}

	replace(old, extension, key, component, place) {
		const screen = this.show(extension, component, place, undefined, () => {
			if (this.widgets.get(key) === screen) this.widgets.delete(key);
			dispose(screen.component);
		});
		if (old?.sentWidth === undefined) {
			screen.replaced = old?.replaced;
			if (old) old.replaced = undefined;
			this.closeRetired(old);
		} else {
			screen.replaced = old;
		}
		return screen;
	}

	closeRetired(screen) {
		if (!screen) return;
		if (this.retired.delete(screen)) this.sayClosed(screen);
		if (screen.replaced && this.retired.delete(screen.replaced)) this.sayClosed(screen.replaced);
		screen.replaced = undefined;
	}

	textWidget(lines) {
		const { Container, Text } = this.terminal;
		const container = new Container();
		for (const line of lines.slice(0, WIDGET_LINES_MAX)) container.addChild(new Text(line, 1, 0));
		if (lines.length > WIDGET_LINES_MAX) {
			const { ThemedText } = this.getModules().piFile("modes/interactive/components/themed-text.js");
			container.addChild(new ThemedText(() => this.currentTheme().fg("muted", "... (widget truncated)"), 1, 0));
		}
		return container;
	}

	show(extension, component, place, options, onEnd = () => {}) {
		if (typeof component?.render !== "function") throw new Error("The extension returned no component with render()");
		if (this.open.size >= SCREENS_MAX) throw new Error(TOO_MANY_SCREENS);
		if (this.open.size + this.retired.size >= SCREENS_MAX) for (const screen of [...this.retired]) this.closeRetired(screen);
		this.loadTerminal();
		this.lastId += 1;
		const screen = {
			id: this.lastId, extension, component, place, options, onEnd, target: component, sent: [], sentWidth: undefined, sentOptions: copyOptions(options), input: 0,
			width: 0, rowsMax: 0, bounds: undefined, isHidden: false, wasShown: true, isFocused: false, mouseTarget: undefined,
			releases: component.wantsKeyRelease === true, replaced: undefined,
		};
		const isShown = this.isShown(screen);
		this.say(screen, "open", { place, options: screen.sentOptions, releases: screen.releases });
		this.open.set(screen.id, screen);
		this.sendVisibility(screen);
		if (isShown && (place === "editor" || (place === "overlay" && !options?.nonCapturing))) this.markFocused(screen);
		return screen;
	}

	say(screen, action, fields) {
		tell(screen.extension.index, "screen", { action, screen: screen.id, ...fields });
	}

	sayClosed(screen) {
		this.say(screen, "close", { input: screen.input });
	}

	close(screen) {
		if (this.open.delete(screen.id)) this.sayClosed(screen);
		this.closeRetired(screen.replaced);
	}

	fail(screen, cause) {
		if (!this.open.has(screen.id)) return;
		const error = cause instanceof Error ? cause : new Error(String(cause));
		this.close(screen);
		this.errors.set(error, true);
		tell(screen.extension.index, "error", { event: screen.place === "above" || screen.place === "below" ? "a widget" : "a window", message: error.message || "unknown error" });
		screen.onEnd(error);
	}

	hasShown(cause) {
		return this.errors.get(cause) === true;
	}

	isKnown(cause) {
		return this.errors.has(cause);
	}

	attempt(screen, run) {
		try {
			return run();
		} catch (cause) {
			this.fail(screen, cause);
			return undefined;
		}
	}

	isShown(screen) {
		return !screen.isHidden && (typeof screen.options?.visible !== "function" || Boolean(screen.options.visible(this.size.columns, this.size.rows)));
	}

	hasOwnOverlay() {
		for (const screen of this.open.values()) if (screen.place === "overlay" && screen.wasShown) return true;
		return false;
	}

	sendVisibility(screen) {
		const isShown = this.isShown(screen);
		if (isShown === screen.wasShown) return;
		screen.wasShown = isShown;
		if (!isShown) this.applyFocus(screen, false);
		this.say(screen, "hidden", { hidden: !isShown });
	}

	handleFor(screen) {
		const isUsable = () => this.open.has(screen.id) && this.isShown(screen);
		const focus = () => {
			this.markFocused(screen);
			this.say(screen, "focus", { focused: true });
		};
		return {
			hide: () => this.close(screen),
			setHidden: (isHidden) => {
				if (screen.isHidden === isHidden || !this.open.has(screen.id)) return;
				screen.isHidden = isHidden;
				this.sendVisibility(screen);
				if (screen.wasShown && !screen.options?.nonCapturing) focus();
				this.request();
			},
			isHidden: () => screen.isHidden,
			focus: () => {
				if (!isUsable()) return;
				focus();
				this.request();
			},
			unfocus: (options) => {
				if (!this.open.has(screen.id) || !screen.isFocused) return;
				this.applyFocus(screen, false);
				this.say(screen, "focus", { focused: false });
				if (options?.target) this.setFocus(options.target);
				this.request();
			},
			isFocused: () => screen.isFocused,
			getBounds: () => (isUsable() && screen.bounds ? { ...screen.bounds } : undefined),
		};
	}

	applyFocus(screen, isFocused) {
		screen.isFocused = isFocused;
		if ("focused" in screen.target) screen.target.focused = isFocused;
	}

	markFocused(screen) {
		for (const other of this.open.values()) if (other !== screen && other.isFocused) this.applyFocus(other, false);
		this.applyFocus(screen, true);
	}

	retarget(screen, component) {
		const { isFocused } = screen;
		this.applyFocus(screen, false);
		screen.target = component;
		this.applyFocus(screen, isFocused);
	}

	holds(screen, component) {
		const waiting = [screen.component];
		const seen = new Set();
		while (waiting.length > 0 && seen.size < COMPONENTS_MAX) {
			const next = waiting.pop();
			if (next === component) return true;
			if (seen.has(next)) continue;
			seen.add(next);
			if (Array.isArray(next?.children)) for (const child of next.children) waiting.push(child);
		}
		return false;
	}

	setFocus(component) {
		const screens = [...this.open.values()];
		const focused = screens.find((screen) => screen.isFocused);
		if (!component) {
			if (!focused) return;
			this.applyFocus(focused, false);
			this.say(focused, "focus", { focused: false });
			return;
		}
		const screen = screens.find((one) => this.holds(one, component)) ?? focused;
		if (!screen) return;
		this.retarget(screen, component);
		if (screen.isFocused) return;
		this.markFocused(screen);
		this.say(screen, "focus", { focused: true });
	}

	request() {
		if (this.isRequested) return;
		this.isRequested = true;
		if (this.open.size > 0) this.schedule();
	}

	schedule() {
		clearTimeout(this.timer);
		this.timer = setTimeout(() => this.flush(), Math.max(0, RENDER_INTERVAL_MS - (performance.now() - this.lastFlushAt)));
	}

	flush() {
		if (this.isDrawing) return this.request();
		clearTimeout(this.timer);
		this.isRequested = false;
		this.lastFlushAt = performance.now();
		this.isDrawing = true;
		try {
			for (const screen of [...this.open.values()]) this.attempt(screen, () => this.draw(screen));
		} finally {
			this.isDrawing = false;
		}
	}

	draw(screen) {
		if (!this.open.has(screen.id)) return;
		if (!isSameOptions(screen.sentOptions, screen.options)) {
			screen.sentOptions = copyOptions(screen.options);
			this.say(screen, "options", { options: screen.sentOptions });
		}
		this.sendVisibility(screen);
		if (screen.width === 0 || !screen.wasShown) return;
		const { width } = screen;
		const rendered = screen.component.render(width);
		if (!Array.isArray(rendered)) throw new Error("render() returned no list of lines");
		const lines = rendered.slice(0, Math.min(screen.rowsMax, LINES_MAX)).map((line) => this.finished(String(line), width));
		if (!this.open.has(screen.id)) return;
		const parts = changedParts(screen.sent, lines);
		if (parts.length === 0 && screen.sentWidth !== width) parts.push({ at: 0, removed: 0, lines: [] });
		screen.sent = lines;
		screen.sentWidth = width;
		for (const part of parts) this.say(screen, "lines", { ...part, width });
		this.closeRetired(screen.replaced);
		screen.replaced = undefined;
	}

	finished(line, width) {
		let text = line;
		if (text.includes(this.cursorStart)) text = text.replaceAll(this.cursorStart, "\x1b[7m").replaceAll(this.cursorEnd, "\x1b[27m");
		if (text.includes("\t")) text = text.replaceAll("\t", TAB);
		if (Buffer.byteLength(text) <= LINE_BYTES_MAX) return text;
		const cut = this.terminal.truncateToWidth(text, width, "");
		return Buffer.byteLength(cut) <= LINE_BYTES_MAX ? cut : "";
	}

	receive(message) {
		const screen = this.open.get(message.screen);
		if (!screen) return;
		if (message.do === "size") this.receiveSize(screen, message);
		else if (message.do === "key") this.receiveInput(screen, message.input, () => this.pressKey(screen, message.data));
		else if (message.do === "mouse") this.receiveInput(screen, message.input, () => this.useMouse(screen, message.event));
		else if (message.do === "focus") this.receiveFocus(screen, message.focused === true);
		else if (message.do === "closed") this.receiveClosed(screen, message);
	}

	receiveSize(screen, { width, rowsMax, columns, rows, bounds }) {
		if (!Number.isInteger(width) || width < 1 || !Number.isInteger(rowsMax) || rowsMax < 0) return;
		const isFirst = screen.width === 0;
		const isChanged = width !== screen.width || rowsMax !== screen.rowsMax;
		Object.assign(screen, { width, rowsMax, bounds });
		this.resize({ columns, rows });
		if (isFirst) this.flush();
		else if (isChanged) this.request();
	}

	receiveFocus(screen, isFocused) {
		if (screen.isFocused === isFocused) return;
		if (isFocused) this.markFocused(screen);
		else this.applyFocus(screen, false);
		this.request();
	}

	receiveClosed(screen, { reason, message }) {
		this.open.delete(screen.id);
		this.closeRetired(screen.replaced);
		if (!reason) return screen.onEnd();
		const error = new Error(message || (reason === "cancelled" ? "The window was closed because it did not react" : "The app refused the window"));
		this.errors.set(error, false);
		screen.onEnd(error);
	}

	receiveInput(screen, input, run) {
		screen.input = input;
		if (this.attempt(screen, run)) this.isRequested = true;
		if (this.isRequested) this.flush();
		if (this.open.has(screen.id)) this.say(screen, "seen", { input });
	}

	pressKey(screen, data) {
		const { target } = screen;
		if (!target.handleInput || (this.terminal.isKeyRelease(data) && !target.wantsKeyRelease)) return false;
		target.handleInput(data);
		return true;
	}

	useMouse(screen, event) {
		if (event.type === "press" || event.type === "move") screen.mouseTarget = undefined;
		const held = event.type === "wheel" ? undefined : screen.mouseTarget;
		const result = held
			? this.terminal.dispatchMouseEvent(held.component, { ...event, x: event.screenX - held.originX, y: event.screenY - held.originY, width: held.width, height: held.height })
			: this.terminal.dispatchMouseEvent(screen.component, event);
		if (event.type === "click") screen.mouseTarget = undefined;
		if (!result) return false;
		if (event.type === "press" || result.capture) screen.mouseTarget = result.target;
		const isFocusing = result.focus === true && !screen.isFocused;
		if (result.focus) this.setFocus(screen.place === "overlay" ? screen.component : (result.focusTarget ?? result.target.component));
		return result.render ?? (isFocusing || RENDERING_MOUSE_EVENTS.has(event.type));
	}
}
