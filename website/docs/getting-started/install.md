---
reader: >-
  someone who has decided to try Pi Central, has a terminal open, and has not run it before.
type: >-
  Tutorial (learning-oriented).
rests-on: >-
  `package.json` (`engines`, `bin`), `packages/orchestrator/src/server.ts` (the startup sequence,
  the flags, every line it prints), `packages/orchestrator/src/config.ts` (the default paths,
  `bootSandbox`, and the two backends), `packages/orchestrator/src/sandbox-guard.ts` (the refusal),
  `packages/orchestrator/src/startup-error.ts` (the port messages),
  `packages/ui/src/components/BoxProfileSelectionPage.tsx` (the first-run screen),
  `packages/ui/src/App.tsx` (the first screen), `packages/ui/src/components/Settings.tsx` (where
  things live).
---
# Install Pi Central and start it

*Follow it top to bottom; it ends with a stopped process and a session on disk.*

You will install one signed Pi Central release for macOS or Linux, check that its prerequisites are
present, start it from a plain terminal, open the dashboard, start one session, and stop everything
again. Ten minutes if the prerequisites are already there.

## 1. Check the prerequisites

Pi Central will not run without these, and each one fails in a different way — so check them before
installing rather than after.

| | Why it is needed | Check it with |
| --- | --- | --- |
| **Pi** | Pi Central supervises `pi`; it is not a fork of it, and it has nothing to run without it. | `pi --version` |
| **Node** (optional with the installer) | Pi Central's installer carries its own Node runtime; Node is needed if you install Pi through npm or use the npm package. | `node --version` |
| **One sandbox backend** | Every session is confined by a backend. **Strands Box** is the one that stays; **Agent Safehouse** is a macOS-only fallback that is removed in the next minor release. | `box --version` or `safehouse --help` |

The npm package and Pi's own npm installation need Node `>=22.19.0`. The signed installer does not —
it bundles a pinned runtime for Pi Central — but Pi itself still has to be runnable on the machine.

If `pi` or your backend is missing, install it first. Pi Central does not install any of them for you,
and it will not fall back to running unsandboxed sessions.

Two notes on the backend row, because it is the one that changed shape:

- **Strands Box runs on macOS and Linux.** Its installation is Box's own business; `box --version`
  telling you a version is the whole check. See [your sandbox](../guides/your-sandbox.md) for how Pi
  Central uses a profile.
- **Agent Safehouse requires macOS**, because it applies Seatbelt through `sandbox-exec`. On a Linux
  machine, Box is the only option. Safehouse is a fallback and is going away; do not build a workflow
  on it.

**Optional:** Google Chrome, or another Chromium, if you want a session to be able to look at a web page
it built. Nothing else needs it. See [the session browser](../guides/the-session-browser.md).

## 2. Install

### The signed installer (macOS and Linux)

```bash
curl -fsSL https://github.com/sven1103-agent/pi-central/releases/latest/download/install.sh | sh
```

The installer downloads the signed release manifest, verifies its ECDSA signature with the public key
embedded in the script, downloads the archive for your platform and architecture, checks its SHA-256,
and installs into `~/.local/share/pi-central/versions/<version>/`. It links the selected version at
`~/.local/share/pi-central/current` and writes a launcher at `~/.local/bin/pi-central`. No `sudo` and
no global npm prefix are involved. If `~/.local/bin` is not on your `PATH`, the installer prints the line
to add.

Install under a different prefix with `PI_CENTRAL_INSTALL_DIR` and `PI_CENTRAL_BIN_DIR`; the installer
reports missing `pi` or sandbox backend binaries but does not install them for you.

Check what landed:

```bash
pi-central --version
```

It prints the package name and the version actually on disk, read from the installed manifest rather
than restated in code.

### The npm package (alternative)

```bash
npm install --global pi-central
```

That is the whole npm installation. One package, one binary, and it carries the built dashboard inside
it — there is no separate front-end build and no config file to write. To run without installing:

```bash
npx pi-central
```

On a Homebrew Node setup the global npm prefix is often not writable; the installer above avoids that
entirely. If you use npm, verify the download with:

```bash
npm audit signatures
```

This checks the provenance attestation every npm release carries — a signed statement that the tarball
came from this repository via its release workflow. It tells a tampered tarball from a genuine one; it
cannot make a genuine one safe, because Pi Central runs outside the sandbox with your privileges by
design. The reasoning, and how the signed installer's manifest is signed, is in
[`docs/RELEASING.md`](../../../docs/RELEASING.md).

## 3. Start it — from a plain terminal

```bash
pi-central
```

**On macOS this is the step that fails, and it fails on purpose.** Pi Central must be started from an
ordinary interactive shell. Not from an editor task runner, not from a sandboxed shell, not from inside
an agent harness, and not from a `pi` session that is itself sandboxed.

