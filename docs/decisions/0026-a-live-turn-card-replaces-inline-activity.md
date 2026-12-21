# ADR-0026 — A live turn card replaces inline tool and thinking activity

- **Status:** Accepted
- **Date:** 2026-12-20
- **Related:** preserves [C8](../CONSTRAINTS.md#c8--agent_end-is-not-completion)

## Context

A working turn rendered one disclosure per stretch of thinking and tool calls. On a long conversation those
collapsed bars — “1 tool call recorded”, “1 thinking block” — became a second feed between every prompt and
answer. The detailed tool trace already lives in the right-hand Trace panel, so repeating its existence in
the transcript added noise without adding a decision.

What a reader scanning a long transcript asks about an in-flight turn is simpler: which exchange is being
worked on, how far through the agent loop it is, and how long it has been running.

## Decision

1. **One Live turn card, only while the run is active.** It shows the ReAct loop step (`STEP N`, incrementing
   on `turn_start` within the current run) and a small clock icon with elapsed time grouped in a left gutter;
   the step number shares the icons' 24px row so they line up. The conversation turn number is not rendered.
   Completed turns leave only the prompt bubble and the assistant's prose.
2. **Two densities, and Calm is the default.** The card states one status sentence in words — Thinking,
   Running `bash`, Tool failed, Tool result missing — and updates it in place, so nothing flashes.
   **Show tools** is an explicit, persisted reader preference (also in Settings) that expands the same card
   with the calls that started in the current step; each row carries its own state and duration and opens that
   call in the Trace panel, and the list follows the step as records arrive. An empty list is not rendered.
   Since the density is a preference rather than an inference about the reader's role, a non-developer never
   sees a developer surface they did not ask for. The reducer still derives the loop phase from recorded
   events (`agent_start` / `turn_start` / stream begin; any running tool; the last `tool_execution_end`), but
   **Observing is not a user-facing phase**: it survives in the reducer because it explains the gap after a
   tool result, and the card reads Working until the next reasoning token arrives. A running tool always wins
   over a stale phase.
3. **Routine activity is not rendered inline.** The Trace panel owns the tool and thinking detail. A failed
   or unfinished tool still leaves a short warning notice in the transcript, in both densities, so collapsing
   activity cannot hide the one fact that needs attention; the notice carries its own Trace action.
4. **The live run clears only on `agent_settled`.** `agent_end` leaves it running (C8). The start time comes
   from the first live event; a mid-run snapshot with no event timestamp omits the timer rather than
   inventing a duration.
5. **Show tools is the doorway to the step's tool calls.** The toggle in the card's status row expands a
   bounded list of the calls that started in the current step, with status, short label and duration. Each row
   opens that call in the Trace panel. The list follows the current step as `turn_start` and new tool records
   arrive rather than remaining pinned to the step where it was opened; earlier steps and payloads stay out.
   The preference is stored per installation, so a reader who wants the list keeps it.

## Consequences

**Positive**

- The transcript reads as a conversation: prompts on the right, answers on the left, one calm status card
  for the turn in flight.
- The status is grounded in recorded events rather than fabricated percentages or tool counts, and it cannot
  disappear behind the reader's density choice.
- The Trace panel remains the single place for tool arguments and output.

**Negative**

- A reader who wanted the collapsed thinking/tool ledger inline must open the Trace panel.
- A mid-run page reload without a run-start timestamp cannot show a true elapsed time until a future
  protocol field supplies it; the card shows an em dash rather than under-reporting.

## Alternatives considered

- **Keep collapsed activity rows during the run.** Rejected: the rows were the clutter the reader wanted to
  scan around, and their summaries duplicated what the live card can say more calmly.
- **Show tool names and a growing step log by default.** Rejected: that recreates the trace in the reading
  column and assumes every reader is inspecting the loop. It is offered instead as Show tools, opt-in.
- **A three-phase stepper that animates through Reasoning, Acting and Observing.** Rejected: it named the
  agent's internal loop rather than the reader's question, it had to hide Observing to stay honest about the
  gap after a tool result, and the minimum-dwell queue that kept it from flashing was machinery in service of
  a label. One sentence that changes in place says the same thing without the motion.
- **End the live card on `agent_end`.** Rejected by C8: retries, steering and follow-ups can continue after it.
