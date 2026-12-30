import { writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const CLASS_MARKS = [
	[1, 0x334], [6, 0x16ff0], [7, 0x93c], [8, 0x3099], [9, 0x94d], [10, 0x5b0], [11, 0x5b1], [12, 0x5b2],
	[13, 0x5b3], [14, 0x5b4], [15, 0x5b5], [16, 0x5b6], [17, 0x5b7], [18, 0x5b8], [19, 0x5b9], [20, 0x5bb],
	[21, 0x5bc], [22, 0x5bd], [23, 0x5bf], [24, 0x5c1], [25, 0x5c2], [26, 0xfb1e], [27, 0x64b], [28, 0x64c],
	[29, 0x64d], [30, 0x618], [31, 0x619], [32, 0x61a], [33, 0x651], [34, 0x652], [35, 0x670], [36, 0x711],
	[84, 0xc55], [91, 0xc56], [103, 0xe38], [107, 0xe48], [118, 0xeb8], [122, 0xec8], [129, 0xf71], [130, 0xf72],
	[132, 0xf74], [202, 0x321], [214, 0x1dce], [216, 0x31b], [218, 0x1dfa], [220, 0x316], [222, 0x59a],
	[224, 0x302e], [226, 0x1d16d], [228, 0x5ae], [230, 0x300], [232, 0x315], [233, 0x35c], [234, 0x35d],
	[240, 0x345],
];
const LINE_WIDTH = 120;
const target = join(dirname(fileURLToPath(import.meta.url)), "../places_unicode_table.blood");
const text = (code) => String.fromCodePoint(code);
const isStable = (value) => value.normalize("NFD") === value;

const sources = [];
const ends = [];
const parts = [];
const marks = [];
for (let code = 0x80; code < 0x110000; code++) {
	if ((code >= 0xd800 && code < 0xe000) || (code >= 0xac00 && code < 0xd7a4)) continue;
	if (!isStable(text(code))) {
		sources.push(code);
		parts.push(...[...text(code).normalize("NFD")].map((part) => part.codePointAt(0)));
		ends.push(parts.length);
		continue;
	}
	const fits = CLASS_MARKS.filter(([, mark]) => isStable(text(code) + text(mark)) && isStable(text(mark) + text(code)));
	if (fits.length === CLASS_MARKS.length) continue;
	if (fits.length !== 1) throw new Error(`no single combining class for U+${code.toString(16)}`);
	const last = marks.at(-1);
	if (last && last.end + 1 === code && last.value === fits[0][0]) last.end = code;
	else marks.push({ start: code, end: code, value: fits[0][0] });
}

function table(name, type, values) {
	const lines = [];
	let line = "   ";
	values.forEach((value, index) => {
		const item = ` ${value}${index === 0 ? type : ""},`;
		if (line.length + item.length > LINE_WIDTH) {
			lines.push(line);
			line = "   ";
		}
		line += item;
	});
	return `priv const ${name}: [${type}; ${values.length}] = [\n${[...lines, line].join("\n")}\n]\n`;
}

writeFileSync(
	target,
	[
		"namespace pi_agent_search\n",
		table("DECOMPOSED_SOURCES", "u32", sources),
		table("DECOMPOSED_ENDS", "u32", ends),
		table("DECOMPOSED_PARTS", "u32", parts),
		table("MARK_STARTS", "u32", marks.map((mark) => mark.start)),
		table("MARK_ENDS", "u32", marks.map((mark) => mark.end)),
		table("MARK_CLASSES", "u8", marks.map((mark) => mark.value)),
	].join("\n"),
);
console.log(`Unicode ${process.versions.unicode}: ${sources.length} decompositions, ${marks.length} mark ranges`);
