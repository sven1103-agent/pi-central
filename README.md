<p align="center">
  <img src="assets/pi-central-logo-full-dark-mode.svg" alt="Pi Central" width="420" />
</p>

<p align="center">
  <a href="https://www.npmjs.com/package/pi-central"><img alt="npm version" src="https://img.shields.io/npm/v/pi-central" /></a>
  <a href="https://www.npmjs.com/package/pi-central"><img alt="npm downloads" src="https://img.shields.io/npm/dm/pi-central" /></a>
  <a href="https://github.com/sven1103-agent/pi-central/actions/workflows/ci.yml"><img alt="CI status" src="https://github.com/sven1103-agent/pi-central/actions/workflows/ci.yml/badge.svg" /></a>
  <a href="https://github.com/sven1103-agent/pi-central/security/code-scanning"><img alt="dependency vulnerabilities" src="https://img.shields.io/endpoint?url=https://raw.githubusercontent.com/sven1103-agent/pi-central/badges/vulnerabilities.json" /></a>
  <img alt="node version" src="https://img.shields.io/node/v/pi-central" />
  <img alt="license" src="https://img.shields.io/npm/l/pi-central" />
</p>

**A local dashboard for running several [Pi](https://pi.dev) coding-agent sessions at once — each in its
own working directory, each inside its own sandbox.** /paɪ ˈsɛntrəl/

`pi` gives you one process, one session, one directory. Pi Central is the fleet you were missing:

- **See them all.** One rail with every session's state, cost and context burn — instead of three
  terminals and three scrollbacks.
- **Answer them from one place.** The approval dock handles `confirm`, `select`, `input` and `editor`
  for whichever session is blocked.
- **Keep them apart.** Each session gets its own sandbox, drawn by Strands Box under a profile you own.
  They cannot read each other's files.
- **Let the agent see its own work.** Give a session a browser in a sandbox of its own, and it
  screenshots the page it just built instead of asking you to check it.

### 📖 **[Read the manual →](https://sven1103-agent.github.io/pi-central/)**

Install, your first session, answering approvals, reading a transcript, the session browser and
troubleshooting — written for people running Pi Central, not for people building it. This README is the
short version; everything below it is also on the site.

![An eight-second loop of the real dashboard. The rail on the left holds a new-session button and
three groups: *Demo Session 1* under "Running 1" with its green working badge, its scratch workspace,
session number and context burn; a second scratch session under "Idle 1"; and "Stopped 37" folded
shut. In the transcript the assistant's prose streams in — a heading, then numbered sections of a
story arriving line by line, with the *Thinking…* group above it. On the right the session panel
carries the provider, model and thinking pickers; the composer at the foot has its key hints and an
auto-follow toggle; and the topbar reads 2 sessions · 1 running · 2 scratch · connected.](docs/images/dashboard.gif)

**Status: works end to end, verified, and published.** The version is deliberately not written here —
`pi-central --version` reports the version of the package it shipped in. See
[docs/RELEASING.md](docs/RELEASING.md).

## Requirements

Check these first — Pi Central will not run without them, and it is better to know now.

| | Why | Check |
|---|---|---|
| **[Pi](https://pi.dev)** | Pi Central supervises `pi --mode rpc`; it is not a fork of it. | `pi --version` |
| **[Strands Box](https://strandsagents.com/docs/user-guide/box/)** | Confines every session, under a profile you own. macOS and Linux. | `box --version` |
| **Node ≥ 22** | The orchestrator runs TypeScript directly. | `node --version` |

**Agent Safehouse** is still supported as a macOS-only fallback, and it is removed in the next minor release. On a
Linux machine Box is the only option; Linux runs and is **in development**, not yet tested end to end. The manual's
[your sandbox](https://sven1103-agent.github.io/pi-central/guides/your-sandbox.html) page covers choosing a backend
and what a refused profile means.

Optional: **Google Chrome** (or another Chromium), for the session browser. Nothing else needs it, and
`PI_CENTRAL_BROWSER` points at a different binary.

## Install

```bash
npm install --global pi-central
pi-central
```

Open the URL it prints — <http://127.0.0.1:8787> unless you passed `--port`. That is the whole
installation: one process serves both the UI and the socket, so there is no dev server, no config file
and no service to start.

> **Run it from a plain terminal** — not from an editor task, a sandboxed shell or an agent harness.
> macOS Seatbelt does not nest, so a session cannot be sandboxed from inside an existing sandbox. Pi
> Central checks this before binding a port and refuses with an explanation. A Box launch on Linux
> skips that probe, because there is no Seatbelt there.

To check the download is the one the release workflow produced:

```bash
npm audit signatures       # the provenance attestation matches the tarball
```

That answers *"did the publisher produce this?"*, not *"is the publisher trustworthy?"* — Pi Central runs
outside the sandbox with your privileges by design. Why `npx pi-central` cannot be verified this way is
in [docs/RELEASING.md](docs/RELEASING.md).

## Your first session

1. Press **`⌘N`** for a session in an app-owned scratch workspace, or **`⌘⇧O`** to open one in a project
   directory. A session's directory is fixed when it starts and never changes.
2. Type a request that has a visible result, and press **`Enter`**.
3. When the row turns amber, answer the dialog in the middle column — that is the agent blocked on you.

**[Your first session →](https://sven1103-agent.github.io/pi-central/getting-started/first-session.html)**
walks one real task all the way through, including the two questions it asks you.

## How it works

![Pi Central's architecture: a browser UI talks over a loopback WebSocket to an orchestrator, which
runs outside any sandbox and spawns one pi process per session, each inside its own sandbox drawn as a
separate dashed frame.](assets/architecture.svg)

The two boxes on top are ordinary. **The three frames below are the design**: the orchestrator sits
*outside* every sandbox, and each `pi` sits *inside* its own, with no frame shared between them.

That shape is forced by one fact — **Seatbelt does not nest**. A process already inside `sandbox-exec`
cannot apply a second profile, so an architecture that hosted sessions in-process would have no sandbox
at all. Details in [docs/ARCHITECTURE.md](docs/ARCHITECTURE.md).
### Zen mode, when the conversation is all you want

The dashboard gives the fleet half the window because watching several sessions is the point. Reading
one of them is the other half, and it wants the whole window. **Zen mode** steps the describing surfaces
aside — the rail folds to a column of icons, the session panel collapses to a slim *Details* tab, the
composer's hint line folds away — and changes nothing that *is* the conversation.

![The dashboard in Zen mode: everything that describes the fleet has stepped aside. The rail is
narrowed to a column of icons — the mark, a menu, the new-session button, a reload — with no session
list in it; the prose runs as a centred column with the width of the window to itself; the session
panel has collapsed to a slim *Details* tab on the trailing edge, showing the state dot and "1%", with
the panel's own icons stacked beneath it. The composer is still at the foot as a bare field: its key
hints are gone, though *Compact context*, *Reload resources* and *auto-follow on* remain. The topbar
keeps the product mark and a green connection dot and drops the fleet
counts.](docs/images/zen-mode.png)

`⌥⇧Z` toggles it, beside `⌘⇧.`.

## See what the agent built — without a human squinting at it

**Your agent writes a page, then guesses whether it looks right.** It is inside a sandbox, and a sandbox has no
browser: it can start a dev server, but it cannot look at one. So it hands you a layout you have to check, and the
review you were supposed to be doing turns into a bug report.

Pi Central gives the session **eyes of its own** — a real Chrome, in a sandbox of its own, that the agent calls
as a tool. It takes the screenshot, reads the layout, fixes the overflow, and asks again.

> The session browser is driven by Safehouse today, which is why it is a macOS feature of a backend that is going
> away. Making it work under Strands Box is tracked as [issue #335](https://github.com/sven1103-agent/pi-central/issues/335).

![How a session reaches its browser: the orchestrator spawns two sibling sandboxes, an agent on the left
running pi and its dev server on port 48001, and a renderer on the right running Chrome and listening on port
47801, with a gap between the two frames so neither can read the other. The only connection is one wire
labelled MCP over HTTP with a bearer token on every request. Below, the whole surface the agent can ask for:
five chips reading capture, probe, act, eval and info, and no CDP method, no file path.](assets/ui-sidecar.svg)

Turn it on in **Settings → Display → Session browser →** *Preview its work in a browser*, then tick the
box in the directory picker. The agent does not get a browser: it gets a **closed set of five
operations**, dispatched host-side by the orchestrator.

| Tool | What it answers | What it cannot do |
|---|---|---|
| **`capture`** | the page as a PNG, arriving in the transcript as an *image* — the viewport, a region, or the whole page however tall | open any origin but this session's dev server |
| **`probe`** | a compact verdict: horizontal and vertical overflow, contrast, overlap, console errors — with the offending selector named | run a check the sidecar did not define |
| **`act`** | one real mouse click at the centre of an element it located, by CSS selector | type, upload a file, or run a second action in the same call |
| **`eval`** | the JSON-serialisable result of an expression the agent wrote | leave this origin, name a file, or run past its timeout |
| **`info`** | which origin it serves, which checks it offers, whether it is up | answer without a browser for the session that asked |

**No verb accepts a CDP method or a filesystem path, and only `eval` takes an expression.** A
general-purpose browser driver behind a permission prompt is the permission prompt doing all the work. The
session reaches its browser over MCP on loopback with a random token per session, checked on every request —
loopback is reachable by every process on the machine, so the token is the boundary rather than hygiene.

### Why not just run Playwright's MCP server?

We do not reuse it. The difference is **where the decision is made**: Playwright's server offers
**the browser** — 25 tools it cannot be asked to withdraw — while this offers five verbs behind a
`switch` in your checkout. There is no allow-list to defeat, because the only operations that exist are
the ones the orchestrator named.

**The measurement that settles it.** `tools/call browser_evaluate`, named directly with **no auth header**,
returns **200**. The server is the only enforcement point and it enforces nothing, so "exclude the
dangerous tools" is a lock drawn on the outside of the door.

What an attacker gains from the three scenarios that follow — the confused deputy, the neighbouring session
and the injected instruction — is graded measured-vs-inferred row by row in
[docs/UI-SIDECAR-DESIGN-OPTIONS.md](docs/UI-SIDECAR-DESIGN-OPTIONS.md#what-is-measured-and-what-is-inferred).
`eval` is bounded by a timeout and a result cap rather than by its absence.

### What it is not

The renderer runs with `--no-sandbox`, because Safehouse requires it, so the appended fragment is its only
confinement: outbound traffic is pinned to **exactly one port** — this session's dev server — with the
rest of loopback and mDNS denied. It holds no agent identity, and cannot read your `~/.ssh`, git config,
`gh` credentials, `~/.npmrc` or another session's transcripts. A session's dev server is reachable from
your browser and from every other session — the per-session port prevents collisions, not access.

## What works, and what does not

**Works:** several sandboxed sessions in different directories, with verified isolation; live transcripts
rebuilt from Pi's delta-only stream; the approval dock answerable for any session; a bounded tool trace you
can traverse; a read-only file tree and image viewer confined to the session's directory; images where they
belong in the conversation; history searchable by content, with a clear refusal when a session's directory
is gone; a roster that survives a restart; agent-scoped credentials with the host's own denied, and commits
signed as the agent.

**Not yet:** no file editing from the browser, no update checking, no export. Each is a tracked issue
rather than a wish.

## Documentation

**[The manual](https://sven1103-agent.github.io/pi-central/)** is the site for people *using* Pi Central.
Its sources live in [website/docs/](website/docs/index.md) and are built to a static site by
`npm run site:build`.

`docs/` is the **engineering record** — constraints, decisions, architecture and release process, written
for people building, reviewing or auditing Pi Central.

| Document | What it covers |
|---|---|
| [docs/CONSTRAINTS.md](docs/CONSTRAINTS.md) | The Seatbelt nesting limit and its consequences (C1–C24) |
| [docs/ARCHITECTURE.md](docs/ARCHITECTURE.md) | Components, trust boundaries, lifecycle |
| [docs/SANDBOX.md](docs/SANDBOX.md) | How Safehouse is invoked per session, and what the policy denies |
| [docs/POLICY.md](docs/POLICY.md) | The deny set that ships, the Box profile the operator owns, and what may not be widened |
| [docs/AGENT-SETUP.md](docs/AGENT-SETUP.md) | Creating the agent identity a session runs as: SSH key, gitconfig, signing, `gh` |
| [docs/PROTOCOL.md](docs/PROTOCOL.md) | The Pi RPC surface Pi Central depends on |
| [docs/UI-SIDECAR-DESIGN-OPTIONS.md](docs/UI-SIDECAR-DESIGN-OPTIONS.md) | The session browser: the verb set vs a containerised MCP server, with diagrams |
| [docs/DOGFOODING.md](docs/DOGFOODING.md) | Using Pi Central to develop Pi Central, and what breaks if you do |
| [docs/RELEASING.md](docs/RELEASING.md) | Cutting a release: the version source, the tag, provenance, rollback |
| [docs/decisions/](docs/decisions/) | Architecture decision records |
| [packages/ui/DESIGN.md](packages/ui/DESIGN.md) | The UI design system, as implemented |

## Working on this project

Work is organised as **increments** (GitHub milestones) containing **slices** (issues). A slice is sized
to land in one pull request and to be verifiable on its own. See
[docs/INCREMENTS.md](docs/INCREMENTS.md) and [docs/ROADMAP.md](docs/ROADMAP.md), and read
[CONTRIBUTING.md](CONTRIBUTING.md) before opening one.

```bash
npm install && npm run ui:build && npm run server   # from a checkout
npm run verify      # typecheck, tests, documentation references, version agreement, site build
```

Two things that are not obvious from a checkout, both in [docs/DOGFOODING.md](docs/DOGFOODING.md): do not
run Pi Central from the checkout you are editing, and a Vite dev server watching `packages/ui/src` will
reload the interface out from under you.

## Keyboard

| Key | Action |
|---|---|
| `⌘N` | New session in an app-owned scratch workspace — no directory to choose |
| `⌘⇧O` | Open in a directory (the secondary path) |
| `Enter` | Send, or queue while a run is in progress |
| `Esc` | Answer an open dialog → close a popover → stop the run. Never clears your draft |

The app's own sheet is `⌘K`, generated from the same registry as the bindings, so it cannot document a key
that does not exist.

## Principles

Three that explain most decisions. The full nine are in [docs/PRINCIPLES.md](docs/PRINCIPLES.md).

1. **Isolation is the feature.** Never trade per-session sandboxing for convenience.
2. **Never state something false.** A displayed value that is wrong is a defect, not a cosmetic issue.
3. **A peer, not a configurator.** Pi Central writes nothing into your Pi environment — no skills, no
   extensions, no settings.

## License

MIT — see [LICENSE](LICENSE).
