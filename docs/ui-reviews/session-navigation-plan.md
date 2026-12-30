# Pi Central — session navigation, tabs, and clean removal plan

**Status:** Accepted; implementation in progress.
**Baseline:** `origin/main` at `f38b949` (the first-prompt model/thinking change); implementation branch `feature/session-navigation`.
**Inputs:** the maintainer's screenshots of a full session rail, and the navigation/cleanup discussion recorded below.
**Scope:** session navigation in the UI (topbar tabs, the session rail, and a session overview sheet) plus orchestrator/protocol support for combined stop-and-delete and scratch-workspace cleanup. Bulk selection and "clean up all at once" are deliberately deferred.

## 1. Outcome and governing decisions

The active session's reading layout is already right and must not move. What is missing is **quick switching**, **a scannable fleet overview**, and **direct lifecycle cleanup**. Three navigation surfaces get distinct jobs:

| Surface | Job |
|---|---|
| **Topbar tabs** | One-click switching among the sessions the reader currently has open. |
| **Session rail** | Fleet triage in attention order: needs-you, failed, running, idle, stopped, with scratch sessions grouped separately. |
| **Session overview sheet** | A wider, searchable list of all sessions for scanning, switching, and stopping/deleting one session directly. |

Decisions settled with the maintainer:

1. **Stop & delete is one action.** A live session can be stopped and deleted in one confirmation and one operation, rather than requiring Stop, waiting, then Delete in a second confirmation.
2. **Deleting a scratch session removes its scratch workspace too.** Removing a project session removes its transcript and sidecar records only; the project directory is never touched.
3. **Bulk cleanup and "all at once" semantics are deferred.** This delivery adds direct single-session actions, not multi-select checkboxes or a bulk "clean all" command.

Additional governing decisions:

- **Tabs are view state, not session lifecycle.** Closing a tab never stops or deletes a session. Tabs are remembered per browser profile; the session roster and transcript remain authoritative.
- **No destructive buttons return to narrow rail rows.** Row-level buttons and a row overflow menu were previously removed for being cramped and hard to hit in a 288px rail. The rail stays for selection; destructive actions live in the active session's HUD menu and in the overview sheet.
- **No duplicate primary start action in the topbar.** New session remains in the rail (`⌘N`); a new session simply appears as a tab.
- **The existing active-session layout is preserved.** The overview is a summoned sheet, not a permanent page or toolbar over the transcript. Closing it returns to the same session, scroll position, and composer draft/focus.

## 2. Findings in the current code

| Area | Current behaviour | Consequence |
|---|---|---|
| `packages/ui/src/App.tsx`, `components/SessionRail.tsx` | The rail groups rows by attention and provides filtering, folding, density, hiding and resizing. Scratch rows mix into ordinary groups and many are labelled identically as `Scratch session`. | A long roster becomes a wall of near-identical rows. Grouping scratch separately and using prompt-based labels addresses the noise. |
| `components/SessionRail.tsx`, `components/Inspector.tsx`, `components/SessionControlMenu.tsx` | Per-row lifecycle controls were removed from the rail; the HUD control menu and Session panel carry Stop/Resume/Retry/Compact/Forget/Delete for the focused session. The rail still carries unused row-action props and stale comments. | Removing those dead props/comments is part of the rail cleanup. Restoring tiny row buttons would repeat a known failure. |
| `components/History.tsx` | History already has search, sort, paging, row checkboxes, select-page and bulk delete for archived sessions. | The interaction idiom exists and can be reused in a live session overview, without mixing the archive page with the live fleet. |
| `App.tsx` (`PendingDelete`, `ConfirmDelete`) | Deleting a transcript is one confirmation, but running sessions are refused until separately stopped. Bulk deletion fans out `deleteSession` controls per path. | A combined action requires a new orchestrator operation that stops first and only deletes after the process has ended. |
| `packages/orchestrator/src/transport.ts`, `supervisor.ts`, `delete-session.ts` | `stop` and `deleteSession` are separate controls. `deleteSession` refuses while `listedByFile` finds a live session; deletion removes the `.jsonl` and sidecar directory with containment checks. | `stopAndDeleteSession` can compose the existing stop and delete paths with refusal-first checks and explicit failure reporting. |
| `packages/orchestrator/src/config.ts` | Scratch workdirs are `workspaceRoot/sessionId`, where `sessionId` is the per-orchestrator handle (`s1`, `s2`, …). Handles restart at `s1` on a new orchestrator process. | Before deleting a workspace, the orchestrator must verify no other live session uses the same cwd, and future scratch workdirs should preferably use a unique identity. See section 8.3. |
| `packages/ui/src/roster.ts`, `store.ts` | Roster is persisted in `localStorage` by session file path; `forgotten` is persisted beside entries; `deleted` events remove rows and move focus off deleted sessions. | Tabs can be persisted the same way by path and reconciled against the roster/live state. Delete/forget events must close matching tabs. |
| `packages/protocol/src/envelopes.ts` | `deleteSession` is version-gated in the UI. Adding a control requires a protocol version bump and wire-surface updates. | New UI actions must be gated on the new protocol capability, with truthful fallback for an older orchestrator. |

