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
- `app` (`pi_coding_agent`) - TUI event loop integration: polling stdin, provider streaming, tool approval and execution loop, host clipboard/URL actions, native input/exit-restore hooks, write logging, session save/resume, and the `pi_coding_agent.main` entry point.

The Blood workspace manifest is `packages/workspace.blood`; external Blood dependencies are locked in `packages/package.lock`.

## Provider configuration

Defaults to the deterministic faux provider with no network access or credentials. Set `PI_CODING_PROVIDER` to a catalog profile such as `openai`, `anthropic`, `google`, `mistral`, `google-vertex`, `google-ai-ultra`, `openai-codex`, `openrouter`, `amazon-bedrock`, `radius`, or the combined `openai-compatible` endpoint. Provider credentials resolve from provider environment variables (for example `OPENAI_API_KEY`, `ANTHROPIC_API_KEY`, `GEMINI_API_KEY`, `MISTRAL_API_KEY`, `RADIUS_API_KEY`) and the Blood auth store at `$PI_BLOOD_AGENT_DIR/auth.json` (default `~/.pi-coding-agent/auth.json`).

| Variable | Meaning |
| --- | --- |
| `PI_CODING_PROVIDER` | `faux` (default), `openai-compatible`, or any catalog provider profile id |
| `PI_CODING_MODEL` | Model id (defaults per provider) |
| `PI_FAUX_SCENARIO` | `auto` (default), `welcome`, `code-edit`, `tool-approval`, `error`, `long-streaming` |
| `OPENAI_BASE_URL` | OpenAI / OpenAI-compatible base URL (default `https://api.openai.com/v1`) |
| `ANTHROPIC_BASE_URL`, `GEMINI_BASE_URL`, `MISTRAL_BASE_URL`, `PI_CODING_BASE_URL` | Provider-specific or universal base URL overrides |
| `OPENAI_API_KEY` | Bearer token for OpenAI / OpenAI-compatible requests |
| `PI_BLOOD_AGENT_DIR` | Blood config root for `auth.json` and cached discovered models. Defaults to `~/.pi-coding-agent`. A folder inside `.pi` is refused and the default is used. `PI_CODING_AGENT_DIR` is ignored |
| `PI_CODING_API` | Optional API dialect override (`openai-responses`, `anthropic-messages`, `pi-messages`, ...) |
| `PI_CODING_WORKSPACE` | Workspace root used for file tools and session storage (default `.`) |
| `PI_CODING_SESSION_DIR` | Session directory override (default `<workspace>/.pi-coding-sessions`) |
| `PI_CODING_SESSION_FORMAT` | Format for new sessions: `binary` (default) or `jsonl` |
| `PI_CODING_AUTO_APPROVE` | Enable tool auto-approval (`1`/`true`/`on`) |
| `PI_CODING_SHOW_THINKING` | Show thinking sections (`1`/`true`/`on`, default on) |
| `PI_CODING_SHOW_TOOL_DETAILS` | Show tool detail text (default on) |
| `PI_CODING_TIMEOUT_MS` / `PI_PROVIDER_TIMEOUT_MS` | Request timeout override |
| `PI_CODING_MAX_RETRIES` / `PI_PROVIDER_MAX_RETRIES` | Retry count override |
| `PI_TUI_WRITE_LOG` | Optional file path or directory for terminal write logging |

Requests select the transport from the resolved model API: OpenAI-compatible sends `stream: true` with `stream_options.include_usage`; each other driver serializes its native request and parses native SSE/EventStream events, assembling text, thinking, tool calls, usage, and terminal reasons. Retryable failures retry before any output event is emitted. `/models` lists the catalog plus discovered models; `/models refresh` fetches `<baseUrl>/models` (or the provider-specific endpoint), caches the result under `$PI_BLOOD_AGENT_DIR/models-cache/`, and falls back to that cache when refresh fails.

## Tools and approval

- `list` and `read` are read-only and run without approval.
- `write`, `edit`, and `run_command` require confirmation unless `PI_CODING_AUTO_APPROVE=1` or auto-approve is enabled in settings.
- File paths are lexically confined to the configured workspace; symlink escapes are rejected.
- Command execution and file reads are bounded; tool output/diffs are recorded in the session.

## Session persistence

Sessions are stored under `<workspace>/.pi-coding-sessions/` as append-only binary logs (`<id>.pi-session`), so a save writes only new entries. When the binary file cannot be created, or `PI_CODING_SESSION_FORMAT=jsonl` is set, the app writes JSONL (`<id>.pi-session.jsonl`) instead. Both formats can be opened whichever is the default. Older `.json` session files are left untouched but are not listed. Each saved session includes messages, thinking, tool calls/results, workspace/model metadata, timestamps, token totals, and cost. The `/sessions` overlay lists and resumes saved sessions; `/new` and `/clear` start fresh sessions. `/tree` switches branch or goes back to an earlier prompt, `/fork` starts a new session from an earlier prompt, `/clone` continues in a copy, and `/export [path]` and `/import <path>` write and read JSONL files. An open session is locked: a second app can read it but not write it.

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

## Limits

- Provider cancellation is observed between stream events and during retries/waits; a stalled TCP connection is bounded by the request timeout rather than interrupted immediately by keyboard input.
- macOS and Windows native shims are implemented and statically reviewed but require those platforms to compile and run.
- All real provider paths were verified against local HTTP/SSE/EventStream mocks, not live paid provider endpoints. Sign-in flows were verified against local mocks only. AWS profiles that use SSO or roles, and Google credential files, are not supported.
