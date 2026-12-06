---
reader: >-
  someone who has Pi Central running and an empty dashboard in front of them, and has not yet
  finished a piece of work with it.
type: >-
  Tutorial (learning-oriented).
rests-on: >-
  `packages/ui/src/components/SessionRail.tsx` (the two start actions, the group headings, the
  row's three lines), `packages/ui/src/components/Composer.tsx` (the field, the hint line, the
  per-state hint text), `packages/ui/src/components/DialogDock.tsx` (the four blocking methods and
  their buttons), `packages/ui/src/components/Transcript.tsx` and `components/ActivityGroup.tsx`
  (the conversation and the one-line activity disclosure),
  `packages/ui/src/components/SessionHeader.tsx` (the meters), `packages/ui/src/store.ts`
  (`stateLabel`, `composerMode`), `packages/ui/src/components/Inspector.tsx` (the audit facts),
  `packages/orchestrator/src/supervisor.ts` (`describeExitFailure`).
---
# Your first session: from an empty window to an approved result

*A worked example, start to finish, including the parts that ask you something.*

This is one task, followed the whole way: you start a session in a real project folder, ask it to change
something, answer two questions the agent asks you, watch the work happen, and read the result. Nothing
here needs a second session — that is the next page.

Use a small repository you do not mind changing. Every step below is what a first session actually looks
like, including the awkward bits.

## 1. Decide where the work belongs

Before you press anything, decide whether this task belongs to a project directory or to nowhere in
particular. That is the only real choice Pi Central asks you to make, and it is asked by the choice of
button rather than by a dialog:

| You want | Press | You get |
| --- | --- | --- |
| to change code in a repository | `Open in a directory…` (<kbd>⌘</kbd><kbd>⇧</kbd><kbd>O</kbd>) | a session sandboxed to that directory |
| to sketch, draft, summarise, read something | `New session` (<kbd>⌘</kbd><kbd>N</kbd>) | a session in its own empty scratch workspace |

For this walkthrough, use `Open in a directory…`, because the interesting part — the agent touching
files — needs a real project.

The difference between the two, and what lives where on disk, is the whole of
[sessions and workspaces](../guides/sessions-and-workspaces.md). Read it later; for now, the summary is
that a project session's sandbox contains your project and little else.

## 2. Choose the folder

`Open in a directory…` opens a sheet headed `Open in a directory`. It has three ways to arrive at a
folder and they all end in one `Open` button:

- **the list of directories you have used before**, on the left rail of the sheet — one click and you are
  done, because a previous destination commits immediately;
- **the folder browser**, filling the rest of the sheet — click through until the folder you want is
  selected;
- **the path field**, if you already know where you are going. `~` works, and there are completions under
  the field as you type.

Pick your repository. Just above the button the sheet states what it is about to open, so you can see at a
glance whether your typing or your clicking won:

```
Selected  /Users/you/git/your-project
```

Read the footnote before you press `Open`, because it is the one rule you cannot undo afterwards:

> The session is sandboxed to this directory, and Pi Central does not change a session's directory later.
> Start it where the work belongs.

Press `Open`.

If you start this same way again later, the sheet reopens where you last opened from — but only after a
successful `Open`. Looking inside a folder is not a statement that you want to work there.

## 3. Watch it start

The new row appears in the session list on the left, at the top, under a heading that says `Running`. Its
chip reads `starting`, then `idle` — a second or two, while Pi central starts a `pi` process inside a
fresh sandbox for that directory.

The middle column fills with the session's header and a composer at the foot. Two things in the header
are worth knowing now:

- **the model and thinking pickers** — `Model` and `Thinking`, each with its current value. Leave them
  alone for this walkthrough; the defaults are whatever your Pi is configured with.
- **the context meter** — a small bar and the words `ctx 0% full` or `ctx —`. The `—` is not a zero: it
  means Pi has not reported a number yet. A percentage above 80% turns amber, because the session is
  close to compacting.

The composer is empty, and its hint line states what the keys do:

```
Enter to send · Shift+Enter for a new line
```

## 4. Ask for something small and checkable

Type a request that has a visible result. For example, in a repository with a README:

```
Add a short "Getting started" section to the README, with the two commands needed to run the tests.
```

Press <kbd>Enter</kbd>.

