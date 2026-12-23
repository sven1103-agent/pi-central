# ADR-0030 — Session navigation: tabs, overview, and combined removal

- **Status:** Accepted
- **Date:** 2026-12-23
- **Related:** [ADR-0004](0004-session-identity.md), [ADR-0016](0016-rail-visibility.md), [ADR-0028](0028-a-wide-hud-replaces-the-margin-companions.md)

## Context

The active-session layout is reading-first and works. Navigation between sessions did not scale with it:

- the topbar's middle was empty, while switching sessions needed the rail or History;
- the rail mixed idle and stopped scratch sessions into project groups, so throwaway sessions and repeated
  `Scratch session` labels turned idle groups into a wall;
- row-level stop/delete controls had already been removed from the 288px rail because they were cramped and hard to
  hit, leaving destructive actions in the focused session's HUD menu and the Session panel;
- deleting a running session required Stop and a second Delete confirmation, and even deleting a scratch session
  left its app-owned workspace directory behind.

The maintainer settled three product choices before implementation: combined stop-and-delete is one action;
deleting a scratch session removes its workspace; bulk selection and "clean up all at once" are deferred.

## Decision

1. **Three navigation surfaces, each with one job.**
   - **Topbar tabs** carry quick switching among the sessions the reader has open. A tab is a view shortcut, not a
     process: closing it never stops or deletes the session, and a new session opens as a tab without adding a
     second New session control. Tabs are persisted by session file path, keep stable insertion order, have a close
     button beside the tab switch button, and fold to an overflow menu when they do not fit. The strip is hidden in
     reading focus.
   - **The session rail** stays the fleet triage list in attention order. Idle and stopped scratch sessions move to
     their own foldable `Scratch` section while running/failed/needs-you scratch sessions stay in the attention
     sections. Scratch rows use the first prompt when nobody named them and show the scratch id/age; the rail also
     exposes `Overview · N`. No destructive row buttons are added back.
   - **The session overview sheet** overlays the transcript column, leaving the rail usable. It searches all roster
     sessions and groups them into Active, project/workspace groups, and Scratch. Each row offers `Stop`,
     `Stop & delete` (when a process exists) or `Delete` (when no process exists). Row click opens the session and
     closes the sheet; Escape closes it and returns focus to the rail trigger.

2. **Stop & delete is one action and one orchestrator operation.**
   - The protocol gains `stopAndDeleteSession` (v21) and `supportsStopAndDelete`. The orchestrator finds the live
     session by file, stops it first and waits for it to exit, then performs the existing deletion. A failed stop
     prevents deletion; the UI keeps the row until the `deleted` event and reports failures rather than removing
     optimistically.
   - `deleteSession` keeps its original refusal for live sessions. Both paths share transcript/sidecar containment
     and report sidecar or workspace cleanup failures separately.
   - The HUD control menu keeps `Stop session` and adds `Stop & delete session` for a live session; stopped/failed
     sessions say `Delete session`. The keyboard delete action uses the same state-aware confirmation.

3. **Scratch workspace cleanup is part of deleting a scratch session.**
   - The orchestrator determines scratch status server-side from the live record or the transcript header, never from
     a client flag. Transcript and sidecar are removed first; the workspace directory is removed only when it
     canonicalises inside `workspaceRoot`, is not the root, is not used by another live session, and is not referenced
     by another surviving transcript header. An unreadable header leaves the workspace alone and says so.
   - New scratch sessions use a unique suffix after the handle (`s1-<random>`) rather than the reusable handle alone,
     so a new orchestrator process cannot reuse an older session's workspace path. Existing recorded cwds remain
     valid.

4. **Bulk selection/all-at-once cleanup is deferred**, not silently half-built. Existing History bulk delete and the
   rail's stopped-group action remain; the new overview has no checkboxes.

## Consequences

**Positive**

- The active session's HUD, transcript, composer, and optional panel are unchanged; management is summoned.
- Quick switching is one click in the topbar, the rail stays a scannable triage list, and the overview has room for
  full labels and state-aware actions.
- One confirmation communicates the whole stop-and-delete consequence, including scratch workspace removal, and
  the orchestrator enforces the safety boundary.
- Closing a tab or using the overview cannot accidentally destroy work.

**Negative**

- Tabs are another persisted preference/list to reconcile against deleted and forgotten sessions.
- The overview is an overlay over the transcript column rather than a separate page; it must participate in the
  shortcut guard while open.
- Workspace cleanup is deliberately conservative around shared/reused paths and can leave a workspace with an
  explicit error instead of guessing.
- Bulk cleanup still requires existing History/rail paths until a future decision defines their scope.

## Alternatives considered

- **Row-level stop/delete buttons or a row `⋯` menu in the rail.** Rejected: both were tried and failed in a 288px
  column; the overview has room for labelled actions and the HUD menu serves the focused session.
- **A permanent management page or fourth activity-bar destination.** Rejected: it changes the active-session
  layout; a sheet over the transcript preserves the conversation and scroll position.
- **A client-side sequence of stop then delete.** Rejected: a failed stop would leave the reader to discover the
  next step, and deletion could race the process exiting. The orchestrator owns the order.
- **Removing the workspace from the UI-supplied cwd.** Rejected: a destructive path must be derived and checked by
  the orchestrator from trusted records and containment, not from client input.
- **Only hiding scratch sessions or auto-expiring them.** Rejected for this delivery: it hides work instead of
  giving the reader direct cleanup, and auto-expiry policy is a separate decision.
