import { writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const LINE_WIDTH = 120;
const target = join(dirname(fileURLToPath(import.meta.url)), "../unicode_table.blood");
const text = (code) => String.fromCodePoint(code);

const sources = [];
const ends = [];
const parts = [];
const pairs = [];
for (let code = 0x80; code < 0x110000; code++) {
	if ((code >= 0xd800 && code < 0xe000) || (code >= 0xac00 && code < 0xd7a4)) continue;
	const canonical = text(code).normalize("NFD");
	const compatible = text(code).normalize("NFKD");
	if (compatible !== canonical) {
		sources.push(code);
		parts.push(...[...compatible].map((part) => part.codePointAt(0)));
		ends.push(parts.length);
	}
	if (canonical === text(code) || canonical.normalize("NFC") !== text(code)) continue;
	const points = [...canonical];
	const first = [...points.slice(0, -1).join("").normalize("NFC")];
	if (first.length !== 1) throw new Error(`no pair for U+${code.toString(16)}`);
	pairs.push([first[0].codePointAt(0), points.at(-1).codePointAt(0), code]);
}
pairs.sort((a, b) => a[0] - b[0] || a[1] - b[1]);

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
		table("COMPATIBLE_SOURCES", sources),
		table("COMPATIBLE_ENDS", ends),
		table("COMPATIBLE_PARTS", parts),
		table("PAIR_FIRSTS", pairs.map((pair) => pair[0])),
		table("PAIR_SECONDS", pairs.map((pair) => pair[1])),
		table("PAIR_RESULTS", pairs.map((pair) => pair[2])),
	].join("\n"),
);
console.log(`Unicode ${process.versions.unicode}: ${sources.length} compatible decompositions, ${pairs.length} pairs`);
