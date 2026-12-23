# ADR-0031 — A versioned install tree, signed release archives, and one update route

- **Status:** Accepted
- **Date:** 2026-12-23
- **Amends:** [ADR-0011](0011-distribution-and-update.md) (the npm package remains for `npx`, CI, and developers; the primary user installation becomes a signed release tree)
- **Related:** [ADR-0013](0013-application-shell.md), C1, C10

## Context

ADR-0011 made the npm package the sole distributable, and that worked for developers. For beta-testers
and colleagues it left three costs:

- A global npm install can fail with `EACCES` when Node is managed by Homebrew and `/opt/homebrew` is
  not writable, or install into a version-manager prefix the app cannot safely update.
- The user must install Node, Pi, and a sandbox backend before Pi Central starts.
- The only place an update could be applied was the optional macOS Electron shell. That shell is
  locally built, ad-hoc signed, cannot self-update without a Developer ID, and is not the surface most
  beta-testers use (the browser dashboard).

Strategy 2 was chosen: a versioned install tree with a signed installer and manifest updater. It
avoids npm prefix ownership entirely and works the same way on macOS and Linux, without depending on
Apple notarization.

## Decision

**1. The installer owns a user-local tree.**

`install.sh` installs each release into `${XDG_DATA_HOME:-~/.local/share}/pi-central/versions/<version>/`
and keeps a stable launcher at `~/.local/bin/pi-central`. The launcher names `current`, a relative
symlink to `versions/<selected>`, so switching versions is an atomic symlink rename. A copy carries:

- the bundled orchestrator (`bin/pi-central.js`) and built UI (`dist/ui`),
- the one runtime dependency (`ws`),
- a pinned Node runtime (`runtime/bin/node`),

so installing Pi Central no longer requires Node or a writable global npm prefix. Pi and Box remain
peer prerequisites; the installer reports when they are missing instead of installing them.

**2. Release archives are signed through a signed manifest.**

Four archives are built — `darwin-arm64`, `darwin-x64`, `linux-arm64`, `linux-x64` — and a
`manifest.json` names each file, HTTPS URL, size and SHA-256. `manifest.json.sig` is an ECDSA P-256
signature over the exact manifest bytes. The public key is embedded in both `install.sh` and the
updater; the private key is stored only in the `PI_CENTRAL_RELEASE_KEY` GitHub Actions secret and the
maintainer's offline key file (`.keys/`, gitignored).

- `install.sh` verifies the manifest signature with `openssl` before unpacking anything, then checks
  the archive's size and SHA-256 before switching `current`.
- `pi-central update` verifies the same signature with Node's crypto, checks the digest, extracts into
  a staging directory, verifies the `package.json` version, and only then switches the symlink.
- `scripts/release-manifest.mjs` refuses to sign with a key whose public half differs from the
  embedded public key, so a key rotation cannot ship an unverifiable release.

This is the one stored credential in the release workflow. It is scoped to the manifest-signing step;
npm publishing still uses OIDC with no stored token and remains stage-only.

**3. `pi-central update` is the single update route for this installation.**

- `pi-central update --check` verifies the latest manifest and reports whether a newer version exists;
  it downloads no archive and writes nothing.
- `pi-central update` refuses a downgrade or an equal version, downloads and verifies the archive,
  stages it beside the current version while the orchestrator is still running, then stops the
  recorded orchestrator (after naming the open sessions and asking, unless `--yes`), switches
  `current`, and starts the new version with the same arguments.
- The previous version directory is kept. Recovery is pointing `current` back at it; there is no
  delta or server-side rollback mechanism.
- A copy that was not created by `install.sh` (npm global, Homebrew, linked checkout) is refused with
  the command that owns it. The installer is not allowed to replace files another tool owns.

**4. The running orchestrator records itself so an update can stop the right process.**

The orchestrator writes `${PI_CENTRAL_STATE:-~/.config/pi-central}/server.json` with its PID, port,
arguments and start time (derived from its own uptime). Before sending a signal, the updater probes
the process with `ps -o etime=` and compares start times, so a recycled PID is never signalled (C16).
A process started with `--port 0` (the desktop shell's launch) is left running after the install:
restarting it would change the origin the window is pointed at.

## Consequences

**Positive**

- One update command on macOS and Linux, with no npm prefix or package-manager ownership conflict.
- No Node prerequisite for Pi Central; install and update are user-local, without `sudo`.
- Every installed byte is authenticated before use: signature on the manifest, digest on the archive,
  version check on the extracted tree.
- Old versions remain installed, so a bad update can be reverted by changing one symlink.
- The npm package remains a convenient trial path (`npx pi-central`) and the desktop shell's target.

**Negative**

- The release workflow grows a four-target build matrix, a signing secret, and a download of the
  official Node runtime for each target (all packed on Ubuntu, so no macOS runner is required);
  releases must now carry four archives plus `manifest.json`, `manifest.json.sig` and `install.sh`.
- Bundling Node means a Node security release requires rebuilding and republishing Pi Central.
- The installer's trust anchor is a public key committed in two places (`release-key.ts` and
  `install.sh`); a test pins them together, and rotation needs both updated in one commit.
- Because the installer is fetched over HTTPS, an attacker who can replace both `install.sh` and the
  manifest still needs the signing key to make a release verify; the bootstrap script itself is not
  signature-verified by the shell. The manifest and archive, which carry the product, are.
- `pi-central update` handles the installer tree only. npm-global, Homebrew, and developer checkouts
  keep their existing routes (and the desktop shell keeps its own updater).

## Alternatives considered

- **Polish npm + Homebrew only (Strategy 1).** Smaller, but still requires Node and a writable prefix,
  and the browser dashboard would still depend on a terminal to update. Rejected as the primary route;
  npm stays as a secondary one.
- **Notarized desktop app as the default (Strategy 3).** Best double-click experience, but requires a
  paid Apple Developer account, notarization secrets, a hardened-runtime app that can still spawn
  `sandbox-exec`, and reverses ADR-0013's launcher-only design. Rejected for now.
- **Auto-update in the background.** Refused: replacing the highest-privilege component without an
  explicit action is the rule ADR-0011 §4 already rejects.
- **Delta updates or a custom update server.** Not needed for the size and cadence here; GitHub
  Releases already serves the archives over HTTPS, and the signed manifest supplies integrity.
