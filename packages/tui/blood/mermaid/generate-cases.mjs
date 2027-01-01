import { writeFileSync } from "node:fs";
import { join } from "node:path";
import { render, toAnsi } from "../../../../node_modules/lovely-mermaid/dist/index.js";

const here = import.meta.dirname;
const theme = { border: "90", text: "37", edge: "36", edgeLabel: "33", title: "1" };
const roles = { none: "n", border: "b", text: "t", edge: "e", edgeLabel: "l", title: "h" };
const randomPerKind = 32;
const wide = "名前 は 長い ラベル です";
const emoji = "👨‍👩‍👧 family 🇩🇪 ❤️ 1️⃣";
const long = "averyveryveryverylongword_with-some.parts/and_more words that go on and on until the label is full of them and has to be cut";
let seed = 7;
const random = (limit) => { seed = (Math.imul(seed, 1103515245) + 12345) & 0x7fffffff; return Math.floor(seed / 65536) % limit; };
const pick = (list) => list[random(list.length)];

const samples = [
	"", "   \n", "hello", "gantt\n title Plan", "graph", "graph TD", "stateDiagramFoo\n A --> B", "%% note\ngraph TD; A-->B; %% more\n C",
	"---\ntitle: My title\nconfig: x\n---\ngraph LR\n A --> B", '---\ntitle: "A very long quoted title for a small drawing"\n---\npie\n "a" : 1', "---\ntitle: open\ngraph TD\n A-->B", "---\n  title: nested\n---\ngraph TD\n A",
	"graph LR\n A[Start] --> B[Done]", "graph TD\n A[Parse source] --> B{Supported?}\n B -->|yes| C[Lay out]\n B -->|no| D[Framed source]\n C --> E[Unicode art]\n D --> E",
	"graph TD\n A[Start --> B", "graph TD\n A --> B\n broken !\n other ?", "graph TD\n A[DB]:::hot --> B\n classDef hot fill:#f96,stroke:#333,color:#000,font-weight:bold",
	'flowchart TD\n A[Docs] --> B[Done]\n click A "https://example.com/docs"\n click B call run() "tip"\n click C "x"', 'flowchart LR\n A --> B\n click A href "https://a.b/c?d=e" _blank\n class A,B one\n class A two\n classDef one fill:red\n classDef two stroke:#0f0\n classDef three color:rgb(300, 2,3)',
	"graph BT\n A[One two] --> B{x}\n B --o C((c))\n C --x D>d]\n A -.-> D\n B ==> E\n E --> A", "graph RL\n A[One two] --> B{x}\n B --o C((c))\n C --x D>d]\n A -.->|dots| D\n B == thick ==> E\n E -- back --> A",
	"graph TD\n A --> A\n A -->|loop| A\n B ==> B\n B -.-> B", "graph LR\n A -->|a| A\n A --> B --> C --> D\n A --> D\n D -->|home| A\n B --> D\n C --> A", "graph TD\n A --> B --> C --> D --> E\n A -->|skip| D\n A --> E\n E -->|up| A\n D --> C\n B -->|next| E\n C --> A",
	"graph TD\n A --> B\n A -->|one| B\n A -->|two| B\n B --> A", "graph TD\n A & B --> C & D --> E\n A <--> E\n A <-- F\n o--o", "graph TD\n A@{shape: cyl, label: \"Data, base}\"} --> B@{shape: diam}\n C@{shape: foo --> D",
	"graph TD\n A o--o B x--x C <--> D\n A---B\n B-.-C\n C===D\n A-- text ---B", 'graph TD\n A["a] b"] --> B[5" pipe]\n B -->|"a|b"| C["`**bold** _it_ snake_case`"]\n C --"a=b"--> D(["x"])\n D --> E[[e]] --> F[(f)] --> G{{g}}',
	"graph TD\n A[&lt;b&gt; &amp;lt; &#35; &#x1F600; &bogus; &quot;] --> B[<b>bold</b><br/>next <id> Vec<String>]", "graph TD\n subgraph one [One]\n A --> B\n subgraph two\n C --> D\n end\n end\n B --> C\n E --> two\n one --> F\n subgraph empty\n end", "graph LR\n subgraph S[A longer title than its content]\n a\n end\n subgraph T\n direction TB\n b --> c\n end\n S --> T\n T --> d\n d --> a", "graph BT\n subgraph S[Up]\n a --> b\n end\n b --> c", "graph RL\n subgraph S[名]\n a --> b[名前]\n end\n b --> c",
	"graph TD\n a-b --> c-d\n e-->f-->g;h-->i\n A:::x-->B:::y-z\n style A fill:#fff\n linkStyle 0 stroke:red", "graph TD\n\tA[tab\there] --> B\n A --> ", "graph TD\n A --> & B", "graph TD\n ---> B\n A ~~~ B", "graph TD\n A -->|open", "graph TD\n A -- text", "graph XX\n A --> B",
	`graph TD\n A[${wide}] -->|${wide}| B[${emoji}]\n B -->|${emoji}| C[${long}]\n C -->|${long}| A`, `graph LR\n A[${wide}] -->|${wide}| B[${emoji}]\n B -->|${emoji}| C[${long}]\n C -->|${long}| A`, "graph TD\n A[soft\u00adhyphen zero\u200bwidth e\u0301 क्ष] --> B[\u0007bell\u001b[31mred]",
	`graph TD\n${Array.from({ length: 140 }, (_, index) => ` n${index}`).join("\n")}`, `graph LR\n${Array.from({ length: 30 }, (_, index) => ` subgraph s${index}\n n${index}\n end`).join("\n")}`, `graph TD\n subgraph a\n subgraph b\n subgraph c\n subgraph d\n subgraph e\n subgraph f\n subgraph g\n x`,
	`graph TD\n ${Array.from({ length: 24 }, (_, index) => `a${index}`).join(" & ")} --> ${Array.from({ length: 24 }, (_, index) => `b${index}`).join(" & ")}`,
	"stateDiagram-v2\n [*] --> Still\n Still --> [*]\n Still --> Moving\n Moving --> Still\n Moving --> Crash\n Crash --> [*]", "stateDiagram\n state \"Long name\" as s1\n s1 : more text\n s1 : and more\n s2 : only\n s1 --> s2 : go : now\n some garbage line\n state c <<choice>>\n s2 --> c\n c --> a : yes\n c --> b : no", "stateDiagram-v2\n [*] --> First\n state First {\n [*] --> second\n second --> [*]\n }\n First --> Two\n state Two {\n x --> y\n --\n p --> q\n --\n r\n }\n Two --> [*]", "stateDiagram-v2\n direction LR\n A --> B --> C\n note right of A\n hidden\n end note\n note left of B : one line\n A:::hot --> D:::cold : go --> there\n classDef hot fill:#faa\n class B,C hot\n hide empty description\n scale 2", "stateDiagram-v2\n state {\n a\n }\n state \"q\n }\n state \"My state\" as m {\n b --> c\n }\n m --> d", "stateDiagram-v2\n A -->\n --> B\n A --> B : \n bad name : x\n A :\n x\n x:::c", `stateDiagram-v2\n${" state a {\n".repeat(8)}`,
	"classDiagram\n Animal <|-- Duck\n Animal <|-- Fish\n Animal : +int age\n Animal : +isMammal()\n class Duck{\n +String beakColor\n +swim()\n <<interface>>\n }\n Duck \"1\" --> \"0..*\" Pond : lives in\n Fish ..|> Swims\n A *-- B\n C o-- D\n E --o F\n G --* H\n I ..> J\n K <.. L\n M -- N\n O .. P", "classDiagram\n class List~T~ {\n +add(T item) bool\n +Map~K,V~ m\n }\n class A[\"A label\"]:::hot\n <<service>> A\n <<bad\n class B[x\n link A \"https://example.com\"\n cssClass \"A,List\" cold\n classDef hot fill:#abc\n class A cold\n direction LR\n A --> List~T~ : uses\n nonsense", `classDiagram\n class Big {\n${Array.from({ length: 11 }, (_, index) => ` field${index}\n method${index}()`).join("\n")}\n }\n class bad name {\n x\n }\n foo--bar\n bar--ofoo\n Big "a" *-- "b" foo : label text`, "classDiagram\n direction BT\n A \"1\" --> \"many\" B : has\n B --> C\n C : x\n C : y()", "classDiagram\n direction RL\n A \"1\" <--> \"many\" B : has\n note \"x\"\n namespace N {\n class Q\n }", "classDiagram\n class A {\n open",
	"erDiagram\n CUSTOMER ||--o{ ORDER : places\n ORDER ||--|{ LINE-ITEM : contains\n CUSTOMER }|..|{ DELIVERY-ADDRESS : uses", "erDiagram\n p[Person] {\n string name PK \"the name\"\n int age\n }\n \"Big Thing\" |o--o| p : \"owns &amp; uses\"\n p }o--|| x\n a b c\n q[open ||--|| p : z\n bad one {\n x\n }\n X", `erDiagram\n A {\n${Array.from({ length: 11 }, (_, index) => ` int f${index}`).join("\n")}\n }\n A ||--|| B : ""\n B ||--|| A : back\n A ||--o{ A : self\n ||--||`,
	"sequenceDiagram\n participant A as Alice\n actor B\n A->>B: Hello Bob, how are you?\n B-->>A: Fine\n A-)B: async\n A--xB: lost\n B-xA: lost\n A->B: line\n A-->B\n A--)B: x\n loop Every minute\n A->>A: think\n end\n Note over A,B: shared note\n Note left of A: left side\n Note right of B: right\n Note over A: one", "sequenceDiagram\n autonumber\n A->>+B: start\n B->>+B: inner\n B-->>-B: done\n B-->>-A: end\n activate A\n A->>C: go\n deactivate A\n alt is sick\n B->>A: no\n else well\n B->>A: yes\n end\n rect rgb(0,0,0)\n A->>B\n end\n opt x\n end\n else\n end\n activate C", "sequenceDiagram\n pre-x->>B: dash\n A->>\n ->>B: x\n participant\n Note over: x\n Note under A: x\n title T\n garbage\n A->>B: a: b &lt;c&gt;", `sequenceDiagram\n participant L as ${long}\n L->>R: ${long}\n R->>L: ${wide}\n Note over L: ${emoji}`, `sequenceDiagram\n${Array.from({ length: 515 }, (_, index) => ` A->>B: ${index % 7}`).join("\n")}`, `sequenceDiagram\n${Array.from({ length: 130 }, (_, index) => ` participant p${index}`).join("\n")}`,
	'pie title Pets\n "Dogs" : 386\n "Cats" : 85.5\n "Rats" : 15', 'pie showData\n title Key elements\n "Calcium" : 42.96\n Potassium : 50.05\n "a:b" : 1e21\n "tiny" : 0.0000001\n "zero" : 0\n "neg" : -4\n "hex" : 0x10\n "none" :\n "bad" : 1_0\n nothing\n "inf" : Infinity', "pie\n a : 0", `pie\n "${long}" : 3\n "${wide}" : 5`, `pie\n${Array.from({ length: 130 }, (_, index) => ` s${index} : ${index}`).join("\n")}`,
	"mindmap\n  root((mindmap))\n    Origins\n      Long history\n      ::icon(fa fa-book)\n      Popularisation\n        British author\n    Research\n      On effectiveness<br/>and features\n    Tools\n      {{hex}}\n      ))bang((\n      [square]\n      (-cloud-)\n      :::cls", "mindmap\n a\n   b %% c\n  c\n d\n ()\n  []", "mindmap x\n a", `mindmap\n${Array.from({ length: 130 }, (_, index) => `${" ".repeat(index)}n${index}`).join("\n")}`, `MindMap\n\t${wide}\n\t\t${emoji}\n\t\t${long}`,
	"timeline\n title History of Social Media\n 2002 : LinkedIn\n 2004 : Facebook : Google\n      : Orkut\n 2005 : YouTube\n section Later\n 2006 : Twitter\n bare\n : lost\n x : : y", `timeline\n : first\n section ${long}\n ${wide} : ${emoji} : ${long}`, `timeline\n title ${long}\n a : b`, `timeline\n${Array.from({ length: 520 }, () => " a").join(";")}`,
	'gitGraph\n commit\n branch develop\n checkout develop\n commit id: "one"\n commit tag: "v1"\n checkout main\n merge develop tag: "v2"\n commit\n branch "my feature"\n commit\n cherry-pick id: "one"\n switch main\n commit\n merge "my feature" id: "m"\n merge main\n checkout nowhere\n branch main\n what', "gitGraph:\n branch early\n commit\n branch a\n branch b\n commit\n checkout main\n commit\n merge b\n merge a\n checkout a\n commit\n checkout main\n merge a", `gitGraph TB:\n commit id: "${long}" tag: "${wide}"`, `gitGraph\n${" commit\n".repeat(515)}`,
];

