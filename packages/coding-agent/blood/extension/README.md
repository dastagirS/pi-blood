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
- `notify`, `set_status`, `show_progress`, `app_state`, `is_cancelled`: the way back to the app.

Rules:

- Long work calls `is_cancelled` now and then. Without it Escape kills the process, and a command or an event is ended after 15 seconds.
- Nothing but the library may write to the standard output. The standard error is free.
- An extension that names an event runs as long as the app. Any other starts on first use and stops after five idle minutes.

Build and install the example from `packages`, then type `/reload` in the app:

```sh
mkdir -p ~/.pi/agent/extensions/mock
blood build pi_mock_extension.main --release -o ~/.pi/agent/extensions/mock/index.darwin-arm64
```

## Missing

Dialogs, session entries, messages to the model, providers, custom drawing, and the event data that Node extensions fetch when they read it. The messages are the ones in [`node_extensions`](../node_extensions/README.md#messages).
