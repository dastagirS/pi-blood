import { sleep } from "../screen.mjs";

const sizes = [[120, 40], [80, 24], [40, 12]];
const anchors = ["center", "top-left", "top-right", "bottom-left", "bottom-right", "top-center", "bottom-center", "left-center", "right-center"];
const blue = "123456";
const colors = { red: ["96;16;16", "601010"], green: ["16;80;16", "105010"], violet: ["80;16;96", "501060"] };
const defaultLines = 4;
const guardMs = 450;
const plainRows = 11;
const widgetRows = (rows) => Math.max(1, rows - 12);
const link = (address, text) => `\x1b]8;;${address}\x1b\\${text}\x1b]8;;\x1b\\`;
const positions = [
	...anchors.map((anchor) => [anchor, { width: 20, anchor }]),
	["no options", {}],
	["width 50%", { width: "50%" }],
	["width 33.3%", { width: "33.3%" }],
	["minimum width", { width: "10%", minWidth: 30 }],
	["wider than the screen", { width: 500 }],
	["margin 2", { width: 20, anchor: "bottom-right", margin: 2 }],
	["margin per side", { width: "100%", anchor: "top-left", margin: { top: 1, right: 3, bottom: 2, left: 5 } }],
	["offset", { width: 20, anchor: "top-left", offsetX: 3, offsetY: 2 }],
	["negative offset", { width: 20, anchor: "bottom-right", offsetX: -4, offsetY: -1 }],
	["offset over the edge", { width: 20, anchor: "top-right", offsetX: 50, offsetY: -50 }],
	["row and column", { width: 20, row: 3, col: 7 }],
	["row 25%, column 75%", { width: 20, row: "25%", col: "75%" }],
	["row 100%, column 0%", { width: 20, row: "100%", col: "0%", margin: 1 }],
	["height 3", { width: 20, maxHeight: 3 }, 8],
	["height 25%", { width: 20, maxHeight: "25%", anchor: "bottom-center" }, 20],
];

function sized(value, whole) {
	if (typeof value !== "string") return value;
	return Math.floor((whole * Number.parseFloat(value)) / 100);
}

function expectedArea(options, count, columns, rows) {
	const side = (name) => Math.max(0, (typeof options.margin === "object" ? options.margin[name] : options.margin) ?? 0);
	const [top, right, bottom, left] = ["top", "right", "bottom", "left"].map(side);
	const freeColumns = columns - left - right;
	const freeRows = rows - top - bottom;
	const width = Math.min(freeColumns, Math.max(sized(options.width, columns) ?? Math.min(80, freeColumns), options.minWidth ?? 0));
	const height = Math.min(count, sized(options.maxHeight, rows) ?? count, rows);
	const [down, across] = [/top/, /left/].map((near) => near.test(options.anchor ?? ""));
	const isBottom = /bottom/.test(options.anchor ?? "");
	const isRight = /right/.test(options.anchor ?? "");
	const place = (value, start, room, isNear, isFar) => {
		if (typeof value === "number") return value;
		if (typeof value === "string") return start + Math.floor((Math.max(0, room) * Number.parseFloat(value)) / 100);
		return isNear ? start : isFar ? start + room : start + Math.floor(room / 2);
	};
	const row = place(options.row, top, freeRows - height, down, isBottom) + (options.offsetY ?? 0);
	const col = place(options.col, left, freeColumns - width, across, isRight) + (options.offsetX ?? 0);
	return { row: Math.max(top, Math.min(row, rows - bottom - height)), col: Math.max(left, Math.min(col, columns - right - width)), width, height };
}

const describe = (area) => (area ? `${area.width}x${area.height} at row ${area.row}, column ${area.col}` : "nothing");

function checkArea(t, name, wanted, color = blue) {
	const found = t.session.screen.area([color]);
	t.check(name, describe(found) === describe(wanted) ? "" : `${describe(found)} instead of ${describe(wanted)}`, describe(found));
}

