import { writeFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

if (!process.argv[2]) throw new Error("usage: node model-choice.mjs <folder of the pi package> [generated cases]");
const { resolveCliModel, resolveModelScopeFromModels } = await import(pathToFileURL(join(resolve(process.argv[2]), "dist/core/model-resolver.js")).href);
const GENERATED_COUNT = Number(process.argv[3] ?? 220);
const PATTERNS_MAX = 4;
const LEVELS = ["off", "minimal", "low", "medium", "high", "xhigh", "max"];
const models = [
	["mock", "alpha", "Alpha One", false], ["mock", "beta-20250101", "Beta", true], ["mock", "beta", "Beta", true], ["mock", "beta-latest", "Beta Latest", true],
	["other", "alpha", "Alpha", true], ["other", "org/gamma:free", "Gamma Free", true], ["other", "gamma[1m]", "Gamma Long", true],
	["anthropic", "claude-opus-5-5", "Claude Opus 5.5", true], ["anthropic", "claude-sonnet-5-5", "Claude Sonnet 5.5", true], ["anthropic", "claude-sonnet-5-5-20260101", "Claude Sonnet 5.5", true],
	["gate", "anthropic/claude-opus-5-5", "Opus via Gate", true], ["gate", "mock/alpha", "Alpha via Gate", false], ["Upper", "Mixed-Case", "Mixed Case", true],
].map(([provider, id, name, reasoning]) => ({ provider, id, name, reasoning, api: "openai-completions", baseUrl: "http://127.0.0.1:9/v1", input: ["text"], cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 }, contextWindow: 9, maxTokens: 3 }));
const providers = [...new Set(models.map((model) => model.provider))];
const NAMES = [...models.map((model) => model.id), ...models.map((model) => `${model.provider}/${model.id}`), "alph", "bet", "opus", "sonnet", "claude", "gamma", "MOCK/ALPHA", "mixed-case", "upper/mixed", "nope", "mock/nope", "mock/", "/alpha", "Beta Latest", "opus via"];
const GLOBS = ["*", "mock/*", "*alpha*", "*/alpha", "**", "*sonnet*", "mock/bet?", "claude-*", "anthropic/claude-[os]*", "*/*", "gate/**", "zzz*", "[", "gamma[1m]", "*{alpha,beta}", "{mock,other}/alpha*", "ALPHA*", "*opus*:*"];
const EXTENDED_GLOBS = ["*-+([0-9])", "@(mock|other)/alpha"];
const SUFFIXES = [...LEVELS, "huge", "", "HIGH", "high:low"];
const ODD = ["", " ", ":", ":high", "/", " alpha ", "alpha:", "a:b:high"];
let seed = 20261230;

function random(count) {
	seed = (seed + 0x6d2b79f5) | 0;
	let mixed = Math.imul(seed ^ (seed >>> 15), seed | 1);
	mixed ^= mixed + Math.imul(mixed ^ (mixed >>> 7), mixed | 61);
	return Math.floor((((mixed ^ (mixed >>> 14)) >>> 0) / 4294967296) * count);
}
const pick = (list) => list[random(list.length)];
const suffixed = (text) => (random(3) ? text : `${text}:${pick(SUFFIXES)}`);
const name = () => suffixed(random(15) ? pick(NAMES) : pick(ODD));
const key = (model) => (model ? `${model.provider}/${model.id}` : "");

function choice({ provider, model, thinking, inline, usable }) {
	const modelRuntime = { getModels: () => models, hasConfiguredAuth: (id) => usable.includes(id) };
	const found = resolveCliModel({ cliProvider: provider, cliModel: model, cliThinking: thinking || undefined, inlineApiKey: inline, modelRuntime });
	return { kind: "model", provider, text: [model], thinking, inline, usable, result: [key(found.model)], level: [found.thinkingLevel ?? ""], reasoning: found.model?.reasoning === true, messages: [found.warning ?? "", found.error ?? ""] };
}

function scope(patterns) {
	const { scopedModels, diagnostics } = resolveModelScopeFromModels(patterns, models);
	return { kind: "scope", provider: "", text: patterns, thinking: "", inline: false, usable: [], result: scopedModels.map(({ model }) => key(model)), level: scopedModels.map(({ thinkingLevel }) => thinkingLevel ?? ""), reasoning: false, messages: diagnostics.map(({ message }) => message) };
}

function generated() {
	if (random(2)) return scope(Array.from({ length: 1 + random(PATTERNS_MAX) }, () => (random(2) ? name() : suffixed(pick(GLOBS)))));
	const model = name();
	return choice({ provider: random(2) ? "" : pick([...providers, "MOCK", "upper", "zzz"]), model: model || " ", thinking: random(3) ? "" : pick(LEVELS), inline: random(4) === 0, usable: providers.filter(() => random(2)) });
}

const single = [...NAMES, ...GLOBS, ...ODD];
const cases = [
	...single.filter(Boolean).map((model) => choice({ provider: "", model, thinking: "", inline: false, usable: providers })),
	...single.map((pattern) => scope([pattern])),
	...EXTENDED_GLOBS.map((pattern) => scope([pattern])),
	...GLOBS.map((pattern) => scope([`${pattern}:high`])),
	...Array.from({ length: GENERATED_COUNT }, generated),
];
const lines = [...new Set(cases.map((one) => JSON.stringify(one)))];
const listed = JSON.stringify({ models: models.map(({ provider, id, name: label, reasoning }) => ({ provider, id, name: label, reasoning })) });
writeFileSync(join(dirname(fileURLToPath(import.meta.url)), "model-choice.jsonl"), `${listed}\n${lines.join("\n")}\n`);
console.log(`${lines.length} cases`);
