import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const folder = dirname(fileURLToPath(import.meta.url));
const source = resolve(folder, "../../../src");
const scratch = mkdtempSync(join(tmpdir(), "pi-ui-reference-"));
process.on("exit", () => rmSync(scratch, { recursive: true, force: true }));
for (const signal of ["SIGINT", "SIGTERM", "SIGHUP"]) process.on(signal, () => process.exit(1));
process.env.PI_CODING_AGENT_DIR = join(scratch, "agent");
process.env.HOME = join(scratch, "home");
mkdirSync(process.env.PI_CODING_AGENT_DIR);
mkdirSync(process.env.HOME);

const FILES = {
	override: '{"app.model.select":"ctrl+k","tui.select.up":["up","ctrl+p"]}',
	removed: '{"app.tools.expand":[],"tui.input.newLine":[]}',
	legacy: '{"zeta":1,"selectModel":"ctrl+k","undo":["ctrl+z","ctrl+z"],"$schema":"x","cursorUp":"up"}',
	legacyNested: '{"other":{"list":[1,{}],"none":[]},"selectModel":[],"é":"ü \\"x\\"","exit":["f1","f2"]}',
	legacyAndCurrent: '{"selectModel":"ctrl+k","app.model.select":"ctrl+j"}',
	invalidKeys:
		'{"app.clear":"CTRL+c","app.exit":"ctrl+ctrl+d","app.suspend":7,"app.interrupt":["f1",3],"app.message.copy":"ctrl+shift+alt+super+f12","app.thinking.cycle":"hyper+a","app.thinking.toggle":"ctrl++","app.editor.external":"","app.tools.expand":null}',
	duplicateField: '{"app.clear":"ctrl+k","app.clear":"ctrl+j"}',
	byteOrderMark: '\ufeff{"app.clear":"ctrl+k"}',
	unknownAction: '{"app.unknown":"ctrl+k"}',
	empty: "",
	damaged: '{"app.clear":"ctrl+k"',
	trailing: '{"app.clear":"ctrl+k"} x',
	array: "[]",
	nothing: "null",
};
const LINKS = `## [Unreleased]

- not shown

## [1.2.0] - 2026-01-02

- [doc](docs/settings.md#a) [up](../ai/README.md) [dir](docs/) [root](/packages/tui?x=1#y) [out](../../../x.md) [frag](#here)
- [old](https://github.com/badlogic/pi-mono/issues/3) [older](https://github.com/earendil-works/pi-mono/blob/main/a.md) [not](https://github.com/badlogic/pi-monorepo/a)
- [main](https://github.com/earendil-works/pi/blob/main/a.md) [tree](https://github.com/earendil-works/pi/tree/master/docs) [mail](mailto:a@b.c) [host](//x.y/z)
- ![image](images/a b.png) [title](docs/a.md "A title") [space](docs/ü%.md) [nested [x](docs/b.md)] [open](docs/c.md [empty]() [\u00a0](docs/d.md)
- [split
label](docs/e.md) [./](./) [dots](./a/../b.md) [win](docs\\\\win.md)

### Added

- kept ## [9.9.9] text

## Notes

- skipped

## [1.10.03]

last
`;

const realPlatform = process.platform;
const usePlatform = (value) => Object.defineProperty(process, "platform", { value });

const tui = await import("@earendil-works/pi-tui");
const { InteractiveMode } = await import(join(source, "modes/interactive/interactive-mode.ts"));
const { initTheme } = await import(join(source, "modes/interactive/theme/theme.ts"));
const changelog = await import(join(source, "utils/changelog.ts"));
const migrations = await import(join(source, "migrations.ts"));
initTheme("dark");

const platforms = [];
for (const [name, platform, wsl] of [
	["macos", "darwin", ""],
	["linux", "linux", ""],
	["wsl", "linux", "Ubuntu"],
	["windows", "win32", ""],
]) {
	usePlatform(platform);
	for (const variable of ["WSL_DISTRO_NAME", "WSL_INTEROP", "WSLENV"]) delete process.env[variable];
	if (wsl) process.env.WSL_DISTRO_NAME = wsl;
	const bindings = await import(`${join(source, "core/keybindings.ts")}?platform=${name}`);
	const manager = new bindings.KeybindingsManager();
	tui.setKeybindings(manager);
	let hotkeys = "";
	const mode = Object.create(InteractiveMode.prototype);
	Object.defineProperties(mode, {
		keybindings: { value: manager },
		session: { value: { extensionRunner: { getShortcuts: () => new Map() } } },
		ui: { value: { requestRender() {} } },
		getMarkdownThemeWithSettings: { value: () => ({}) },
		chatContainer: {
			value: {
				addChild(child) {
					if (child instanceof tui.Markdown) hotkeys = child.text;
				},
			},
		},
	});
	mode.handleHotkeysCommand();
	platforms.push({
		name,
		hotkeys,
		actions: Object.entries(bindings.KEYBINDINGS).map(([action, definition]) => ({
			action,
			keys: [definition.defaultKeys].flat(),
			description: definition.description,
		})),
	});
}
delete process.env.WSL_DISTRO_NAME;

usePlatform("linux");
const { KeybindingsManager } = await import(`${join(source, "core/keybindings.ts")}?platform=linux`);
const path = join(process.env.PI_CODING_AGENT_DIR, "keybindings.json");
const files = Object.entries(FILES).map(([name, text]) => {
	writeFileSync(path, text);
	const manager = KeybindingsManager.create();
	migrations.runMigrations(scratch);
	const after = readFileSync(path, "utf-8");
	return {
		name,
		text,
		failed: manager.getLoadError() !== undefined,
		migrated: after === text ? "" : after,
		bindings: Object.entries(manager.getUserBindings()).map(([action, keys]) => ({ action, keys: [keys].flat() })),
	};
});
usePlatform(realPlatform);

const linksPath = join(scratch, "CHANGELOG.md");
writeFileSync(linksPath, LINKS);
const entries = changelog.parseChangelog(linksPath);
const reference = {
	platforms,
	files,
	changelog: {
		text: LINKS,
		markdown: entries.reverse().map((entry) => changelog.normalizeChangelogLinks(entry.content, entry)).join("\n\n"),
	},
};
writeFileSync(join(folder, "reference.json"), `${JSON.stringify(reference, null, "\t")}\n`);
