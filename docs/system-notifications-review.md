# OS completion notifications — implementation review

**Status:** Reviewed, changes required before merge.
**Baseline:** branch `feature/system-notifications`, commit `d763d05`, uncommitted implementation of `docs/system-notifications-plan.md`.
**Review scope:** all files changed or added by the worker implementation, plus the documentation and tests it touched.
**Specification:** [`docs/system-notifications-plan.md`](system-notifications-plan.md).

## 1. Summary

The implementation delivers the planned architecture:

- one Pi-record completion adapter in the orchestrator;
- one internal `SessionCompletion` contract and protocol v23 `completion` event;
- one supervisor event and transport broadcast;
- one browser/PWA notifier and optional Electron main-process notifier;
- two installation preferences and Settings controls;
- tests for the pure decision tables and adapter rules.

However, the review found functional defects in the Electron path, a first-run gap in the browser/PWA permission flow, one stale protocol test, and documentation drift. The feature is not ready to merge until the required fixes below are addressed.

## 2. Required findings

These are defects against the written specification and must be fixed.

### R-1 — Electron failure handling is incomplete

**Where:** `packages/app/src/completion-notify.ts`, `packages/app/src/main.ts`.

**Problem:**

- `completionNotificationInput()` treats `Notification.isSupported()` as permission granted. It never checks macOS notification authorization or reports a denied/unsupported state.
- The Electron notification wrapper never attaches a `failed` listener to Electron's `Notification`.
- An unsigned or unauthorized macOS build therefore emits `failed`, and the application silently ignores it instead of logging the failure as required by SN-6.

**Required fix:**

- Attach a `failed` listener to the native `Notification` and log one diagnostic line.
- Report a supported-but-unauthorized state honestly instead of mapping support directly to `"granted"`.
- Keep the existing rule that failure must not crash or create an in-app notice.

### R-2 — Electron notification click handler may be lost to garbage collection

**Where:** `packages/app/src/main.ts`.

**Problem:** `watchCompletions()` calls `notifyElectronCompletion()` and discards the returned notification object. Electron's notification delegate holds a weak reference to the JavaScript wrapper, so a collected wrapper can no longer receive the `click` event. Clicking the notification may then fail to focus the window.

**Required fix:** retain the created notification object until it is closed or the completion list evicts it, and release the reference when the notification closes or the app quits.

### R-3 — Unreadable Electron preferences enable notifications

**Where:** `packages/app/src/completion-notify.ts` (`readElectronCompletionPrefs`).

**Problem:** missing, corrupt, or unreadable `preferences.json` returns the defaults `{ enabled: "on", backgroundOnly: "on" }`. The plan requires a preference read failure to suppress delivery and log the reason. A corrupt file currently causes an OS notification.

**Required fix:** distinguish "file absent" from "file unreadable or corrupt". Absent may use defaults; unreadable or corrupt must suppress delivery and report the reason once.

### R-4 — Browser/PWA permission cannot be requested on a fresh profile

**Where:** `packages/ui/src/components/Settings.tsx`, `packages/ui/src/completion-prefs.ts`.

**Problem:** both completion preferences default to `"on"`. On a fresh browser profile the Settings checkbox is already checked, while browser permission is `"default"`. Permission is requested only on an `off → on` transition, so a new reader must turn the checkbox off and on again before the browser prompts. Until then the primary browser/PWA adapter silently does nothing.

**Required fix:** make the permission request reachable when the preference is already on and permission is `default`. Either offer an explicit "Allow notifications" action beside the permission state, or request permission when the feature is first enabled by the reader. The request must still come from a user action, never on page load.

### R-5 — Electron title truncation is not byte-safe

**Where:** `packages/app/src/completion-notify.ts` (`notifyElectronCompletion`).

**Problem:** the Electron adapter truncates the title with `sessionName.slice(0, 100)`, which slices UTF-16 code units and can split an astral character. The plan requires truncation at a code-point boundary to 100 UTF-8 bytes.

**Required fix:** reuse the code-point/UTF-8-safe truncation rule used by the browser adapter, or share one helper so the two adapters cannot disagree.

### R-6 — A failed Electron `show()` still suppresses retries

**Where:** `packages/app/src/completion-notify.ts` (`notifyElectronCompletion`).

**Problem:** the completion ID is added to the handled set before `notification.show()` runs. If `show()` throws, the ID remains handled while no notification was shown.

**Required fix:** record the ID only after a successful creation and show, or remove it when `show()` fails. State the behavior in a test that fails if the order is reverted.

### R-7 — Existing live test still speaks protocol 22

**Where:** `packages/app/test/session-environment-live.test.ts`, line 146.

**Problem:** the test sends `protocol: 22` while the protocol is now v23. It is skipped in a checkout without `bin/pi-central.js`, but in the package job it will receive a protocol-mismatch refusal and fail to start a session.

**Required fix:** import `PROTOCOL_VERSION` from the protocol package and use it instead of the literal.

### R-8 — Electron completion watcher lacks reconnect and quit cleanup

**Where:** `packages/app/src/main.ts` (`watchCompletions`, `stopOrchestratorForQuit`).

**Problem:**

