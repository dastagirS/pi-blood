import { readFileSync } from "node:fs";
import { join } from "node:path";
import { sessionText, user, reply } from "../saved-session.mjs";

const limitMs = 8000;
const npm = readFileSync(join(import.meta.dirname, "../../packages/test/fake-npm.sh"), "utf8");
const tmux = (keysSetting, format) => `#!/bin/sh\ncase "$3" in\nextended-keys) ${keysSetting};;\nextended-keys-format) ${format};;\nesac\n`;
const version = (t) => JSON.parse(readFileSync(join(t.session.agent, "settings.json"), "utf8")).lastChangelogVersion;
const changelog = (settings, more = {}) => ({ options: { rows: 50, settings, ...more }, async run(t) { t.matchesPi("start"); t.same("saved version", version(t)); await t.reopen({ place: t.session.place }); t.matchesPi("second start"); } });
const inTmux = (keysSetting, format, shown) => ({ options: { env: { TMUX: "/tmp/none,1,0" }, files: { "bin/tmux": tmux(keysSetting, format) } }, async run(t) {
	if (shown) await t.sees(shown, limitMs); else await t.session.screen.settled(1500);
	await t.settle();
	t.matchesPi("start");
} });
const installed = (name, at = "1.0.0") => ({ [`agent/npm/node_modules/${name}/package.json`]: JSON.stringify({ name, version: at }) });
const withPackages = (sources, files, env = {}) => ({ settings: { packages: sources }, env: { PI_OFFLINE: undefined, PI_SKIP_VERSION_CHECK: "1", FAKE_NPM_DIR: "npm-state", ...env }, files: { "bin/npm": npm.replaceAll("$FAKE_NPM_DIR", "$HOME/npm-state"), "npm-state/version": "1.2.0", "npm-state/log": "", ...files } });
const newPackages = withPackages(["npm:one", "npm:@me/two", "npm:fixed@1.0.0", "npm:new", "npm:gone"], { ...installed("one"), ...installed("@me/two"), ...installed("fixed"), ...installed("new", "1.2.0") });

export const tests = {
	"what is new": changelog({ lastChangelogVersion: "1.10.2" }),
	"what is new, collapsed": changelog({ lastChangelogVersion: "1.10.2", collapseChangelog: true }),
	"the first start ever": changelog({}),
	"nothing new": changelog({ lastChangelogVersion: "1.11.0" }),
	"a newer version was here": changelog({ lastChangelogVersion: "9.0.0" }),
	"an unreadable version": changelog({ lastChangelogVersion: "what" }),
	"what is new, loud start": changelog({ lastChangelogVersion: "1.10.2", collapseChangelog: true, quietStartup: false }),
	"what is new, with a prompt": { noScreen: true, async run(t) {
		t.session = await t.open({ rows: 50, settings: { lastChangelogVersion: "1.10.2", collapseChangelog: true }, args: ["say hello"] });
		await t.sees("heard hello", limitMs);
		await t.settle();
		t.matchesPi("start");
	} },
	"not for an opened session": { noScreen: true, async run(t) {
		const files = (work) => ({ "saved/s.jsonl": sessionText(work, [user("one"), reply("first")]) });
		const place = t.place({ files: files("/"), settings: { lastChangelogVersion: "1.10.2" } });
		t.session = await t.open({ place, args: ["--session", join(place.home, "saved/s.jsonl")], waits: false });
		await t.session.screen.settled(1500);
		t.same("saved version", version(t));
	} },
	"not with -p": { noScreen: true, async run(t) {
		const place = t.place({ settings: { lastChangelogVersion: "1.10.2" } });
		const { code, out } = await t.run(["-p", "say hi"], { place });
		t.session = { agent: place.agent };
		t.same("answer", { code, out, version: version(t) });
	} },
	"the setting": { options: { settings: { lastChangelogVersion: "1.11.0" } }, async run(t) { await t.session.command("/settings"); await t.sees("Auto-compact", limitMs); await t.press("collapse"); t.matchesPi("row"); await t.press("\r"); t.matchesPi("changed"); } },
	"tmux without extended keys": inTmux("echo off", "echo csi-u", "extended-keys is off"),
	"tmux with the format of xterm": inTmux("echo on", "echo xterm", "extended-keys-format is xterm"),
	"tmux that is set up": inTmux("echo always", "echo csi-u"),
	"tmux without the format": inTmux("echo on", "exit 1"),
	"tmux that fails": inTmux("exit 1", "exit 1"),
	"tmux that never answers": { options: { env: { TMUX: "/tmp/none,1,0" }, files: { "bin/tmux": "#!/bin/sh\nexec sleep 20\n" } }, async run(t) { t.send("typed"); await t.sees("typed", 1000); await t.press("\x15"); const start = performance.now(); await t.session.quit(); t.check("quitting is quick", performance.now() - start < 2500 ? "" : `${performance.now() - start} ms`); } },
	"package updates": { options: newPackages, async run(t) { await t.sees("Package Updates Available", limitMs); await t.settle(); t.matchesPi("start"); } },
	"package updates while replying": { pi: false, options: withPackages(["npm:one"], { ...installed("one"), "bin/npm": npm.replaceAll("$FAKE_NPM_DIR", "$HOME/npm-state").replace("version=", "sleep 1\nversion=") }), async run(t) {
		await t.say("say early");
		await t.sees("Package Updates Available", limitMs);
		t.check("the chat can be used", await t.session.chatWorks());
	} },
	"package updates, offline": { options: withPackages(["npm:one"], installed("one"), { PI_OFFLINE: "1" }), async run(t) { await t.session.screen.settled(1500); t.matchesPi("start"); t.same("asked", readFileSync(join(t.session.home, "npm-state/log"), "utf8")); } },
	"package updates, npm fails": { options: withPackages(["npm:one"], { ...installed("one"), "npm-state/fail": "" }), async run(t) { await t.session.screen.settled(2000); t.matchesPi("start"); } },
};
