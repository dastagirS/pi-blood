# pi_claude_cli

Model provider `pi-claude-cli`: it serves model calls through the Claude Code CLI on the user's Claude login. pi owns the prompt, the tools and the conversation. A port of [pi-claude-cli](https://github.com/dmmulroy/pi-claude-cli) at 04f4c18 (MIT, see `LICENSE`).

macOS and Linux only, Claude Code 2.1.265 or newer. Log in with `claude auth login`; this package never reads, stores or logs the login. `/login` does not list the provider.

| Command | Does |
| --- | --- |
| `/pi-claude-cli-status` | shows the login and whether an update is out |
| `/pi-claude-cli-models` | asks for the account's models again |
| `/pi-claude-cli-update` | offers `claude update`, which runs only after a yes |

| Variable | Meaning |
| --- | --- |
| `PI_CLAUDE_CLI_COMMAND` | the executable, a path or a name on `PATH` (default `claude`) |
| `PI_CLAUDE_CLI_CONFIG_DIR` | its `CLAUDE_CONFIG_DIR` |
| `PI_CLAUDE_CLI_ALLOW_USAGE_CREDITS` | `1` allows calls that are charged to usage credits |
| `PI_CLAUDE_CLI_TRACE` | no effect, because tracing is not ported |

## When the CLI is started

Nothing is started before the first screen. The app only looks for the executable and reads its own small state files.

- Provider not selected, CLI installed: `claude auth status` about two seconds after the start, only when the last answer is older than a day. Nothing else.
- Provider selected, now or later: about two seconds afterwards `auth status` and `--version`. The model question and npm follow when their answers are older than a day; the model question also after a CLI update.
- First model call: `--version`, if it is not known yet.
- `PI_OFFLINE` stops the background model question and every npm request.

State is kept in `$XDG_STATE_HOME/pi-claude-cli` or `~/.local/state/pi-claude-cli`: login state and plan, model list, published versions.

## What retires a process

A process stays alive during a tool call and between turns. At most four wait. These events end one:

- one hour without a new turn, or 30 minutes inside a tool call
- a fifth waiting process: the longest waiting goes, one outside a tool call first
- changed history: `/tree`, `/fork`, `/clone`, `/new`, another session, compaction, an edited message
- another model, system prompt (also a new system message) or workspace folder
- a reply of another provider in between
- tool results that are not exactly the awaited ones, or one the CLI would shorten (over 500,000 characters, errors over 11,024)
- a tool or thinking change the CLI does not take within its time limit
- an error, a refusal, a usage-credit charge, Escape, or silence for the request timeout (five minutes by default)
- a CLI update, a crash, quitting

Changed tools and thinking levels are applied to the running process.

## Not ported

- **The turn relay** (`PI_CLAUDE_CLI_RELAY`, `_RELAY_DUMP`). The CLI talks to the API itself, as in the original with `PI_CLAUDE_CLI_RELAY=off`. The cost: a new process reads nothing from the prompt cache. The original's README reports, measured there and not here, about 97% cache reads for a warm process, 0% for a new one without the relay's rewrite and 96-99% with it. Later system messages are folded into the prompt, so each one starts a new process. A base URL of our own would be set in `launch_environment` in `settings.blood`.
- **Tracing** (`PI_CLAUDE_CLI_TRACE`, `_TRACE_WIRE`). Nothing depends on it.
- **The rate limit diagnostic** on each message. The app has no place for it. The usage-credits guard works.
- **Settings through pi's provider configuration.** The variables are read from the environment only.

## Different from the original

- Signed thinking is kept in the app's own reply blocks. It is dropped when the lengths of a reply's parts no longer match; the original compares a hash, so an edit of the same length is not noticed here.
- In sessions imported from the TypeScript pi, only thinking stored as `thinkingSignature` is signed. The original's `piClaudeCli` field, which also holds encrypted thinking, is not read.
- The app's import leaves out system messages of a TypeScript session, for every provider. The prompt is the app's own.
- A request timeout of exactly 120 seconds counts as the app's default, so the silence limit stays five minutes.
- The login is not asked for at every start while another provider is selected, only once a day.

## Tests

`test/fake-claude.mjs` speaks the CLI's protocol. No test starts the real CLI.

```bash
blood test coding-agent/blood/claude_cli/*_tests.blood
node coding-agent/blood/claude_cli/test/pty-run.mjs <built app>
```

## Removing it

1. Delete `coding-agent/blood/claude_cli`, `app/claude_feature.blood` and `app/claude_feature_tests.blood`.
2. Delete the lines that name it:
   - `workspace.blood`: the `claude_cli` member
   - `app/package.blood`: the `pi_claude_cli` dependency
   - `app/state.blood`: the `claude_feature` field
   - `app/runtime.blood`: `app.pump_claude()`
   - `app/external_feature.blood`: the two `pi_claude_cli.PROVIDER_ID` arms
   - `app/features.blood`: six lines with `claude_commands`, `start_claude`, `poll_claude`, `stop_claude`, `run_claude_command` and `answer_claude_request`
3. Run `blood check --all-errors` and the tests.

Sessions that used the provider still open. A new prompt in one reports that the provider is not implemented until another model is chosen.

`provider/external.blood` and `app/external_feature.blood` stay: they are the general way for a package to add a provider. Register an `ExternalProvider` with its models and add an arm in `external_feature.blood`.