async function checkPositions(t) {
	const { screen } = t.session;
	t.base();
	for (const [name, options, count = defaultLines] of positions) {
		if (!await t.window([{ id: "one", options, count, quiet: true }], name)) continue;
		checkArea(t, `${name}: place`, expectedArea(options, count, screen.cols, screen.rows));
		t.compare(`${name}: cells`);
		await t.dismiss();
	}
}

const styled = [
	"\x1b[1mbold\x1b[0m \x1b[3mitalic\x1b[0m \x1b[4munderline\x1b[0m \x1b[7minverse\x1b[0m \x1b[9mstrike\x1b[0m \x1b[2mdim\x1b[0m",
	"\x1b[31mred\x1b[0m \x1b[38;5;208morange\x1b[0m \x1b[38;2;1;200;255mblue\x1b[0m \x1b[48;5;22mgreen\x1b[0m",
	`before ${link("https://example.com/a?b=1&c=2", "a link")} after`,
	`${link("https://example.com/open", "a link left open")}\x1b]8;;https://example.com/second\x1b\\ and a second`,
];
const wide = [
	"漢字かな交じり文 한국어 ｆｕｌｌ end",
	"👍 🇩🇪 👨‍👩‍👧‍👦 👍🏽 ❤️ ✔ ☺ end",
	"é ä̈ ก้ำ नमस्ते שלום end",
	"a\tb\tc end",
	`${"漢".repeat(60)}end`,
	`x${"漢".repeat(60)}end`,
	"👨‍👩‍👧‍👦".repeat(40),
];

const extensions = { panel: "panel" };
export const defaults = { limit: 45, options: { extensions } };

