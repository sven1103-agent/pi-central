# Architecture Decision Records

Decisions that shape Pi Central, with the constraints that forced them. Each record states
the context, the decision, its consequences, and the alternatives rejected — so a future
reader can tell whether a decision still holds.

| ADR | Decision | Status |
|---|---|---|
| [0001](0001-out-of-process-orchestration.md) | Orchestrate out-of-process rather than in-process (SDK) | Accepted |
| [0002](0002-per-session-sandbox.md) | One sandbox per session; never a multi-workdir orchestrator sandbox | Accepted |
| [0003](0003-custom-supervisor.md) | Custom process supervisor instead of `RpcClient` | Accepted |
| [0004](0004-session-identity.md) | A session is identified by (session file, working directory) | Accepted |
| [0005](0005-typescript-stack.md) | TypeScript + Node orchestrator, TypeScript + React UI | Accepted |
| [0006](0006-untrusted-markdown-rendering.md) | Untrusted content rendering in a browser UI | Accepted |
| [0007](0007-filesystem-access-model.md) | Filesystem access: orchestrator at user UID | Accepted |
| [0008](0008-no-mid-session-workdir-change.md) | No mid-session working-directory change | Accepted |
| [0009](0009-direct-session-discovery.md) | Discovery parses session files directly; no Pi agent core at runtime | Accepted |
| [0010](0010-agent-credential-identity.md) | Agent credential identity: agent-owned secrets, delivered per session | Accepted |
| [0011](0011-distribution-and-update.md) | Distribution by bundled npm artifact; update = detect freely, apply on request | Accepted (application pending #56) |
| [0012](0012-directory-chooser.md) | A placed directory browser in the orchestrator, not a native OS panel | Accepted |
| [0013](0013-application-shell.md) | An optional desktop shell that is a launcher, never the update target | Accepted |
| [0014](0014-os-actions.md) | The orchestrator may take one bounded OS action on a path it resolved | Accepted |
| [0018](0018-ui-sidecar.md) | A browser sidecar in its own sibling sandbox, driven by a closed verb set | Withdrawn — implemented, then removed |
| [0015](0015-reload-through-an-extension.md) | Reloading a session's resources goes through Pi Central's own extension | Superseded by ADR-0029 |
| [0016](0016-rail-visibility.md) | The rail's visibility, width, density and folds are reader preferences; the breakpoint is only a floor | Accepted |
| [0017](0017-calm-transcript.md) | A followed transcript keeps its newest line above the window's foot and glides rather than teleporting; text coalescing is a separate slice | Accepted |
| [0019](0019-preferences-belong-to-the-installation.md) | A reader's preferences belong to the installation, not to a browser origin | Accepted |
| [0020](0020-a-sandbox-is-a-defined-boundary.md) | A sandbox is a defined boundary; macOS is only where the one we have runs | Accepted |
| [0021](0021-the-box-profile-belongs-to-the-operator.md) | The Box profile belongs to the operator; Pi Central verifies it and launches under it | Accepted |
| [0022](0022-websocket-origin-check.md) | The dashboard's WebSocket checks `Origin`, because loopback is not a boundary | Accepted |
| [0023](0023-a-dev-server-runs-inside-the-box.md) | A dev server runs inside the box, on a port the profile declares; the bind is the claim | Superseded by ADR-0024 |
| [0024](0024-a-dev-server-runs-on-the-host.md) | A dev server runs on the host; the agent's browser opens it | Accepted |
| [0025](0025-an-empty-window-opens-a-centered-first-prompt.md) | An empty window opens one scratch session with a centred first prompt | Accepted |
| [0026](0026-a-live-turn-card-replaces-inline-activity.md) | A live turn card replaces inline tool and thinking activity in the transcript | Accepted |
| [0027](0027-the-no-session-landing-submits-a-first-prompt.md) | The no-session landing submits a first prompt | Accepted |
| [0028](0028-a-wide-hud-replaces-the-margin-companions.md) | A wide HUD replaces the margin companions | Accepted |
| [0029](0029-pi-central-ships-no-custom-pi-extensions.md) | Pi Central ships no custom Pi extensions | Accepted |
| [0030](0030-session-navigation-tabs-overview-and-combined-removal.md) | Session navigation: topbar tabs, the overview sheet, and combined stop-and-delete with scratch cleanup | Accepted |
| [0031](0031-a-versioned-install-tree.md) | A versioned install tree, a signed release manifest, and `pi-central update` as the single update route | Accepted |
| [0032](0032-in-app-notice-contract.md) | In-app notices are correlated, severity-aware, and window-level | Accepted |

## Format

Each ADR is a single Markdown file named `NNNN-kebab-title.md` with:

- **Status** — Proposed, Accepted, Superseded, Deprecated.
- **Context** — the forces at play, with evidence where possible.
- **Decision** — what was chosen.
- **Consequences** — positive and negative, stated honestly.
- **Alternatives considered** — and why each was rejected.

Superseding an ADR means marking the old one `Superseded by ADR-NNNN` and writing a new
record. Do not rewrite history in place.

## Constraint references

ADRs cite the hard limits in [../CONSTRAINTS.md](../CONSTRAINTS.md) as `C1`–`C21`. Those
limits were verified against the Pi and Agent Safehouse versions recorded in
[../CONSTRAINTS.md](../CONSTRAINTS.md); re-verify them when either is upgraded, since an ADR's
premises can expire. (The versions are not repeated here: a README may state no version at all,
which `scripts/check-version.mjs` enforces — a number in the document a stranger reads first is the
one most likely to be stale.)
