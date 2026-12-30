# Pi Central — Phase 2 UI Design

**Scope.** `packages/ui/` (React 19 + Vite). Grounded in `docs/USER-STORIES.md`, `docs/PROTOCOL.md`, `docs/CONSTRAINTS.md`, `docs/ARCHITECTURE.md`, `docs/STACK.md`, ADR-0004/0006/0008/0009/0010, `packages/protocol/src/envelopes.ts`, `packages/orchestrator/src/{state,supervisor,resume,config,registry,transport}.ts`, and the
implemented UI in `packages/ui/src/`.

**This document is the design system, and `packages/ui/src/styles.css` implements it.** No
component library is used; the tokens, states and component inventory below are hand-written. The
UI is built and running as of v0.1.0 — where this document and the code disagree, the code is what
a user sees, and the disagreement is a bug worth reporting.

Nothing here is invented that the project already has: session rail, transcript pane, composer,
approvals, tool trace, and the sanitized `.md` pipeline are all named in `docs/STACK.md`.

---

## 0. Subject, audience, governing decision

**Subject.** A local control station for N sandboxed Pi sessions across N directories, on one Mac, for one developer. Adjacent to a terminal all day.

**One job.** Answer "what needs me right now, and let me act on it" in under two seconds — and stay honest about isolation, state, and what is untrusted.

**Governing decision (accepted, not re-litigated).** Scratch-first. The primary action starts a session with **no path entry**; the session gets an app-owned scratch workspace (`~/.local/share/pi-central/workspaces/<session-id>/`, per `config.ts#scratchDirFor`). `Open in a directory…` is a secondary affordance. There is no migrate/re-target/move affordance anywhere (ADR-0008).

**The first empty window starts that scratch session for the reader** ([ADR-0025](../../docs/decisions/0025-an-empty-window-opens-a-centered-first-prompt.md)). Only the first ready snapshot may make the request, only when no setup screen owns the decision, and a tab-scoped claim prevents a reload from duplicating it. Later empty snapshots never start unasked work. The new session opens with a centred, focused first-prompt field and both start choices still visible. Whenever no session is focused — after forgetting the last one, or on a reload whose automatic start was already claimed — the no-session landing wears the same first-prompt surface, so typing there starts the scratch session and sends the prompt once it is idle ([ADR-0027](../../docs/decisions/0027-the-no-session-landing-submits-a-first-prompt.md)).

`assumption:` the orchestrator's `--direct` flag remains as a host workaround (C10), so the UI must render a `NO ISOLATION` state — but it never *offers* Direct mode as a choice (§5.4, flagged as contentious).

---

## 1. Information architecture

```
┌ topbar 44px ───────────────────────────────────────────────────────────────┐
│ mark · fleet counts · connection · [Show panel]                             │
├ rail var (220–480) ──┬─ transcript column 1fr ─┬─ panel var, 280–1200 ────┤
│ New session (primary) │ session header          │ [Session|Files]  ← modes  │
│ Open in a directory…  │ header: ctx/tok/cost ▾  │ Session: Isolation,Paths │
│ filter (/)            │ run bar                 │ Files:   tree + document │
│ ── Needs you ──       │ warnings strip          │ Warnings & notices       │
│ ── Running ──         │ dialog dock             │ Actions                  │
│ ── Idle ──            │ transcript (scroll)     │                          │
│ ── Stopped (n) ──     │ queue strip             │                          │
│ ── Failed (n) ──      │ composer                │                          │
└───────────────────────┴─────────────────────────┴──────────────────────────┘
```

