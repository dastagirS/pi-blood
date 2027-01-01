import { mkdirSync, writeFileSync } from "node:fs";
import { ctrl, keys } from "../lab.mjs";
import { reply as savedReply, sessionText, user } from "../saved-session.mjs";

const limitMs = 8000;
const fence = (text, language = "mermaid") => `\`\`\`${language}\n${text}\n\`\`\`\n`;
const flow = "flowchart TD\n  A[Start] --> B{Is it ok?}\n  B -->|yes| C[Done]\n  B -->|no| A";
const diagrams = {
	flow, across: "graph LR\n  A[One] --> B(Two) -.-> C((Three))\n  subgraph Box\n    B\n    C\n  end",
	sequence: "sequenceDiagram\n  Alice->>Bob: Hello\n  Bob-->>Alice: Hi\n  Note over Alice,Bob: both", state: "stateDiagram-v2\n  [*] --> Idle\n  Idle --> Busy : work\n  Busy --> [*]",
	class: "classDiagram\n  Animal <|-- Dog\n  Animal : +int age\n  Dog : +bark()", er: "erDiagram\n  USER ||--o{ ORDER : places\n  USER {\n    string name\n  }", pie: "pie title Pets\n  \"Dogs\" : 60\n  \"Cats\" : 40",
	git: "gitGraph\n  commit\n  branch dev\n  commit\n  checkout main\n  merge dev", mindmap: "mindmap\n  root((Top))\n    One\n      Deep\n    Two", timeline: "timeline\n  title History\n  2001 : First\n  2002 : Second : Third",
	styled: "flowchart LR\n  A[Red] --> B[Link]\n  style A fill:#f00,stroke:#0f0,color:#00f\n  classDef big fill:#333,color:#fff\n  class B big\n  click B \"https://example.com/page\"", wide: "flowchart LR\n  A[日本語のラベル] --> B[emoji 🎉 label]",
};
const texts = {
	...Object.fromEntries(Object.entries(diagrams).map(([name, source]) => [name, `Before.\n\n${fence(source)}\nAfter.`])),
	broken: fence("flowchart TD\n  A[Start --> ]]] nonsense\n  ???"), unknown: fence("notADiagram\n  foo"), other: fence(flow, "js"), capital: fence(flow, "Mermaid extra words"), tildes: `~~~mermaid\n${flow}\n~~~\n`,
	list: `- item\n\n  ${fence(flow).replaceAll("\n", "\n  ")}\n`, quote: `> ${fence(flow).trimEnd().replaceAll("\n", "\n> ")}\n`, two: `${fence(flow)}\nmiddle with \`code\`\n\n${fence(diagrams.pie)}`, backticks: fence("flowchart LR\n  A[plain ` tick] --> B[two `` ticks]"), long: fence(`flowchart LR\n  ${Array.from({ length: 14 }, (_, index) => `N${index}[Node number ${index}]`).join(" --> ")}`),
};

async function answer({ last, text, released }, out) {
	const name = text.split(" ").at(-1);
	if (text.includes("<conversation>") || /summar/i.test(text)) { out.text(`Summary.\n\n${texts.flow}`); out.end(); return; }
	if (name === "thinking") { out.think(texts.flow); out.send({ content: "thought" }); out.end(); return; }
	if (name === "held") { out.text(`Before.\n\n\`\`\`mermaid\n${diagrams.flow.slice(0, -20)}`); await released(); out.send({ content: `${diagrams.flow.slice(-20)}\n\`\`\`\nAfter.` }); out.end(); return; }
	out.text(last.role === "user" && texts[name] ? texts[name] : `heard ${name}`);
	out.end();
}

const shows = (options, ...names) => ({ options: { rows: 50, ...options }, async run(t) {
	for (const name of names) { await t.say(`show ${name}`); t.matchesPi(name); }
} });
const held = (mode) => ({ options: { rows: 50, settings: { markdown: { mermaid: mode } } }, async run(t) {
	t.mock.isHeld = true;
	await t.session.command("show held");
	await t.sees("Before.", limitMs);
	await t.session.screen.settled(1500);
	t.same("half", t.session.snapshot().rows.filter((row) => row && !/Working|esc|%\//.test(row)));
	t.mock.isHeld = false;
	await t.sees("After.", limitMs);
	await t.settle();
	t.matchesPi("whole");
} });

export const defaults = { answer };
export const tests = {
	...Object.fromEntries(Object.keys(texts).map((name) => [`reply ${name}`, shows({}, name)])),
	"links that can be clicked": shows({ env: { PI_HYPERLINKS: "1" } }, "styled"),
	"light theme": shows({ theme: "light" }, "flow", "styled"),
	"narrow": shows({ cols: 30 }, "flow", "sequence", "across"),
	"off": shows({ settings: { markdown: { mermaid: "off" } } }, "flow"),
	"final": held("final"), "streaming": held("streaming"), "off while streaming": held("off"),
	"in thoughts": shows({}, "thinking"),
	"in a prompt": { options: { rows: 50 }, async run(t) { t.send(`\x1b[200~look\n${fence(flow)}\x1b[201~`); await t.settle(); await t.press(keys.enter); await t.sees("heard", limitMs); await t.settle(); t.matchesPi("prompt"); } },
	"in a summary": { options: { rows: 60 }, async run(t) { await t.say("show flow"); await t.session.command("/compact"); await t.sees("Compacted from", limitMs); await t.settle(); await t.press(ctrl("o")); t.matchesPi("open"); } },
	"the setting": { options: { rows: 50 }, async run(t) {
		await t.say("show flow");
		await t.session.command("/settings");
		await t.sees("Auto-compact", limitMs);
		await t.press("mermaid");
		t.matchesPi("row");
		for (const step of ["first", "second", "third"]) { await t.press(keys.enter); t.matchesPi(step); }
		await t.press(keys.escape, keys.escape);
		t.matchesPi("closed");
	} },
	"an opened session, another width": { noScreen: true, async run(t) {
		const place = t.place({ cols: 100 });
		mkdirSync(`${place.home}/saved`, { recursive: true });
		writeFileSync(`${place.home}/saved/s.jsonl`, sessionText(place.work, [user(`look\n\n${texts.sequence}`), savedReply(texts.two)]));
		t.session = await t.open({ place, args: ["--session", `${place.home}/saved/s.jsonl`], cols: 100, rows: 60 });
		t.matchesPi("opened");
		t.session.screen.resize(50, 60);
		await t.settle();
		t.matchesPi("narrower");
		t.session.screen.resize(110, 60);
		await t.settle();
		t.matchesPi("wider");
	} },
};
