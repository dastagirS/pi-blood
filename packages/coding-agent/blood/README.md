# Pi Coding Agent in Blood

Full coding-agent-style application built on the pure-Blood alternate-screen TUI library (`pi_tui`). The application streams model output, renders a Markdown transcript with thinking/tool cards, executes pi's tools with optional approval prompts, saves sessions in the JSONL files of the TypeScript pi, and supports a deterministic faux provider plus the multi-provider Blood streaming stack with a provider/model catalog and credential resolution.

## Workspace packages

- `provider` (`pi_provider`) - model/request types, multi-provider configuration and model resolution, a 44-provider/1,759-model catalog, Blood-owned `auth.json` credential resolution, OAuth credential records, deterministic faux scenarios, and SSE/EventStream drivers for OpenAI Chat Completions, OpenAI Responses, Azure OpenAI Responses, OpenAI Codex Responses, Anthropic Messages, Google Generative AI, Google Vertex, Google Interactions, Bedrock ConverseStream, Mistral Conversations, and pi-messages over the official `http`/`http.tls` packages, with retries, timeouts, cancellation, usage and cost accounting.
- `tools` (`pi_agent_tools`) - tool JSON schemas and argument validation, approval metadata, and pi's `read`, `bash`, `edit`, `write`, `ls`, `grep` and `find` with its texts, limits and details.
- `search` (`pi_agent_search`) - the engine of `grep` and `find`, with ignore files and several searching tasks, without ripgrep or fd.
- `cli` (`pi_agent_cli`) - pi's command-line options and help texts.
- `packages` (`pi_agent_packages`) - `pi install`, `remove`, `update`, `list` and `config`.
- `core` (`pi_coding_core`) - app config/env loading, `AgentSession` message/token/cost state, `SessionLog` saving to pi's JSONL session files, slash-command parsing and builtins.
- `ui` (`pi_coding_ui`) - `CodingUi` over `pi_tui.TuiAltScreen`: header/footer chrome, scrollable transcript, Markdown assistant/user rendering, thinking sections, tool cards, composer editor with autocomplete, loader, flash, overlays (settings/models/sessions/help/approval), mouse, and input routing.
- `command` (`pi_agent_command`) - shell commands with live output, cancellation and process-group cleanup.
- `compaction` (`pi_agent_compaction`) - context estimates, cut points and summaries for long conversations.
- `resources` (`pi_agent_resources`) - the system prompt as pi builds it, context files, skills, prompt templates, themes and project trust.
- `login` (`pi_agent_login`) - API key, browser and device sign-in, token renewal and logout.
- `mcp` (`pi_agent_mcp`) - MCP servers over stdio and streamable HTTP.
- `claude_cli` (`pi_claude_cli`) - the `pi-claude-cli` provider, which runs models through an installed Claude Code. See its `README.md`.
- `node_extensions` (`pi_node_extensions`) - pi's TypeScript and JavaScript extensions in separate Node processes. See its `README.md`.
- `extension` (`pi_extension`) - library for native extensions written in Blood, with an example in `extension/mock`. See its `README.md`.
- `settings` (`pi_agent_settings`) - `settings.json` for the user and the project, with defaults, migrations and locked saving.
- `export` (`pi_agent_export`) - HTML pages, session sharing and bug reports.
- `assets` (`pi_agent_assets`) - the HTML export files and the changelog, embedded in the binary.
- `app` (`pi_coding_agent`) - TUI event loop integration: polling stdin, provider streaming, tool approval and execution loop, host clipboard/URL actions, native input/exit-restore hooks, write logging, session save/resume, and the `pi_coding_agent.main` entry point.

The Blood workspace manifest is `packages/workspace.blood`; external Blood dependencies are locked in `packages/package.lock`.

## Provider configuration

Defaults to the deterministic faux provider with no network access or credentials. Set `PI_CODING_PROVIDER` to a catalog profile such as `openai`, `anthropic`, `google`, `mistral`, `google-vertex`, `google-ai-ultra`, `openai-codex`, `openrouter`, `amazon-bedrock`, `radius`, or the combined `openai-compatible` endpoint. Provider credentials resolve from provider environment variables (for example `OPENAI_API_KEY`, `ANTHROPIC_API_KEY`, `GEMINI_API_KEY`, `MISTRAL_API_KEY`, `RADIUS_API_KEY`) and `auth.json` in the agent folder (default `~/.pi/agent/auth.json`), which is shared with the TypeScript pi.

