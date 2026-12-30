# ADR-0025 — An empty window opens one scratch session with a centred first prompt

- **Status:** Accepted
- **Date:** 2026-12-20
- **Amends:** the startup exception to the UI's rule that focus changes only on a reader's action; preserves [ADR-0008](0008-no-mid-session-workdir-change.md)

## Context

The no-session landing page explained where the start actions were, but it did not let a new reader start.
They had to find **New session** in the rail before they could write anything. At the same time, the UI
deliberately does not choose an arbitrary conversation when a snapshot arrives: doing so can put a prompt
into work the reader never selected.

Automatic creation also has a failure mode of its own. A browser reload while the first start is in flight
must not create a second scratch session. Setup screens must keep their explicit sandbox and profile
choices, and choosing a project must remain a separate session rather than a retargeting of scratch
(ADR-0008).

## Decision

1. **Only the first ready snapshot can request an automatic start.** If it contains no live sessions and
   no setup screen owns the next decision, the window requests one scratch session. Existing sessions keep
   the current focus behaviour. A later empty snapshot never starts work the reader did not request.
2. **The request is claimed once per tab.** A session-storage mark and a `window.name` mark suppress a
   duplicate after reload, including when web storage is denied. A new window has independent marks.
3. **The new session opens on a first-prompt surface.** While Pi is starting, a large shared loader and one
   preparation phrase replace the disabled field. When the session becomes idle, the small title
   **How can I help you today?** appears above the centred, focused field without changing its geometry.
   The rail keeps **New session** and **Open in a directory…** as explicit alternatives; neither moves the
   current session or its files, and the first-prompt composer does not repeat them.
4. **The transcript drives the transition.** The send click does not move the field. When the first turn
   arrives in the transcript, a 220ms grid-track transition moves the same, unchanged-size field to its
   dock. The first turn is anchored at the top for one frame before normal tail following resumes. Session
   details are two standing companions beside the centred reading lane — name, workspace and model in the
   leading margin; state, usage and controls in the trailing one — with edge tabs instead of a stacked
   band when the transcript is too narrow for margins. Reduced motion removes both transitions.

## Consequences

**Positive**

- A new reader can type immediately instead of searching for an entry point.
- Scratch remains the zero-configuration path, while a project directory is an equally visible choice.
- Restored work and deliberate focus changes keep their existing rules; only the initial empty window is
  different.
- The field does not resize during the transition, and keyboard and reduced-motion behaviour remain
  explicit.

**Negative**

- An empty window now spends a process before the reader has written a prompt. This is the requested
  direct-start behaviour, not a background restore; setup-gated windows do not spend it.
- Two tab-scoped marks are needed because either storage mechanism can be unavailable on its own. They
  suppress reload duplicates, not two independently opened windows, each of which may intentionally start
  its own scratch session.

## Alternatives considered

- **Keep the explanatory landing page.** Rejected: it makes the reader find the product's primary action
  before they can use it.
- **Start scratch in the orchestrator unconditionally.** Rejected: a socket-only or setup process should
  not spawn a session before a window asks for one, and a shell's session query must not create work.
- **Create scratch only after the first prompt.** Rejected for this decision: the requested initial window
  contains an already-created scratch workspace, not a second unsubmitted draft state.
- **Move the field on the send click.** Rejected: a refused or disconnected send would still move the UI.
  The recorded transcript turn is the honest trigger.
- **Mount Session details as a band above the transcript.** Rejected after review: it took the
  conversation's top and squeezed the conversation vertically. The two margin companions replace that
  band, and narrow windows use edge tabs instead.
- **Retarget scratch when a directory is chosen.** Remains forbidden by ADR-0008. The directory action
  starts a separate session.

## Verification

- The startup guard tests cover loading, existing sessions, setup ownership, a repeated claim, a new tab,
  and a denied-storage replacement.
- A browser reload with the first start unanswered records one `start` before reload and one afterward.
- Component tests exercise both action callbacks, autofocus, the large startup loader, the split Session
  and Status companions, and the transcript-backed release of the centred state. A real mount proves the
  first turn stays at `scrollTop = 0` through its anchor frame and later output resumes following.
- Chromium measurements record the unchanged field height and intermediate positions during the 220ms
  move, direct placement under reduced motion, and no horizontal overflow at wide and narrow widths.