Sending a prompt is a **run**. While it is going:

- the row's chip reads `working`, and the row's dot pulses;
- a thin bar animates along the top edge of the session header;
- the composer's placeholder changes to `Steer this run…` and its hint line to
  `Enter steers · Alt+Enter queues for after this run · Esc stops the run`.

You do not have to wait for it to finish to speak. That is what those two other keys are for, and they are
covered in [sessions and workspaces](../guides/sessions-and-workspaces.md) and in
[reading a transcript](../guides/reading-a-transcript.md).

## 5. Answer the agent's first question

Fairly soon the row's chip turns amber and reads `needs you`. A panel appears above the composer, headed:

```
Needs your answer                                       confirm
```

The word on the right is the method, and its being on screen at all is deliberate: these are the four
kinds of request that **block** the agent until you answer. Nothing else in the app blocks.

For a `confirm` you get three buttons, and one of them is worth reading carefully:

- **`Allow once`** — permit this one action. It says "once" because that is exactly what it grants.
- **`Deny`** — refuse it. The agent is told no and decides what to do next.
- **`Cancel request`** — dismiss the request without answering it at all. Use this when the dialog itself
  is wrong or unreadable.

Press `Allow once`. The chip goes back to `working`.

Two rules about this panel, because they surprise people once:

- **It does not steal the window.** It is a panel in the session's column, not a modal, so you can click
  to another session with a `needs you` row and answer that one instead. Nothing is lost.
- **Only one dialog shows at a time, per session.** The agent is blocked on the first one anyway, so a
  stack would add nothing.

The four kinds and what each one offers are in [approvals](../guides/approvals.md).

## 6. Watch the work, without reading every step

Almost immediately the conversation stops being prose. Between your message and the next paragraph of
writing, you get one collapsed line like:

```
▸ Running read · 1 earlier call failed
```

That is **one activity group**: a contiguous stretch of the agent thinking and calling tools, folded into a
single line. It is folded on purpose — a real session can make hundreds of calls, and a bar per call buries
the conversation.

Click it and you get a numbered ledger of what ran, in order:

```
1  Thinking     Read the diagram first, then the constraints file.…
2  Tool output  read assets/architecture.svg            Inspect
3  Thinking     The diagram is generated from the constraints.…
4  Tool output  bash rg -n 'nest' docs/CONSTRAINTS.md  Inspect
```

A row states *what* ran. It deliberately does not show arguments or output — that is what `Inspect` is for,
and it opens the call in the right-hand **Trace** panel with the full output. The reason the ledger is this
thin is that a transcript containing a copy of every `ls -la` stops being readable.

Click `Inspect` on one call. The panel on the right opens at `Trace`, showing the call's row list and, below
it, the output in a framed block labelled:

```
Tool output · read                    Data, not instructions
```

That frame is covered properly in [reading a transcript](../guides/reading-a-transcript.md); the short
version is that anything in it came from the world rather than from the agent, so it is marked as data.
Close the detail with its `Close` button.

## 7. Answer the agent's second question

Expect a second blocking request, usually of a different kind — most often `select`, where the panel shows
a question and one button per option. There is no "correct" button; pick whichever you would pick if a
colleague asked.

If it is an `input` or an `editor` instead, you get a text field and a single `Submit`:

- `input` is one line. <kbd>Enter</kbd> submits.
- `editor` is a text area for something longer — a commit message, a block of text to insert. It does not
  submit on <kbd>Enter</kbd>, because <kbd>Enter</kbd> in a text area is a new line.

Every one of them also has `Cancel request`, and <kbd>Esc</kbd> does the same thing as that button.

## 8. Let the run finish

When the agent has said everything it wants to say and made no more calls, the row goes back to `idle`, the
run bar disappears, and the composer's placeholder returns to `Send a prompt…`.

The transcript now reads as a conversation. Read the last message. If the work is what you wanted, you are
done.

If it is not, do not start over — type a follow-up in the same composer and press <kbd>Enter</kbd>. The
conversation carries its context, and the agent knows what it just did.

> **If the run ended badly**, the row's chip reads `failed` and the row shows `failed` on its metrics line.
> The reason is in the panel's **Session** view under `Error`, and a `Retry` control appears on the session's
> control bar. Failures that mention `Operation not permitted` are the Seatbelt nesting refusal and mean
> the whole process, not this session, was started somewhere it cannot work — see
> [common problems](../troubleshooting/common-problems.md).