| Variable | Meaning |
| --- | --- |
| `PI_CODING_PROVIDER` | `faux` (default), `openai-compatible`, or any catalog provider profile id |
| `PI_CODING_MODEL` | Model id (defaults per provider) |
| `PI_FAUX_SCENARIO` | `auto` (default), `welcome`, `code-edit`, `tool-approval`, `error`, `long-streaming` |
| `OPENAI_BASE_URL` | OpenAI / OpenAI-compatible base URL (default `https://api.openai.com/v1`) |
| `ANTHROPIC_BASE_URL`, `GEMINI_BASE_URL`, `MISTRAL_BASE_URL`, `PI_CODING_BASE_URL` | Provider-specific or universal base URL overrides |
| `OPENAI_API_KEY` | Bearer token for OpenAI / OpenAI-compatible requests |
| `PI_CODING_AGENT_DIR` | Agent folder for `auth.json`, `settings.json`, `trust.json`, `mcp.json`, `keybindings.json`, sessions and cached discovered models. Defaults to `~/.pi/agent`, as in the TypeScript pi |
| `PI_CODING_API` | Optional API dialect override (`openai-responses`, `anthropic-messages`, `pi-messages`, ...) |
| `PI_CODING_WORKSPACE` | Workspace root used for file tools and session storage (default `.`) |
| `PI_CODING_SESSION_DIR` | Session directory override for this app only. Wins over the two TypeScript options below |
| `PI_CODING_AGENT_SESSION_DIR` | Session directory, as in the TypeScript pi. Wins over the `sessionDir` setting. Default: `<agent folder>/sessions/--<workspace path with dashes>--` |
| `PI_CODING_AUTO_APPROVE` | Set to `0` to be asked before `write`, `edit`, `bash`, MCP and extension tools run. Default: on, as the TypeScript pi has no such question |
| `PI_CODING_SHOW_THINKING` | Show thinking sections (`1`/`true`/`on`, default on) |
| `PI_CODING_SHOW_TOOL_DETAILS` | Show tool detail text (default on) |
| `PI_CODING_TIMEOUT_MS` / `PI_PROVIDER_TIMEOUT_MS` | Longest silence of a provider, instead of `httpIdleTimeoutMs` in `settings.json` (5 minutes). A reply may take longer in total |
| `PI_CODING_MAX_RETRIES` / `PI_PROVIDER_MAX_RETRIES` | Overrides `retry.maxRetries`, the number of times a failed reply is asked for again |
| `PI_TUI_WRITE_LOG` | Optional file path or directory for terminal write logging |

Requests select the transport from the resolved model API: OpenAI-compatible sends `stream: true` with `stream_options.include_usage`; each other driver serializes its native request and parses native SSE/EventStream events, assembling text, thinking, tool calls, usage, and terminal reasons. A reply that fails with a passing error is asked for again after 2, 4 and 8 seconds, also when part of it was already shown; Escape stops the wait. `retry.enabled`, `retry.maxRetries`, `retry.baseDelayMs` and `retry.maxAgentDelayMs` change this. Usage limits, quota and billing errors are never retried. `retry.provider.maxRetries` (default 0) also resends a refused request inside each attempt and follows `Retry-After` up to `retry.provider.maxRetryDelayMs`; Bedrock, Mistral and pi-messages ignore it. A reply that ends without a finish reason is an error, and its tool calls never run. For OpenAI-compatible servers that never send one, set `"compat": { "supportsFinishReason": false }` in `models.json`. `/models` lists the catalog plus discovered models; `/models refresh` fetches `<baseUrl>/models` (or the provider-specific endpoint), caches the result under `models-cache/` in the agent folder, and falls back to that cache when refresh fails.

## Tools and approval