- The completion socket is opened only when `onAnnounced()` runs. A dropped socket is not reconnected while the orchestrator is still alive, which misses SN-4's bounded reconnect requirement.
- `stopOrchestratorForQuit()` does not close the completion socket.

**Required fix:** add bounded reconnect (no faster than once per second while the orchestrator remains running) and close the socket on quit and when the orchestrator is replaced.

## 3. Documentation drift

### D-1 — Error-handling document still lists OS notifications as future work

`docs/ERROR-HANDLING.md`, line 55, still says OS notifications need "a finish signal, a distinct event, an OS adapter, user controls, click handling and deduplication". That section also claims a finished task should notify once even if multiple clients are connected, while the implemented deduplication is per page and per Electron process.

Update the section to describe the implemented contract and state the actual deduplication boundary.

### D-2 — Pi version references disagree

`docs/PROTOCOL.md` lines 3, 36 and 43, and `packages/protocol/src/pi.ts` line 43, still describe Pi 1.4.0 as the verified version. The repository now pins Pi 1.12.0 and the new completion mapping documents Pi 1.12.0. Update these references or state explicitly which observations were measured on 1.4.0 and which are read from 1.12.0 documentation.

### D-3 — Specification document status

`docs/system-notifications-plan.md` is still marked Proposed. Decide whether it stays as a historical plan, becomes an implemented record, or is removed after review.

## 4. Verified behavior

These checks were run in this box and passed:

- `npm run typecheck`.
- `packages/orchestrator/test/completion.test.ts` — all adapter and supervisor completion tests pass.
- `packages/orchestrator/test/state.test.ts` — completion is still gated on `agent_settled`; `agent_end` is not completion.
- `packages/protocol/test/wire-surface.test.ts` — protocol v23 surface and completion event pinning pass.
- `packages/ui/test/completion-notify.test.ts` — browser decision table, deduplication, click handling and title truncation pass.
- `packages/ui/test/completion-prefs.test.ts` — preference parsing and defaults pass.
- `packages/ui/test/settings-completion.test.mjs` — Settings persistence gate, serialized writes, permission request only from the checkbox, and denied state pass.
- `packages/ui/test/store.test.ts` and `packages/ui/test/prefs-store.test.ts` — completion leaves notices and transcript state unchanged; preference tests pass.
- `packages/app/test/completion-notify.test.ts` — Electron decision table, preference reading, and duplicate handling pass.
- `packages/app/test/window-security.test.ts` and `packages/app/test/update-safety.test.ts` — renderer permissions remain denied and no shell-command fallback exists.
- `scripts/ui-fixture.test.mjs` — fixtures track protocol 23 and declare the completion event.
- `npm run check:docs` and `npm run check:version`.

## 5. Not verified in this environment

- Full `npm test`: 2,595 tests passed and 273 failed. The observed failures are environment-blocked: loopback binding `EPERM`, missing `git`, Box profile commands, and host config access. The new transport completion broadcast test is among the loopback-blocked tests.
- No real OS notification was shown. Manual macOS and Linux checks and browser/PWA checks in `docs/APP-SHELL.md` remain unrecorded.
- The stale `session-environment-live` test is skipped here because `bin/pi-central.js` is not built.

## 6. Re-review verification

Re-checked after the worker's fixes.

- **R-1, fixed.** Electron notifications now log a native `failed` event and record the refusal as `denied`; `default` is handled as an unprobed authorization, not as guaranteed permission.
- **R-2, fixed.** Created Electron notification objects are retained in `electronNotifications` until closed/evicted and are closed and cleared with the watcher.
- **R-3, fixed.** Missing preference files use defaults; invalid JSON, wrong document version or unreadable files return a failure and suppress delivery.
- **R-4, fixed.** Settings offers an explicit “Allow notifications” action when permission is `default`, including when the preference is already `on`.
- **R-5, fixed.** Electron title truncation uses the UTF-8/code-point-safe helper.
- **R-6, fixed.** The Electron completion ID is recorded only after `show()` succeeds, so a failed show does not suppress a retry.
- **R-7, fixed.** The live environment test imports and sends `PROTOCOL_VERSION`.
- **R-8, fixed.** The completion socket reconnects no faster than once per second and is cleared on orchestrator exit and quit.
- **D-1 and D-2, fixed.** `docs/ERROR-HANDLING.md` describes the implemented per-surface deduplication and browser/PWA limitation; `docs/PROTOCOL.md` and `packages/protocol/src/pi.ts` distinguish Pi 1.4.0 measurements from the pinned Pi 1.12.0 completion mapping.
- **D-3, open by design.** `docs/system-notifications-plan.md` remains marked Proposed; decide separately whether to keep it as a historical plan or mark it implemented.

Verification run: `npm run typecheck`; targeted completion, protocol, UI, Settings, store, prefs, app notification, window-security, update-safety and fixture tests (234 passed, 0 failed); `npm run check:docs` and `npm run check:version`.

**Not verified:** host-only loopback transport test and manual browser/PWA, macOS and Linux OS-notification checks. The live `session-environment-live` test is skipped without `bin/pi-central.js`.

## 7. Review decision

**Required findings resolved; ready for host-level verification.** No merge-blocking code finding remains from this review. Run the host-only transport and manual OS-notification checks before merge, and decide the status of the plan document (D-3).
