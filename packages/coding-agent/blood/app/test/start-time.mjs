import { mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { loadavg, tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { Screen } from "../../screen-bench/screen.mjs";

const [before, after, modules] = process.argv.slice(2, 5).map((path) => resolve(path));
if (!modules) throw new Error("usage: node start-time.mjs <app before> <app after> <folder with node_modules> [pairs]");
const PAIR_COUNT = Number(process.argv[5] ?? 30);
const root = realpathSync(mkdtempSync(join(tmpdir(), "start-")));
const models = Array.from({ length: 200 }, (_, index) => ({ id: `model-${index}`, reasoning: true }));
const provider = { baseUrl: "http://127.0.0.1:9/v1", api: "openai-completions", apiKey: "k", models };
const setups = {
	"empty agent folder": {},
	"200 models, settings, 20 skills": {
		"agent/models.json": JSON.stringify({ providers: { mock: provider } }),
		"agent/settings.json": JSON.stringify({ defaultProvider: "mock", defaultModel: "model-7", theme: "dark" }),
		...Object.fromEntries(Array.from({ length: 20 }, (_, index) => [`agent/skills/skill-${index}/SKILL.md`, `---\nname: skill-${index}\ndescription: A skill\n---\nText\n`])),
	},
};

const median = (values) => {
	const sorted = [...values].sort((a, b) => a - b);
	const middle = Math.floor(sorted.length / 2);
	return sorted.length % 2 ? sorted[middle] : (sorted[middle - 1] + sorted[middle]) / 2;
};

let count = 0;
async function firstScreenMs(command, files) {
	const folder = join(root, `run-${count += 1}`);
	for (const name of ["home", "agent", "work", "tmp"]) mkdirSync(join(folder, name), { recursive: true });
	for (const [name, text] of Object.entries(files)) {
		mkdirSync(dirname(join(folder, name)), { recursive: true });
		writeFileSync(join(folder, name), text);
	}
	const env = { HOME: join(folder, "home"), PATH: process.env.PATH, TMPDIR: join(folder, "tmp"), TERM: "xterm-256color", LANG: "en_US.UTF-8", PI_CODING_AGENT_DIR: join(folder, "agent"), PI_OFFLINE: "1", PI_CLAUDE_CLI_COMMAND: "/nonexistent/claude" };
	const screen = new Screen(modules, { command: [command], cwd: join(folder, "work"), root: folder, cols: 110, rows: 40, env });
	try {
		return await screen.first;
	} finally {
		await screen.close();
		rmSync(folder, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
	}
}

try {
	for (const [name, files] of Object.entries(setups)) {
		const times = { before: [], after: [] };
		for (let pair = 0; pair < PAIR_COUNT; pair += 1) {
			const order = pair % 2 ? ["after", "before"] : ["before", "after"];
			for (const side of order) times[side].push(await firstScreenMs(side === "before" ? before : after, files));
		}
		const differences = times.after.map((value, index) => value - times.before[index]);
		const slower = differences.filter((value) => value > 0).length;
		console.log(`${name}: before ${median(times.before).toFixed(1)} ms, after ${median(times.after).toFixed(1)} ms, median difference of the pairs ${median(differences).toFixed(1)} ms, fastest ${Math.min(...times.before).toFixed(1)} and ${Math.min(...times.after).toFixed(1)} ms, after was slower in ${slower} of ${PAIR_COUNT}, load ${loadavg()[0].toFixed(1)}`);
	}
} finally {
	rmSync(root, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
}
