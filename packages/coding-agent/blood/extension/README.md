# Native extensions

An extension can be a program written in Blood. The app starts it directly, without Node and without an installed pi. TypeScript extensions keep working, also next to native ones. Pi Blood is the only app that runs native extensions; pi ignores the files.

## Where the file goes

The name ends in the system it was built for: `.darwin-arm64`, `.darwin-x64`, `.linux-arm64` or `.linux-x64`.

| Files | What runs |
| --- | --- |
| `extensions/name/index.darwin-arm64` | the native one |
| `extensions/name.darwin-arm64` | the native one |
| `index.darwin-arm64` next to `index.ts` | the native one here, `index.ts` on every other system and in pi |

- The app does not compare the two. Build again after changing the TypeScript file, or remove the native one.
- Project extensions need trust, `-ne` leaves all extensions out, and settings that switch off `index.ts` also switch off its native build.
- When a native extension fails there is no change to TypeScript: a call could run twice, or a check could be skipped.

## Writing one

`mock` is a complete example. An extension provides a layer of `pi_extension.Extension` and calls `serve`:

- `describe`: tools, commands and events. It is remembered until the file changes, so it has to be the same on every start.
- `run_tool`, `run_command`, `handle_event`: called one at a time.
- `handle_screen`: what happens to a widget or window. Leave it out when nothing is drawn.
- `notify`, `set_status`, `show_progress`, `app_state`, `is_cancelled`: the way back to the app.

Rules:

- Long work calls `is_cancelled` now and then. Without it Escape kills the process, and a command or an event is ended after 15 seconds.
- Nothing but the library may write to the standard output. The standard error is free.
- An extension that names an event runs as long as the app. Any other starts on first use and stops after five idle minutes.

### Widgets and windows

`open_screen` opens a widget (`Above`, `Below`) or a window (`Editor`, `Overlay`) and returns its number. Everything else comes to `handle_screen`, also one at a time:

| Event | What to do |
| --- | --- |
| `Size` | Draw for `width` columns with `draw_screen`. It comes first, on every new size and when the colours change |
| `Key`, `Mouse` | Change something and draw again. The library tells the app that the input was handled |
| `Focus` | Nothing, unless the drawing shows it |
| `Closed` | The app closed the screen, or refused it |

```blood
fn handle_screen(screen: u64, event: pi_extension.ScreenEvent) {
    match event {
        .Size { width, .. } => pi_extension.draw_screen(screen, [pi_extension.colored("accent", "$width columns")]),
        .Key { data } => if data == "q" { pi_extension.close_screen(screen) },
        _ => (),
    }
}
```

- `draw_screen` takes all lines and sends the changed ones. Drawings that come faster than every 16 ms are joined; after an input the last one is sent at once.
- A tool or command that draws while it works has to call `is_cancelled` now and then, which also sends waiting drawings.
- `set_screen_options`, `set_screen_hidden`, `focus_screen` and `close_screen` change an open screen.
- At most 32 screens are open at once, with 1,000 lines each and 64 KB per line. The rest is cut.
- A window that takes longer than a second for a key can be closed by the user with Ctrl+C.

In the example, `/mock window` opens a list that the arrow keys move in and Escape closes, and `/mock widget` shows or removes a line above the editor.

Build and install the example from `packages`, then type `/reload` in the app:

```sh
mkdir -p ~/.pi/agent/extensions/mock
blood build pi_mock_extension.main --release -o ~/.pi/agent/extensions/mock/index.darwin-arm64
```

## Missing

Dialogs, session entries, messages to the model, providers, and the event data that Node extensions fetch when they read it. The messages are the ones in [`node_extensions`](../node_extensions/README.md#messages).
