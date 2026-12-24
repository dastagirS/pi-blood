import { writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { ModelsJsonSchemas } from "../../src/core/model-config.ts";

const sharedMinimum = 90;
const textNotes = ["description", "default"];
const mapKeywords = ["properties", "patternProperties"];

function withoutNotes(schema) {
	if (Array.isArray(schema)) return schema.map(withoutNotes);
	if (typeof schema !== "object" || schema === null) return schema;
	return Object.fromEntries(
		Object.entries(schema)
			.filter(([key]) => !textNotes.includes(key) && key !== "additionalProperties")
			.map(([key, value]) => [
				key,
				mapKeywords.includes(key)
					? Object.fromEntries(Object.entries(value).map(([name, entry]) => [name, withoutNotes(entry)]))
					: withoutNotes(value),
			]),
	);
}

function childSchemas(schema) {
	return [
		...mapKeywords.flatMap((key) => Object.entries(schema[key] ?? {}).map(([name, entry]) => [schema[key], name, entry])),
		...["items", "contains"].flatMap((key) => (schema[key] ? [[schema, key, schema[key]]] : [])),
		...(schema.anyOf ?? []).map((entry, index) => [schema.anyOf, index, entry]),
	];
}

const provider = withoutNotes(ModelsJsonSchemas.provider);
provider.properties.models.items = {};
const roots = {
	file: {
		type: "object",
		required: ["providers"],
		properties: {
			$schema: { type: "string" },
			providers: { type: "object", patternProperties: { "^.*$": provider } },
		},
	},
	chat: withoutNotes(ModelsJsonSchemas.models.chat),
	image: withoutNotes(ModelsJsonSchemas.models.image),
	classifier: withoutNotes(ModelsJsonSchemas.models.classifier),
};

const uses = new Map();
const pending = Object.values(roots);
while (pending.length > 0) {
	for (const [, , entry] of childSchemas(pending.pop())) {
		const text = JSON.stringify(entry);
		if (text.length >= sharedMinimum) uses.set(text, (uses.get(text) ?? 0) + 1);
		pending.push(entry);
	}
}
const names = new Map();
const definitions = {};
const queue = Object.values(roots);
while (queue.length > 0) {
	for (const [owner, key, entry] of childSchemas(queue.shift())) {
		const text = JSON.stringify(entry);
		if ((uses.get(text) ?? 0) < 2) {
			queue.push(entry);
			continue;
		}
		if (!names.has(text)) {
			names.set(text, `shared${names.size}`);
			definitions[names.get(text)] = entry;
			queue.push(entry);
		}
		owner[key] = { $ref: names.get(text) };
	}
}

const rows = Object.entries({ ...roots, ...definitions }).map(([name, schema]) => `"${name}":${JSON.stringify(schema)}`);
const outputPath = join(dirname(fileURLToPath(import.meta.url)), "models_schema_data.blood");
writeFileSync(
	outputPath,
	`namespace pi_provider\n\npriv const MODELS_SCHEMA: str = r#"{\n${rows.join(",\n")}\n}"#\n`,
	"utf8",
);
console.log(`wrote ${rows.length} schemas to ${outputPath}`);