export const tests = {
	...Object.fromEntries(sizes.map(([cols, rows]) => [`positions ${cols}x${rows}`, { options: { extensions, cols, rows }, limit: 45, run: checkPositions }])),
	async "options as a function"(t) {
		t.base();
		await t.window([{ id: "one", options: { width: 20, anchor: "top-right" }, optionsAsFunction: true, quiet: true }]);
		checkArea(t, "place", expectedArea({ width: 20, anchor: "top-right" }, defaultLines, 120, 40));
		t.compare("cells");
		await t.dismiss();
	},
	...Object.fromEntries(sizes.map(([cols, rows]) => [`widgets ${cols}x${rows}`, { options: { extensions, cols, rows }, async run(t) {
		const { session } = t;
		const heights = new Map();
		const show = async (name, specs) => {
			for (const spec of specs) heights.set(spec.id, spec.plain ? Math.min(spec.plain.length, plainRows) : spec.count);
			const wanted = [...heights.values()].reduce((sum, count) => sum + count, 0);
			if (wanted <= widgetRows(rows)) { if (await t.window(specs, name)) t.compare(name); return; }
			await session.panel(specs, { waits: false });
			await session.drawn();
			t.compare(name);
			t.check(`${name}: the editor stays`, session.screen.lines().filter((line) => line.startsWith("────")).length >= 2 ? "" : "it is gone");
		};
		t.base();
		await show("one above", [{ id: "up", place: "aboveEditor", count: 2, quiet: true }]);
		await show("and one below", [{ id: "down", place: "belowEditor", count: 2, quiet: true }]);
		await show("two above, two below", [{ id: "up2", place: "aboveEditor", count: 1, color: colors.red[0], quiet: true }, { id: "down2", place: "belowEditor", count: 1, color: colors.green[0], quiet: true }]);
		await show("the first one replaced", [{ id: "up", place: "aboveEditor", count: 1, color: colors.violet[0], quiet: true }]);
		await show("12 plain lines", [{ id: "plain", place: "aboveEditor", plain: ["plain first", ...Array.from({ length: 11 }, (_, index) => `line ${index}`)] }]);
		await show("moved below", [{ id: "plain", place: "belowEditor", plain: ["plain below"] }]);
		const borders = session.screen.lines().map((line, row) => (line.startsWith("────") ? row : -1)).filter((row) => row >= 0);
		const [above, below] = [session.screen.area([colors.red[1]]), session.screen.area([colors.green[1]])];
		if (rows >= 24) t.check("above and below the editor", above && below && above.row < borders[0] && below.row > borders.at(-1) ? "" : `borders in rows ${borders}, above ${describe(above)}, below ${describe(below)}`);
	} }])),
	...Object.fromEntries(sizes.map(([cols, rows]) => [`widget heights ${cols}x${rows}`, { options: { extensions, cols, rows }, async run(t) {
		const limit = widgetRows(rows);
		for (const place of ["aboveEditor", "belowEditor"]) { await t.reopen(); const { screen } = t.session; t.base(); for (const count of [...new Set([1, 2, limit - 1, limit, limit + 1, 60])].filter((value) => value > 0)) {
			const name = `${place}, ${count} rows`;
			await t.session.panel([{ id: "tall", place, count, quiet: true }]);
			const shown = screen.area([blue])?.height ?? 0;
			if (t.app === "blood") t.check(`${name}: height`, shown === Math.min(count, limit) ? "" : `${shown} rows instead of ${Math.min(count, limit)}`, `${shown} rows`);
			t.compare(`${name}: cells`);
			screen.send("typed");
			t.check(`${name}: typing shows`, (await screen.shows("typed", 2000)) ? "" : "the editor is not visible");
			screen.send("\x15");
			await screen.settled();
		} }
	} }])),
	...Object.fromEntries(sizes.map(([cols, rows]) => [`widget moved ${cols}x${rows}`, { options: { extensions, cols, rows }, async run(t) {
		const { screen } = t.session;
		const count = widgetRows(rows);
		t.base();
		for (const [name, place] of [["above", "aboveEditor"], ["below", "belowEditor"], ["above again", "aboveEditor"]]) {
			await t.session.panel([{ id: "tall", place, count, quiet: true }]);
			await t.session.drawn();
			const shown = screen.area([blue])?.height ?? 0;
			t.check(`${name}: height`, shown === count ? "" : `${shown} rows instead of ${count}`, `${shown} rows`);
			t.compare(`${name}: cells`);
		}
	} }])),
	async "wide characters and links"(t) {
		t.base();
		for (const [name, text] of [["styles and links", styled], ["wide characters and emoji", wide]]) for (const width of [50, 51]) {
			await t.window([{ id: "one", options: { width, anchor: "top-left", offsetX: 3 }, text, quiet: true }], name);
			t.compare(`${name}, width ${width}`);
			await t.dismiss();
		}
		for (const [name, text] of [["styles in a widget", styled], ["wide characters in a widget", wide], ["both in a widget of 12 rows", [...styled, ...wide]]]) {
			await t.window([{ id: "wide", place: "aboveEditor", text, quiet: true }], name);
			t.compare(name);
		}
	},
	async "wide characters under the edge"(t) {
		await t.session.command("漢字漢字漢字漢字漢字漢字漢字漢字漢字漢字漢字漢字漢字漢字漢字漢字漢字漢字漢字漢字");
		await t.session.screen.shows("heard", 10000);
		await t.session.screen.settled();
		t.base();
		for (const col of [10, 11]) {
			await t.window([{ id: "one", options: { width: 9, row: 0, col }, count: 8, quiet: true }]);
			t.compare(`edge at column ${col}`);
			await t.dismiss();
		}
	},
	async resize(t) {
		const { screen } = t.session;
		const options = { width: "50%", anchor: "bottom-right", margin: 1 };
		t.base();
		await t.window([{ id: "up", place: "aboveEditor", count: 2, color: colors.red[0], quiet: true }, { id: "one", options, quiet: true }]);
		for (const [cols, rows] of [[80, 24], [40, 12], [160, 50], [120, 40]]) {
			screen.resize(cols, rows);
			await screen.settled();
			checkArea(t, `${cols}x${rows}: place`, expectedArea(options, defaultLines, cols, rows));
			const wanted = Math.min(2, widgetRows(rows));
			const shown = screen.area([colors.red[1]])?.height ?? 0;
			if (t.app === "blood") t.check(`${cols}x${rows}: widget height`, shown === wanted ? "" : `${shown} rows instead of ${wanted}`, `${shown} rows`);
			t.compare(`${cols}x${rows}: cells`);
		}
		for (let step = 0; step < 40; step += 1) { screen.resize(80 + step, 24 + (step % 16)); await sleep(5); }
		screen.resize(100, 30);
		await screen.settled();
		checkArea(t, "after 40 fast changes", expectedArea(options, defaultLines, 100, 30));
		await t.dismiss();
	},
	async "shown only when wide"(t) {
		const { screen } = t.session;
		await t.window([{ id: "one", options: { width: 20 }, visibleFrom: 100 }]);
		const isGone = async (cols) => { screen.resize(cols, 40); await screen.settled(); return screen.area([blue]) === null; };
		t.check("hidden at 90 columns", (await isGone(90)) ? "" : "the window is still shown");
		screen.send("a");
		await screen.settled();
		t.check("keys go to the chat meanwhile", t.session.keys().length === 0 ? "" : "the hidden window got the key");
		t.check("back at 120 columns", (await isGone(120)) ? "the window did not come back" : "");
		await sleep(guardMs);
		await t.dismiss();
	},
	async "light theme"(t) {
		await t.reopen({ theme: "light" });
		t.base();
		await t.window([{ id: "up", place: "aboveEditor", quiet: true }, { id: "one", options: { width: 30 }, quiet: true }]);
		t.compare("light theme");
		await t.dismiss();
	},
	"theme changed while open": { since: "the app refused this before windows", async run(t) {
		await t.window([{ id: "one", options: { width: 30 }, steps: [{ after: "theme", do: "theme" }] }]);
		const before = t.colorsIn(blue);
		t.session.release("theme");
		const step = await t.event((entry) => entry.step === "theme" || entry.failed, 6000);
		const isRefused = t.app === "blood" && step?.themed?.success === false;
		if (isRefused) t.known("the extension can change the theme", "refused in this app");
		else t.check("the extension can change the theme", step?.themed?.success === true ? "" : JSON.stringify(step ?? "no answer"));
		await t.session.screen.settled();
		if (!isRefused) t.check("the window has the new colours", t.colorsIn(blue) === before ? "it still has the old ones" : "");
		t.compare("cells");
		await t.dismiss();
	} },
	async "theme changed in /settings while open"(t) {
		const { session } = t;
		const { screen } = session;
		await t.window([{ id: "up", place: "aboveEditor", quiet: true }, { id: "one", options: { width: 30, row: 0, nonCapturing: true }, quiet: true }]);
		const before = t.colorsIn(blue);
		await session.command("/settings");
		await screen.shows("Color theme for", 5000);
		for (const keys of ["theme", "\r", "\x1b[B", "\r", "\x1b", "\x1b"]) { screen.send(keys); await screen.settled(); }
		t.check("the window and the widget have the new colours", t.colorsIn(blue) === before ? "they still have the old ones" : "");
		t.same("the same colours", t.colorsIn(blue));
		t.check("both are still shown", screen.text().includes("one ") && screen.text().includes("up ") ? "" : "one is gone");
	},
	async "stacked windows"(t) {
		const { session } = t;
		const { screen } = session;
		const spec = (id, color, offset, more) => ({ id, color: colors[color][0], count: 6, options: { width: 30, offsetX: offset, offsetY: offset / 2 }, ...more });
		const visible = (color) => screen.area([colors[color][1]]);
		t.base();
		await t.window([spec("low", "red", 0, { steps: [{ after: "focus", do: "focus" }] }), spec("middle", "green", 4, { steps: [{ after: "hide", do: "hide" }, { after: "show", do: "show" }] }), spec("high", "violet", 8)]);
		t.compare("three windows");
		screen.send("a");
		await t.event((entry) => entry.key === "a", 1500);
		t.check("the last one gets the keys", session.keys("high").join("") === "a" ? "" : `got by ${JSON.stringify(session.events().filter((entry) => entry.key))}`);
		session.release("hide");
		await t.event((entry) => entry.step === "hide", 6000);
		await screen.settled();
		t.check("setHidden hides one", visible("green") ? "it is still shown" : "");
		session.release("show");
		await t.event((entry) => entry.step === "show", 6000);
		await screen.settled();
		t.check("and shows it again", visible("green") ? "" : "it did not come back");
		session.release("focus");
		await t.event((entry) => entry.step === "focus", 6000);
		await screen.settled();
		t.compare("the first one brought to the front");
		await sleep(guardMs);
		screen.send("b");
		await t.event((entry) => entry.key === "b", 1500);
		t.check("it gets the keys", session.keys("low").join("") === "b" ? "" : `got by ${JSON.stringify(session.events().filter((entry) => entry.key === "b"))}`);
		for (const left of [2, 1, 0]) {
			screen.send("Q");
			await screen.until(() => ["red", "green", "violet"].filter(visible).length === left, 3000);
			t.check(`${left} left after closing one`, ["red", "green", "violet"].filter(visible).length === left ? "" : `${["red", "green", "violet"].filter(visible)} are shown`);
		}
	},
	async "window without the keys"(t) {
		const { session } = t;
		t.base();
		await t.window([{ id: "one", options: { width: 20, nonCapturing: true, anchor: "top-right" } }]);
		session.screen.send("into the chat");
		t.check("the chat gets the keys", (await session.screen.shows("into the chat", 2000)) && session.keys().length === 0 ? "" : "they went elsewhere");
		t.compare("cells");
	},
	async "window in place of the editor"(t) {
		const { session } = t;
		const { screen } = session;
		t.base();
		await session.panel([{ id: "inline", place: "editor", after: "inline" }], { waits: false });
		await screen.settled();
		screen.send("a draft 漢字");
		await screen.settled();
		session.release("inline");
		const isShown = await screen.shows("inline ", 6000);
		await screen.settled();
		t.check("opens", isShown ? "" : "it never came");
		t.compare("cells");
		t.check("the draft is hidden", screen.text().includes("a draft") ? "it is still shown" : "");
		await sleep(guardMs);
		screen.send("x");
		screen.send("Q");
		t.check("the draft comes back", (await screen.shows("a draft 漢字", 3000)) ? "" : "it is lost");
		await screen.settled();
		t.compare("cells after closing");
		screen.send("\r");
		await screen.shows("heard", 8000);
		const sent = t.mock.requests.at(-1)?.text;
		t.check("the draft can be sent", sent === "a draft 漢字" ? "" : `the model got ${JSON.stringify(sent)}`);
	},
	async mouse(t) {
		const { session } = t;
		await t.window([{ id: "one", options: { width: 20, row: 5, col: 10 } }]);
		for (const [code, column, row, end] of [[0, 13, 8, "M"], [0, 13, 8, "m"], [64, 12, 7, "M"], [65, 12, 7, "M"], [0, 60, 20, "M"], [0, 60, 20, "m"]]) { session.screen.send(`\x1b[<${code};${column};${row}${end}`); await sleep(120); }
		await session.screen.settled();
		const found = JSON.stringify(session.events().filter((entry) => entry.mouse).map((entry) => entry.mouse));
		t.check("position inside the window", found.includes('["press","left",2,2,20,4]') ? "" : found, found);
		t.same("the same events", found);
		await t.dismiss();
	},
	async "key releases"(t) {
		const { session } = t;
		session.screen.send("\x1b[?7u");
		for (const releases of [false, true]) {
			session.forget();
			await t.window([{ id: "one", options: { width: 20 }, releases }]);
			session.screen.send("\x1b[97;1:1u\x1b[97;1:3u");
			await session.screen.settled();
			const found = session.keys();
			t.check(releases ? "a window that wants them" : "a window that does not", found.length === (releases ? 2 : 1) ? "" : JSON.stringify(found), JSON.stringify(found));
			t.same(`the same keys, ${releases}`, JSON.stringify(found));
			await t.dismiss();
		}
	},
};
