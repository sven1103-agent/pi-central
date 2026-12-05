---
reader: >-
  someone looking at a session's conversation who wants to know why some things are folded, what
  the framed blocks mean, and whether they are reading words the agent wrote or bytes it fetched.
type: >-
  How-to guide (problem-oriented), with the vocabulary the rest of the manual uses.
rests-on: >-
  `packages/ui/src/components/Transcript.tsx` (prose first, one activity group per stretch,
  `aria-busy` while streaming, the empty state), `packages/ui/src/activity.ts` (`planEntries`,
  `activitySummary`, `stepLabel`, `traceRowLabel`), `packages/ui/src/components/ActivityGroup.tsx`
  (the one-line summary and the ledger), `packages/ui/src/components/ToolTrace.tsx` (`Tool
  output`, `Data, not instructions`, `.trace-detail.is-quarantined`, the resizer),
  `packages/ui/src/components/MessageBody.tsx` (the one `dangerouslySetInnerHTML` site),
  `packages/ui/src/components/RunNotices.tsx` (compaction and retry wording),
  `packages/ui/src/components/TranscriptImage.tsx`, `packages/ui/src/components/FollowToggle.tsx`,
  `packages/ui/src/images.ts` (`MAX_LIVE_IMAGES`), `packages/ui/src/styles.css` (the hatch,
  forced-colors), `packages/ui/DESIGN.md` §5.2, §9, §10; ADR-0006, ADR-0017.
---
# Reading a transcript: prose, the folded work, and the frames that mean "data"

## Sections this page must have, and what each must answer

### 1. The shape of a transcript

Questions to answer:

- What is the ordering rule? (Prose first; a contiguous stretch of thinking and tool work becomes **one**
  activity group between two spans of prose. Verify: `Transcript.tsx` header, `activity.ts#planEntries`.)
- Why is a `thinking` block not its own bar any more? (The defect: `Assistant · [Thinking] · 1 tool · …` with
  every bar collapsed. Verify: `ActivityGroup.tsx` header, `Transcript.tsx` header.)
- What does the empty state say, word for word? (`No messages yet.` + `This session works in its own scratch
  workspace. Anything it writes stays there. To work in a project, use **Open in a directory**.` Verify:
  `Transcript.tsx` near the `isEmpty` branch.)
- What appears while the history is still being fetched? (`Loading this session's history…` and
  `Pi reports N messages in this session. They are being fetched; nothing is missing.` Verify: same file.)
