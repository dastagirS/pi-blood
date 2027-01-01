# Pi TUI in Blood

Standalone native terminal UI implementation written in Blood. Components, layout, rendering, input, and event loops are pure Blood; the `native` package links OS APIs through Blood's FFI capability for clipboard, modifier-state, console-mode, and process-exit integration. No TypeScript facades, WASM, Node `.node` helpers, or host service bridge.

## Workspace

- `utils` - ANSI scanning, grapheme/word handling, visible width, wrapping, truncation, slicing, OSC 8 links
- `colors` - terminal colors, OKLab/OKLCH/OKHSL, style attributes, RGB/ANSI/256-color output, terminal color detection helpers
- `keys` - keyboard/Kitty/modifyOtherKeys/CSI-u/SS3/legacy parsing and matching, default/overridden keybindings
- `fuzzy` - fuzzy matching, wheel scroll, word navigation
- `latex` - LaTeX rendering to Unicode terminal text
- `mermaid` - Mermaid diagrams as Unicode terminal text, a port of lovely-mermaid
- `native` - Blood FFI service linking native clipboard text/image/file paths, native text writes, modifier-key polling, Windows virtual-terminal input, and process-exit restore output
- `terminal` - stdin sequence buffering, Kitty/iTerm2 image protocol helpers, program status/resume, process terminal state, native-platform decisions, write-log/progress helpers
- `tui` - reusable TUI library: components, containers/stacks/layout/scroll/mouse, Markdown, Editor/autocomplete/kill-ring/undo, Loader/Image/overlays, central TUI orchestration, main/alternate screen renderers, process/runtime loops, host actions
- `demo` - main-screen standalone demo executable
- `alt_demo` - alternate-screen standalone demo executable

## Scope

Ported behavior includes Text/TruncatedText/Spacer/Box/Container, Input, Editor with autocomplete/history/undo/kill-ring/paste markers, SelectList, SettingsList, Loader/CancellableLoader, Markdown with LaTeX, Image, MouseRegion, Stack/HStack/VStack, ScrollView and the layout engine, overlays, keybindings, fuzzy matching, terminal image/program-status/stdin APIs, central TUI focus/input/color-query lifecycle, main-screen differential rendering, alternate-screen rendering/search/selection/scroll/mouse and focused-component input, and process terminal runtimes.

The process runtimes use `std.sys.Poll`, `std.sys.Tty`, `std.sys.Stdio`, and `std.sys.Clock` for raw mode, terminal resize, stdin buffering, render timing, flashes, scrollbar/selection timers, progress keepalive timers, and idle stdin drain after exit. If poll setup is unavailable, they fall back to a blocking stdin loop.

Host integrations:

- Native clipboard text, image bytes, and file paths through `tui_native.NativePlatform` on macOS, Windows, and X11 Linux, with bounded CLI/URI-list fallbacks (`pbcopy`/`pbpaste`, `wl-copy`/`wl-paste`, `xclip`, `xsel`, `clip`, PowerShell) and native text writes where supported.
- Native modifier-key polling for Apple Terminal and Windows Shift+Enter normalization, plus `ENABLE_VIRTUAL_TERMINAL_INPUT` on Windows consoles.
- Native process-exit restore output through a C `atexit` hook; runtimes register the active restore sequence and clear it when stopped.
- OS URL opening through `open`, `xdg-open`, or `rundll32`, accepting only validated `http://`, `https://`, and `mailto:` URLs.
- Durable debug/crash log persistence, `PI_TUI_WRITE_LOG` write logging, and `PI_TUI_DEBUG_REDRAW` redraw logging.
- Alternate-screen external copy, pending URL activation, and right-click clipboard paste synthesis into the focused component, with `take_pending_right_click_paste()` still available for observation.

The `terminal/native_platform.blood` prebuild-planning helpers remain as pure decision APIs for port parity; native operations are linked directly through `tui_native` rather than loading `.node` modules.

Language and verification limits:

- macOS and Windows native shims are implemented and statically checked but require their native toolchains/SDKs to build and run; this Linux host verifies the Linux xcb shim and Blood integration.
- X11 clipboard reads are bounded by a 2-second timeout and run synchronously during host-request handling.
- Arbitrary TypeScript closures, theme callbacks, autocomplete providers, and custom component classes are represented by concrete config structs/enums and the closed `Component` enum; Blood does not store closures in fields or dispatch arbitrary trait objects.

## Test

```bash
export PATH="$HOME/.blood/bin:$PATH"
cd packages/tui/blood
blood check
blood lint
blood test
```

Run one package with `blood test utils`, `blood test colors`, `blood test keys`, `blood test fuzzy`, `blood test latex`, `blood test mermaid`, `blood test native`, `blood test terminal`, `blood test tui`, `blood test demo`, or `blood test alt_demo`.

`blood-lint.json` allows `large_copy_struct` for the immutable Copy value types (`MouseEvent`, `OverlayOptions`, `StackEntryOptions`, `StackVisibility`, `TextStyle`) whose field sets are intentionally passed by value across the UI API.

## Run demos

Main screen:

```bash
blood run pi_tui_demo.main
```

Alternate screen:

```bash
blood run pi_tui_alt_demo.main
```

Build native executables with:

```bash
blood build pi_tui_demo.main -o ./pi-tui
blood build pi_tui_alt_demo.main -o ./pi-tui-alt
```
