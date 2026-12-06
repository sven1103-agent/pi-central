---
reader: >-
  someone whose agent is writing front-end code and keeps asking them to check the layout, or who
  has seen a `browser :48005` badge on a session row and wants to know what it is.
type: >-
  How-to guide (problem-oriented), with one section of explanation for the limits.
rests-on: >-
  `packages/ui/src/components/Settings.tsx` (`SessionBrowserPanel` — the switch and its two
  notes), `packages/ui/src/sidecar-prefs.ts` (three-valued preference, `effectiveSidecar`, the
  installation holds it), `packages/ui/src/components/OpenDirectorySheet.tsx` (the per-session
  checkbox and its label), `packages/ui/src/rail-prefs.ts` (`sidecarBadge`),
  `packages/ui/src/components/Inspector.tsx` (`Browser` row),
  `packages/orchestrator/src/config.ts` (`sidecar`, `sidecarOffered`, `browser`, `PI_CENTRAL_*`,
  `supportsSidecar`), `packages/orchestrator/src/sidecar-control.ts` (`VERB_NAMES`),
  `packages/orchestrator/src/sidecar-supervise.ts` (`DEV_PORT_BASE` 48000, `devPortFor`,
  `sidecarInstruction`), `packages/orchestrator/src/supervisor.ts` (`sidecarFailureWarning`, the
  Box refusal), `packages/orchestrator/src/startup-error.ts` (`describeSidecar`),
  `packages/orchestrator/src/sandbox-choice.ts` (`hasHostExecutable`), ADR-0018,
  [`docs/UI-SIDECAR-DESIGN-OPTIONS.md`](../../../docs/UI-SIDECAR-DESIGN-OPTIONS.md).
---
# The session browser: letting a session look at the page it just built

## Sections this page must have, and what each must answer

### 0. Which backend this feature needs

Questions to answer, and they go first because they decide whether the rest of the page applies to you:

- Which two things does a session browser require? (Safehouse on the machine, **and** a profile that loads a Pi
  extension accepting `--mcp-config` when the session itself runs under Box. Verify: `supportsSidecar` in
  `config.ts`, and the `sidecarSafehouse ?? "safehouse"` fallback in `supervisor.ts`.)
- What does a Box installation see instead? (`not offered` in the startup banner, and the session warning
  `No session browser: the Box profile must load a Pi extension that accepts --mcp-config before the browser can be
  enabled.` Verify: `supervisor.ts` `sidecarFailure`.)
