import { readFileSync, writeFileSync } from "node:fs";

const names = ["host", "modules", "providers", "screens", "wire"];
const parts = names.map((name) => {
	const text = readFileSync(new URL(`./${name}.mjs`, import.meta.url), "utf8");
	if (text.includes('"##')) throw new Error(`${name}.mjs contains the end mark of a raw string`);
	return `priv const ${name.toUpperCase()}_SCRIPT: str = r##"${text}"##\n`;
});
writeFileSync(new URL("../scripts.blood", import.meta.url), `namespace pi_node_extensions\n\n${parts.join("\n")}`);
