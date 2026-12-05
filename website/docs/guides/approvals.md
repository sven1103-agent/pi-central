---
reader: >-
  someone whose session is showing `needs you` and who wants to know what the panel is asking,
  what each button promises, and what happens to the agent if they pick wrong.
type: >-
  How-to guide (problem-oriented).
rests-on: >-
  `packages/ui/src/components/DialogDock.tsx` (the four blocking methods, `Allow once`, `Deny`,
  `Cancel request`, `Submit`, the `Needs your answer` heading, focus on arrival, Esc),
  `packages/protocol/src/` (`FIRE_AND_FORGET_UI_METHODS`, `isKnownDialogMethod`),
  `packages/ui/src/store.ts` (`stateLabel` → `needs you`, `pendingDialogCount`, `composerMode` →
  `Waiting for your answer to a dialog below.`), `packages/ui/src/components/SessionRail.tsx` (the
  amber row, the ask on line two), `packages/ui/src/queue.ts` (`escalation`: the Escape ladder),
  `packages/ui/src/App.tsx` (`onAnswer` → `answerDialog`), `packages/ui/DESIGN.md` §5.3 and §10.
---
# Approvals: answering what blocks an agent

## What "needs you" means, precisely

Four kinds of request from the agent **block** it until a human answers. They are `confirm`, `select`, `input`
and `editor`. Nothing else does — Pi emits several other requests during a session (`notify`, `setStatus`,
`setWidget`) which carry an id and are not questions, and the app classifies by method rather than by "has an
id" for exactly that reason.

When one arrives:

- the session's chip turns amber and reads `needs you`;
- the second line of the session row is replaced by the question itself, so the list answers "what is it
  asking?" without a click;
- a panel appears above the composer headed `Needs your answer`, with the method's name on the right;
- the composer is disabled, and says why: `Waiting for your answer to a dialog below.`

The agent is blocked. It is not thinking, not spending tokens on this, and not going to proceed. That is the
whole reason the dock exists: an agent in a terminal that is waiting for approval looks identical to one that
is thinking.

## Answer a confirm

```
Needs your answer                                        confirm
Allow once        Deny        Cancel request
```

- **`Allow once`** — permit this one action. The wording is the promise: once, not "always". There is no
  remember-my-answer control, and there is no path in the app that grants an agent standing permission.
- **`Deny`** — refuse. The agent receives a refusal and decides what to do instead; a refusal is a valid answer,
  not an error.
- **`Cancel request`** — dismiss without answering at all. The difference from `Deny` matters: a denial is an
  answer the agent can reason about; a cancellation says the question itself is being withdrawn. Use it when
  the request is malformed or you cannot tell what it is asking.

## Answer a select

One button per option, in the agent's own order, then `Cancel request` below them. There is no default and no
keyboard shortcut for "the first one" — pick the option you would pick.

## Answer an input

A single-line field and a `Submit` button. <kbd>Enter</kbd> submits. The field arrives pre-filled when the agent
supplied a default, and its placeholder is the agent's own `Type your answer` when it did not.

## Answer an editor

A text area and a `Submit` button. <kbd>Enter</kbd> inserts a newline here rather than submitting, because this
method exists for content that spans lines: a commit message, a block of text to write into a file, a multi-line
answer. Submit with the button.

## The rules that are not obvious

**The panel does not steal focus from another session.** It is a dock in the session's own column, not a modal
over the app. You can click a different `needs you` row, answer that one, and come back. Switching sessions is
the point of the product; a modal would make it a punishable act.

**Focus enters the field when the request arrives**, so a keyboard reader can answer immediately. It is not a
hard focus trap.

**<kbd>Esc</kbd> answers the dialog first.** The ladder is ordered, and it is worth memorising because each rung
is one key:

1. a dialog is open → <kbd>Esc</kbd> cancels **that dialog** (the dock stops the event so the run is not also
   stopped);
2. the `@` or `/` picker is open → <kbd>Esc</kbd> closes the picker;
3. the queued-messages sheet is open → <kbd>Esc</kbd> closes the sheet;
4. a run is going → <kbd>Esc</kbd> clears the queue **and** stops the run, returning the queued text to the
   composer;
5. nothing is open → <kbd>Esc</kbd> does nothing at all. It never clears your draft.

**One dialog at a time, per session.** If the agent queues more than one, you get the first; the next arrives
when that one is answered. Stacking would add no agency, because the agent is blocked on the first anyway.

**A method the app does not recognise still gets a `Cancel request`.** An unexpected request is rendered with a
cancel rather than swallowed, because a request the user cannot dismiss would hang the agent forever.

## What blocks what

| While a session is waiting on you | Still possible? |
| --- | --- |
| Answering a dialog in a different session | yes |
| Reading the transcript, scrolling back | yes |
| Opening a file in the `Files` panel | yes |
| Typing into that session's composer | no — it is disabled, with the reason stated |
| Stopping that session | yes — `Stop session` on its control bar, and confirming ends the run |

## If answering seems to do nothing

- **The dialog reappears with the same wording.** The agent asked again. That is the agent's decision, not a
  failed click — check whether your answer actually reached it by reading the transcript above the dock.
- **A session sits at `needs you` with no panel.** Scroll up: the dock sits immediately above the composer, and
  the asks on the row tell you which session it is. If the panel is genuinely absent, the app is talking to an
  orchestrator older than itself; restart the process so both halves match. See
  [common problems](../troubleshooting/common-problems.md).
- **The row says `needs you` but the chip says `failed`.** Those are different things and the rail's ordering
  puts `Needs you` above `Failed` deliberately. A failed session is not waiting on you; it is dead and offers
  `Retry`.

## Related

- [Reading a transcript](reading-a-transcript.md) — what happens around the dock, including the queued work.
- [Sessions and workspaces](sessions-and-workspaces.md) — the five sections of the list and why three cannot be
  folded.
- [`packages/ui/DESIGN.md`](../../../packages/ui/DESIGN.md) — §5.3 is the design argument for a dock rather than
  a modal.
