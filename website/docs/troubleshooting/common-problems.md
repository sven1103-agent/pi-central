---
reader: >-
  someone whose Pi Central will not start, or whose session failed, and who has a terminal and
  five minutes.
type: >-
  How-to guide (problem-oriented).
rests-on: >-
  `packages/orchestrator/src/sandbox-guard.ts` (`assertNotSandboxed`, the exact refusal),
  `packages/orchestrator/src/startup-error.ts` (`explainStartupError`, `describeBuiltUi`),
  `packages/orchestrator/src/supervisor.ts` (`describeExitFailure`) and `child-output.ts`
  (`exitReason`, `boundedTail`, `failureTail`),
  `packages/orchestrator/src/named-box.ts` (`validateNamedBoxProfile`),
  `packages/orchestrator/src/box-profile-generate.ts` (the projection a boxed session needs),
  `packages/orchestrator/src/rpc.ts` (`could not start <command>: <message>`),
  `packages/orchestrator/src/retry.ts` (retry refusals), `packages/orchestrator/src/resume.ts`,
  `packages/orchestrator/src/config.ts` (`checkWorkspaceRoot`),
  `packages/orchestrator/src/static-ui.ts`, `packages/ui/src/App.tsx` (direct-mode banner,
  connection states), `packages/ui/src/connection.ts` (reconnect status),
  `packages/app/src/executables.ts` (`EXECUTABLE_HINTS`), `packages/ui/src/styles.css`
  (contrast/forced colors notes), C1, C2, C10, C22, C23.
---
# Common problems

*One symptom per section; each says what it means and what to do.*

Each section is a symptom the reader can see, then the cause, then the fix. Where a message is quoted, it is the
message the program actually prints.

## "Pi Central cannot start: this process is inside a sandbox"

The whole message, on standard error, exit code `2`:

```
Pi Central cannot start: this process is inside a sandbox, and Seatbelt does not nest (C1).

  probe: /usr/bin/sandbox-exec -p '(version 1)(allow default)' -- /usr/bin/true
  result: <what the probe reported>

Sandboxed sessions must be started by an unsandboxed orchestrator. Neither
Safehouse nor Strands Box can apply its macOS sandbox from here.

Run Pi Central from a plain shell (not a sandboxed terminal, editor task, or agent
harness). The orchestrator is intentionally unsandboxed at the user's UID (ADR-0002).
```

**Cause.** `sandbox-exec` cannot apply a second profile inside an existing one, so no session could ever be
sandboxed. Pi Central refuses rather than starting a dashboard in which every session would fail. This is the
**Safehouse** path; a Box launch on Linux does not run the probe.

**Fix.** Run `pi-central` from Terminal, iTerm, or your shell. Not from:

- an editor's task runner or integrated terminal if the editor sandboxes tasks;
- a sandboxed shell;
- an agent harness, or inside a `pi` session;
- a `sandbox-exec` wrapper, or a shell alias that applies one (`alias pi=...run-sandboxed.sh` is the classic — see
  C1a in [`docs/CONSTRAINTS.md`](../../../docs/CONSTRAINTS.md)).

If `result:` says `cannot run /usr/bin/sandbox-exec: spawn … ENOENT`, that is a **different** problem: the binary is
not visible, which usually means a sanitized `PATH`. `--allow-unsandboxed-host` exists for a host with no
`sandbox-exec` at all — do not use it on a host that has one.

## A session fails with `Operation not permitted` or exits with code `71`

The session's `Error` row in the `Session` panel reads something like:

```
pi exited (code=71, signal=-)
… sandbox_apply: Operation not permitted

This looks like Seatbelt refusing to nest (C1). The orchestrator must run from a plain
terminal, not inside another sandbox, editor task, or agent harness -- because `safehouse`
applies its policy with `sandbox-exec`, and that cannot run inside an existing sandbox.
```

**Cause.** This is the **Safehouse** failure. The app itself is running inside a sandbox, so each spawn fails. The raw
output reads like a launcher bug, which is why the diagnosis is appended where the evidence is. A Box launch on Linux
does not take this path — there is no `sandbox-exec` there.

**Fix.** Stop the process and start it from a plain terminal.

## Box refused the profile

The session does not start. **Settings → Strands Box** shows **Box refused `<name>`** with Box's own message, then
`Edit that file, then check the profile again.`

**Cause.** `box profile show <name>`, run in the session's working directory, exited non-zero. Pi Central does not
fall back to Safehouse and does not start `pi` unconfined: a session nobody confined is worse than no session.

**Fix.** Read Box's message; it names the key or the path it objects to. The commonest shapes are a `[filesystem]`
entry for a path that is not a folder, a `plugins` key written after a `[table]` header so TOML sank it into that
table, and a profile that runs by its path and names a host program. Then run the same check with more room to read
it:

