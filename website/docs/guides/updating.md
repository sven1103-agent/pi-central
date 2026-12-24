---
reader: >-
  someone with Pi Central installed who has been told there is a newer release, or who updated and
  now sees the old interface.
type: >-
  How-to guide (problem-oriented) with one explanation section, because the stale-window behaviour
  is not guessable.
rests-on: >-
  `packages/ui/src/update-check.ts` (`assessServedUi`, `assessProtocolSkew`, `ownEntry`,
  `isReloadBlocked`, `BLOCKED_RELOAD_MESSAGE`, the `sessionStorage` marks),
  `packages/ui/src/components/UpdateBanner.tsx` (`Update available`, `Reload now`),
  `packages/ui/src/prefs-store.ts` (preferences survive an update),
  `packages/orchestrator/src/startup-error.ts` (`describeBuiltUi` — the `UI build:` line and the
  `<-- UI looks older than this build` marker), `packages/orchestrator/src/open-sessions.ts` (the
  open set survives), `packages/orchestrator/src/server.ts` (the shutdown that keeps the set,
  `SIGINT`, `SIGTERM`), `packages/app/src/update-decide.ts`, `packages/app/src/updater.ts`,
  `packages/app/src/installation-owner.ts`, `packages/ui/src/components/Settings.tsx` (`Updates`,
  `This build`, `Served UI`), ADR-0011, [`docs/RELEASING.md`](../../../docs/RELEASING.md).
---
# Updating: the dance, and why an old window can survive it

## Sections this page must have, and what each must answer

### 1. Update from a terminal (the browser dashboard)

The installer-created copy has one update command:

```bash
pi-central update --check   # asks the signed manifest; downloads nothing and writes nothing
pi-central update           # downloads, verifies, stages, stops, switches and restarts
```

What the update does, in order:

1. Read `manifest.json` from the latest GitHub Release and verify its ECDSA signature with the public key
   embedded in the updater; verify the archive's size and SHA-256 and the extracted `package.json` version.
2. Stage the extracted version under `~/.local/share/pi-central/versions/<new>/` while the old orchestrator is
   still running, so a network or checksum failure leaves the running copy untouched.
3. Name any open sessions and ask before stopping the recorded orchestrator (unless `--yes`), then stop it with
   `SIGTERM` after proving the PID is the recorded process, switch `~/.local/share/pi-central/current`, and start
   the new version with the same arguments. The previous version directory stays on disk.
4. Reload the browser tab: the stale-page banner normally does this for you (see §4), or reload manually.
5. Check `Settings → About → This build`: `Version`, `UI build`, `Served UI`, or run `pi-central --version`.

If the copy was installed by npm, Homebrew, or a linked checkout, `pi-central update` refuses and names the
command that owns it (`npm install --global pi-central@latest`, `brew upgrade …`, or a reinstall). For an npm
install without the installer, the old sequence still works: stop with <kbd>Ctrl</kbd><kbd>C</kbd> (sessions are
remembered and reopen on the next start), run `npm install --global pi-central`, start it again, and reload the
tab.

**What survives:** sessions, transcripts, workspaces, and preferences — preferences live in the installation's
store precisely so an update does not lose them (ADR-0019).

**Version-specific migration notes** are not kept here; the changelog and
[`docs/RELEASING.md`](../../../docs/RELEASING.md) are the record.

### 2. Update from the desktop app

Questions to answer:

- Which menu actions exist, and what does each do? (`Check for Updates…` asks npm what `latest` is and installs
  nothing. `Update Pi Central…` stops, installs, verifies the version, respawns, reloads. Verify:
  `packages/app/src/main.ts` (`buildMenu`), `update-decide.ts`, `updater.ts`.)
- What does the confirmation say? (`Update Pi Central from <from> to <to>?`, with buttons `Update Pi Central` and
  `Cancel`, and it names the live sessions that will be restarted. Verify: `update-decide.ts`
  `UPDATE_CONFIRM_BUTTONS`, the `message` template.)
- What are the refusals, and in what terms? (A Homebrew-managed prefix, a version-manager prefix, a linked working
  copy, an unwritable prefix — each refused with the right command to run instead. Verify:
  `installation-owner.ts`, `docs/DOGFOODING.md`.)
