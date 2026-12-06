---
reader: >-
  someone scripting a launch, debugging why a setting did not take, or reading a startup banner
  and wanting to know which knob produced it.
type: >-
  Reference (information-oriented).
rests-on: >-
  `packages/orchestrator/src/server.ts` (`printHelp`, `parseArgs`, `DEFAULT_PORT`, when the Seatbelt
  probe runs), `packages/orchestrator/src/cli.ts` (`printHelp`, `profileCommand`, `checkConfig`),
  `packages/orchestrator/src/config.ts` (`defaultConfig`, `resolveSandboxInstallation`,
  `resolveAgentRoot`, `resolveSessionsRoot`, `parsePort`, `checkWorkspaceRoot`),
  `packages/orchestrator/src/box-profile-generate.ts` (`profileFileFor`, `boxProfilesDir`),
  `packages/orchestrator/src/static-ui.ts` (`resolveUiDistDir`),
  `packages/orchestrator/src/sandbox-guard.ts` (`--allow-unsandboxed-host` semantics),
  `packages/app/src/orchestrator-process.ts` (variables the desktop app sets),
  `packages/ui/vite.config.ts` (`PI_CENTRAL_WS`).
---
# Command line: every flag and every environment variable

*Neutral, complete, and quoted from the parser.*

## `pi-central` — the dashboard

```
Usage: pi-central [options]

Options:
  --port <n>                 Port to listen on (default 8787; 0 asks for any free one)
  --direct                   Start sessions WITHOUT the sandbox (feasibility only)
  --ui-dist <dir>            Serve a built UI from this directory
  --no-ui                    Serve the socket only (use with a dev server)
  --ui-origin <origin>       Also accept the socket from this origin (the dev server, comma-separated)
  --allow-unsandboxed-host   Skip the sandbox probe, for a host with no sandbox-exec (C10)
  --version, -v              Print the version and exit
  --help, -h                 Print this and exit
```

That block is `printHelp()` verbatim. Sections below state each flag's default, its validation, and what the reader
sees when it is wrong.

### `--port <n>`

- Default `8787` (`DEFAULT_PORT`).
- Accepts `0`, which asks the operating system for a free port — that is what the desktop shell uses.
- Out of range or not a number: `--port expects a number between 0 and 65535, got <value>`, exit `2`.
- Bad state at bind time is explained rather than named: `Port <n> is already in use on 127.0.0.1.` followed by
  `lsof`, `kill` and `--port <n>` remedies; `EACCES` gives `Ports below 1024 need elevated privileges…`.

### `--direct`

- Starts sessions **without** the sandbox. The banner says `Direct mode: sessions are not sandboxed` and each such
  session carries a `NO ISOLATION` chip.
- Feasibility only. If you find yourself using it for real work, that is a bug report, not a workflow.

### `--ui-dist <dir>`

- Serve a built UI from an arbitrary directory. Empty or missing value: `--ui-dist expects a directory containing a
  built UI`, exit `2`.
- Default resolution order lives in `resolveUiDistDir`; `PI_CENTRAL_UI_DIST` overrides everything.

### `--no-ui`

- Serve the socket only. Also adds Vite's two origins (`http://127.0.0.1:5173`, `http://localhost:5173`) to the
  socket's allowed origins, because with `--no-ui` the document comes from the dev server.
- The startup block prints `UI: not served (--no-ui). Use a dev server, or drop the flag to serve a build.`

### `--ui-origin <origin>`

- Comma-separated list of extra origins allowed to open the socket. Anything else is refused at the handshake,
  including a page you happen to visit.
- Empty: `--ui-origin expects an origin such as http://127.0.0.1:5173`, exit `2`.
- The startup banner prints the full allowed set: `socket accepts these origins: … (plus clients that send none)`.

### `--allow-unsandboxed-host`

- Skips the sandbox probe. Intended for a host where `sandbox-exec` does not exist at all.
- **Do not use it on a sandboxed macOS host.** It does not make sessions work; it removes the refusal that would
  have told you why they will not.
- On Linux the probe does not run at all for a Box launch, so this flag changes nothing there.

### `--version`, `-v` / `--help`, `-h`

- Answered before the sandbox probe and before any config is read, so they work in a sandbox, on a host with no
  Safehouse, and with no home directory.
- `--version` prints `<package name> <version>`, read from the shipped manifest.

## Which probe runs, and when

