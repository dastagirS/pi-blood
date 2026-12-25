# Pi Coding Agent in Blood

Full coding-agent-style application built on the pure-Blood alternate-screen TUI library (`pi_tui`). The application streams model output, renders a Markdown transcript with thinking/tool cards, executes workspace-confined tools with approval prompts, persists sessions as append-only binary logs, and supports a deterministic faux provider plus the multi-provider Blood streaming stack with a provider/model catalog and credential resolution.

## Workspace packages

- `provider` (`pi_provider`) - model/request types, multi-provider configuration and model resolution, a 44-provider/1,759-model catalog, Blood-owned `auth.json` credential resolution, OAuth credential records, deterministic faux scenarios, and SSE/EventStream drivers for OpenAI Chat Completions, OpenAI Responses, Azure OpenAI Responses, OpenAI Codex Responses, Anthropic Messages, Google Generative AI, Google Vertex, Google Interactions, Bedrock ConverseStream, Mistral Conversations, and pi-messages over the official `http`/`http.tls` packages, with retries, timeouts, cancellation, usage and cost accounting.
- `tools` (`pi_agent_tools`) - tool JSON schemas and argument validation, approval metadata, workspace-confined `list`, `read`, `write`, `edit`, and `run_command` execution with bounded input/output and diff results.
- `core` (`pi_coding_core`) - app config/env loading, system prompts, `AgentSession` message/token/cost state, `SessionStore` persistence as an append-only binary log with a JSONL fallback, slash-command parsing and builtins.
- `ui` (`pi_coding_ui`) - `CodingUi` over `pi_tui.TuiAltScreen`: header/footer chrome, scrollable transcript, Markdown assistant/user rendering, thinking sections, tool cards, composer editor with autocomplete, loader, flash, overlays (settings/models/sessions/help/approval), mouse, and input routing.
- `command` (`pi_agent_command`) - shell commands with live output, cancellation and process-group cleanup.
- `compaction` (`pi_agent_compaction`) - context estimates, cut points and summaries for long conversations.
- `resources` (`pi_agent_resources`) - context files, skills, prompt templates, themes and project trust.
- `login` (`pi_agent_login`) - API key, browser and device sign-in, token renewal and logout.
- `mcp` (`pi_agent_mcp`) - MCP servers over stdio and streamable HTTP.
- `claude_cli` (`pi_claude_cli`) - the `pi-claude-cli` provider, which runs models through an installed Claude Code. See its `README.md`.
- `node_extensions` (`pi_node_extensions`) - pi's TypeScript and JavaScript extensions in separate Node processes. See its `README.md`.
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
| `PI_CODING_SESSION_FORMAT` | Format for new sessions: `binary` (default) or `jsonl` |
| `PI_CODING_AUTO_APPROVE` | Enable tool auto-approval (`1`/`true`/`on`) |
| `PI_CODING_SHOW_THINKING` | Show thinking sections (`1`/`true`/`on`, default on) |
| `PI_CODING_SHOW_TOOL_DETAILS` | Show tool detail text (default on) |
| `PI_CODING_TIMEOUT_MS` / `PI_PROVIDER_TIMEOUT_MS` | Request timeout override |
| `PI_CODING_MAX_RETRIES` / `PI_PROVIDER_MAX_RETRIES` | Overrides `retry.maxRetries`, the number of times a failed reply is asked for again |
| `PI_TUI_WRITE_LOG` | Optional file path or directory for terminal write logging |

Requests select the transport from the resolved model API: OpenAI-compatible sends `stream: true` with `stream_options.include_usage`; each other driver serializes its native request and parses native SSE/EventStream events, assembling text, thinking, tool calls, usage, and terminal reasons. A reply that fails with a passing error is asked for again after 2, 4 and 8 seconds, also when part of it was already shown; Escape stops the wait. `retry.enabled`, `retry.maxRetries`, `retry.baseDelayMs` and `retry.maxAgentDelayMs` change this. Usage limits, quota and billing errors are never retried. `retry.provider.maxRetries` (default 0) also resends a refused request inside each attempt and follows `Retry-After` up to `retry.provider.maxRetryDelayMs`; Bedrock, Mistral and pi-messages ignore it. A reply that ends without a finish reason is an error, and its tool calls never run. For OpenAI-compatible servers that never send one, set `"compat": { "supportsFinishReason": false }` in `models.json`. `/models` lists the catalog plus discovered models; `/models refresh` fetches `<baseUrl>/models` (or the provider-specific endpoint), caches the result under `models-cache/` in the agent folder, and falls back to that cache when refresh fails.

