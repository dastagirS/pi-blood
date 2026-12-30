import { spawn } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, utimesSync, writeFileSync } from "node:fs";
import { createServer } from "node:http";
import { homedir, tmpdir } from "node:os";
import { join, resolve } from "node:path";

const app = resolve(process.argv[2]);
const pi = resolve(process.argv[3] ?? join(homedir(), ".pi/agent/install/releases/1.11.0/node_modules/@earendil-works/pi-coding-agent/dist/bundle/cli.js"));
const only = process.argv[4] ?? "";
const base = realpathSync(tmpdir());
if (base.startsWith(realpathSync(homedir()))) throw new Error("TMPDIR must be outside the home folder");
const root = mkdtempSync(join(base, "renew-"));
const commandLimitMs = 60_000;
const answerDelayMs = 700;
const lockTouchMs = 2_000;
const minuteMs = 60_000;
const hourMs = 60 * minuteMs;
const programs = { pi: [process.execPath, pi], app: [app] };
const sleep = (ms) => new Promise((done) => setTimeout(done, ms));
let failures = 0;
let checks = 0;
let homeCount = 0;

function verify(name, isRight, detail = "") {
	checks += 1;
	if (isRight) return;
	failures += 1;
	console.log(`FAIL ${name}${detail && `: ${detail}`}`);
}

async function startServer({ answer = "rotate", delay = 0, lifetime = 10_800 } = {}) {
	const requests = [];
	const server = createServer(async (request, response) => {
		let body = "";
		for await (const chunk of request) body += chunk;
		const refresh = new URLSearchParams(body).get("refresh_token");
		requests.push(refresh);
		await sleep(delay);
		const reply = (status, text) => response.writeHead(status, { "content-type": "application/json" }).end(text);
		const tokens = { access_token: `new-access-${requests.length}`, refresh_token: answer === "keep" ? refresh : `new-refresh-${requests.length}`, expires_in: lifetime };
		if (answer === "rotate" || answer === "keep") return reply(200, JSON.stringify(tokens));
		if (answer === "refused") return reply(400, '{"error":"invalid_grant"}');
		if (answer === "unauthorized") return reply(401, "{}");
		if (answer === "html") return reply(200, "<html>");
		if (answer === "incomplete") return reply(200, '{"access_token":"new-access-1"}');
		response.writeHead(200, { "content-type": "application/json", "content-length": 500 });
		response.write('{"access_token":"new-acc');
		setTimeout(() => response.destroy(), 50);
	});
	await new Promise((done) => server.listen(0, "127.0.0.1", done));
	const origin = `http://127.0.0.1:${server.address().port}`;
	const stop = () => new Promise((done) => { server.closeAllConnections(); server.close(done); });
	if (answer === "unreachable") await stop();
	return { origin, requests, stop: answer === "unreachable" ? async () => {} : stop };
}

const others = { openai: { type: "api_key", key: "k", future: [1, { a: null }] }, xai: { type: "oauth", access: "xa", refresh: "xr", expires: 5, extra: "kept" } };
const login = (expires, name = "old") => ({ type: "oauth", access: `${name}-access`, refresh: `${name}-refresh`, expires });

function makeHome(expires) {
	const home = join(root, `home-${homeCount += 1}`);
	for (const folder of ["agent", "work", "tmp"]) mkdirSync(join(home, folder), { recursive: true });
	const file = join(home, "agent/auth.json");
	const write = (credential) => writeFileSync(file, JSON.stringify({ openai: others.openai, "kimi-coding": credential, xai: others.xai }, null, 2), { mode: 0o600 });
	write(login(expires));
	return { home, file, lock: `${file}.lock`, write, text: () => readFileSync(file, "utf8") };
}

