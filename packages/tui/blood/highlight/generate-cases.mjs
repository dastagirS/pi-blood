import { writeFileSync } from "node:fs";
import { join } from "node:path";
import { files } from "../../../coding-agent/blood/suite/code-samples.mjs";
import { here, hljs, toneOf } from "./source.mjs";

const perLanguage = 2;
const piecesMax = 24;
const entities = { lt: "<", gt: ">", quot: '"', "#x27": "'", amp: "&" };
const common = [" ", "\n", "\n    ", "a", "b1", "_x", "Foo", "foo.bar", "(", ")", "{", "}", "[", "]", "<", ">", "</", '"', "'", "`", '"""', "//", "/*", "*/", "#", "--", "$", "@", ";", ":", ",", ".", "=", "->", "+", "*", "/", "\\", "&", "|", "1", "0x1F", "3.14e-2", "é", "名", "TODO:", "the", "${", "<?php", "?>", "<script>", "</script>", "<<EOF\n", "\nEOF\n", "# ", "- "];
let seed = 1;
const random = (limit) => { seed = (Math.imul(seed, 1103515245) + 12345) & 0x7fffffff; return Math.floor(seed / 65536) % limit; };

function wordsOf(language) {
	const words = new Set();
	const seen = new Set();
	for (const waiting = [language]; waiting.length > 0;) {
		const mode = waiting.pop();
		if (!mode || seen.has(mode)) continue;
		seen.add(mode);
		for (const word of Object.keys(mode.keywords ?? {}).slice(0, 100)) words.add(word);
		const begin = mode.begin instanceof RegExp ? mode.begin.source : mode.begin;
		for (const part of (begin ?? "").replace(/\\[bBsSwWdD]/g, " ").replace(/\\(.)/g, "$1").split(/[\s()|?*+^$]+/)) if (part && part.length < 20) words.add(part);
		waiting.push(...mode.contains, mode.starts);
	}
	return [...words];
}

function runsOf(code, language) {
	const open = [0];
	const runs = [];
	let end = 0;
	for (const [piece, className, entity] of hljs.highlight(code, { language, ignoreIllegals: true }).value.matchAll(/<span class="([^"]*)">|<\/span>|&(lt|gt|quot|#x27|amp);|[^<&]+/g)) {
		if (className !== undefined) { open.push((className.startsWith("hljs-") ? toneOf(className.slice(5)) : 0) || open.at(-1)); continue; }
		if (piece === "</span>") { open.pop(); continue; }
		end += Buffer.byteLength(entity ? entities[entity] : piece);
		if (runs.at(-1)?.[1] === open.at(-1)) runs.at(-1)[0] = end;
		else runs.push([end, open.at(-1)]);
	}
	return { end, runs: runs.map((run) => run.join(":")).join(" ") };
}

const samples = Object.entries({ "code.ts": "typescript", "page.html": "html", "tool.py": "python", "data.json": "json", "notes.markdown": "markdown", "style.scss": "scss", "setup.sh": "bash", "change.diff": "diff" }).map(([file, language]) => [language, files[file]]);
for (const name of hljs.listLanguages()) {
	hljs.highlight("", { language: name });
	const words = wordsOf(hljs.getLanguage(name));
	for (let count = 0; count < perLanguage; count += 1) samples.push([name, Array.from({ length: piecesMax }, () => (words.length > 0 && random(2) ? words[random(words.length)] : common[random(common.length)]) + (random(3) ? "" : " ")).join("")]);
}
const cases = samples.map(([language, code]) => ({ language, code, ...runsOf(code, language) })).filter(({ code, end }) => end === Buffer.byteLength(code));
const text = JSON.stringify(cases.map(({ language, code, runs }) => `${language}\u0001${code}\u0001${runs}`).join("\u0002")).replaceAll("\\u0001", "\\u{1}").replaceAll("\\u0002", "\\u{2}").replaceAll("$", () => "$$");
writeFileSync(join(here, "cases_tests.blood"), `namespace tui_highlight

priv const CASES: str = ${text}

test "every language is coloured as highlight.js does" {
    let count: u64 = 0
    for sample in CASES.split("\\u{2}") {
        let parts = std.text.split(sample, "\\u{1}")
        let language = find_language(parts[0]) ?? 0
        let runs = highlight(parts[1], language) ?? []
        let found = std.text.join(["\${run.end}:\${run.tone}" for run in runs], " ")
        assert "\${parts[0]}\\n\${parts[1]}\\n$found" == "\${parts[0]}\\n\${parts[1]}\\n\${parts[2]}"
        count += 1
    }
    assert count == ${cases.length}
}
`);
console.log(`${cases.length} cases`);