The reason is one sentence long: macOS Seatbelt does not nest. A process that is already inside
`sandbox-exec` cannot apply a second profile, and every session Pi Central started would die the moment
it spawned. So before it binds a port, Pi Central probes whether a policy can be applied here, and
refuses if it cannot.

The probe is a dry run of the real operation — `sandbox-exec -p '(version 1)(allow default)' --
/usr/bin/true` — because the environment has no reliable marker for "am I sandboxed". When it fails, this
is the whole message, on standard error, and the process exits with status 2:

```
Pi Central cannot start: this process is inside a sandbox, and Seatbelt does not nest (C1).

  probe: /usr/bin/sandbox-exec -p '(version 1)(allow default)' -- /usr/bin/true
  result: <what the failing probe reported>

Sandboxed sessions must be started by an unsandboxed orchestrator. Neither
Safehouse nor Strands Box can apply its macOS sandbox from here.

Run Pi Central from a plain shell (not a sandboxed terminal, editor task, or agent
harness). The orchestrator is intentionally unsandboxed at the user's UID (ADR-0002).
```

`result:` is the probe's own output. A `cannot run …: spawn … ENOENT` there is a different problem: it
means `sandbox-exec` could not be found at all, which is what a sanitized `PATH` produces. A
`sandbox_apply: Operation not permitted` is the nesting refusal.

The fix in both cases is the same: open Terminal (or iTerm, or your shell) and run the command there.

**On Linux, a Box launch does not run that probe**, because there is no Seatbelt to check. That is not
licence to start it from anywhere: the orchestrator still has to be a process that can spawn
sessions. Linux is also **in development** — the platform runs, and it has not been tested end to end.
See [your sandbox](../guides/your-sandbox.md) §9.

<details>
<summary>Starting it from an editor's task runner: why it cannot work</summary>

An editor task runs under the editor's own sandbox, and the editor's sandbox is itself a Seatbelt
profile. So the probe fails and you get the message above. There is no flag that makes this work, and
there is deliberately no "ignore the check and start anyway" that would leave you with a dashboard whose
sessions all fail.

The one flag that skips the probe at all is `--allow-unsandboxed-host`, and it is for the case where
`sandbox-exec` does not exist — a non-macOS host. Using it on a sandboxed macOS host gives you a
dashboard in which every session fails, which is worse than a refusal. See
[command line](../reference/command-line.md).

</details>

## 4. Read what it printed

When the probe passes, the process binds a port and prints a block. Abridged below, with the parts that
vary on your machine elided — the real output has a value on every line, and it prints paths in full
rather than in the `~` form used here:

```
PI_CENTRAL_URL=ws://127.0.0.1:8787
Pi Central listening on ws://127.0.0.1:8787
  sessions root: ~/.strands/box/storage/<profile>/default/agent/agent/sessions
  default workspace: ~/.local/share/pi-central/workspaces
  socket accepts these origins: http://127.0.0.1:8787 (plus clients that send none)
  agent root: ~/.config/pi-central/agents/default (managed)
  sandbox: Strands Box — <profile> (validated per session directory)
  isolation: sandboxed
  running from: <the directory this copy was loaded from>
  verify this install: npm audit signatures
Self-hosting check: this installation is <a path, or a statement that it is unknown>

Open http://127.0.0.1:8787 — the UI is served from <the built UI directory>
  UI build: assets/index-<hash>.js (built <timestamp>)
  Session browser: <offered or not, and why>

Start a session from the UI at http://127.0.0.1:8787. Press Ctrl-C to stop every session and exit.
```

Three of those lines change with the backend, and they are the ones to read:

- **`sandbox:`** names Strands Box and the profile when Box is in use. A Safehouse installation prints
  a `policy profile:` line in that position instead, and an installation that has not chosen yet prints
  `sandbox: choose an installation sandbox in the dashboard before starting a session`.
- **`sessions root`** follows the backend. Box keeps Pi's transcripts in the profile's own storage; a
  Safehouse installation reads `~/.pi/agent/sessions`.
- **`Session browser:`** states whether a session can be given a browser, and names the reason when it
  cannot. Read it with one caveat on Box: the sentence it prints is about the browser binary
  (`not offered — no browser at <path>…`), so a Box installation can name a missing browser when the
  deciding fact is the backend. The session's own `Warnings` carry the Box reason — see
  [the session browser](../guides/the-session-browser.md).

Four lines are worth keeping whichever backend you are on:

- **`PI_CENTRAL_URL=`** is printed first, on its own, so a launcher or a script can read the port without
  scraping the prose below it. It is a `ws://` URL because that is the socket; the page is the same
  address with `http://`.
