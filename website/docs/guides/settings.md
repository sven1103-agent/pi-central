---
reader: >-
  someone who wants to change how the app looks or behaves, or who needs to find a path on disk
  and does not want to read a terminal log.
type: >-
  Reference-flavoured how-to. A map of one dialog, with the exact labels.
rests-on: >-
  `packages/ui/src/components/Settings.tsx` (all three panes, every label and note),
  `packages/ui/src/reading.ts` (size and measure bounds, tail), `packages/ui/src/rail-prefs.ts`
  (rail preferences), `packages/ui/src/prefs-store.ts` (`PrefsPersistence`, the three homes, the
  one-time warning), `packages/ui/src/sidecar-prefs.ts`, `packages/ui/src/chooser-prefs.ts`,
  `packages/ui/src/panel.ts`, `packages/ui/src/shortcuts.ts` (`keys.show`),
  `packages/ui/src/build-info.ts`, `packages/orchestrator/src/config.ts` (the default paths),
  `packages/orchestrator/src/package-meta.ts` (`VERIFY_INSTALL_HINT`).
---
# Settings: every control, and where everything lives

## Sections this page must have, and what each must answer

### 1. Open it, and what it is

Questions to answer:

- How do you open it, and how do you close it? (`⚙` at the foot of the left bar, or <kbd>⌘</kbd><kbd>,</kbd>;
  `Close` button or <kbd>Esc</kbd>; focus returns to the trigger.) Verify: `App.tsx` settings wiring,
  `Settings.tsx` effect.
- What is the dialog's title? (`This installation`.) Verify: `<h3 id="settings-title">`.
- What are the three panes, and which one opens first? (`Display`, `Strands Box`, `About` — `Display` first, and
  `Strands Box` only when a Box setup exists.) Verify: `SECTIONS`.
- Why is which pane you last looked at **not** remembered? (It is not a preference; a reader returning to change
  text size should not land on `About` because that is where they were last month. Verify: `Settings.tsx`.)

### 2. Display pane

Questions to answer, one sub-section each, with the exact labels:

**Session browser** (render condition: only when the orchestrator reported a browser)
- `Preview its work in a browser` — a checkbox. Both notes, verbatim. See
  [the session browser](the-session-browser.md).
- The browser path line: `Browser <path>` when it exists, otherwise
  `No browser at <path> — a session browser cannot start. Set PI_CENTRAL_BROWSER to a Chromium binary.`

**Reading** — what each control does, its range, and its default
- `Text size` — a range, 13–18px, default 15. Verify: `READING_SIZE_MIN/MAX/DEFAULT`.
- `Line length` — 50–100ch, default 80, plus `Use the full width`. Verify: `READING_MEASURE_*`, `READING_MEASURE_FILL`.
- `Newest line` — `Held above the foot` / `Flush with the foot`. Verify: `READING_TAIL_*`.
- `Reset to defaults`, disabled when already at the defaults.
- The note: `Affects the transcript only. Raising the size widens the line too, because the measure is relative
  to the text.`
- Answer: why is there no alignment control? (Centring was tried once and produced five defects; it is
  deliberately not offered. Verify: `reading.ts` header.)

**Session list**
- `Width` — a range, 220px to the window's own maximum, step 8.
- `Compact rows where nothing needs doing` — the `calm` density.
- `Show the session list` — unticking hides the rail; the label flips to `Hidden — open it from ☰ in the left
  bar`.
- `Zen mode (reading focus)` — the checkbox reads `The conversation has the window` when on.
- `Fold small groups` — `Idle` and `Stopped` only.
- `Reset to defaults`.
- The note: `Affects the list of sessions only. A session that is running, failed, or waiting for an answer is
  always shown.`
- Answer: why can `Needs you` / `Failed` / `Running` not be folded? (A blocked session cannot progress without
  the reader, and a session spending money must stay on screen.)

### 3. Strands Box pane

Questions to answer:

- When does this pane exist? (Only when the installation has a Box profile, a saved choice, or a saved choice of
  kind `box`.) Verify: `hasBoxSetup`.
- What does `Launch override` mean when it appears? (An environment variable is in force and the saved choice is
  not; the sentence is `This server is using an environment variable instead of the saved choice. Remove the
  override and restart Pi Central to use or change the saved profile.`, plus `Saved Box profile: <name>`.)