## Tools and approval

- `list` and `read` are read-only and run without approval.
- `write`, `edit`, and `run_command` require confirmation unless `PI_CODING_AUTO_APPROVE=1` or auto-approve is enabled in settings.
- At the question, No or `n` refuses only that tool. Escape and Ctrl+C refuse it and stop the turn; Ctrl+C twice or Ctrl+D quits. MCP tools ask the same question.
- Tool calls of a reply cut off at the output token limit never run and never ask. Each gets an error result, and the model can send them again.
- Commands you type yourself with `!` or `!!` run without a question (see below). Tool calls cannot start them.
- File paths are lexically confined to the configured workspace; symlink escapes are rejected.
- Command execution and file reads are bounded; tool output/diffs are recorded in the session.

## Shell mode

- `!command` runs in the workspace folder. The model sees the command and its output with the next request.
- `!!command` runs the same way, but the model never gets it. It is saved in the session and included in exports.
- Escape stops the command and its child processes. During a reply, the first Escape stops the reply and the next one the command.
- Only one command runs at a time. A command typed during a reply starts at once, and its result is added when the reply ends.
- Output over 2,000 lines or 50 KB is cut to its end, and the full output is kept in a private file in the temporary folder.
- `shellPath` and `shellCommandPrefix` in `settings.json` apply to typed commands only. Without `shellPath`, Windows uses `cmd`, not Git Bash as the TypeScript pi does.

## Session persistence

Quitting or suspending prints nothing to the terminal; `/resume` reopens the chat. Unlike the TypeScript pi, there is no `fullscreenExitOutput` setting.

Sessions are stored in the TypeScript pi's sessions folder as append-only binary logs (`<id>.pi-session`), so a save writes only new entries. A file is created once the session has a message or a name. When the binary file cannot be created, or `PI_CODING_SESSION_FORMAT=jsonl` is set, the app writes JSON lines (`<id>.pi-session-lines`) instead. Both formats can be opened whichever is the default. The TypeScript pi does not list either of them. Its own `.jsonl` sessions are listed by `/resume` and open as copies; the original files are never changed. Sessions saved earlier in `<workspace>/.pi-coding-sessions/` are not listed unless `PI_CODING_SESSION_DIR` points to that folder. Each saved session includes messages, thinking, tool calls/results, workspace/model metadata, timestamps, token totals, and cost. `/resume` lists, searches, renames and deletes sessions, `/name` names the open one and `/session` shows its details; `/new` and `/clear` start fresh sessions. `/tree` switches branch or goes back to an earlier prompt, `/fork` starts a new session from an earlier prompt, and `/clone` continues in a copy. `/export [path]` writes an HTML page, or a JSONL file for the TypeScript pi when the path ends in `.jsonl`. It never replaces a saved session. `/import <path>` opens a JSONL session as a copy. `/share` uploads the session after you confirm, and `/bug` prepares a report and sends nothing before the final choice. An open session is locked: a second app can read it but not write it.

## Build and run

```bash
export PATH="$HOME/.blood/bin:$PATH"
cd packages
blood check
blood test
blood build coding-agent/blood/app --release -o ../coding-agent/blood/bin/pi-coding-agent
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

## Comparing the screen with Pi

`screen-compare` runs this app and the TypeScript pi from this checkout with a local mock model and the same keys. It compares every character, colour and background. It needs Node.js, Python 3, `npm install --ignore-scripts` at the repository root and a built app.

```bash
node packages/coding-agent/blood/screen-compare/compare.mjs --known --summary
```

- Names such as `model` or `reply` run only those scenarios. `--list` shows all of them.
- `--known` ignores the logo, context percentages and hints for features this app does not have.
- `--size 80x24`, `--theme light` and `--blood <path>` change the window, the theme and the app. `--show` prints both screens.
- Everything runs in a temporary folder, never in `~/.pi`.

At 120x40, 61 of 87 screens match with `--known`, and 3 of 87 without it.

## Limits

- macOS and Windows native shims are implemented and statically reviewed but require those platforms to compile and run.
- All real provider paths were verified against local HTTP/SSE/EventStream mocks, not live paid provider endpoints. Sign-in flows were verified against local mocks only. AWS profiles that use SSO or roles, and Google credential files, are not supported.
