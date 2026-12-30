import { existsSync, mkdirSync, readFileSync, readdirSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { Screen, sleep } from "../screen-bench/screen.mjs";
import { app, check, finish, home, mock, pi, run } from "./lab.mjs";
import { idAt, linesOf, offered, reply, saved, sessionText, system, user } from "./saved-session.mjs";

const modules = process.argv[4];
if (!modules) throw new Error("usage: session-paths.mjs <app> <path to pi's dist/bundle/cli.js> <folder with node_modules>");
const [cols, rows] = [160, 45];
const typePauseMs = 400;
const answerLimitMs = 15000;
const listCount = 500;
const listPromptBytes = 50_000;
const mcpServer = join(dirname(fileURLToPath(import.meta.url)), "../mcp/test/mock-stdio.mjs");
const slowMs = 2500;
const sections = (text) => ({ preamble: text, extra: `<extra>\n${text}\n</extra>` });
const isPrompt = (message) => message.role === "system" || message.role === "developer";

async function withScreen(isPi, options, prepare, talk) {
	const model = await mock("plain");
	const place = home(model.url, { ...options, settings: { theme: "dark", quietStartup: true, branchSummary: { skipPrompt: true }, ...options.settings } });
	const args = prepare(place);
	const screen = new Screen(modules, { command: isPi ? [process.execPath, pi, ...args] : [app, ...args], cwd: place.work, env: { ...place.env, COLORTERM: "truecolor" }, root: place.folder, cols, rows });
	const type = async (text) => { screen.send(text); await sleep(typePauseMs); await screen.settled(); };
	const say = async (text) => { await type(text); await type("\r"); };
	const prompt = async (text) => {
		const known = model.bodies.length;
		await say(text);
		await screen.until(() => model.bodies.length > known, answerLimitMs);
		await screen.settled();
		await sleep(typePauseMs);
		return model.bodies.length > known ? model.bodies.at(-1) : undefined;
	};
	try {
		await screen.first;
		await screen.settled(answerLimitMs);
		await sleep(typePauseMs);
		return await talk({ place, screen, type, say, prompt });
	} finally {
		await screen.close();
		model.close();
	}
}

const sessionFiles = ({ agent }) => {
	const folder = join(agent, "sessions");
	return existsSync(folder) ? readdirSync(folder, { recursive: true }).filter((name) => name.endsWith(".jsonl")).map((name) => join(folder, name)) : [];
};
const texts = (body) => (body?.messages ?? []).filter((message) => !isPrompt(message)).map(({ content }) => (typeof content === "string" ? content : (content ?? []).map((part) => part.text).join("")));

function change(entries) {
	const found = entries.filter((entry) => entry.message?.role === "system").map(({ message }) => ({ added: (message.toolsAdded ?? []).map((tool) => tool.name).sort(), removed: (message.toolsRemoved ?? []).map((tool) => tool.name).sort(), gone: Object.entries(message.sections ?? {}).filter(([, text]) => text === null).map(([name]) => name) }));
	return found.map(({ added, removed, gone }) => ({ added: added.filter((name) => !removed.includes(name)), removed: removed.filter((name) => !added.includes(name)), gone }));
}

const twoBranches = [
	system(["read", "bash"], [], sections("old")), user("alpha one"), reply("alpha answer"),
	system(["edit"], ["bash"], { preamble: "new" }), user("beta two"), reply("beta answer"),
	{ ...system(["ls"], [], { extra: null }), parent: idAt(2) }, user("gamma three"), reply("gamma answer"),
];

async function compareTree() {
	const targets = [["the end of the first part", "alpha answer"], ["the prompt after the change", "beta two"], ["the end of the other branch", "beta answer"], ["the first prompt", "alpha one"]];
	for (const [name, target] of targets) {
		const found = [];
		for (const isPi of [false, true]) {
			found.push(await withScreen(isPi, {}, ({ folder, work }) => {
				writeFileSync(join(folder, "saved.jsonl"), sessionText(work, twoBranches));
				return ["--session", join(folder, "saved.jsonl")];
			}, async ({ place, screen, type, say, prompt }) => {
				const path = join(place.folder, "saved.jsonl");
				const before = readFileSync(path, "utf8");
				await say("/tree");
				await type(target);
				await type("\r");
				await type("\x15");
				const body = await prompt("go on");
				const text = readFileSync(path, "utf8");
				return { tools: offered(body), texts: texts(body), prompts: body?.messages.filter(isPrompt).length, change: change(linesOf(text.slice(before.length))), kept: text.startsWith(before), screen: screen.text() };
			}));
		}
		const [own, theirs] = found;
		const shown = ({ tools, texts, change }) => JSON.stringify({ tools, texts, change });
		check(`/tree to ${name}: the same tools and conversation`, own.kept && own.prompts === 1 && own.tools === theirs.tools && JSON.stringify(own.texts) === JSON.stringify(theirs.texts), `  app ${shown(own)}\n  pi  ${shown(theirs)}\n${own.prompts === 1 ? "" : own.screen}`);
		check(`/tree to ${name}: only the difference is recorded`, own.change.length === 1 && JSON.stringify(own.change) === JSON.stringify(theirs.change), `  app ${shown(own)}\n  pi  ${shown(theirs)}`);
	}
}

async function compareImport() {
	const messages = [...saved("read bash"), system(["ls"], ["bash"], sections("x")), user("two"), reply("second"), system([], ["read"], { extra: null }), user("three"), reply("third")];
	const found = [];
	for (const isPi of [false, true]) {
		found.push(await withScreen(isPi, {}, ({ folder, work }) => {
			writeFileSync(join(folder, "brought.jsonl"), sessionText(work, messages));
			return [];
		}, async ({ place, screen, say, type, prompt }) => {
			await say(`/import ${join(place.folder, "brought.jsonl")}`);
			await type("\r");
			const body = await prompt("go on");
			const source = readFileSync(join(place.folder, "brought.jsonl"), "utf8");
			const copy = sessionFiles(place).map((path) => readFileSync(path, "utf8")).find((text) => text.startsWith(source)) ?? "";
			return { tools: offered(body), texts: texts(body), prompts: body?.messages.filter(isPrompt).length, change: copy ? change(linesOf(copy.slice(source.length))) : null, screen: screen.text() };
		}));
	}
	const [own, theirs] = found.map(({ screen, ...rest }) => JSON.stringify(rest));
	check("/import of a session with several system messages", found[0].prompts === 1 && found[0].change?.length === 1 && own === theirs, `  app ${own}\n  pi  ${theirs}\n${found[0].screen}\n${found[1].screen}`);
}

function pageData(path) {
	const html = readFileSync(path, "utf8");
	const data = /<script id="session-data"[^>]*>([^<]*)<\/script>/.exec(html)?.[1] ?? "";
	return JSON.parse(Buffer.from(data, "base64").toString("utf8"));
}

async function compareExport() {
	const found = [];
	for (const isPi of [false, true]) {
		found.push(await withScreen(isPi, {}, ({ folder, work }) => {
			writeFileSync(join(folder, "saved.jsonl"), sessionText(work, twoBranches));
			return ["--session", join(folder, "saved.jsonl")];
		}, async ({ place, screen, say }) => {
			for (const name of ["page.html", "copy.jsonl"]) await say(`/export ${name}`);
			await screen.until(() => existsSync(join(place.work, "copy.jsonl")), answerLimitMs);
			const isWritten = ["page.html", "copy.jsonl"].every((name) => existsSync(join(place.work, name)));
			if (!isWritten) return { screen: screen.text() };
			const { entries, leafId } = pageData(join(place.work, "page.html"));
			const kept = (entry) => entry.message ?? entry.type;
			return { page: entries.map(kept), leafId, copy: linesOf(readFileSync(join(place.work, "copy.jsonl"), "utf8")).slice(1).map(({ id, parentId, ...entry }) => [id, parentId, kept(entry)]), screen: screen.text() };
		}));
	}
	const [own, theirs] = found;
	const equal = (part) => own[part] !== undefined && JSON.stringify(own[part]) === JSON.stringify(theirs[part]);
	check("/export as HTML holds the same system messages", equal("page") && equal("leafId") && own.page.filter((entry) => entry.role === "system").length === 3, `  app ${JSON.stringify(own.page)?.slice(0, 600)} ${own.leafId}\n  pi  ${JSON.stringify(theirs.page)?.slice(0, 600)} ${theirs.leafId}\n${own.screen}`);
	check("/export as JSONL writes the same branch", equal("copy") && own.copy.filter(([, , entry]) => entry.role === "system").length === 2, `  app ${JSON.stringify(own.copy)?.slice(0, 900)}\n  pi  ${JSON.stringify(theirs.copy)?.slice(0, 900)}`);
}

const listFolder = ({ agent, work }) => join(agent, "sessions", `--${work.slice(1).replaceAll("/", "-")}--`);
const big = (word) => `${word} ${"rule ".repeat(listPromptBytes / 5)}`;

async function compareResume() {
	const found = [];
	for (const isPi of [false, true]) {
		found.push(await withScreen(isPi, {}, (place) => {
			mkdirSync(listFolder(place), { recursive: true });
			for (const [name, word, extra] of [["a", "zebra", []], ["b", "quokka", [system([], ["bash"]), user("later"), reply("again")]]]) {
				writeFileSync(join(listFolder(place), `${name}.jsonl`), sessionText(place.work, [system(["read", "bash"], [], sections(big("hiddenword"))), user(`${word} question`), reply(`${word} answer`), ...extra], name));
			}
			return [];
		}, async ({ screen, say, type }) => {
			await say("/resume");
			await screen.shows("quokka question", answerLimitMs);
			await sleep(typePauseMs);
			const lists = [screen.text()];
			for (const word of ["zebra", "hiddenword"]) {
				await type(word);
				await sleep(typePauseMs);
				lists.push(screen.text());
				await type("\x7f".repeat(word.length));
			}
			return lists;
		}));
	}
	const rowsOf = (text) => ["zebra", "quokka"].map((word) => text.split("\n").find((line) => line.includes(`${word} question`)) ?? "").map((line) => /question\s+(\d+)\s/.exec(line)?.[1] ?? (line ? "?" : "-")).join(" ");
	const [own, theirs] = found.map((lists) => lists.map(rowsOf));
	check("/resume shows titles and counts, and searches no system message", JSON.stringify(own) === JSON.stringify(["3 6", "3 -", "- -"]), `  app ${own}\n  pi  ${theirs}`);
	check("/resume: the same rows as pi", JSON.stringify(own) === JSON.stringify(theirs), `  app ${own}\n  pi  ${theirs}\n${found[0][0]}\n${found[1][0]}`);
}

async function measureResume() {
	const times = [];
	for (const isPi of [false, true]) {
		times.push(await withScreen(isPi, {}, (place) => {
			mkdirSync(listFolder(place), { recursive: true });
			for (let index = 0; index < listCount; index += 1) {
				writeFileSync(join(listFolder(place), `s${index}.jsonl`), sessionText(place.work, [system(["read"], [], sections(big("rules"))), user(`question ${index} asked${index === 7 ? " platypus" : ""}`), reply("answer"), user("more"), reply("done")], `s${index}`));
			}
			return [];
		}, async ({ screen, type }) => {
			await type("/resume");
			const begun = performance.now();
			screen.send("\r");
			const isShown = await screen.until(() => /question \d+ asked/.test(screen.text()), 60000);
			const shownMs = performance.now() - begun;
			await screen.settled(60000);
			const searched = performance.now();
			screen.send("platypus");
			const isFound = await screen.until(() => /question 7 asked platypus\s+\d/.test(screen.text()) && screen.text().split(" asked").length === 2, 60000);
			return { isShown, isFound, shownMs: Math.round(shownMs), foundMs: Math.round(performance.now() - searched) };
		}));
	}
	const [own, theirs] = times;
	console.log(`TIME /resume with ${listCount} sessions of ${2 * listPromptBytes} bytes of prompt: app list ${own.shownMs} ms, search ${own.foundMs} ms; pi list ${theirs.shownMs} ms, search ${theirs.foundMs} ms`);
	check(`/resume with ${listCount} sessions is not slower than pi`, own.isShown && own.isFound && own.shownMs <= theirs.shownMs && own.foundMs <= Math.max(theirs.foundMs, 1000), `  app ${JSON.stringify(own)}\n  pi  ${JSON.stringify(theirs)}`);
}

const ownTool = 'pi.registerTool({ name: "own", label: "own", description: "own", parameters: { type: "object", properties: {} }, execute: async () => ({ content: [] }) });';
const slowExtension = `export default async function (pi) { await new Promise((done) => setTimeout(done, ${slowMs})); ${ownTool} }`;
const slowServer = { "agent/mcp.json": JSON.stringify({ mcpServers: { one: { command: "/bin/sh", args: ["-c", `sleep ${slowMs / 1000}; exec "$0" "$1"`, process.execPath, mcpServer], exposure: "direct", toolExposure: { "*": "hidden", echo: "direct" } } } }) };

async function compareLoading() {
	for (const [name, options, tool] of [["an extension", { extension: slowExtension }, "own"], ["an MCP server", { files: slowServer }, "mcp__one__echo"], ["both", { extension: slowExtension, files: slowServer }, "own"]]) {
		const found = [];
		for (const isPi of [false, true]) {
			found.push(await withScreen(isPi, options, () => [], async ({ place, prompt, screen }) => {
				const body = await prompt("early question");
				const text = sessionFiles(place).map((path) => readFileSync(path, "utf8")).join("");
				const kinds = text ? linesOf(text).map((entry) => entry.message?.role ?? entry.type) : [];
				return { tools: offered(body), prompts: body?.messages.filter(isPrompt).length, kinds: kinds.filter((kind) => kind !== "session_info"), screen: screen.text() };
			}));
		}
		const [own, theirs] = found.map(({ tools, prompts, kinds }) => JSON.stringify({ tools, prompts, kinds }));
		check(`a prompt while ${name} still starts: one system message with every tool`, found[0].tools.includes(tool) && found[0].kinds.filter((kind) => kind === "system").length === 1 && own === theirs, `  app ${own}\n  pi  ${theirs}\n${found[0].screen}`);
	}
}

const settled = (count) => (text) => text.split('"agent_settled"').length > count;
const answered = (id) => (text) => text.includes(`"id":"${id}","type":"response"`);

async function compareCopies() {
	const cases = [
		["/clone", twoBranches, { type: "clone" }],
		["/fork before the prompt after a change", twoBranches.slice(0, 6), { type: "fork", entryId: idAt(4) }],
		["/fork on another branch", twoBranches, { type: "fork", entryId: idAt(7) }],
		["/fork before the first prompt", twoBranches, { type: "fork", entryId: idAt(1) }],
	];
	for (const [name, messages, command] of cases) {
		const found = [];
		for (const isPi of [false, true]) {
			const place = home("http://127.0.0.1:9/v1");
			const path = join(place.folder, "saved.jsonl");
			const source = sessionText(place.work, messages);
			writeFileSync(path, source);
			const talk = async ({ say, until }) => {
				say({ id: "c", ...command });
				await until(answered("c"));
				say({ id: "p", type: "prompt", message: "go on" });
				await until(settled(1));
			};
			const { bodies } = await run(isPi, "plain", ["--mode", "rpc", "--session", path], { place, talk });
			const entries = sessionFiles(place).flatMap((file) => linesOf(readFileSync(file, "utf8")));
			found.push({ tools: offered(bodies.at(-1)), texts: texts(bodies.at(-1)), prompts: bodies.at(-1)?.messages.filter(isPrompt).length, systems: change(entries), isSame: readFileSync(path, "utf8") === source });
		}
		const [own, theirs] = found.map((item) => JSON.stringify(item));
		check(`${name}: the same tools, conversation and record`, found[0].prompts === 1 && own === theirs, `  app ${own}\n  pi  ${theirs}`);
	}
}

try {
	for (const part of [compareCopies, compareTree, compareImport, compareExport, compareLoading, compareResume, measureResume]) await part();
} finally {
	finish();
}
