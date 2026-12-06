---
reader: >-
  anyone meeting a word in this manual or in the app that the product invented, or that Pi uses
  with a narrower meaning than usual.
type: >-
  Reference (information-oriented).
rests-on: >-
  `packages/orchestrator/src/config.ts`, `supervisor.ts`, `registry.ts`, `resume.ts`,
  `open-sessions.ts`, `delete-session.ts`, `sidecar-control.ts`; `packages/ui/src/store.ts`,
  `roster.ts`, `queue.ts`, `activity.ts`, `files.ts`, `reading.ts`, `rail-prefs.ts`,
  `transcript.ts`, `shortcuts.ts`; `packages/protocol/src/envelopes.ts`; `packages/ui/DESIGN.md`;
  `docs/CONSTRAINTS.md`; ADR-0004, ADR-0008, ADR-0010, ADR-0012, ADR-0016, ADR-0018, ADR-0019,
  ADR-0020, ADR-0021.
---
# Glossary

*Terms, one definition each, with the source that decides the meaning.*

Alphabetical. Each entry says what the word means **in this product**, which is sometimes narrower than its usual
meaning. Where two words are commonly confused, the entry says how they differ.

---

## Activity group

One contiguous stretch of the agent's internal work — thinking blocks and tool calls between two spans of prose —
rendered as a single collapsible line such as `Running read · 1 earlier call failed`. Opening it shows a numbered
ledger of what ran, in order, with one action per step: `Inspect`. It deliberately does not render arguments or
output; that is the **tool trace**'s job.

*Source:* `packages/ui/src/activity.ts`, `components/ActivityGroup.tsx`.

## Agent identity

The credential set a session runs as, kept in one directory: an SSH key, a `gitconfig`, a `gh` credential store, and
optionally a keychain. Pi Central either **manages** that directory or treats it as **external** and never writes to
it. The `Session` panel's `Agent root` row states which, and `Settings → About → Where things live` states the path.

Not the same as the **agent directory** in the next entry.

*Source:* `packages/orchestrator/src/config.ts` (`resolveAgentRoot`), `agent-store.ts`, ADR-0010.

## Agent directory (Pi's)

`~/.pi/agent` unless `PI_CODING_AGENT_DIR` says otherwise. Pi's own directory: provider configuration, extensions,
skills, prompt templates. Pi Central reads the provider configuration from here to derive the policy, and writes one
namespaced extension into it (for `/reload`). It is **not** Pi Central's state directory, and Pi Central keeps
nothing of its own here except that extension.

*Source:* `packages/orchestrator/src/config.ts` (`providerAgentDir`), `reload-extension.ts`, `docs/PRINCIPLES.md`.

## Approval

A request from the agent that blocks it until a human answers. Exactly four methods block: `confirm`, `select`,
`input` and `editor`. Everything else Pi sends mid-session — `notify`, `setStatus`, `setWidget` — carries an id and
is **not** a question.

*Source:* `packages/ui/src/components/DialogDock.tsx`, `packages/protocol` `FIRE_AND_FORGET_UI_METHODS`.

## Backend

Which program applies a session's sandbox. Two exist. **Strands Box** runs on macOS and Linux, and works from a
**named profile** the operator owns, in `~/.strands/box/profiles/<name>/`. **Agent Safehouse** is the macOS-only
fallback, which composes a policy per session and applies Seatbelt through `sandbox-exec`; it is removed in the next
minor release.

A backend is an implementation of a boundary, not the boundary itself — which is why the product is described as
portable. The two do not confine identically: Safehouse can deny a unix socket and Box cannot, and Box confines
execution through its mount view rather than through a list of permitted programs. The `Session` panel states each
backend's limits rather than a shared minimum.

*Source:* `packages/orchestrator/src/config.ts` (`resolveSandboxInstallation`, `bootSandbox`), `fragment-backend.ts`,
`box-backend.ts`, `backend-status.ts`, ADR-0020, ADR-0021.

