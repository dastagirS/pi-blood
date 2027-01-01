import { existsSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { keys } from "../lab.mjs";
import { sessionText, user } from "../saved-session.mjs";
import { contentText } from "../mock.mjs";
import { sleep } from "../screen.mjs";

const limitMs = 6000;
const tiers = [{ inputTokensAbove: 60_500, input: 6, output: 30, cacheRead: 0.6, cacheWrite: 7.5 }, { inputTokensAbove: 80_000, input: 12, output: 60, cacheRead: 1.2, cacheWrite: 15 }];
const bills = {
	billed: { cost: 0.0123, is_byok: false }, own: { cost: 0.001, is_byok: true, cost_details: { upstream_inference_cost: 0.05 } },
	parts: { cost: 0.001, is_byok: true, cost_details: { upstream_inference_cost: null, upstream_inference_prompt_cost: 0.02, upstream_inference_completions_cost: 0.03 } },
	half: { cost: 0.001, is_byok: true, cost_details: { upstream_inference_cost: null, upstream_inference_prompt_cost: 0.02 } }, unsure: { cost: 0.5 }, negative: { cost: -1, is_byok: false },
};
const idleMs = 1000;
const partMs = 300;
const silentMs = 4000;
const partCount = 6;
const clickable = { PI_HYPERLINKS: "1" };
const prices = { input: 3, output: 15, cacheRead: 0.3, cacheWrite: 3.75 };
const priced = [{ id: "mock-c", name: "Mock C", cost: prices }, { id: "mock-d", name: "Mock D", cost: { ...prices, input: 6 } }];
const links = "See [the page](https://example.com/page) and https://example.com/bare or [mail](mailto:a@example.com).";
const usages = {
	first: [50_000, 0], cached: [60_000, 49_000], small: [61_000, 55_000], missed: [62_000, 0], partly: [90_000, 30_000], bare: [1200, 0],
};

function finish(reply, name) {
	const [prompt, cached] = usages[name] ?? usages.bare;
	reply.send({}, "stop", { prompt_tokens: prompt, completion_tokens: 100, total_tokens: prompt + 100, prompt_tokens_details: { cached_tokens: cached }, ...bills[name] });
	reply.response.end("data: [DONE]\n\n");
}

async function answer({ last, text, released }, reply) {
	if (text.includes("<conversation>") || /summar/i.test(text)) { reply.text("SUMMARY-DONE"); finish(reply, "first"); return; }
	const name = text.split(" ").at(-1);
	if (last.role === "tool") reply.text("tool-finished");
	else if (name === "links") reply.text(links);
	else if (name === "think") { reply.think("Deep thought."); reply.send({ content: "Thought about it." }); }
	else if (name === "held") { reply.text("Partial answer"); await released(); reply.send({ content: " and its end" }); }
	else if (name === "ls") { reply.text("Looking."); reply.call("bash", { command: "echo one; echo two" }); reply.end("tool_calls"); return; }
	else if (name === "refused") { reply.refuse(400, "The mock refused this request"); return; }
	else if (name === "steady" || name === "silent") {
		for (let part = 1; part <= partCount && !reply.isGone; part += 1) {
			reply.send({ content: `part${part} ` });
			await sleep(name === "silent" && part === 2 ? silentMs : partMs);
		}
	} else reply.text(`heard ${name}`);
	if (!reply.isGone) finish(reply, name);
}

const saved = (t) => JSON.parse(readFileSync(join(t.session.agent, "settings.json"), "utf8"));

async function picks(t, label, ...sent) {
	await t.session.command("/settings");
	await t.sees("Auto-compact", limitMs);
	await t.press(...label, ...sent);
}

/** The same while a spinner keeps the screen from resting. */
async function picksMissesWhileBusy(t) {
	await t.session.command("/settings");
	await t.sees("Auto-compact", limitMs);
	for (const [sent, shown] of [["notices", "→ Notices"], [keys.enter, "→ Cache misses"], [keys.enter, "true"], [keys.escape, "→ Notices"]]) { t.send(sent); await t.sees(shown, limitMs); }
	t.send(keys.escape);
	await t.session.screen.until(() => !t.session.screen.text().includes("→ Notices"), limitMs);
}

async function asks(t, text, shown = `heard ${text}`) {
	await t.session.command(`say ${text}`);
	await t.sees(shown, limitMs);
	await t.settle();
}

function costs(t) {
	const folder = join(t.session.agent, "sessions");
	const files = existsSync(folder) ? readdirSync(folder, { recursive: true }).filter((name) => name.endsWith(".jsonl")) : [];
	return files.sort().flatMap((name) => readFileSync(join(folder, name), "utf8").trim().split("\n").map((line) => JSON.parse(line)))
		.map((entry) => entry.usage ?? entry.message?.usage).filter(Boolean)
		.map(({ input, output, cacheRead, cacheWrite, cost }) => ({ input, output, cacheRead, cacheWrite, cost: Object.fromEntries(Object.entries(cost).map(([part, value]) => [part, typeof value === "number" ? Number(value.toFixed(9)) : value])) }));
}

function watchProgress(t) {
	const marks = [];
	t.session.screen.terminal.parser.registerOscHandler(9, (data) => { if (marks.at(-1) !== data) marks.push(data); return true; });
	return marks;
}

const idle = (value, name, { shown, retry = { enabled: false } } = {}) => ({ noScreen: true, options: { settings: { httpIdleTimeoutMs: value, retry } }, async run(t) {
	const { code, out, err } = await t.run(["-p", `say ${name}`]);
	t.same("ends", { code, out: out.trim() });
	if (shown) t.check("says why", shown.test(err) ? "" : err);
} });

const replyAfter = (prompt, cached) => ({ role: "assistant", content: [{ type: "text", text: "saved answer" }], api: "openai-completions", provider: "mock", model: "mock-c", usage: { input: prompt - cached, output: 1, cacheRead: cached, cacheWrite: 0, totalTokens: prompt + 1, cost: { input: (prompt - cached) * 3e-6, output: 0, cacheRead: cached * 3e-7, cacheWrite: 0, total: 0.1 } }, stopReason: "stop" });
const warming = (cost, note) => ({ type: "usage", kind: "cache_warm", provider: "mock", model: "mock-c", ...(note && { note }), usage: { input: 0, output: 1, cacheRead: 80_000, cacheWrite: 0, totalTokens: 80_001, cost: { input: 0, output: 0, cacheRead: cost, cacheWrite: 0, total: cost } } });
const warmed = [user("one"), replyAfter(50_000, 0), warming(0.0151), warming(0.0049), warming(0.02, "last one"), user("two"), replyAfter(90_000, 20_000), warming(0.123456)];

const misses = (settings, models = ["mock-c"]) => ({ options: { models: priced, settings: { defaultModel: "mock-c", notices: { cacheMisses: true }, ...settings } }, async run(t) {
	for (const name of ["first", "cached", "small", "missed", "partly"]) await asks(t, name);
	t.matchesPi("misses");
	if (models.length > 1) {
		await t.session.command(`/model mock/${models[1]}`);
		await t.settle();
		await t.press(keys.enter);
		await asks(t, "missed again", "heard again");
	}
	t.same("costs", costs(t));
	await t.reopen({ place: t.session.place, args: ["--continue"] });
	t.matchesPi("opened again");
} });

export const defaults = { answer };
export const tests = {
	"link addresses on": { options: { env: clickable }, async run(t) {
		await asks(t, "links", "See the page");
		t.matchesPi("before");
		await picks(t, "link urls", keys.enter);
		t.matchesPi("row");
		await t.press(keys.escape);
		t.matchesPi("after");
		t.same("saved", saved(t).markdown);
		await asks(t, "one");
		t.matchesPi("later");
	} },
	"link addresses from the file": { options: { env: clickable, settings: { markdown: { showLinkUrls: true } } }, async run(t) { await asks(t, "links", "See the page"); t.matchesPi("reply"); } },
	"no output padding": { async run(t) {
		await asks(t, "think", "Thought about it.");
		await asks(t, "ls", "tool-finished");
		await t.session.command("!echo shell-ran");
		await t.sees("shell-ran", limitMs);
		await t.settle();
		await picks(t, "output padding", keys.enter);
		t.matchesPi("row");
		await t.press(keys.escape);
		t.matchesPi("after");
		t.same("saved", saved(t).outputPad);
		await asks(t, "refused", "The mock refused this request");
		t.same("an error", t.session.snapshot().rows.map((row) => row.replace(/Error: .*/, "Error")));
	} },
	"no output padding from the file": { options: { settings: { outputPad: 0 } }, async run(t) {
		await asks(t, "think", "Thought about it.");
		await asks(t, "ls", "tool-finished");
		await t.session.command("!!echo shell-ran");
		await t.sees("shell-ran", limitMs);
		await t.settle();
		t.matchesPi("all");
		await t.session.command("/compact");
		await t.sees("[compaction]", limitMs);
		await t.settle();
		t.matchesPi("compacted");
	} },
	"terminal progress": { options: { settings: { terminal: { showTerminalProgress: true } } }, async run(t) {
		const marks = watchProgress(t);
		t.mock.isHeld = true;
		await t.session.command("say held");
		await t.sees("Partial answer", limitMs);
		t.same("during a reply", [...marks]);
		t.mock.isHeld = false;
		await t.sees("and its end", limitMs);
		await t.session.screen.until(() => marks.at(-1) === "4;0", limitMs);
		t.same("after it", [...marks]);
		await t.session.command("/compact");
		await t.sees("[compaction]", limitMs);
		await t.session.screen.until(() => marks.at(-1) === "4;0", limitMs);
		t.same("after a compaction", [...marks]);
	} },
	"terminal progress switched on": { async run(t) {
		const marks = watchProgress(t);
		await asks(t, "one");
		t.same("off", [...marks]);
		await picks(t, "progress", keys.enter);
		t.matchesPi("row");
		await t.press(keys.escape);
		await asks(t, "two");
		await t.session.screen.until(() => marks.at(-1) === "4;0", limitMs);
		t.same("on", [...marks]);
	} },
	"idle timeout: a steady reply longer than it": idle(idleMs, "steady"),
	"idle timeout: a silent reply": idle(idleMs, "silent", { shown: /tim|terminated/i }),
	"idle timeout: disabled": idle(0, "silent"),
	"idle timeout: a word": idle("disabled", "silent"),
	"idle timeout: a number as text": idle(" 1000 ", "silent", { shown: /tim|terminated/i }),
	"idle timeout: the row": { options: { settings: { httpIdleTimeoutMs: 45_500 } }, async run(t) {
		await picks(t, "idle");
		t.matchesPi("own value");
		for (const round of [1, 2, 3, 4, 5]) { await t.press(keys.enter); t.same(`saved ${round}`, saved(t).httpIdleTimeoutMs); }
		t.matchesPi("row");
		await t.press(keys.escape);
		t.matchesPi("after");
	} },
	"cache misses": misses({}, ["mock-c", "mock-d"]),
	"cache misses switched on": { options: { models: priced, settings: { defaultModel: "mock-c" } }, async run(t) {
		for (const name of ["first", "cached", "missed"]) await asks(t, name);
		t.matchesPi("off");
		await picks(t, "notices", keys.enter, keys.enter, keys.escape, keys.escape);
		t.matchesPi("on");
		t.same("saved", saved(t).notices);
		await picks(t, "notices", keys.enter, keys.enter, keys.escape, keys.escape);
		t.matchesPi("off again");
	} },
	"cache misses switched on during a reply": { options: { models: priced, settings: { defaultModel: "mock-c" } }, async run(t) {
		for (const name of ["first", "cached", "missed"]) await asks(t, name);
		t.mock.isHeld = true;
		await t.session.command("say held");
		await t.sees("Partial answer", limitMs);
		await picksMissesWhileBusy(t);
		t.mock.isHeld = false;
		await t.sees("and its end", limitMs);
		await t.settle();
		t.matchesPi("after");
	} },
	"compaction costs": { options: { models: priced, settings: { defaultModel: "mock-c", notices: { compactionCosts: true } } }, async run(t) {
		for (const name of ["first", "cached"]) await asks(t, name);
		await t.session.command("/compact");
		await t.sees("billed", limitMs);
		await t.settle();
		t.matchesPi("compacted");
		await t.reopen({ place: t.session.place, args: ["--continue"] });
		t.matchesPi("opened again");
	} },
	"cache warmings of a saved session": { options: { models: priced, settings: { defaultModel: "mock-c", notices: { cacheWarming: true, cacheMisses: true } } }, async run(t) {
		const place = t.place();
		const path = join(place.work, "warmed.jsonl");
		writeFileSync(path, sessionText(place.work, warmed));
		t.session = await t.open({ place, args: ["--session", path] });
		t.matchesPi("opened");
		await picks(t, "notices", keys.enter);
		t.matchesPi("menu");
		await t.press(keys.down, keys.enter, keys.escape, keys.escape);
		t.matchesPi("without them");
	}, noScreen: true },
	"prices of long prompts": { options: { models: [{ ...priced[0], cost: { ...prices, tiers } }], settings: { defaultModel: "mock-c" } }, async run(t) {
		for (const name of ["cached", "small", "partly"]) await asks(t, name);
		t.same("costs", costs(t));
		t.matchesPi("screen");
	} },
	"the bill of OpenRouter": { options: { settings: { defaultProvider: "openrouter", defaultModel: "mock-r" } }, async run(t) {
		const place = t.place();
		writeFileSync(join(place.agent, "models.json"), JSON.stringify({ providers: { openrouter: { baseUrl: t.mock.url, apiKey: "test", api: "openai-completions", models: [{ id: "mock-r", cost: prices }] } } }));
		t.session = await t.open({ place });
		for (const name of Object.keys(bills)) await asks(t, name);
		t.same("costs", costs(t));
		t.same("screen", t.session.snapshot().rows.slice(-2));
	}, noScreen: true },
	...Object.fromEntries([["mock-a", "a model that thinks"], ["mock-b", "a model that does not think"], ["mock-c", "a small window"]].map(([model, name]) => [`output limit: ${name}`, { options: { models: [{ id: "mock-c", contextWindow: 20_000, maxTokens: 18_000 }], settings: { defaultModel: model } }, async run(t) {
		await asks(t, "one");
		t.send(`\x1b[200~${"many words ".repeat(1500)}\x1b[201~`);
		await t.settle();
		t.send(" two\r");
		await t.sees("heard two", limitMs);
		await t.session.command("/compact");
		await t.sees("[compaction]", limitMs);
		t.same("requests", t.mock.requests.map(({ body: { messages, tools, prompt_cache_key, max_completion_tokens: limit, ...rest } }) => ({ ...rest, limit: Math.round(limit / 1000) })));
	} }])),
	"warnings": { async run(t) {
		await picks(t, "warnings", keys.enter);
		t.matchesPi("menu");
		await t.press(keys.enter, keys.escape, keys.escape);
		t.same("saved", saved(t).warnings);
	} },
	...Object.fromEntries([["the extra usage warning", {}], ["no extra usage warning", { warnings: { anthropicExtraUsage: false } }]].map(([name, settings]) => [name, {
		options: { settings: { defaultProvider: "anthropic", defaultModel: "claude-haiku-4-5", ...settings }, env: { ANTHROPIC_OAUTH_TOKEN: "sk-ant-oat-test" } },
		async run(t) {
			t.session = await t.open({ waits: false });
			await t.sees("claude-haiku-4-5", limitMs);
			if (!settings.warnings) await t.sees("Anthropic subscription auth is active", limitMs);
			await t.settle();
			t.same("rows", t.session.snapshot().rows.filter((row) => /subscription|usage|plan limits/.test(row)));
		}, noScreen: true,
	}])),
};
