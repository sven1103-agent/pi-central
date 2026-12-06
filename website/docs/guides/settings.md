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
  `packages/ui/src/build-info.ts`, `packages/ui/src/components/BoxProfilePanel.tsx`
  (`facts`, the review, the refusal), `packages/ui/src/components/BoxProjectionPanel.tsx`,
  `packages/orchestrator/src/config.ts` (the default paths, `sandboxSelection`),
  `packages/orchestrator/src/package-meta.ts` (`VERIFY_INSTALL_HINT`).
---
# Settings: every control, and where everything lives

Open it with the `⚙` at the foot of the left bar, or <kbd>⌘</kbd><kbd>,</kbd>. The dialog is titled
**This installation**; close it with **Close** or <kbd>Esc</kbd>, and focus returns to the control that
opened it.

There are three panes, in this order: **Display**, **Strands Box**, **About**. `Display` opens first, and
`Strands Box` only exists when this installation has a Box profile, a saved choice, or a saved choice of
kind Box. Which pane you last looked at is **not** remembered: it is not a preference, and a reader
returning to change the text size should not land on `About` because that is where they were last month.

## Display

### Session browser

Rendered only when the orchestrator reported a browser, so a machine without one is told nothing rather
than offered a switch that would fail. How to tell which case you are in, and what the two notes mean, is
in [the session browser](../guides/the-session-browser.md).

- `Preview its work in a browser` — the switch. It applies to a **new** session: a session already
  running was given its policy when it started and cannot gain a browser afterwards.
- `Browser <path>` when the binary exists, otherwise
  `No browser at <path> — a session browser cannot start. Set PI_CENTRAL_BROWSER to a Chromium binary.`

### Reading

These affect the transcript and nothing else.

- `Text size` — 13px to 18px, default 15.
- `Line length` — 50ch to 100ch, default 80, plus `Use the full width`.
- `Newest line` — `Held above the foot` or `Flush with the foot`.
- `Reset to defaults`, disabled when you are already at them.
- The note: `Affects the transcript only. Raising the size widens the line too, because the measure is
  relative to the text.`

There is no alignment control. Centring was tried once and produced five defects, so it is deliberately
not offered rather than temporarily missing.

### Session list

These affect the rail and nothing else.

- `Width` — 220px up to the window's own maximum, in steps of 8.
- `Row density` — one checkbox, `Compact rows where nothing needs doing`.
- `Show the session list` — the text beside the box reads `Shown beside the conversation`, or
  `Hidden — open it from ☰ in the left bar` once unticked. Below 1024px the window has already decided, so
the box does nothing there.
- `Zen mode (reading focus)` — the checkbox reads `The conversation has the window` when on, or
  `Step the chrome back around the conversation` when off. It folds the window's chrome and not the
conversation: the session's details become a tab on the conversation's edge.
- `Fold small groups` — two checkboxes, `Idle` and `Stopped`, and nothing else.
- `Reset to defaults`.
- The note: `Affects the list of sessions only. A session that is running, failed, or waiting for an
  answer is always shown.`

`Needs you`, `Failed` and `Running` cannot be folded, and that is a rule rather than a gap: a blocked
session cannot progress without you, and a session spending money has to stay on screen.

## Strands Box

*This pane exists only on an installation that has a Box profile, a saved choice, or a saved choice of
kind Box. What the backend is, and how to choose one, is [your sandbox](../guides/your-sandbox.md).*

### Launch override

Shown when an environment variable is in force for this launch. It reads:

> This server is using an environment variable instead of the saved choice. Remove the override and
> restart Pi Central to use or change the saved profile.

If a Box profile is saved as well, a second line names it: `Saved Box profile: <name>`. An override never
replaces the saved choice — it wins once, and the pane says so.

### The profile panel

When a profile is configured, the panel is headed **Configured Box profile** with one action beside it:
**Use a different Box profile**, or **Review saved choice** when a change is already staged.

It shows two facts, each copyable: `Profile name` and `Profile file` — the path to the `profile.toml` Box
reads. Beneath them:

> This file belongs to you. Pi Central checks it with Box and never edits it.

**Check this profile in a folder** is the action that makes the file mean anything. Its help text is
`Box checks whether the configured profile can be used in this folder. Checking doesn't change the profile
or start a session.` Choose a folder, then press **Check profile with Box** — or **Preview profile** when
no file exists at the path yet. Three outcomes, three screens:

| Outcome | What you get |
| --- | --- |
| Checking | `Box is validating your profile. This takes a moment.` |
| Accepted | `Profile checked` and `Folder checked` — Box resolved the profile for that directory. It does **not** mean a provider call worked. |
| Refused | `Box refused <name>` with Box's own message, then `Edit that file, then check the profile again.` and **Choose another profile**. |

