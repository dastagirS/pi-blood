import { writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const LINE_WIDTH = 120;
const FORM_STEP = 64;
const LETTERS = [..."abcdefghijklmnopqrstuvwxyz"];
const target = join(dirname(fileURLToPath(import.meta.url)), "../name_order_table.blood");
const text = (code) => String.fromCodePoint(code);
const collator = (sensitivity) => new Intl.Collator("en", { sensitivity }).compare;
const base = collator("base");
const accent = collator("accent");
const full = collator("variant");

const atoms = [];
const ignored = [];
for (let code = 1; code < 0x110000; code++) {
	if ((code >= 0xd800 && code < 0xe000) || (code >= 0xac00 && code < 0xd7a4)) continue;
	const char = text(code);
	if (/[\p{Cn}\p{Co}\p{Unified_Ideograph}]/u.test(char) || char.normalize("NFKD") !== char || char.toLowerCase() !== char) continue;
	(full(char, "") === 0 ? ignored : atoms).push(code);
}
const marks = atoms.filter((code) => base(text(code), "") === 0).sort((a, b) => full(text(a), text(b)) || a - b);
const markRanks = new Map();
marks.forEach((code, index) => {
	const isSame = index > 0 && accent(text(marks[index - 1]), text(code)) === 0;
	markRanks.set(code, isSame ? markRanks.get(marks[index - 1]) : (index + 1) * 2);
});
const isPair = (code) => LETTERS.some((first) => LETTERS.some((second) => base(text(code), first + second) === 0));
const pairs = atoms.filter((code) => code > 0x7f && !markRanks.has(code) && isPair(code));
const expanded = new Set(pairs);
const primaries = atoms.filter((code) => !markRanks.has(code) && !expanded.has(code)).sort((a, b) => full(text(a), text(b)) || a - b);

const entries = [];
let primary = 0;
let first = 0;
for (const [index, code] of primaries.entries()) {
	if (index === 0 || base(text(primaries[index - 1]), text(code)) !== 0) {
		primary++;
		first = code;
	}
	let extra = 0;
	if (accent(text(first), text(code)) !== 0) extra = 2 * marks.filter((mark) => accent(text(first) + text(mark), text(code)) < 0).length + 1;
	const last = entries.at(-1);
	const isSame = last?.primary === primary && last.extra === extra;
	const form = isSame ? last.form + (full(text(last.code), text(code)) === 0 ? 0 : FORM_STEP) : 0;
	entries.push({ code, primary, extra, form });
}
for (const code of marks) entries.push({ code, primary: 0, extra: markRanks.get(code), form: 0 });
for (const code of ignored) entries.push({ code, primary: 0, extra: 0, form: 0 });
entries.sort((a, b) => a.code - b.code);

const runs = [];
for (const { code, primary: rank, extra, form } of entries) {
	const last = runs.at(-1);
	const step = last ? code - last.start : 0;
	const continues = last && step === last.count && extra === last.extra && form === last.form && (last.primary === 0 ? rank === 0 : rank === last.primary + step);
	if (continues) last.count++;
	else runs.push({ start: code, count: 1, primary: rank, extra, form });
}
const pairRows = pairs.map((code) => {
	const [one, two] = LETTERS.flatMap((left) => LETTERS.map((right) => [left, right])).find(([left, right]) => base(text(code), left + right) === 0);
	const isMarked = accent(text(code), one + two) !== 0;
	const extra = isMarked ? 2 * marks.filter((mark) => accent(one + text(mark) + two, text(code)) < 0).length + 1 : 0;
	return [code, one.codePointAt(0), two.codePointAt(0), extra];
});

const groups = new Map();
const compatible = [];
for (let code = 0x80; code < 0x110000; code++) {
	if ((code >= 0xd800 && code < 0xe000) || (code >= 0xac00 && code < 0xd7a4)) continue;
	const parts = text(code).normalize("NFKD");
	if (parts === text(code).normalize("NFD")) continue;
	compatible.push(code);
	const key = parts.toLowerCase();
	groups.set(key, [...(groups.get(key) ?? []), code]);
}
const forms = new Map();
for (const [key, codes] of groups) {
	const sorted = codes.sort((a, b) => full(text(a), text(b)) || a - b);
	let rank = full(key, text(sorted[0])) === 0 ? 0 : 1;
	for (const [index, code] of sorted.entries()) {
		if (index > 0 && full(text(sorted[index - 1]), text(code)) !== 0) rank++;
		if (rank >= FORM_STEP) throw new Error(`too many forms of ${key}`);
		forms.set(code, rank);
	}
}

function table(name, values) {
	const lines = [];
	let line = "   ";
	values.forEach((value, index) => {
		const item = ` ${value}${index === 0 ? "u32" : ""},`;
		if (line.length + item.length > LINE_WIDTH) {
			lines.push(line);
			line = "   ";
		}
		line += item;
	});
	return `priv const ${name}: [u32; ${values.length}] = [\n${[...lines, line].join("\n")}\n]\n`;
}

writeFileSync(
	target,
	[
		"namespace pi_agent_tools\n",
		table("ORDER_STARTS", runs.map((run) => run.start)),
		table("ORDER_COUNTS", runs.map((run) => run.count)),
		table("ORDER_PRIMARIES", runs.map((run) => run.primary)),
		table("ORDER_EXTRAS", runs.map((run) => run.extra)),
		table("ORDER_FORMS", runs.map((run) => run.form)),
		table("LETTER_PAIRS", pairRows.flat()),
		table("COMPATIBLE_FORMS", compatible.map((code) => forms.get(code))),
	].join("\n"),
);
console.log(`ICU ${process.versions.icu}: ${runs.length} runs, ${pairRows.length} letter pairs, ${primary} places`);
