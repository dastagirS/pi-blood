import { keys } from "../lab.mjs";

const limitMs = 20000;
const later = Date.UTC(2040, 0, 1);
const model = (provider, id, more = {}) => ({ id, name: `Name of ${id}`, api: "anthropic-messages", provider, baseUrl: "https://api.anthropic.com", reasoning: true, input: ["text", "image"], cost: { input: 2, output: 4, cacheRead: 1, cacheWrite: 3 }, contextWindow: 123456, maxTokens: 4321, ...more });
const saved = {
	anthropic: { models: [model("anthropic", "claude-new-9", { type: "chat", thinkingLevelMap: { minimal: null, low: null, max: "max" } }), model("anthropic", "claude-haiku-4-5", { contextWindow: 77000, reasoning: false }), model("elsewhere", "claude-of-others"), model("anthropic", "claude-draws", { type: "image" })], lastModified: later, checkedAt: later },
	openrouter: { models: [model("openrouter", "own/one", { api: "openai-completions", input: ["text"], reasoning: false }), model("openrouter", "own/picture", { type: "image", api: "openrouter-images" })], checkedAt: 1 },
	google: { models: [model("google", "gemini-too-old", { api: "google-generative-ai" })], lastModified: 5, checkedAt: 5 },
	deepseek: { models: [model("deepseek", "deepseek-without-date", { api: "openai-completions" })], checkedAt: later },
};
const keysOf = { ANTHROPIC_API_KEY: "test", OPENROUTER_API_KEY: "test", GEMINI_API_KEY: "test", DEEPSEEK_API_KEY: "test" };
const stored = { files: { "agent/models-store.json": saved }, env: keysOf };
const offlineOnly = { env: { ANTHROPIC_API_KEY: "test", PI_OFFLINE: undefined } };

const opens = (text, wanted) => async (t) => {
	await t.session.command(text);
	await t.sees(wanted, limitMs);
	await t.settle();
	t.matchesPi("shown");
};

const lists = (options, ...args) => ({ noScreen: true, async run(t) {
	const { code, out, err } = await t.run(["--list-models", ...args], { place: t.place(options) });
	t.same("list", { code, out, err });
} });

export const tests = {
	"list of saved models": lists(stored),
	"list of saved models, searched": lists(stored, "claude-new"),
	"a damaged file": lists({ files: { "agent/models-store.json": "{ broken" }, env: { ANTHROPIC_API_KEY: "test" } }, "claude-haiku"),
	"saved models changed by models.json": lists({ ...stored, files: { ...stored.files, "agent/models.json": { providers: { anthropic: { modelOverrides: { "claude-new-9": { contextWindow: 9000, name: "Changed" } }, models: [{ id: "claude-haiku-4-5", contextWindow: 5000 }, { id: "claude-own" }] } } } } }),
	"a saved model as the default": { options: { ...stored, settings: { defaultProvider: "anthropic", defaultModel: "claude-new-9", defaultThinkingLevel: "max", warnings: { anthropicExtraUsage: false } } }, noScreen: true, async run(t) {
		t.session = await t.open({ waits: false });
		await t.sees("claude-new-9", limitMs);
		await t.settle();
		await t.say("/thinking");
		t.same("levels", t.session.snapshot().rows.filter((row) => row.trim()));
	} },
	"/model finds a saved model": { options: stored, async run(t) {
		await t.session.command("/model claude-new-9");
		await t.sees("/model anthropic/claude-new-9", limitMs);
		await t.press(keys.enter);
		t.matchesPi("shown");
	} },
	"/model with an unknown name": { run: opens("/model no-such-model", "No matching models") },
	"/model without a network": { options: offlineOnly, run: opens("/model", "Could not refresh anthropic") },
	"/model with an unknown name without a network": { options: offlineOnly, run: opens("/model no-such-model", "No matching models") },
	"/scoped-models without a network": { options: offlineOnly, run: opens("/scoped-models", "Could not refresh anthropic") },
	"quitting during a refresh": { pi: false, options: offlineOnly, async run(t) {
		const start = performance.now();
		await t.session.quit();
		t.check("it is quick", performance.now() - start < 1500 ? "" : `${(performance.now() - start).toFixed(0)} ms`);
	} },
	"update --models without a network": { noScreen: true, async run(t) {
		const { code, out, err } = await t.run(["update", "--models"], { place: t.place(offlineOnly), limitMs });
		t.same("answer", { code, out, err });
	} },
	"closing the list": { options: offlineOnly, async run(t) { await t.session.command("/model"); await t.sees("Only showing models", limitMs); await t.press(keys.escape); t.matchesPi("chat"); } },
};
