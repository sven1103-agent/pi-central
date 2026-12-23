# ADR-0027 — The no-session landing submits a first prompt

- **Status:** Accepted
- **Date:** 2026-12-21
- **Extends:** [ADR-0025](0025-an-empty-window-opens-a-centered-first-prompt.md) — the centred first prompt is also the no-session surface

## Context

[ADR-0025](0025-an-empty-window-opens-a-centered-first-prompt.md) makes an empty window open one scratch
session, so a new reader normally lands on a focused prompt. But the no-session surface still appears
whenever no session is focused: after forgetting the last session, on a reload whose tab-scoped startup
claim is already spent, and for a window sharing a claimed tab. That surface said **Start with a prompt**
and offered two buttons without a field. A reader had to press **New session**, wait for the scratch
session to start, and only then type the prompt they already had in mind.

The landing has no session handle, so it cannot send a `prompt` control directly. A newly started scratch
session also begins in `starting`, which refuses prompts, and its handle does not exist until the
orchestrator broadcasts the `session` event that answers the start.

## Decision

1. **The no-session landing is the first-prompt surface.** It renders the same centred, focused
   `Composer` as a fresh scratch session — title, field, supporting copy and the model/thinking choices
   when a live session exists — with its own draft and attachments key that cannot collide with a session
   handle. The rail keeps **New session** and **Open in a directory…**; the composer does not repeat them.
2. **Submitting a prompt starts the scratch session and parks the message.** When a start is already in
   flight (the automatic startup scratch, or an earlier landing submit), the prompt reuses that request
   instead of spending a second process.
3. **The prompt travels with the new-session intent.** It takes the handle of the session whose `session`
   event spends `expectNewSession`, and is sent once that session is `idle`. The decision is a pure
   function over the parked prompt and the live fleet.
4. **A refused start returns the text to the landing composer.** The error strip gives the orchestrator's
   reason, and the field holds the prompt again rather than losing it or sending it to a later session.
5. **A failed session keeps the parked prompt and becomes a recovery surface.** The conversation column shows
   the first line of the failure and labelled **Retry**, **Forget** and **Delete transcript** buttons instead
   of the generic **No messages yet.** copy and a disabled composer. Retry reuses the session handle, so the
   parked prompt is sent once the retried session becomes idle; Forgetting that session releases the prompt
   back into the landing composer.

## Consequences

**Positive**

- Typing and pressing Enter on the landing does what the same gesture does on a fresh scratch session:
  the reader never has to find a start button first.
- The parked prompt can only reach the session the start created; an update to an existing session
  cannot claim it.
- No protocol or orchestrator change is needed: the existing `start`, `session` and `prompt` controls
  already carry everything the flow needs, and Retry reuses the handle so the parked prompt still matches.
- A failed start is no longer a dead end in the main pane: the reason and the recovery actions are where the
  reader is already looking, rather than only in a companion card or the rail.

**Negative**

- A start that is refused for a reason the reader does not read leaves the prompt back in the landing
  field, not in the failed session's rail row.
- The landing briefly hands over to the session's own `starting` loader before the prompt is recorded;
  the prompt appears in the transcript when Pi echoes it, not at the moment Enter was pressed.

## Alternatives considered

- **Keep the explanatory landing.** Rejected: it is the same defect ADR-0025 removed from the first
  window, in the remaining state where no session is focused.
- **Send `prompt` as soon as the handle exists, while the session is `starting`.** Rejected: `starting`
  is the composer's own refused state, and the queueing would live in the orchestrator rather than the
  UI's ready check.
- **Give the start control a request id in the protocol.** Rejected for this change: `expectNewSession`
  already names the session the reader's start produced, so the parked prompt can use the same rule
  without a wire version bump.
- **Make the landing always start scratch immediately on mount.** Rejected for this decision: the
  automatic start remains the first-snapshot exception in ADR-0025, not something every empty state
  triggers.

## Verification

- Reducer tests cover parking the prompt, attaching it to the session that spends the new-session
  intent (not an existing session update), marking it refused on a sessionless error, and clearing it.
- Component tests render the landing's centred first-prompt composer, assert the field takes focus, and
  drive Enter through to the shell's `onSend`.
- Browser verification with a faked socket drives the whole flow: typing on the landing sends `start`,
  then sends `prompt` to that session once it is idle and the prompt renders in the transcript; a refused
  `start` restores the field's text.
- Component tests render the failed-session recovery surface, assert the reason and the parked prompt are
  named and the unsupported Retry is disabled, and prove an empty transcript can carry that surface instead
  of the generic empty copy.
