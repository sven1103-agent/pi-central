# ADR-0032 — In-app notices are correlated, severity-aware, and window-level

- **Status:** Accepted
- **Date:** 2026-12-30
- **Related:** [ADR-0013](0013-application-shell.md), [ADR-0030](0030-session-navigation-tabs-overview-and-combined-removal.md)

## Context

A review of the notification branch found that structured notices had no correlation to the requesting window,
warning/info notices were treated as refusals of pending start/resume intent, and the toast surface did not
measure the session HUD or the rail overlay. Protocol v22 also claimed compatibility with older peers without a
negotiated notice fallback.

## Decision

1. **Correlation.** Command refusals are sent only to the requesting socket. Session state broadcasts remain
   broadcasts. A notice therefore belongs to the window whose command failed and cannot cancel another window's
   pending intent.
2. **Severity and correlation.** Only a structured `error` whose operation matches the pending start or resume can
   refuse that request; warning/info notices and uncorrelated legacy errors do not alter pending intent. The identity
   key includes severity, message, session, code, source, operation, and retryability so notices from different
   origins cannot collapse.
3. **Placement and overlays.** The toast stack is a single shell-level surface. It measures `.hud` as an obstacle and
   suppresses itself for true modals, the overview sheet, the rail drawer, and the pinned rail preview. Setup pages
   keep notices visible and disable shell shortcuts.
4. **Protocol compatibility.** Protocol versions are matched exactly. The legacy `error` event remains for local
   connection and malformed-envelope failures; a UI and orchestrator on different versions must reload or restart
   rather than mixing structured notices with an unnegotiated legacy shape. Connection-fatal legacy errors consume
   pending start/resume intent because the window cannot reliably complete that request.
5. **Product contract.** In-app notices cover Pi Central's own failures and warnings. Pi extension `notify` records
   remain a separate future adapter and are not modelled as error notices. OS completion notifications remain a
   separate completion-event design.

## Consequences

- Refusals stay local to the window that caused them; other windows still receive session state broadcasts.
- Warnings such as post-delete cleanup notes cannot confuse a landing prompt.
- Notice identity is narrower, so genuinely different notices remain distinct.
- Version skew is reported explicitly and requires reload or restart instead of silently mixing wire shapes.
- Notice history, unread counters, and retry/open-session actions are deliberately out of scope until their
  retention and product semantics are decided.

## Alternatives considered

- **Broadcast all notices with a correlation field:** rejected because the UI would still need to filter another
  window's refusal and the failure would remain visible as a local fact.
- **Accept a v21/v22 range:** rejected because the UI always sends its current envelope version and the legacy error
  event has no operation metadata. Strict matching avoids claiming compatibility that the protocol cannot provide.
- **Make warnings dismissible only:** accepted; warnings never enter the refusal path.
