import { spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, realpathSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir, userInfo } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

const [probe, countText = "4000", seedText = "1"] = process.argv.slice(2);
if (!probe) throw new Error("usage: compare_places.mjs <search probe> [count] [seed]");
const count = Number(countText);
const source = resolve(dirname(fileURLToPath(import.meta.url)), "../../../src/core/tools/path-utils.ts");
if (`${realpathSync(tmpdir())}/`.startsWith(`${realpathSync(userInfo().homedir)}/`)) throw new Error("TMPDIR must lie outside the home folder");
const scratch = realpathSync(mkdtempSync(join(tmpdir(), "pi-places-")));
process.on("exit", () => rmSync(scratch, { recursive: true, force: true }));
const home = join(scratch, "h'ome é");
process.env.HOME = home;
mkdirSync(home);
const pi = await import(pathToFileURL(source).href);

let state = Number(seedText) >>> 0;
function below(limit) {
	state = (Math.imul(state, 1664525) + 1013904223) >>> 0;
	return Math.floor((state / 2 ** 32) * limit);
}
const pick = (items) => items[below(items.length)];
const SPACES = ["\u00a0", "\u2000", "\u2003", "\u200a", "\u202f", "\u205f", "\u3000", "\u200b", "\u1680", " "];
const PIECES = [
	"a", "B", "x.txt", " AM.", " pm.", " Am.png", " PM", "'", "\u2019", "\u00e9", "e\u0301", "\uac01", "\u1e69", "a\u0301\u0323",
	"\u0344", "\u2126", "\ufb1d", "\u{1d15e}", "\u{2f800}", "@", "~", "-", "%20", "%", "\\", ".", "..", "#", "?", "*", "[1]", "\u6f22", "\u{1f600}", ...SPACES,
];
const URL_PIECES = [...PIECES, "%C3%A9", "%E2%80%AF", "%2F", "%2e", "%2E%2e", "%zz", "%ff", "|", "C:", "C|", "&", "+", ";", "\t", "\"", "<", "`", "^", "{"];
const name = (pieces) => Array.from({ length: 1 + below(4) }, () => pick(pieces)).join("");
function given() {
	const depth = 1 + below(3);
	const parts = Array.from({ length: depth }, () => name(PIECES));
	switch (below(8)) {
		case 0: return `~/${parts.join("/")}`;
		case 1: return `/${parts.join(pick(["/", "//"]))}`;
		case 2: return `${parts.join("/")}/`;
		case 3: return pick(["~", "", ".", "..", "@x/y", "~x", "/"]);
		case 4: return `file://${pick(["", "", "", "", "localhost", "LOCALHOST", "host", "C:", "a b"])}/${Array.from({ length: depth }, () => name(URL_PIECES)).join("/")}`;
		default: return parts.join("/");
	}
}

function expectedCandidates(path, cwd) {
	try {
		const candidates = pi.readCandidates(path, cwd);
		return { spellings: candidates.map((c) => c.spelling), places: candidates.map((c) => c.absolutePath), candidates };
	} catch (error) {
		return { error: error.message };
	}
}
async function expected(path, cwd, probeEntry) {
	const { candidates, ...lists } = expectedCandidates(path, cwd);
	if (!candidates) return lists;
	const lookup = await pi.findExisting(candidates, probeEntry);
	const answer = { ...lists, kind: lookup.kind, found: lookup.candidate.absolutePath };
	if (lookup.kind === "failed") answer.error = pi.lookupFailure(lookup.candidate, lookup.error).message;
	return answer;
}

const cwd = join(scratch, "w'ork é AM.d");
mkdirSync(cwd);
writeFileSync(join(cwd, "plain"), "x");
const questions = [];
const answers = [];
const kinds = {};
for (let index = 0; index < count; index++) {
	const path = index % 40 === 0 ? `plain/${name(PIECES)}'` : given();
	const places = expectedCandidates(path, cwd).places ?? [];
	const inside = places.filter((place) => place.startsWith(`${scratch}/`) && !place.includes("\0"));
	const wanted = inside.length > 0 && below(4) > 0 ? pick(inside) : undefined;
	const inMemory = index % 2 === 0 && !(wanted ?? "").includes("\\");
	if (inMemory) {
		const files = [wanted ?? join(cwd, "plain")];
		if (files[0] === cwd || files[0] === home) files[0] = join(cwd, "plain");
		const known = new Set();
		for (let at = files[0]; at !== "/"; at = dirname(at)) known.add(at);
		questions.push({ path, cwd, home, files });
		answers.push(await expected(path, cwd, (place) => {
			if (known.has(place) || place === "/") return "entry";
			const isBelowFile = place.startsWith(`${files[0]}/`);
			throw Object.assign(new Error(isBelowFile ? `ENOTDIR: not a directory, lstat '${place}'` : "missing"), { code: isBelowFile ? "ENOTDIR" : "ENOENT" });
		}));
		continue;
	}
	const folder = join(cwd, `d${index}`);
	mkdirSync(folder);
	const target = (expectedCandidates(path, folder).places ?? []).filter((place) => place.startsWith(`${folder}/`));
	if (target.length > 0 && below(4) > 0) {
		const place = pick(target);
		mkdirSync(dirname(place), { recursive: true });
		try {
			if (below(5) === 0) symlinkSync("missing", place);
			else writeFileSync(place, "x");
		} catch (error) {
			if (!["EISDIR", "EEXIST", "EILSEQ"].includes(error.code)) throw error;
		}
	}
	questions.push({ path, cwd: folder, home, files: [] });
	answers.push(await expected(path, folder, pi.localEntry));
}

const run = spawnSync(probe, { input: questions.map((question) => JSON.stringify(question)).join("\n"), encoding: "utf8", maxBuffer: 1 << 28 });
if (run.status !== 0) throw new Error(`probe exited with ${run.status}: ${run.stderr}`);
const lines = run.stdout.trimEnd().split("\n");
if (lines.length !== count) throw new Error(`expected ${count} answers, got ${lines.length}`);
let differences = 0;
lines.forEach((line, index) => {
	const actual = JSON.parse(line);
	const wanted = { spellings: [], places: [], kind: "", found: "", error: "", ...answers[index] };
	const kind = `${questions[index].files.length > 0 ? "memory" : "disk"} ${wanted.kind || "refused"}`;
	kinds[kind] = (kinds[kind] ?? 0) + 1;
	const isEqual = Object.keys(wanted).every((key) => JSON.stringify(wanted[key]) === JSON.stringify(actual[key]));
	if (isEqual) return;
	differences++;
	if (differences <= 12) console.log(JSON.stringify({ path: questions[index].path, wanted, actual }, null, 1));
});
console.log(`${count} lookups, ${differences} differences`, kinds);
process.exitCode = differences > 0 ? 1 : 0;