| Region | Primary content | Never here |
|---|---|---|
| Rail | Live sessions, ordered by *attention*; the two start actions; filter | On-disk history (40 dead rows under live ones was the spike's worst rail mistake) |
| Transcript column | One focused session: session HUD (Session, live turn + model/reasoning trigger, Status), transcript, dialogs, composer | Session list, cross-session stats |
| Panel | The auditable facts about the focused session (Session), its working directory (Files), or every call it made (Trace) | Anything actionable mid-run except `Rename`, `Stop`, and copy affordances |
| Topbar | The mark, fleet counts and connection — the facts about the window | Per-session controls, navigation, actions, the panel toggle |
| Left activity bar | App navigation: Sessions, History, Settings (pinned at the foot) | Anything about one session |
| Right activity bar | The open context's views: Session, Files, Trace. **Shown only on the Sessions page with a session focused** | Anything about the app |

**The panel is context, and its door is the context bar.** The show/hide control is the **first** item of the right bar, above a hairline rule that separates it from the modes — it is a different kind of control (it shows or hides the region the modes live in), and at the bottom of a full-height column it was out of reach. The pair is a frame divided by a vertical rule, or the same frame with its right half filled when the panel is hidden — not a word in the topbar, which made a session-level region's control look like window chrome. The bar and the panel share ONE condition (`!panel.collapsed && tab === "sessions"`): a bar whose door closes while the room stays leaves content with no control, and the reverse opens nothing. The bar itself renders on the Sessions page even with no session focused, because it is the only door to a collapsed panel and collapsed is the default; the mode items are what require a session.

**A page owns its furniture.** The left bar chooses a page, and the page decides what it shows. The session rail is the *Sessions* page's list, so it is not rendered beside History — which is one full-width list with its own search (§6). The context bar follows the same rule: Session/Files/Trace are views of a live session, so on a page about the session archive the bar would name a context the page does not have. When a page has no list of its own, `.panes.is-pageless` releases the rail's track rather than reserving it for a column that is not there — and since ADR-0016 the same rule serves `.panes.is-rail-less`, which fires when the rail is hidden by the reader rather than by the page.

**Primary:** the focused session, its approvals, its composer. **Secondary:** history, rename, stop, model/thinking pickers. **Absent:** any directory field on the primary path; any "move this session"; any per-session isolation toggle.

### Task flow

```
1. ENTER      app loads → restored sessions keep their focus rules; an empty, setup-ready window requests
              ONE scratch session. A reload cannot duplicate the in-flight request.
2. ACT        scratch arrives at `starting`, focused → `idle`; the centred prompt takes focus.
              "New session" (⌘N) starts another scratch; "Open in a directory…" (⌘⇧O) opens the sheet.
3. WORK       type → Enter → the first RECORDED turn moves the prompt from centre to dock (220ms).
              State leaves `idle` on `agent_start` (never on `agent_end`, C8).
4. INTERRUPT  (optional) Esc while streaming → clear_queue + abort (see §4.3)
5. APPROVE    (optional) dialog arrives in *any* session → row turns amber, line 3 carries the ask
6. RESUME     History tab → search → row detail → Resume, or a refusal with a way forward
```
Interruptible/reversible: focus switch (instant), abort (queue text is restored to the composer), model/thinking change (next turn), dialog cancel (`{cancelled:true}`). Not reversible: **Stop** (confirmed while streaming), **resume of a missing directory** (refused before spawn).

---

## 2. Layout concept

One sentence: **a resizable triage rail (288px by default, the reader's number), a single wide document column optimised for reading, and a narrow auditable sidecar — separated by 1px `--line` gutters rather than borders or cards** (the `#panes` technique, as implemented: `display:grid; gap:1px; background:var(--line)`). Alignment is **left throughout the working surfaces**, because every surface is either a scan list or a document; centring would break the column rhythm and the mono-value alignment that makes the rail scannable. The one exception is the first-prompt invitation: its field is centred in the available workspace until the first recorded turn releases it to the reading lane's dock.

Spacing rhythm: 4px base. Rail padding 12/16, rows 8px apart, group gaps 16px, column padding 18px, section gaps 12px. Content measure caps at **72ch** in the transcript (`max-width:72ch`) — prose stays readable on a 27" display while tool output may use full width.

Responsive: `≥1440` three panes; `1024–1439` three panes too, with the panel narrower (it is resizable, so the user makes room); `<1024` the rail becomes a left drawer (⌘\, `aria-expanded`). Phase 2 floor is 1024px.

**The panel is collapsed by default, and the user decides** (issue #75). It used to be `display: none` below 1440px, which was defensible while it held only reference material; then it hosted the file browser and became permanently visible instead, which was an over-correction — on a normal window it took roughly as much room as the transcript, to show material nobody reads while working. So it is hidden by `PanelToggle` in the topbar, on by the user, at every width. `Show panel` / `Hide panel` states the action, and `aria-expanded` states the fact.

The `1024–1439` sheet in an earlier revision was **not implemented**: a fixed overlay covered the transcript with no way to dismiss it, which is a worse bug than the one it fixed. That is now **superseded rather than deferred** — a collapsed panel is not a sheet, and it can be opened whenever there is room, so window width no longer has to guess. The panel's width and mode survive being hidden, so re-opening returns it to where the user left it.

**Why not mobile.** The orchestrator binds `127.0.0.1` (STACK operational rule 2, C5), so no phone can reach it. A phone layout would be dead code that still costs accessibility surface. Stated once here, not designed.

### Rejected alternatives

| Alternative | Why rejected |
|---|---|
| **Prototype layout: form-first rail** (path + name + isolation radios at the top, live list, 40 history rows stacked below in one scroll) | Makes a working directory a precondition of "hello" (US-1), mixes a *form* with a *triage list*, and buries history in an unsearchable tail. This is the layout the governing decision exists to kill. |
| **Modal-centric approvals** (dialog steals the window) | `awaiting-approval` is a first-class state (ARCHITECTURE.md), and the *agent* is blocked, not the human. A modal over the whole app would make switching to another session — the dashboard's reason to exist — a punishable act. |
| **History inside the rail** | 833 sessions discovered on this machine (`registry.ts`, ROADMAP verification). Two orderings (attention + recency) in one scrolling column cannot both be legible. |
| **Terminal-style single column with a fleet overlay (⌘K)** | Hides the fleet, which is the product. ⌘K survives only as an optional jump-to-session palette. |

---

## 3. Wireframes

Geometry: **activity bars 56px each** · rail `--rail-width` default 288px, min 220px, max `min(480, 40vw)` — the **reader's** number, not the layout's (ADR-0016) · gutter 1px `--line` · **panel** 360px default, 280px min, max `min(1200, 60vw)`, stored as `--panel-width` · topbar 44px · rail row 68px · session companions in the margins or edge tabs · run bar 2px · composer min 96px.

**The rail is a preference, not a constant (ADR-0016).** Four things are the reader's, stored under `pi-central.rail` and parsed by `rail-prefs.ts`: its **width** (dragged or nudged by keyboard, committed once per gesture), its **density** (`full`, or `calm` where a row's metrics line appears only when it can change a decision — pressure, queued work, a failure), whether it is **docked at all** (hidden above the breakpoint, summoned by the left bar's `☰`, the same control that hides it), and which of `Idle`/`Stopped` are **folded**. `Needs you`, `Failed` and `Running` are not foldable at any setting: a session blocked on a dialog cannot progress without the reader, and a session that is spending money must never be hidden by a layout choice. The 1024px breakpoint is now only a **floor** — below it the drawer is the only shape that fits, whatever the preferences say.

**Reading focus (`⌘⇧.`, ADR-0015) is the mode where the window is the conversation.** The fleet counts leave the topbar (the rail's business), the activity bars narrow 56px → 46px while their icons keep their 24px, the session companion cards leave the reading row so the prose takes their width, and the composer's permanent hint line folds away with the same two facts stated on the field's `title`. What it does **not** touch is the conversation itself — no rule in this mode governs the lane, the measure, the scroller or the field — and nothing consequential goes with the chrome: warnings, dialog docks, the queue rail and the notice stack all stay. The session's identity and controls are one click away in the panel, which is the property that lets the header leave rather than merely shrink.

**The two bars are edges, and they cost 112px.** Measured against the shell's `minWidth: 900`: below 1024 the rail is already a drawer (`.panes` is a single column), so only the right bar is a column there and the cost is 56px; at 1280 with both bars and the panel open, the transcript is 518px. The bars arrived because the topbar had become one 44px strip holding nine unrelated things — a mark, the word mark, a duplicated "Sessions" control, two view tabs, fleet counts, a connection dot and two actions — with nothing saying which were navigation, which were state and which were actions. See the note under "Navigation" for what moved where.

**The bar items are drawn 24px icons (`components/NavIcons.tsx`) in a 56px bar, 44px items.** They were Unicode marks at 16px — `◪ ◉ ▤ ≡ ↺ ☰ ⚙ ?` — chosen so the bar needed no asset pipeline, and reported from use as *"way too small to recognise"*. Measured before the change: their ink was 9.6 → 14.8px wide by 16px tall in a 40px item, and the set itself is geometric fills rather than pictures, so enlarging the same characters would have produced larger abstract shapes. Two properties were wrong and both are now stated: the picture is 24px (an inline `<svg>`, `currentColor`, no font to miss it), and the mark is a silhouette of what it opens — a speech bubble, a clock with a return arrow, the sidebar, a keyboard, a gear, a frame with one pane filled, an information mark, a folder, a ledger. The bar then grew from 48px to 56px for its FRAME, not for a bigger mark: at 48/40 a 24px picture left 4px between the icon and the bar's edge and read as *"squeezed in the bar"*, where 56/44 leaves 10px inside the item and 5.5px to the edge. **The icons are not smaller in reading focus**: that rule narrows the bar (56 → 46) and the item (44 → 34) and leaves the mark at 24px, where it used to shrink with them — which made the one mode that removes eight other surfaces the one mode where the remaining marks were smallest.

**Navigation is on the edges, by job.** Left = the whole app (Sessions, History, Settings), reachable from anywhere. Right = the open context (Session details, Files, Trace), *only when a session is focused* — three views of a session, offered with nothing focused, would promise three views of nothing. The right-hand three already existed as the panel's `PANEL_MODES`; promoting them to a bar and moving them to the window's outer edge made them legible rather than inventing a new information architecture. The topbar keeps what belongs to the window and nothing else. Their hover and keyboard-focus labels use the 15px reading size (`--fs-md`), not the 10px metadata size; the transformed, absolutely positioned reveal is unchanged.

**One workspace header, and one reading lane.** The workspace used to open with three full-width strips — a session
header, a `ctx · tokens · cost · msgs` metrics row, and a legend explaining tool frames — above a conversation that
was capped at 72ch while the composer spanned the whole column and the model controls sat at the opposite corner. A
screenshot review found the result read as "three different widths" and as control panels assembled around a
transcript. So:

- **One header, in three fixed groups.** Identity and state; then the two numbers that change a decision — a
  **context meter** that fills amber past 80% with the words `ctx 84% full` beside it, and the session's **cost**;
  then model and thinking, with their per-model coupling and next-turn semantics unchanged. Tokens and message count
  are lookups and stay in the Session panel. The row is `flex-wrap: nowrap` with each control group `flex: none`:
  an earlier version let it wrap freely, and one disclosure row was enough to produce a four-row header with a
  stranded button (`img_23.png`).
- **One lane.** `.lane` declares the reader's `--reading-measure` once, and both the prose and the composer use it.
  `ch` resolves in the element that uses it, so every consumer pins `--fs-base` first and children restore their own
  size — two `72ch` values then agree by construction rather than by a ratio somebody has to maintain (#140).
- **Left-aligned, still.** Centring this column was tried in #92 and reverted; it made the emptiness more obvious
  and produced five defects. The lane is bounded and anchored at the column's own left edge.
- **The composer is the transcript's foot.** Not a sibling band with its own border, padding and width — one region:
  the prose scrolls, the composer sits at the foot of it, and both take the lane's left edge and width from one
  declaration. The auto-follow control sits in that foot too, beside the writing controls.
- **The trace is a panel mode, not a strip.** It was a bounded five-row window between the transcript and the
  composer, with its own title, count, hint and two toggles. It is `Trace` in the panel now: the full list with room
  for a call's arguments and output. The transcript carries a ledger of numbered steps and an `Inspect` action that
  opens the panel at that call. "Tool output is marked with a coloured edge" is stated in the trace's own header,
  where the output it describes actually is.
- **The rail states what changes a decision.** Rows carry context pressure, queued work and warnings; model,
  thinking level and cost are not repeated per row, because the header states them for the session in view.
- **The session HUD replaces the margin companions.** On a wide transcript one surface above the conversation sizes
  to its own content with horizontal padding (`fit-content`, capped at the column and 1244px), so it is wider than
  the reading lane only when its content needs it. It centers the session name on top (the inline rename target) in a
  balanced three-track row that keeps the scratch chip beside it without shifting the name, and the workspace path
  beneath it (the sibling-session action lives only in the control menu). The live row uses equal side tracks around an auto centre track — live turn left,
  meaningful status chips centre, model trigger right — and the live index row shares a 24px centre line with its
  clock icon as a block SVG, so nothing depends on baseline alignment. A dedicated third row carries only the
  context-usage tiles; cost is a lookup and lives in the Session panel. A control-wheel button in the top-right
  corner opens a session controls menu with icon and label items (`Stop`/`Resume`/`Retry`, `Compact context`,
  `Forget`, `Delete session`, and `Stop & delete session` for live sessions), and warnings sit along the bottom edge. Project
  sessions also list **New session here** after a separator — a workspace action rather than an action on the open
  session; scratch sessions omit it. Compact also remains a quick command in the composer's helm row. While idle the live row keeps
  the same geometry with placeholder step `—`, clock `—`, the state word, a dim Trace slot and the same minimum
  status width, so idle and activity have the same width and starting a run fills the row instead of replacing it. The reading lane keeps its own
  measure and stays centred below the HUD. While a run is active, the HUD's top edge carries the brand-green
  travelling activity bar from the Live card (the card's own bar is hidden so there is one), with reduced motion
  parking it visibly and forced colours keeping a visible track and segment. The `idle` and `working` state chips
  are omitted because the live row
  already says Idle / Thinking / Running bash; queued work and meaningful states (`needs you`, `failed`, `stopped`,
  `starting`) remain as chips. The dedicated context row renders twenty deterministic 5% tiles across half the
  HUD width, centred, with positional colours — green at the low end, amber/orange at the 50% midpoint, red at 100% — and no
  `ctx N%` text beside them. Each tile is a whole bordered slot (the count rounds up to the next 5% step), so filled
  and empty slots are the same size. Hovering or focusing the tiles opens a non-modal card with the exact percentage,
  tokens/window and estimated token split of Pi's reported total into system prompt, tools and conversation; the split
  is requested on demand and always labelled estimated, because Pi exposes only the total. On a narrow container (at most 900px of transcript column) or in reading focus, the HUD
  folds to a dense form with the title still centered and a **Details** button; the workspace and its **New session
  here** action stay visible, while lifecycle controls stay hidden until Details draws them downward in the layout —
  including the control-wheel button. The disclosure has
  `aria-expanded`, has no modal backdrop, and Escape collapses it and returns focus to the button. The dense form
  keeps the tile gauge; the live row wraps the model/reasoning trigger onto its own line when a full short model
  name cannot fit beside the live turn and chips, and at most 560px the clock, trigger level/separator and Details
  label drop first so the status sentence and model name stay readable.
- **Both speakers are messenger-style bubbles.** A prompt is right-aligned and content-sized inside the
  lane, with rounded corners and a small tail corner; it stays `--panel-2` rather than a recessed or
  quarantined frame, and the strengthened role label remains for forced-colours and non-colour users. The
  assistant's reply mirrors it on the leading side in `--panel` with a 3px `--brand` edge and its role label
  in `--brand-text` — a gentle Pi Central green distinction. The prose itself stays `--text` on `--panel`:
  readability comes first, so the brand colour never becomes the reading colour. The shape makes each turn
  an easy landmark when scanning a long transcript.
- **The active turn lives in the HUD's central row.** It carries the Live turn card while a run is in flight
  and the session's state quietly when idle. The card keeps the ReAct `Step N` index, elapsed clock, one status
  sentence with a tone icon, the warning badge and the Trace action. The sentence names what is happening in
  words — Thinking, Running bash, Tool failed, Tool result missing — and updates in place, with no phase stepper
  and no flashing highlight. Routine tool and thinking rows are not rendered inline; a failed or unfinished tool
  keeps a one-line notice, and both it and the status row keep an explicit Trace action. The transcript tail no
  longer carries a second card; the streaming bubble is the local marker.
- **One trigger in the HUD changes model or reasoning.** The central row's right side is one compact button
  showing Pi's display name for the session's model without the family/provider prefix before `/` or `:` (e.g.
  `DeepSeek-V4.1-Flash-1417`) and thinking level, with room for that full name; the name travels on the session
  snapshot (`modelName`) so a catalogue fetch or reload cannot flip it. It opens the
  existing `ModelPicker` and `ThinkingPicker` in a
  non-modal popover anchored beneath it — no backdrop, focus moves into the first control, Escape closes and
  returns focus, and an outside pointer press closes it. Pi's reported value, per-model thinking levels,
  loading/error/Retry states and the next-turn note while streaming are unchanged. A session with no process
  keeps the trigger disabled and states why. Compact context lives only in the composer's helm row, while the
  control-wheel menu in the HUD corner carries the session's lifecycle actions on wide screens and folds into
  Details on narrow ones, while the workspace and its action stay visible.

**W1 — First run (nothing live, no history at all)**

```
┌────────────────────────────────────────────────────────────────────────────────┐
│ Pi Central   [ Sessions | History ]        0 running      safehouse            │
├──────────────────────────┬─────────────────────────────────────────────────────┤
│ ┌ New session (⌘N) ─────┐│                                                     │
│ │ runs in a scratch     ││              How can I help you today?              │
│ │ workspace             ││        ┌──────────────────────────────────┐         │
│ └───────────────────────┘│        │ Send a prompt…                   │         │
│  Open in a directory… ⌘⇧O│        └──────────────────────────────────┘         │
│                          │   Your prompt opens a fresh scratch workspace.      │
│  / filter sessions       │   Files it writes stay there.                       │
│                          │       [ New session ] [ Open in a directory… ]      │
│ ──────────────────────── │                                                     │
│ ── Idle · 0 ───────────  │                                                     │
│   No live sessions.      │                                                     │
│   Start one with ⌘N.     │                                                     │
│ ──────────────────────── │                                                     │
│  All sessions  833  ›    │                                                     │
└──────────────────────────┴─────────────────────────────────────────────────────┘
```

**W2 — One live session, idle**

```
┌────────────────────────────────────────────────────────────────────────────────┐
│ Pi Central   [ Sessions | History ]        1 running      safehouse            │
├──────────────────────────┬─────────────────────────────────────────────────────┤
│ ┌ New session (⌘N) ─────┐│                                                     │
│ └───────────────────────┘│                                                     │
│  Open in a directory…    │                                                     │
│  / filter sessions       │                                                     │
│ ──────────────────────── │                                                     │
│ ── Idle · 1 ───────────  │                                                     │
│ ▌s3        scratch   idle│                                                     │
│ │ scratch · s3          ││                                                     │
│ │ sonnet-4.5 · med · —  ││                                                     │
│ ──────────────────────── │                                                     │
│ ── Stopped · 0 ────────  │                                                     │
│ ── Failed · 0 ─────────  │                                                     │
│                          │                                                     │
│                          │              How can I help you today?              │
│                          │        ┌──────────────────────────────────┐         │
│                          │        │ Send a prompt…                   │         │
│                          │        └──────────────────────────────────┘         │
│                          │   This scratch workspace is ready. Files this       │
│                          │   session writes stay here.                         │
│                          │       [ New session ] [ Open in a directory… ]      │
│                          │        Enter to send · Shift+Enter for a new line   │
└──────────────────────────┴─────────────────────────────────────────────────────┘
```

**W3 — One live session, streaming (follow-up mode, queue non-empty, tool frame)**

```
├──────────────────────────┬─────────────────────────────────────────────────────┤
│ ▌s7        scratch   ●run│ s7 [scratch]  ~/git/repo   [ Model ▾ ][ high ▾ ]     │
│ │ scratch · s7          ││ ctx 62% ▓▓▓▓▓▓░░░░ · 41.2k tok · $0.0142 · 12 msgs   │
│ │ sonnet-4.5 · high·62% ││ ══════════════════════════════════════════════════  │ ← run bar
│ │ $0.0142               ││ ┌ Run in progress · Follow-up | Steer ────────────┐  │
│                          │ │ Queued: starts after this run finishes           │ │
│ ── Running · 1 ───────── │ └──────────────────────────────────────────────────┘ │
│                          │ user ▏Add a --json flag to the CLI export path        │
│                          │ ╎ Tool output ╎ ⌄ bash · npm test --silent            │
│                          │ ╎             ╎   PASS src/cli.test.ts (14)           │
│                          │ ╎ (hatched)   ╎   2 failing: render.test.ts           │
│                          │ assistant ▏Two tests fail on the fixture path…        │
│                          │ ── 2 queued ───────────────────────────────────────  │
│                          │ 1 follow-up  also update the README table             │
│                          │ 2 follow-up  then run the full suite                  │
│                          │        [ Clear queue and stop run (Esc) ]             │
│                          │ ┌────────────────────────────┐ ┌ Queue follow-up ─┐  │
│                          │ │ also pin the version…      │ └──────────────────┘  │
│                          │ Enter to queue · Esc stops the run and clears the    │
│                          │ queue · @ mentions a file                            │
```

**W4 — Multiple sessions (9 live) — attention order, collapse, filter**

```
├──────────────────────────┬─────────────────────────────────────────────────────┤
│ ┌ New session (⌘N) ─────┐│ s12  api-gateway  ~/git/api-gateway                  │
│ └───────────────────────┘│                                                     │
│  Open in a directory…    │   ╔══ 2 sessions need you ═══════════════════════╗   │
│  / api            ⌘K     │   ║ s4 · Allow running `npm test`?        0:41   ║   │
│ ──────────────────────── │   ║ s9 · Choose a package manager         0:12   ║   │
│ ── Needs you · 2 ──────  │   ╚═══════════════════════════════════════════════╝   │
│ ▌s4  api-gateway  ●wait  │                                                      │
│ │ ~/git/api-gateway     ││   Pick a session on the left, or answer the ones     │
│ │ ⚠ Allow running npm…  ││   that are waiting.                                  │
│ ▌s9  web-docs     ●wait  │                                                     │
│ │ ~/git/web-docs        │                                                     │
│ │ ⚠ Choose a package m… ││                                                     │
│ ── Running · 4 ────────  │                                                     │
│ ▌s7  scratch      ●run   │                                                     │
│ │ scratch · s7          ││                                                     │
│ │ sonnet · high · 62%   ││                                                     │
│ ▌s12 api-gateway  ●run   │                                                     │
│ │ ~/git/api-gateway     ││                                                     │
│ │ opus · med · 31%      ││                                                     │
│ ▌s2  infra        ●run   │                                                     │
│ ▌s11 scratch      ●run   │                                                     │
│ ── Idle · 3 ──────────── │                                                     │
│ ▌s3  scratch      idle   │                                                     │
│ ▌s5  billing-api  idle   │                                                     │
│ ▌s10 web-docs     idle   │                                                     │
│ ── Stopped · 6 ───────── │                                                     │
│ ── Failed · 1 ────────── │                                                     │
│                          │                                                     │
│ All sessions  833  ›     │                                                     │
```

**W5 — Approval dialog pending (`confirm`), focused session**

```
├──────────────────────────┬─────────────────────────────────────────────────────┤
│ ▌s4  api-gateway  ●wait  │ s4  api-gateway   ~/git/api-gateway                  │
│ │ ~/git/api-gateway     ││ ctx 44% ▓▓▓▓░░░░░░ · 28.1k tok · $0.0091 · 21 msgs   │
│ │ ⚠ Allow running npm…  ││ ───────────────────────────────────────────────────  │
│ ── Running · 2 ────────  │ ┌ Permission request · waiting 0:41 ───────────────┐ │
│                          │ │ Allow running `npm test`?                         │ │
│                          │ │ The agent wants to run a shell command in this    │ │
│                          │ │ session's working directory.                      │ │
│                          │ │                                                   │ │
│                          │ │ [ Allow once ]  [ Deny ]        [ Cancel request ]│ │
│                          │ │ Answered on timeout by Pi if nobody is watching.  │ │
│                          │ └───────────────────────────────────────────────────┘ │
│                          │ (composer is replaced by this dock while it waits)    │
```

**W6 — History browsing, with a missing-directory row selected**

```
┌ Pi Central   [ Sessions | History ]                    833 sessions on disk    ┐
├──────────────────────────┬─────────────────────────────────────────────────────┤
│ ⚠ 82 sessions point at    │ 🔍 [ authorization                                  ]│
│   directories that no     │  search name, first message, project · ⏎ opens     │
│   longer exist            │ ─────────────────────────────────────────────────── │
│                          │                                                                
│ Filters                  │ npi2  billing-api                           12m ago │
│ [x] any project          │ ~/git/billing-api · 421 KB · 138+ msgs · #8f21   › │
│ [ ] scratch only         │ "add retry with backoff to the charge client"      │
│ [x] directory still exists│                                                     │
│ [ ] has a name           │ ▸s9  web-docs   ⚠ directory is gone          3d ago │
│ ──────────────────────── │ /Volumes/archive/web-docs · 96 KB · 0 msgs      ›  │
│ Groups                   │ "flatten the table of contents"                     │
│ ▸ by project (18)        │                                                     │
│ ▸ by last touched        │ s7  [scratch]                               1d ago  │
│                          │ scratch workspace · 12 KB · 6+ msgs             ›  │
│                          │ "authorization header casing in tests"              │
│                          │                                                     │
│                          │ ┌ Selected: s9 · web-docs ────────────────────────┐ │
│                          │ │ Its directory is gone                            │ │
│                          │ │ The directory this session worked in no longer   │ │
│                          │ │ exists:                                          │ │
│                          │ │   /Volumes/archive/web-docs                      │ │
│                          │ │ Restore it, or start a new session in the        │ │
│                          │ │ directory you want to work in. Pi Central does   │ │
│                          │ │ not move a session between directories.          │ │
│                          │ │ [ Check again ]   [ Start a new session… ]       │ │
│                          │ └──────────────────────────────────────────────────┘ │
└──────────────────────────┴─────────────────────────────────────────────────────┘
```

**W7 — Session that started but cannot reach a model (C13)**

```
├──────────────────────────┬─────────────────────────────────────────────────────┤
│ ▌s1  scratch      ●warn  │ s1 [scratch]  scratch · s1        [ Model ▾ ][ med ▾] │
│ │ scratch · s1          ││ ctx — · — tok · $0.0000 · 0 msgs                     │
│ │ ⚠ no model response   ││ ═══════════════════════════════════════════════════  │
│                          │ ┌ This session can't reach a model ────────────────┐ │
│ ── Running · 1 ───────── │ │ It started without an error, but no model call    │ │
│                          │ │ has completed since you queued a prompt 0:34 ago. │ │
│                          │ │                                                   │ │
│                          │ │ Its provider key is resolved by a command that    │ │
│                          │ │ reads a keychain, and this session's sandbox may  │ │
│                          │ │ not be able to reach it.                          │ │
│                          │ │                                                   │ │
│                          │ │ [ Copy diagnostic ] [ Try again ] [ Stop session ]│ │
│                          │ │ [ Still working — hide this ]                     │ │
│                          │ └───────────────────────────────────────────────────┘ │
│                          │ user ▏hello                                            │
│                          │ (no records received; the session reports idle)       │
├──────────────────────────┴─────────────────────────────────────────────────────┤
│ inspector ▸ Isolation: Safehouse workdir=/Users/…/workspaces/s1 +bespoke-fragment│
│             Warnings: provider config resolves keys via a command (litellm), but │
│             no keychain exists at …/agents/default/agent.keychain-db.            │
```

**W8 — Spawn failure / crash (compact)**

```
│ ▌s6  billing-api  ✖fail  │ ┌ Session failed to start ────────────────────────┐  │
│ │ ~/git/billing-api     ││ │ pi exited (code=71, signal=-)                   │  │
│ │ ✖ exited code=71      ││ │ sandbox-exec: sandbox_apply: Operation not      │  │
│ ── Failed · 1 ────────── │ │ permitted                                       │  │
│                          │ │ This looks like Seatbelt refusing to nest (C1).  │  │
│                          │ │ [ Retry ]  [ Copy stderr ]  [ Dismiss from rail ]│  │
```

---

### The Box set-up flow is a sequence of steps, not a set of settings

One page frame for every step of it: a quiet product line, one page-size `<h1>`, one description, a rule.
The review used to be a bordered block with a 13px heading — correct for the Settings pane it was written
for, wrong as a step, where it read as a fragment of a page that had lost its title. `BoxStepHeader` is the
frame, and a step supplies a title, a description, optional activity above it, and its actions below.

The exits are separated from the options. "Keep using Safehouse instead" and "Back to dashboard" used to
sit inside the *Use an existing Box profile* section, so two controls that leave the flow looked like part
of the option above them. They now share a band under a rule, after every way forward.

A **first run offers no Skip.** With the sandbox unchosen, a dismissed prompt leaves an installation whose
first session runs against a decision nobody made; its exits are decisions (Box, an existing Box profile, or
Safehouse where one is installed). An installation that already has a profile keeps **Back to dashboard**,
because changing your mind there costs nothing.

An action in a row is as wide as its label. `.btn-primary` is `width:100%` for the rail's New session card,
where filling the column is the point; reused in `.box-setup-actions` it made "Save this profile" a 608px bar
with "Cancel" as a caption under it.

## 4. The composer

Four honest fates for one Enter, decided by `LiveSession.state`, the draft's first character, and the discovered command list (`get_commands`).

**There is no mode control and no button.** The destination is the KEY — `Enter` steers, `Alt+Enter` queues for after this run — which is Pi's own binding and therefore what a Pi user already knows. A segmented control was shipped and removed: three elements and 26px of permanent dock height to choose between two things, which the reader's verdict was "too much".

| Situation | Chrome above the field | Placeholder | Hint line |
|---|---|---|---|
| `idle`/`stopped` | *(none)* | `Send a prompt…` | `Enter to send · Shift+Enter for a new line` |
| `streaming`, nothing queued | *(none)* | `Steer this run…` | `Enter steers · Alt+Enter queues for after this run · Esc stops the run` |
| `streaming`, queue non-empty | the **queue rail** — at most two rows, one per kind | `Steer this run…` | same |
| draft starts with a known `/command` | `Command · runs immediately, even mid-run` | **Run command** | `/ for commands · Esc dismisses` |
| `awaiting-approval` | *(none — the composer is replaced by the dialog dock)* | — | — |
| `starting` | *(none)* | **Send** (disabled) | `Waiting for the session to start…` |
| `failed` | *(none — the composer is replaced by the failure surface: reason, **Retry**, Forget, Delete)* | — | — |

The absence of a mode control when idle is deliberate: when only one thing can happen, a selector is a lie about complexity. The strip appears only when the choice is real.

**4.1 Steer is a prerequisite, not a control — and the prerequisite was ours.** This section originally read: *"`Control` (envelopes.ts) has no `steer` and no `clear_queue`, and `Supervisor#prompt` hard-codes `streamingBehavior: "followUp"` when streaming. So Phase 2 ships Follow-up only … A visible-but-disabled Steer toggle would advertise a capability the protocol cannot deliver — worse than its absence."*

The observation was accurate about Pi Central and wrong about Pi. Pi's RPC mode handles `steer`, `follow_up`, `prompt` with a `streamingBehavior`, and `clear_queue`, and `Command` (pi.ts) already carried the first two — the supervisor simply never passed a behavior through. So the missing piece was a `Control` variant, not a Pi capability, and the hedge was describing our own vocabulary. It has been removed (issue #3).

The lesson is worth keeping: **"the protocol cannot express it" is a claim about two protocols**, and this conflated Pi's with ours. A hedge that names a missing capability is only honest if the thing that is missing is outside our control; otherwise the honest move is to build the capability. The disposition rule survives unchanged — a visible-but-disabled control is still worse than its absence — but it no longer applies to steer, because steer is real.

Esc's ladder is now fully implemented, including the `clear_queue` step: it clears the queue, stops the run, and returns the cleared text to the composer (merged below the draft, once). The order — clear *then* abort — is the behaviour, not an implementation detail: aborting first lets the run settle while messages are still queued, and Pi may deliver one as a real turn in that window.

**4.2 Queue visibility: a bounded rail, and a sheet for the rest.** `LiveSession.pending` is a *count*; the texts arrive in `queue_update` records (`record.steering`, `record.followUp`), which the client keeps in a per-session buffer.

The composer renders **at most two rows** — one per KIND, never one per message — so its height does not depend on how much is queued. That bound is the fix for a real defect: the dock used to enumerate the queue, so every queued message re-shrank the transcript above it, and a reader pinned to the tail was pushed up the page once per message. The full list is a sheet, opened from the rail or with `Alt+Q`, and it says the arithmetic before any row is read: "1 steers this run; 2 run after it finishes."

**Which kind a message is, is carried three times**, because the reported confusion was that readers could not tell them apart: a TIME-WORD gutter (`now` / `then`, mono, a fixed 4ch column), ORDER (steering first, since it happens first, with a ruled divider labelled `After this run finishes`), and a left edge (solid for `now`, dashed for `then`). No colour is relied on, and there are no ordinals — nothing can be reordered or removed, so a number would be decoration.

If the count exceeds the texts (after a reconnect, where records are not replayed) the rail says `N queued before this page loaded` and the sheet adds the useful half: clearing returns them to the box, where they can be read. A **partially** known queue shows what it knows and names the remainder — the earlier all-or-nothing `textsKnown` flag discarded known text.

Rows are **read-only**: Pi Central's protocol has no per-item removal, so a `×` would be a fake control. One action exists, `Clear queue and stop run`, inside the sheet, and the sheet says why: "Read-only: Pi Central can clear the whole queue, not one message."

**4.3 Esc precedence ladder** (the spec builders get wrong most often):

```
1. A dialog is open in the focused session → answer { cancelled: true }
2. A popover/menu/sheet is open            → close it
3. Streaming                               → clear_queue + abort
4. Anything else                           → no-op
```
Esc **never** touches the draft text. Drafts are preserved per session in memory and restored on focus switch (`assumption:` in-memory only; persisting drafts is Q7 territory, deferred). After (3) the queue text returns to the composer and a transient line appears: `Stopped. 2 queued messages are back in the composer. Send to run them.` — no fake undo, because there is none.

**4.4 Composer geometry.** Textarea `rows:3`, fixed at `calc(1.5em * 3 + 24px)`, `font-size:15px`, `line-height:1.5`, `border-radius:10px`, `border:1px solid var(--line-strong)`, padding `12px 14px`; a longer prompt scrolls inside the field. On focus the border is `var(--accent)` with a 3px `var(--accent-tint)` ring and the same quiet shadow as at rest. Enter submits; there is no Send button. `@`-mention and `/`-command autocomplete use the same popover component as the model picker (`--panel-3`, `--sh-2`).

**4.5 The first prompt is centred, then docked by the transcript.** A fresh idle or starting session with no messages, tools, or history error uses the first-prompt surface. While the session is `starting`, a **large shared loader** and one preparation phrase replace the disabled field; **New session** and **Open in a directory…** remain available. When the session becomes idle, the small title **How can I help you today?** appears above the field, which is centred in the available workspace and takes focus. The title and supporting copy are absolutely positioned outside the field's layout height, so they cannot move it twice; the actions sit below it, while the Session and Status companions stay in the margins. The field has the same geometry here and in the dock. The no-session landing uses the same centred surface without the Session and Status companions; submitting there starts a scratch session and sends the prompt when that session is idle, and a refused start returns the text to the field.

**4.6 A failed session is a recovery surface, not an empty transcript.** A session whose process failed shows what happened where the conversation would be — or in the footer when there is a transcript above it: the first line of the error (the rest stays in the Session panel), a saved landing prompt if one is waiting, and labelled **Retry**, **Forget** and **Delete session** buttons. `Retry` keeps the session's handle, so a prompt parked by the landing's direct submit is sent once the retried session becomes idle. A session that failed does not show the generic **No messages yet.** copy or a disabled composer pointing at another surface.

The send click changes nothing about placement. When the first turn arrives in the transcript, `.transcript-main` animates its third grid track from `minmax(0, 1fr)` to `minmax(0, 0fr)` over 220ms, moving the field down into the dock. The first turn is anchored at `scrollTop = 0` for one frame so it starts at the top; later output resumes ordinary tail following. The Session and Status companions stand in the side margins (or edge tabs) across this transition, so they neither appear as a band nor change the field's geometry. The empty scroller is hidden from keyboard navigation only while this surface is active. `prefers-reduced-motion: reduce` removes the track transition and companion arrival animation and places the field directly in its final position.

---

## 5. Working a long day on this screen

### 5.1 Session rail entries

Row: 68px, `padding:8px 12px`, 3 lines, `border-left:3px solid` = state colour, `border-radius:0 6px 6px 0` on hover only.

```
line 1  12px/600  name (or generated label)          right: state chip 10px
line 2  11px mono --dim   cwd (middle-truncated)  |  scratch · s7
line 3  11px mono --dim   model · thinking · ctx · cost   |  ⚠ <dialog ask> when awaiting
```

Rendering spec (exact, from `LiveSession`):

| Field | Rule |
|---|---|
| name | `s.name`; if the session is scratch and the name is a bare id (`s7`), show the first 42 chars of the first user message, else `Scratch session` |
| cwd | scratch → `scratch · <id>`; else the path, middle-truncated at 34 chars: `~/git/idea…ry/pi-central`, full path in `title` + `aria-label` |
| state | chip, `--fs-2xs`, uppercase OFF — sentence case (`streaming`, `needs you`) |
| model | **not shown per row.** The workspace header states it for the session in view; repeating it down the rail was density without a decision |
| thinking | **not shown per row**, same reason as the model |
| context | `s.contextPercent == null ? "ctx —" : ctx ${Math.round(p)}%`, amber ≥ 80% |
| cost | **not shown per row**; the header's `Usage` disclosure and the Session panel carry it |
| pending | `+2 queued` appended only when `pending > 0` |
| warnings | a `⚠` prefix on line 3 replaces the metric line if `warnings.length > 0` |
| line 3, `calm` density | shown only when it can change a decision: a nearly-full context, `pending > 0`, or a failed state. At 3 % with nothing queued there is nothing to act on, and a column of gauges becomes texture (ADR-0017) |

Full line 3 at the default 288px: `sonnet-4.5 · high · ctx 62% · $0.0142` = 37 chars at 11px mono (6.6px/char) fits in 264px. Mono is not decoration here — it is what makes six values line up in a column across 20 rows.

**20 sessions without chaos** — six rules, in order of effect:

1. **Order by attention, not creation.** Groups: `Needs you` → `Running` → `Idle` → `Stopped (n)` → `Failed (n)`. `Needs you` rows put the ask itself on line 3, so the rail answers "what about?" before you click.
2. **History is not here.** The rail defaults to live sessions; on-disk sessions live in the History tab (833 on this machine).
3. **Collapse by state**, never by count. `Idle` and `Stopped` can be folded to their heading, which keeps the count, the state mark and a `folded` pill; `Needs you`, `Failed` and `Running` always show their rows, and the type refuses the request rather than the UI merely not offering it. A folded section **opens itself when a row arrives in it**, once — which is how #68's *"i now see directly when sth has finished without scrolling"* survives folding, since a session finishing is exactly that arrival. A large roster (>4 rows on disk) starts folded once, and only if no preference is stored (ADR-0016).
4. **Filter** (`/` focuses the field): matches name, cwd, model. A filter input plus 3 collapsible groups beats a palette for a 20-row list; a ⌘K palette is optional (Phase 2 if cheap).
5. **Focus changes only on user action, apart from the initial empty-window request.** Starting a session focuses it, including the one scratch session an empty window requests under ADR-0025. An approval arriving in session 9 must *never* yank you out of session 4 — it badges, it counts, it does not teleport. Later empty snapshots make no automatic choice. (This is the single most important behavioural rule in the rail.)
6. **Dismissal, not deletion.** `Dismiss from rail` on stopped/failed rows removes them from the rail, and the removal **persists** — across later broadcasts and across a reload (issue #204). No file is ever deleted from the rail — deleting a scratch workspace is an explicit action in the inspector and lands in Phase 2.5.

   This was designed as *"hides them for this browser session"*, which the shipped UI matched and the reported issue did not: a rail that refills with dismissed rows on every event is not a rail you can tidy. The narrow reading also turned out to be unshippable as stated — a removal expressed as *"this path is absent from the list"* cannot survive `App`'s re-remember effect, because a stopped session is still in `live` (C3). The removal is therefore recorded, not implied.

   The one exception, and it is not negotiable: a session that is **running again** (resumed, or auto-reopened per #185) returns to the rail. Hiding live work would be a session you cannot stop.

   Two follow-on corrections, both from the row still coming back after the removal was recorded correctly. First, the removal has to reach the **join** as well as the reducer: `rosterRows` appends every live session missing from the roster, and a stopped session is in `live`, so an empty roster and a visible row were true at once. Second, "running again" means **has a process**, not `isRunning` — that predicate includes `failed` so a failed row keeps its Retry, and reusing it here spent the removal on a session with nothing running behind it. A stopped row stayed gone and a failed one came back, which is why this reads as intermittent.

**Scratch vs project.** Scratch is identified *textually* — `scratch · s7` on line 2 and a `[scratch]` chip in the session header — not by a second border treatment. Rejected alternative: a dashed left border. The 3px left border already encodes **state**, and overloading one channel with two meanings is exactly how a dense rail becomes unreadable. Project rows show a path instead of `scratch · id`; that difference is enough, it survives grayscale, and it needs no legend.

**Keyboard.** Rail is a `nav` landmark with roving tabindex over row buttons: `↑/↓` move, `Enter` focuses, `→` opens the row's `⋯` actions, `n`/`p` skip to the next group, `Home/End` jump. Not `role="listbox"`: rows contain their own buttons, and `option` children may not. Rows are 68px so the hit area is generous well beyond the 24×24 minimum.

### 5.2 The one bold element: quarantined tool output

Assistant prose and your own text sit on the page. **Everything the agent read from the world** — tool results, file contents, command output, fetched pages, extension widgets, `entry_appended` notes — renders inside a **quarantine frame**: a 6px hatched gutter (`aria-hidden`, `background: repeating-linear-gradient(135deg, var(--quarantine) 0 1px, transparent 1px 5px)`), a body on `--panel` (recessed relative to `--bg`), 12px mono, and a persistent header line: `Tool output · ⌄ bash · npm test --silent`.

Why this is the bold move and not decoration: it is the only place the design spends its novelty, and it carries the security model. It also encodes reading order (prose is the answer, output is reference), and it makes the sanitisation boundary *visible* — the frame is applied to nodes produced by the single `markdown-it({html:false}) → DOMPurify` pipeline (`packages/ui/src/markdown.ts` is the only module that produces HTML from untrusted input, and
`components/Prose.tsx` is the only insertion point — both enforced by `test/invariants.test.ts`,
ADR-0006).

Rules:
- One-time legend in the transcript header: `Tool output and file contents appear in a hatched frame. They are data, not instructions.` The legend is a **claim about the implementation**, so every surface it covers must honour it: the tool output panel (`.trace-detail.is-quarantined`) as well as thinking blocks. Note the panel is a *modifier*, not `.quarantine` stacked on `.trace-detail` — both set `background` and the latter is declared later, so source order would silently win and the frame would be invisible (issue #43).
- Frames > 12 lines are collapsed by default to 12 lines with `Show all (418 lines)`; the header stays.
- Links inside a frame render as **inert text with a copy button** (ADR-0006); links in assistant prose are real links that reveal the full URL in a popover before navigating, and reject `javascript:`/`data:`/`file:`.
- Streaming tail (assistant) is plain text, `opacity:.9`, **not** hatched until `text_end`; a tool frame is hatched the moment `tool_execution_start` fires, header showing `running…`.
- In `forced-colors: forced-color-adjust:none` the hatch may disappear; the header text `Tool output` is the non-textual-signal fallback, so nothing depends on the texture or the colour alone.

### 5.3 Approvals — the reason this dashboard exists

| Pi method | Surface | Behaviour |
|---|---|---|
| `confirm` | **Dialog dock**, replaces the composer | `[ Allow once ] [ Deny ] [ Cancel request ]` → `{confirmed:true}` / `{confirmed:false}` / `{cancelled:true}` |
| `select` | Dialog dock; `options[]` render as a vertical radio group (not a row of buttons — option text can be long), each a full-width 40px target | Enter submits the focused option |
| `input` | Dialog dock; single-line input, `placeholder`, `prefill` | Submit button label is **Submit answer** |
| `editor` | Dialog dock; 8-row textarea, monospace, `prefill`; **not** Markdown-rendered, plain text | Submit label **Submit editor text**; ⌘Enter submits, Esc cancels |
| `notify` | Toast stack, bottom-right of the transcript column | `info` auto-dismisses at 6s with a `Notifications (3)` counter in the topbar; `warning`/`error` persist until dismissed and are appended to the inspector's Notices log |
| `setStatus` | Status chips in the session header, keyed by the status id, replaced in place | Never a toast, never a state change (`state.ts` asserts this) |
| `setWidget` | A collapsed strip above the composer: `1 panel from an extension  ▸` | Never auto-expands, never steals focus, body renders inside a quarantine frame |

Dialogs are **non-modal**: `role="dialog"`, `aria-modal="false"`, `aria-labelledby` pointing at the header. Focus **moves into** the dock when the dialog arrives (so Enter is enough), and Shift+Tab from the first control leaves it deliberately — the human must stay free to switch sessions while the *agent* waits. Esc = cancel, and the ladder in §4.3 applies. `receivedAt` drives a visible `waiting 0:41` clock: since Q6's working default is fail-closed, the human should be able to see how long the agent has been stuck. No countdown is possible — `state.ts` drops Pi's `timeout` field when building `PendingDialog` (see P2).

Multiple sessions waiting: topbar reads `2 sessions need you`; each rail row carries its own ask on line 3; the rail group `Needs you` is pinned above `Running`. Background dialogs never open over the focused session.

**Startup burst (`~9` records: 5 notify, 3 setStatus, 1 setWidget).** Three rules: (a) notifies arriving within the session's first 5 seconds collapse into one grouped toast `Session started · 5 notices  ▸`; (b) identical texts within 2s collapse to `×3`; (c) statuses/widgets render in place, never as toasts, and never touch `state` or `dialogs`. A wall of nine toasts at startup is how a user learns to ignore notifications — which is fatal when one of them is a real warning.

### 5.4 Direct mode

The spike's isolation radio group is **removed**. Direct mode is a host workaround for machines where Safehouse cannot run (C10), and was only ever meant to be deleted once real sandboxing existed. It is instead a startup flag; when the orchestrator runs with `--direct`, the UI shows a persistent topbar banner `Direct mode: sessions are not sandboxed` and every session gets the `NO ISOLATION` chip from `LiveSession.mode` plus the verbatim warning from `policy.ts`. `` `assumption:` `` flagged as contentious in §13.

---

## 6. History

**Entry.** Topbar `History` tab, or `All sessions 833 ›` at the rail's foot. One full-width list, not a rail tail.

**Row** (56px, 2 lines):
```
line 1  12px/600  name (or first-message excerpt, 56 chars)
         right: relative time, --dim 11px mono (`12m ago`, `3d ago`)
line 2  11px mono --dim:  <project basename> · <cwd> · <KB> · <n>+ msgs · #<id8>
line 3 (only when selected or hovered): "first message excerpt"
```
- `bytes`: `421 KB` under 1 MB, `2.8 MB` above.
- `messageCount` is a **floor** for files larger than 256 KB (`registry.ts#HEAD_BYTES`), so it renders `138+` with `aria-label="at least 138 messages, counted from the first 256 KB of the transcript"`.
- `#<id8>` is `id.slice(0,8)` — the handle you can grep for on disk.
- `scratch: true` → `[scratch]` chip and the path reads `scratch workspace`.
- `cwdExists: false` → ⚠ prefix, line 2 prefixed `directory is gone`, row at `opacity:.72`... **no**: the row is *not* dimmed to illegibility; dimming a row that a user needs to read is a contrast failure. Instead: a ⚠ glyph plus the words `directory is gone` in `--warn-text`, and the row stays fully legible.

**Search.** `🔍` field, `inputmode=search`, debounced 150ms. Phase 2 searches **name, `firstMessage`, cwd/project, date**. Filters: project, `scratch only`, `directory still exists`, `has a name`. Groups: by project, by last touched.

**Honest limit.** Searching *all* message content is not in the protocol: `HistoricalSession` carries `firstMessage` only, and `registry.ts` reads only the first 256 KB. `Control` has no search kind — `list` returns everything, and filtering happens in the UI over 833 rows (fine: it is a few hundred KB in memory). Full-transcript search needs an orchestrator-side index or a new `Control` kind → **P5, Phase 3** (already "Backlog: Session search across all projects"). The field label says `search name, first message, project`, not `search transcripts`, so it never lies.

**Resume of a missing directory.** The refusal is a first-class panel, not a raw error:
- Discovery-time badge (`cwdExists === false`) is a *hint*. The authoritative check is at resume time (`Supervisor#resume` → `checkResumable`), because a directory can vanish in between (D-4).
- On failure, the panel prints the orchestrator's message **verbatim** in mono, preserving its line break and path — that string is already written for a human ("The directory this session worked in no longer exists: … Pi Central does not move a session between directories."). Do not paraphrase it.
- Actions: **`Check again`** (re-validate — the volume may be remounted) and **`Start a new session…`** (opens the directory sheet). The second is flagged in §13: ADR-0008 frames the choice as resume-or-cancel, so this is an added affordance, and it is offered as a *new* session with the explicit line `This does not carry over this conversation.` Never a "resume there instead" button.
- The rail never shows a Resume control for a row whose `cwdExists` is false; live sessions already holding that file are returned as-is (`#findLiveByPath`, ADR-0004).

**Stopped-session resume** goes through `{kind:"resume", path}` after a `{kind:"list"}` refresh, because the transport resolves `path` against the discovered set — a stopped session is only resumable once its file is in the history snapshot.

---

## 7. State & failure coverage

For each region: what it looks like and what it lets you do. Columns: **rail row**, **transcript column**, **actions enabled**.

| `LiveState` | Rail row | Transcript column | Enabled |
|---|---|---|---|
| `registered` | *(unreachable in Phase 2: `Supervisor#spawn` starts at `starting`; design defensively)* rendered as a history-like row with a `Resume` action | detail panel, no live controls | Resume |
| `starting` | grey dot, `starting`, elapsed `0:04` | header present, `Waiting for the session to start…`, buttons disabled | Stop |
| `idle` | green dot, metric line | composer = Send | Send, Rename, Stop, model/thinking, Export (P3) |
| `streaming` | blue dot + run bar, `●run`, elapsed | run bar, live transcript | Queue follow-up, Esc=stop+clear, Abort, Stop (confirmed) |
| `awaiting-approval` | amber, line 3 = the ask, `●wait` | dialog dock replaces the composer | answer/cancel dialog, Stop |
| `stopped` | dim grey, collapsed group | inspector only; transcript still readable, composer read-only | Resume, Rename, Dismiss |
| `failed` | red, `✖ exited code=71` | error card, stderr in mono, `Copy stderr` | Retry (resume if `sessionFile`, else start in the same cwd), Stop, Dismiss |

**Failure modes beyond `LiveState`**

| Case | Detection | Surface |
|---|---|---|
| Spawn failure (`composePolicy` throws) | `{kind:"start"}` returns `{kind:"error", message}` | Topbar error toast + an inline card at the top of the rail's `Running` group, with the message verbatim |
| `failed` (nonzero exit) | `RpcProcess` `exit` → `session.error` | W8. Retry performs a *new* spawn; Pi Central never auto-restarts (ARCHITECTURE "Restart policy") — say so in the card: `Pi Central does not restart sessions by itself. Retrying replays nothing.` |
| Model unreachable (C13) | heuristic: `state === "idle"` + a prompt sent + no `agent_start`/`message_*` within 10s; or `warnings[]` non-empty | W7. Labelled as inference, with `Still working — hide this` and a live elapsed clock so the claim stays checkable |
| Sandbox warning (policy/keychain warnings) | `LiveSession.warnings[]` non-empty | Amber strip in the transcript column (first line of the warning) + full text in the inspector, verbatim and copyable |
| Discovery failure | transport emits `{kind:"error", message:"discovery failed: …"}` | History tab shows `History is unavailable` + the message + `Try again`; live sessions keep working |
| Socket loss | `onclose` | Global banner `Lost connection to the orchestrator` / `If Pi Central exited, it stopped every session it started. Reconnect to see what is still live.` + `Reconnect now`. Auto-retry 2s → backoff to 10s, **stops after 5 attempts** (an infinite silent retry loop is how a UI hides a dead backend) |
| Context pressure | `contextPercent ≥ 80`, `compaction_start/end` | ctx chip turns amber; a notice `Compacting context… (the context was full)` / `Context compacted: 118.0k → 41.0k tokens.` An **aborted** compaction says `Context compaction stopped.` and never the success sentence, because reporting a failure as a success is the lie that matters most. `compaction_end` **refreshes stats** — the meter must show the drop, or it keeps displaying the pressure that was just relieved |
| Retries | `auto_retry_start/end`, `summarization_retry_*` | Inline notice in the transcript: `Retrying (2/3) in 4s after provider returned 529.` — never a state change (C8; `agent_end` is not `agent_settled`). The attempt **and** the bound are both stated, or "retrying" reads as an unbounded loop. `summarization_retry_*` is a **different mechanism** and gets its own wording: a summarizer failed while compacting, so blaming the provider would send the reader looking in the wrong place |
| Extension fault | `extension_error` | Notices log + an amber strip: `An extension in this session threw an error. The session keeps running.` + `Copy error`. Never an approval dialog — it is not blocking |

**Context/token/cost empty rule.** `contextPercent: null` until a fresh assistant response (PROTOTYPE README finding 5) renders as `ctx —`, `aria-label="context usage not reported yet"` — never `0%`, which would be a false claim about a full window.

---

## 8. Design tokens

The tokens as implemented in `packages/ui/src/styles.css`. Existing var names are kept exactly (`--bg --panel --panel-2 --line --text --dim --accent --warn --danger --ok --mono`); everything below marked **+** is new.

```css
/* surfaces */
--bg:#0e1116; --panel:#161b22; --panel-2:#1c2230; --panel-3:#222937;   /* + raised: menus, dialogs, sheets */
--line:#262d3a; --line-strong:#3a4354;                                  /* + dialog & popover borders */
/* text — two levels only, both ≥6:1 on --bg, so 10px meta is AA-safe */
--text:#e6edf3; --dim:#8b949e;
/* state — saturated hue for dots/borders; lightened sibling for text on tinted chips */
--accent:#4c9aff; --accent-text:#a5d6ff; --accent-tint:rgba(76,154,255,.15);
--ok:#3fb950;     --ok-text:#7ee787;     --ok-tint:rgba(63,185,80,.15);
--warn:#d29922;   --warn-text:#e3b341;   --warn-tint:rgba(210,153,34,.15);
--danger:#f85149; --danger-text:#ffb4ae; --danger-tint:rgba(248,81,73,.15);
/* quarantine is NOT a state colour: it labels content provenance */
--quarantine:#586069;                                                   /* + hatch stripe + frame rule */
/* scale */
--sp-1:4; --sp-2:8; --sp-3:12; --sp-4:16; --sp-5:24; --sp-6:32;
--r-1:4; --r-2:6; --r-3:8; --r-4:10; --r-pill:999px;
--fs-2xs:10; --fs-xs:11; --fs-sm:12; --fs-base:13; --fs-md:15; --fs-lg:18;  /* lh 1.45 prose, 1.25 data */
--sh-1:0 1px 0 rgba(255,255,255,.03);                                   /* + raised panel */
--sh-2:0 12px 32px rgba(0,0,0,.55);                                     /* + dialogs, popovers */
--focus:0 0 0 2px var(--bg), 0 0 0 4px var(--accent);                   /* + one ring, everywhere */
--mono:ui-monospace, SFMono-Regular, "SF Mono", Menlo, monospace;       /* unchanged */
```

**The chip fix (measured, not guessed).** An early version's `.s-failed` chip was 10px `--danger` on `rgba(248,81,73,.15)` over `--panel-2` = **3.96:1 — below AA**. Tinted-chip text therefore uses the `*-text` siblings: `--danger-text` on that chip = 7.7:1, `--warn-text` = 6.3:1, `--ok-text` = 7.9:1, `--accent-text` = 8.1:1. State *dots* and *left borders* keep the saturated hue (non-text, 3:1 target). Body text: `--text` 15.8:1, `--dim` 6.1:1 on `--bg`.

**Type.** One proportional face (system UI stack, unchanged) for prose, controls and headings; one mono face for **every machine value**: paths, ids, commands, model names, numbers, token counts, costs, timestamps, tool output, stderr. That rule is why six rail values align in a column, and it is the reason to keep `--mono` rather than introducing a display face. Weights: 400 and 600 only; `letter-spacing:-0.01em` on `--fs-lg` headings (as the prototype does on `h1`); no ALL-CAPS except nothing — labels are sentence case (`Tool output`, not `TOOL OUTPUT`), because at 10px uppercase tracking costs legibility for no information.

**Dark-only, justified.** (1) It is a local tool that sits beside a terminal running Pi, whose own TUI is dark. (2) The state ramp above was contrast-tested only on `--bg #0e1116`; a light theme needs its own five-hue ramp *and* its own tint mathematics, not an inversion — shipping an untested inversion is how a "light mode" becomes a contrast regression. (3) `prefers-color-scheme: light` is honoured by two cheap accommodations rather than a fake theme: `prefers-contrast: more` raises `--dim` to `--text` and `--line` to `--line-strong`, and `forced-colors` falls back to system colours with text labels carrying every state. A real light theme is a Phase 4 item with its own palette pass.

---

## 9. Accessibility

**Contrast.** AA: 4.5:1 for all text (the `*-text` token rule above), 3:1 for dots, borders, the run bar and the context meter fill. The context meter never relies on fill colour alone — the `62%` text sits beside it, and ≥80% adds the word `full`.

**Focus order** (single tab order, no positive tabindex):
`skip to transcript` → topbar (tabs, fleet counts, connection) → rail (`/` filter, New session, Open in a directory…, session rows) → transcript header (session actions, Model, Thinking) → dialog dock if present → transcript region (`tabindex=0`, arrow-key scroll, `aria-label="Transcript for s7"`) → queue strip → composer → inspector.
Roving tabindex in both the rail and the options list, so Tab moves *through* a group in one press, not through 20 rows. Focus is visible everywhere via `--focus`; never `outline:none` without a replacement.

**Dialog focus.** Dialog dock: focus enters on arrival; Tab cycles the dialog's controls; Shift+Tab from the first control exits to the page (deliberate — the agent is blocked, not the human). Real modals exist only for destructive confirmation (`Stop session?`): `aria-modal="true"`, hard trap, Esc = cancel, focus returns to the invoking control on close.

**Live regions — the part that must not spam.**

| Element | Content | Politeness |
|---|---|---|
| `#session-status` (in the transcript header, visually hidden, `aria-live="polite"`) | **Discrete transitions only**: `s7 started running`, `s4 needs approval: allow running npm test?`, `s7 finished responding — 3 tool calls`, `s3 stopped` | polite, debounced 400ms, coalesced; never per delta |
| Transcript list | `aria-busy="true"` while `state === "streaming"` | Prevents AT from reading a half-written subtree; removed on `agent_settled` |
| Streaming tail | **No live region at all.** Not `aria-live`, not `role="log"` | Read on demand; the discrete status announcements tell the user when something finished |
| Toasts | `role="status"` for info, `role="alert"` for error | Errors interrupt once, then stop |
| Tool frame headers | `aria-live="off"`; a tool starting is announced once via `#session-status` (`Running bash: npm test`) | — |
| Dialog dock | `role="dialog"`, `aria-labelledby`, focus moved in | Announced on open, not on update |

A per-delta announcement of streaming text is the failure mode this design exists to prevent: it would emit hundreds of utterances per turn and make the app unusable with a screen reader. `aria-busy` plus one announcement per *settled* turn is the honest trade, and the trade is written down here so it is not "fixed" later into the bug.

**Reduced motion.** `@media (prefers-reduced-motion: reduce)`: the run bar becomes a static `--accent` 2px rule with the elapsed clock `0:34` as the movement substitute; the rail dot stops pulsing and keeps its colour; the dialog's 120ms fade + 4px rise becomes an instant appearance; the shared loader stops rotating and keeps its ring and short status phrase. No motion is ever the *only* carrier of meaning.

**No-colour-alone inventory.** State ⇒ dot colour **+** state word **+** rail border. Needs-you ⇒ amber **+** the ask text **+** topbar count. Missing directory ⇒ `--warn-text` **+** `⚠` **+** `directory is gone`. Scratch ⇒ chip **+** `scratch · <id>` text. Quarantine ⇒ hatch **+** `Tool output` header. Dirty/streaming ⇒ run bar **+** elapsed clock **+** `●run`.

**Heading structure.** One `h1` (`Pi Central`, visually hidden beyond the topbar wordmark), `h2` per pane (`Sessions`, `History`, `Session s7`, `Session`/`Files` panel tab), `h3` for rail groups and inspector blocks. Landmarks: `banner` (topbar), `navigation` (rail), `main` (transcript column), `complementary` (**the panel**, not the inspector — they are no longer the same thing, and the inspector is a plain `div` inside the panel so there is exactly one `complementary` region rather than two nested ones), `search` (history search). Virtualization must keep the region's `aria-label` and `aria-busy` on the stable wrapper, not on recycled rows.

**Copy affordance.** Every path, command, id and error string has a `Copy` button (44×24 min) that announces `Path copied` through the status region — because sniffing a truncated mono string is impossible otherwise.

---

## 10. Copy (all real strings)

**Actions** — one name per action, everywhere.

| Action | Label | Confirmation |
|---|---|---|
| Start scratch session | `New session` (⌘N) | — |
| Start in a directory | `Open in a directory…` (⌘⇧O) | sheet: `Open here` |
| Send idle | `Send` | — |
| Queue during a run | `Queue follow-up` | — |
| Steer during a run (P1) | `Send steer` | — |
| Run an extension command | `Run command` | — |
| Stop the run, keep the queue | `Abort` | — |
| Stop run + clear queue | `Clear queue and stop run (Esc)` | — |
| End the process | `Stop session` | `Stop this session?` / body `This ends the run in progress for s7. Messages so far are already saved.` / `Stop session` · `Keep running` |
| Resume | `Resume` | — |
| Re-check a vanished directory | `Check again` | — |
| Answer a confirm | `Allow once` · `Deny` · `Cancel request` | — |
| Rename | `Rename…` | inline field, `Save name` |
| Hide a dead row | `Dismiss from rail` | `Removed from the rail. The session file is not deleted.` |

**Empty states** — direction, never mood.

- Loading: one short phrase with the shared loader — inline in dense rows, default in dialogs and setup, and large on boot, session startup, and transcript history waits. Its green is the logo's `--brand` token. A starting session shows `Preparing your scratch workspace…` or `Preparing this project session…` instead of a disabled prompt.
- No session focused: `Start with a prompt` / `Open a fresh scratch workspace and type when it is ready, or choose a project directory.` with real **New session** and **Open in a directory…** buttons. The first empty, setup-ready window also requests its automatic scratch session.
- No live sessions: `No live sessions. Start one with ⌘N.`
- Transcript empty in a fresh session: the small title `How can I help you today?` above the centred first-prompt field (`Send a prompt…`) + `This scratch workspace is ready. Files this session writes stay here.` + **New session** / **Open in a directory…**. The first recorded turn replaces the invitation with the conversation and docks the field.
- No history for this installation: `No sessions in this history yet` / `History comes from <configured sessions root>.` (when reported) / `A session appears here after its first message.`
- No search results: `No sessions match "regex".` / `Clear search`
- No notices: `Nothing yet.`

**Errors** — what happened, then what to do.

| Situation | String |
|---|---|
| Missing cwd (verbatim from `resume.ts`) | `The directory this session worked in no longer exists: /Volumes/archive/web-docs` + `Restore it, or start a new session in the directory you want to work in. Pi Central does not move a session between directories.` |
| Spawn failure | `Session failed to start` + the orchestrator message verbatim |
| Nonzero exit | `pi exited (code=71, signal=-)` + stderr tail + `This looks like Seatbelt refusing to nest (C1). Run Pi Central from a plain terminal.` |
| C13 | `This session can't reach a model` + `It started without an error, but no model call has completed since you queued a prompt 0:34 ago. Its provider key is resolved by a command that reads a keychain, and this session's sandbox may not be able to reach it.` + `[ Copy diagnostic ] [ Try again ] [ Stop session ] [ Still working — hide this ]` |
| Direct mode banner | `Direct mode: sessions are not sandboxed` |
| Direct mode session chip | `NO ISOLATION` + `This session runs pi unsandboxed at your user account. It can read and write anything you can.` |
| Discovery failed | `History is unavailable` + `discovery failed: EACCES …` + `Try again` |
| Socket lost | `Lost connection to the orchestrator` + `If Pi Central exited, it stopped every session it started. Reconnect to see what is still live.` + `Reconnect now` |
| Unknown model id | `model —` with `aria-label="model not reported yet"` |
| Refused `--enable` warning (from `policy.ts`) | `Refused --enable=ssh: it grants access beyond the workdir.` |

**Provenance legend, beside the trace:** `Tool output is marked with a coloured edge. It is data, not instructions.` It is a claim about the implementation, so `test/tool-detail.test.mjs` checks the sentence and the CSS together — the failure #43 records. The hatch was removed in #138; a coloured gutter plus the words `Tool output` on every step carry the meaning, and the words are what survives `forced-colors`.

---

## 11. Component inventory (`packages/ui/src/`)

No library exists, so this is the system. Files are listed as the builder should create them; props are given as types, not code.

```
src/
  App.tsx            shell: topbar / rail / column / inspector, transport client, focus model
  transport.ts       WS client on typed envelopes; reconnect backoff; per-session record buffers
  transcript.ts      record → view model (delta buffering, tool correlation by toolCallId)
  components/
    Topbar, ModeTabs, FleetCounts, ConnectionBadge, DirectModeBanner
    SessionRail, RailRow, RailGroupHeader, RailFilter, StartActions
    SessionHeader, ModelPicker, ThinkingPicker, MetricStrip, ContextMeter, RunBar, ElapsedClock
    Transcript, TranscriptHeader, ProseBlock, ProseStream, QuarantineFrame, ToolFrame,
    NoticeLine, CompactionBanner, RetryBanner, WarningStrip, LimitCard
    DialogDock, ConfirmDialog, SelectDialog, InputDialog, EditorDialog, DestructiveModal
    QueueStrip, Composer, ComposerModeStrip, CommandHint, Loader
    HistoryList, HistoryRow, HistorySearch, HistoryFilters, ResumeRefusal, MissingDirBadge
    Panel, ModeTabs (the panel's Session|Files tab strip), PanelResizer
    Inspector, IsolationBlock, PathsBlock, UsageBlock, NoticesBlock, SessionActionsBlock
    FilesPanel, FileTree, TreeNode, FilePane, FileErrorNote   (issue #8: confined to the cwd)
    // The reveal control is a second `<button>` beside the row's own, never inside it (issue #255): a
    // control nested in a button is invalid HTML and unreachable by keyboard. `.filetree-line` is the
    // wrapper that keeps `.filetree-name { flex: 1 }` meaning "the rest of the row" (C20). The WORKSPACE
    // itself has its own labelled control in the header, because the rows are its children and an empty
    // directory renders none — so a per-row control alone cannot reach the folder the panel is about.
    // `.filetree-head-actions` groups the header's two buttons, so `justify-content: space-between` still
    // has one thing per side (C20, the same rule).
    Settings, Fact                (issue #58: which build is running, and where it keeps things)
    StatusChips, StatusRegion (visually hidden polite announcer), ToastStack, Popover, CopyButton
    EmptyState, ErrorCard, DismissibleCard
```

States per component (minimum): `default · hover · focus-visible · active · disabled · loading · error`. Variants: `RailRow` — `scratch|project × 7 LiveStates × focused|not`; `Chip` — `state-*` using `*-text`/`*-tint`; `QuarantineFrame` — `running|collapsed|expanded|error`; `Toast` — `info|warning|error|grouped`; `Popover` — `searchable|plain`; `MetricStrip` — `full|null-fields`.

---

## 12. Interaction & behaviour

- **Click rail row** → focus that session; the previous session's transcript and draft stay in memory (switch back is instant). **Double-click the header name** → inline rename (`set_session_name`).

  Focus is a **local** action (`focusSession`), not a protocol event: it changes which session the
  browser is looking at and is never sent to the orchestrator (C2). It must not be routed through the
  `session` upsert, whose focus rule is the opposite one — "never steal focus from a session the user
  is reading" — and which therefore cannot move focus at all once it is set (issue #40).
- **Enter** in the composer sends per §4. **Shift+Enter** newline. **Alt+Enter** queues for after this run. **⌥Q** shows the queue. **Esc** per the §4.3 ladder.
- **The full key list lives in `src/shortcuts.ts`, and the `?` control in the left bar opens it.** That sentence is the whole rule, and it replaced a hand-written list here that had rotted: it promised `⌘K`, `⌘.`, `⌘\` and `/`, and of those only `/` was ever implemented — a documented key that does nothing reads as a broken app rather than as a stale note. So the chords are data: one registry, rendered by `ShortcutSheet`, dispatched by `App` **by binding id** (never by `event.key`), and `shortcuts.test.mjs` holds the two together by name. A key cannot be documented without existing, or exist without being documented.

  Current bindings: **⌘N** new session · **⌘⇧O** open-in-directory · **⌥⇧C** copy the focused workspace path (suppressed inside a text field) · **⌘.** stop the focused session, and again in the dialog to confirm · **⌘F** forget the focused session (removes the row, keeps the transcript, so it asks nothing) · **⌘⌫** delete its transcript, likewise (suppressed inside a text field, where it is delete-to-line-start) · **⌥↓/⌥↑** next/previous row in the rail, in the order shown · **⌘1/⌘2** Sessions/History · **⌘,** Settings · **⌘K** this sheet.

  **⌘F is claimed deliberately, not by oversight.** It is find-in-page elsewhere, and this app has never had a find: no shell accelerator, nothing in the shell's menu. The rail's own filter field is how you find a session, and `⌘F` pointing at it would be defensible — it was rejected because a key that focuses a field is not what `⌘F` promises, and the request was for forget.

  **Bindings avoid keys a layout may not have unmodified.** `⌘/` opened this sheet first, and on a German keyboard `/` is Shift+7 — so the key was listed, tooltipped and dead. `⌘1`/`⌘2` had the same fault on AZERTY. Two fixes, both kept: the sheet moved to **⌘K**, a letter, which needs no layout assumption; and `resolveChord` now treats a Shift the LAYOUT required as not part of the chord, so a punctuation or digit binding survives being Shift-ed. Letters are excluded from that tolerance on purpose — `⌘O` and `⌘⇧O` are different bindings here — and an explicit Shift is never satisfied without it.

  Shortcuts are macOS notation (`⌘⇧O`) and spelled out everywhere else (`Ctrl+Shift+O`), from the event's own modifiers rather than from the platform — a Mac is not punished for a browser that reports Ctrl, and a Windows reader is never shown a glyph their keyboard lacks.
- **Panel modes.** The right panel shows `Session` (the auditable facts) or `Files` (the working
  directory). A tab strip, so it reads like the topbar's `Sessions|History`. Both bodies stay mounted
  under one stable `role="tabpanel"` id — remounting on switch would lose the document's scroll
  position and jump the reader back to line 1.
- **Settings** (issue #58) is a labelled button at the right of the topbar, not a gear glyph: the
  version is the reason it exists, and an icon makes it undiscoverable to anyone who reads words.
  It opens a modal, `Esc` closes it, focus moves in on open and **returns to the trigger** on close —
  a surface you can enter with the keyboard and not leave with it drops focus to the document body.
  It renders only facts the orchestrator sent; a fact that has not arrived says **"not reported"**
  rather than showing a blank, and it contains **no preference control** until update checking
  (#55) works, because a control that looks functional and is not is worse than its absence.

- **Panel resize.** Drag the panel's left edge; `←`/`→` nudge by 16px, `Home`/`End` jump to
  min/max, double-click resets to 360px. It is a `role="separator"` with `aria-valuenow/min/max` and
  `aria-valuetext` in pixels. Bounds: 280px floor, `min(1200, 60vw)` ceiling — a fraction, because the
  panel must never be able to swallow the transcript on any window size. The width persists in
  `localStorage`, written on gesture **end** rather than per pointermove.
- **`Files` widens the panel once.** Entering `Files` at 360px would reproduce the clipped document
  this rework exists to fix, so it opens at 720px — but **only** while the user has never dragged the
  panel. After that nothing moves it: a panel that resizes itself after you have placed it is worse
  than one that is too narrow.
- **Narrow panel, `Files` mode.** Below 560px of *panel* width (a container query, not a viewport
  one — the window can be 2560px while the panel is 300px) the document takes the whole panel and a
  `‹ Files` row returns to the tree. Above it, the tree is a 210px column beside the document. A
  280px split gives neither pane a usable width, so it is not offered.
- **Long lines do not wrap in the document.** Wrapping makes line numbers lie; the panel is resizable,
  so making room is the reader's call. This is why the resize work and the file browser shipped
  together rather than as separate slices.
- **Copy path, for the prompt.** Pi's `@path` reference is an **argv** feature (`pi [@files…]`) and Pi
  `exit(1)`s if it is used in RPC mode — verified in Pi's `parseArgs`/`prepareInitialMessage`. So there
  is no `@` to delegate to, and copying the **relative path** is the honest substitute: no new wire
  kind, no Pi cooperation, and the agent already has a `read` tool. Offered on the open document's
  header and (later) on tree rows.
- **Focus changes only from user action, except the initial empty-window start** (§5.1 rule 5 and ADR-0025). The first ready snapshot may focus the scratch session that window just requested; later snapshots, background events, and a fleet emptied by the reader never choose a session on their own.
- **Destructive confirmation.** `Stop session` asks first, like the HUD and keyboard action. `Stop & delete session` is one modal confirmation that names the session, its directory, and the scratch workspace when one will be removed; a failed stop leaves the transcript and workspace in place. `Delete session` on a stopped/failed session asks once. `Abort` is never confirmed: the queue returns to the composer, so it is recoverable.
- **Session navigation (ADR-0030).** The topbar middle holds the open-session tab strip: one-line titles, state dots and words, a separate `Close tab` control that is only a view action, stable order, overflow menu, and hidden in reading focus. The rail keeps the attention groups and adds a foldable `Scratch` group for idle/stopped scratch sessions; scratch rows use prompt titles with id/age, and `Overview · N` opens the sheet. The sheet overlays the transcript column, leaves the rail usable, groups Active / projects / Scratch, and offers state-aware `Stop`, `Stop & delete` or `Delete` actions. No destructive buttons return to narrow rail rows.
- **Validation.** The directory sheet validates on submit: empty → `Enter a directory`; nonexistent → `That directory doesn't exist. Check the path, or use New session for a scratch workspace.`; not a directory → `That path is a file, not a directory.`; inside a forbidden root (`checkWorkspaceRoot`, D-5) → the warning verbatim + `Use it anyway` only for non-D-5 warnings (D-5 bans are hard refusals). Validation is on the submit row, focus moves to the field, `aria-describedby` links the message, and the field gets `aria-invalid`.
- **Hover:** rail rows reveal no destructive actions and keep their full cwd in `title`; no hover-only *information* (every datum is visible at rest — §5.1). The focused session's lifecycle actions live in the HUD control menu and Session panel; the Overview sheet exposes actions for any session.
- **Touch/pointer targets:** primary buttons 34px tall, 44px for `New session`; row actions 32×32 minimum even though this is a mouse product; nothing depends on hover to be discoverable.
- **Motion:** five moments only — dialog arrival (120ms fade + 4px rise), run bar (indeterminate, streaming only), rail dot pulse (streaming/starting), the shared loader's rotation while content loads, and the first-prompt field's 220ms move from centre to dock when the first transcript turn arrives. All have static reduced-motion substitutions. No page-load choreography, no per-card entrance.

---

## 13. Build handoff

**Implementation order** (each step is runnable and reviewable alone):

1. `transport.ts` + `App.ts