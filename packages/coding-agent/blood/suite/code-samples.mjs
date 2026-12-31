export const typescript = Array.from({ length: 14 }, (_, index) => `/** Adds ${index}. TODO: test */\nexport async function add${index}<T>(value: T, count = 0x${index}f): Promise<string> {\n\tconst text = \`sum \${value} of "${index}"\`; // done\n\treturn /a[b/]+/gi.test(text) ? text : null;\n}`).join("\n");
export const files = {
	"code.ts": typescript,
	"page.html": `<!-- page -->\n<div class="a" id=b>text &amp; <b>bold</b></div>\n<style>\n.a:hover { color: #fff; margin: 0 10px }\n</style>\n<script>\nconst list = [1, true, "x"];\n</script>\n`,
	"tool.py": `@decorator\nclass Tool(Base):\n\t"""Doc."""\n\tdef run(self, *names: str) -> int:\n\t\treturn len(names) + 3.5e2 if names is not None else 0  # NOTE: count\n`,
	"run.fish": `set name value\necho "$name"\n\n`,
	"data.json": `{ "name": "x", "list": [1, -2.5, null, true] }\n`,
	"notes.markdown": `# Title\n\n- **bold** and *soft* [link](https://a.b)\n\n\`\`\`js\nlet a = 1;\n\`\`\`\n`,
	"style.scss": `$width: 10px;\n.a { &:hover { width: $width * 2; } @include mixin(1); }\n`,
	"setup.sh": `#!/bin/bash\nset -e\nfor file in *.txt; do\n  echo "\${file%.txt} $((1 + 2))" | grep -v 'x' # list\ndone\n`,
	"change.diff": `--- a/x\n+++ b/x\n@@ -1 +1 @@\n-old\n+new\n`,
};
export const replies = Object.entries({ python: files["tool.py"], html: files["page.html"], JSON: files["data.json"], diff: files["change.diff"], bash: files["setup.sh"], "": "no language\n", unknown: "let a = 1;\n", "ts title=x": "let a = 1;\n" }).map(([language, code]) => `\`\`\`${language}\n${code}\`\`\``).join("\n\n");