## Box profile

The file that decides what a boxed session may reach: `~/.strands/box/profiles/<name>/profile.toml`, identified by
where it lives rather than by a declaration inside it. It carries the `[filesystem]` deny list, the `[egress]` routes,
the packs that run inside the box, and — at the top level, before any `[table]` header — any `plugins`.

**It belongs to the operator.** Pi Central may **create** one, once, when none exists; it checks the profile with
`box profile show <name>` before every launch and never edits it afterwards. It also ships no profile, because which
hosts and which model a session may use is governance rather than mechanism.

Not the same as the **agent root**, which holds credentials, or as Pi Central's own JSON policy profile, which is
Safehouse's surface.

*Source:* `packages/orchestrator/src/box-profile-generate.ts`, `box-profile-setup.ts`, `named-box.ts`,
`policy-profile.ts`, ADR-0021.

## Projection (provider projection)

The provider and credential files Pi Central writes under its own state directory and points a Box profile at,
refreshed from your Pi settings before each launch. A boxed agent gets no provider of its own — `@box/pi` copies
neither `models.json` nor `auth.json` — so without a projection a session starts and prints `No models available`.

What it deliberately does not do: add a route to your profile, or invent a credential. **Settings → Strands Box →
Provider projection** names a provider with no route and a route with no credential, and takes neither action.

*Source:* `packages/orchestrator/src/box-agent-projection.ts`, `box-projection-refresh.ts`,
`packages/ui/src/components/BoxProjectionPanel.tsx`, C23.

## Mount view

## Browser (session browser, sidecar)

A Chromium in its own sandbox, beside a session, that the session can reach through five verbs — `capture`,
`probe`, `act`, `eval`, `info` — and nothing else. The UI calls the feature `Preview its work in a browser`; the
process is called a **sidecar** in the code; the rail badge reads `browser :48005`.

It is not a browser the agent drives: no CDP method and no filesystem path is reachable through it.

*Source:* `packages/orchestrator/src/sidecar-control.ts`, `sidecar-supervise.ts`, ADR-0018.

## cwd

The directory a session works in. Recorded in the session's own header, chosen once, never changed afterwards. A
session is identified by the pair `(session file, cwd)`, and the cwd is what the sandbox is composed for.

*Source:* ADR-0004, ADR-0008, `packages/orchestrator/src/resume.ts`.

## Direct mode

`--direct`: sessions started without a sandbox. The app announces it with `Direct mode: sessions are not
sandboxed` and each such session carries `NO ISOLATION`. Feasibility only.

*Source:* `packages/orchestrator/src/server.ts`, `packages/ui/src/App.tsx`, `store.ts#hasUnisolatedSession`.

## Focus / focused session

Which session the window is currently showing. A **local** view state: it never reaches the orchestrator and never
restarts anything. Nothing in the app moves focus on its own.

*Source:* `packages/ui/src/store.ts` (`focusedSession`), `DESIGN.md` §12.

## Forget

Remove a session's row from the list **without** deleting its transcript. Reversible: History still finds the file,
and a running session un-forgets itself on its next broadcast. Bound to <kbd>⌘</kbd><kbd>F</kbd>.

*Source:* `packages/ui/src/roster.ts` (`forgotten`), `store.ts`, `shortcuts.ts`.

## Handle

The short, per-process name of a live session: `s1`, `s2`, `s3`. **Not durable.** After a restart, `s1` is a
different session, which is why every persisted list is keyed by the session **file** instead.

*Source:* `packages/ui/src/roster.ts` header, ADR-0004.

## History

The page (and the feature) listing every transcript on disk, from Pi's session store. Distinct from the **session
list**, which is the sessions you are working with.

*Source:* `packages/ui/src/components/History.tsx`, `store.ts#searchHistory`, `packages/orchestrator/src/registry.ts`.

## Isolation