function start(program, place, origin, args) {
	const env = { HOME: place.home, PATH: "/usr/bin:/bin", TERM: "dumb", TMPDIR: join(place.home, "tmp"), PI_CODING_AGENT_DIR: join(place.home, "agent"), PI_OFFLINE: "1", PI_CLAUDE_CLI_COMMAND: "/nonexistent/claude", KIMI_CODE_OAUTH_HOST: origin };
	const [command, ...first] = programs[program];
	const child = spawn(command, [...first, ...args], { cwd: join(place.home, "work"), env, stdio: ["ignore", "pipe", "pipe"] });
	const result = { out: "", err: "", code: null, storedWhenPrinted: null };
	child.stdout.on("data", (data) => { result.storedWhenPrinted ??= place.text(); result.out += data; });
	child.stderr.on("data", (data) => { result.err += data; });
	const timer = setTimeout(() => child.kill("SIGKILL"), commandLimitMs);
	const begun = performance.now();
	const ended = new Promise((done) => child.on("close", (code, signal) => { clearTimeout(timer); done({ ...result, code: code ?? signal, ms: performance.now() - begun }); }));
	return { child, ended };
}

function stateOf(name, place) {
	let stored;
	try { stored = JSON.parse(place.text()); } catch { stored = null; }
	verify(`${name}: auth.json is whole`, stored !== null, place.text());
	if (!stored) return "damaged";
	const { "kimi-coding": own, ...rest } = stored;
	verify(`${name}: other logins stay as they are`, JSON.stringify(rest) === JSON.stringify(others), JSON.stringify(rest));
	verify(`${name}: no lock is left`, !existsSync(place.lock));
	const isWhole = own?.type === "oauth" && own.access && own.refresh && Number.isFinite(own.expires);
	const kind = (value) => /^(old|new|their)-/.exec(value ?? "")?.[1];
	verify(`${name}: the login is the old or the whole new one`, isWhole && (kind(own.access) === kind(own.refresh) || own.refresh === "old-refresh"), JSON.stringify(own));
	return `${own?.access} ${own?.refresh}`;
}

const auth = (...args) => ["auth", ...args];
const kimi = ["--provider", "kimi-coding"];
const checkCommands = [auth("check", ...kimi), auth("check", ...kimi, "--json"), auth("check", ...kimi, "--credentials"), auth("check", ...kimi, "--json", "--credentials")];
const stillCommands = [auth("check", ...kimi, "--json", "--no-refresh"), auth("check", ...kimi, "--json", "--credentials", "--no-refresh"), auth("print-api-key", ...kimi)];
const printCommands = [auth("print-bearer-token", ...kimi), auth("print-bearer-token", ...kimi, "--min-expiry", "2h"), auth("print-bearer-token", "--model", "kimi-coding/kimi-for-coding")];
const oneOfEach = [checkCommands[3], printCommands[0]];

const cases = [
	{ name: "valid", left: 10 * hourMs, commands: [...checkCommands, ...stillCommands, ...printCommands], requests: 0 },
	{ name: "ends in an hour", left: hourMs, commands: [checkCommands[3], printCommands[0]], requests: 0 },
	{ name: "ends in an hour, two wanted", left: hourMs, commands: [printCommands[1]], requests: 1 },
	{ name: "ends in ten minutes", left: 10 * minuteMs, commands: [checkCommands[3]], requests: 0 },
	{ name: "ends in ten minutes, print", left: 10 * minuteMs, commands: [printCommands[0]], requests: 1 },
	{ name: "ends soon", left: 2 * minuteMs, commands: [...checkCommands, ...printCommands], requests: 1 },
	{ name: "ended", left: -hourMs, commands: [...checkCommands, ...printCommands], requests: 1 },
	{ name: "ended, not renewed", left: -hourMs, commands: stillCommands, requests: 0 },
	{ name: "same refresh token", left: -hourMs, server: { answer: "keep" }, commands: oneOfEach, requests: 1 },
	{ name: "new token is short", left: -hourMs, server: { lifetime: 120 }, commands: [checkCommands[1], printCommands[0]], requests: 1 },
	{ name: "new token is short, credentials", left: -hourMs, server: { lifetime: 120 }, commands: [checkCommands[3]], requests: 1, isAppOnly: true },
	{ name: "refused", left: -hourMs, server: { answer: "refused" }, commands: [...checkCommands, ...printCommands], requests: 1 },
	{ name: "unauthorized", left: -hourMs, server: { answer: "unauthorized" }, commands: oneOfEach, requests: 1 },
	{ name: "not JSON", left: -hourMs, server: { answer: "html" }, commands: oneOfEach, requests: 1 },
	{ name: "incomplete", left: -hourMs, server: { answer: "incomplete" }, commands: oneOfEach, requests: 1 },
	{ name: "cut off", left: -hourMs, server: { answer: "cut" }, commands: oneOfEach, requests: 1 },
	{ name: "unreachable", left: -hourMs, server: { answer: "unreachable" }, commands: oneOfEach, requests: 0 },
];

