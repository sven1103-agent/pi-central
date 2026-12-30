# Error handling: current state and next steps

## Implemented

- **Notice model** (`packages/ui/src/notice.ts`): notices carry an id, severity, message, source, session id, optional wire `code`, `operation`, `retryable`, and repetition count. Identical notices collapse into a count.
- **Application notice surface** (`packages/ui/src/components/ToastStack.tsx` and `packages/ui/src/App.tsx`): one root-level stack renders outside transcript and tab-specific content. It supports individual dismissal, dismiss-all, severity announcements, repetition counts, and copying the complete message.
- **Window-level placement** (`packages/ui/src/components/ToastStack.tsx`, `packages/ui/src/notice-placement.ts`, and `packages/ui/src/styles.css`): the stack is fixed to the window and measures the top bar, banners, session HUD, composer, activity bar, and panel after render and on resize. It clears a side panel, yields to a full-width panel sheet, bounds its height, and scrolls when necessary. The shell's shared overlay policy suppresses it for modals, the overview, covering sheets, the rail drawer, and the pinned rail preview; setup pages keep notices visible.
- **Reducer** (`packages/ui/src/store.ts`): `errors: string[]` was replaced with `notices: Notice[]`; dismissal is by id; legacy `error` events and local/connection/preference failures feed the same notice path.
- **Protocol v22** (`packages/protocol/src/envelopes.ts`): added a structured `notice` event with `code`, `severity`, optional `sessionId`, `operation`, and `retryable`. Protocol versions are matched exactly; the legacy `error` event remains for local connection and malformed-envelope failures, and version skew requires reload or restart.
- **Orchestrator transport** (`packages/orchestrator/src/transport.ts`): command refusals are sent to the requesting socket, not broadcast to every window. Trace: [ADR-0032](decisions/0032-in-app-notice-contract.md).
- **Regression coverage** (`packages/ui/test/notices.test.mjs`, `packages/ui/test/components.test.mjs`, and `packages/ui/test/store.test.ts`): covers shell ownership, History modal notification, measured placement hooks, fixed positioning, dismissal, repetition, and full-message copy affordances.
- **Verification**: This box ran the root, UI, and app TypeScript checks; 1,484 UI and protocol tests; 128 script tests; documentation references, profile portability, and version checks; and the UI production build. Browser fixtures ran at 1440×900, 1024×768, and 640×480 with no toast/HUD or HUD-action intersection. Separate browser fixtures verified hidden notices for the overview, rail drawer, pinned rail preview, and Settings, and visible notices inside the viewport with clear geometry for the base, open-panel, and setup states. The only browser console error was the existing CSP `frame-ancestors` meta-tag warning. The full repository verify command and live transport tests remain blocked in this box by loopback-bind `EPERM`; the spawned signing test also cannot find `git`. The verification environment for the transport suite must be a host or CI that permits loopback binding.

## Confirmed bug and resolution

A screenshot showed the toast floating inside the transcript column rather than at a stable window-level position. The stack was anchored to `.transcript-viewport` and rendered through transcript, landing, and setup slots.

That placement also made notices absent on History, the stopped-session view, and some other page states even though the reducer retained them. The stack now renders once from the application shell, with window-level positioning and modal suppression.

## Follow-up to-do list

1. **Use the remaining structured notice fields (P2)**
   - Offer Retry when `retryable` is true and an operation is known.
   - Offer “Open session” when `sessionId` identifies one.
   - Clipboard success and failure now have visible feedback and component coverage.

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

5. **Correlate replies with the requesting window (done)**
   - Refusals are now sent only to the requesting socket; see ADR-0032 and the two-client transport test.

6. **Add notice history and status (P3)**
   - Keep a dismissible notices log instead of deleting dismissed notices permanently.
   - Add an unread/notification counter.
   - Auto-dismiss informational notices after the documented delay if `info` is used.

7. **Document the notice contract (done)**
   - See ADR-0032, the protocol v22 notice section in `docs/PROTOCOL.md`, and the updated `packages/ui/DESIGN.md`.

8. **Verify the remaining integration coverage**
   - Run the two-client transport tests in an environment that permits loopback sockets (F-5).
   - The notice fixture now covers the base, open-panel, setup, overview, rail drawer, pinned rail preview, and Settings states. Add History, stopped-session, landing, and reading-focus notice fixtures.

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