const names = ["A", "B", "C", "D", "E", "F", "g-1", "名", "x_y"];
const labels = ["yes", "no way", wide, emoji, "a: b", "&lt;x&gt;", long, '"q"', "x"];
const makers = {
	flowchart: () => `${pick(["graph TD", "graph LR", "flowchart BT", "flowchart RL"])}\n${lines(5 + random(9), () => pick([() => `${node()} ${link()} ${node()}`, () => `${node()} ${link()} ${node()} ${link()} ${node()}`, () => `${pick(names)} & ${pick(names)} --> ${node()}`, () => `subgraph ${pick(names)}${random(2) ? `[${pick(labels)}]` : ""}`, () => "end", () => `class ${pick(names)},${pick(names)} hot`, () => `classDef hot fill:${pick(["#123", "red", "#ffeedd", "junk"])},color:${pick(["blue", "#fff", "x"])}`, () => `click ${pick(names)} "https://x.y/${random(9)}"`])())}`,
	state: () => `stateDiagram-v2\n${lines(6 + random(8), () => pick([() => `${pick([...names, "[*]"])} --> ${pick([...names, "[*]"])}${random(2) ? ` : ${pick(labels)}` : ""}`, () => `state ${pick(names)} {`, () => "}", () => "--", () => `${pick(names)} : ${pick(labels)}`, () => `direction ${pick(["LR", "TB", "BT", "RL"])}`, () => `state ${pick(names)} <<choice>>`])())}`,
	class: () => `classDiagram\n${lines(5 + random(8), () => pick([() => `${pick(names)} ${random(3) ? "" : '"1" '}${pick(["<|--", "--|>", "*--", "o--", "-->", "..>", "--", "<|.."])} ${random(3) ? "" : '"0..*" '}${pick(names)}${random(2) ? ` : ${pick(labels)}` : ""}`, () => `class ${pick(names)} {\n ${pick(labels)}\n run()\n }`, () => `${pick(names)} : ${pick(labels)}`, () => `direction ${pick(["LR", "TB", "BT", "RL"])}`, () => `<<${pick(names)}>> ${pick(names)}`])())}`,
	er: () => `erDiagram\n${lines(4 + random(7), () => pick([() => `${pick(names)} ${pick(["||", "|o", "}o", "}|"])}${pick(["--", ".."])}${pick(["||", "o|", "o{", "|{"])} ${pick(names)} : ${pick(labels)}`, () => `${pick(names)} {\n string ${pick(names)} "c"\n }`])())}`,
	sequence: () => `sequenceDiagram\n${random(3) ? "" : "autonumber\n"}${lines(5 + random(9), () => pick([() => `${pick(names)}${pick(["->>", "-->>", "-x", "--)", "->"])}${pick(["", "+", "-"])}${pick(names)}${random(4) ? `: ${pick(labels)}` : ""}`, () => `Note ${pick(["over", "left of", "right of"])} ${pick(names)}: ${pick(labels)}`, () => `Note over ${pick(names)},${pick(names)}: ${pick(labels)}`, () => `loop ${pick(labels)}`, () => "end", () => `activate ${pick(names)}`, () => `deactivate ${pick(names)}`])())}`,
	gitgraph: () => `gitGraph\n commit\n${lines(6 + random(10), () => pick([() => "commit", () => `commit id: "${pick(names)}"`, () => `branch ${pick(names)}`, () => `checkout ${pick(["main", ...names])}`, () => `merge ${pick(["main", ...names])}`])())}`,
};
function lines(count, make) { return Array.from({ length: count }, () => ` ${make()}`).join("\n"); }
function node() { const label = pick(labels); return `${pick(names)}${pick(["", "", `[${label}]`, `(${label})`, `{${label}}`, `((${label}))`, ":::hot", "{{x}}"])}`; }
function link() { return pick(["-->", "---", "-.->", "==>", "--o", "--x", "<-->", "<--", `-->|${pick(labels)}|`, `-- ${pick(labels)} -->`, "===", `-. ${pick(["a", "b c"])} .->`]); }
for (let count = 0; count < randomPerKind; count += 1) for (const make of Object.values(makers)) samples.push(make());
for (const sample of samples.slice(12, 40)) samples.push(sample.slice(0, 20 + random(sample.length)));

const mark = (text) => text.replace(/\u001b/g, "\u0004");
function shown(source) {
	const art = render(source);
	if (art === null) return "none";
	if (art.styled.some((row, index) => row.map((span) => span.text).join("").replace(/ +$/, "") !== art.plain[index])) throw new Error("rows differ");
	const spans = art.styled.map((row) => row.map((span) => `${roles[span.role]}${span.classes ? `.${span.classes.join(" ")}` : ""}${span.href === undefined ? "" : `>${span.href}`}¤${span.text}`).join("¶")).join("\n");
	const linked = { ...art, styled: art.styled.map((row) => row.map(({ href, ...span }) => (span.role === "text" && href ? { ...span, href } : span))) };
	const colored = Object.keys(art.classDefs).length > 0 || source.includes("http") ? mark(toAnsi(linked, theme).join("\n")) : "";
	return [art.width, art.warnings.join("\n"), spans, colored].join("\u0003");
}
const unique = [...new Set(samples)];
const text = JSON.stringify(unique.map((source) => `${source}\u0001${shown(source)}`).join("\u0002")).replace(/\\u([0-9a-f]{4})/g, "\\u{$1}").replace(/\u007f/g, "\\u{7f}").replaceAll("$", () => "$$");
if (/[¤¶]/.test(unique.join(""))) throw new Error("a source has a separator");
if (Buffer.byteLength(text) > 1_000_000) throw new Error(`${Buffer.byteLength(text)} bytes`);
writeFileSync(join(here, "cases_tests.blood"), `namespace tui_mermaid

priv const CASES: str = ${text}

priv const ROLE_MARKS: str = "nbtelh"
priv const WRONG_SHOWN_MAX: u64 = 6

priv fn shown_case(source: str) -> str {
    let .Some(art) = render(source) else { return "none" }
    let rows: Vec<str> = []
    for spans in art.rows {
        let row: Vec<str> = []
        for span in spans {
            let place: u64 = match span.role {
                .None => 0,
                .Border => 1,
                .Text => 2,
                .Edge => 3,
                .EdgeLabel => 4,
                .Title => 5,
            }
            let classes = if span.classes.is_empty() { "" } else { ".\${std.text.join(span.classes, " ")}" }
            let href = if span.href.is_empty() { "" } else { ">\${span.href}" }
            row.push("\${ROLE_MARKS[place..place + 1]}$classes$href¤\${span.text}")
        }
        rows.push(std.text.join(row, "¶"))
    }
    let theme = AnsiTheme { border: "90", text: "37", edge: "36", edge_label: "33", title: "1" }
    let is_styled = !art.styles.looks.is_empty() || source.contains("http")
    let colored = if is_styled { std.text.join(to_ansi(art, theme, true), "\\n").replace("\\u{1b}", "\\u{4}") } else { "" }
    "\${art.width}\\u{3}\${std.text.join(art.warnings, "\\n")}\\u{3}\${std.text.join(rows, "\\n")}\\u{3}$colored"
}

test "every diagram is drawn as lovely-mermaid does" {
    let count: u64 = 0
    let wrong: Vec<str> = []
    for sample in CASES.split("\\u{2}") {
        let parts = std.text.split(sample, "\\u{1}")
        let found = shown_case(parts[0])
        if found != parts[1] && wrong.len() < WRONG_SHOWN_MAX { wrong.push("\${parts[0]}\\n\$found\\n\${parts[1]}") }
        count += 1
    }
    assert std.text.join(wrong, "\\n\\n") == ""
    assert count == ${unique.length}
}
`);
console.log(`${unique.length} cases, ${Buffer.byteLength(text)} bytes, ${unique.filter((source) => shown(source) === "none").length} without a drawing`);
