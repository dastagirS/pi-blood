import { createHash } from "node:crypto";
import { createServer } from "node:http";
import { createInterface } from "node:readline";
import { exitWithOwner } from "./mock-core.mjs";

const options = JSON.parse(process.argv[2] ?? "{}");
if (!options.port) exitWithOwner(process.ppid);

const seen = { registrations: [], authorizations: [], tokenRequests: [], tokenHeaders: [], bearers: [], deletes: [], opened: [], foreign: [] };
const valid = new Set();
const refreshable = new Set();
const challenges = new Map();
let issued = 0;
let needsScope = false;
let echo = "";
let origin = "";
let foreignOrigin = "";

const listen = (server, port = 0) => new Promise((done) => server.listen(port, "127.0.0.1", () => done(`http://127.0.0.1:${server.address().port}`)));

async function readBody(request) {
	const chunks = [];
	for await (const chunk of request) chunks.push(chunk);
	return Buffer.concat(chunks).toString("utf8");
}

function json(response, status, body, headers = {}) {
	response.writeHead(status, { "content-type": "application/json", ...headers }).end(JSON.stringify(body));
}

function issue() {
	issued += 1;
	valid.add(`access-${issued}`);
	refreshable.add(`refresh-${issued}`);
	return { access_token: `access-${issued}`, refresh_token: `refresh-${issued}`, token_type: "Bearer", expires_in: options.expiresIn ?? 3600 };
}

async function serveMcp(request, response) {
	const token = request.headers.authorization?.replace(/^Bearer /, "") ?? "";
	if (request.method === "DELETE") seen.deletes.push(token);
	if (request.method !== "POST") return response.writeHead(request.method === "GET" ? 405 : 200).end();
	seen.bearers.push(token);
	const body = await readBody(request);
	if (options.redirectMcp && valid.has(token)) return response.writeHead(307, { location: `${foreignOrigin}/mcp` }).end();
	const metadata = `resource_metadata="${origin}/.well-known/oauth-protected-resource/mcp"`;
	if (!valid.has(token)) return response.writeHead(401, { "www-authenticate": `Bearer ${metadata}${options.scope ? `, scope="${options.scope}"` : ""}` }).end();
	const message = JSON.parse(body);
	if (message.id === undefined) return response.writeHead(202).end();
	if (message.method === "tools/call" && needsScope) return response.writeHead(403, { "www-authenticate": `Bearer error="insufficient_scope", scope="issues:write", ${metadata}` }).end();
	if (message.method === "tools/call" && echo) {
		const text = `token ${token} was seen as ${encodeURIComponent(request.headers.authorization)}`;
		if (echo === "status") return response.writeHead(400, { "content-type": "text/plain" }).end(text);
		if (echo === "error") return json(response, 200, { jsonrpc: "2.0", id: message.id, error: { code: -32000, message: text } });
		return json(response, 200, { jsonrpc: "2.0", id: message.id, result: { content: [{ type: "text", text }], isError: echo === "failure" } });
	}
	const results = {
		initialize: { protocolVersion: message.params?.protocolVersion, capabilities: { tools: {} }, serverInfo: { name: "issues", version: "1" } },
		"tools/list": { tools: [{ name: "whoami", inputSchema: { type: "object", properties: {} } }] },
		"tools/call": { content: [{ type: "text", text: "you" }] },
	};
	return json(response, 200, { jsonrpc: "2.0", id: message.id, result: results[message.method] ?? {} }, { "mcp-session-id": "session-1" });
}

