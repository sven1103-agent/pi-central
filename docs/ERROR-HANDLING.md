# Error handling: current state and next steps

## Implemented

- **Notice model** (`packages/ui/src/notice.ts`): notices carry an id, severity, message, source, session id, optional wire `code`, `operation`, `retryable`, and repetition count. Identical notices collapse into a count.
- **Application notice surface** (`packages/ui/src/components/ToastStack.tsx` and `packages/ui/src/App.tsx`): one root-level stack renders outside transcript and tab-specific content. It supports individual dismissal, dismiss-all, severity announcements, repetition counts, and copying the complete message.
- **Window-level placement** (`packages/ui/src/components/ToastStack.tsx` and `packages/ui/src/styles.css`): the stack is fixed to the window and measures the top bar, banners, composer, activity bar, and panel after render and on resize. It clears a side panel, yields to a full-width panel sheet, bounds its height, and scrolls when necessary. Modal backdrops suppress the stack.
- **Reducer** (`packages/ui/src/store.ts`): `errors: string[]` was replaced with `notices: Notice[]`; dismissal is by id; legacy `error` events and local/connection/preference failures feed the same notice path.
- **Protocol v22** (`packages/protocol/src/envelopes.ts`): added a structured `notice` event with `code`, `severity`, optional `sessionId`, `operation`, and `retryable`, plus `supportsNotices`. The legacy `error` event remains for older peers and local connection failures.
- **Orchestrator transport** (`packages/orchestrator/src/transport.ts`): transport refusals emit structured notices instead of unstructured error strings.
- **Regression coverage** (`packages/ui/test/notices.test.mjs`, `packages/ui/test/components.test.mjs`, and `packages/ui/test/store.test.ts`): covers shell ownership, History modal notification, measured placement hooks, fixed positioning, dismissal, repetition, and full-message copy affordances.
- **Verification**: UI typecheck, 1,451 UI and fixture tests, documentation references, profile portability, and version checks pass. The UI production build succeeds. Browser measurements at 1440×900, 1024×768, and 640×480 show the stack inside the window, clear of the composer and activity bar; the wide and narrow open-panel layouts also clear the composer and panel. History displays the same stack, Settings suppresses it while open, and closing Settings restores it. The browser reports the existing CSP `frame-ancestors` meta-tag warning. The full repository verify command is blocked in this box: loopback binds and user-config reads return `EPERM`, and a spawned signing test cannot find `git`.

## Confirmed bug and resolution

A screenshot showed the toast floating inside the transcript column rather than at a stable window-level position. The stack was anchored to `.transcript-viewport` and rendered through transcript, landing, and setup slots.

That placement also made notices absent on History, the stopped-session view, and some other page states even though the reducer retained them. The stack now renders once from the application shell, with window-level positioning and modal suppression.

## Follow-up to-do list

1. **Use the remaining structured notice fields (P1)**
   - Offer Retry when `retryable` is true and an operation is known.
   - Offer “Open session” when `sessionId` identifies one.
   - Add explicit regression coverage for clipboard success and failure, rather than only checking that the copy control renders.

2. **Expand browser coverage for the remaining page states (P1)**
   - Add notice fixtures for History, stopped-session, setup, landing, and reading-focus layouts.
   - Measure stack geometry with a long stack and additional panel and reading-focus states.
   - Check the accessibility tree and dismissal behavior in the browser.

3. **Handle Pi extension notifications (P2)**
   - Currently non-blocking `notify` records are filtered out and not shown.
   - Decide whether they join the notice stack, a separate notification log, or both.
   - Preserve the startup-burst grouping rule from `packages/ui/DESIGN.md`.

4. **Add application-level error capture (P2)**
   - Add a React error boundary and `unhandledrejection` handling so render/runtime failures become notices instead of a blank or broken page.

5. **Correlate replies with the requesting window (P3)**
   - Current command refusals are broadcast, so one window’s refused action can appear in another window.
   - Add a request id to command replies or route refusals to the asking socket.

6. **Add notice history and status (P3)**
   - Keep a dismissible notices log instead of deleting dismissed notices permanently.
   - Add an unread/notification counter.
   - Auto-dismiss informational notices after the documented delay if `info` is used.

7. **Document the notice contract (P3)**
   - Record the decision in an ADR.
   - Update `docs/PROTOCOL.md` for protocol v22 and the `notice` event.
   - Update `packages/ui/DESIGN.md` to describe the implemented toast behavior instead of the older toast specification.

## OS notifications for finished tasks

Not directly with the current toast layout. The current notice model can be reused for in-app presentation and deduplication, but OS notifications need a separate delivery path and a reliable “task finished” contract.

What is needed:

- **A finish signal from the orchestrator**, not from the UI. `agent_end` is not completion (C8); the settled/session transition is the source of truth.
- **A distinct event or notification type**, separate from error notices. A finished task is not an error, so it should not be modelled as `kind: "notice"` with `severity: "error"`.
- **An OS delivery adapter**:
  - In Electron, use the main process’s native `Notification` so notifications can work when the window is unfocused or closed.
  - In a browser/PWA, the browser Notification API only works while the page is alive and requires permission.
- **User controls**: enable/disable OS notifications, permission state, and whether notifications fire only when the window is unfocused.
- **Click handling**: focus the app and open the finished session.
- **Deduplication and persistence**: a finished task should notify once, even if multiple clients are connected.

So: the notice model and toast component are a useful foundation for the in-app side, but OS notifications require an additional completion event and platform adapter.
