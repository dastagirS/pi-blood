import { readFileSync } from "node:fs";
import { createRequire } from "node:module";
import { join } from "node:path";

export const here = import.meta.dirname;
const root = join(here, "../../../..");
export const load = createRequire(join(root, "packages/coding-agent/package.json"));
export const hljs = load("highlight.js/lib/core.js");
const source = readFileSync(join(root, "packages/coding-agent/src/utils/syntax-highlight.ts"), "utf8");
const early = /const eagerLanguages = \{([^}]*)\}/.exec(source)[1].match(/\w+/g);
for (const name of early) hljs.registerLanguage(name, load(`highlight.js/lib/languages/${name}.js`));
load("highlight.js/lib/index.js");

const themeSource = readFileSync(join(root, "packages/coding-agent/src/modes/interactive/theme/theme.ts"), "utf8");
const themeBody = /function buildCliHighlightTheme[^{]*\{\s*return \{([\s\S]*?)\n\t\};/.exec(themeSource)[1];
export const tones = ["none"];
const toneOfScope = new Map();
for (const [, scope, call] of themeBody.matchAll(/(\w+): \(s: string\) => t\.([^\n]*)\(?.*s\),/g)) {
	const tone = /fg\("(\w+)"/.exec(call)?.[1] ?? /^\w+/.exec(call)[0];
	if (scope === "default") continue;
	if (!tones.includes(tone)) tones.push(tone);
	toneOfScope.set(scope, tones.indexOf(tone));
}
export const toneOf = (name) => {
	const scope = name.split(/\s+/)[0];
	return toneOfScope.get(scope) ?? toneOfScope.get(scope.split(".")[0]) ?? toneOfScope.get(scope.split("-")[0]) ?? 0;
};
export const { version } = load("highlight.js/package.json");