async function compare({ name, left, server: options, commands, requests, isAppOnly = false }) {
	for (const args of commands) {
		const label = `${name}: ${args.slice(1).join(" ")}`;
		const seen = {};
		for (const program of isAppOnly ? ["app"] : Object.keys(programs)) {
			const server = await startServer(options);
			const place = makeHome(Date.now() + left);
			const before = place.text();
			const { out, err, code, storedWhenPrinted } = await start(program, place, server.origin, args).ended;
			seen[program] = { out, err, code, login: stateOf(`${label}: ${program}`, place), requests: server.requests.length };
			verify(`${label}: ${program} asks the server ${requests} times`, server.requests.length === requests, `${server.requests.length}`);
			const printed = /(new|old)-access(-\d)?/.exec(out)?.[0];
			if (printed) verify(`${label}: ${program} stored the token before it printed it`, storedWhenPrinted.includes(printed));
			if (requests === 0) verify(`${label}: ${program} leaves the file alone`, place.text() === before);
			verify(`${label}: ${program} shows no refresh token and nothing on standard error but its error`, !/-refresh/.test(out + err) && !/-access/.test(err), err);
			await server.stop();
		}
		if (isAppOnly) continue;
		for (const kind of Object.keys(seen.pi)) verify(`${label}: ${kind} as pi`, seen.pi[kind] === seen.app[kind], `pi ${JSON.stringify(seen.pi[kind])}, app ${JSON.stringify(seen.app[kind])}`);
	}
}

async function lockedByAnother() {
	const holdLock = (place) => { mkdirSync(place.lock); const timer = setInterval(() => utimesSync(place.lock, new Date(), new Date()), lockTouchMs); return () => { clearInterval(timer); rmSync(place.lock, { recursive: true }); }; };
	for (const program of Object.keys(programs)) {
		for (const args of oneOfEach) {
			const label = `locked: ${args[1]}: ${program}`;
			for (const isRenewed of [false, true]) {
				const server = await startServer();
				const place = makeHome(1);
				const release = holdLock(place);
				const running = start(program, place, server.origin, args);
				await sleep(2_500);
				verify(`${label} waits`, running.child.exitCode === null && server.requests.length === 0);
				if (isRenewed) place.write(login(Date.now() + 10 * hourMs, "their"));
				release();
				const { out, code } = await running.ended;
				verify(`${label} ${isRenewed ? "uses the token of the other process" : "renews afterwards"}`, code === 0 && out.includes(isRenewed ? "their-access" : "new-access-1") && server.requests.length === (isRenewed ? 0 : 1), `${code} ${out}`);
				stateOf(label, place);
				await server.stop();
			}
		}
		const server = await startServer();
		const place = makeHome(1);
		const release = holdLock(place);
		const { out, err, code, ms } = await start(program, place, server.origin, printCommands[0]).ended;
		release();
		verify(`locked for long: ${program} gives up after about 15 s`, code === 1 && out === "" && err.includes("Failed to resolve credential") && ms > 14_000 && ms < 20_000, `${code} ${Math.round(ms)} ms ${err}`);
		verify(`locked for long: ${program} keeps the login`, stateOf(`locked for long: ${program}`, place) === "old-access old-refresh" && server.requests.length === 0);
		await server.stop();
	}
}