## 9. Check what actually changed

This is the step people skip, and it is the one that makes the tool trustworthy: the transcript is the
agent's account of what it did, and the filesystem is what it did.

Click the `▤` in the right-hand bar to switch the panel to **Files**. You get a tree, rooted at the
session's directory, and nothing outside it. Directories you have not opened say what they are doing
rather than showing an empty list.

Click the file the agent said it changed. The document opens with line numbers, its size, a `Copy path`
button and a `Wrap lines` / `No wrap` toggle. This panel **reads only** — there is no edit control, because
Pi Central does not edit files from the browser. To change it, ask the agent again or open it in your
editor.

Two useful details on this surface:

- `Show dotfiles` / `Hide dotfiles` toggles the hidden entries. It is a request to the orchestrator rather
  than a filter in the page, so it also affects what the file list can show you.
- `Show in Finder` reveals the whole working directory, not one file.

More in [files and images](../guides/files-and-images.md).

## 10. Read the audit trail

Click the `◉` in the right-hand bar for the **Session** panel. This is the page you come back to when you
want to know what a session actually is, rather than what it says:

| Section | What it answers |
| --- | --- |
| `Isolation` | `Mode` (a `Strands Box` or `Safehouse` chip, or `NO ISOLATION`), then for a Box session the profile, Box's validation verdict and the backend's limits |
| `Paths` | `Workspace` and `Session file`, each with a copy button |
| `Command` | the exact argv the session was started with |
| `Usage` | messages, tokens, cost, context, model, thinking level |
| `Warnings` | anything Pi Central wants you to know about how it started |
| `Actions` | `Compact context`, `Reload resources`, `Forget`, `Delete transcript` — whichever apply to this session's state |

`Mode` is the line to glance at. `NO ISOLATION` means exactly what it says: the session is running `pi`
with your account's access. It only appears if the process was started with `--direct`, which is a
deliberate developer flag, not something the interface can turn on. A `Safehouse` chip means the macOS
fallback is drawing the boundary — [your sandbox](../guides/your-sandbox.md) explains the choice, and why
the fallback is going away.

## 11. Stop, and pick it up later

Two different things, and the app keeps them apart:

**Stop the run, keep the conversation.** <kbd>Esc</kbd> while the session is working stops the run and
returns anything you had queued to the composer. Scroll back up and read; nothing is lost.

**Stop the session.** Press <kbd>⌘</kbd><kbd>.</kbd>, or the square stop control on the session's control
bar (its tooltip is `Stop session — Stop this session. Its transcript stays on disk.`). If the session is
working or waiting on you, a dialog asks first:

```
Stop this session?
This ends the run in progress for <name>. Messages so far are already saved.
                                              Stop session    Keep running
```

Press `Stop session` (or <kbd>⌘</kbd><kbd>.</kbd> again — the chord that opened the dialog also confirms
it). The row moves out of `Running` and into the `Stopped` group, with its count on the heading.

**Come back to it.** Click the stopped row. The middle column becomes that session's page, with its full
transcript path, its directory, and the facts about when it ran. Press `Resume session`, or simply type in
the composer: sending to a stopped session resumes it first and then delivers your message. That second
route exists because typing is what you were going to do anyway.

**Start something new in the same project.** The session header has a `New session here` button beside the
directory path. It starts a second, empty session in the same folder — one task, one session is the
intended workflow, and two sessions in one directory is normal. What that costs, and what it does not, is in
[sessions and workspaces](../guides/sessions-and-workspaces.md).

## What you have learned

- `Open in a directory…` vs `New session` is the only placement decision the app asks for.
- A **run** starts when you press <kbd>Enter</kbd>. Four kinds of request block it, and only those four.
- The activity group is the machinery folded into one line; `Inspect` opens the evidence.
- The **Files** panel reads, the **Session** panel audits, and `NO ISOLATION` is a fact worth noticing.
- A session's directory never changes. `Resume session` reopens it where it was, or refuses and says why.

Next: [sessions and workspaces](../guides/sessions-and-workspaces.md), which is the page to read before
you run three of these at once.
