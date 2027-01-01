import { existsSync, mkdirSync, readFileSync, rmSync, utimesSync, writeFileSync } from "node:fs";
import { createServer } from "node:http";
import { join } from "node:path";
import { sleep } from "../screen.mjs";
import { browser, filesOf, mocks, noBrowser, outsideOff, startOauth } from "../sign-in.mjs";

const emptyStore = "600 {}";
const answerDelayMs = 700;
const lockTouchMs = 2_000;
const renewalLimitMs = 25_000;
const minuteMs = 60_000;
const hourMs = 60 * minuteMs;
const stepLimitMs = 8_000;
const quitLimitMs = 400;
const slowRenewalMs = 3_000;
const helperLimitMs = 8_000;
const secretText = /(access|refresh|code|device)-\d|hush|typed-key/;
const settled = (text) => text
	.replace(/127\.0\.0\.1(:|%3A)\d+/g, "127.0.0.1$1<port>")
	.replace(/(oauth\/|oauth%2F|callback\/|callback%2F)[\w-]{12}(?![\w-])/g, "$1<server id>")
	.replace(/\b[0-9a-f]{64}\b/g, "<state>")
	.replace(/(code_challenge=)[\w-]{43}/g, "$1<challenge>")
	.replace(/("codeVerifier": ")[\w-]{43}/g, "$1<verifier>")
	.replace(/("tokensExpireAt": )\d+/g, "$1<time>");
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
	{ name: "mcp keeps fields", files: { "agent/mcp.json": "{\n\t\"future\": [1, {\"a\": null}],\n\t\"mcpServers\": {\"b\": {\"command\": \"x\", \"new\": 1}},\n\t\"z\": 1.5\n}" }, steps: [mcp("add", "one", "node"), mcp("remove", "b")] },
	{ name: "mcp damaged", files: { "agent/mcp.json": "{\"mcpServers\": {,}}" }, steps: [mcp("add", "one", "node"), mcp("remove", "one"), mcp("list")] },
	{ name: "mcp wrong shape", files: { "agent/mcp.json": "{\"mcpServers\": []}" }, steps: [mcp("add", "one", "node"), mcp("remove", "one"), mcp("list")] },
	{ name: "mcp sign command refused", files: { "agent/mcp.json": config({ docs: { url: "https://example.com/mcp" }, local: { command: "x" }, corp: { url: "https://example.com/c", auth: { provider: "radius" } } }) }, steps: [mcp("logout", "dcs"), mcp("logout", "docs"), mcp("logout", "docs", "-l"), mcp("logout", "local"), mcp("login", "corp"), mcp("login", "docs", "--timeout", "0"), mcp("login", "docs", "--timeout", "x"), mcp("login", "docs", "--timeout")] },
	{ name: "mcp list servers", files: { "agent/mcp.json": config({ normal: stdio("normal"), off: { ...stdio("normal"), enabled: false }, some: { ...stdio("normal"), exposure: "direct", toolExposure: { "e*": "hidden" } }, gone: { command: "/nonexistent/server" }, closed: { url: "http://127.0.0.1:1/mcp" }, unset: { url: "https://example.com/mcp", headers: { Authorization: "Bearer ${NOT_SET}" } } }) }, steps: [mcp("list"), mcp("list", "--json")] },
];

const logIns = [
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
	{ name: "chatgpt-no-address", args: ["openai"], keys: [["or paste the final redirect URL here: (", "abc\r"]] },
	{ name: "chatgpt-other-address", args: ["openai"], keys: [["or paste the final redirect URL here: (", "http://127.0.0.1:9/x?code=a\r"]] },
	{ name: "chatgpt-state", args: ["openai"], keys: [["or paste the final redirect URL here: (", "http://127.0.0.1:1455/auth/callback?code=a&state=b\r"]] },
	{ name: "kimi-broken", args: ["kimi-coding"], keys: [], kimi: "broken" },
	{ name: "kimi-denied", args: ["kimi-coding"], keys: [], kimi: "access_denied" },
	{ name: "kimi-expired", args: ["kimi-coding"], keys: [], kimi: "expired_token" },
	{ name: "kimi-invalid", args: ["kimi-coding"], keys: [], kimi: "invalid_client" },
	{ name: "kimi-timeout", args: ["kimi-coding"], keys: [], kimi: "slow" },
];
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

const settledLogin = (text, gateway) => text
								.replaceAll(gateway.origin, "<gateway>")
				.replace(/127\.0\.0\.1(:|%3A)\d+/g, "127.0.0.1$1<port>")
				.replace(/(state|code_challenge|nonce|ext_agent_host_id)=[\w%-]+/g, "$1=<random>")
				.replace(/"expires": \d+/, '"expires": <time>')
				.replace(/(https?:\S+\?)(\S+)/g, (_, address, query) => address + query.split("&").sort().join("&"));
async function startTokenServer({ answer = "rotate", delay = 0, lifetime = 10_800 } = {}) {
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

const kimi = ["--provider", "kimi-coding"];
const checkCommands = [auth("check", ...kimi), auth("check", ...kimi, "--json"), auth("check", ...kimi, "--credentials"), auth("check", ...kimi, "--json", "--credentials")];
const stillCommands = [auth("check", ...kimi, "--json", "--no-refresh"), auth("check", ...kimi, "--json", "--credentials", "--no-refresh"), auth("print-api-key", ...kimi)];
const printCommands = [auth("print-bearer-token", ...kimi), auth("print-bearer-token", ...kimi, "--min-expiry", "2h"), auth("print-bearer-token", "--model", "kimi-coding/kimi-for-coding")];
const oneOfEach = [checkCommands[3], printCommands[0]];

const renewals = [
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


const signIns = [["sign-in", {}, {}], ["sign-in scope", { scope: "issues:read" }, {}], ["sign-in documents", { documents: true }, {}], ["sign-in client", {}, { oauth: { clientId: "mine", clientSecret: "!printf hush" } }], ["sign-in refused", { issuer: "https://attacker.example" }, {}]];
const terminalSignIns = [["browser"], ["pasted", async (address) => `${(await fetch(address, { redirect: "manual" })).headers.get("location")}\r`], ["cancelled", () => "\x03"], ["empty", () => "\r"], ["wrong", () => "http://127.0.0.1:1/callback?code=x\r"]];

function placeOf(t, files = {}, env = {}) {
	const place = t.place({ files: { ...browser, ...files } });
	for (const name of ["settings.json", "models.json"]) if (!(`agent/${name}` in files)) rmSync(join(place.agent, name));
	rmSync(join(place.agent, "extensions"), { recursive: true });
	for (const name of ["LANG", "PI_TELEMETRY", "PI_CODING_AUTO_APPROVE"]) delete place.env[name];
	Object.assign(place.env, outsideOff(t.app), env);
	return place;
}

const withStores = (files) => Object.fromEntries(Object.entries(files).filter(([name, text]) => !(text === emptyStore && /mcp-auth|models-store/.test(name))));
const isRunning = (pid) => { try { process.kill(pid, 0); return true; } catch { return false; } };

async function signInOnce(t, options, more) {
	const server = await startOauth(options);
	const place = placeOf(t, { "agent/mcp.json": config({ issues: { url: server.url, ...more } }) });
	try {
		for (const [index, args] of [mcp("list"), mcp("login", "issues"), mcp("login", "issues"), "expire", mcp("list"), mcp("logout", "issues"), mcp("logout", "issues"), mcp("list", "--json")].entries()) {
			if (args === "expire") { server.tell({ expire: true }); continue; }
			const { code, out, err } = await t.run(args, { place });
			t.check(`${index} ${args.join(" ")} shows no secret`, secretText.test(out + err) ? out + err : "");
			t.same(`${index} ${args.join(" ")}`, { code, out: settled(out), err: settled(err), store: settled(filesOf(place)["agent/mcp-auth.json"] ?? emptyStore) });
		}
		const log = await server.log();
		t.same("server", { asked: settled(JSON.stringify(log.authorizations.map(({ state, code_challenge, ...rest }) => rest))), tokens: settled(JSON.stringify(log.tokenRequests.map(({ code_verifier, ...rest }) => rest))) });
	} finally { server.stop(); }
}

const authFileOf = (place) => join(place.agent, "auth.json");
function loginPlace(t, server, expires) {
	const place = placeOf(t, {}, { KIMI_CODE_OAUTH_HOST: server.origin });
	writeFileSync(authFileOf(place), JSON.stringify({ openai: others.openai, "kimi-coding": login(expires), xai: others.xai }, null, 2), { mode: 0o600 });
	return place;
}

function loginOf(t, name, place) {
	const { "kimi-coding": own, ...rest } = JSON.parse(readFileSync(authFileOf(place), "utf8"));
	const kind = (value) => /^(old|new|their)-/.exec(value ?? "")?.[1];
	t.check(`${name}: other logins stay as they are`, JSON.stringify(rest) === JSON.stringify(others) ? "" : JSON.stringify(rest));
	t.check(`${name}: no lock is left`, existsSync(`${authFileOf(place)}.lock`) ? "it is still there" : "");
	t.check(`${name}: the login is the old or the whole new one`, own?.type === "oauth" && Number.isFinite(own.expires) && (kind(own.access) === kind(own.refresh) || own.refresh === "old-refresh") ? "" : JSON.stringify(own));
	return `${own.access} ${own.refresh}`;
}

async function withTokens(options, act) {
	const server = await startTokenServer(options);
	try { return await act(server); } finally { await server.stop(); }
}

const holdLock = (t, place) => {
	const lock = `${authFileOf(place)}.lock`;
	mkdirSync(lock);
	const timer = setInterval(() => utimesSync(lock, new Date(), new Date()), lockTouchMs);
	const release = () => { clearInterval(timer); rmSync(lock, { recursive: true, force: true }); };
	t.atEnd(release);
	return release;
};

export const defaults = { noScreen: true };
export const tests = {
	...Object.fromEntries(cases.map(({ name, files = {}, variables = {}, steps }) => [name, async (t) => {
		const place = placeOf(t, files, variables);
		for (const [index, args] of steps.entries()) {
			const { code, out, err } = await t.run(args, { place });
			t.same(`${index} ${args.join(" ")}`, { code, out, err, files: withStores(filesOf(place)) });
		}
	}])),
	...Object.fromEntries(signIns.map(([name, options, more]) => [name, (t) => signInOnce(t, options, more)])),
	...Object.fromEntries(terminalSignIns.map(([name, reply]) => [`mcp login in a terminal, ${name}`, async (t) => {
		const server = await startOauth({});
		const place = placeOf(t, { ...(reply ? noBrowser : {}), "agent/mcp.json": config({ issues: { url: server.url } }) });
		try {
			const { screen } = await t.open({ place, args: ["mcp", "login", "issues"], cols: 900, waits: false });
			if (reply && await screen.shows("paste the URL", stepLimitMs)) { await sleep(200); screen.send(await reply(screen.text().match(/http:\S+authorize\S+/)[0])); }
			await screen.until(() => screen.ended, stepLimitMs);
			await screen.settled();
			t.check("shows no token", /(access|refresh)-\d/.test(screen.text()) ? screen.text() : "");
			t.same("screen", settledLogin(place.plain(screen.text().trimEnd()), { origin: "none" }).split("\n").map((line) => line.trimEnd()));
		} finally { server.stop(); }
	}])),
	...Object.fromEntries(logIns.map(({ name, args, keys, kimi = "", isAppOnly }) => [`auth login, ${name}`, { alone: name.startsWith("chatgpt"), pi: isAppOnly ? false : undefined, async run(t) {
		const server = await startGateway(kimi);
		const place = placeOf(t, {}, { PI_RADIUS_GATEWAY: server.origin, KIMI_CODE_OAUTH_HOST: server.origin });
		const shown = (text) => settledLogin(place.plain(text), server).trimEnd();
		const text = (file) => (existsSync(join(place.agent, file)) ? shown(readFileSync(join(place.agent, file), "utf8")) : "");
		try {
			const { screen } = await t.open({ place, args: ["auth", "login", ...args], cols: 900, waits: false });
			for (const [wanted, typed] of keys) { if (!await screen.shows(wanted, stepLimitMs)) break; await sleep(200); screen.send(typed); }
			await screen.until(() => screen.ended, stepLimitMs);
			await screen.settled();
			t.check("echoes no secret", secretText.test(screen.text()) ? screen.text() : "");
			const login = text("auth.json");
			if (isAppOnly) t.check("signs in at the local gateway", screen.text().includes("Logged in to Radius.") && login.includes("<gateway>") && text("mcp.json").includes('"provider": "radius"') ? "" : screen.text());
			else t.same("answer", { screen: shown(screen.text()).split("\n").map((line) => line.trimEnd()), login: login === "{}" ? "" : login, servers: text("mcp.json") });
		} finally { server.stop(); }
	} }])),
	"/mcp login and logout": { pi: false, async run(t) {
		const server = await startOauth({});
		const place = t.place({ files: { ...browser, "agent/mcp.json": config({ issues: { url: server.url } }) } });
		const store = () => (existsSync(join(place.agent, "mcp-auth.json")) ? readFileSync(join(place.agent, "mcp-auth.json"), "utf8") : "");
		try {
			const session = await t.open({ place, cols: 140 });
			await session.command("/mcp login issues");
			await session.screen.settled();
			session.screen.send("\r");
			t.check("signs in", (await session.screen.shows('Signed in to MCP server "issues" (1 tools).', stepLimitMs)) ? "" : session.screen.text());
			t.check("the token is stored and not shown", store().includes("access-1") && !secretText.test(session.screen.text()) ? "" : "wrong");
			await session.command("/mcp logout");
			await session.screen.settled();
			if (session.screen.text().includes("/mcp logout")) session.screen.send("\r");
			t.check("signs out", (await session.screen.shows('Signed out of MCP server "issues".', stepLimitMs)) && store().trim() === "{}" ? "" : session.screen.text());
		} finally { server.stop(); }
	} },
	"quitting during a renewal": { pi: false, async run(t) {
		const server = await startOauth({ expiresIn: 10, refreshDelay: slowRenewalMs });
		const place = t.place({ files: { ...browser, "agent/mcp.json": config({ issues: { url: server.url } }) } });
		try {
			await t.run(["mcp", "login", "issues"], { place });
			const before = (await server.log()).tokenRequests.length;
			const session = await t.open({ place });
			for (let round = 0; round < 200 && (await server.log()).tokenRequests.length === before; round += 1) await sleep(20);
			const commands = session.rowsOfTree().map((row) => row.command).join("\n");
			session.screen.send("/quit");
			await sleep(200);
			const begun = performance.now();
			session.screen.send("\r");
			await session.screen.until(() => !isRunning(session.screen.pid), stepLimitMs);
			const ms = performance.now() - begun;
			t.check("it ends at once", ms < quitLimitMs ? "" : `${ms.toFixed(0)} ms`, `${ms.toFixed(0)} ms`);
			t.check("no secret is in the arguments of a process", commands.includes("--renew-mcp-tokens") && !secretText.test(commands) ? "" : commands);
			await session.screen.until(() => readFileSync(join(place.agent, "mcp-auth.json"), "utf8").includes(`refresh-${before + 1}`), helperLimitMs, { outlivesApp: true });
			t.check("the new token is stored afterwards", readFileSync(join(place.agent, "mcp-auth.json"), "utf8").includes(`refresh-${before + 1}`) ? "" : "it is lost");
			t.check("it was renewed once", (await server.log()).tokenRequests.length === before + 1 ? "" : "not once");
		} finally { server.stop(); }
	} },
	...Object.fromEntries(renewals.map(({ name, left, server: options, commands, requests, isAppOnly }) => [`renewal: ${name}`, { pi: isAppOnly ? false : undefined, async run(t) {
		for (const args of commands) await withTokens(options, async (server) => {
			const label = args.slice(1).join(" ");
			const place = loginPlace(t, server, Date.now() + left);
			const before = readFileSync(authFileOf(place), "utf8");
			const { code, out, err } = await t.run(args, { place, limitMs: renewalLimitMs });
			if (!isAppOnly) t.same(label, { code, out, err, login: loginOf(t, label, place), requests: server.requests.length });
			else loginOf(t, label, place);
			t.check(`${label}: the server is asked ${requests} times`, server.requests.length === requests ? "" : `${server.requests.length} times`);
			t.check(`${label}: no refresh token is shown`, !/-refresh/.test(out + err) && !/-access/.test(err) ? "" : out + err);
			if (requests === 0) t.check(`${label}: the file is left alone`, readFileSync(authFileOf(place), "utf8") === before ? "" : "it changed");
		});
	} }])),
	...Object.fromEntries(oneOfEach.flatMap((args) => [false, true].map((isRenewed) => [`renewal: locked by another, ${args[1]}${isRenewed ? ", then renewed there" : ""}`, (t) => withTokens({}, async (server) => {
		const place = loginPlace(t, server, 1);
		const release = holdLock(t, place);
		const running = t.run(args, { place, limitMs: renewalLimitMs });
		await sleep(2_500);
		t.check("it waits", server.requests.length === 0 ? "" : "it asked the server");
		if (isRenewed) writeFileSync(authFileOf(place), JSON.stringify({ openai: others.openai, "kimi-coding": login(Date.now() + 10 * hourMs, "their"), xai: others.xai }, null, 2), { mode: 0o600 });
		release();
		const { code, out } = await running;
		t.check("the right token is used", code === 0 && out.includes(isRenewed ? "their-access" : "new-access-1") && server.requests.length === (isRenewed ? 0 : 1) ? "" : `${code} ${out}`);
		loginOf(t, "after it", place);
	})]))),
	"renewal: locked for long": (t) => withTokens({}, async (server) => {
		const place = loginPlace(t, server, 1);
		const release = holdLock(t, place);
		const { code, out, err, ms } = await t.run(printCommands[0], { place, limitMs: renewalLimitMs });
		release();
		t.check("it gives up after about 15 s", code === 1 && out === "" && ms > 14_000 && ms < 20_000 ? "" : `${code} after ${ms.toFixed(0)} ms ${err}`);
		t.same("answer", { code, err, login: loginOf(t, "after it", place), requests: server.requests.length });
	}),
	...Object.fromEntries([["SIGINT", 130], ["SIGTERM", 143], ["SIGHUP", 129]].flatMap(([signal, expected]) => oneOfEach.map((args) => [`renewal: ${signal} during ${args[1]}`, { pi: false, run: (t) => withTokens({ delay: answerDelayMs }, async (server) => {
		const place = loginPlace(t, server, 1);
		const { code, out, err } = await t.run(args, { place, signal, signalWhen: () => server.requests.length > 0 });
		t.check(`ends with ${expected} and prints nothing`, code === expected && out + err === "" ? "" : `${code} ${out}${err}`);
		t.check("stores the new login first", loginOf(t, "after it", place) === "new-access-1 new-refresh-1" && server.requests.length === 1 ? "" : "it is lost");
	}) }]))),
	"renewal: SIGINT while waiting for the lock": { pi: false, run: (t) => withTokens({}, async (server) => {
		const place = loginPlace(t, server, 1);
		const release = holdLock(t, place);
		let begun;
		const { code, ms } = await t.run(printCommands[0], { place, signal: "SIGINT", signalWhen: () => { begun ??= performance.now(); return performance.now() - begun > 1_000; } });
		release();
		t.check("ends at once and keeps the login", code === 130 && ms < 2_000 && server.requests.length === 0 && loginOf(t, "after it", place) === "old-access old-refresh" ? "" : `${code} after ${ms.toFixed(0)} ms`);
	}) },
	...Object.fromEntries([["app", "app"], ["app", "pi"], ["pi", "app"]].map((pair) => [`renewal: ${pair.join(" and ")} at once`, { pi: false, run: (t) => withTokens({ delay: answerDelayMs }, async (server) => {
		const place = loginPlace(t, server, 1);
		const results = await Promise.all(pair.map((program) => (program === "pi" ? t.runPi(printCommands[0], { place }) : t.run(printCommands[0], { place }))));
		t.check("renewed once", server.requests.length === 1 ? "" : `${server.requests.length} times`);
		t.check("both have the valid token", results.every(({ code, out }) => code === 0 && out.includes("new-access-1")) ? "" : JSON.stringify(results.map(({ code, out, err }) => [code, out, err])));
		t.check("it is stored", loginOf(t, "after it", place) === "new-access-1 new-refresh-1" ? "" : "it is lost");
	}) }])),
	...Object.fromEntries([["pi", "app"], ["app", "pi"]].map(([first, second]) => [`tokens of ${first} used by ${second}`, { pi: false, async run(t) {
		const server = await startOauth({ refreshDelay: 300 });
		const place = placeOf(t, { "agent/mcp.json": config({ issues: { url: server.url } }) });
		const run = (program, args) => (program === "pi" ? t.runPi(args, { place }) : t.run(args, { place }));
		const works = async (program, step) => { const { code, out, err } = await run(program, mcp("list")); t.check(`${step} by ${program}`, code === 0 && !secretText.test(out + err) ? "" : out + err); };
		try {
			t.check("sign-in", (await run(first, mcp("login", "issues"))).code === 0 ? "" : "failed");
			await works(second, "use");
			server.tell({ expire: true });
			await works(second, "renewal");
			await works(first, "use of the renewed token");
			for (const [index, pair] of [[first, second], [second, second]].entries()) {
				const before = (await server.log()).tokenRequests.length;
				server.tell({ expire: true });
				await Promise.all(pair.map((program, place_) => works(program, `at the same time ${index}.${place_}`)));
				const { tokenRequests, authorizations } = await server.log();
				t.check(`renewed once ${index}`, tokenRequests.length === before + 1 && authorizations.length === 1 ? "" : `${tokenRequests.length - before} times`);
			}
			t.check("sign-out", (await run(second, mcp("logout", "issues"))).code === 0 && filesOf(place)["agent/mcp-auth.json"] === "600 {}\n" ? "" : "wrong");
		} finally { server.stop(); }
	} }])),
	...Object.fromEntries(["--renew-mcp-tokens", "--close-mcp-servers"].map((option) => [`${option} behind another argument starts no helper`, { pi: false, async run(t) {
		const { code, err } = await t.run(["mcp", option], { place: placeOf(t) });
		t.check("it is refused", code === 1 && err.startsWith(`Unknown mcp command "${option}".`) ? "" : `${code} ${err}`);
	} }])),
};