## 3. Active-session composition

The active session keeps its HUD, transcript, composer, right activity bar, and optional side panel. Only the topbar's middle and the rail's content change.

```text
┌ topbar 44px ─────────────────────────────────────────────────────────────────┐
│ Pi Central │ [“great, but now…” ● ×] [UI refinements ○ ×] [Docs work ×] │ … │ 1 running • connected │
└──────────────────────────────────────────────────────────────────────────────┘
┌ rail 288px ─────────────┬ transcript column ──────────────────────────────┐
│ New session             │                         ┌ Session overview ┐   │
│ Open in a directory…    │   (HUD, transcript,     │ [ Search… ]      │   │
│ [ Filter sessions    ]  │    composer remain      │ Active           │   │
│ [ Overview · 16 ]       │    underneath)          │ Projects         │   │
│                         │                         │ Scratch          │   │
│ ── Needs you ──         │                         └──────────────────┘   │
│ ── Failed ──            │                                                │
│ ── Running ──           │                                                │
│ ── Idle ──              │                                                │
│   UI refinements        │                                                │
│   Docs work             │                                                │
│ ── Scratch · 9 ──       │                                                │
│   “great, but now…”     │                                                │
│   “what is the…”        │                                                │
│ ── Stopped ──           │                                                │
└─────────────────────────┴────────────────────────────────────────────────┘
```

The overview sheet is transient: opening it does not navigate away from the current session, and closing it restores the same reading position and composer state.

## 4. Topbar session tabs

### 4.1 Appearance

- A horizontal tab strip occupies the empty middle of the 44px topbar, between the brand and the fleet/connection facts.
- Tabs are flat geometry, not cards or pills: one-line truncated session title, small state indicator, and a close control.
- The active tab is marked by the existing brand accent line/underline and stronger text. Inactive tabs are quiet.
- Titles use the same display-name rule as the rail (custom name, then first prompt). The tooltip carries the full title plus workspace path or `scratch · sN`.
- The state indicator is accessible by more than colour: the tab's accessible name includes the state word, and the visible dot or activity mark uses the existing state palette.
- Tabs never reorder when focused. They keep a stable insertion order so a target does not move while being aimed at.

### 4.2 Opening, switching and closing

- A new session opens as a tab.
- Selecting a session from the rail, overview, or History opens it in a tab if absent, or focuses the existing tab. The tab strip is a view of currently open sessions in this browser profile.
- Clicking a tab focuses that session without changing the active reading layout.
- The close control is a separate button adjacent to the tab button (never a button nested inside a button). Its accessible label is `Close tab: <title>` and its title says: “Remove from tabs. The session stays in the rail.”
- Closing the active tab focuses the previous tab in tab order. Closing the last tab returns to the first-prompt landing; the session remains available in the rail and overview.
- Closing a tab is **not** Stop, Forget or Delete. No destructive action lives in the tab strip.
- Stopped sessions keep their tab with a stopped indicator; clicking the tab shows the stopped-session view.
- Deleting or forgetting a session removes its tab. If that was the active tab, the same previous-tab/landing fallback applies.
- There is no `+` button in the tab strip. New session remains in the rail and on `⌘N`.

### 4.3 Overflow, narrow windows and persistence