- What does the profile panel show, and what are its actions? (`Use a different Box profile` /
  `Review saved choice`, the profile's path, Box's verdict, and `Technical details`.) Verify:
  `BoxProfilePanel.tsx` — read it before writing this section; it is the least-documented surface.
- What does `Restart Pi Central to use the saved profile <name>.` mean, and why a restart? (A session's backend is
  fixed at launch.)
- What is the projection panel? (Which providers the profile can reach, and which are missing a route or a
  credential.)

### 4. About pane

Questions to answer, with the exact row labels:

**This build**
- `Version` — the package version, read from the manifest.
- `UI build` — the commit and build time of the page you are looking at; `built outside a git checkout, so there
  is no commit to name` when there is none.
- `Served UI` — the entry bundle the orchestrator says it is serving, plus `built <timestamp>`; `the orchestrator
  did not report what it is serving` when it cannot.
- `Protocol` — `v<n>`, then `matches this UI (v<n>)` or `MISMATCH — …`.
- Answer the question this whole pane exists for: **"is the page I am looking at built from the code on disk?"**
  (Compare `UI build` with `Served UI`. If they disagree, the tab is holding an older document.)

**Where things live**
- `Preferences` — one of three sentences: `in this installation, so they survive a restart and an update`,
  `in this browser's storage for this address only, so a different port loses them`,
  `nowhere durable — they are lost when this window closes`. Verify: `prefsPersistenceLabel`.
- `Sessions` — the session store path, copyable.
- `Workspaces` — the scratch workspace root, copyable.
- `Agent root` — plus `managed by Pi Central` or `external — not created or modified by Pi Central`.
- `Agent keychain` — **verified absent on this build.** `Settings.tsx` renders the row from
`InstallFacts.keychain`, and `transport.ts` declares the field but never populates it: the keychain machinery was
deleted (issue #309). So today this row never appears, and the panel's `KeychainFact` code is unreachable. Do not
document it as a feature; the manual's report carries this as a code defect.

**This copy**
- The paragraph about `npm audit signatures` and the startup banner's `running from` line. Verify:
  `VERIFY_INSTALL_HINT`, `Settings.tsx` `This copy` section.

**Updates**
- The statement that this build does not check for updates. Verify: `Settings.tsx` `Updates` section — and
  compare with `packages/app/src/main.ts`, which **does** have `Check for Updates…` in the desktop app's menu. The
  dashboard and the app differ; say which surface each claim is about.

### 5. Where preferences are kept, and why it matters

Questions to answer:

- Which three homes can hold them, and what decides? (The installation's store; `localStorage` against an older
  orchestrator; `localStorage` when the installation did not answer. Verify: `prefs-store.ts` header.)
- Why was `localStorage` alone broken? (It is per **origin**, and the desktop shell launches on a different port
  every time, so every preference was silently lost on every launch. Verify: `prefs-store.ts` header, ADR-0019.)
- What happens when a preference cannot be saved? (`nowhere durable`, or a note on the `Preferences` row — stated
  once, not once per key.) Verify: `Settings.tsx` `prefsProblem`.
- Which keys exist, and what are they called? (Verified: `pi-central.roster`, `pi-central.rail`,
  `pi-central.panel`, `pi-central.reading`, `pi-central.trace`, `pi-central.trace.order`,
  `pi-central.chooser`, `pi-central.model-scope`. `pi-central.update-reload` and
  `pi-central.protocol-reload` are tab-scoped marks in `sessionStorage`, not preferences. Verify each from
  its own module's `export const`; do not guess a key name.)

### 6. What is deliberately absent

Questions to answer:

- Is there an update-check toggle? (No. A control that looks functional and is not is worse than its absence.
  Verify: `Settings.tsx` `Updates` paragraph, `DESIGN.md` §12.)
- Is there a theme or a dark-mode switch? (Verify — check `styles.css` for a theme mechanism before answering.)
- Is there a per-session isolation toggle? (No. Verify: `DESIGN.md` §1 "Absent".)

## Source notes

- Every string in this page is a UI string; quote them, do not smooth them into prose.
- The `Strands Box` pane is the one place where this page could easily describe a flow it has not read. Read
  `BoxProfilePanel.tsx` and `BoxProfileProjectionPanel.tsx` before writing those two sub-sections, or leave them
  as questions with sources.
- The keychain row is a live risk: the feature it documents may have been removed. Verify before publishing.
