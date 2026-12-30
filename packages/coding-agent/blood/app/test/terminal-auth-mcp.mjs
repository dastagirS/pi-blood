import { spawn, spawnSync } from "node:child_process";
import { copyFileSync, existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { createServer } from "node:http";
import { homedir, tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { createInterface } from "node:readline";
import { fileURLToPath } from "node:url";
import { Screen, sleep } from "../../screen-bench/screen.mjs";

const app = resolve(process.argv[2]);
const modules = resolve(process.argv[3]);
const pi = resolve(process.argv[4] ?? join(homedir(), ".pi/agent/install/releases/1.11.0/node_modules/@earendil-works/pi-coding-agent/dist/bundle/cli.js"));
const only = process.argv[5] ?? "";
const here = dirname(fileURLToPath(import.meta.url));
const base = realpathSync(tmpdir());
if (base.startsWith(realpathSync(homedir()))) throw new Error("TMPDIR must be outside the home folder");
const root = mkdtempSync(join(base, "terminal-"));
const quitLimitMs = 400;
const slowRenewalMs = 3_000;
const helperLimitMs = 8_000;
const stepLimitMs = 20_000;
const startPolls = 200;
const rounds = 5;
const secretText = /(access|refresh|code|device)-\d|typed-key/;
const noOutside = { HTTP_PROXY: "http://127.0.0.1:1", HTTPS_PROXY: "http://127.0.0.1:1", NO_PROXY: "127.0.0.1,localhost", NODE_USE_ENV_PROXY: "1" };
let failures = 0;

function check(name, isRight, detail = "") {
	if (!isRight) failures += 1;
	console.log(`${isRight ? "ok  " : "FAIL"} ${name}${detail && ` (${detail})`}`);
}

const fakes = join(root, "fakes");
mkdirSync(fakes);
const browser = join(fakes, "browser.mjs");
writeFileSync(browser, 'if (new URL(process.argv[2]).hostname === "127.0.0.1") await fetch(process.argv[2]).then((page) => page.text()).catch(() => {});\n');
for (const name of ["open", "xdg-open", "rundll32"]) writeFileSync(join(fakes, name), `#!/bin/sh\n"${process.execPath}" "${browser}" "$1" </dev/null >/dev/null 2>&1 &\n`, { mode: 0o755 });

const silent = join(root, "silent");
mkdirSync(silent);
for (const name of ["open", "xdg-open", "rundll32"]) writeFileSync(join(silent, name), "#!/bin/sh\n", { mode: 0o755 });

async function startMock(options) {
	const child = spawn(process.execPath, [resolve(here, "../../mcp/test/mock-oauth.mjs"), JSON.stringify(options)], { stdio: ["pipe", "pipe", "inherit"] });
	const lines = createInterface({ input: child.stdout })[Symbol.asyncIterator]();
	const next = async () => JSON.parse((await lines.next()).value);
	const { port } = await next();
	return { url: `http://127.0.0.1:${port}/mcp`, log: () => { child.stdin.write('{"log":true}\n'); return next(); }, stop: () => child.kill() };
}

function makeHome(name) {
	const home = join(root, name);
	for (const folder of ["agent", "work", "tmp"]) mkdirSync(join(home, folder), { recursive: true });
	const program = join(home, "pi-coding-agent");
	copyFileSync(app, program);
	const env = { HOME: home, USER: "test", PATH: `${fakes}:${dirname(process.execPath)}:/usr/bin:/bin`, TMPDIR: join(home, "tmp"), TERM: "xterm-256color", LANG: "en_US.UTF-8", PI_CODING_AGENT_DIR: join(home, "agent"), PI_OFFLINE: "1", PI_CLAUDE_CLI_COMMAND: "/nonexistent/claude" };
	return { home, program, env, file: (path) => existsSync(join(home, path)) ? readFileSync(join(home, path), "utf8") : "" };
}

function open(place, command, size = { cols: 100, rows: 30 }) {
	return new Screen(modules, { command, cwd: join(place.home, "work"), root: place.home, env: place.env, ...size });
}

const isRunning = (pid) => { try { process.kill(pid, 0); return true; } catch { return false; } };
const commandLines = (place) => spawnSync("ps", ["-axo", "pid=,ppid=,command="], { encoding: "utf8" }).stdout.split("\n").map((line) => line.trim().replace(/^\d+\s+\d+\s+/, "")).filter((line) => line.startsWith(place.program));

async function quitOnce(name, isRenewing) {
	const mock = await startMock(isRenewing ? { expiresIn: 10, refreshDelay: slowRenewalMs } : {});
	const place = makeHome(name);
	writeFileSync(join(place.home, "agent/mcp.json"), JSON.stringify({ mcpServers: { issues: { url: mock.url } } }));
	writeFileSync(join(place.home, "agent/settings.json"), JSON.stringify({ theme: "dark", quietStartup: true }));
	const child = spawn(place.program, ["mcp", "login", "issues"], { cwd: join(place.home, "work"), env: place.env, stdio: "ignore" });
	await new Promise((done) => child.on("close", done));
	const before = (await mock.log()).tokenRequests.length;
	const screen = open(place, [place.program]);
	try {
		await screen.first;
		await screen.settled();
		const hasStarted = async () => (await mock.log()).tokenRequests.length > before;
		for (let index = 0; isRenewing && index < startPolls && !(await hasStarted()); index += 1) await sleep(20);
		const isUnderWay = await hasStarted();
		const lines = commandLines(place);
		screen.send("/quit");
		await sleep(200);
		const begun = performance.now();
		screen.send("\r");
		await screen.until(() => !isRunning(screen.pid), stepLimitMs);
		const ms = Math.round(performance.now() - begun);
		const wasStored = place.file("agent/mcp-auth.json").includes(`access-${before + 1}`);
		await sleep(isRenewing ? helperLimitMs : 500);
		return { ms, isUnderWay, wasStored, stored: place.file("agent/mcp-auth.json"), wanted: `refresh-${before + 1}`, lines, left: commandLines(place).length, requests: (await mock.log()).tokenRequests.length - before };
	} finally {
		await screen.close();
		mock.stop();
	}
}

async function appSignIn() {
	const mock = await startMock({});
	const place = makeHome("sign-in");
	writeFileSync(join(place.home, "agent/mcp.json"), JSON.stringify({ mcpServers: { issues: { url: mock.url } } }));
	writeFileSync(join(place.home, "agent/settings.json"), JSON.stringify({ theme: "dark", quietStartup: true }));
	const screen = open(place, [place.program], { cols: 140, rows: 40 });
	try {
		await screen.first;
		await screen.settled();
		screen.send("/mcp login issues");
		await sleep(300);
		screen.send("\r");
		const isSignedIn = await screen.shows('Signed in to MCP server "issues" (1 tools).', stepLimitMs);
		check("/mcp login: signs in through the browser", isSignedIn, isSignedIn ? "" : screen.text());
		check("/mcp login: tokens are stored, none is on the screen", place.file("agent/mcp-auth.json").includes("access-1") && !secretText.test(screen.text()));
		screen.send("/mcp logout");
		await sleep(300);
		screen.send("\r");
		check("/mcp logout: signs out", await screen.shows('Signed out of MCP server "issues".', stepLimitMs) && place.file("agent/mcp-auth.json").trim() === "{}");
	} finally {
		await screen.close();
		mock.stop();
	}
}

async function compareTerminalSignIn(name, options, answer) {
	const seen = {};
	for (const program of ["pi", "app"]) {
		const mock = await startMock(options);
		const place = makeHome(`${name}-${program}`);
		if (program === "pi") Object.assign(place.env, noOutside);
		if (answer) place.env.PATH = `${silent}:${place.env.PATH}`;
		writeFileSync(join(place.home, "agent/mcp.json"), JSON.stringify({ mcpServers: { issues: { url: mock.url } } }));
		const screen = open(place, [...(program === "pi" ? [process.execPath, pi] : [place.program]), "mcp", "login", "issues"], { cols: 900, rows: 40 });
		try {
			if (answer && await screen.shows("paste the URL", stepLimitMs)) {
				await sleep(200);
				screen.send(await answer(screen.text().match(/http:\S+authorize\S+/)[0]));
			}
			await screen.until(() => screen.ended || (screen.pid && !isRunning(screen.pid)), stepLimitMs);
			await sleep(300);
			check(`mcp login ${name}: ${program} shows no token`, !/(access|refresh)-\d/.test(screen.text()));
			seen[program] = screen.text().trimEnd().replace(/127\.0\.0\.1(:|%3A)\d+/g, "127.0.0.1$1<port>").replace(/(state|code_challenge)=[\w-]+/g, "$1=<random>");
		} finally {
			await screen.close();
			mock.stop();
		}
	}
	check(`mcp login ${name}: screen as pi`, seen.pi === seen.app, seen.pi === seen.app ? "" : `\n--- pi\n${seen.pi}\n--- app\n${seen.app}\n---`);
}

async function redirectFor(address) {
	const answer = await fetch(address, { redirect: "manual" });
	return `${answer.headers.get("location")}\r`;
}

async function startGateway(kimi) {
	let count = 0;
	const server = createServer(async (request, response) => {
		const url = new URL(request.url, origin);
		for await (const chunk of request) void chunk;
		const reply = (value, status = 200) => response.writeHead(status, { "content-type": "application/json" }).end(JSON.stringify(value));
		if (url.pathname === "/api/oauth/device_authorization") {
			if (kimi === "broken") return response.writeHead(500).end();
			return reply({ device_code: "kimi", user_code: "ABCD-EFGH", verification_uri: `${origin}/device`, verification_uri_complete: `${origin}/device?user_code=ABCD-EFGH`, expires_in: kimi === "slow" ? 2 : 60, interval: 1 });
		}
		if (url.pathname === "/api/oauth/token") return reply({ error: kimi === "slow" ? "authorization_pending" : kimi }, 400);
		if (url.pathname === "/v1/oauth") return reply({ authorizationEndpoint: `${origin}/authorize` });
		if (url.pathname === "/v1/oauth/device") return reply({ device_code: "device-1", user_code: "ABCD-EFGH", verification_uri: `${origin}/device`, expires_in: 60, interval: 1 });
		if (url.pathname === "/v1/oauth/token") {
			count += 1;
			return reply({ access_token: `access-${count}`, refresh_token: `refresh-${count}`, expires_in: 7200, scope: "all" });
		}
		if (url.pathname === "/authorize" && url.searchParams.get("state")) {
			const target = new URL(url.searchParams.get("redirect_uri"));
			target.searchParams.set("code", "code-1");
			target.searchParams.set("state", url.searchParams.get("state"));
			return response.writeHead(302, { location: target.href }).end();
		}
		return reply({}, 404);
	});
	await new Promise((done) => server.listen(0, "127.0.0.1", done));
	const origin = `http://127.0.0.1:${server.address().port}`;
	return { origin, stop: () => { server.closeAllConnections(); server.close(); } };
}

const logins = [
	{ name: "key", args: ["anthropic", "--api-key"], keys: [["Enter Anthropic API key", "typed-kex\x7fy\r"]] },
	{ name: "key-cancel", args: ["groq"], keys: [["Enter Groq API key", "typed-key\x03"]] },
	{ name: "bedrock-profile", args: ["amazon-bedrock"], keys: [["Select 1-3", "9\r"], ["Enter a number", "2\r"], ["Enter AWS profile", "work\r"]] },
	{ name: "vertex", args: ["Google Vertex AI"], keys: [["Select 1-3", "3\r"], ["project ID", "p1\r"], ["location", "l1\r"], ["file path", "/x.json\r"]] },
	{ name: "cloudflare", args: ["cloudflare-ai-gateway"], keys: [["Cloudflare API key", "typed-key\r"], ["account ID", "a1\r"], ["Gateway ID", "g1\r"]] },
	{ name: "radius-browser", args: ["radius"], keys: [], isAppOnly: true },
	{ name: "radius-device", args: ["radius", "--no-browser"], keys: [], isAppOnly: true },
	{ name: "copy-code-cancel", args: ["anthropic", "--no-browser"], keys: [["Paste the code", "\x03"]] },
	{ name: "copy-code-state", args: ["anthropic", "--no-browser"], keys: [["Paste the code", "abc#wrong\r"]] },
	{ name: "copy-code-empty", args: ["anthropic", "--no-browser"], keys: [["Paste the code", "\r"]] },
	{ name: "chatgpt-no-address", args: ["openai"], keys: [["paste the final redirect URL", "abc\r"]] },
	{ name: "chatgpt-other-address", args: ["openai"], keys: [["paste the final redirect URL", "http://127.0.0.1:9/x?code=a\r"]] },
	{ name: "chatgpt-state", args: ["openai"], keys: [["paste the final redirect URL", "http://127.0.0.1:1455/auth/callback?code=a&state=b\r"]] },
	{ name: "kimi-broken", args: ["kimi-coding"], keys: [], kimi: "broken" },
	{ name: "kimi-denied", args: ["kimi-coding"], keys: [], kimi: "access_denied" },
	{ name: "kimi-expired", args: ["kimi-coding"], keys: [], kimi: "expired_token" },
	{ name: "kimi-invalid", args: ["kimi-coding"], keys: [], kimi: "invalid_client" },
	{ name: "kimi-timeout", args: ["kimi-coding"], keys: [], kimi: "slow" },
];

async function compareLogin({ name, args, keys, kimi = "", isAppOnly = false }) {
	const seen = {};
	for (const program of isAppOnly ? ["app"] : ["pi", "app"]) {
		const gateway = await startGateway(kimi);
		const place = makeHome(`${name}-${program}`);
		place.env.PI_RADIUS_GATEWAY = gateway.origin;
		place.env.KIMI_CODE_OAUTH_HOST = gateway.origin;
		if (program === "pi") Object.assign(place.env, noOutside);
		const command = [...(program === "pi" ? [process.execPath, pi] : [place.program]), "auth", "login", ...args];
		const screen = open(place, command, { cols: 900, rows: 40 });
		try {
			for (const [wanted, typed] of keys) {
				if (!await screen.shows(wanted, stepLimitMs)) break;
				await sleep(200);
				screen.send(typed);
			}
			await screen.until(() => screen.ended || (screen.pid && !isRunning(screen.pid)), stepLimitMs);
			await sleep(300);
			const settled = (text) => text
				.replaceAll(place.home, "<home>")
				.replaceAll(gateway.origin, "<gateway>")
				.replace(/127\.0\.0\.1(:|%3A)\d+/g, "127.0.0.1$1<port>")
				.replace(/(state|code_challenge|nonce|ext_agent_host_id)=[\w%-]+/g, "$1=<random>")
				.replace(/"expires": \d+/, '"expires": <time>')
				.replace(/(https?:\S+\?)(\S+)/g, (_, address, query) => address + query.split("&").sort().join("&"));
			seen[program] = { screen: settled(screen.text().trimEnd()), auth: settled(place.file("agent/auth.json")).trimEnd(), servers: settled(place.file("agent/mcp.json")) };
			check(`auth login ${name}: ${program} echoes no secret`, !secretText.test(screen.text()));
		} finally {
			await screen.close();
			gateway.stop();
		}
	}
	if (isAppOnly) {
		check(`auth login ${name}: signs in at the local gateway`, seen.app.screen.includes("Logged in to Radius.") && seen.app.auth.includes("<gateway>") && seen.app.servers.includes('"provider": "radius"'), seen.app.screen);
		return;
	}
	if (seen.pi.auth === "{}" && seen.app.auth === "") seen.pi.auth = "";
	for (const kind of ["screen", "auth", "servers"]) {
		const isSame = seen.pi[kind] === seen.app[kind];
		check(`auth login ${name}: ${kind} as pi`, isSame, isSame ? "" : `\n--- pi\n${seen.pi[kind]}\n--- app\n${seen.app[kind]}\n---`);
	}
}

try {
	if ("quit".includes(only)) {
		const plain = [];
		const renewing = [];
		for (let round = 1; round <= rounds; round += 1) {
			plain[round - 1] = (await quitOnce(`plain-${round}`, false)).ms;
			const result = await quitOnce(`renewing-${round}`, true);
			renewing[round - 1] = result.ms;
			check(`quit during a renewal ${round}: the renewal was under way and is stored afterwards`, result.isUnderWay && !result.wasStored && result.stored.includes(result.wanted) && result.requests === 1, `${result.requests} requests`);
			check(`quit during a renewal ${round}: no process is left and none has a secret in its arguments`, result.left === 0 && result.lines.some((line) => line.includes("--renew-mcp-tokens")) && !secretText.test(result.lines.join("\n")), `${result.left} left`);
		}
		check("quit during a renewal stays under the limit", Math.max(...renewing) < quitLimitMs, `without: ${plain.join(", ")} ms; during: ${renewing.join(", ")} ms`);
	}
	if ("sign-in".includes(only)) await appSignIn();
	const terminalSignIns = [["browser", {}], ["pasted", {}, redirectFor], ["cancelled", {}, () => "\x03"], ["empty", {}, () => "\r"], ["wrong", {}, () => "http://127.0.0.1:1/callback?code=x\r"]];
	for (const [name, options, answer] of terminalSignIns) if (`mcp-login ${name}`.includes(only)) await compareTerminalSignIn(name, options, answer);
	for (const login of logins) if (`login ${login.name}`.includes(only)) await compareLogin(login);
} finally {
	rmSync(root, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
}
console.log(failures ? `${failures} failed` : "all passed");
process.exitCode = failures ? 1 : 0;