- `read`, `ls`, `grep` and `find` only read and run without approval.
- Quitting does not wait for MCP servers. The app hands them to a second process of itself (`--close-mcp-servers`), which closes all of them at the same time, kills local ones that do not stop after about 2.5 seconds and ends after 10 seconds at most. If that process does not take over, the app closes them itself.
- Tools run without asking, as in the TypeScript pi. With `PI_CODING_AUTO_APPROVE=0`, or auto-approve turned off in `/settings`, `write`, `edit`, `bash`, MCP and extension tools ask first.
- At the question, No or `n` refuses only that tool. Escape and Ctrl+C refuse it and stop the turn; Ctrl+C twice or Ctrl+D quits. MCP tools ask the same question.
- Tool calls of a reply cut off at the output token limit never run and never ask. Each gets an error result, and the model can send them again.
- Commands you type yourself with `!` or `!!` run without a question (see below). Tool calls cannot start them.
- File tools take any path, as in pi: relative to the workspace, absolute, with `~` or as a `file://` address. Links are followed. The question before `write` and `edit` shows the real path. Pipes and devices are refused.
- Command execution and file reads are bounded; tool output/diffs are recorded in the session.

## Command line

The options and commands are those of the TypeScript pi 1.11.0. `--help` lists them.

- `-p` prints one reply, and `--mode json` and `--mode rpc` serve other programs.
- `--continue`, `--resume`, `--session` and `--fork` choose a session.
- `install`, `remove`, `update`, `list` and `config` manage packages, `auth` logins and `mcp` MCP servers.
- `grep` and `find` are off by default, as in pi. Turn them on with `--tools +grep,+find` or `defaultTools` in `settings.json`.
- `pi update self` never touches an installed TypeScript pi and ends with an error, as do `--tui-mode regular` and `-e` with an npm or git address.
- `/settings` shows only what this app applies. The regular TUI mode is missing.
- Mermaid code blocks of messages and summaries are drawn as in the TypeScript pi, by `packages/tui/blood/mermaid`. The `Mermaid diagrams` row in `/settings` chooses `off`, `final` or `streaming`. One message draws at most 128 KB of diagram code; what is over that stays a code block.
- Prompt caches are kept warm as in the TypeScript pi: shortly before the cache ends, the last request is sent again with one token of output, when that is expected to save money. This is on by default and costs money. "Cache warming" in `/settings` turns it off or limits it to running replies, and `/session` shows what comes next. Only models with a known cache lifetime are warmed: Claude with an Anthropic or Copilot login, Radius, and models with `promptCache` in `models.json`. Prompts of Claude are marked for the cache with Anthropic, OpenRouter and Bedrock. Extensions cannot change the decision.
- Cache misses are counted on the open branch only, not across all branches of the session file.
- Newer model lists come from `pi.dev`, as in the TypeScript pi: at the start, in `/model` and `/scoped-models`, after `/login`, and with `pi update --models`. They are kept in the shared `models-store.json`. Radius' own list is not fetched. `PI_OFFLINE=1` turns this off.
- After an update the chat shows what is new, or one line with "Collapse changelog" in `/settings`. Changelogs of extensions are not shown.
- At the start the app looks in the background for a newer pi, for newer npm and git packages and for a tmux that swallows keys, and says so in the chat. It does not offer `pi update` for itself. `PI_SKIP_VERSION_CHECK=1` turns off the question for a newer pi, `PI_OFFLINE=1` also the one for packages.
- `powershell`, `codemode` and tool search are missing. Tools of extensions that ask for a grammar are sent as normal tools.

## Commands while the agent works

Commands and keys of the app work during a reply, a tool, a retry and `/compact`, as in the TypeScript pi. Pickers open while the work goes on, and Escape closes only the picker. A new model or thinking level counts from the next request. `/new`, `/clone`, `/compact` and a choice in `/fork`, `/resume`, `/tree` or `/import` stop the work first. `/reload` has to wait. Queued prompts go back into the editor when another session opens; the TypeScript pi drops them.

## MCP servers

