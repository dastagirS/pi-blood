const LAST = 0x10ffff;
const REPEATS_MAX = 64;
export const NONE = 0xfffffff;
const ops = { match: 0, char: 1, set: 2, jump: 3, split: 4, splitLazy: 5, save: 6, lineStart: 7, lineEnd: 8, wordEdge: 9, noWordEdge: 10, back: 11, look: 12, lookNot: 13, lookEnd: 14, repeat: 15, repeatLazy: 16, mark: 17, progress: 18, clear: 19, peek: 20 };

function normal(ranges) {
	const sorted = [...ranges].sort((a, b) => a[0] - b[0]);
	const out = [];
	for (const [start, end] of sorted) {
		const last = out.at(-1);
		if (last && start <= last[1] + 1) last[1] = Math.max(last[1], end);
		else out.push([start, end]);
	}
	return out;
}
function inverted(ranges) {
	const out = [];
	let next = 0;
	for (const [start, end] of normal(ranges)) {
		if (start > next) out.push([next, start - 1]);
		next = end + 1;
	}
	if (next <= LAST) out.push([next, LAST]);
	return out;
}
const digit = [[48, 57]];
const word = [[48, 57], [65, 90], [95, 95], [97, 122]];
const space = normal([[9, 13], [32, 32], [0xa0, 0xa0], [0x1680, 0x1680], [0x2000, 0x200a], [0x2028, 0x2029], [0x202f, 0x202f], [0x205f, 0x205f], [0x3000, 0x3000], [0xfeff, 0xfeff]]);
const lines = [[10, 10], [13, 13], [0x2028, 0x2029]];
const classes = { d: digit, D: inverted(digit), w: word, W: inverted(word), s: space, S: inverted(space) };
const controls = { n: 10, r: 13, t: 9, v: 11, f: 12, 0: 0 };

const canonical = (code) => {
	const upper = String.fromCharCode(code).toUpperCase();
	if (upper.length !== 1) return code;
	const other = upper.charCodeAt(0);
	return code >= 128 && other < 128 ? code : other;
};
const families = new Map();
for (let code = 0; code < 0x10000; code += 1) {
	const upper = canonical(code);
	if (!families.has(upper)) families.set(upper, []);
	families.get(upper).push(code);
}
function anyCase(ranges) {
	const out = [...ranges];
	for (const [start, end] of ranges) for (let code = start; code <= Math.min(end, 0xffff); code += 1) for (const other of families.get(canonical(code))) if (other !== code) out.push([other, other]);
	return normal(out);
}