async function interrupted() {
	for (const [signal, expected] of [["SIGINT", 130], ["SIGTERM", 143], ["SIGHUP", 129]]) {
		for (const args of oneOfEach) {
			const server = await startServer({ delay: answerDelayMs });
			const place = makeHome(1);
			const running = start("app", place, server.origin, args);
			while (server.requests.length === 0 && running.child.exitCode === null) await sleep(5);
			running.child.kill(signal);
			const { out, err, code } = await running.ended;
			const label = `${signal} during the renewal: ${args[1]}`;
			verify(`${label} ends with ${expected} and prints nothing`, code === expected && out + err === "", `${code} ${out}${err}`);
			verify(`${label} stores the new login first`, stateOf(label, place) === "new-access-1 new-refresh-1" && server.requests.length === 1);
			await server.stop();
		}
	}
	const server = await startServer();
	const place = makeHome(1);
	mkdirSync(place.lock);
	const running = start("app", place, server.origin, printCommands[0]);
	await sleep(1_000);
	running.child.kill("SIGINT");
	const { code, ms } = await running.ended;
	rmSync(place.lock, { recursive: true });
	verify("SIGINT while waiting for the lock ends at once", code === 130 && ms < 2_000 && server.requests.length === 0, `${code} ${Math.round(ms)} ms`);
	verify("SIGINT while waiting for the lock keeps the login", stateOf("SIGINT while waiting", place) === "old-access old-refresh");
	await server.stop();
	const theirs = await startServer({ delay: answerDelayMs });
	const lost = makeHome(1);
	const reference = start("pi", lost, theirs.origin, printCommands[0]);
	while (theirs.requests.length === 0 && reference.child.exitCode === null) await sleep(5);
	reference.child.kill("SIGINT");
	const end = await reference.ended;
	console.log(`note: pi ends at once on SIGINT during the renewal (${end.code}) and keeps ${JSON.parse(lost.text())["kimi-coding"].refresh}, which the server has already replaced`);
	await theirs.stop();
}

async function together() {
	for (const pair of [["app", "app"], ["app", "pi"], ["pi", "app"]]) {
		for (const commands of [[printCommands[0], printCommands[0]], [checkCommands[3], printCommands[0]]]) {
			const server = await startServer({ delay: answerDelayMs });
			const place = makeHome(1);
			const results = await Promise.all(pair.map((program, index) => start(program, place, server.origin, commands[index]).ended));
			const label = `${pair.join(" and ")} at once: ${commands.map((args) => args[1]).join(" and ")}`;
			verify(`${label} renew once`, server.requests.length === 1, `${server.requests.length} requests`);
			verify(`${label} both have the valid token`, results.every(({ code, out }) => code === 0 && out.includes("new-access-1")), JSON.stringify(results.map(({ code, out, err }) => [code, out, err])));
			verify(`${label} store it`, stateOf(label, place) === "new-access-1 new-refresh-1");
			await server.stop();
		}
	}
}

async function helperOptions() {
	const place = makeHome(1);
	for (const option of ["--renew-mcp-tokens", "--close-mcp-servers"]) {
		const { err, code } = await start("app", place, "http://127.0.0.1:1", ["mcp", option]).ended;
		verify(`${option} behind another argument starts no helper process`, code === 1 && err.startsWith(`Unknown mcp command "${option}".`), `${code} ${err}`);
	}
}

try {
	for (const entry of cases) if (entry.name.includes(only)) await compare(entry);
	if ("locked".includes(only)) await lockedByAnother();
	if ("interrupted".includes(only)) await interrupted();
	if ("together".includes(only)) await together();
	if ("helper".includes(only)) await helperOptions();
} finally {
	rmSync(root, { recursive: true, force: true });
}
console.log("difference: when the server gives a token that ends within five minutes, pi renews it twice for check --credentials, the app once");
console.log(`${checks} checks, ${failures} failed`);
process.exitCode = failures ? 1 : 0;
