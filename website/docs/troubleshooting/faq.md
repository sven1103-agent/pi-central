---
reader: >-
  someone deciding whether Pi Central fits how they work, or asking a question that is not a
  failure.
type: >-
  Explanation (understanding-oriented), in question form. Each answer states a limit where there
  is one.
rests-on: >-
  the same files as the pages it links to; also `packages/orchestrator/src/config.ts`
  (`bootSandbox`, `resolveSandboxInstallation`), `packages/orchestrator/src/ws-origin.ts` (who may
  open the socket), `packages/orchestrator/src/server.ts` (when the Seatbelt probe is skipped),
  `packages/ui/src/roster.ts`, `packages/ui/src/prefs-store.ts`, `docs/PRINCIPLES.md`, ADR-0002,
  ADR-0004, ADR-0008, ADR-0013, ADR-0019, ADR-0020, ADR-0021.
---
# FAQ

## Is this a fork of Pi?

No. It supervises `pi` — it starts one `pi` process per session, in `--mode rpc`, and talks to it over stdio. If Pi
is not installed, Pi Central has nothing to run. It also writes almost nothing into your Pi environment: one
namespaced extension, used for `/reload`, and nothing else. That restraint is a stated principle, not an accident.

## Which sandbox will my sessions get?

One of two backends. **Strands Box** is the one that stays: it runs on macOS and Linux, and first-run setup
leads to it. **Agent Safehouse** is a macOS-only fallback, and it is **removed in the next minor release**.
Settings → Strands Box and the `Session` panel's `Mode` chip both state which one is in force, and the startup
banner names it too. [Your sandbox](../guides/your-sandbox.md) covers choosing one and what a refused profile
means.

## Does a Box session work the same way as a Safehouse one?

Mostly, and the differences are the ones that matter. A session under Box runs as `box run <profile> -- …` under a
profile **you** own: Pi Central checks it with Box in the session's folder before every launch, refuses to start if
Box refuses it, and never edits it.

Two consequences worth knowing before you commit to Box:

- **A provider your profile does not route is unreachable.** The generated-profile review and the `Provider
  projection` panel both name the gap; adding the route is your profile's business, not Pi Central's.
- **Pi Central no longer runs a browser of its own.** The `Preview its work in a browser` control is gone, and a
  browser is now something your profile allows — see
  [the session browser](../guides/the-session-browser.md).

## Why can I not run it on Linux?

You can, and it is **in development rather than finished**. `pi` has been measured to start inside a Strands Box on
Linux, the deny set translates, and Pi Central skips the Seatbelt probe there because there is no Seatbelt. What is
still outstanding is a deny proven against a live Linux session, so a confinement claim on Linux rests on the
backend's own testing rather than on ours. The remaining work is scoped in
[`docs/INCREMENT-9-PORTABLE.md`](../../../docs/INCREMENT-9-PORTABLE.md), and the reasoning is in
[ADR-0020](../../../docs/decisions/0020-a-sandbox-is-a-defined-boundary.md). Treat Linux as something to try, not
something to depend on.

## Why does it refuse to start from my editor?

Because Seatbelt does not nest. An editor task runs inside the editor's own sandbox, so `sandbox-exec` cannot apply a
second profile, and every session would fail. The refusal is a better symptom than a dashboard full of failures. See
[install](../getting-started/install.md) §3 and [common problems](common-problems.md). This applies on macOS; a
Linux Box launch does not run that probe.

## Can two sessions see each other's files?

Not through the sandbox. Each session gets a boundary composed for its own directory. Under Safehouse a base profile
denies the credential paths (SSH, git config, cloud CLI config) to all of them; under Box the operator's profile
carries that deny set in its `[filesystem]` list, which every process in the box keeps. Two sessions in the **same**
directory is a supported and normal setup, and those two do share the files in it — they are the same directory.

There are deliberate exceptions, each a documented constraint rather than an oversight: loopback networking is
reachable, and under Safehouse `~/.pi` is readable and writable by every sandboxed session. The reasoning is in
[`docs/CONSTRAINTS.md`](../../../docs/CONSTRAINTS.md) (C5, C6).

## Can I move a session to a different directory?

No, and there is no plan to add it. A session's directory decides its sandbox, so changing it mid-conversation would
mean re-composing a boundary around a process that is already running. Start a new session where you want to work.
The old conversation stays readable and resumable in its own directory.

## What happens to my work if I quit?

