---
reader: >-
  someone who has heard of Pi Central and wants to know what it is for, or who has it installed
  and needs to find the page that answers their question.
type: >-
  Explanation (understanding-oriented) with the manual's table of contents attached.
rests-on: >-
  `packages/orchestrator/src/server.ts` (what the process does when it starts),
  `packages/orchestrator/src/config.ts` (`bootSandbox`, where it keeps things),
  `packages/ui/src/App.tsx` (what the window is made of),
  `packages/ui/DESIGN.md` §1 (the information architecture).
---
# Pi Central — the user manual

## What Pi Central is

Pi Central is a local web app that runs several [Pi](https://pi.dev) coding-agent sessions at once,
each in its own working directory, each inside its own sandbox, and shows all of them in one window.

You start it with one command:

```bash
pi-central
```

It prints a URL — <http://127.0.0.1:8787> unless you passed `--port` — and serves the dashboard from
that URL. There is no separate dev server, no config file and no service to install: one process
serves both the page and the socket the page talks to.

It is a **supervisor**, not a fork of Pi. Every session is a real `pi` process; Pi Central starts it,
sandboxes it, feeds it your prompts and shows you what it says. If Pi is not installed, Pi Central has
nothing to run.

## What it is for

`pi` gives you one process, one session, one directory. That stops being enough the moment you want
three tasks in parallel, because a terminal shows you one scrollback at a time and an agent that is
waiting for your approval looks exactly like an agent that is thinking.

Pi Central exists so that:

- you can see every session at once, and which one is blocked on you;
- you can answer an approval from any session without losing your place in another;
- two sessions in two directories cannot read each other's files, so a mistake in one does not reach
  the other.

## What it does not do

Said here, once, so no later page has to hedge:

- **No file editing in the browser.** The file panel reads; it does not write. To change a file, ask
  the agent or use your editor. ([guide](guides/files-and-images.md))
- **No session moving.** A session's directory is fixed when it starts and never changes afterwards.
  If the directory is gone, the session cannot be resumed. ([reference](reference/glossary.md))
- **No remote access.** The app binds loopback only. A phone cannot reach it, and neither can another
  machine.
- **No update checking inside the product.** The desktop app has menu actions for it; the browser
  dashboard does not. ([guide](guides/updating.md))
- **No second sandbox backend after the next minor.** Sessions are confined by **Strands Box**, under a
  profile you own. **Agent Safehouse** is a macOS-only fallback that is removed in the next minor
  release. ([guide](guides/your-sandbox.md))
- **Linux runs, and is not finished.** `pi` starts inside a Box on Linux and Pi Central launches it
  there, but a deny has not yet been proven against a live Linux session, so treat it as in
  development. The reasoning and the port are in
  [ADR-0020](../../docs/decisions/0020-a-sandbox-is-a-defined-boundary.md) and
  [`docs/INCREMENT-9-PORTABLE.md`](../../docs/INCREMENT-9-PORTABLE.md).

## The three words you need first

Almost everything else on this site assumes these. The full list is in the
[glossary](reference/glossary.md).

- **Session** — one running `pi` process, one conversation, one working directory. It has a state
  (`idle`, `working`, `needs you`, `stopped`, `failed`), and Pi Central shows that state rather than
  guessing it.
- **Scratch workspace** — a directory Pi Central creates and owns for a session that was started
  without choosing a project folder. It lives under `~/.local/share/pi-central/workspaces/`, one
  directory per session, and it is not inside any project.
- **Sandbox** — the boundary around a session. A sandboxed session can read and write its own
  directory and very little else. Pi Central shows each session's sandbox in the **Session** panel, and
  which program draws it — Strands Box or Agent Safehouse. ([guide](guides/your-sandbox.md))

## Where to go

### I have just installed it

1. [Install and start it](getting-started/install.md) — prerequisites, the install command, first
   launch, and the one environment it refuses to start in.
2. [Your sandbox](guides/your-sandbox.md) — which program confines a session, how to give it a Box
   profile, and what a refusal means.
3. [Your first session](getting-started/first-session.md) — a real task, from an empty window to an
   approved result.

### I want to get something done

| I want to… | Page |
| --- | --- |
| choose which sandbox my sessions run in, or fix a Box profile | [Your sandbox](guides/your-sandbox.md) |
| run two things at once, or understand scratch vs a project directory | [Sessions and workspaces](guides/sessions-and-workspaces.md) |
| answer an agent that is asking me something | [Approvals](guides/approvals.md) |
| read what an agent did, including the weird framed blocks | [Reading a transcript](guides/reading-a-transcript.md) |
| look at a file or paste a screenshot into a prompt | [Files and images](guides/files-and-images.md) |
| find a conversation I had last week | [History](guides/history.md) |
| let a session look at the page it just built | [The session browser](guides/the-session-browser.md) |
| change the text size, the session list, or turn a browser on | [Settings](guides/settings.md) |
| get a dock icon, or a real app window | [The desktop app](guides/desktop-app.md) |
| update to a newer version | [Updating](guides/updating.md) |

### Something is wrong

- [Common problems](troubleshooting/common-problems.md) — it refuses to start, a session fails, a port
  is busy, `pi` is missing.
- [FAQ](troubleshooting/faq.md)

### Look it up

- [Keyboard shortcuts](reference/keyboard.md) — every binding, and what it does not do.
- [Command line](reference/command-line.md) — every flag, every environment variable.
- [Glossary](reference/glossary.md) — the words this product invented.

### I am working on Pi Central itself

The engineering record is a different tree, and it starts at
[`docs/ARCHITECTURE.md`](../../docs/ARCHITECTURE.md). The hard limits are in
[`docs/CONSTRAINTS.md`](../../docs/CONSTRAINTS.md), and the decisions are in
[`docs/decisions/`](../../docs/decisions/README.md). Nothing on this site is authoritative about
the internals.
