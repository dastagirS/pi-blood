import { spawn } from "node:child_process";
import { createInterface } from "node:readline";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, realpathSync, rmSync, statSync, writeFileSync } from "node:fs";
import { homedir, tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const app = resolve(process.argv[2]);
const pi = resolve(process.argv[3] ?? join(homedir(), ".pi/agent/install/releases/1.11.0/node_modules/@earendil-works/pi-coding-agent/dist/bundle/cli.js"));
const only = process.argv[4] ?? "";
const here = dirname(fileURLToPath(import.meta.url));
const mocks = resolve(here, "../../mcp/test");
const base = realpathSync(tmpdir());
if (base.startsWith(realpathSync(homedir()))) throw new Error("TMPDIR must be outside the home folder");
const root = mkdtempSync(join(base, "compare-"));
const commandLimitMs = 60_000;
const permissionBits = 0o777;
const programs = { pi: [process.execPath, pi], app: [app] };

const fakes = join(root, "fakes");
mkdirSync(fakes);
const browser = join(fakes, "browser.mjs");
writeFileSync(browser, 'if (new URL(process.argv[2]).hostname === "127.0.0.1") await fetch(process.argv[2]).then((page) => page.text());\n');
for (const name of ["open", "xdg-open", "rundll32"]) writeFileSync(join(fakes, name), `#!/bin/sh\n"${process.execPath}" "${browser}" "$1" </dev/null >/dev/null 2>&1 &\n`, { mode: 0o755 });

async function startMock(options) {
	const child = spawn(process.execPath, [join(mocks, "mock-oauth.mjs"), JSON.stringify(options)], { stdio: ["pipe", "pipe", "inherit"] });
	const lines = createInterface({ input: child.stdout })[Symbol.asyncIterator]();
	const next = async () => JSON.parse((await lines.next()).value);
	const { port } = await next();
	const tell = (command) => child.stdin.write(`${JSON.stringify(command)}\n`);
	return { url: `http://127.0.0.1:${port}/mcp`, tell, log: () => { tell({ log: true }); return next(); }, stop: () => child.kill() };
}

function makeHome(home) {
	for (const folder of ["agent", "work", "tmp"]) mkdirSync(join(home, folder), { recursive: true });
}

const settled = (text) => text
	.replace(/127\.0\.0\.1(:|%3A)\d+/g, "127.0.0.1$1<port>")
	.replace(/(oauth\/|oauth%2F|callback\/|callback%2F)[\w-]{12}(?![\w-])/g, "$1<server id>")
	.replace(/\b[0-9a-f]{64}\b/g, "<state>")
	.replace(/(code_challenge=)[\w-]{43}/g, "$1<challenge>")
	.replace(/("codeVerifier": ")[\w-]{43}/g, "$1<verifier>")
	.replace(/("tokensExpireAt": )\d+/g, "$1<time>");
const emptyStore = "600 {}";
const secretText = /(access|refresh|code)-\d|hush/;

const noOutside = { HTTP_PROXY: "http://127.0.0.1:1", HTTPS_PROXY: "http://127.0.0.1:1", NO_PROXY: "127.0.0.1,localhost", NODE_USE_ENV_PROXY: "1" };

function run(name, home, args, variables = {}) {
	const env = { HOME: home, PATH: `${fakes}:${dirname(process.execPath)}:/usr/bin:/bin`, TERM: "xterm-256color", TMPDIR: join(home, "tmp"), PI_CODING_AGENT_DIR: join(home, "agent"), PI_OFFLINE: "1", PI_CLAUDE_CLI_COMMAND: "/nonexistent/claude", ...(name === "pi" ? noOutside : {}), ...variables };
	const [program, ...first] = programs[name];
	return new Promise((done) => {
		const child = spawn(program, [...first, ...args], { cwd: join(home, "work"), env, stdio: ["ignore", "pipe", "pipe"] });
		const result = { out: "", err: "", code: null };
		child.stdout.on("data", (data) => { result.out += data; });
		child.stderr.on("data", (data) => { result.err += data; });
		const timer = setTimeout(() => child.kill("SIGKILL"), commandLimitMs);
		child.on("close", (code) => { clearTimeout(timer); done({ ...result, code }); });
	});
}

function filesOf(home) {
	const found = {};
	for (const folder of ["agent", "work/.pi"]) {
		if (!existsSync(join(home, folder))) continue;
		for (const name of readdirSync(join(home, folder)).sort()) {
			const path = join(home, folder, name);
			const stat = statSync(path);
			found[`${folder}/${name}`] = stat.isFile() ? `${(stat.mode & permissionBits).toString(8)} ${readFileSync(path, "utf8")}` : "folder";
		}
	}
	return found;
}

const stdio = (mode) => ({ command: process.execPath, args: [join(mocks, "mock-stdio.mjs"), mode] });
const config = (servers, more = {}) => JSON.stringify({ ...more, mcpServers: servers });
const mcp = (...args) => ["mcp", ...args];

const auth = (...args) => ["auth", ...args];
const check = (...args) => auth("check", ...args, "--json");
const farFuture = 9999999999999;
const logins = { anthropic: { type: "api_key", key: "key-one" }, openai: { type: "api_key", key: "$NOT_SET" }, xai: { type: "api_key", key: "$SHARED_KEY" }, radius: { type: "oauth", access: "token-one", refresh: "token-two", expires: farFuture } };
const authFile = { "agent/auth.json": JSON.stringify(logins) };
const ownModels = { "agent/models.json": JSON.stringify({ providers: { mine: { name: "My Own", baseUrl: "http://127.0.0.1:1/v1", api: "openai-completions", apiKey: "key-mine", models: [{ id: "m1" }, { id: "claude-opus-4-5" }] }, groq: { baseUrl: "http://127.0.0.1:1", apiKey: "$NOT_SET" } } }) };

const cases = [
	{ name: "auth help", steps: [["auth"], auth("help"), auth("--help"), auth("check", "-h"), auth("login", "x", "--help")] },
	{ name: "auth refused", files: authFile, steps: [auth("nope"), auth("login"), auth("login", "--bad"), auth("login", "a", "b"), auth("login", "nosuch"), auth("login", "anthropic"), auth("login", "ANTHROPIC", "--api-key"), auth("login", "anthropic", "--api-key", "--no-browser"), auth("logout"), auth("logout", "-x"), auth("logout", "a", "b"), auth("logout", "nosuch\u001b[2J"), auth("check"), auth("check", "--provider"), auth("check", "--provider", "anthropic", "--bad"), auth("check", "--provider", "anthropic", "extra"), auth("check", "--provider", "anthropic", "@file"), auth("check", "--provider", "anthropic", "--api-key", "k"), auth("check", "--provider", " "), auth("print-api-key"), auth("print-api-key", "--json", "--provider", "anthropic"), auth("print-api-key", "--min-expiry", "5m"), auth("print-bearer-token", "--min-expiry"), auth("print-bearer-token", "--min-expiry", "5x"), auth("print-bearer-token", "--bad"), auth("check", "--thinking", "loud", "--provider", "anthropic")] },
	{ name: "auth check", files: authFile, steps: [auth("check", "--provider", "anthropic"), auth("check", "--provider", "anthropic", "--credentials"), auth("check", "--provider", "openai", "--credentials"), ...["anthropic", "Anthropic", "openai", "xai", "google", "nosuch", "radius"].flatMap((provider) => [check("--provider", provider), check("--provider", provider, "--credentials"), check("--provider", provider, "--credentials", "--no-refresh")])] },
	{ name: "auth models", files: { ...authFile, ...ownModels }, steps: [check("--model", "claude-opus-4-5"), check("--model", "anthropic/claude-opus-4-5"), check("--provider", "anthropic", "--model", "opus"), check("--provider", "anthropic", "--model", "made-up"), check("--provider", "nosuch", "--model", "x"), check("--provider", "mine", "--credentials"), check("--provider", "groq"), auth("print-api-key", "--provider", "mine"), auth("print-api-key", "--model", "m1"), auth("print-api-key", "--model", "claude-opus-4-5"), auth("print-api-key", "--model", "sonnet"), auth("print-api-key", "--model", "nothing-like-it"), auth("print-api-key", "--provider", "anthropic", "--model", "opus"), auth("print-bearer-token", "--provider", "mine"), auth("logout", "My Own")] },
	{ name: "auth print", files: authFile, steps: [...["anthropic", "openai", "xai", "google", "radius", "nosuch"].flatMap((provider) => [auth("print-api-key", "--provider", provider), auth("print-bearer-token", "--provider", provider)]), auth("print-bearer-token", "--provider", "radius", "--min-expiry", "1h")] },
	{ name: "auth environment", variables: { ANTHROPIC_AUTH_TOKEN: "token-env", SHARED_KEY: "key-shared", OPENAI_API_KEY: "key-openai", GEMINI_API_KEY: "key-gemini" }, files: authFile, steps: [check("--provider", "openai", "--credentials"), check("--provider", "xai", "--credentials"), check("--provider", "google", "--credentials"), auth("print-api-key", "--provider", "google"), auth("logout", "anthropic"), check("--provider", "anthropic", "--credentials"), auth("print-api-key", "--provider", "anthropic"), auth("print-bearer-token", "--provider", "anthropic")] },
	{ name: "auth logout", files: { ...authFile, ...ownModels }, steps: [auth("logout", "ANTHROPIC"), auth("logout", "anthropic"), auth("logout", "Radius"), auth("logout", "mine"), auth("logout", "openai"), auth("logout", "xai"), auth("logout", "google")] },
	{ name: "auth damaged logins", files: { "agent/auth.json": "{oops" }, steps: [check("--provider", "openai"), check("--provider", "openai", "--no-refresh"), auth("print-api-key", "--provider", "openai"), auth("logout", "openai")] },
	{ name: "auth damaged models", files: { ...authFile, "agent/models.json": "{oops" }, steps: [check("--provider", "anthropic"), auth("print-api-key", "--provider", "anthropic"), auth("logout", "anthropic")] },
	{ name: "auth damaged entry", files: { "agent/auth.json": JSON.stringify({ openai: { type: "api_key" }, anthropic: 5 }) }, steps: [check("--provider", "openai"), check("--provider", "anthropic"), check("--provider", "openai", "--no-refresh"), check("--provider", "anthropic", "--no-refresh"), auth("logout", "anthropic")] },
	{ name: "mcp help", steps: [mcp(), mcp("help"), mcp("add", "--help"), mcp("list", "-h")] },
	{ name: "mcp unknown", steps: [mcp("nope"), mcp("list", "--bad"), mcp("list", "x"), mcp("remove"), mcp("login"), mcp("logout", "a", "b")] },
	{ name: "mcp empty", steps: [mcp("list"), mcp("list", "--json"), mcp("remove", "x"), mcp("logout", "x")] },
	{ name: "mcp add stdio", steps: [mcp("add", "files", "--", "npx", "-y", "server", "--flag"), mcp("add", "files", "node", "--x"), mcp("add", "--env", "A=1", "--env", "B==", "--cwd", "sub", "env", "node"), mcp("remove", "files"), mcp("remove", "files")] },
	{ name: "mcp add http", steps: [mcp("add", "docs", "--url", "https://example.com/mcp", "--header", "A=b", "--exposure", "codemode-deferred", "--description", "Döcs \"x\""), mcp("add", "tok", "--url", "https://example.com/mcp", "--bearer-token-env-var", "TOKEN"), mcp("add", "auth", "--url", "https://example.com/mcp", "--oauth-client-id", "id", "--oauth-client-secret", "${S}", "--oauth-callback-port", "8080", "--oauth-client-name", "n", "--oauth-client-registration", "dcr")] },
	{ name: "mcp add refused", steps: [mcp("add"), mcp("add", "x"), mcp("add", "x", "node", "--url"), mcp("add", "bad.name", "node"), mcp("add", "x", "--url", "ftp://h"), mcp("add", "x", "--url", "https://h", "--cwd", "y"), mcp("add", "--header", "A=b", "x", "node"), mcp("add", "--env", "novalue", "x", "node"), mcp("add", "x", "--url", "https://h", "--oauth-callback-port", "80x"), mcp("add", "x", "--url", "https://h", "--exposure", "loud"), mcp("add", "x", "--url", "https://h", "--oauth-client-registration", "cimd", "--oauth-client-id", "i"), mcp("add", "x", "--url")] },
	{ name: "mcp project", steps: [mcp("add", "-l", "files", "node"), mcp("remove", "files"), mcp("logout", "files"), mcp("list"), mcp("remove", "--local", "files")] },
	{ name: "mcp keeps fields", files: { "agent/mcp.json": "{\n\t\"future\": [1, {\"a\": null}],\n\t\"mcpServers\": {\"b\": {\"command\": \"x\", \"new\": 1}},\n\t\"z\": 1.5\n}" }, steps: [mcp("add", "one", "node"), mcp("remove", "b"), mcp("list", "--json")] },
	{ name: "mcp damaged", files: { "agent/mcp.json": "{\"mcpServers\": {,}}" }, steps: [mcp("add", "one", "node"), mcp("remove", "one"), mcp("list")] },
	{ name: "mcp wrong shape", files: { "agent/mcp.json": "{\"mcpServers\": []}" }, steps: [mcp("add", "one", "node"), mcp("remove", "one"), mcp("list")] },
	{ name: "mcp sign command refused", files: { "agent/mcp.json": config({ docs: { url: "https://example.com/mcp" }, local: { command: "x" }, corp: { url: "https://example.com/c", auth: { provider: "radius" } } }) }, steps: [mcp("logout", "dcs"), mcp("logout", "docs"), mcp("logout", "docs", "-l"), mcp("logout", "local"), mcp("login", "corp"), mcp("login", "docs", "--timeout", "0"), mcp("login", "docs", "--timeout", "x"), mcp("login", "docs", "--timeout")] },
	{ name: "mcp list servers", files: { "agent/mcp.json": config({ normal: stdio("normal"), off: { ...stdio("normal"), enabled: false }, some: { ...stdio("normal"), exposure: "direct", toolExposure: { "e*": "hidden" } }, gone: { command: "/nonexistent/server" }, closed: { url: "http://127.0.0.1:1/mcp" }, unset: { url: "https://example.com/mcp", headers: { Authorization: "Bearer ${NOT_SET}" } } }) }, steps: [mcp("list"), mcp("list", "--json")] },
];

const wordings = [["spawn /nonexistent/server ENOENT", 'could not start "/nonexistent/server": No such file or directory'], ["fetch failed", "could not connect to 127.0.0.1: Connection refused"]];
const inJson = (text) => JSON.stringify(text).slice(1, -1);
const agreed = [
	{ about: "a server that cannot be started or reached is described in the app's own words", kind: "out", accepts: (ours, theirs) => ours === wordings.reduce((text, [from, to]) => text.replaceAll(from, theirs.startsWith("{") ? inJson(to) : to), theirs) },
	{ about: "pi creates an empty mcp-auth.json when it only reads it", kind: "agent/mcp-auth.json", accepts: (ours, theirs) => ours === undefined && theirs === emptyStore },
	{ about: "pi creates an empty models-store.json, the cache of model lists that this app does not have", kind: "agent/models-store.json", accepts: (ours, theirs) => ours === undefined && theirs === emptyStore },
];
const isAgreed = (kind, ours, theirs) => theirs !== undefined && agreed.some((entry) => entry.kind === kind && entry.accepts(ours, theirs));

const shownBefore = 60;
const shownLength = 300;
function difference(theirs, ours) {
	const [left, right] = [theirs, ours].map((value) => JSON.stringify(value) ?? "missing");
	let at = 0;
	while (at < left.length && left[at] === right[at]) at += 1;
	const from = Math.max(0, at - shownBefore);
	return `\n  pi:  ${left.slice(from, from + shownLength)}\n  app: ${right.slice(from, from + shownLength)}`;
}

let failures = 0;
let compared = 0;

function verify(name, isRight, detail = "") {
	compared += 1;
	if (isRight) return;
	failures += 1;
	console.log(`FAIL ${name}${detail && `: ${detail}`}`);
}

async function compareSignIn(name, options, more) {
	const seen = {};
	for (const program of Object.keys(programs)) {
		const mock = await startMock(options);
		const home = join(root, name.replaceAll(" ", "-"), program);
		makeHome(home);
		writeFileSync(join(home, "agent/mcp.json"), config({ issues: { url: mock.url, ...more } }));
		seen[program] = [];
		for (const args of [mcp("list"), mcp("login", "issues"), mcp("login", "issues"), "expire", mcp("list"), mcp("logout", "issues"), mcp("logout", "issues"), mcp("list", "--json")]) {
			if (args === "expire") { mock.tell({ expire: true }); continue; }
			const result = await run(program, home, args);
			verify(`${name}: ${program} ${args.join(" ")} shows no secret`, !secretText.test(result.out + result.err));
			seen[program].push({ args: args.join(" "), ...JSON.parse(settled(JSON.stringify(result)).replaceAll(home, "<home>")), store: settled(filesOf(home)["agent/mcp-auth.json"] ?? emptyStore) });
		}
		const log = await mock.log();
		seen[program].push({ args: "server", asked: settled(JSON.stringify(log.authorizations.map(({ state, code_challenge, ...rest }) => rest))), tokens: settled(JSON.stringify(log.tokenRequests.map(({ code_verifier, ...rest }) => rest))), clients: settled(JSON.stringify(log.registrations)), headers: log.tokenHeaders.join() });
		mock.stop();
	}
	for (const [index, theirs] of seen.pi.entries()) {
		for (const kind of Object.keys(theirs)) verify(`${name}: ${theirs.args}: ${kind}`, theirs[kind] === seen.app[index][kind], difference(theirs[kind], seen.app[index][kind]));
	}
}

async function shareTokens(first, second) {
	const name = `tokens of ${first} used by ${second}`;
	const mock = await startMock({ refreshDelay: 300 });
	const home = join(root, `share-${first}`);
	makeHome(home);
	writeFileSync(join(home, "agent/mcp.json"), config({ issues: { url: mock.url } }));
	const works = async (program, step) => { const { code, out, err } = await run(program, home, mcp("list")); verify(`${name}: ${step}`, code === 0 && !secretText.test(out + err), out + err); };
	const login = await run(first, home, mcp("login", "issues"));
	verify(`${name}: sign-in`, login.code === 0, login.err);
	await works(second, "use");
	mock.tell({ expire: true });
	await works(second, "renewal");
	await works(first, "use of the renewed token");
	for (const pair of [[first, second], [second, second]]) {
		const before = (await mock.log()).tokenRequests.length;
		mock.tell({ expire: true });
		await Promise.all(pair.map((program) => works(program, `${pair.join(" and ")} at the same time`)));
		const { tokenRequests, authorizations } = await mock.log();
		verify(`${name}: ${pair.join(" and ")} renew once`, tokenRequests.length === before + 1 && authorizations.length === 1, `${tokenRequests.length - before} renewals`);
	}
	const logout = await run(second, home, mcp("logout", "issues"));
	verify(`${name}: sign-out`, logout.code === 0 && filesOf(home)["agent/mcp-auth.json"] === "600 {}\n", JSON.stringify(filesOf(home)["agent/mcp-auth.json"]));
	mock.stop();
}
try {
	for (const { name, files = {}, variables = {}, steps } of cases) {
		if (!name.includes(only)) continue;
		const homes = {};
		for (const program of Object.keys(programs)) {
			homes[program] = join(root, name.replaceAll(" ", "-"), program);
			makeHome(homes[program]);
			for (const [path, text] of Object.entries(files)) writeFileSync(join(homes[program], path), text);
		}
		for (const [index, args] of steps.entries()) {
			const seen = {};
			for (const program of Object.keys(programs)) {
				const result = await run(program, homes[program], args, variables);
				seen[program] = JSON.parse(JSON.stringify({ ...result, ...filesOf(homes[program]) }).replaceAll(homes[program], "<home>"));
			}
			for (const kind of new Set([...Object.keys(seen.pi), ...Object.keys(seen.app)])) {
				compared += 1;
				if (seen.pi[kind] === seen.app[kind] || isAgreed(kind, seen.app[kind], seen.pi[kind])) continue;
				failures += 1;
				console.log(`FAIL ${name}: ${args.join(" ")}: ${kind}${difference(seen.pi[kind], seen.app[kind])}`);
			}
		}
	}
	for (const [name, options, more] of [["sign-in", {}, {}], ["sign-in scope", { scope: "issues:read" }, {}], ["sign-in documents", { documents: true }, {}], ["sign-in client", {}, { oauth: { clientId: "mine", clientSecret: "!printf hush" } }], ["sign-in refused", { issuer: "https://attacker.example" }, {}]]) {
		if (name.includes(only)) await compareSignIn(name, options, more);
	}
	if ("tokens".includes(only)) { await shareTokens("pi", "app"); await shareTokens("app", "pi"); }
} finally {
	rmSync(root, { recursive: true, force: true });
}
console.log(`${compared} compared, ${failures} different, ${agreed.length} agreed differences:`);
for (const { about } of agreed) console.log(`- ${about}`);
process.exitCode = failures ? 1 : 0;
