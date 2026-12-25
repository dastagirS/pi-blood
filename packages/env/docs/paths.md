# Where Pi's tools keep their files

pi-env puts each kind of file where its platform expects it: Apple's folders on macOS, the XDG base directories on
Linux, `%LOCALAPPDATA%` on Windows. Going against a platform's conventions costs in ways a tool can't control (backups
of caches and logs, cleaners and uninstallers that miss the files, logs missing from Console).

This file is the one statement of the layout. `daemon/src/paths.rs` and `src/paths.ts` implement it, and their tests
check them against the shared fixture [`platform-paths.json`](platform-paths.json). Docs, scripts and agents ask the
tool (`pi-env paths`) instead of hardcoding a path.

## The layout

| What | macOS | Linux and Android | Windows |
| --- | --- | --- | --- |
| pi-env's data (enrollment, credentials, installed binary) | `~/Library/Application Support/Pi/env` | `~/.local/share/pi/env` | `%LOCALAPPDATA%\Pi\env` |
| pi-env's state (`agent.log`, `status.json`) | `~/Library/Logs/Pi/env` | `~/.local/state/pi/env` | `%LOCALAPPDATA%\Pi\logs\env` |
| The Tools folder: the pi-env binary deployed over SSH | `~/Library/Application Support/Pi/tools` | `~/.local/share/pi/tools` | `%LOCALAPPDATA%\Pi\tools` |
| The uploads folder, for an app's sessions working on the machine | `~/Library/Application Support/Pi/uploads` | `~/.local/share/pi/uploads` | `%LOCALAPPDATA%\Pi\uploads` |

- **pi-env reads no `XDG_*` variable.** Its folders are the Linux defaults, whatever the variables say: its commands
  run from login shells, plain `ssh host command`s, cron and service managers, which set the variables differently or
  not at all, and each must find the one enrollment (one shell's install would otherwise enroll the machine again,
  another's uninstall remove nothing). A variable that would move them is named in a warning ([agent.md](agent.md)).
- **`%LOCALAPPDATA%`** counts when it is an absolute path, else `<home>\AppData\Local`: it is the same in every process
  of a Windows user. macOS reads no variable.
- **The home** is the user's home folder (`HOME`; on Windows the profile folder), and every path derives from it: a
  test that sets `HOME` moves them all.
- **One folder.** `pi-env --state <dir>` keeps all of pi-env's files in that folder.
- **Names.** Only the family folders follow the platform's spelling (`Pi` in Apple's folders and in `%LOCALAPPDATA%`,
  `pi` in the XDG ones); every folder below them is lower case on every system.
- **pi-env deployed over SSH** to another machine goes where that machine's system puts it: pi-env's probe reports the
  remote system, its home and (Windows) `LOCALAPPDATA`, and the column of that system applies. The binary is
  `pi-env-<content hash>` (`.exe` on Windows) in the Tools folder.
- **The uploads folder** is computed by pi-env's client alone (`remoteUploadsDir`); the daemon only reports what places
  it (its `hello`, [protocol.md](protocol.md)). It follows pi-env's rule: no `XDG_*` variable moves it.
- **The console host** a Windows daemon runs terminals with (`conpty.dll` and `OpenConsole.exe`, embedded in the
  daemon) is written on first use to `conpty-<content hash>` in the Tools folder, the daemon's own or a deployed one's.

### The family folders

`piFoldersOn` gives an app the family folder of each kind of file, to build its own folders on. Unlike pi-env's own
folders, these follow each `XDG_*_HOME` variable that is an absolute path.

| Kind | macOS | Linux and Android | Windows |
| --- | --- | --- | --- |
| Config | `~/.config/pi` | `$XDG_CONFIG_HOME/pi` | `%USERPROFILE%\.config\pi` |
| Data | `~/Library/Application Support/Pi` | `$XDG_DATA_HOME/pi` | `%LOCALAPPDATA%\Pi` |
| State | `~/Library/Logs/Pi` | `$XDG_STATE_HOME/pi` | `%LOCALAPPDATA%\Pi\logs` |
| Cache | `~/Library/Caches/Pi` | `$XDG_CACHE_HOME/pi` | `%LOCALAPPDATA%\Pi\cache` |

## Short paths for sockets

A socket's path may be at most 103 bytes on macOS and 108 on Linux. pi-env's kept terminals live in `pi-env-<user>` in
the temporary folder ([protocol.md](protocol.md), "Where holders live"). That is `TMPDIR` when the longest socket path
fits there, else on macOS the per-user temporary folder (`getconf DARWIN_USER_TEMP_DIR`: private to the user, short
whatever `TMPDIR` says, emptied at boot). Elsewhere `TMPDIR` stays, and a too long path fails its bind naming the path.

## Moving from the old layout

pi-env's old folder was `~/.pi/env`. A machine enrolled there keeps it ([agent.md](agent.md)). The pi-env binaries under
`~/.pi/mobile/tools` on remote machines are left; a deploy puts the next one in the Tools folder.