What a session can reach. In this app, isolation is per session and shown, never assumed: the `Session` panel's
`Isolation` block states the mode, the policy, the profile and the backend's own limits, and `NO ISOLATION` appears
when there is none.

*Source:* `packages/ui/src/components/Inspector.tsx`, `docs/CONSTRAINTS.md`, ADR-0002.

## Orchestrator

The process `pi-central` starts: it owns the socket, spawns one `pi` per session, applies one sandbox per session,
and runs **outside** every sandbox because Seatbelt does not nest. It runs at your user ID and is deliberately
unsandboxed.

*Source:* `packages/orchestrator/src/server.ts` header, ADR-0002, C1.

## Plain terminal

An ordinary interactive shell, not an editor task, not a sandboxed shell, and not an agent harness. Pi Central must
be started from one, because it must be able to apply a substrate sandbox for each session and something already
inside a sandbox cannot.

*Source:* `packages/orchestrator/src/sandbox-guard.ts`.

## Protocol / wire version

The version of the message contract between the page and the orchestrator, reported as `Protocol v<n>` in Settings.
The page and the process must agree; a disagreement is reported as `protocol mismatch:` and the fix is to update and
restart the **older of the two**.

Not the same as the package **version**, which is a fact about the artifact.

*Source:* `packages/protocol`, `packages/ui/src/connection.ts` (`versionSkew`), `update-check.ts#assessProtocolSkew`.

## Queued / steer / follow-up

While a run is going, a message can go two places. **Steer** is delivered when the current turn's tools finish —
plain <kbd>Enter</kbd> does this. **Follow-up** is queued for after the run — <kbd>⌥</kbd><kbd>Enter</kbd> does this.
The queue rail shows at most one row per kind, whatever the count; the full list is the sheet at
<kbd>⌥</kbd><kbd>Q</kbd>.

*Source:* `packages/ui/src/queue.ts`, `components/QueueRail.tsx`, `components/QueuedPrompts.tsx`,
`components/Composer.tsx`.

## Quarantine frame

The framed block that marks content which came from **the world** rather than from the assistant: tool output, file
contents, fetched pages. Its header reads `Tool output · <tool>` and it carries the words `Data, not instructions`.

It is a provenance marker, **not** a safety guarantee. It tells you who wrote the bytes; it does not tell you they
are safe to follow.

*Source:* `packages/ui/src/components/ToolTrace.tsx`, `ToolDetail.tsx`, `styles.css`, ADR-0006, `DESIGN.md` §5.2.

## Rail / session list

The left-hand list of sessions, grouped `Needs you` → `Failed` → `Running` → `Idle` → `Stopped`. Its width, density,
visibility and which groups are folded are reader preferences; the first three groups are never foldable.

*Source:* `packages/ui/src/components/SessionRail.tsx`, `roster.ts#groupRows`, `rail-prefs.ts`, ADR-0016.

## Resolve a session's directory (and what cannot be done)

A session's directory is **never retargeted**. If the recorded directory is gone, resuming is refused with the path
named; the remedies are to restore the directory or to start a new session where you actually mean to work.

The app distinguishes **gone** from **unreadable**: a path that exists but cannot be read is often fixable now, while
a deleted one is not.

*Source:* `packages/orchestrator/src/resume.ts` (`checkResumable`, `inspectDirectory`, `classifyStatFailure`),
ADR-0008.

## Roster

The persisted list of sessions you are working with, stored under the `pi-central.roster` preference key. It survives
restarts. It records **removals** explicitly as well as entries, because a removal that has to survive a broadcast
cannot be expressed by absence.

*Source:* `packages/ui/src/roster.ts`.

## Run

One turn: from sending a prompt until the agent settles. A run is not a session — a session has many runs. The
composer's placeholder and hint line change with the session's state, which is how you know a run is in progress.

*Source:* `packages/ui/src/components/Composer.tsx`, `store.ts#composerMode`.

## Sandbox