There is one preflight refusal and it belongs to **Safehouse**, not to the product: `sandbox-exec` cannot apply a
second profile, so Pi Central refuses to start where it could not confine anything.

| Launch | Probe |
| --- | --- |
| macOS, Safehouse | runs |
| macOS, Strands Box | runs — a Box session on macOS is still started from a process that must be able to sandbox |
| Linux, Strands Box | **skipped.** There is no Seatbelt, and Box enforces its own boundary at launch |
| Linux, no backend chosen | skipped, and the dashboard asks for a Box profile instead |
| `--allow-unsandboxed-host` | skipped everywhere |

See [your sandbox](../guides/your-sandbox.md) for what each backend confines and what it does not.

## `pi-central` — the smoke command

A separate entry point with its own subcommands. `npm run smoke` runs it from a checkout.

```
pi-central check-config [--cwd DIR] [--json]     report the configured sandbox and its limits
pi-central history                              list discovered sessions
pi-central run [--cwd DIR] [--prompt S]         start a session and prompt it
pi-central run --prompt S                       start in the app-owned default workspace
pi-central resume <id|path> [--prompt S]        resume a session in its own recorded directory
pi-central profile init [--name N] [--dry-run]  write the first Strands Box profile
pi-central run --direct                         skip the sandbox (feasibility only)
```

- `--json` is honoured by `check-config` only.
- `resume` validates the directory before spawning and refuses with the same wording the app uses.
- The command spawns real sandboxed sessions, so it has the same plain-terminal precondition as the dashboard.

### `check-config`

Read-only: resolving a Box profile starts no workload. With a Box profile selected it runs
`box profile show <name>` in `--cwd` (or the current directory) and prints the backend, its mechanism, the profile,
Box's verdict, the platform, and the limits — exiting `0` when Box accepts the profile and `1` when it refuses. With
Safehouse on macOS it prints the composed policy profile instead.

On a non-macOS host with no Box profile it refuses and names the reason:
`Safehouse requires macOS. Configure an operator-owned Strands Box profile to use Box instead.`
### `profile init`

The terminal equivalent of **Set up Box for me**. It reads your Pi environment, reports what it read, and writes
`~/.strands/box/profiles/<name>/profile.toml` plus a `policy.dw` and the projected `models.json`/`auth.json` files
under Pi Central's state directory.

- `--name N` chooses the profile directory. Default `pi-central`.
- `--dry-run` prints the files it would write and writes nothing. It works even when a profile already exists at that
  path, which is what makes it safe to inspect an installation you have.
- It **refuses to overwrite** an existing profile: a file Pi Central creates is not a file Pi Central edits
  (ADR-0021).
- It refuses to write a profile with no provider, because such a profile starts `pi` printing `No models available`.
- It ends by naming the two commands that decide whether the profile is any good, and Box is the only judge:
  `box profile show <name>` and `box run <name> -- --list-models`.

[Your sandbox](../guides/your-sandbox.md) is the same ground with the reasons attached.

## Environment variables

Read at process start. A value that is malformed is generally treated as "not set" rather than a launch failure,
except where the table says otherwise.

