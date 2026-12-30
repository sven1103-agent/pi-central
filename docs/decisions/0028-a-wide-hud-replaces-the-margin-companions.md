# ADR-0028 — A wide session HUD replaces the margin companions

- **Status:** Accepted
- **Date:** 2026-12-22
- **Extends:** [ADR-0026](0026-a-live-turn-card-replaces-inline-activity.md) — the live turn remains one card, now in the HUD's central row
- **Related:** [ADR-0027](0027-the-no-session-landing-submits-a-first-prompt.md) — the landing and failed-session surfaces keep their own layouts

## Context

The session's chrome was split between the Live turn card at the transcript's tail, a Session companion in the leading
margin and a Status companion in the trailing margin. The companions existed because the reading lane is capped at the
reader's measure and the side space was otherwise empty, but they made the session's instruments feel like two more
panels beside the conversation, and on narrower windows they collapsed into edge tabs that hid the identity, usage and
lifecycle controls behind hover or a click. The live card moved with the transcript as the reader scrolled, so stepping
back to read earlier context lost the current action.

The first HUD draft kept those three topics as left/centre/right sections inside a wide band. Reading it showed that
the session **name** belongs at the centre of attention, not in a left card; that a `working`/`idle` chip beside the
live sentence (`Thinking`, `Running bash`, `Idle`) repeated information already stated; and that context usage and cost
are contextual session facts rather than a separate status panel. The lifecycle controls had no settled home.

## Decision

1. **One HUD surface above the transcript, wider than the reading lane but only as wide as its content.** The HUD
   sizes to its content (`fit-content`) with horizontal padding, capped by the transcript column minus margins and a
   1244px ceiling, and stays centred with the reading lane at its own measure below it. It does not stretch across
   unused space. The session **name** is centered on top (the inline rename target) in a balanced three-track row
   whose centre column is the name and whose right track holds the scratch chip, so the badge cannot pull the name off
   the centreline; the workspace path sits centered beneath it, and the sibling-session action lives only in the
   control menu. There are no separate
   Session/Status cards or edge tabs.
2. **The live turn and model/reasoning trigger share the live row, with status chips between them.** The row uses
   equal side tracks around an auto centre track — live turn on the left, meaningful status chips in the centre,
   model/reasoning trigger on the right. Context usage has its own third row and cost lives in the Session panel, so
   the live row does not repeat telemetry lookups. The live card keeps its step, elapsed clock, one status sentence, warning badge and Trace
   action; it sits above the scroller rather than at its tail, so it stays visible while the reader scrolls back. Its
   step, label and clock share a 24px centre-aligned line with a block SVG clock icon, so the icon and dash sit on the
   same optical centre as the status row. On narrow containers and in reading focus the row falls back to wrapping
   flex layout. When no run is
   in flight the live section renders the state in the same row's placeholder geometry: step `—`, clock `—`, the
   state word, and a dim Trace placeholder. With the status text's minimum width, clock and step fields reserved, the
   idle and live HUD keep the same width and the fields fill in rather than replacing the row, so starting a run does
   not flash or shift the layout. The transcript tail carries no second card; the streaming bubble remains the local
   marker.
3. **Only meaningful state words remain.** The `idle` and `streaming` (`working`) chips are not rendered: the live
   section already says `Idle`, `Thinking`, `Running bash` and so on. Queued work (`+N queued`) stays visible, and
   `needs you`, `failed`, `stopped` and `starting` keep their chips because they state something the live row does not.
4. **A control wheel in the HUD corner opens the session controls menu.** One gear button replaces the icon-only
   corner bar and opens a menu of the session's actions, each with its icon and full label: `Stop`, `Resume`,
   `Retry`, `Compact context`, `Forget` and `Delete transcript`. `sessionControlsFor` still decides
   which actions exist for the session's state and capabilities, so the menu agrees with the Session panel and the
   composer; compact stays available as a quick command in the composer's helm row as well. For a project
   session the menu also carries **New session here**, after a visual separator because starting a sibling session in
   the same directory is a workspace action rather than an action on the open session; scratch sessions omit it. The menu has
   `role="menu"`/`role="menuitem"`, opens on click or ArrowDown, moves focus between enabled items with arrows,
   closes on Escape or an outside pointer press, and returns focus to the wheel on keyboard dismissal; destructive
   items carry the danger colour and no backdrop is used. Model and reasoning remain in the central trigger, which
   shows the current model and thinking level and opens the existing `ModelPicker` and `ThinkingPicker` in a
   non-modal popover: focus moves into the first control, Escape closes and returns focus, an outside pointer press
   closes it, and Pi's reported value, per-model thinking levels, loading/error/Retry states and the next-turn note
   while streaming are unchanged. The trigger shows Pi's display name for the current model (carried on the session
   snapshot as `modelName` from `get_state`), with the family/provider prefix before `/` or `:` dropped (e.g.
   `DeepSeek-V4.1-Flash-1417` for `deepseek-ai/DeepSeek-V4.1-Flash-1417`), and has room for that full name. Because
   the name travels on the snapshot, a page reload renders it from the first frame and does not flip when the catalogue
   arrives (an older orchestrator without `modelName` falls back to the raw id consistently). The selection menu keeps
   the catalogue's full display names. A session with no process disables the trigger and states why.