function parse(source, ignoresCase) {
	let at = 0;
	let groups = 0;
	const beyond = (ranges) => (ranges.some(([start, end]) => start <= 0xd800 && end >= 0xdfff && end < LAST) ? normal([...ranges, [0x10000, LAST]]) : ranges);
	const set = (ranges) => ({ kind: "set", ranges: beyond(ignoresCase ? anyCase(normal(ranges)) : normal(ranges)) });
	const fail = (reason) => { throw new Error(`${reason} at ${at} in ${source}`); };
	const total = [...source.matchAll(/\\.|\[(?:\\.|[^\]\\])*\]|(\((?!\?))/gs)].filter((found) => found[1]).length;
	function escape(inClass) {
		const letter = source[at++];
		if (letter === undefined) fail("ends with a backslash");
		if (classes[letter]) return classes[letter];
		if (letter === "x" && /^[0-9a-fA-F]{2}/.test(source.slice(at))) { at += 2; return Number.parseInt(source.slice(at - 2, at), 16); }
		if (letter === "u" && /^[0-9a-fA-F]{4}/.test(source.slice(at))) { at += 4; return Number.parseInt(source.slice(at - 4, at), 16); }
		if (letter === "c") fail("control escape");
		if (inClass && letter === "b") return 8;
		if (/[1-9]/.test(letter)) fail("octal escape");
		return controls[letter] ?? letter.codePointAt(0);
	}
	function inClass() {
		const isNot = source[at] === "^";
		if (isNot) at += 1;
		const ranges = [];
		const item = () => (source[at] === "\\" ? (at += 1, escape(true)) : source.charCodeAt(at++));
		while (source[at] !== "]") {
			if (at >= source.length) fail("open class");
			const first = item();
			if (source[at] === "-" && source[at + 1] !== "]") {
				const place = at;
				at += 1;
				const last = item();
				if (typeof first === "number" && typeof last === "number") { ranges.push([first, last]); continue; }
				at = place + 1;
				ranges.push(...(typeof first === "number" ? [[first, first]] : first), [45, 45]);
				continue;
			}
			ranges.push(...(typeof first === "number" ? [[first, first]] : first));
		}
		at += 1;
		const found = set(ranges);
		return isNot ? { kind: "set", ranges: inverted(found.ranges) } : found;
	}
	function atom() {
		const letter = source[at++];
		if (letter === ".") return { kind: "set", ranges: inverted(lines) };
		if (letter === "^") return { kind: "lineStart" };
		if (letter === "$") return { kind: "lineEnd" };
		if (letter === "[") return inClass();
		if (letter === "(") {
			if (source.startsWith("?:", at)) { at += 2; return closed(choice()); }
			if (source.startsWith("?=", at)) { at += 2; return { kind: "look", inner: closed(choice()) }; }
			if (source.startsWith("?!", at)) { at += 2; return { kind: "lookNot", inner: closed(choice()) }; }
			if (source[at] === "?") fail("unknown group");
			groups += 1;
			const index = groups;
			return { kind: "group", index, inner: closed(choice()) };
		}
		if (letter === "\\") {
			if (source[at] === "b") { at += 1; return { kind: "wordEdge" }; }
			if (source[at] === "B") { at += 1; return { kind: "noWordEdge" }; }
			const back = /^[1-9]\d*/.exec(source.slice(at));
			if (back && Number(back[0]) <= total) { at += back[0].length; return { kind: "back", index: Number(back[0]) }; }
			const found = escape(false);
			return set(typeof found === "number" ? [[found, found]] : found);
		}
		if (letter === "*" || letter === "+" || letter === "?") fail("nothing to repeat");
		const code = letter.charCodeAt(0);
		return set([[code, code]]);
	}
	function closed(inner) { if (source[at++] !== ")") fail("open group"); return inner; }
	function sequence() {
		const items = [];
		while (at < source.length && source[at] !== "|" && source[at] !== ")") {
			const before = groups;
			let item = atom();
			const counted = /^\{(\d+)(,?)(\d*)\}/.exec(source.slice(at));
			const range = source[at] === "*" ? [0, Infinity] : source[at] === "+" ? [1, Infinity] : source[at] === "?" ? [0, 1] : counted ? [Number(counted[1]), counted[2] ? (counted[3] ? Number(counted[3]) : Infinity) : Number(counted[1])] : null;
			if (range) {
				at += counted ? counted[0].length : 1;
				const isLazy = source[at] === "?";
				if (isLazy) at += 1;
				item = { kind: "repeat", inner: item, min: range[0], max: range[1], isLazy, groups: [before + 1, groups] };
			}
			items.push(item);
		}
		return items.length === 1 ? items[0] : { kind: "sequence", items };
	}
	function choice() {
		const items = [sequence()];
		while (source[at] === "|") { at += 1; items.push(sequence()); }
		return items.length === 1 ? items[0] : { kind: "choice", items };
	}
	const tree = choice();
	if (at !== source.length) fail("unread rest");
	return { tree, groups };
}

const zeroWidth = new Set(["lineStart", "lineEnd", "wordEdge", "noWordEdge", "look", "lookNot"]);
function canBeEmpty(node) {
	switch (node.kind) {
		case "set": return false;
		case "back": return true;
		case "group": return canBeEmpty(node.inner);
		case "repeat": return node.min === 0 || canBeEmpty(node.inner);
		case "sequence": return node.items.every(canBeEmpty);
		case "choice": return node.items.some(canBeEmpty);
		default: return zeroWidth.has(node.kind);
	}
}

function firstOf(node, rest = null) {
	const either = (a, b) => (a && b ? { ranges: normal([...a.ranges, ...b.ranges]), atEnd: a.atEnd || b.atEnd } : null);
	switch (node.kind) {
		case "set": return { ranges: node.ranges, atEnd: false };
		case "lineEnd": return { ranges: lines, atEnd: true };
		case "look": return firstOf(node.inner) ?? rest;
		case "lineStart": case "wordEdge": case "noWordEdge": case "lookNot": return rest;
		case "back": return null;
		case "group": return firstOf(node.inner, rest);
		case "choice": return node.items.map((item) => firstOf(item, rest)).reduce(either);
		case "repeat": { const inner = firstOf(node.inner, rest); return node.min === 0 || canBeEmpty(node.inner) ? either(inner, rest) : inner; }
		case "sequence": if (node.items.map((item) => item.kind).join() === "wordEdge,noWordEdge") return { ranges: [], atEnd: false }; return node.items.reduceRight((after, item) => firstOf(item, after), rest);
		default: throw new Error(node.kind);
	}
}