async function serveTokens(request, response) {
	const params = new URLSearchParams(await readBody(request));
	seen.tokenRequests.push(Object.fromEntries(params));
	seen.tokenHeaders.push(request.headers.authorization ?? "");
	if (options.redirectToken) return response.writeHead(307, { location: `${foreignOrigin}/token` }).end();
	if (options.echoToken) return json(response, 400, { error: "invalid_request", error_description: `bad ${params.get("code")} ${params.get("code_verifier")}` });
	if (params.get("grant_type") === "authorization_code") {
		const verifier = createHash("sha256").update(params.get("code_verifier") ?? "").digest("base64url");
		const expected = challenges.get(params.get("code"));
		if (!expected || expected.challenge !== verifier || expected.redirect !== params.get("redirect_uri")) return json(response, 400, { error: "invalid_grant" });
		challenges.delete(params.get("code"));
		return json(response, 200, issue());
	}
	const isKnown = refreshable.delete(params.get("refresh_token"));
	setTimeout(() => (isKnown ? json(response, 200, issue()) : json(response, 400, { error: "invalid_grant" })), options.refreshDelay ?? 0);
}

async function serve(request, response) {
	const url = new URL(request.url, origin);
	switch (url.pathname) {
		case "/mcp": return serveMcp(request, response);
		case "/token": return serveTokens(request, response);
		case "/.well-known/oauth-protected-resource/mcp":
			return json(response, 200, { resource: options.resource ?? `${origin}/mcp`, authorization_servers: [origin] });
		case "/.well-known/oauth-authorization-server":
			return json(response, 200, {
				issuer: options.issuer ?? origin,
				authorization_endpoint: `${origin}/authorize`,
				token_endpoint: options.tokenEndpoint ?? `${origin}/token`,
				registration_endpoint: `${origin}/register`,
				response_types_supported: ["code"],
				code_challenge_methods_supported: options.methods ?? ["S256"],
				token_endpoint_auth_methods_supported: ["none", "client_secret_basic"],
				...(options.documents ? { client_id_metadata_document_supported: true } : {}),
				...(options.promisesIssuer ? { authorization_response_iss_parameter_supported: true } : {}),
			});
		case "/register": {
			const metadata = JSON.parse(await readBody(request));
			seen.registrations.push(metadata);
			return json(response, 201, { ...metadata, client_id: `client-${seen.registrations.length}` });
		}
		case "/authorize": {
			seen.authorizations.push(Object.fromEntries(url.searchParams));
			const code = `code-${seen.authorizations.length}`;
			challenges.set(code, { challenge: url.searchParams.get("code_challenge"), redirect: url.searchParams.get("redirect_uri") });
			const redirect = new URL(url.searchParams.get("redirect_uri"));
			redirect.searchParams.set("code", code);
			redirect.searchParams.set("state", url.searchParams.get("state"));
			if (options.promisesIssuer) redirect.searchParams.set("iss", origin);
			return response.writeHead(302, { location: redirect.href }).end();
		}
		default: return response.writeHead(404).end();
	}
}

async function open(address, { path, ...params } = {}) {
	const answer = await fetch(address, { redirect: "manual" });
	const target = new URL(answer.headers.get("location"));
	if (path) target.pathname = path;
	for (const [name, value] of Object.entries(params)) value === null ? target.searchParams.delete(name) : target.searchParams.set(name, value);
	const page = await fetch(target);
	seen.opened.push({ status: page.status, text: await page.text(), address: target.href });
}

const guard = (handler) => (request, response) => void handler(request, response).catch(() => response.destroy());
foreignOrigin = await listen(createServer(guard(async (request, response) => {
	seen.foreign.push({ url: request.url, authorization: request.headers.authorization ?? "", body: await readBody(request) });
	response.writeHead(200).end("{}");
})));
origin = await listen(createServer(guard(serve)), options.port ?? 0);

createInterface({ input: process.stdin }).on("line", (line) => {
	const command = JSON.parse(line);
	if (command.open) void open(command.open, command.with).catch((error) => seen.opened.push({ status: 0, text: String(error) }));
	if (command.expire) valid.clear();
	if (command.revoke) refreshable.clear();
	if (command.needsScope !== undefined) needsScope = command.needsScope;
	if (command.echo !== undefined) echo = command.echo;
	if (command.log) console.log(JSON.stringify(seen));
}).on("close", () => { if (!options.port) process.exit(0); });
console.log(JSON.stringify({ port: Number(new URL(origin).port), certificate: "" }));