5. **The HUD folds to a dense form on narrow containers and in reading focus.** A container query (at most 900px of
   transcript column) and the reading-focus root class keep the workspace path visible, hide the
   lifecycle actions, and reveal a **Details** button beside the still-centered title. The central row tightens to the live action, context/cost and the model
   trigger and keeps the tile gauge, `ctx N%` and cost; when the model's own name cannot fit
   beside the live turn and metrics the trigger wraps onto its own centered line rather than clipping the name. The
   smallest form (at most 560px) drops cost, clock, the trigger separator/level and the Details label before the live
   status sentence or model name is clipped. Pressing Details sets `aria-expanded`, rotates the chevron
   and draws the lifecycle action cluster downward — the control surface — in the layout. No modal, no overlay,
   nothing duplicated. Escape collapses the drawer and returns focus to the button. Warnings remain visible
   along the HUD's bottom edge in both forms. The context row stays below the live row in the dense form as well.
6. **Context usage is a deterministic tile gauge in its own row, with an estimated composition card.** The
   third row carries only the gauge: twenty 5% tiles across half the HUD width, centred, with colours fixed by position
   (green → amber/orange at the 50% midpoint → red), whole bordered tiles (the count rounds up), and no `ctx N%` label. The accessible
   value and hover/focus card keep the exact percentage and `full` / `over by` wording. Hovering or focusing the
   tiles requests `contextComposition` on demand; the orchestrator reads Pi's projected messages, replays the system
   prompt/tools and conversation split with Pi's own chars/4 heuristic, and scales the parts to Pi's reported total
   so they sum to it. The card labels the split as estimated because Pi exposes only the total; the split is never
   presented as three separate measurements. Cost is removed from the HUD and shown in the Session panel's Usage table.
7. **The activity bar rides the HUD's top edge while a run is active.** The brand-green travelling segment that
   used to ride the Live turn card now spans the HUD's full width as the session's own liveness indicator; the live
   card's bar is hidden so there is only one. It is decoration (`aria-hidden`), its own clipping element keeps it
   inside the rounded edge without clipping the model/reasoning popover, reduced motion parks it visibly mid-track,
   and forced colours keep a visible track and segment.

## Consequences

**Positive**

- The session name is the first thing identified, centered above the live row; context usage has its own full-width
  tile row below, and cost stays in the Session panel rather than competing with the live row.
- Removing the `working`/`idle` chip removes a repeated state word; the live section's sentence carries the actual
  activity, and only states that add information stay as chips.
- The HUD is wider than the conversation and keeps the reading lane's measure and centring; on narrow windows and in
  reading focus it collapses to a dense form whose workspace stays visible and whose Details button restores the lifecycle controls.
- The existing pickers and control bar keep every provider/model/thinking and lifecycle rule, so the new surface adds
  placement and disclosure mechanics rather than a second control implementation.

**Negative**

- The HUD consumes vertical height above the scroller. In the dense open state the lifecycle action
  cluster push the conversation down by their height; on a short window the transcript viewport shrinks accordingly.
- The model/reasoning popover overlaps the conversation while open. It is transient and non-modal, but the list can
  cover a few lines until dismissed.
- On the smallest form the clock and trigger level are hidden to keep the live status sentence and model name
  readable; the full facts remain in the Session panel.
- The HUD's model trigger shows Pi's model display name from the session snapshot (or the raw id if the orchestrator
  reports none), with its family/provider prefix dropped; the catalogue's full display names remain in the selection
  menu. A very long name is still shortened by the trigger cap.

## Alternatives considered

- **Keep the margin companions and add the HUD as a separate strip.** Rejected: three chrome surfaces around the lane
  competed with the conversation, and the companions disappeared into tabs on the windows with least room.
- **Keep the first draft's left/centre/right HUD sections.** Rejected: the session name sat in a left card, `working`
  duplicated the live sentence, and context/cost lived in a third status card. Centering identity and metrics on the
  session's live row is the clearer cockpit.
- **Put the HUD in the topbar.** Rejected: the topbar is window chrome (fleet counts and connection), while these are
  focused-session facts and controls.
- **Overlay the HUD or its drawer on the transcript.** Rejected: it would cover prose, the failure the earlier
  floating-header experiment recorded.
- **Keep the lifecycle actions as an icon-only corner cluster.** Rejected: it hid compact and reload outside the
  HUD and made each icon depend on a tooltip to be understood. The control wheel keeps one button in the corner
  while giving every option its icon and label in the menu; on narrow screens the wheel moves behind Details as part
  of the unfolded control surface.
- **A modal sheet for the narrow details.** Rejected: it would block reading and claim modality over the app for a
  disclosure that can expand in place.

## Verification

- `session-hud.test.mjs` asserts the centered title layout, workspace row, central metrics/trigger row, corner action
  cluster, the omission of redundant `working`/`idle` chips with meaningful state words retained, the container-query
  and reading-focus dense rules, the Details disclosure's aria wiring and Escape focus restoration, warnings staying
  visible, and the popover's stacking above the HUD.
- `canopy.test.mjs` covers the live turn in the HUD's central row, the idle state, the model/reasoning trigger, disabled
  states and popover selection callbacks; the existing picker tests still cover the catalogue and thinking rules.
- Browser review fixtures at 1920, 1440, 1024 and 600 widths check the wide HUD, dense form, unfolded drawer and that no
  control clips or overflows; the UI suite, typecheck, docs checks and site build pass.