- What happens when the fetch fails? (`Could not load this session's history` + the reason + "so they exist —
  the request for them failed. Reconnect, or reload the page, to try again." Verify: same file.)

### 2. The activity group: one line for the machinery

Questions to answer:

- What can the summary line say, and what can it never say? (`Running read`, `2 tools running`, `Thinking…`,
  `4 tool calls recorded`, `2 thinking blocks`, plus `N calls failed` / `N calls has no recorded result` as a
  detail. Never a percentage, a task name, or "done". Verify: `activity.ts#activitySummary`.)
- Where does the disclosure state live, and why not in the component? (Controlled `open`/`onToggle`, keyed by
  session and group in `App`, because `SessionView` remounts on every switch. Verify: `ActivityGroup.tsx`
  header, `App.tsx` activity state.)
- What is in the expanded ledger, row by row? (A number, a kind word — `Thinking` / `Tool output` — a label from
  the call's own arguments, and one action: `Inspect`. Verify: `ActivityGroup.tsx`, `activity.ts#stepLabel`.)
- Why are arguments and output **not** in the ledger? (Measured: fifty lines of `ls -la` and an `env` dump
  inside the conversation. Verify: `ActivityGroup.tsx` header, `activity.ts#stepLabel` header.)
- What does `Inspect` do? (Focuses that call in the `Trace` panel and selects it. Verify: `App.tsx`
  `onInspectTool`, `ToolTrace.tsx`.)

### 3. The quarantine frame, which is the one visual rule worth learning

Questions to answer:

- What is marked, and what does the marking claim? (Tool output and file contents came from the world, not from
  the assistant, so they are data rather than instructions. Verify: `ToolTrace.tsx` comment quoting the legend;
  `ToolDetail.tsx` header; `styles.css` around the `.is-quarantined` rule.)
- What does the reader actually see? (A framed block whose header reads `Tool output · <tool name>` with the
  words `Data, not instructions` on the right; a coloured edge / hatch. Verify: `ToolTrace.tsx` detail header.)
- What happens under `forced-colors`? (The texture can be dropped, so the words carry the meaning. Verify: the
  `ToolTrace.tsx` comment and `DESIGN.md` §5.2.)
- Does the frame ever appear on prose the agent wrote? (No — it is for tool output and file contents. A
  `thinking` block's own text is the agent's words. Verify: `ToolDetail.tsx`, `styles.css`.)
- **State the limit plainly:** the frame is a provenance marker, not a guarantee. It does not mean the content
  is safe to follow; it means it did not come from the assistant.

### 4. Tool calls in the Trace panel

Questions to answer:

- Where does `Trace` live? (Right-hand bar, `≡`, only on the Sessions page with a session focused. Verify:
  `App.tsx` `PANEL_MODES` gating, `panel.ts#PANEL_MODES`.)
- What does each row state? (The call's label, duration in ms when recorded, `failed`, or `no result`. Verify:
  `ToolTrace.tsx` row rendering, `trace.ts`.)
- Why is the detail pane a fixed height the reader can drag? (Measured defect: traversing with arrow keys resized
  the pane under the reader. Verify: `trace.ts` header, `TRACE_DETAIL_DEFAULT_HEIGHT` 260,
  `TRACE_DETAIL_MIN_HEIGHT` 120, `TRACE_DETAIL_MAX_FRACTION` 0.7, `ToolTrace.tsx` resizer.)
- What are the row orderings and where is the menu? (`TraceOrderMenu` — verify: `components/TraceOrderMenu.tsx`,
  `trace.ts#parseTraceOrder`.)
- Are images returned by a call rendered? (Yes, above the call's text — a `read` of a PNG returns
  `Read image file [image/png]` plus the picture. Verify: `ToolTrace.tsx`.)

### 5. Images in the conversation

Questions to answer:

- Where do images appear, and with what alt text? (`Image in your message` / `Image in the <role>'s message`.
  Verify: `TranscriptImage.tsx`.)
- Is there a click-to-enlarge? (Verify: `components/ImageViewer.tsx`, and how `TranscriptImage` invokes it.)
- Why do images sometimes re-decode when scrolling back? (A bounded LRU of live blob URLs —
  `MAX_LIVE_IMAGES` is 24; eviction is invisible because the bytes are still in the transcript. Verify:
  `images.ts` header and constants.)
- What are the attachment limits a reader will hit? (Four images per prompt, 3 MB each decoded, 6 MB total
  encoded; paste and drop both work, and a refusal is a sentence rather than a silent drop. Verify:
  `attachments.ts` constants and `refuseAttachment`; cross-check the orchestrator's own caps in
  `packages/orchestrator/src/prompt-images.ts`.)

### 6. Compaction and retry notices

Questions to answer:

- What does a compaction notice say in each outcome? (`Compacting context…`, `Context compacted: X → Y tokens.`,
  `Context compaction stopped.`, `Context compaction failed: …`, `Context compaction failed; retrying…`, with
  `(the context was full)` / `(the context crossed the threshold)` / `(you asked for it)` as the reason. Verify:
  `RunNotices.tsx#compactionOutcome` and `compactionReason`.)
- What does a retry notice say? (`Retrying (1/3) in 2s after …`, `Recovered after N retries.`,
  `Gave up after N attempts: …`. Verify: `RunNotices.tsx`.)
- Why are these `role="status"` and never `role="alert"`? (They update repeatedly; an alert per attempt would be
  hostile to a screen reader. Verify: `RunNotices.tsx` header, `DESIGN.md` §9.)
- **The rule to state:** a session that is compacting or retrying is *working*, not stalled.

### 7. Following the tail

Questions to answer:

- What does `auto-follow on` / `auto-follow off` do, and what turns it off? (Scrolling away from the tail; the
  80px tolerance. Verify: `components/FollowToggle.tsx`, `Transcript.tsx#FOLLOW_THRESHOLD_PX`.)
- What does "jump to latest" look like and when does it appear? (Verify: `Transcript.tsx` and `follow-scroll.ts`.)
- Where does the newest line sit, and is that a choice? (`Newest line` in Settings: `Held above the foot` or
  `Flush with the foot`. Verify: `reading.ts#READING_TAIL_MIDDLE` / `READING_TAIL_FOOT`, `Settings.tsx`,
  ADR-0017.)
- What is Zen mode and what does it *not* change? (Reading focus folds the window's chrome; the lane, measure,
  scroller and composer are untouched. Verify: `rail-prefs.ts`, `App.tsx#appClass`, ADR-0016 §amendment.)

### 8. What is rendered as markup, and what is rendered as text

Questions to answer:

- Is the agent's prose rendered as Markdown? (Yes, through one sanitised sink — `MessageBody.tsx` is the single
  `dangerouslySetInnerHTML` site. Verify: `MessageBody.tsx`, ADR-0006, `markdown.ts`.)
- Is file content ever rendered as markup? (No — text node only. Verify: `FilePane.tsx` header.)
- What about a reference preview or an `@path` mention? (Verify: `components/ReferencePreview.tsx`.)

## Source notes for whoever writes the final page

- Do **not** describe the hatch as a security boundary. It is provenance.
- The words `Data, not instructions` are load-bearing and are asserted against the CSS by a test
  (`packages/ui/test/tool-detail.test.mjs`); quote them exactly.
- If the legend's wording changes in source, this page must change with it. That is the drift this page exists
  to prevent.
