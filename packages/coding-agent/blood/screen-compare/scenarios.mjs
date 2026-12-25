const say = (text, name = text) => ({ name, send: `${text}\r` });
const key = (name, send) => ({ name, send });
const enter = "\r", escape = "\x1b", down = "\x1b[B", up = "\x1b[A", ctrl = (letter) => String.fromCharCode(letter.charCodeAt(0) - 96);
const command = (text, ...more) => [say(text), ...more, key("escape", escape)];

export const scenarios = {
	start: [key("help expanded", ctrl("o"))],
	editor: [key("typed text", "hello world"), key("second line", "\x1b\rnext line"), key("cleared", ctrl("c")), key("shell mode", "!ls"), key("cleared again", ctrl("c"))],
	autocomplete: [key("slash", "/"), key("filtered", "mo"), key("down", down), key("escape", escape), key("cleared", ctrl("c")), key("file", "@no")],
	reply: [say("hi there"), say("markdown please"), say("think please"), key("thinking hidden", ctrl("t"))],
	error: [say("fail please")],
	streaming: [{ ...say("hang please"), until: "Partial answer" }, { name: "aborted", send: escape }],
	waiting: [{ ...say("wait please"), until: "Working" }, { name: "aborted", send: escape }],
	"tool-read": [say("tool:read"), key("expanded", ctrl("o"))],
	"tool-shell": [say("tool:shell"), say("tool:fail")],
	"tool-long": [say("tool:long"), key("expanded", ctrl("o"))],
	"tool-list": [say("tool:list")],
	"tool-write": [say("tool:write"), key("expanded", ctrl("o"))],
	"tool-edit": [say("tool:edit"), key("expanded", ctrl("o"))],
	model: command("/model", key("search", "mock-b"), key("no match", "zzz")),
	"scoped-models": command("/scoped-models", key("toggle", enter)),
	thinking: command("/thinking", key("down", down)),
	settings: command("/settings", key("down", down), key("search", "theme")),
	resume: [say("hi there"), say("/new"), ...command("/resume", key("down", down), key("search", "zzz"))],
	tree: [say("hi there"), say("second question"), ...command("/tree", key("up", up))],
	fork: [say("hi there"), say("second question"), ...command("/fork", key("up", up))],
	login: command("/login", key("search", "anthropic"), key("chosen", enter)),
	logout: command("/logout"),
	trust: command("/trust"),
	session: [say("hi there"), say("/session")],
	name: [say("hi there"), say("/name My session")],
	hotkeys: [say("/hotkeys")],
	changelog: [say("/changelog")],
	messages: [say("/nonsense"), say("/copy"), say("/name"), say("/import"), say("/compact"), say("/clone"), say("/reload")],
	new: [say("hi there"), say("/new")],
	exit: [key("first ctrl+c", ctrl("c"))],
};