| Variable | Default | What it does |
| --- | --- | --- |
| `PI_CENTRAL_STATE` | `~/.config/pi-central` | Pi Central's own state root: preferences, the sandbox choice, policy fragments, the open-session set. |
| `PI_CENTRAL_WORKSPACE` | `~/.local/share/pi-central/workspaces` | Root under which one directory per scratch session is created. A forbidden root is refused with a reason. |
| `PI_CENTRAL_AGENT_ROOT` | `~/.agent` if that tree looks like one, else `<state>/agents/default` | The agent identity's credential root. An explicit value implies it is externally owned and never written. |
| `PI_CENTRAL_PI` | `pi` | The `pi` binary or an absolute path to it. |
| `PI_CENTRAL_NODE` | — | **Not read by any code in this repository.** The desktop app's missing-Node message names it (`… or set PI_CENTRAL_NODE to its path`), but nothing resolves it. Treat it as a stale hint until it is wired up; see the manual's report. |
| `PI_CENTRAL_SAFEHOUSE` | `safehouse` | The Safehouse binary. Still used for the session browser's own process, even when sessions run under Box. |
| `PI_CENTRAL_SANDBOX` | unset | `safehouse` or `box`. Anything else throws: `PI_CENTRAL_SANDBOX must be either safehouse or box.` |
| `PI_CENTRAL_BOX_PROFILE` | `pi-central` when Box is selected | A **bare Box profile name**, not a path. A path throws with a message naming `PI_CENTRAL_POLICY_PROFILE`. |
| `PI_CENTRAL_BOX` | `box` | The `box` binary: a bare name or an absolute path. |
| `PI_CENTRAL_BOX_SIDECAR` | unset | `1` declares that the profile loads a Pi extension accepting `--mcp-config`. The browser still runs as a separate Safehouse process; see [#335](https://github.com/sven1103-agent/pi-central/issues/335). |
| `PI_CENTRAL_POLICY_PROFILE` | unset → baseline profile | Pi Central's **own JSON** policy profile (Safehouse only), by name in `~/.strands/box/profiles/<name>.json` or by path. A configured profile that does not exist throws. |
| `PI_CENTRAL_SIDECAR` | unset | `1` sets the installation's **default** for new sessions' browsers. The in-app switch overrides it. |
| `PI_CENTRAL_SIDECAR_PORT` | unset | A fixed dev-server port for the sidecar. Wins over the per-session default. An invalid number means "no sidecar", not a crash. |
| `PI_CENTRAL_BROWSER` | `/Applications/Google Chrome.app/Contents/MacOS/Google Chrome` | The Chromium binary the session browser drives. Its absence is what makes the feature "not offered". |
| `PI_CENTRAL_UI_DIST` | resolved from the package layout | Overrides which built UI directory is served. |
| `PI_CENTRAL_PACKAGE` | unset | Desktop app only: serve Pi Central from this directory instead of the installed package. |
| `BOX_HOME` | `~/.strands/box` | Box's own home, used to locate profiles and, in a Box installation, Pi's session storage. |
| `PI_SESSIONS_DIR` | derived from the backend | Where Pi's session files are read from. Overridable for tests and unusual installs. |
| `PI_CODING_AGENT_DIR` | `~/.pi/agent` | Pi's own agent directory — where provider configuration actually is. The policy is derived from this location rather than assumed. |
| `PI_CENTRAL_WS` | `ws://127.0.0.1:8787` | **Dev only.** The socket URL the Vite dev server proxies to. Read by `packages/ui/vite.config.ts`. |

Variables the desktop app sets on the orchestrator it launches, and which a scripted launch may also use:
`PI_CENTRAL_LAUNCHED_BY`, `PI_CENTRAL_DEV`, `PI_CENTRAL_SIGN_IDENTITY`, `PI_CENTRAL_COMMIT`,
`PI_CENTRAL_BUILT_AT`. Those are the app's own plumbing; a reader driving the CLI does not need them.

Per-session variables **inside** a sandbox, which an agent may read:

- `PI_CENTRAL_DEV_PORT` — the dev-server port that session is told to use: `48000` plus an ordinal derived from its
  id.

## Exit codes

| Code | Meaning |
| --- | --- |
| `0` | Started and serving, or the requested information was printed. |
| `1` | A startup failure that could be explained (a port collision, an unusable config). |
| `2` | A usage error (a bad flag value), or **the sandbox refusal**. |

## Paths a scratch workspace root may not use

Refused with a reason rather than silently accepted, because a workspace in any of these is reachable by every
session:

- `$HOME` itself (equality only — `$HOME/.local/share/pi-central` is the recommended location);
- anything under `/tmp`, `/var/folders`, `/private/tmp`, `/private/var/folders`;
- anything under `~/.pi`, `~/.cache`, `~/Library/Caches`;
- anything under `~/.local/share/<tool>` or `~/.local/state/<tool>` for the tools the base profile grants
  recursively. The two lists are not identical: `share` covers bun, go, uv, gh, glab-cli, composer, pypoetry,
  pdm, hatch, mise, asdf, pkgx, fnm, pnpm, aider, amp, claude, cline, cursor-agent, goose, kilo, opencode,
  opentui and containers; `state` covers bun, gh, uv, mise, asdf, amp, cline, kilo and opencode.

The refusal names the path and the reason. The lists live in `config.ts` (`forbiddenWorkspaceRoots`); read them
there rather than trusting this table, which will lag them.

## See also

- [Install](../getting-started/install.md) — the startup block, line by line.
- [Your sandbox](../guides/your-sandbox.md) — the two backends, and a refused Box profile.
- [Common problems](../troubleshooting/common-problems.md) — what each failure means in practice.
