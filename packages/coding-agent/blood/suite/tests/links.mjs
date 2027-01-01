import { execFileSync } from "node:child_process";
import { existsSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { sleep } from "../screen.mjs";

const openMs = 3000;
const nearMs = 400;
const guardMs = 450;
const newClickMs = 600;
const wordPauseMs = 20;
const streamWords = 400;
const hangSeconds = 20;
const longPart = "0123456789abcdef".repeat(12);
const linkTo = (address, text) => `\x1b]8;;${address}\x1b\\${text}\x1b]8;;\x1b\\`;
const recorder = `#!/bin/sh
line="$# in $PWD"
for one in "$@"; do line="$line [$one]"; done
printf '%s\\n' "$line" >> "$HOME/opened.log"
`;
const fakes = (script = recorder) => Object.fromEntries(["open", "xdg-open", "rundll32"].map((name) => [`bin/${name}`, script]));
const place = { env: { PI_HYPERLINKS: "1" }, settings: { fullscreenCopyOnSelect: false } };
const chat = { ...place, files: fakes() };
const windowed = { ...chat, extensions: { panel: "panel" } };

const addresses = {
	web: "[webword](https://example.com/a?b=1&c=2#d)",
	plain: "http://example.com/plainword",
	shout: "[shoutword](HTTPS://EXAMPLE.COM/x)",
	mail: "[mailword](mailto:a@example.com?subject=hi)",
	bareMail: "bareword@example.com",
	noScheme: "www.example.com/wwwword",
	file: "[fileword](file:///etc/hosts)",
	fileHost: "[hostword](file://server/share)",
	script: "[scriptword](javascript:alert(1))",
	custom: "[customword](vscode://file/etc/hosts)",
	data: "[dataword](data:text/html,hello)",
	unknown: "[unknownword](missing/file.txt)",
	option: "[optionword](-aCalculator)",
	twoOptions: "[twoword](--args)",
};
const hostile = {
	command: "[commandword](https://example.com/$(touch${IFS}broken))",
	quotes: "[quoteword](<https://example.com/\"a\";touch broken;|&>)",
	apostrophes: "[aposword](<https://example.com/'a';touch broken;|&>)",
	space: "[spaceword](<https://example.com/a b -a Calculator>)",
	backslash: "[slashword](https://example.com/a\\\\b)",
	percent: "[percentword](https://example.com/%00%0a%1b)",
	letters: "[lettersword](https://example.com/漢字/é)",
	option: "[mixedword](<https://example.com -a Calculator>)",
	long: `[longword](https://example.com/${"x".repeat(8000)})`,
	tooLong: `[hugeword](https://example.com/${"x".repeat(9000)})`,
};
const escapes = {
	web: linkTo("https://example.com/raw", "rawword"),
	custom: linkTo("custom:thing", "schemeword"),
	path: linkTo("/etc/hosts", "pathword"),
	control: linkTo("https://example.com/a\x01b", "controlword"),
	newline: `\x1b]8;;https://example.com/a\\nb\x1b\\lineword\x1b]8;;\x1b\\`,
};
const list = (entries) => `${Object.values(entries).map((entry) => `- ${entry} tail`).join("\n")}\n- [endword](https://example.com/end)\n`;
const long = `See [${"wrapping words ".repeat(12)}lastword](https://example.com/wrapped) and https://example.com/${longPart}/tail then [endword](https://example.com/end)`;
const options = [linkTo("-aCalculator", "dashword"), linkTo("--args", "bundleword")];
const lookedFor = {
	plain: "[plainword](here.txt)", line: "[lineword](here.txt:12)", column: "[columnword](here.txt:12:3)", mark: "[markword](here.txt#L3)", range: "[rangeword](./here.txt#L3-L5)",
	home: "[homeword](~/work/here.txt)", whole: "[wholeword](/etc/hosts)", folder: "[folderword](sub)", up: "[upword](sub/../here.txt)", space: "[spaceword](<my file.txt>)",
	percent: "[percentword](my%20file.txt)", realPercent: "[realword](100%25.txt)", signs: "[signword](<a;b&d.txt>)", letters: "[letterword](漢字.txt:7)", colon: "[colonword](odd:12)",
	gone: "[goneword](gone.txt)", goneLine: "[gonelineword](gone.txt:12)", nothing: "[nothingword](#L3)", anchor: "[anchorword](#title)", inTitle: "[titleword](here.txt \"a title\")",
};
const wantedFiles = Object.fromEntries(["here.txt", "sub/x.txt", "my file.txt", "100%25.txt", "a;b&d.txt", "漢字.txt", "odd:12"].map((name) => [`work/${name}`, "x"]));
const manyCount = 500;
const manyFiles = Object.fromEntries(Array.from({ length: manyCount }, (_, index) => [`work/f${index}.txt`, "x"]));
const many = Array.from({ length: manyCount }, (_, index) => `- [f${index}word](f${index}.txt:${index + 1})`);
const manyMark = `/f${manyCount - 1}.txt\x1b\\`;
const manyRounds = 10;
const replies = { files: list(lookedFor), moment: "[hereword](here.txt) and [laterword](later.txt)", fill: Array.from({ length: 80 }, (_, index) => `line ${index}`).join("\n\n"), many: many.join("\n"),  options: list(options), addresses: list(addresses), hostile: list(hostile), escapes: list(escapes), long, two: "Use [firstword](https://example.com/first) or [secondword](https://example.com/second) beside otherword.\n\nThen [endword](https://example.com/end)" };

async function answer({ last, text }, reply) {
	if (last.role === "tool") reply.text("The tool is done.");
	else if (text === "thought") { reply.think("Read [thoughtword](https://example.com/thought) with afterword"); reply.send({ content: "The [endword](https://example.com/end) is here." }); }
	else if (text === "read") { reply.call("read", { path: "notes.txt" }); reply.end("tool_calls"); return; }
	else if (text === "wait") { reply.text("Look at [runword](https://example.com/run)."); reply.call("bash", { command: "until [ -e go ]; do sleep 0.02; done; echo went" }); reply.end("tool_calls"); return; }
	else if (text === "many streamed") { for (const line of many) { reply.send({ role: "assistant", content: `${line}\n` }); await sleep(1); } }
	else if (text === "stream") {
		reply.text("Look at [firstword](https://example.com/first).\n\n");
		for (let index = 0; index < streamWords && !reply.isGone; index += 1) { reply.send({ content: `w${index} ` }); await sleep(wordPauseMs); }
	} else reply.text(replies[text] ?? `heard ${text.split(" ").at(-1)}`);
	reply.end();
}

const openedIn = (home) => (existsSync(join(home, "opened.log")) ? readFileSync(join(home, "opened.log"), "utf8").split("\n").filter(Boolean) : []);
const opened = (t) => openedIn(t.session.home);
const mouse = (t, code, { row, column }, end = "M") => t.send(`\x1b[<${code};${column + 1};${row + 1}${end}`);

function find(t, word) {
	const lines = t.session.screen.lines();
	const row = lines.findLastIndex((line) => line.includes(word));
	t.check(`"${word}" is on the screen`, row < 0 ? t.session.screen.text().trimEnd() : "");
	return { row, column: [...lines[row].slice(0, lines[row].indexOf(word))].length + 1 };
}

function click(t, at, code = 0) {
	mouse(t, code, at);
	mouse(t, code, at, "m");
}

async function opens(t, word, { code, at = find(t, word) } = {}) {
	const before = opened(t).length;
	click(t, at, code);
	await t.session.screen.until(() => opened(t).length > before, openMs);
	t.check(`a click on "${word}" opens something`, opened(t).length === before + 1 ? "" : `${opened(t).length - before} addresses`);
	await t.settle();
	return opened(t).at(-1);
}

/** Clicks a last link and waits for it, so that nothing is left on the way. */
async function endsWith(t) {
	const before = opened(t).length;
	click(t, find(t, "endword"));
	await t.session.screen.until(() => opened(t).some((line) => line.includes("/end")) && !t.session.rowsOfTree().some((row) => row.command.includes(t.session.place.bin)), openMs);
	await t.settle();
	t.check("the last link opens", opened(t).slice(before).some((line) => line.includes("/end")) ? "" : JSON.stringify(opened(t)));
	return opened(t).sort();
}

async function asks(t, text, shown = "endword") {
	await t.session.command(text);
	await t.sees(shown);
	await t.settle();
}

async function clicksAll(t, text, entries) {
	await asks(t, text);
	t.matchesPi("before");
	for (const entry of Object.values(entries)) {
		click(t, find(t, /[a-z]+word/.exec(entry)[0]));
		await t.settle();
	}
	t.same("opened", await endsWith(t));
	t.check("nothing of an address ran", existsSync(join(t.session.work, "broken")) || existsSync("/broken") ? "a file was made" : "");
	t.matchesPi("after");
}

const states = (t) => {
	const own = new Set(t.session.rowsOfTree().map((row) => row.pid));
	return execFileSync("ps", ["-axo", "pid=,stat=,command="], { encoding: "utf8" }).split("\n").map((line) => /^\s*(\d+)\s+(\S+)\s+(.*)$/.exec(line)).filter((found) => found && own.has(Number(found[1])));
};

const specs = {
	window: { id: "one", options: { width: 60, row: 20, col: 10 }, text: [`see ${linkTo("https://example.com/window", "windowword")} here`] },
	widget: { id: "one", place: "aboveEditor", text: [`see ${linkTo("https://example.com/window", "windowword")} here`] },
	"plain widget": { id: "one", place: "aboveEditor", plain: [`one see ${linkTo("https://example.com/window", "windowword")} here`] },
};

export const defaults = { answer, options: chat };
export const tests = {
	"links in a reply": (t) => clicksAll(t, "addresses", addresses),
	"hostile links in a reply": (t) => clicksAll(t, "hostile", hostile),
	"which clicks count": async (t) => {
		await asks(t, "two");
		const [first, second, other] = ["firstword", "secondword", "otherword"].map((word) => find(t, word));
		const none = async (name, act) => { const before = opened(t).length; act(); await t.settle(); t.matchesPi(name); t.same(`${name}: opened`, opened(t).length - before); };
		for (const [name, code] of [["left", 0], ["shift", 4], ["alt", 8], ["ctrl", 16]]) { t.same(name, await opens(t, "firstword", { code })); await sleep(newClickMs); }
		for (const [name, code] of [["middle", 1], ["right", 2]]) await none(name, () => click(t, first, code));
		await none("released elsewhere", () => { mouse(t, 0, first); mouse(t, 0, second, "m"); });
		await none("pressed beside the link", () => { mouse(t, 0, other); mouse(t, 0, first, "m"); });
		await none("dragged over the link", () => { mouse(t, 0, first); mouse(t, 32, { ...first, column: first.column + 5 }); mouse(t, 0, { ...first, column: first.column + 5 }, "m"); });
		await none("dragged and back", () => { mouse(t, 0, second); mouse(t, 32, other); mouse(t, 32, second); mouse(t, 0, second, "m"); });
		await none("beside the link", () => click(t, other));
		await sleep(newClickMs);
		t.same("the last cell", await opens(t, "firstword", { at: { ...first, column: first.column + "firstword".length - 2 } }));
		await sleep(newClickMs);
		await none("the cell behind", () => click(t, { ...first, column: first.column + "firstword".length - 1 }));
		t.same("opened", await endsWith(t));
	},
	"double and triple click on a link": async (t) => {
		await asks(t, "two");
		const at = find(t, "firstword");
		for (let count = 1; count <= 4; count += 1) { click(t, at); await sleep(nearMs / 4); if (count === 2 || count === 3) t.matchesPi(`click ${count}`); }
		t.same("opened", await endsWith(t));
	},
	"a link over several rows": { options: { ...chat, cols: 60 }, run: async (t) => {
		await asks(t, "long");
		const lines = t.session.screen.lines();
		const [from, to] = [lines.findIndex((line) => line.includes("See ")), find(t, "endword").row];
		for (let row = from; row <= to; row += 1) { click(t, { row, column: 6 }); await t.settle(); }
		t.same("opened", await endsWith(t));
		t.matchesPi("after");
	} },
	"a link in a block that folds": { options: { ...chat, rows: 60, files: { ...fakes(), "work/notes.txt": Array.from({ length: 30 }, (_, index) => `line ${index}`).join("\n") } }, run: async (t) => {
		await asks(t, "read", "The tool is done.");
		t.same("file", t.session.place.plain(await opens(t, "notes.txt")));
		t.matchesPi("still folded", { looks: false });
		await sleep(newClickMs);
		const at = find(t, "notes.txt");
		click(t, { ...at, column: at.column + 40 });
		await t.settle();
		t.matchesPi("unfolded", { looks: false });
		t.same("still a link", t.session.place.plain(await opens(t, "notes.txt")));
		t.matchesPi("still unfolded", { looks: false });
	} },
	"a link in thinking": async (t) => {
		await asks(t, "thought");
		t.same("opened", await opens(t, "thoughtword"));
		t.matchesPi("still open");
		click(t, find(t, "afterword"));
		await t.settle();
		t.matchesPi("hidden");
		t.same("all", await endsWith(t));
	},
	"a link while the reply streams": { options: { ...chat, rows: 60 }, run: async (t) => {
		await t.session.command("stream");
		await t.sees("w5 ");
		const line = await opens(t, "firstword");
		t.same("opened", line);
		t.check("the reply still ran", t.session.screen.text().includes(`w${streamWords - 1} `) ? "it was over" : "");
		await t.stopReply();
	} },
	"a link while a tool runs": async (t) => {
		await t.session.command("wait");
		await t.sees("Elapsed");
		t.same("opened", await opens(t, "runword"));
		t.check("the tool still ran", t.session.screen.text().includes("The tool is done") ? "it was over" : "");
		writeFileSync(join(t.session.work, "go"), "");
		await t.sees("The tool is done.");
	},
	"a link while a tool waits for approval": { pi: false, options: { ...chat, approves: false }, run: async (t) => {
		await t.session.command("wait");
		const question = () => /Yes[\s\S]*No/.exec(t.session.screen.text())?.[0];
		await t.session.screen.until(() => question(), openMs);
		const before = question();
		t.check("the question is open", before ? "" : t.session.screen.text().trimEnd());
		click(t, find(t, "runword"));
		await t.session.screen.until(() => opened(t).length > 0, openMs);
		t.check("one link opens", opened(t).length === 1 ? "" : `${opened(t).length} addresses`);
		t.check("the right link opens", opened(t)[0].includes("https://example.com/run") ? "" : opened(t)[0]);
		t.check("the question stays as it was", question() === before ? "" : t.session.screen.text().trimEnd());
		t.check("the tool did not run", t.mock.requests.length === 1 ? "" : `${t.mock.requests.length} requests`);
		await sleep(guardMs);
		t.send("n");
		await t.sees("The tool is done.");
	} },
	"links to files": { options: { ...chat, files: { ...fakes(), ...wantedFiles } }, run: async (t) => {
		await asks(t, "files");
		t.matchesPi("before", { looks: false });
		for (const entry of Object.values(lookedFor)) { click(t, find(t, /[a-z]+word/.exec(entry)[0])); await t.settle(); }
		t.same("opened", (await endsWith(t)).map((line) => t.session.place.plain(line)));
		t.matchesPi("after", { looks: false });
	} },
	"links to files without terminal links": { options: { ...chat, env: { PI_HYPERLINKS: "0" }, files: { ...fakes(), ...wantedFiles } }, run: async (t) => {
		await asks(t, "files");
		t.matchesPi("before");
	} },
	"when a file of a link is looked for": { options: { ...chat, files: { ...fakes(), "work/here.txt": "x" } }, run: async (t) => {
		const linked = () => ["hereword", "laterword"].filter((word) => { const { row, column } = find(t, word); return t.session.screen.cells()[row][column].look.includes("file:"); }).join();
		await asks(t, "moment", "laterword");
		t.same("first", linked());
		rmSync(join(t.session.work, "here.txt"));
		writeFileSync(join(t.session.work, "later.txt"), "x");
		t.send("typed");
		await t.settle();
		t.same("after typing", linked());
		t.send("\x15");
		await asks(t, "fill", "line 79");
		for (let count = 0; count < 200; count += 1) t.send("\x1b[<64;5;5M");
		await t.sees("hereword");
		await t.settle();
		t.same("after scrolling away and back", linked());
		t.session.screen.resize(110, 40);
		await t.settle();
		for (let count = 0; count < 200; count += 1) t.send("\x1b[<64;5;5M");
		await t.sees("hereword");
		await t.settle();
		t.same("after a new width", linked());
	} },
	...Object.fromEntries([["at once", "many", 100], ["streamed", "many streamed", 3000]].map(([name, text, limit]) => [`time to draw 500 links to files, ${name}`, { speed: true, pi: false, limit: 120, options: { ...chat, files: { ...fakes(), ...manyFiles } }, run: async (t) => {
		const times = [];
		for (let round = 0; round < manyRounds; round += 1) {
			await t.reopen();
			t.send(text);
			await t.settle();
			times.push(...await t.session.screen.press([{ data: "\r", mark: manyMark }], 20_000));
		}
		const sorted = times.filter((time) => time !== null).sort((first, second) => first - second);
		t.measure("Enter to the last link", { median: sorted[Math.floor(sorted.length / 2)], longest: sorted.at(-1) }, { unit: "ms", limit: { median: limit }, problem: sorted.length < manyRounds ? `${manyRounds - sorted.length} never came` : "" });
	} }])),
	"a link beside a picker": async (t) => {
		await asks(t, "two");
		await t.say("/thinking");
		await t.sees("minimal");
		t.same("opened", await opens(t, "secondword"));
		t.matchesPi("the picker stays");
	},
	"no link in the footer and the editor": async (t) => {
		await asks(t, "two");
		t.send("https://example.com/typed");
		await t.settle();
		for (const word of ["example.com/typed", "mock-"]) { click(t, find(t, word)); await t.settle(); }
		t.same("opened", await endsWith(t));
	},
	"escape sequences in a reply": (t) => clicksAll(t, "escapes", escapes),
	"an address that looks like an option": async (t) => {
		await asks(t, "options");
		for (const word of ["dashword", "bundleword"]) { click(t, find(t, word)); await t.settle(); }
		t.same("opened", await endsWith(t));
	},
	...Object.fromEntries(Object.entries(specs).map(([name, spec]) => [`a link in an extension's ${name}`, { pi: false, options: windowed, run: async (t) => {
		await asks(t, "two");
		await t.window([spec]);
		await t.sees("windowword");
		const at = find(t, "windowword");
		click(t, at);
		if (!spec.plain) t.check("the window gets the click", (await t.event((entry) => entry.mouse?.[0] === "click", openMs)) ? "" : JSON.stringify(t.session.events()));
		const found = await endsWith(t);
		t.check("only the link of the chat opens", found.length === 1 ? "" : JSON.stringify(found));
	} }])),
	"without a program that opens": async (t) => {
		const own = t.place({ ...place });
		own.env.PATH = own.bin;
		await t.reopen({ place: own });
		await asks(t, "two");
		click(t, find(t, "firstword"));
		await t.settle();
		t.matchesPi("after");
		t.check("the chat works", await t.session.chatWorks());
	},
	"a program that fails": { options: { ...place, files: fakes(`${recorder}exit 1\n`) }, run: async (t) => {
		await asks(t, "two");
		t.same("opened", await opens(t, "firstword"));
		t.matchesPi("after");
	} },
	"a program that never ends": { options: { ...place, files: fakes(`${recorder}exec sleep ${hangSeconds}\n`) }, pi: false, run: async (t) => {
		await asks(t, "two");
		await opens(t, "firstword");
		const begun = performance.now();
		t.send("typed at once");
		await t.sees("typed at once", nearMs);
		t.check("typing does not wait", performance.now() - begun < nearMs ? "" : `${(performance.now() - begun).toFixed(0)} ms`);
		t.check("the program still runs", states(t).some(([, , , command]) => command === `sleep ${hangSeconds}`) ? "" : "it is gone");
		t.send("\x15");
		await t.settle();
		const pid = states(t).find(([, , , command]) => command === `sleep ${hangSeconds}`)?.[1];
		t.atEnd(() => { try { process.kill(Number(pid)); } catch (cause) { if (cause.code !== "ESRCH") throw cause; } });
		await t.session.command("/quit");
		const hasEnded = await t.session.screen.until(() => !t.session.isAlive, openMs);
		t.check("quitting does not wait", hasEnded ? "" : "it still runs");
		t.check("the program outlives the app", execFileSync("ps", ["-axo", "pid="], { encoding: "utf8" }).split("\n").some((line) => line.trim() === pid) ? "" : "it was ended");
	} },
	"no process is left behind": { pi: false, run: async (t) => {
		await asks(t, "two");
		for (const word of ["firstword", "secondword", "endword"]) await opens(t, word);
		await t.session.screen.until(() => states(t).every(([, , stat]) => !stat.startsWith("Z")), openMs);
		const left = states(t).filter(([, , stat]) => stat.startsWith("Z")).map(([line]) => line);
		t.check("no zombie", left.join("\n"));
	} },
};