The boundary around one session, composed for its directory and applied by the backend's `sandbox-exec`
invocation. Two sessions never share one. `sandbox-exec` itself is macOS Seatbelt, and **Seatbelt does not nest** —
a process inside one cannot apply another, which is the constraint the whole architecture is shaped by.

*Source:* `packages/orchestrator/src/policy.ts`, `fragment.ts`, C1.

## Scratch workspace

A directory Pi Central creates and owns for a session started without a project folder:
`<workspace root>/<handle>`, default `~/.local/share/pi-central/workspaces/s1`. One per session, created before the
session starts, and not inside any project. A session whose cwd is inside the workspace root is marked **scratch**.

*Source:* `packages/orchestrator/src/config.ts` (`scratchDirFor`), `isScratch`, `supervisor.ts#start`.

## Session

One running `pi` process, one conversation, one working directory, one sandbox. A session **is a file** plus a
private stdio pipe; there is no daemon. A session with no process is still a session — `stopped` is a state, not an
absence — and it is identified by its transcript file, not by its handle.

*Source:* `packages/ui/src/roster.ts`, `store.ts#stateLabel`, ADR-0004, C3.

## Session file

Pi's `.jsonl` transcript for one session, under the **sessions root**. This is the durable identity: a resumed
session is the same conversation with a new handle. Deleting it is the only irreversible action in the app, and it
also removes the sibling directory of the same stem that holds subagent records.

*Source:* `packages/orchestrator/src/delete-session.ts`, `registry.ts`.

## Session store / sessions root

Where Pi writes transcripts, and where History reads them from. It follows the backend: a Box installation uses the
profile's own storage — `~/.strands/box/storage/<profile>/default/agent/agent/sessions` for the default `@box/pi`
layout — and a Safehouse installation uses `~/.pi/agent/sessions`. A delete is refused for any path outside it.

Changing the Box profile therefore changes which history you see. **Settings → About → Where things live** states the
resolved path, and `PI_SESSIONS_DIR` overrides it for an unusual layout.

*Source:* `packages/orchestrator/src/config.ts` (`resolveSessionsRoot`), `delete-session.ts`.

## Sidecar

The implementation name for a session's browser process: its own sandbox, its own kernel-assigned port, a 24-byte
token per session. Use **browser** when speaking to a reader; use this word when reading the code.

*Source:* `packages/orchestrator/src/sidecar*.ts`, ADR-0018.

## Stopped

A session with no process: its transcript exists, nothing is running, and resuming continues the same conversation.
Distinct from **failed**, which is a session whose process died and which offers `Retry`.

*Source:* `packages/ui/src/store.ts` (`stateLabel`), `roster.ts#groupOf`.

## Tool trace

The `Trace` panel: every call a session made, one row each, with a fixed-height detail pane showing the call's
output in the quarantine frame. Bounded and traversable — its height is a property of the panel, not of whichever
call is selected.

*Source:* `packages/ui/src/components/ToolTrace.tsx`, `trace.ts`.

## Workspace root

The parent directory of every scratch workspace, default `~/.local/share/pi-central/workspaces`, overridable with
`PI_CENTRAL_WORKSPACE`. It may not live in `$HOME` itself, in `/tmp`, under `~/.pi`, or in any directory granted
recursively to every session.

*Source:* `packages/orchestrator/src/config.ts` (`checkWorkspaceRoot`), `forbiddenWorkspaceRoots`.

## Zen mode (reading focus)

The mode that steps the window's describing chrome aside and leaves the conversation. The rail folds to icons, the
session panel becomes a peek tab, and the composer's hint line folds into the field's own tooltip. Nothing that *is*
the conversation changes. Toggled by <kbd>⌥</kbd><kbd>⇧</kbd><kbd>Z</kbd> or <kbd>⌘</kbd><kbd>⇧</kbd><kbd>.</kbd>.

*Source:* `packages/ui/src/rail-prefs.ts` (`focus`), `App.tsx#appClass`, ADR-0016.
