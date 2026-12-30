import { mkdirSync, writeFileSync } from "node:fs";
import { loadavg } from "node:os";
import { join } from "node:path";
import { Screen, sleep } from "../screen-bench/screen.mjs";
import { app, check, finish, home, pi } from "./lab.mjs";
import { reply, sessionText, system, user } from "./saved-session.mjs";

const modules = process.argv[4];
if (!modules) throw new Error("usage: resume-speed.mjs <app> <path to pi's dist/bundle/cli.js> <folder with node_modules> [rounds]");
const rounds = Number(process.argv[5] ?? 6);
const sessionCount = 500;
const promptBytes = 50_000;
const limitMs = 60_000;
const pauseMs = 400;
const unusedUrl = "http://127.0.0.1:9/v1";
const long = "rule ".repeat(promptBytes / 5);
const prompt = system(["read"], [], { preamble: long });
const scenes = {
	"with system messages": (text) => [prompt, user(text), reply("answer"), user("more"), reply("done")],
	"without system messages": (text) => [user(text), reply("answer"), user("more"), reply("done")],
	"with long replies": (text) => [user(text), reply(long), user("more"), reply("done")],
};

async function measure(command, messages) {
	const place = home(unusedUrl, { settings: { theme: "dark", quietStartup: true } });
	const folder = join(place.agent, "sessions", `--${place.work.slice(1).replaceAll("/", "-")}--`);
	mkdirSync(folder, { recursive: true });
	for (let index = 0; index < sessionCount; index += 1) {
		writeFileSync(join(folder, `s${index}.jsonl`), sessionText(place.work, messages(`question ${index} asked${index === 7 ? " platypus" : ""}`), `s${index}`));
	}
	const screen = new Screen(modules, { command, cwd: place.work, env: { ...place.env, COLORTERM: "truecolor" }, root: place.folder, cols: 160, rows: 45 });
	const timed = async (keys, test) => {
		const begun = performance.now();
		screen.send(keys);
		if (!(await screen.until(test, limitMs))) throw new Error(`nothing after ${keys.trim()}\n${screen.text()}`);
		return performance.now() - begun;
	};
	try {
		await screen.first;
		await screen.settled();
		await sleep(pauseMs);
		screen.send("/resume");
		await sleep(pauseMs);
		await screen.settled();
		const list = await timed("\r", () => /question \d+ asked/.test(screen.text()));
		await screen.settled(limitMs);
		await sleep(pauseMs);
		const search = await timed("platypus", () => /question 7 asked platypus\s+\d/.test(screen.text()) && screen.text().split(" asked").length === 2);
		return { list, search };
	} finally {
		await screen.close();
	}
}

const middle = (values) => values.toSorted((first, second) => first - second)[Math.floor(values.length / 2)];
const shown = (values) => `${middle(values).toFixed(0)} (${Math.min(...values).toFixed(0)}-${Math.max(...values).toFixed(0)})`;

try {
	for (const [name, messages] of Object.entries(scenes)) {
		const times = { app: [], pi: [] };
		for (let round = 0; round < rounds; round += 1) {
			const order = round % 2 ? ["pi", "app"] : ["app", "pi"];
			for (const kind of order) times[kind].push(await measure(kind === "app" ? [app] : [process.execPath, pi], messages));
		}
		for (const part of ["list", "search"]) {
			const [own, theirs] = ["app", "pi"].map((kind) => times[kind].map((time) => time[part]));
			console.log(`TIME ${name}, ${part}, ms, median (least-most) of ${rounds}: app ${shown(own)}, pi ${shown(theirs)}, load ${loadavg()[0].toFixed(1)}`);
			check(`${name}: ${part} is not slower than pi`, middle(own) <= middle(theirs));
		}
	}
} finally {
	finish();
}
