import { ctrl, keys } from "../lab.mjs";

const work = { "work/notes.txt": "alpha\nbeta\ngamma\n" };
const tool = (name, args) => `use ${name} ${JSON.stringify(args)}`;

const script = (steps, options = {}, compared) => ({
	options: { files: work, ...options },
	async run(t) {
		t.matchesPi("start");
		for (const [name, act] of steps) {
			await act(t);
			await t.settle();
			t.matchesPi(name, compared);
		}
	},
});
const say = (text, name = text) => [name, (t) => t.say(text)];
const key = (name, ...sent) => [name, (t) => t.press(...sent)];
const until = (text, sign) => [text, async (t) => { await t.session.command(text); await t.sees(sign); }];
const command = (text, ...more) => [say(text), ...more, key("escape", keys.escape)];

export const tests = {
	"header and help": script([key("help expanded", ctrl("o"))], { settings: { quietStartup: false } }),
	editor: script([key("typed text", "hello world"), key("second line", keys.newline, "next line"), key("cleared", ctrl("c")), key("shell mode", "!ls"), key("cleared again", ctrl("c"))]),
	autocomplete: script([key("slash", "/"), key("filtered", "mo"), key("down", keys.down), key("escape", keys.escape), key("cleared", ctrl("c"))]),
	reply: script([say("hi there"), say("markdown please"), say("think please"), key("thinking hidden", ctrl("t"))]),
	"reply in the light theme": script([say("markdown please"), say("think please")], { theme: "light" }),
	error: script([say("fail please")]),
	streaming: script([until("hang please", "Partial answer"), key("stopped", keys.escape)]),
	waiting: script([until("wait please", "Working"), key("stopped", keys.escape)]),
	"shell command": script([say("!echo from-the-shell"), say("!!echo hidden; exit 3")]),
	"tool results": script([say(tool("bash", { command: "echo a; echo b" })), say(tool("bash", { command: "echo broken; exit 3" })), say(tool("read", { path: "notes.txt" })), key("expanded", ctrl("o"))]),
	model: script(command("/model", key("search", "mock-b"), key("no match", "zzz"))),
	"scoped models": script(command("/scoped-models", key("toggle", keys.enter))),
	thinking: script(command("/thinking", key("down", keys.down))),
	settings: script(command("/settings", key("down", keys.down), key("search", "theme"))),
	tree: script([say("hi there"), say("second question"), ...command("/tree", key("up", keys.up))]),
	fork: script([say("hi there"), say("second question"), ...command("/fork", key("up", keys.up))]),
	resume: script([say("hi there"), say("/new"), ...command("/resume", key("search", "zzz"))]),
	login: script(command("/login", key("search", "anthropic"), key("chosen", keys.enter)), {}, { looks: false }),
	logout: script(command("/logout")),
	trust: script(command("/trust")),
	name: script([say("hi there"), say("/name My session")]),
	hotkeys: script([say("/hotkeys")]),
	"code in many languages": script([say("code please")], { rows: 80 }),
	"code in the light theme": script([say("code please")], { rows: 80, theme: "light" }),
	reload: script([say("hi there"), say("/name"), say(tool("bash", { command: "echo a; echo b" })), say("/reload"), say("second question")]),
	messages: script([say("/copy"), say("/name"), say("/import"), say("/compact"), say("/clone"), say("/reload")]),
	session: script([say("hi there"), say("/session")]),
	changelog: script([say("/changelog")]),
	"file completion": { ...script([key("typed", "@no"), key("chosen", keys.tab)]), needsSearchTools: true },
	new: script([say("hi there"), say("/new")]),
	"first ctrl+c": script([key("pressed", ctrl("c"))]),
	"small terminal": script([say("markdown please"), ...command("/model")], { cols: 60, rows: 20 }),
};
