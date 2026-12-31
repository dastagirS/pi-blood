import { spawn } from "node:child_process";
import { existsSync, readdirSync, readFileSync, statSync } from "node:fs";
import { join } from "node:path";
import { createInterface } from "node:readline";

export const mocks = join(import.meta.dirname, "../mcp/test");
const permissionBits = 0o777;
const openers = ["open", "xdg-open", "rundll32"];
const script = (text) => Object.fromEntries(openers.map((name) => [`bin/${name}`, `#!/bin/sh\n${text}\n`]));
export const browser = script(`"${process.execPath}" "${join(import.meta.dirname, "fixtures/browser.mjs")}" "$1" </dev/null >/dev/null 2>&1 &`);
export const noBrowser = script("");
export const outsideOff = (program) => (program === "pi" ? { HTTP_PROXY: "http://127.0.0.1:1", HTTPS_PROXY: "http://127.0.0.1:1", NO_PROXY: "127.0.0.1,localhost", NODE_USE_ENV_PROXY: "1" } : {});

export async function startOauth(options) {
	const child = spawn(process.execPath, [join(mocks, "mock-oauth.mjs"), JSON.stringify(options)], { stdio: ["pipe", "pipe", "inherit"] });
	const lines = createInterface({ input: child.stdout })[Symbol.asyncIterator]();
	const next = async () => JSON.parse((await lines.next()).value);
	const { port } = await next();
	const tell = (command) => child.stdin.write(`${JSON.stringify(command)}\n`);
	return { url: `http://127.0.0.1:${port}/mcp`, tell, log: () => { tell({ log: true }); return next(); }, stop: () => child.kill() };
}

export function filesOf(place) {
	const found = {};
	for (const folder of ["agent", "work/.pi"]) {
		if (!existsSync(join(place.home, folder))) continue;
		for (const name of readdirSync(join(place.home, folder)).sort()) {
			const path = join(place.home, folder, name);
			const stat = statSync(path);
			if (stat.isFile()) found[`${folder}/${name}`] = `${(stat.mode & permissionBits).toString(8)} ${place.plain(readFileSync(path, "utf8"))}`;
		}
	}
	return found;
}