```bash
pi-central check-config --cwd /path/to/project
```

[Your sandbox](../guides/your-sandbox.md) §5 goes through the screen itself.

## A Box session starts but says `No models available`

**Cause.** The profile points at projected provider files that are empty or absent, or every provider was unticked. A
boxed agent gets no provider of its own — `@box/pi` copies neither `models.json` nor `auth.json` — so the projection is
what gives it one. The `Provider projection` panel states it: `Providers in the box` is `0`.

**Fix.** Re-check the profile with at least one provider selected, and read the panel's findings. `No route in your
profile for …` means the provider is known but unreachable, and the remedy is an `egress` entry in your profile.
`No credential in this server’s environment for …` means the variable has to be set where Pi Central was started, not
in another shell.

## A session fails with `could not start <command>: … ENOENT`

**Cause.** The binary named in the message does not exist, or is not on the `PATH` of the process that launched Pi
Central. Usually `pi`, `box`, or `safehouse`.

**Fix.**

1. `command -v pi`, `command -v box` and `command -v safehouse` in the **same** terminal you started Pi Central from.
2. If they resolve in your interactive shell but not there, check whether your shell profile is being read
   (an editor task often is not a login shell).
3. Point at them explicitly: `PI_CENTRAL_PI=/abs/path/to/pi`, `PI_CENTRAL_BOX=/abs/path/to/box`,
   `PI_CENTRAL_SAFEHOUSE=/abs/path/to/safehouse`. See [command line](../reference/command-line.md).
4. If `pi` is a **shell alias** rather than a real program, it cannot be spawned at all; install the real thing.
5. A `box` found only through an editor's integrated terminal is often on the editor's `PATH`, not your shell's.
   Restart Pi Central from a plain login shell and check again.

The desktop app has its own version of this, which names both places it looked:

> Pi Central could not find `<name>`. It is not on this app's PATH (`<PATH>`) and asking your login shell did not
> resolve it …

## A dev server starts in a Box session but nothing can connect

**Cause.** A program inside a box cannot listen on a network port, not even `127.0.0.1`. Box allows the agent's
*own* server to listen only on ports a profile declares with `[[agent.ingress]]`. A server started by a tool or
an MCP server cannot listen at all.

**This is not a missing grant.** No `[agent.filesystem]` entry or `[egress]` route makes an undeclared bind
succeed. **Box records no denial for the refused port**, so there is nothing in the run history to find. Box
tracks the limit upstream as [strands-agents/box#285](https://github.com/strands-agents/box/issues/285).

**Fix.** Declare a port in the profile, or run the server outside the box:

1. **A generated profile declares three pairs**: workload ports 3140–3142 inside the box, relayed to
   `127.0.0.1:47990`–`47992` on your machine. The session is told the list and claims a port by binding it. If
   the port is taken it gets `EADDRINUSE` and tries the next one. The **Dev ports** row in the session panel
   shows which ports are in use, and says so when all of them are.
2. **Your own profile** needs an `[[agent.ingress]]` row: `listen` is the host relay port, `workload_port` the
   port inside the box. Both are literal numbers. Keep the workload port inside the loopback band your policy
   permits (3100–3199). Otherwise the agent's own browser cannot reach it.
3. **Outside the box** works without any row: start `npm run dev` in your own shell and let the session reach it
   through the loopback rule in [the session browser guide](../guides/the-session-browser.md).

Check the profile with `box profile show <name> --full`.

The symptoms are indirect, which is why this is hard to read from the failure: `uvicorn` started through `uv run`
stops with `ERROR: [Errno 1] Operation not permitted`, a Jupyter kernel cannot open the ports it talks over, and a
development server sometimes just never answers.

## "Port 8787 is already in use on 127.0.0.1"

The full message is already the fix:

```
Port 8787 is already in use on 127.0.0.1.

That is almost always a Pi Central that is already running — and it is why this one did not
start. …

  Find it:   lsof -ti tcp:8787
  Stop it:   kill $(lsof -ti tcp:8787)
  Or use another port:  --port <n>