- Tabs do not wrap. When they exceed the available width, the strip scrolls horizontally with the active tab kept in view; an overflow control lists open tabs when they do not fit.
- On narrow windows the strip keeps the active tab and an overflow count/control, leaving room for the connection/fleet facts.
- The open-tab list and active path are persisted under a new `pi-central.tabs` key in the shared preference store (installation-backed since issue #285, with the same storage fallback), parsed and validated like the roster:
  - only absolute paths are accepted;
  - duplicates collapse;
  - the list has a bounded size so corrupt storage cannot create unbounded UI;
  - entries are reconciled against the roster/live/history state, and tabs whose sessions disappeared are dropped;
  - active tab falls back deterministically if the stored active path is gone.
- Persistence stores identifiers only, never transcript content.
- Drag reordering and pinned tabs are not part of this delivery.

### 4.4 Accessibility and keyboard

- Use a labelled navigation region for the strip (`Open sessions`) with `aria-current="true"` on the active tab; the tabs are session switches, not a separate tab-panel widget with hidden panels.
- Each tab button names both session and state; the visual dot is supplemental.
- The close control is focusable separately and has a 24px-plus hit area, matching the existing topbar controls.
- Keyboard cycling between tabs can be added through the existing shortcut registry (`packages/ui/src/shortcuts.ts`); any chord choice must avoid browser/window conflicts and be listed in the shortcut sheet.

## 5. Rail changes

The rail remains the fleet triage column. Its attention order stays:

1. **Needs you** (unfoldable)
2. **Failed** (unfoldable)
3. **Running** (unfoldable)
4. **Idle** (foldable)
5. **Stopped** (foldable)
6. **Scratch** (foldable, new; catches idle/stopped scratch sessions)

Changes:

- **Scratch grouping.** Scratch sessions that are idle or stopped move out of the ordinary `Idle`/`Stopped` lists into one foldable `Scratch` section. Running, failed, or needs-you scratch sessions stay in their attention sections so active work is never hidden.
- **Scratch labels.** A scratch row uses the first prompt/custom title where available, with a secondary line such as `scratch · s15 · 3m ago` (short id and relative age). Identical `Scratch session` rows become the exception rather than the norm.
- **Overview trigger.** A compact `Overview · N` control sits beside the filter, always visible when the rail is shown, and opens the session overview sheet. It states the total roster count.
- **No lifecycle buttons on rows.** Stop/Resume/Retry/Delete/Forget remain out of the narrow rail row. The dead optional row-action props and stale comments in `SessionRail.tsx` are removed as part of the cleanup.
- **Existing behaviour preserved.** Filtering still matches title, cwd and session id; folding and remembered density/width/visibility preferences remain; `⌥↑`/`⌥↓` still walks the visible rows; the `Stopped` heading's existing bulk deletion path remains until bulk cleanup is revisited.
- The `Idle`/`Stopped` folding behaviour, auto-open on state arrival, and "running/failed/needs-you never fold" invariants stay intact.

## 6. Session overview sheet

### 6.1 Placement and opening

- Opened from the rail's `Overview · N` control.
- Rendered as a sheet over the transcript column, leaving the rail visible and usable. It is not a new page in the left activity bar.
- It has a heading, a search field, a close control, and Escape handling. Opening moves focus into the sheet; Escape closes it and returns focus to the trigger.
- While open, the sheet participates in the shell's modal/shortcut guard so typing in the search field cannot trigger composer or session shortcuts behind it. The transcript behind stays at its scroll position and the composer draft is untouched.
- Clicking a session row opens that session and closes the sheet.

### 6.2 Content and grouping

- A single search input filters by session title/prompt, workspace path, scratch id, and session id.
- Rows are grouped so the reader can answer "what is active, what belongs to which project, and what is throwaway scratch?" at a glance:
  - **Active** first: needs-you, running, and failed sessions (the attention states that cannot wait).
  - **Project groups** for remaining idle/stopped project sessions, grouped by workspace directory/project name.
  - **Scratch** for remaining idle/stopped scratch sessions.
- A session appears once; state changes can move a row between Active and its project/scratch group, following the rail's existing state-change ordering rule.
- Each row shows:
  - title/first prompt;
  - workspace path or `scratch · sN`;
  - state chip/word;
  - last activity/age where available;
  - context pressure when running/reported.
- Row click area and row actions are separate controls. Actions never rely on hover alone for keyboard or touch access.

### 6.3 Row actions

Actions are state-aware and use the same rules everywhere:

| Session state | Actions |
|---|---|
| Running / idle / starting / awaiting approval (a process exists) | **Stop** (existing stop-only confirmation) and **Stop & delete** (combined confirmation) |
| Stopped / failed (no process) | **Delete** (single confirmation) |

- Buttons are quiet at rest and strengthen on hover/focus, but remain present in the DOM and reachable by keyboard.
- No multi-select checkboxes, no "select all", and no bulk delete bar in this delivery.
- Failed rows keep their existing recovery path (Retry in the focused HUD/Session panel); the overview does not add a second retry implementation.

## 7. Stop & delete: one action, one confirmation

### 7.1 Entry points

- **HUD session controls menu** for the focused session:
  - keep `Stop session` (stops without deleting);
  - add `Stop & delete session` in the danger group when a process exists;
  - use `Delete session` for an already-stopped session;
  - keep `Forget` distinct: removes the row only, transcript stays on disk.
- **Overview sheet row actions** for any session.
- **Stopped-session view / Session panel** uses the same `Delete session` wording and cleanup behaviour.
- **Existing shortcuts** (`⌘.` stop, `⌘⌫` delete) use the same state-aware confirmation: when the focused session has a process, `⌘⌫` opens the combined Stop & delete confirmation instead of refusing with "stop it first"; for a stopped session it opens the ordinary delete confirmation. Shortcut notes and the shortcut sheet are updated to match.

### 7.2 Confirmation dialog

One shared confirmation dialog handles both cases. It states exactly what will happen:

- Live session title: **Stop and delete this session?**
- Already stopped: **Delete this session?**
- Body names the session title and workspace/scratch identity, and states:
  - the running process is stopped (only when live);
  - the transcript file and its sidecar records are removed from disk;
  - for a scratch session, its scratch workspace directory is removed too;
  - the directory is not removed for a project session;
  - the action cannot be undone — Pi Central keeps no copy.
- Confirm button: **Stop & delete** or **Delete**, in danger colour.
- Cancel button: **Keep it**, receiving initial focus, matching existing destructive dialog safety.
- The dialog closes on confirm; the row remains visible until the orchestrator confirms with the existing `deleted` event and refreshed state. On failure the row stays and the existing error surface states the reason. No optimistic row removal.

## 8. Orchestrator and protocol changes

### 8.1 New combined control

Add a new control to the protocol (working name `stopAndDeleteSession`, or equivalent) that takes the session file path and:

1. Resolves the session's transcript path and verifies it is inside the session store using the existing canonical containment rules.
2. Finds any live session by file (`listedByFile`). If none exists, behaves like a deletion of a stopped session.
3. If a live process exists, stops it through the supervisor (`stop`), waits for the stop to complete, and verifies the process is gone. If stopping fails, nothing is deleted and the failure is reported.
4. Deletes the transcript and sidecar through the shared deletion path (`deleteSessionFile`), preserving refusal-first validation and reporting any sidecar failure.
5. If the session was a scratch session and the workspace can be safely identified and removed, deletes the scratch workspace as part of the same operation (section 8.3). Report a workspace cleanup failure separately if the transcript deletion succeeded.

The existing `deleteSession` control remains for stopped sessions and still refuses a live session. Its scratch cleanup follows the same workspace rule so existing delete entry points (including History's existing bulk delete) do not silently leave scratch workspaces behind. Adding the new control requires a `PROTOCOL_VERSION` bump and a UI capability guard (`supportsStopAndDelete` / equivalent), mirroring the existing delete capability gate. An older orchestrator does not advertise the capability; the UI keeps the existing separate Stop/Delete behaviour and does not promise workspace cleanup.

### 8.2 Identifying a scratch session safely

- Never trust a client-supplied `scratch` boolean or cwd as authority for a destructive workspace removal.
- For a live session, use the supervisor's session record (`scratch`, `cwd`); for a stopped session, read the session header from the transcript before deleting it and determine scratch status with `isScratch(config, cwd)`.
- If the header is unreadable or contains no valid cwd, delete the transcript/sidecar as before and skip workspace removal, reporting that the workspace could not be identified.
- For a project session, never remove the cwd.

### 8.3 Scratch workspace cleanup safety

Workspace removal is more dangerous than transcript deletion, so it needs explicit guards:

- Resolve the workspace and workspace root with `realpath`-style canonical checks; remove only a directory inside `config.workspaceRoot` and never the root itself.
- Verify no other live session has the same cwd, and do not remove a workspace still referenced by another session's transcript header. This matters because `scratchDirFor` currently derives the directory from the reusable per-process handle (`s1`, `s2`, …); a new orchestrator process can allocate the same handle and reuse `workspaceRoot/s1`.
- **Recommended prerequisite:** change new scratch workspaces to use a unique session identity (for example a UUID or the session file identity) instead of the reusable handle, while leaving existing recorded cwds valid. If that is not included, the cross-reference guard is mandatory before enabling workspace removal.
- Remove the workspace directory recursively only after the transcript/sidecar deletion succeeds, and surface a partial-failure error if workspace removal fails so the store does not grow silently.
- Tests must prove that deleting a project session never deletes its project cwd, that a scratch workspace outside the root is refused, and that a workspace shared with a live session is not removed.

### 8.4 Events, stores and tabs

- The existing `deleted` event remains the single signal that removes a session from roster and marries with the UI's current focus fallback. Extend the UI store/tab integration so `deleted` also closes any matching tab.
- `forget` continues to remove only the row and keeps the transcript; it also closes the matching tab because the session is no longer in the working view. A running session still re-appears if a broadcast sees it running, matching existing roster semantics.
- Refresh snapshots/history after the combined operation just as existing deletion does; no new UI lifecycle state is invented.

## 9. State, preferences and scope

### 9.1 New/affected state

- **Tabs:** persisted list of open session paths plus active path under `pi-central.tabs`; pure parse/serialize/reconcile module under `packages/ui/src/`, following the roster/preference patterns.
- **Overview open state:** transient shell state, not persisted; `Overview` trigger lives in the rail.
- **Store/tab reconciliation:** focus changes open/reuse tabs; delete/forget events close tabs; last-tab close returns to the landing.
- **Protocol capability:** UI reads the protocol version to gate combined stop/delete and workspace-promise wording.

### 9.2 Explicitly out of scope for this delivery

- Bulk selection, select-all, and "clean up all at once" semantics (deferred).
- Auto-expiring scratch sessions or automatic cleanup on startup.
- Drag reordering or pinning tabs.
- Moving the History archive and live overview into one page.
- Changing the active session's HUD, transcript, composer, reading preferences, or right-side panel layout.
- Any redesign of the `Needs you`/`Failed`/`Running` rail ordering or its no-fold rules.

## 10. Delivery phases

1. **Orchestrator/protocol foundation**
   - Add the combined stop-and-delete operation and shared workspace cleanup guards.
   - Decide and implement the unique scratch workspace identity prerequisite (section 8.3).
   - Bump the protocol version, update wire-surface declarations, capability helpers and orchestrator tests.
2. **Topbar tabs**
   - Add the pure tab persistence/reconciliation module and shell state.
   - Add the topbar strip, overflow, state indicators, close semantics, accessible names and narrow-window behaviour.
   - Wire tabs to focus/open, delete/forget cleanup, reload restoration and fixtures.
3. **Rail cleanup and overview sheet**
   - Group scratch rows, add prompt-based labels/age, remove stale row-action props/comments, add the `Overview · N` trigger.
   - Build the overview sheet with search, grouping, row actions, focus/Escape handling and shortcut guard integration.
4. **Combined lifecycle UI**
   - Add `Stop & delete` to the HUD menu, overview and state-aware confirmations.
   - Update `StoppedSession`, Session panel actions, `sessionControlsFor`, shortcut labels/notes, and delete/stop error wording.
   - Add browser fixtures, screenshots and review measurements.

## 11. Acceptance criteria

1. While an active session is focused, its HUD, transcript, composer, rail width behaviour and optional panel are visually unchanged except for the new topbar tabs and rail content refinements.
2. A new session and any session selected from rail/overview/History opens in a tab; selecting an already-open session focuses the existing tab without reordering tabs.
3. Closing a tab never stops, forgets or deletes its session; the session remains in the rail and can be reopened. Closing the active tab focuses the previous tab; closing the last tab returns to the landing.
4. Tabs survive reloads by path, drop deleted/forgotten sessions, and keep stable positions through focus changes.
5. The rail groups idle/stopped scratch sessions under a foldable `Scratch` heading, keeps active scratch sessions in attention sections, shows prompt-based scratch titles with relative age, and offers `Overview · N`.
6. The overview sheet opens from the rail over the transcript, leaves the rail usable, searches all live/roster sessions, groups Active/Projects/Scratch, and closes on Escape returning focus to its trigger.
7. A running or idle session offers one **Stop & delete** action in the overview and HUD menu; one confirmation performs stop-then-delete; the row stays until the `deleted` event arrives; a failure leaves the row and reports the reason.
8. Deleting a stopped scratch session removes its transcript, sidecar and safely identified scratch workspace; deleting a project session removes transcript and sidecar only; a workspace shared with another session is not removed.
9. Existing Stop-only, Forget, Retry, Compact, Resume, History bulk delete, keyboard stop/delete, and old-orchestrator fallback behaviour remain truthful and tested.
10. No new destructive controls appear in narrow rail rows, and no bulk-selection controls appear in this delivery.
11. UI tests, typecheck, protocol/wire tests, orchestrator tests, doc checks and browser reviews pass; no horizontal overflow or console errors beyond known environment notices.

## 12. Test and falsification plan

- **Pure tab module tests:** parsing corrupt storage, deduplication, path rejection, bounded size, reconciliation against missing sessions, active-tab fallback and stable order.
- **UI component tests:** topbar tabs markup/accessibility/close semantics; no nested buttons; state word present beyond colour; overflow/narrow layout; rail scratch grouping/labels/Overview trigger; no rail row action buttons; overview search/grouping/row actions/Escape/focus; shortcut guard while open.
- **Store/event tests:** `deleted`/`forget` close matching tabs and leave other tabs untouched; deleting active tab/focused session falls back correctly; no focus theft on background state changes.
- **Orchestrator tests:** combined stop-then-delete happy path; stop failure prevents deletion; transcript containment refusal unchanged; sidecar failure reported separately; scratch workspace removed only inside workspace root; project cwd untouched; shared/live workspace guard; header-unreadable fallback; old `deleteSession` refusal for live sessions.
- **Protocol tests:** version bump and wire-surface update; capability gating in UI; old peer does not show combined workspace-promising action.
- **Browser review:** new fixture state for a crowded roster with scratch/idle/project sessions, overview open at 1440/1024/900 widths, tab strip with many tabs and narrow overflow, and stop/delete confirmation for running scratch and project sessions. Measure overflow, focus order, `ariaSnapshot`, console errors and screenshot geometry; remember this repo's norm that a test must be able to fail.
- **Docs:** update `packages/ui/DESIGN.md` navigation/shell/control-loop/accessibility sections, `docs/PROTOCOL.md` for the new control/version, and add/amend an ADR recording the three-surface navigation model and combined stop-and-delete destructive semantics. Add concise changelog entries when implemented.

## 13. Risks and review points

- **Scratch workspace reuse.** The current `sN` workspace naming can collide across orchestrator restarts; workspace deletion needs the unique identity change or the cross-reference guard described in section 8.3. This is the main prerequisite to review before implementation.
- **Tabs versus roster growth.** Tabs accumulate only through opening sessions, but they need an overflow strategy and a bounded persisted list so the topbar does not become a new mess. The strip never auto-closes a running session's tab; only explicit close or delete/forget removes it.
- **Overview being modal-ish.** The sheet overlays the transcript while leaving the rail clickable. The keyboard/shortcut guard and Escape/focus return must be tested so the composer behind it cannot receive stray keys.
- **Deletion feedback.** Combined stop-then-delete is asynchronous; no optimistic removal avoids a row disappearing when stopping fails. Failure wording must distinguish transcript deletion from workspace cleanup failure.
- **Scope discipline.** No bulk selection/all-at-once, no auto-expiry, no row-level destructive controls, and no layout changes to the active session's reading area.
