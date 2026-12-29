# Node extensions

Runs pi's TypeScript and JavaScript extensions in separate Node processes. Without extension files nothing starts and nothing is written.

It also runs [native extensions](../extension/README.md), each in its own process and without Node.

## What a user needs

- Node.js 22.19 or newer on `PATH`, and an installed pi. The app takes pi's own functions and its TypeScript converter from there.
- pi is looked for in `PI_PACKAGE_DIR`, the managed install in the agent folder, the `pi` on `PATH`, and the global `node_modules` next to Node.
- Without Node or pi, or when an extension cannot load, the app says so. It then runs no tool and sends nothing until the extension is fixed or removed and `/reload` is typed. pi exits in this case.
- `--no-extensions` or `-ne` starts the app without any of them, also without those that block or hide something. The built-in Claude provider stays.

## How it works

- Extensions that listen to events share one process. Each other extension starts on first use, in its own process, and stops after five idle minutes. `session_shutdown` is sent first.
- `known-*.json` in `<agent folder>/cache/node-extensions` remembers tools, commands and events until a file of the extension changes. The first time, all unknown extensions are loaded once, and requests wait for that.
- No request and no tool passes before the listening extensions have finished `session_start`.
- A crash ends one process. After three crashes it stays off until `/reload`. Listening extensions that are off block tools and requests.
- An event without any reaction for 15 seconds counts as a crash. Escape ends a tool; a process that ignores it is killed.
- Extension tools ask for approval like built-in ones, also when they replace one.
- When several processes listen to an event, `tool_call`, `tool_result` and `before_agent_start` go through them one after another, so each sees what the ones before changed. Other events go to all at once. All TypeScript listeners count as one, at the place of the first of them.
- Order and name rules are pi's: project, user, packages. The first tool of a name wins, equal commands become `/name:1` and `/name:2`, and built-in commands win.

- A package named like a provider that is built into the app is left out, so `pi-claude-cli` does not run twice.

## Messages

One JSON object per line in both directions, protocol 1. Nothing in it depends on JavaScript.

| From the app | From the extension process |
| --- | --- |
| `start` with folders, state and extensions | `ready` or `failed` |
| `call` of an `event`, `tool`, `command` or `model` | `progress`, `result` |
| `answer` to an `ask` | `ask`: dialogs, session entries, active tools, entries to save |
| `cancel`, `state`, `ping` | `tell`: notices, status, messages, new registrations; `pong` |

Session entries are sent once, without message text. The text follows when an extension reads it.

## Extension API

| Part | State |
| --- | --- |
| `registerTool`, progress, cancel, images in results | works |
| `registerCommand`, `appendEntry`, `exec`, `events`, `getActiveTools`, `setActiveTools`, `getAllTools`, `getCommands`, `getSessionName`, `getThinkingLevel` | works |
| `ui.notify`, `confirm`, `select`, `input`, `editor`, `setStatus`, `setWorkingMessage`, `setEditorText`, `getEditorText` | works |
| `ctx.sessionManager` read functions, `cwd`, `model`, `isIdle`, `waitForIdle`, `abort`, `shutdown`, `reload`, `isProjectTrusted`, `getContextUsage`, `getSystemPrompt` | works |
| Events `session_start`, `session_shutdown`, `session_tree`, `session_compact`, `agent_start`, `agent_end`, `turn_start`, `tool_call`, `tool_result` | works |
| `sendMessage`, `sendUserMessage` | differs: delivered when the agent is idle, never into a running turn |
| `context`, `context_with_system` | differs: handlers can add text to the system prompt, but do not see or change the conversation |
| `before_agent_start` | differs: `systemPromptOptions` starts empty; added sections, messages and a whole `systemPrompt` work |
| `turn_end` | differs: `toolResults` is empty, and returned entries are ignored |
| `tool_result` | differs: `details` and `structuredContent` are not passed on |
| Tool names in events | `run_command` and `list` are called `bash` and `ls`, as in pi |
| `exposure` | differs: `codemode` and `deferred` tools are offered to the model directly, `hidden` ones are not |
| `registerFlag`, `getFlag` | differs: only the default value, the app has no such options |
| `getArgumentCompletions`, `promptSnippet` | ignored |
| `ctx.modelRegistry`, `compact`, `executeTool`, `newSession`, `fork`, `navigateTree`, `switchSession` | missing: throws a clear error |
| All other events, `registerShortcut`, `setModel`, `setThinkingLevel`, `setSessionName`, `setLabel`, `registerMcpServer` | missing: counted in one line at the start, named there after Ctrl+O |
| `ui.custom`, `setWidget`, `setFooter`, `setHeader`, `setEditorComponent`, all renderers | missing |
| `registerProvider`, `unregisterProvider` | works for chat models: model list, key from the environment or `auth.json`, replies, tools, thinking, summaries |
| Providers of extensions | differs: `auth.json` and `models-store.json` are only read, no list is fetched from the network, `/login` does not offer them, `models.json` does not change them, expired OAuth logins are not renewed |
| Virtual models | missing |

What custom drawing needs:

- The process renders lines for a width, the app shows them and sends keys and mouse events back. It needs pi's real `pi-tui` in memory, theme colours, and a place in `ui` for foreign lines. Widgets need the same without keys.

A package function without a stand-in loads pi's real one, at the price of memory. pi's whole package takes about 96 MB.

## Changing the JavaScript

The files in `js` are embedded in `scripts.blood`. After a change run `node coding-agent/blood/node_extensions/js/embed.mjs`. A test fails when they differ.

## Removing it

1. Delete the folder `node_extensions`.
2. Delete `app/node_extensions_feature.blood`, `app/node_extensions_turn.blood`, `app/node_extensions_models.blood`, `app/node_extensions_tests.blood`, `core/session_entries.blood` and `core/session_entries_tests.blood`.
3. Delete these lines:

| File | Lines with |
| --- | --- |
| `workspace.blood` | `node_extensions` |
| `README.md` | `node_extensions` |
| `app/package.blood` | `pi_node_extensions` |
| `app/state.blood` | `node_extensions_feature` |
| `app/features.blood` | `start_node_extensions`, `poll_node_extensions`, `stop_node_extensions`, `run_node_command`, `answer_node_request` |
| `app/resources_feature.blood` | `push_node_commands`, `reload_node_extensions` |
| `app/settings_feature.blood` | `waits_for_node_model` |
| `app/external_feature.blood` | `serves_node_model` |
| `app/startup_sections.blood` | `push_node_section` |
| `app/chrome_feature.blood` | `node_status_text` |
| `app/compaction_feature.blood` | `add_node_context`, `wait_for_node_extensions` |
| `app/mcp_feature.blood` | `filter_node_result` |
| `app/runtime.blood` | `checked_node_call`, `execute_node_tool`, `filter_node_result`, `begin_node_turn`, `finish_node_turn`, and the whole `if app.prepare_node_request()` block |

4. In `app/features.blood` replace `app.with_node_tools(tools)` with `tools`. In `app/runtime.blood` replace `_ => app.answer_node_event(event),` with `_ => (),`.

`Settings.scope_json` in `settings/api.blood` and `status` in `ui/footer.blood` are then unused and harmless. So are the wider `needs` and `mut result` of `finish_mcp_call`.
