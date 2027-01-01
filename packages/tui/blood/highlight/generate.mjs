import { readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { compile, NONE } from "./pattern.mjs";
import { here, hljs, load, toneOf, tones, version } from "./source.mjs";

const words = [];
const texts = [];
let textLength = 0;
const kept = new Map();
function keep(key, make) { if (!kept.has(key)) kept.set(key, make()); return kept.get(key); }
const setList = [];
const setOf = (ranges) => keep(`set ${ranges}`, () => setList.push(ranges) - 1);
const textPlaces = new Map();
function place(text) {
	if (!textPlaces.has(text)) { textPlaces.set(text, textLength); texts.push(text); textLength += Buffer.byteLength(text); }
	return textPlaces.get(text);
}
function pattern(expression, ignoresCase, keepsFirstGroup) {
	const text = expression instanceof RegExp ? expression.source : expression;
	return keep(`pattern ${ignoresCase} ${keepsFirstGroup} ${text}`, () => {
		const made = compile(text, ignoresCase, keepsFirstGroup, setOf);
		const at = words.length;
		if (made.slotCount >= 0x1ff) throw new Error(`${text} has too many groups`);
		words.push(made.first ? setOf(made.first.ranges) : NONE, made.first?.atEnd ? 1 : 0, made.slotCount | (made.firstSlot << 12), ...made.code);
		return at;
	});
}
function wordTable(entries) {
	const sorted = entries.sort(([a], [b]) => Buffer.compare(Buffer.from(a), Buffer.from(b)));
	return keep(`words ${JSON.stringify(sorted)}`, () => {
		const at = words.length;
		words.push(sorted.length, ...sorted.flatMap(([text, tone, relevance]) => [place(text), Buffer.byteLength(text) | (tone << 16), relevance]));
		return at;
	});
}
const scaled = (relevance) => { const value = Math.round(relevance * 100); if (value < 0 || Math.abs(value - relevance * 100) > 1e-6) throw new Error(`relevance ${relevance}`); return value; };

const names = hljs.listLanguages();
const flags = ["skip", "excludeBegin", "returnBegin", "excludeEnd", "returnEnd", "endsWithParent", "endsParent"];
const symbols = eval(/const SYSTEM_SYMBOLS = (\[[\s\S]*?\]);/.exec(readFileSync(load.resolve("highlight.js/lib/languages/mathematica.js"), "utf8"))[1]);
const modeList = [];
const modeIds = new Map();
const languages = names.map((name) => {
	hljs.highlight("", { language: name });
	const language = hljs.getLanguage(name);
	const ignoresCase = Boolean(language.case_insensitive);
	const waiting = [language];
	const add = (mode) => { if (!mode) return NONE; if (!modeIds.has(mode)) { modeIds.set(mode, modeList.push(null) - 1); waiting.push(mode); } return modeIds.get(mode); };
	modeIds.set(language, modeList.push(null) - 1);
	while (waiting.length > 0) {
		const mode = waiting.pop();
		if (mode.endSameAsBegin) throw new Error(`${name}: endSameAsBegin`);
		const begins = String(mode["on:begin"] ?? "");
		const callback = !begins ? 0 : begins.includes("_beginMatch") ? 1 : begins.includes("m.index !== 0") ? 2 : begins.includes("nextChar") ? 3 : begins.includes("SYSTEM_SYMBOLS_SET") ? 4 : -1;
		if (callback < 0 || (mode["on:end"] && callback !== 1)) throw new Error(`${name}: unknown callback ${begins}`);
		const before = mode.__beforeBegin ? 1 : 0;
		const className = mode.className ? (language.classNameAliases[mode.className] || mode.className) : null;
		const rules = mode.matcher.rules.map(([expression, { type, rule }]) => {
			const isEnd = type === "end";
			const found = pattern(expression, ignoresCase, isEnd ? true : rule?.["on:begin"] !== undefined && String(rule["on:begin"]).includes("_beginMatch"));
			return [type === "begin" ? add(rule) : isEnd ? NONE - 1 : NONE, found];
		});
		const all = rules.map(([, at]) => words[at]);
		const union = all.includes(NONE) ? NONE : setOf(all.length ? mergeSets(all) : []);
		const keywords = mode.keywords ? wordTable(Object.entries(mode.keywords).filter(([text]) => text !== "").map(([text, [kind, relevance]]) => [text, kind.startsWith("_") ? 0 : toneOf(language.classNameAliases[kind] || kind), scaled(relevance)])) : NONE;
		const sub = mode.subLanguage;
		const subKind = sub == null ? 0 : typeof sub === "string" ? (names.includes(sub) ? 1 : 3) : 2;
		const candidates = subKind === 2 ? (sub.length ? sub : names).filter((one) => hljs.getLanguage(one) && !hljs.getLanguage(one).disableAutodetect).map((one) => names.findIndex((known) => hljs.getLanguage(known) === hljs.getLanguage(one))) : [];
		const list = subKind === 1 ? names.indexOf(sub) : subKind === 2 ? keep(`list ${candidates}`, () => { const at = words.length; words.push(candidates.length, ...candidates); return at; }) : 0;
		const rulesAt = keep(`rules ${JSON.stringify(rules)}`, () => { const at = words.length; words.push(...rules.flat()); return at; });
		modeList[modeIds.get(mode)] = [
			className ? toneOf(className) : 0,
			flags.reduce((bits, flag, index) => bits | (mode[flag] ? 1 << index : 0), 0) | (before << 8) | (callback << 12) | (subKind << 16),
			scaled(mode.relevance), mode.endRe ? pattern(mode.endRe, ignoresCase, callback === 1) : NONE,
			keywords, mode.keywords ? pattern(mode.keywordPatternRe, ignoresCase, false) : NONE,
			rulesAt, rules.length, mode.matcher.count, union, add(mode.starts), list,
		];
	}
	return [modeIds.get(language), (ignoresCase ? 1 : 0), language.supersetOf ? names.indexOf(language.supersetOf) : NONE];
});
function mergeSets(ids) { return ids.flatMap((id) => setList[id].map((range) => [...range])).sort((a, b) => a[0] - b[0]).reduce((out, range) => { const last = out.at(-1); if (last && range[0] <= last[1] + 1) last[1] = Math.max(last[1], range[1]); else out.push(range); return out; }, []); }

const aliases = names.flatMap((name) => { const language = hljs.getLanguage(name); return [name, ...(language.aliases ?? []).map((alias) => alias.toLowerCase())]; });
const nameTable = wordTable([...new Set(aliases)].filter((alias) => hljs.getLanguage(alias)).map((alias) => [alias, 0, names.findIndex((name) => hljs.getLanguage(name) === hljs.getLanguage(alias))]));
const symbolTable = wordTable([...new Set(symbols)].map((text) => [text, 0, 0]));
const languagesAt = words.length; words.push(...languages.flat());
const modesAt = words.length; words.push(...modeList.flat());
const rangeWords = [];
const setsAt = words.length;
for (const ranges of setList) {
	const bits = Array(8).fill(0);
	for (const [start, end] of ranges) for (let code = start; code <= Math.min(end, 127); code += 1) bits[code >> 4] |= 1 << (code & 15);
	const far = ranges.filter(([, end]) => end > 127).map(([start, end]) => [Math.max(start, 128), end]);
	words.push(...bits, rangeWords.length / 2, far.length);
	rangeWords.push(...far.flat());
}
const rangesAt = words.length; words.push(...rangeWords);

const packed = words.map((word) => {
	if (!Number.isInteger(word) || word < 0 || word > NONE) throw new Error(`${word} does not fit`);
	return String.fromCharCode(...[0, 7, 14].map((shift) => ((word >> shift) & 127) ^ 64));
}).join("");
const quoted = (text) => `"${text.replace(/["\\$\u0000-\u001f\u007f]/g, (letter) => (letter === "$" ? "$$" : letter === '"' || letter === "\\" ? `\\${letter}` : `\\u{${letter.charCodeAt(0).toString(16)}}`))}"`;
writeFileSync(join(here, "tables.blood"), `// Made by generate.mjs from highlight.js ${version}, BSD-3-Clause, Copyright (c) 2006, Ivan Sagalaev.
namespace tui_highlight

/// The theme colour or text style of each tone, by its name in the theme code of pi.
pub const TONES: [str; ${tones.length}] = [${tones.map((tone) => `"${tone}"`).join(", ")}]

priv const SYMBOLS_AT: u64 = ${symbolTable}
priv const NAMES_AT: u64 = ${nameTable}
priv const LANGUAGES_AT: u64 = ${languagesAt}
priv const MODES_AT: u64 = ${modesAt}
priv const SETS_AT: u64 = ${setsAt}
priv const RANGES_AT: u64 = ${rangesAt}
priv const TEXTS: str = ${quoted(texts.join(""))}
priv const WORDS: str = ${quoted(packed)}
`);
console.log(`${names.length} languages, ${modeList.length} modes, ${words.length} words, ${textLength} bytes of text, ${setList.length} sets`);