A refusal also stops a session launch, with no fallback to Safehouse and no unconfined `pi`. The
`Session` panel's `Validation` row carries the same verdict for a session that did start.

If the file is gone, the panel says `No profile at this path. Preview a starting profile from your Pi
configuration.` — or, for a saved choice whose file has vanished, `The saved profile file is missing.
Restore it, or use a different Box profile in Settings.`

### Why a change needs a restart

A session's backend is fixed when it was started, so a new profile cannot be applied to sessions that are
already running. The pane states the consequence: `Restart Pi Central to use the saved profile <name>.`

### Provider projection

Reports what Pi Central wrote for this profile, and what it deliberately did not:

- The paragraph: `Pi Central writes the provider and credential files the profile points at, and
  refreshes them from your Pi settings before each session. Your profile is never edited.`
- `Last refreshed`, `Providers in the box`, and `Changed` (`yes, at that refresh` or
  `no, already current`).
- A finding when the box cannot reach a provider you have: `No route in your profile for …`, or
  `No credential in this server’s environment for …` — each naming the remedy without taking it, because
  a route is your profile's business. A projection with no findings and at least one provider says
  `Every provider in the box has a route and a credential.`

## About

### This build

- `Version` — the package version, read from the manifest it shipped in.
- `UI build` — the commit and build time of the page you are looking at, or
  `built outside a git checkout, so there is no commit to name`.
- `Served UI` — the entry bundle the orchestrator says it is serving, plus `built <timestamp>`, or
  `the orchestrator did not report what it is serving`.
- `Protocol` — `v<n>`, then `matches this UI (v<n>)` or a mismatch warning.

This pane exists to answer one question: **is the page I am looking at built from the code on disk?**
Compare `UI build` with `Served UI`. When they disagree, the tab is holding an older document than the
one being served — which is the state that makes a freshly added control look like a missing feature.

### Where things live

- `Preferences` — one of three sentences: `in this installation, so they survive a restart and an
  update`, `in this browser's storage for this address only, so a different port loses them`, or
  `nowhere durable — they are lost when this window closes`.
- `Sessions` — the session store path, copyable. Under Box it is the profile's own storage; under
  Safehouse it is `~/.pi/agent/sessions`.
- `Workspaces` — the scratch workspace root, copyable.
- `Agent root` — plus `managed by Pi Central` or `external — not created or modified by Pi Central`.
- `Agent keychain` — **never appears on this build.** The row is rendered from `install.keychain`, and the
  orchestrator's transport declares that field but never populates it: the keychain machinery was deleted,
  including the lock-state check. Do not go looking for a missing setting; the code for the row is
  unreachable rather than the fact being absent.

### This copy

The paragraph naming `npm audit signatures` and the startup banner's `running from` line, so you can tell
an installed copy from a checkout.

### Updates

This build does not check for updates, and the pane is a statement rather than a control:

> This build does not check for updates. When it does, checking will be **off unless you turn it on**, will
> send nothing but the package name, and will never install anything without asking.

The **desktop app** does check, from its own menu — `Check for Updates…` and `Update Pi Central…`. The two
surfaces differ, and neither claim covers the other.

## Where preferences are kept, and why the port matters

Preferences can live in three homes, in this order of preference: the installation's own store; the
browser's `localStorage` when the orchestrator is older and does not offer the store; and `localStorage`
when the installation did not answer at all. The `Preferences` row states which is in force.

`localStorage` alone was the bug: it is partitioned per **origin**, and the desktop shell asks the kernel
for a new port on every launch, so every preference was silently lost each time.

When a preference cannot be saved, the row says `nowhere durable`, or carries a short note — stated once,
not once per key.

The preference keys, if you need to inspect or clear them: `pi-central.roster`, `pi-central.rail`,
`pi-central.panel`, `pi-central.reading`, `pi-central.trace`, `pi-central.trace.order`,
`pi-central.chooser`, `pi-central.model-scope`. `pi-central.update-reload` and
`pi-central.protocol-reload` are tab-scoped marks in `sessionStorage`, not preferences.

## What is deliberately absent

- **No update check in the dashboard.** A control that looks functional and is not is worse than its
  absence.
- **No per-session isolation toggle.** A session is sandboxed or it was started with `--direct`; that is a
  launch decision, not a switch a page can flip.
- **No theme switch.** The app is dark only, by decision: the state hues were contrast-tested against one
  background, and an untested inversion is how a light mode becomes a contrast regression.

## See also

- [Your sandbox](../guides/your-sandbox.md) — choosing the backend, and what a refused profile means.
- [The session browser](../guides/the-session-browser.md) — the switch in the `Display` pane.
- [Command line](../reference/command-line.md) — the environment variables behind these panes.