- **`sessions root`** is where Pi itself writes transcripts. Pi Central reads them; it does not keep a
  second copy. This is the directory [History](../guides/history.md) is built from.
- **`running from`** tells you whether you are running an installed copy or a checkout. That is the
  question you will ask the first time a change does not appear.

The default port is `8787`. If it is taken you get an explanation rather than a syscall name, and
[common problems](../troubleshooting/common-problems.md) has the three fixes.

## 5. Open the dashboard

Open the URL it printed. The first thing you see is a short status line while the page reaches the
socket — `Connecting to Pi Central…`, then `Loading your sessions…` — and then one of two things:

- **the dashboard**, with an empty session list, the words `No sessions yet. Start one with ⌘N.`, and the
  path `No session selected` in the middle column;
- **a setup screen** headed `How should Pi Central sandbox your sessions?`, if this machine has a
  Strands Box installation Pi Central can offer, or if it has no backend chosen yet. It is a choice
  between **Set up Box for me**, **Use an existing Box profile**, and **Use Safehouse instead** — the
  last one only where Safehouse is installed. Nothing is written until you confirm, and **Use Safehouse
  instead** changes nothing on disk. [Your sandbox](../guides/your-sandbox.md) walks all three.

A fresh install on macOS without Box goes straight to the dashboard, because Safehouse is already the
backend it would use. A Linux machine with no Box install is not something Pi Central can substitute
for: it says so on that screen rather than starting sessions it cannot confine.

Either way, the topbar shows `connected` next to a green dot. If it says `disconnected`, the page cannot
reach the process — check that the terminal is still running.

## 6. Start one session

Press <kbd>⌘</kbd><kbd>N</kbd>, or press `New session` in the session list.

A row appears immediately, marked `starting`, then `idle`. That session has its own scratch workspace
under `~/.local/share/pi-central/workspaces/<session handle>`, created for it, owned by Pi Central, and
sandboxed to itself. You were not asked for a directory, and there was nothing to decide.

Type a prompt and press <kbd>Enter</kbd>. The row switches to `working`, the transcript fills in, and the
run ends. Full walkthrough: [your first session](first-session.md).

## 7. Stop it

Press <kbd>Ctrl</kbd><kbd>C</kbd> in the terminal.

```
^CSIGINT received; stopping sessions...
stopped.
```

Every session Pi Central started is stopped with it. You cannot leave one running behind and quit the
terminal — the process that owns them is the one you just signalled.

**Your work is not lost.** Transcripts are written by Pi as the run progresses, so they are on disk.
And Pi Central remembers which sessions were open: the next time you start it, it reopens them in the
directories and modes they had, and the session list comes back live rather than as a set of rows you
have to resume by hand. A session whose file has since been deleted is dropped from that list with a
line saying so.

If you want sessions to outlive the window instead of the terminal, that is what the desktop app is for:
[the desktop app](../guides/desktop-app.md).

## 8. Where everything went

Open **Settings** (the `⚙` at the foot of the left bar, or <kbd>⌘</kbd><kbd>,</kbd>) and look at the
**About** panel, section `Where things live`. Every path below is stated there, with a copy button:

| What | Default |
| --- | --- |
| Session transcripts | `~/.strands/box/storage/<profile>/default/agent/agent/sessions` under Box; `~/.pi/agent/sessions` under Safehouse |
| Scratch workspaces | `~/.local/share/pi-central/workspaces` |
| Pi Central's own state | `~/.config/pi-central` |
| Installed versions and launcher (installer) | `~/.local/share/pi-central/versions/<version>`, selected by `~/.local/share/pi-central/current`; launcher at `~/.local/bin/pi-central` |
| Agent credential root | `~/.config/pi-central/agents/default`, or `~/.agent` if that tree already existed |
| Box profiles | `~/.strands/box/profiles/<name>/profile.toml` |

The transcripts row is the one that surprises people after switching backends: choosing a different Box
profile also changes which history is shown, because the profile's storage directory is where Pi wrote.
Your other transcripts are not touched — they are still on disk, in the other location.

The same panel also states which version is running, which wire protocol the page and the process agreed
on, and the command to verify the install. It is the page to open when you are not sure what you are
looking at.

## What you have now

- One Pi Central installation (a signed release tree from the installer, or the npm package), and a `pi-central` command on your `PATH`.
- A running dashboard you started from a terminal, and know how to stop.
- One backend chosen for the installation, and a place in the app that tells you which.
- One session, still in the list, whose transcript is on disk and which will come back when you start
  Pi Central again.

Optional next steps: put it in your dock, or run it as a real app window —
[the desktop app](../guides/desktop-app.md). Or go straight on to
[sessions and workspaces](../guides/sessions-and-workspaces.md), which explains the difference between a
scratch session and one started in a project directory.
