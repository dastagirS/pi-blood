<p align="center">
  <img alt="Pi Blood logo" src="assets/brand/pi-blood-logo.svg" width="240">
</p>

<h1 align="center">Pi Blood</h1>

<p align="center">
  The Pi coding agent, rewritten as one native program in <a href="https://blood-lang.org">Blood</a>.<br>
  Small, quick to start, and light on memory in very long sessions.
</p>

Pi Blood is a terminal coding agent. You give it a task, and it reads files, edits them and runs commands in your project, using the AI model you choose.

It is an unofficial rewrite of Pi, which is written in TypeScript. The aim is the same agent, with the same commands, keys, settings and folders, but much faster and smaller.

> **Early work in progress.** The core works, but some features are missing and the screen does not match Pi everywhere. See [What is missing](#what-is-missing).

## Pi Blood and Pi, measured

| | Pi 1.11.0 | Pi Blood | |
|---|---:|---:|---:|
| Start until the editor shows | 719 ms | **78 ms** | 9x faster |
| Start with 13 extensions | 630 ms | **59 ms** | 11x faster |
| Memory when idle | 109 MB | **5 MB** | 21x less |
| Memory when idle with 13 extensions | 167 MB | **29 MB** | 6x less |
| Memory after a long reply and 1,000 file reads | 424 MB | **89 MB** | 5x less |
| Show a fast reply sent in 5,000 pieces | 235 ms | **54 ms** | 4x faster |
| 1,000 file reads asked for by the model | 861 ms | **762 ms** | 1.1x faster |
| Size on disk | 165 MB, plus Node.js | **11 MB** | 15x smaller |

The difference grows with the length of the session:

| Session with messages of mixed sizes | | Pi 1.11.0 | Pi Blood | |
|---|---|---:|---:|---:|
| **200 MB** | Memory | 3,655 MB | **74 MB** | 49x less |
| | Open with `/resume` | 24.3 s | **3.8 s** | 6x faster |
| **100 MB** | Memory | 2,022 MB | **44 MB** | 46x less |
| | Open with `/resume` | 13.7 s | **1.9 s** | 7x faster |
| **10 MB** | Memory | 374 MB | **16 MB** | 23x less |
| | Open with `/resume` | 1.5 s | **0.2 s** | 10x faster |

These are Pi's own session files, which Pi Blood converts to its format when it first opens them. Its own sessions open faster: 0.5 s for 100 MB of the same kind of text.

Two things are not better. A key press reaches the screen in 1 to 2 ms in both, and Pi Blood uses up to 1% of a CPU core while idle, where Pi uses none.

<details>
<summary>How this was measured</summary>

- Apple M3 with 16 GB of memory, macOS 27.2.1, on 25 December 2026. The machine was in normal use, so times vary between runs. Pi's start median was between 474 and 719 ms, and Pi Blood's between 60 and 78 ms.
- Pi 1.11.0 from npm on Node.js 26.13.0, and a release build of Pi Blood from the commit that added this table.
- Both ran in fullscreen mode in a 120x40 terminal, offline, against the same mock model on the same machine. The runs alternated between the two apps.
- Figures are medians: 9 starts without extensions, 5 with them, and 3 runs of everything else.
- The 13 extensions are one user's own. Pi Blood runs them in separate Node.js processes, which are included in its memory. Some of what they do is not supported yet, so Pi does a little more work here.
- The sessions are generated from real source code and documentation. They are far longer than most real sessions. The 0.5 s figure is from one run.
- Memory is the footprint macOS reports for the app and all its processes, a few seconds after the work is done.
- Claude Code, which the `pi-claude-cli` provider starts, is not included. It adds about 40 MB.

</details>

## What makes it lighter

- **Text is held once.** The session and the screen share one copy of each message, and older text is compressed in memory. Every compressed piece is checked before the original is dropped.
- **Only what you see is drawn.** The screen is redrawn at most every 16 ms, however fast a reply arrives. Messages far from the visible part cost almost nothing until you scroll to them.
- **Search works in steps.** Matches appear while it is still searching, and you can keep typing. On the 200 MB session it uses about 125 MB. A full search there takes about 13 seconds.
- **Saving only appends.** Sessions are stored in a compact binary log, so a save writes only what is new.
- **Quitting is instant.** The chat is not printed to the terminal when you leave. `/resume` brings it back.

## What works

- Streaming replies, thinking levels and tool calls, with 11 provider APIs, including OpenAI, Anthropic, Google, Amazon Bedrock and Mistral.
- Tools to list, read, write and edit files and to run commands. Writing, editing and running commands ask for your approval by default.
- Sessions: `/resume`, `/tree`, `/fork`, `/clone`, `/compact`, `/import`, and `/export` to HTML or JSONL.
- MCP servers, skills, prompt templates, themes, custom key bindings and `models.json`.
- API keys and sign-in with `/login`.
- Images in terminals that support them.
- Pi's TypeScript and JavaScript extensions, in separate Node.js processes that start only when there are extensions. They need Node.js 22.19 or newer and an installed Pi. `-ne` starts without them. See [what works](packages/coding-agent/blood/node_extensions/README.md#extension-api).
- Claude through an installed and signed-in Claude Code, with the built-in [`pi-claude-cli`](packages/coding-agent/blood/claude_cli/README.md) provider.

## What is missing

- **Screen:** it follows Pi's layout, but does not match it everywhere. Code blocks have one colour, and 16 rows of Pi's `/settings` are left out because they would do nothing here.
- **Extensions:** they cannot draw their own screens or widgets. Models they add work, but their lists are not updated from the network. Some events are missing.
- **Input:** queued follow-up messages and the external editor.
- **Model lists** are not downloaded from the providers in the background.
- **Testing:** everything was developed and measured on macOS. Providers and sign-in were tested against local mock servers, not real accounts, except for a few short messages through Claude Code. Images were tested only in a simulated terminal. Linux and Windows are untested.

Blood itself is in early pre-alpha, and its cryptography and TLS have not been audited. Keep that in mind before you use Pi Blood with keys that matter.

## Build and run

You need Blood 0.0.22 and a C compiler with `#embed` support, such as Clang 19 or newer.

```bash
cd packages
blood pkg fetch
mkdir -p coding-agent/blood/bin
blood build pi_coding_agent.main --release -o coding-agent/blood/bin/pi-coding-agent
```

To try it without touching an existing Pi setup, give it its own agent folder:

```bash
PI_CODING_AGENT_DIR=/tmp/pi-blood-trial ./coding-agent/blood/bin/pi-coding-agent
```

With an empty folder it starts with a built-in test model that needs no account. Use `/login` to connect a provider and `/model` to choose a model.

Without `PI_CODING_AGENT_DIR`, it uses `~/.pi/agent`, the same folder as Pi, and shares its logins and settings. Pi's own sessions open as copies, and the originals are never changed. Pi does not list sessions made by Pi Blood, but you can move one over with `/export session.jsonl`.

## In this repository

| Folder | Contents |
|---|---|
| [`packages/coding-agent/blood`](packages/coding-agent/blood) | The Pi Blood app: providers, tools, sessions, login, MCP and interface |
| [`packages/tui/blood`](packages/tui/blood) | The terminal interface library |
| [`assets/brand`](assets/brand) | Logo files and a [short animation](assets/brand/pi-blood-animation.mp4) |

The other packages are the original TypeScript code, kept as the reference for the rewrite.

Run the tests from `packages/`:

```bash
blood check --all-errors
blood test --all-reaching --timeout 120
```

A separate tool [compares the screen with Pi's](packages/coding-agent/blood/README.md#comparing-the-screen-with-pi).

## License

MIT, see [LICENSE](LICENSE). Pi is copyright Earendil Inc.

Pi's Google AI Ultra sign-in uses a Google client that was approved for Pi only. Forks must register their own.

## The official Pi

Pi Blood is not made or supported by the Pi team. For the original, with installers, documentation and extensions, go to [pi.dev](https://pi.dev) or [earendil-works/pi](https://github.com/earendil-works/pi).