export function compile(source, ignoresCase, keepsFirstGroup, setOf) {
	const { tree, groups } = parse(source, ignoresCase);
	const used = new Set(keepsFirstGroup ? [1] : []);
	for (const waiting = [tree]; waiting.length > 0;) {
		const node = waiting.pop();
		if (node.kind === "back") used.add(node.index);
		if (node.inner) waiting.push(node.inner);
		if (node.items) waiting.push(...node.items);
	}
	const slots = new Map([...used].filter((index) => index <= groups).sort((a, b) => a - b).map((index, place) => [index, place * 2]));
	let slotCount = slots.size * 2;
	const code = [];
	const put = (op, value = 0) => { code.push(op | (value << 5)); return code.length - 1; };
	const aim = (place) => { code[place] = (code[place] & 31) | (code.length << 5); };
	const peek = (node) => { const first = firstOf(node); if (!first || first.atEnd) return null; put(ops.peek, setOf(first.ranges)); return code.push(0) - 1; };
	const land = (place) => { if (place !== null) code[place] = code.length; };
	function emit(node) {
		switch (node.kind) {
			case "set": if (node.ranges.length === 1 && node.ranges[0][0] === node.ranges[0][1]) put(ops.char, node.ranges[0][0]); else put(ops.set, setOf(node.ranges)); break;
			case "sequence": node.items.forEach(emit); break;
			case "choice": {
				const ends = [];
				node.items.forEach((item, index) => {
					if (index === node.items.length - 1) { emit(item); return; }
					const skip = peek(item);
					const split = put(ops.split);
					emit(item);
					ends.push(put(ops.jump));
					aim(split);
					land(skip);
				});
				ends.forEach(aim);
				break;
			}
			case "group": {
				const slot = slots.get(node.index);
				if (slot === undefined) { emit(node.inner); break; }
				put(ops.save, slot); emit(node.inner); put(ops.save, slot + 1);
				break;
			}
			case "look": case "lookNot": { const look = put(ops[node.kind]); emit(node.inner); put(ops.lookEnd); aim(look); break; }
			case "back": put(ops.back, slots.get(node.index) | (ignoresCase ? 0x8000 : 0)); break;
			case "repeat": emitRepeat(node); break;
			default: put(ops[node.kind]);
		}
	}
	function emitRepeat({ inner, min, max, isLazy, groups: [from, to] }) {
		if (inner.kind === "set") { put(isLazy ? ops.repeatLazy : ops.repeat, setOf(inner.ranges)); code.push(min, max === Infinity ? NONE : max); return; }
		const inside = [...slots].filter(([index]) => index >= from && index <= to).map(([, slot]) => slot);
		const clear = () => { if (inside.length > 0) { put(ops.clear, inside[0]); code.push(inside.at(-1) + 2); } };
		if (min > REPEATS_MAX || (max !== Infinity && max > REPEATS_MAX)) throw new Error(`too many repeats in ${source}`);
		for (let count = 0; count < min; count += 1) { clear(); emit(inner); }
		const canStay = canBeEmpty(inner);
		if (max === Infinity) {
			const loop = code.length;
			const skip = isLazy ? null : peek(inner);
			const split = put(isLazy ? ops.splitLazy : ops.split);
			const mark = canStay ? slotCount++ : 0;
			if (canStay) put(ops.mark, mark);
			clear(); emit(inner);
			if (canStay) put(ops.progress, mark);
			put(ops.jump, loop);
			aim(split); land(skip);
			return;
		}
		const ends = [];
		for (let count = min; count < max; count += 1) {
			const skip = isLazy ? null : peek(inner);
			ends.push([put(isLazy ? ops.splitLazy : ops.split), skip]);
			const mark = canStay ? slotCount++ : 0;
			if (canStay) put(ops.mark, mark);
			clear(); emit(inner);
			if (canStay) put(ops.progress, mark);
		}
		for (const [split, skip] of ends) { aim(split); land(skip); }
	}
	emit(tree);
	put(ops.match);
	return { code, slotCount, first: firstOf(tree), firstSlot: slots.get(1) ?? 0xfff };
}
