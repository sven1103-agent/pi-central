# OS notifications for finished tasks — specification plan

**Status:** Implemented — protocol v23, browser/PWA adapter, Settings preferences, and optional Electron main-process adapter. Manual OS checks remain outstanding (see `docs/APP-SHELL.md`).
**Baseline:** branch feature/system-notifications, commit d763d05, with the Pi dependency pinned to 1.12.0.
**Governing records:** [ADR-0032](decisions/0032-in-app-notice-contract.md) keeps in-app notices separate from OS completion notifications. [ADR-0013](decisions/0013-application-shell.md) makes the Electron shell a launcher, not the update target. [C8](../docs/CONSTRAINTS.md#c8--agent_end-is-not-completion) makes `agent_settled` the completion gate.
**Reference:** Pi 1.12.0 RPC and event documentation, installed with the pinned `@earendil-works/pi-coding-agent` package. The root package pins version 1.12.0.

## 1. Goal

When an agent task finishes, show one operating-system notification from the running Pi Central app. The notification names the session and shows a short excerpt of the final answer.

The primary delivery surface is the browser/PWA UI, because that is how most readers use Pi Central and because the Electron desktop shell needs a local build and code signing. The Electron main process is an optional second adapter.

The product must not depend on Pi's event names or event sequence outside one adapter. If a future Pi version changes how completion is signalled, that adapter changes. The internal completion event, transport event, preference contract, and delivery adapters stay unchanged.

## 2. Scope

**In scope**

- One orchestrator adapter that reads Pi 1.12.0 records and produces an internal completion event.
- One internal completion event on the orchestrator event bus.
- One protocol event that broadcasts that completion to connected clients.
- One browser/PWA notifier in the UI, using the Web Notifications API while a Pi Central page or installed PWA is running.
- Two user preferences: enable notifications, and only notify when the page/app is not focused.
- Clicking a browser notification focuses the Pi Central tab or PWA window.
- Optional Electron main-process notifier using Electron's native `Notification`. It consumes the same protocol event and preferences.
- Tests, documentation, and a protocol version bump.

**Out of scope**

- Notification delivery when no Pi Central page, PWA, or desktop app is running. There is no push service.
- A service-worker notification flow that would require a push channel. The existing service worker in `packages/ui/public/sw.js` stays asset-caching only.
- Lifting the Electron window's web-permission denial in `packages/app/src/window-security.ts`. The browser adapter serves browser tabs and PWAs; Electron uses its main-process notifier if implemented.
- A fallback that runs `osascript`, `notify-send`, or another shell command.
- Notification sounds, notification history, or a notifications log.
- Failed or aborted task notifications. Those outcomes exist in the internal event, but OS delivery is only for `completed`.
- Opening the exact session from a notification click. This slice focuses the existing tab/window/app only.
- Pi extension `notify` records. They remain a separate adapter.
- Replaying completions that happened while the page was disconnected.
- Deduplicating a notification between two different open surfaces (for example a browser tab and the Electron app) at the same time.

## 3. Dependency rule

The root `package.json` pins `@earendil-works/pi-coding-agent` to 1.12.0. `package-lock.json` must resolve the coding agent and its `@earendil-works/pi-*` packages at 1.12.0.

Only the completion adapter may inspect Pi record fields such as `agent_settled`, `turn_end`, `message_end`, `stopReason`, or `aborted`. The rest of the product consumes only the internal contract in §5.

## 4. Definition of a finished task

A **task** is one session-level run, from `agent_start` until `agent_settled`.

A **final answer** is the last assistant `message_end` in that run, provided its `stopReason` is a terminal answer reason and it contains non-empty text.

Pi 1.12.0 facts that drive the adapter:

| Pi 1.12.0 record | Meaning for this feature |
| --- | --- |
| `turn_end` | One assistant response and its tool calls finished. This is not task completion. |
| `agent_end` | One low-level run ended. Retries, compaction, steering, or follow-up work can still follow. This is not task completion. |
| `agent_settled` | Pi has no remaining automatic work. This is the completion gate. It carries `aborted`. |
| `message_end` with assistant role | The authoritative assistant message. Its `stopReason` is one of `pending`, `stop`, `length`, `toolUse`, `error`, `aborted`, `deferred`. |
| `endTurn` | Provider metadata. It does not control agent flow and must not be used to decide completion. |
| `prompt` response `disposition: "handled"` | No run started. No completion is emitted. |

## 5. Internal completion contract

Add one immutable value type in `packages/protocol/src/envelopes.ts`:

```ts
export type CompletionOutcome = "completed" | "truncated" | "aborted" | "failed";

export interface SessionCompletion {
  completionId: string;
  sessionId: string;
  sessionName: string;
  cwd: string;
  outcome: CompletionOutcome;
  excerpt: string;
  finishedAt: number;
}
```

Field rules:

| Field | Rule |
| --- | --- |
| `completionId` | Opaque, unique per run. The adapter generates a UUID per emitted completion. Tests may inject the generator. |
| `sessionId` | Pi Central's live session handle (`LiveSession.id`), not Pi's UUID. |
| `sessionName` | `LiveSession.name` at settle time. Never empty; use `sessionId` if the name is empty. |
| `cwd` | `LiveSession.cwd` at settle time. |
| `outcome` | Closed set in the table below. |
| `excerpt` | Final-answer text only, whitespace collapsed to single spaces, trimmed, and at most 200 UTF-8 bytes. If truncated, append `…` and keep the total at or below 200 bytes. No markup, no tool output, no thinking text. |
| `finishedAt` | Epoch milliseconds when `agent_settled` was observed. |

Outcome mapping, in this priority order:

| Condition at `agent_settled` | `outcome` |
| --- | --- |
| `agent_settled.aborted === true` or the last assistant `stopReason === "aborted"` | `aborted` |
| Last assistant `stopReason === "stop"` and excerpt is non-empty | `completed` |
| Last assistant `stopReason === "length"` and excerpt is non-empty | `truncated` |
| Missing assistant message, `stopReason === "error"`, `stopReason === "deferred"`, `stopReason === "toolUse"`, `stopReason === "pending"`, any unknown reason, or empty answer text | `failed` |

A run emits at most one completion. `agent_end`, `turn_end`, `message_start`, `message_update`, compaction, retries, and `queue_update` never emit a completion by themselves.

## 6. Requirements

### SN-1 — Pi event adapter is isolated

Create one pure orchestrator module, planned as `completion.ts` in the orchestrator source tree. It is the only production module that reads Pi completion-related record fields.

Required exported function shape:

```ts
export interface CompletionTracker {
  runActive: boolean;
  lastAssistant?: { stopReason?: string; text: string };
}

export function observeCompletion(
  tracker: CompletionTracker,
  record: PiRecord,
  session: { id: string; name: string; cwd: string },
  options: { now: () => number; newId: () => string },
): { tracker: CompletionTracker; completion?: SessionCompletion };
```

Rules:

- `agent_start` starts a new tracker state and clears the previous run's last assistant message.
- Assistant `message_end` replaces the tracker's last assistant message.
- `agent_settled` closes the run, produces one completion, and clears the active run.
- A record after settle without a new `agent_start` produces no second completion.
- No `Date.now()` or UUID call inside the module; tests pass the injected functions.
- Unknown record types and unknown `stopReason` values are ignored or mapped to `failed` as defined in §5. They never produce `completed`.

**Verification:** a new orchestrator test file, planned as `completion.test.ts`, covers every row in the mapping table and every rule above. Each test states the revert that makes it fail.

### SN-2 — Orchestrator emits completion once per run

`packages/orchestrator/src/supervisor.ts` owns a completion tracker per session. When the adapter returns a completion, the supervisor emits a new `completion` event on its existing event bus with the `SessionCompletion` value.

Rules:

- Emit once per run, after the session state is updated for `agent_settled`.
- Do not emit an OS notification, a `notice`, or an `error` event from the supervisor for this feature.
- Existing `record` and `update` events keep their current meaning and ordering.
- Process exit, stop, or a failed spawn before `agent_settled` emits no completion.

**Verification:** an orchestrator test with a fake RPC child, or direct supervisor record injection, proves one completion for a multi-turn run, none on `agent_end`, and none after stop.

### SN-3 — Protocol broadcasts a distinct completion event

Add to `Event` in `packages/protocol/src/envelopes.ts`:

```ts
| { kind: "completion"; completion: SessionCompletion }
```

Rules:

- Bump `PROTOCOL_VERSION` from 22 to 23.
- Update `packages/protocol/test/wire-surface.json` to version 23 and include `completion` in `event`.
- `packages/orchestrator/src/transport.ts` listens to the supervisor's `completion` event and broadcasts `{ kind: "completion", completion }` to every connected client.
- Protocol matching stays exact. Peers on different versions must reload or restart as they do today.
- The event is not a `notice` and does not enter the notice stack.
- `packages/ui/src/store.ts` handles the new `completion` event with no state change. No in-app toast is shown for it.

**Verification:**

- Protocol tests pin the new surface and version.
- A transport test connects two clients, sends one supervisor completion, and asserts both receive exactly one event with the same payload.
- A store test feeds a completion event and asserts `notices` and transcript state do not change.

### SN-4 — Browser/PWA adapter shows OS notifications while the page is running

Create one UI module, planned as `completion-notify.ts` in the UI source tree, and wire it from the UI shell that owns the WebSocket.

Rules:

- The module receives `completion` protocol events from the live socket. It does not inspect Pi records.
- It uses the browser `Notification` API. No service worker, push subscription, or external endpoint is added.
- It requests permission only from a user action in Settings (SN-5), never on page load.
- It keeps a per-page set of handled `completionId` values, bounded to the last 64. A repeated ID does nothing.
- It ignores completions with `outcome !== "completed"`.
- It checks the two preferences from SN-5:
  - notifications disabled: do nothing;
  - background-only and the page has focus: do nothing;
  - otherwise show one notification.
- "Focused" means `document.visibilityState === "visible"` and `document.hasFocus()` is true. A hidden tab, background PWA, or unfocused window counts as background.
- Notification content:
  - title: `sessionName`, truncated to 100 UTF-8 bytes at a code-point boundary if needed;
  - body: `excerpt`;
  - `tag`: `completionId`, so the browser replaces rather than stacks an identical ID;
  - `data`: `{ completionId, sessionId }`.
- On click, call `window.focus()` and close the notification. Exact-session selection is out of scope.
- Keep the decision logic pure and testable with injected values: platform support, permission, preferences, focused state, platform notification constructor, and clock. The thin wiring that touches `window` and `document` stays separate.
- Permission state is reported to Settings as one of: `unsupported`, `default`, `granted`, `denied`.

**Verification:** a new UI test file, planned as `completion-notify.test.ts`, tests the decision table with injected support, permission, preferences, focus state, and notification factory. It asserts: enabled/focused rules, non-completed outcome, duplicate ID suppression, permission not granted, title/body/tag, and click calling focus and close. A browser check in the Playwright harness verifies that a `completion` event with a granted permission object calls the notification constructor and does not render a toast.

### SN-5 — User preferences and Settings controls

Add two keys to the existing installation preference store:

| Key | Values | Default |
| --- | --- | --- |
| `pi-central.completion-notifications` | `"on"` / `"off"` | `"on"` |
| `pi-central.completion-notifications-background-only` | `"on"` / `"off"` | `"off"` |

Rules:

- Add parsing/serialization helpers in a new UI module, planned as `completion-prefs.ts` in the UI source tree. Unknown values become the default.
- Add a Notifications section to `packages/ui/src/components/Settings.tsx`, inside the Display pane.
- Controls are two checkboxes with accessible names: "Notify when a task finishes" and "Only when Pi Central is not focused".
- When the first checkbox changes from off to on and browser permission is `default`, request permission from that click. If permission is `denied`, show the current permission state and a sentence saying the browser must allow notifications for this site. Do not request again automatically.
- Show the current browser permission state in the Notifications section when the browser adapter is active.
- The section is shown only when `prefsPersistence === "installation"`. Otherwise show one sentence: OS notifications require a Pi Central installation or the desktop app.
- Changes write through the existing `PrefsStore`; no new storage mechanism and no `localStorage` key.

**Verification:** UI tests render Settings with installation and non-installation persistence, toggle both controls, and assert the exact serialized values written through the preference store. Parsing tests cover missing, `"on"`, `"off"`, and unknown values. A test with an injected permission requester proves permission is requested only from the checkbox action.

### SN-6 — Optional Electron main-process adapter

If the Electron adapter is implemented in this slice, it must consume the same `completion` protocol event and the same preference keys.

Rules:

- Use Electron's main-process `Notification`. Do not add a preload or IPC to the renderer.
- Do not change `packages/app/src/window-security.ts`: web notification permission stays denied in the Electron window.
- The shell already resolves `ws` and opens a WebSocket for the quit dialog. A persistent receive-only socket may be used for completion events.
- Delivery rules match SN-4 except focus is measured by the Electron window: focused means the window exists, is not destroyed, is not minimized, and `window.isFocused()` is true.
- On click, show, restore, and focus the existing app window. If no window exists, use the same window creation and URL loading path as the app's `activate` handler.
- On `failed`, log the error and do not throw.
- If Electron delivery is not implemented in this slice, the Settings section still works for browsers and the plan records the Electron adapter as a follow-up. The protocol and preference contract must not change for that follow-up.

**Verification for the Electron adapter, if included:** a new app test file, planned as `completion-notify.test.ts`, tests the decision table with injected platform, support result, preferences, focused state, and notification factory. Manual host checks in `docs/APP-SHELL.md` cover macOS ad-hoc-signed delivery and Linux libnotify delivery.

### SN-7 — Failure and platform behavior is honest

- A missing `Notification` API, denied permission, browser notification constructor failure, or preference-read failure must not crash the app, stop the orchestrator, or create an in-app error notice.
- Log at most one diagnostic line for an unsupported browser API or a notification failure. Do not repeat it for every completion.
- No shell command fallback. No `osascript`. No `notify-send`.
- The browser adapter must state its real limitation in documentation: it only fires while a Pi Central page or installed PWA is running and connected. A closed browser receives no notification.
- On macOS, browser notifications are attributed to the browser or installed PWA the reader allowed, not to Pi Central. On Linux, browser notifications go through the browser's notification integration. The plan must not claim the browser adapter delivers when the page is closed.

**Verification:** decision tests cover unsupported API, denied permission, preference failure, and notification failure without exceptions. Manual checks record the actual result in the chosen browser and in an installed PWA.

## 7. Implementation order

1. Add the protocol type, event kind, version bump, and wire-surface fixture update.
2. Add the Pi completion adapter and unit tests.
3. Wire the supervisor event and transport broadcast; add transport and store tests.
4. Add the browser/PWA notification decision module and socket wiring; add UI tests.
5. Add the two preference keys, parsing, and Settings controls; add UI tests.
6. Update `docs/PROTOCOL.md` with the completion event and the Pi 1.12.0 mapping.
7. Document the browser/PWA limitation and manual browser checks.
8. Implement the optional Electron adapter if the issue includes it; otherwise file it as a follow-up.
9. Add one `CHANGELOG.md` entry with the issue number when one exists.

## 8. Acceptance checklist

- [ ] A normal multi-turn run emits exactly one `completion` event with `outcome: "completed"`.
- [ ] `agent_end`, `turn_end`, retries, compaction, and queued follow-ups never emit a completion.
- [ ] An aborted, failed, truncated, or empty-answer run emits the correct non-completed outcome and shows no OS notification.
- [ ] `completion` is a separate protocol event, not a `notice`, and no toast is added.
- [ ] A running browser tab or installed PWA shows one OS notification for a completed task when enabled, permission is granted, and the background-only rule allows it.
- [ ] No notification is shown when disabled, when the focused-only preference applies, when permission is not granted, when the outcome is not completed, or when the same completion ID was already handled on that page.
- [ ] Browser permission is requested only from the Settings control.
- [ ] Clicking a browser notification focuses the page window.
- [ ] Settings shows the browser permission state and both preferences persist through the installation preference store.
- [ ] No service worker push flow is added and no shell command fallback exists.
- [ ] Protocol v23 surface tests pass and the version moved with the new event kind.
- [ ] Manual browser and installed-PWA checks are recorded with their actual result, including the page-alive limitation.

## 9. Verification commands

Use the repository's normal checks. The loopback transport tests need a host that permits binding `127.0.0.1`; if the current box refuses it, record that as environment-blocked rather than passing.

```sh
npm run typecheck
npm test
npm run check:docs
npm run check:version
```

Targeted checks during development:

```sh
# Replace the planned filenames below with the paths chosen when the files are added.
node --test <orchestrator-test>/completion.test.ts
node --test packages/orchestrator/test/state.test.ts packages/orchestrator/test/stats-during-run.test.ts
node --test packages/protocol/test/wire-surface.test.ts
node --test <ui-test>/completion-notify.test.ts
```

## 10. Open decisions for review

1. **Default enabled:** should the two preferences default to `"on"`, or should OS notifications stay off until the reader enables them in Settings?
2. **Failed tasks:** this plan keeps failed and aborted runs out of OS notifications. Confirm whether a later slice should add a separate failure notification policy.
3. **Electron adapter in this slice:** should the optional Electron main-process adapter be included now, or filed as a follow-up after the browser/PWA adapter lands?