- `/mcp` lists the servers of `mcp.json` and manages each: sign in, tools, reconnect, sign out, exposure, enable and disable. The list updates while servers connect, and Escape goes back one step.
- Enable, disable and exposure are saved as in the TypeScript pi: to the `mcp.json` that defines the server, or to the project's `.pi/mcp.json` when that overrides it. In a trusted project, a global server can be enabled or disabled there alone. Other content of the file stays.
- `/mcp login`, `/mcp logout` and `/mcp reconnect` take a server name and complete it.
- As `codemode` and tool search are missing, `codemode` and `deferred` offer the tools directly, like `direct`. Only `hidden` takes them away.
- At most 64 tools or 128 KB of descriptions are offered. The app names the tools it leaves out.

## Shell mode

- `!command` runs in the workspace folder. The model sees the command and its output with the next request.
- `!!command` runs the same way, but the model never gets it. It is saved in the session and included in exports.
- Escape stops the command and its child processes. During a reply, the first Escape stops the reply and the next one the command.
- Only one shell command runs at a time. One typed during a reply starts at once, and its result is added when the reply ends.
- Output over 2,000 lines or 50 KB is cut to its end, and the full output is kept in a private file in the temporary folder.
- `shellPath` and `shellCommandPrefix` in `settings.json` apply to typed commands and to the `bash` tool. Without `shellPath`, Windows uses `cmd`, not Git Bash as the TypeScript pi does.

## Session persistence

Quitting or suspending prints nothing to the terminal; `/resume` reopens the chat. Unlike the TypeScript pi, there is no `fullscreenExitOutput` setting.

Sessions are `.jsonl` files in the TypeScript pi's sessions folder and format, so both apps can open them. A file is created with the first message, and a save only adds to its end. Files of the older format versions 1 and 2 are brought to version 3 when they are opened, as pi does. Each saved session includes messages, thinking, tool calls/results, workspace/model metadata, timestamps, token totals, and cost. `/resume` lists, searches, renames and deletes sessions, `/name` names the open one and `/session` shows its details; `/new` and `/clear` start fresh sessions. `/tree` switches branch or goes back to an earlier prompt, `/fork` starts a new session from an earlier prompt, and `/clone` continues in a copy. `/export [path]` writes an HTML page, or a JSONL file for the TypeScript pi when the path ends in `.jsonl`. It never replaces a saved session. `/import <path>` copies a JSONL session into the sessions folder and opens it there; one that is already in the folder is opened in place. `/share` uploads the session after you confirm, and `/bug` prepares a report and sends nothing before the final choice. An open session is locked against other copies of this app. The TypeScript pi does not use that lock; if it adds to an open session, this app stops saving to it and says so.

## Build and run

```bash
export PATH="$HOME/.blood/bin:$PATH"
cd packages
blood check
blood test
blood build coding-agent/blood/app --release --opt s -o ../coding-agent/blood/bin/pi-coding-agent
```

```bash
./coding-agent/blood/bin/pi-coding-agent
```

The binary links native clipboard/modifier/exit-restore integration through `tui_native`, the same Blood FFI package used by the standalone TUI executables.

## Verification

- Workspace suite: `blood test --all-reaching` from `packages/`.
- Package checks: `blood check --all-errors` from `packages/`.
- Lint: `blood lint` from `packages/` reports warnings and advice, no errors.
- End-to-end PTY smoke checks verified alternate-screen enter/exit, faux streaming, tool approval writing `faux-demo.txt`, session persistence, model refresh/cache fallback, and all provider drivers against local SSE/EventStream mock servers (auth headers, request payloads, rendered responses, usage totals, pi-messages tool-call round trip).

## Test suite

`suite` runs the built app in a test terminal with a local mock model. It presses keys, reads the screen and compares every character, colour and background with saved results of the TypeScript pi. It covers screens, windows of extensions, command-line options, print, JSON and RPC modes, tools, sessions, packages, sign-in and quitting.

```sh
node packages/coding-agent/blood/suite/run.mjs
```

It takes about 2 minutes. `suite/README.md` tells how to choose tests, write one, and move to a newer pi.

## Limits

- A click on a link opens it as in pi, except in windows and widgets of extensions, where the click only reaches the extension.
- macOS and Windows native shims are implemented and statically reviewed but require those platforms to compile and run.
- All real provider paths were verified against local HTTP/SSE/EventStream mocks, not live paid provider endpoints. Sign-in flows were verified against local mocks only. AWS profiles that use SSO or roles, and Google credential files, are not supported.