Nothing is lost, in the sense that matters. Transcripts are written by Pi as a run progresses, so they are on disk
whenever you stop. What stops is the **process**: on the next launch, Pi Central reopens the sessions that were open,
in their recorded directories and modes. Your unsent drafts, though, live in the page and are gone when the page
closes.

## Where are my preferences stored, and why does the port matter?

In the installation, not in the browser. Preferences used to live in `localStorage`, which is partitioned per
**origin** — and the desktop shell picks a new port on every launch, so every preference was silently lost each time.
They now travel over the socket and are written into Pi Central's state directory. `Settings → About → Where things
live` states which of the three homes is in force.

## Is it offline-capable?

No, deliberately. The dock app is a real window and a real icon, but every screen is fed by the socket, so with the
orchestrator stopped the app says `disconnected` rather than showing a stale dashboard. A service worker that
pretended otherwise would install, open, and be useless while implying it worked.

## Can I reach it from my phone, or another machine?

No. It binds `127.0.0.1` only. Loopback is not a security boundary — any local process can reach it — but a phone is
not on loopback, and exposing the socket would mean exposing `start`, `prompt`, `stop` and `delete` to whatever can
reach the port.

## Is the dashboard multi-user?

No. It is a single-user local tool. There is no authentication because there is no remote surface: the only clients
allowed to open the socket are the page the process serves and any origin you name with `--ui-origin`. A page you
happen to visit in the same browser is refused at the handshake.

That check is a boundary against **pages**, not against processes. A local program running as you can send any
header it likes.

## Why does a session sometimes say `NO ISOLATION`?

Because it was started with `--direct`, which skips the sandbox. That is a developer flag for feasibility testing.
The banner at the top of the window says `Direct mode: sessions are not sandboxed`, and the chip is on the session.
If you see it and did not ask for it, stop the process and start it without the flag.

## Where does the agent's identity come from — my git config and SSH keys?

Not from yours. A session runs as an **agent identity**: its own credential root with its own SSH key, its own
`gitconfig`, its own `gh` credentials. Your host credentials are denied to the sandbox. Pi Central either manages
that root or adopts one you already maintain, and `Agent root` in Settings says which. Setting one up is in
[`docs/AGENT-SETUP.md`](../../../docs/AGENT-SETUP.md).

## Can I edit a file in the browser?

No. The file panel reads and shows; it does not write. That is a deliberate scope choice with a documented amendment
path, not a missing button — ask the agent, or use your editor.

## Can I fork or clone a conversation?

Not yet. `New session here` starts an **empty** conversation in the same directory; it does not copy the transcript.
The two sessions share files and know nothing about each other.

## Does it check for updates?

The desktop app does, from its menu: `Check for Updates…` and `Update Pi Central…`. The browser dashboard does not,
and **Settings → Updates** says so in as many words. A control that looks functional and is not is worse than its
absence, which is the same rule that removed other not-yet-built toggles.

## Why is the newest line not at the bottom of the window?

Because you can choose. `Settings → Display → Reading → Newest line` offers `Held above the foot` and
`Flush with the foot`. On a tall window, holding it above the foot keeps it where your eyes already are.

## What is the framed block with "Data, not instructions" on it?

Tool output and file contents. It marks content that came from the world rather than from the assistant, so you can
tell what the agent wrote from what it read. It is a provenance marker, not a safety guarantee. See
[reading a transcript](../guides/reading-a-transcript.md).

## Why do sessions not come back with their browsers after a restart?

They do not, and that is now expected. Pi Central has no browser of its own any more: there is no session-browser
switch, no per-session port and no `browser` badge to come back. A browser is a grant in your Box profile, so it is
there in every session that profile launches — and a session running under a profile that does not grant one has
none. See [the session browser](../guides/the-session-browser.md).

If the browser is missing **and** the agent's server cannot serve a page to look at, see the neighbouring limit: a
box cannot bind a network port, so the dev server has to run outside it. That is in
[common problems](common-problems.md#a-dev-server-starts-in-a-box-session-but-nothing-can-connect).

## How do I uninstall it?

```bash
npm uninstall --global pi-central
```

That removes the program. It does **not** remove your sessions (`~/.pi/agent/sessions`, or the Box profile's own
storage), your scratch workspaces, Pi Central's own state directory, or any Box profile in
`~/.strands/box/profiles/`. Those are yours; delete them deliberately if you want the disk back. The desktop app, if
you built it, is `~/Applications/Pi Central.app`.
