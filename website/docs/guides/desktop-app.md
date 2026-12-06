---
reader: >-
  someone who has Pi Central working in a browser tab and wants either a dock icon or a real
  window that keeps sessions alive when they quit.
type: >-
  How-to guide (problem-oriented).
rests-on: >-
  `packages/ui/public/manifest.webmanifest` (`display: standalone`), `packages/ui/public/sw.js`
  (only fingerprinted assets cached, `index.html` never cached, not an offline app),
  `packages/ui/src/main.tsx` (the service worker is registered only in a production build),
  `packages/app/src/main.ts` (the menu, the quit dialog, `runtime.json`, `⌘Q`),
  `packages/app/src/executables.ts` (missing-binary messages), `scripts/install-app.mjs`,
  [`docs/APP-SHELL.md`](../../../docs/APP-SHELL.md), ADR-0013.
---
# The desktop app, and the dock icon

*Three options, in increasing order of cost.*

## Sections this page must have, and what each must answer

### 1. Pick one

Answer, in a table, what each option is and what it costs:

| Option | What you get | What costs you |
| --- | --- | --- |
| a browser tab | nothing to install; sessions die with the process | no dock icon; you must keep the tab |
| add to dock (PWA) | a dock icon, a window with no tab bar, works for Safari and Chromium | **not offline**; still dies if the process is stopped |
| the native `.app` | a real window, `⌘Q` that asks before stopping sessions, sessions that outlive the app, update actions in the menu | needs a checkout and a build; macOS arm64 only; not notarised |

Verify each cell against `manifest.webmanifest`, `sw.js`, `docs/APP-SHELL.md`.

### 2. Add it to your dock (PWA)

Questions to answer:

- Exactly how, per browser? (Safari: *File → Add to Dock*. Chrome/Edge: the install icon at the right end of the
  address bar, or *⋮ → Install page as app*. Firefox: **not supported** — no PWA install on desktop.) Verify:
  README's dock table, which is a claim about browsers rather than about this code; re-check it or say it is
  inherited.
- What do you get? (Pi Central's mark in the dock, a window with no tab bar and no address field.)
- **Is it offline?** (No, deliberately: every screen is fed by the socket, so with the orchestrator down the page
  says `disconnected`. The service worker caches only fingerprinted assets and never `index.html`, so a rebuild is
  picked up. Verify: `sw.js` header, `main.tsx` registration.)
- What is the one consequence a dock user must know? (A dock window inherits **no shell environment**, so an
  orchestrator it launched sees none of your shell's variables. Verify: `packages/app/src/main.ts` — the
  orchestrator is spawned with an explicit environment, not an inherited one.)
- Whose `pi` and `safehouse` does it use? (Whatever the process was started with — the PWA is a window onto an
  already-running process.)

### 3. Build the native app

Questions to answer:

- The commands: `git clone`, `npm install`, `npm run install-app`, `open ~/Applications/Pi Central.app`. Verify:
  `scripts/install-app.mjs`, `docs/APP-SHELL.md` "Building it".
- What does the script refuse, and why? (Anything but macOS arm64; a `.dmg`, notarize or publish target. Verify:
  `install-app.mjs`, `docs/APP-SHELL.md`.)
- Is an Apple Developer account needed? (No. No admin rights either. It installs to `~/Applications`.)
- **What it actually is:** a **launcher**. It carries the Electron main process and nothing else, starts the
  `pi-central` npm installed, and shows *that* package's UI. Verify: `docs/APP-SHELL.md`, ADR-0013.
- The surprise worth stating: **building the app does not put your checkout in the dock.** `install-app` prints
  which package it will serve. To look at an uncommitted tree, either `npm install -g .` or
  `PI_CENTRAL_PACKAGE=$(pwd) npm run app`. Verify: `docs/APP-SHELL.md` "The app shows the installed package's UI",
  `packages/app/src/main.ts` `PI_CENTRAL_PACKAGE`.
- What happens to sessions when you quit? (`⌘Q` opens a dialog listing the sessions and their directories, with
  **Keep sessions running** highlighted and `Escape` cancelling; *Keep sessions running* ends the app and leaves
  the orchestrator alive, and the next launch reattaches rather than restarting.) Verify: `packages/app/src/main.ts`
  quit handling, `runtime.json`, `docs/APP-SHELL.md`, `docs/DOGFOODING.md` §"What it cannot check".
- What update actions exist in the menu? (`Check for Updates…` and `Update Pi Central…`; checking installs nothing;
  updating stops, installs, verifies and respawns.) Verify: `packages/app/src/main.ts` (`buildMenu`),
  `packages/app/src/update-decide.ts`.
- What does the app refuse about updating itself, and in what words? (A Homebrew-managed, version-manager,
  linked, or read-only prefix is refused, naming the right command. Verify: `packages/app/src/installation-owner.ts`,
  `docs/DOGFOODING.md`.)
- Where is the log? (`Open Log in Console…` and `Reveal Log in Finder` in the app menu.) Verify: `buildMenu`,
  `docs/APP-SHELL.md` "When something goes wrong: the log".
- What if `pi` is a shell alias? (The app cannot see your alias; it resolves executables and says what it looked
  for.) Verify: `packages/app/src/executables.ts`, `docs/APP-SHELL.md` "If your `pi` is a shell alias".

### 4. Uninstall

Questions to answer:

- How do you remove the app? (Verify: `docs/APP-SHELL.md` "Uninstalling".)
- What does removing the app **not** remove? (The npm package, your sessions, your workspaces, your Pi Central
  state. Verify: `npm uninstall -g pi-central`, and the state paths from
  [install](../getting-started/install.md).)

### 5. Which one should the reader pick?

A short decision list, not a table:

- You want an icon and do not care about quitting → dock.
- You quit often and want sessions to keep running → native app.
- You are changing Pi Central itself → neither; read [`docs/DOGFOODING.md`](../../../docs/DOGFOODING.md) first, and
  serve the socket only.

## Source notes

- `docs/APP-SHELL.md` is the engineering record for this feature and it is accurate. Link to it rather than
  restating Gatekeeper, signing and privacy-grant detail, which is beyond a user's need.
- Do not describe the native app as a second distributable. It is not, and the build fails if someone makes it one.
- The dock instructions are browser behaviour, not Pi Central behaviour. Say so.