- Why is that a limitation rather than a bug? (The browser's own process is spawned and confined by Safehouse, not
  by Box, so a machine without Safehouse has nothing to start it with. The slice that removes that dependency is
  [#335](https://github.com/sven1103-agent/pi-central/issues/335).) 
- What should a reader do today? (Use Safehouse when they need the browser — and know that Safehouse is removed in the
  next minor release, so a Box path for the browser has to land first.)

### 1. What it gives a session

Questions to answer:

- In one paragraph: a session gets a real Chrome, in a **sandbox of its own beside the session's**, reachable only
  through a small set of tools the orchestrator dispatches. It is not a browser the agent drives; it is five verbs
  it can ask for. Verify: `sidecar-control.ts#VERB_NAMES`, ADR-0018.
- What are the five verbs, and what does each answer? (`capture` a PNG, `probe` a compact verdict on overflow /
  contrast / overlap / console errors, `act` one real click on a CSS selector, `eval` the JSON result of an
  expression, `info` which origin and which checks. Verify: `sidecar.ts` tool definitions,
  `sidecar-control.ts`.)
- What can the agent **not** do? (No CDP method, no filesystem path, no second action per call, no second origin.
  Verify: `sidecar-control.ts` parse branches; ADR-0018; README's verb table.)
- How does the session know where to serve? (It is told `PI_CENTRAL_DEV_PORT` — `48000` plus an ordinal derived
  from the session id — and told not to fall back to another port. Verify: `sidecar-supervise.ts#devPortFor`,
  `#sidecarInstruction`.)
- Why is the sidecar's own port not predictable? (The kernel assigns it; a derived address collided with sidecars
  left over from earlier launches. Verify: `sidecar-supervise.ts` header, ADR-0018.)

### 2. Turn it on

Questions to answer:

- Where is the switch, exactly? (**Settings** (<kbd>⌘</kbd><kbd>,</kbd>) → `Display` → `Session browser` →
  `Preview its work in a browser`, with the note beneath it. Verify: `Settings.tsx#SessionBrowserPanel`,
  `SECTIONS`.)
- What does its note say in each case? (Two different notes: one when the installation default is on and the
  reader has no opinion — `On by default for this installation, set by PI_CENTRAL_SIDECAR=1 where Pi Central was
  started. This switch overrides it.` — and one otherwise — `A new session gets a browser of its own, beside its
  sandbox, and can open the dev server it runs. Unticked, sessions get none — and a session already running
  cannot gain one.`, plus `It also decides what sessions reopened at the next start get.` Verify: same component.)
- What happens when no browser exists? (The section is not rendered at all — `install.sidecar` is absent — so a
  machine without one is told nothing. The startup banner is where the reason appears instead. Verify:
  `Settings.tsx` condition, `startup-error.ts#describeSidecar`.)
- What is the per-session route? (`Open in a directory…` shows `Preview its work in a browser` beside `Open`, with
  ` (on for new sessions)` appended when the installation default is on. Verify: `OpenDirectorySheet.tsx`.)
- Why does `New session` not offer the checkbox? (A scratch session has no directory to serve yet, so it takes the
  installation default explicitly; the two paths agree by construction. Verify: `App.tsx#onStartSession`.)
- What does the environment variable do, and what does it *not* do? (`PI_CENTRAL_SIDECAR=1` sets the
  **installation default** at startup; the in-app switch overrides it either way, and the switch is what a dock
  app or a Finder-launched `.app` can reach. Verify: `config.ts`, `sidecar-prefs.ts` header.)

### 3. See that a session has one

Questions to answer:

- What does the rail row show? (`browser :48005` on the metrics line, with the title
  `This session has a sandboxed browser at <origin>`. The port is shown because two sessions on different ports
  is the mechanism keeping them apart. Verify: `rail-prefs.ts#sidecarBadge`, `SessionRail.tsx`.)
- What does the `Session` panel show? (A `Browser` row under `Isolation`, carrying the origin the sidecar
  **serves**, not the port it listens on. Verify: `Inspector.tsx` `Browser` block.)
- Why is the badge important at all? (A sidecar is a process and a port that is otherwise invisible until the
  agent happens to use it. Verify: `SessionRail.tsx` comment.)

### 4. What it costs, and what it cannot protect you from

Questions to answer — this section is explanation, and it must not oversell:

- **The dev server port is predictable** (`48000` plus the session's ordinal). A squatter on that port can serve
  the renderer a page it did not write. Verify: `devPortFor`, README's own admission.
- **A session's dev server is reachable from your browser and from every other session.** The per-session port
  prevents collisions, not access. Verify: C5 in [`docs/CONSTRAINTS.md`](../../../docs/CONSTRAINTS.md), README.
- **The renderer runs with `--no-sandbox`**, because Safehouse requires it, so its only confinement is the
  appended policy fragment. Verify: ADR-0018, README "What it is not".
- **`eval` exists.** The agent can run an expression in the page it is reviewing. It is bounded by one origin, a
  deadline and a size cap, not by a filter. Verify: ADR-0018 amendment, `sidecar-control.ts#eval`.
- **A project that starts its own sandboxed child cannot be served from inside a session** (Pi Central itself is
  the clear case). Verify: `sidecarInstruction`'s paragraph on C1.
- What is deleted when the session stops? (The browser process, its config, its policy and its profile. Verify:
  ADR-0018.)

### 5. When it will not start

Questions to answer:

- What does the startup banner say when it is not offered? (`not offered — no browser at <path>. Set
  PI_CENTRAL_BROWSER, or turn on "Preview its work in a browser" in Settings once one is found`. Verify:
  `startup-error.ts#describeSidecar`.)
- What if the browser exists but the setting is off? (`not offered` line, switch present in Settings.)
- What if the path exists but is not executable? (`OFFERED BUT UNSABLE: no browser at <path>`. Verify: same
  function.)
- Which browser does it look for by default? (`/Applications/Google Chrome.app/Contents/MacOS/Google Chrome`, and
  `PI_CENTRAL_BROWSER` points at a different binary. Verify: `config.ts#defaultConfig`.)
- Practical steps for the reader: install Chrome or Chromium, set `PI_CENTRAL_BROWSER`, restart the process, then
  tick the switch. Verify against `config.ts` and `Settings.tsx`.

## Source notes

- The feature's user-facing name is `Preview its work in a browser`, not "sidecar". Use the label the reader sees
  in the UI and introduce "session browser" once, as the name of the surface.
- The noun **sidecar** is the implementation's name for the process. It belongs in the glossary, not in the
  instructions.
- Any claim about isolation must be quoted from ADR-0018 or the README's own "What it is not", not inferred. The
  port is a collision guard, not a boundary.