- What happens if the install fails? (The previous version is put back, and npm's own output is shown in a
  copyable panel. Verify: `updater.ts` header — "an update either completes or leaves the running version
  unchanged".)
- What if the process cannot be stopped in time? (The update is abandoned rather than replacing files a live process
  is executing. Verify: `updater.ts` header, the two-stage stop.)
- What if the app itself needs updating (Electron)? (Re-run `npm run install-app`. There is no self-update for the
  bundle. Verify: `docs/APP-SHELL.md`.)

### 3. Verify you have what you think you have

Questions to answer:

- `pi-central --version` — what it reads, and why not a constant. (Verify: `packages/orchestrator/src/package-meta.ts`
  header.)
- The startup log's `running from:` line, printed with `--verbose` — how it distinguishes a checkout from an
  install. (Verify: `server.ts`, `startup-banner.ts`.)
- `Settings → About → This build` — the three rows and what each proves. (Verify: `Settings.tsx`, `build-info.ts`,
  `startup-error.ts#describeBuiltUi`.)
- `npm audit signatures` — what it does and does not tell you. (Verify: `docs/RELEASING.md`.)

### 4. Why a window can outlive the update (explanation)

This is the section that stops a support question. Answer all of these:

- **An installed PWA window is focused, not reloaded.** Clicking the dock icon brings the existing window forward;
  the bundle in memory is the previous release. There is no cache involved — it is the page you never closed.
  Verify: `update-check.ts` header.
- **How the app notices.** The orchestrator reports the fingerprinted entry bundle it is *serving* (read from
  `index.html` on disk) and the page knows its *own* entry. Equal means current; different means stale. Neither
  side can answer this alone. Verify: `update-check.ts#assessServedUi`, `#ownEntry`,
  `packages/protocol` `InstallFacts.ui`.
- **What happens when it notices.** One automatic reload per target identity, marked in `sessionStorage`; if the
  same verdict returns after that reload, it becomes a banner instead — because reloading again would loop. The
  banner is titled `Update available` and its button is `Reload now`. Verify: `update-check.ts`,
  `UpdateBanner.tsx`.
- **When the reload is withheld.** If you have unsent text or an attached image, the page is the only copy of it,
  so the banner says so instead of reloading: `Pi Central was updated while this window was in the background, but
  reloading now would discard the message you are writing. Send or clear it and the new version will load
  itself.` Verify: `isReloadBlocked`, `BLOCKED_RELOAD_MESSAGE`.
- **What the reader should do if the banner persists.** The banner's own sentence names the escalation: press
  `Reload now`; if the old version still appears, quit the app (<kbd>⌘</kbd><kbd>Q</kbd>) and reopen it; if that
  fails too, clear this site's data in the browser. Verify: the `message` in `assessServedUi`.
- **The other direction: a new page against an old orchestrator.** A `protocol mismatch:` message means the halves
  disagree about the wire version, and the fix is on the other side — update and restart the **orchestrator**.
  Verify: `assessProtocolSkew`, `connection.ts#versionSkew`.
- **The terminal's half of the diagnosis.** `pi-central --verbose` prints
  `UI build: assets/index-<hash>.js (built …)`, with `<-- UI looks older than this build` appended when the two
  artifacts are far apart in time. Without `--verbose`, a stale build still prints a `WARNING:` line. Verify:
  `startup-error.ts#describeBuiltUi`, `UI_FOREIGN_MS`, `startup-banner.ts`.

### 5. What this page must not claim

- Do not say the dashboard itself checks for updates. It does not; the terminal route is `pi-central update`
  (ADR-0031), and `Settings → Updates` says so in as many words. The desktop app keeps its own menu actions.
- Do not offer a version number anywhere on this page. Point at `pi-central --version`.
- Do not promise automatic rollback. The desktop updater has none; the installer tree keeps previous version
  directories and `current` can be pointed back at one, which is a manual recovery step rather than an automated
  one.

## Source notes

- The stale-window behaviour is the single most confusing thing about updating this product, and it is fully
  documented in code comments in `update-check.ts`. Read that file; it is the source of truth, not this outline.
- The `sessionStorage` marks are tab-scoped on purpose, so a new tab re-evaluates. That is a detail worth one
  sentence, because "it fixed itself in a new tab" is a real observation.