```

**Cause.** A second copy of the process. This is also the answer to "I rebuilt the UI and nothing changed": the page
you are looking at is served by the **old** process.

**Fix.** Pick one: kill the old process, choose another port, or close the old window and use the one that is
already running.

`Permission denied binding 127.0.0.1:<n>` is the neighbouring case: ports below 1024 need privileges Pi Central has
no reason to want. Use a port above 1024.

`<host> is not an address this machine has.` is a message the code can produce, but the flag it names does not
exist: it suggests checking `--host` or `PI_CENTRAL_HOST`, and neither is implemented — the bind host is fixed to
`127.0.0.1`. If you see this message, the process was launched with something that overrode the host at a level below
this code, and it is worth reporting.

## The page says `disconnected`

**Cause.** The page cannot reach the process: it exited, or it is on another port than the one the page was opened
from.

**Fix.** Check the terminal. If it is gone, start it again — the sessions reopen. If it is running, confirm the URL
on the page matches the `PI_CENTRAL_URL=`/`Pi Central listening on …` line, then reload the tab. The page retries on
its own; `reconnecting in <n>s` in the connection area is the retry countdown, not an error.

## Every session fails immediately after a reboot

**Cause: verify this before acting on it.** This section used to be about a locked agent keychain, and it may
describe a failure mode that no longer exists. `Settings.tsx` still renders an `Agent keychain` row from
`InstallFacts.keychain`, but nothing in `packages/orchestrator/src/transport.ts` ever populates that field any more —
the keychain was deleted in favour of denying a session the keychain files outright (issue #309). So on a current build
you will not see an `Agent keychain` row at all, and a failure on the first run after a reboot is something else.

**What to read instead.** The session's `Error` row, then its `Warnings`. A provider problem usually names the
provider. A `could not start … ENOENT` is a missing binary. `Operation not permitted` is the nesting refusal, above.

## A session's directory no longer exists

The refusal names the path and says:

> Restore it, or start a new session in the directory you want to work in. Pi Central does not move a session
> between directories.

**Cause.** Finished worktree, unmounted volume, moved checkout. There is no retarget: Pi itself would exit on a
missing cwd rather than prompt, so the check happens before anything is spawned.

**Fix.** Restore the directory and resume; or start a new session in the right place. If the directory exists but
cannot be read, the message says so instead, and the fix is permissions or a remount.

## A scratch session refuses to start with a workspace-root complaint

**Cause.** `PI_CENTRAL_WORKSPACE` points somewhere the sandbox already grants to every session — `$HOME` itself,
`/tmp`, `~/.pi`, a cache directory, or one of the tool directories granted recursively.

**Fix.** Point it back at the default (`~/.local/share/pi-central/workspaces`) or at another directory under
`~/.local/share/pi-central`. The refusal names the path and the reason. See
[command line](../reference/command-line.md).

## "No built UI at …" in the terminal

```
No built UI at <dir>
  Build it with:  npm run ui:build
  Or serve the socket only with:  --no-ui  (and run npm run ui:dev)
```

**Cause.** You are running from a checkout that has not built the UI. The published package carries a built UI; a
source checkout does not.

**Fix.** `npm run ui:build` and restart, or run the dev UI in another terminal with `PI_CENTRAL_WS=… npm run ui:dev`.

## A control the release notes mention is missing from the page

**Cause.** The page in your tab is an older bundle than the one on disk, or the orchestrator is serving an older
one. The two artifacts are built by separate commands.

**Diagnose** in two places, both of which state the same fact differently:

- the terminal: `UI build: assets/index-<hash>.js (built …)`, possibly with `<-- UI looks older than this build`;
- **Settings → About → This build**: `UI build` (what this tab runs) versus `Served UI` (what the process serves).

**Fix.** Reload the tab. If that does not change it, the served build is the old one — rebuild, or reinstall. If a
stale-page banner appears instead, follow [updating](../guides/updating.md) §4.

## The transcript is a wall of tiny bars, or the tool trace is unreadable

**Cause.** This was two defects, both fixed: a bar per thinking block and per tool call, and a tool detail pane that
resized itself as you traversed the list.

**Fix.** None needed on a current build. If you see it, you are running an older one — see the previous section. The
current shape is one activity group per stretch of work, and a fixed-height detail pane you can drag.

## A key does nothing

**Cause and fix.** Check [keyboard](../reference/keyboard.md). The commonest three:

- <kbd>⌘</kbd><kbd>⌫</kbd> is suppressed while a text field has focus, on purpose.
- <kbd>⌥</kbd>-chords on letters depend on the physical key; a layout this build does not know may not produce the
  chord.
- A modal in front of the app stands every shell binding down. The keys sheet is the exception.

If a chord is listed in the app's own sheet (<kbd>⌘</kbd><kbd>K</kbd>) and does not fire, that is a defect: the sheet
is generated from the same registry the dispatcher reads.

## Where to get the real error text

Three surfaces, in order of directness:

1. **The terminal** the process runs in — the startup banner, restore report, and every session error.
2. **The error strip** at the top of the window. It shows one error, with `Dismiss`.
3. **The session's own `Error` row** in the `Session` panel, and `last failure: …` on a retried rail row.

For the desktop app, `Open Log in Console…` and `Reveal Log in Finder` in the app's menu.

## See also

- [Command line](../reference/command-line.md) — every flag and variable, with its validation.
- [FAQ](faq.md) — questions that are not failures.
- [`docs/CONSTRAINTS.md`](../../../docs/CONSTRAINTS.md) — why these limits exist. C1 is the nesting limit; C10 is
  why only one backend runs today.
