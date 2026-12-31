import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";

const shownMax = 10;
const textMax = 160;
const partsMax = 200_000;

export function parts(value) {
	const found = new Map();
	const waiting = [["", value]];
	while (waiting.length > 0 && found.size < partsMax) {
		const [path, item] = waiting.pop();
		if (typeof item !== "object" || item === null) { found.set(path, item); continue; }
		const entries = Object.entries(item);
		if (entries.length === 0) found.set(path, Array.isArray(item) ? "[]" : "{}");
		for (const [name, inner] of entries.reverse()) waiting.push([path ? `${path}.${name}` : name, inner]);
	}
	return found;
}

const short = (value) => {
	const text = value === undefined ? "nothing" : JSON.stringify(value);
	return text.length > textMax ? `${text.slice(0, textMax)}...` : text;
};

function differences(wanted, found) {
	const [left, right] = [parts(wanted), parts(found)];
	return [...new Set([...left.keys(), ...right.keys()])].filter((path) => left.get(path) !== right.get(path)).map((path) => {
		const [first, second] = [left.get(path), right.get(path)];
		if (typeof first !== "string" || typeof second !== "string" || Math.max(first.length, second.length) <= textMax) return `${path || "value"}: ${short(first)} -> ${short(second)}`;
		let at = 0;
		while (first[at] === second[at]) at += 1;
		const from = Math.max(0, at - 40);
		return `${path || "value"} from ${from}: ${short(first.slice(from))} -> ${short(second.slice(from))}`;
	});
}

function rowDifferences(wanted, found) {
	const best = Array.from({ length: wanted.length + 1 }, () => new Array(found.length + 1).fill(0));
	for (let left = wanted.length - 1; left >= 0; left -= 1) for (let right = found.length - 1; right >= 0; right -= 1) best[left][right] = wanted[left] === found[right] ? best[left + 1][right + 1] + 1 : Math.max(best[left + 1][right], best[left][right + 1]);
	const out = [];
	let [left, right] = [0, 0];
	while (left < wanted.length || right < found.length) {
		if (left < wanted.length && right < found.length && wanted[left] === found[right]) { left += 1; right += 1; }
		else if (right >= found.length || (left < wanted.length && best[left + 1][right] >= best[left][right + 1])) { out.push(`row ${left} -|${wanted[left].slice(0, textMax)}`); left += 1; }
		else { out.push(`row ${right} +|${found[right].slice(0, textMax)}`); right += 1; }
	}
	return out;
}

export function shownDifferences(wanted, found) {
	const isScreen = wanted?.rows && found?.rows && JSON.stringify(wanted.rows) !== JSON.stringify(found.rows);
	const all = isScreen ? rowDifferences(wanted.rows, found.rows) : differences(wanted, found);
	return [...all.slice(0, shownMax), ...(all.length > shownMax ? [`and ${all.length - shownMax} more`] : [])];
}

export class Results {
	constructor(folder, file) {
		this.savedPath = join(folder, "saved", `${file}.json`);
		this.acceptedPath = join(folder, "accepted", `${file}.json`);
		this.saved = existsSync(this.savedPath) ? JSON.parse(readFileSync(this.savedPath, "utf8")) : { pi: null, results: {} };
		this.accepted = existsSync(this.acceptedPath) ? JSON.parse(readFileSync(this.acceptedPath, "utf8")) : {};
	}

	writeSaved() { write(this.savedPath, { pi: this.saved.pi, results: sorted(this.saved.results) }); }
	writeAccepted() { write(this.acceptedPath, sorted(this.accepted)); }
}

const sorted = (values) => Object.fromEntries(Object.entries(values).sort(([first], [second]) => (first < second ? -1 : 1)));

function write(path, value) {
	mkdirSync(dirname(path), { recursive: true });
	writeFileSync(path, `${JSON.stringify(value, null, "\t")}\n`);
}
