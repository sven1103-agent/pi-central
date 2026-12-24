---
reader: >-
  someone who has run one session and now wants two, or who wants to know where a session's files
  actually live before trusting it with real work.
type: >-
  How-to guide (problem-oriented).
rests-on: >-
  `packages/orchestrator/src/config.ts` (`workspaceRoot`, `scratchDirFor`, `isScratch`,
  `checkWorkspaceRoot` and the paths a workspace root may not live under),
  `packages/orchestrator/src/supervisor.ts` (`start` creating the scratch directory, `resume`,
  `restoreOpenSessions`, `#rememberOpenSessions`), `packages/orchestrator/src/open-sessions.ts`
  (where the open-session set is stored), `packages/orchestrator/src/registry.ts` (`scratch:
  isScratch(...)`), `packages/orchestrator/src/resume.ts` (`checkResumable`, the
  missing-vs-unreadable distinction), `packages/ui/src/components/SessionRail.tsx` (the two start
  actions, `New session here`, the group headings, forget),
  `packages/ui/src/components/OpenDirectorySheet.tsx` (`Open`, the footnote, the self-hosting
  warning), `packages/ui/src/roster.ts` (`ROSTER_PREFS_KEY`, `forgotten`, "a session is a
  session"), `packages/ui/src/store.ts` (`stateLabel`, `forget`, `pendingPrompt`),
  `packages/ui/src/shortcuts.ts` (`session.start`, `session.openDirectory`, `session.forget`,
  `session.delete`, `session.next`, `session.previous`),
  `packages/ui/src/components/StoppedSession.tsx`, `packages/ui/src/format.ts` (`nameLabel`,
  `whereLine`), `packages/ui/DESIGN.md` §5.1 and §10.
---
# Sessions and workspaces: scratch, a project folder, and what survives

*Pick the section for the situation you are in.*

You have two decisions to make when you start a session, and only two: **where it works**, and **how many
of them you want**. Everything else — the model, the thinking level, whether it has a browser — has a
default you can override from the session itself once it exists.

## Start a session that belongs to nowhere in particular

Press `New session` — the wide green button at the top of the session list — or <kbd>⌘</kbd><kbd>N</kbd>.

That session gets a directory Pi Central creates and owns for it:

```
~/.local/share/pi-central/workspaces/<session handle>
```

`<session handle>` is the session's short internal name, `s1`, `s2`, `s3`, and so on. The directory is
created before the session starts, so the sandbox has something real to grant access to.

This is a **scratch workspace**, and the session's row says so: a `scratch` chip next to its name, and the
second line of the row reads `scratch · s1` rather than a path. That is not a nickname — it is the honest
description. There is no project there. Anything the agent writes lives in that directory and nowhere else.

Use it for the tasks that have no home: drafting, summarising a file you paste in, working out what a
command does, a scratch script you will throw away.

### Where that path comes from, and why not `/tmp`

`~/.local/share/pi-central/workspaces` is the default. Two things about it are deliberate, and both matter
if you ever move it:

- **It is one directory per session.** Two scratch sessions never share a workspace, so their sandboxes
  never overlap.
- **It is not in `/tmp`, `$HOME` itself, or `~/.pi`.** Each of those is granted to every session by the
  Safehouse base profile, so a workspace there would be reachable by every other session and its "isolation"
  would be a fiction. If you set the root somewhere forbidden, starting a scratch session is refused with a
  reason rather than silently landing there.

The one supported way to move it is the `PI_CENTRAL_WORKSPACE` environment variable, read when the process
starts. See [command line](../reference/command-line.md).

## Start a session in a project folder

Press `Open in a directory…` — the quieter button under `New session` — or <kbd>⌘</kbd><kbd>⇧</kbd><kbd>O</kbd>.

Choose a folder, then press `Open`. The session's boundary is composed for **that directory**: it can read
and write inside it, and it is denied the things a session is always denied — your SSH keys, your git
configuration, your cloud credentials, Pi's own transcripts from other sessions. Under Safehouse that deny list is
composed per session; under Strands Box it lives in your profile's `[filesystem]` list, which Box checks in that
same folder before the session starts. The full list is the engineering record's business, not this page's; see
[`docs/SANDBOX.md`](../../../docs/SANDBOX.md) and [`docs/POLICY.md`](../../../docs/POLICY.md), and for the reader's
view, [your sandbox](your-sandbox.md).

Three rules about that directory, and all three are load-bearing:

1. **It is chosen once.** Pi Central does not move a session between directories, ever. Whatever you pick
   is where that conversation lives.
2. **`~` is expanded for you.** Typing `~/git/project` works; the sheet shows you the absolute path it will
   open, just above the button.
3. **The folder is the sandbox, not a suggestion.** Starting a session in the wrong place is the one mistake
   you cannot correct in place — the fix is a new session, in the right directory, and
   `New session here` on the old one's header will do it in one click.

If you point a session at a checkout of Pi Central itself, the sheet warns you before you commit. That
warning is advisory, and it exists because of a real class of confusion documented in
[`docs/DOGFOODING.md`](../../../docs/DOGFOODING.md).

## Run several at once

This is what the product is for, so it is worth being concrete about what actually happens.

Press `New session` again. You now have two rows, both under `Running`, both sandboxed separately, and they
cannot see each other's files. Click between them: the middle column swaps, instantly, and each keeps its
own draft.

Now start a third in the same project folder as the first — click that session's header, then
`New session here` beside the directory path. What you get is:

- a **new, empty conversation** in the same directory, with the same sandbox shape;
- **not a fork**. The two sessions share files but not context: neither knows what the other has said or
  done. If you want a copy of a conversation, this button is the wrong button, and there is no right one yet.

Two sessions writing the same file at the same time will lose one of the writes. Pi Central does not
serialise them and does not warn you. If two tasks will touch the same file, run them one after the other.

### Which session is which

The session list is not one list. It is five sections, in this order, and the order is the point:

| Section | What is in it | Can you fold it? |
| --- | --- | --- |
| `Needs you` | a session blocked on an approval, or one that failed | no |
| `Failed` | a session whose process died | no |
| `Running` | a session that is working or starting | no |
| `Idle` | a session with a process, waiting for you to type | yes |
| `Stopped` | a session with no process — its transcript is a file | yes |

`Needs you`, `Failed` and `Running` cannot be folded at any setting, and that is a rule rather than an
oversight: a session blocked on a dialog cannot make progress without you, and a session that is spending
money must never be hideable by a layout preference.

Each row carries its state as a chip — `idle`, `working`, `needs you`, `stopped`, `failed` — plus, on the
third line, the information that can change what you do next: context pressure, `+N queued` work, and the
failure reason on a failed row. If a session has a dialog waiting, that line is replaced by the ask itself, so
you can read the question from the list.

Moving between rows without the mouse:

- <kbd>⌥</kbd><kbd>↓</kbd> and <kbd>⌥</kbd><kbd>↑</kbd> walk the rows **in the order shown**, and wrap
  around. They honour the filter and the folding, because "next" has to mean the next row you can see.
- The filter field above the list narrows rows by name, directory and first message. An empty result says
  `No sessions match "…"` rather than showing a blank list.

### Speaking to the right session

Focus is local. Clicking a row changes which session the window is looking at; it is not a protocol event
and it never restarts anything. Your unsent text in the other session stays where you left it — drafts are
kept per session for as long as the page is open.

If you send to a row that is **stopped**, Pi Central resumes it first and delivers your message when the
process is up. You will see the row move into `Running`, the handle changes (`s4` after a restart is a
different process than the `s4` you had before), and the conversation continues. The message is parked
against the transcript's file, not against the old handle, which is what makes that work.

## What survives what

This is the part worth knowing before you rely on it.

| Event | What happens | What you lose |
| --- | --- | --- |
| You close the browser tab | the process keeps running, sessions keep running | nothing: reopen the URL |
| You press <kbd>Ctrl</kbd><kbd>C</kbd> in the terminal | every session is stopped, the process exits | nothing on disk; the open set is remembered and reopened on the next start |
| You stop one session | that process ends, its transcript stays | the ability to continue without a resume; a resumed session is the same conversation |
| You quit the desktop app and choose "Keep sessions running" | the window closes, the process survives | nothing |
| You restart the machine | nothing is running; every session is a file on disk | no transcript, but no live process either |
| You delete a session's transcript | the file is removed from disk, and its subagent records with it | **everything.** This cannot be undone |

Two consequences that surprise people:

- **The session list survives a restart; the processes do not.** What you get on the next start is the same
  set of rows, each reopened in its recorded directory and mode. If one cannot be reopened — a volume not
  mounted, a worktree not yet recreated — the entry is *kept* and the reason is printed once at startup, so
  you can fix the cause and try again rather than losing the row. A remembered session from another
  installation's session history (after switching backend or profile) is *forgotten* instead, because this
  installation can never open it.
- **A session with no messages yet is still a session.** If you start one and stop it before prompting, there
  is no transcript file to resume. It resumes as a fresh conversation in the same directory rather than
  failing with a "no such session" error.

## Forget a session without deleting it

Press <kbd>⌘</kbd><kbd>F</kbd>, or the `⋯` on the row and then `Forget`, or `Forget` on the stopped session's
page.

The row disappears from the list. **The transcript is not deleted**, and it is still in
[History](history.md). There is no confirmation dialog for this, deliberately: the action is reversible —
History still finds the file, and sending to it puts the row back — and a dialog around a reversible action
trains you to dismiss dialogs.

Two constraints:

- `Forget` is only offered on a row that is **not running**. Hiding live work would mean a session that is
  spending money and that you cannot stop.
- A running session un-forgets itself on its next broadcast. The list is a view; it is not allowed to lie
  about what is alive.

<kbd>⌘</kbd><kbd>F</kbd> was claimed deliberately: `⌘F` is find-in-page in most apps, and this one has never
had a find. The way to find a session is the filter field above the list.

## Delete a transcript, which is the one irreversible thing

Press <kbd>⌘</kbd><kbd>⌫</kbd> on a focused session, or `Delete transcript` on its control bar or its
stopped page, or tick rows in [History](history.md) and use the bulk delete there.

You get one dialog, whatever route you took:

```
Delete this session?
<name>
/Users/you/git/your-project
Its transcript file will be removed from disk. This cannot be undone — Pi Central keeps no
copy, and the session will not appear in History again.
                                                    Delete transcript    Keep it
```

`⌘⌫` is suppressed while you are typing in a text field, because in a textarea on macOS that chord deletes
to the start of the line. That is the only binding in the app with that exemption, and it is why the
shortcut does not fire mid-sentence.

Two refusals you may meet:

- **The session is running.** Deletion is refused, in the app's words, until you stop it — deleting a file a
  process is actively writing to is not something the orchestrator will do.
- **The session's transcript is outside the configured session store.** Refused, because deletion is the one
  operation where a path from a client is checked against the store's real location before anything is
  removed.

Deleting a session does **not** delete a scratch workspace's directory. The directory was the session's
sandbox grant; nothing in the app removes it for you. If you want the disk back, delete it yourself.

## Read a stopped session's page

Clicking a row with no process does not dead-end. You get that session's own page:

- the label, from the same rule the row used, so it cannot name a different session than the row you clicked;
- the **full transcript path**, because a label can repeat and the path is the identity;
- the directory, when it ran, how many messages, how big the file is;
- `Resume session`, `Forget`, and `Delete transcript`;
- either a note that its transcript is on disk and resuming continues the same conversation, or — when the
  recorded directory cannot be entered — the refusal, with the path and what to do.

That last case is the one to know. Pi would exit on a missing directory rather than prompt, so Pi Central
checks before spawning and refuses in words:

> The directory this session worked in no longer exists: `/Volumes/archive/web-docs`
>
> Restore it, or start a new session in the directory you want to work in. Pi Central does not move a
> session between directories.

If the directory exists but this process may not read it, the heading and the sentence change accordingly —
`This session's directory cannot be read`, and a sentence naming the likely cause — because "gone" and
"unreadable" need different fixes and one of them is often fixable right now. `History` shows the same
distinction as a chip on the row: `directory is gone` or `directory unreadable`.

## Settings that affect this page

All in **Settings** (<kbd>⌘</kbd><kbd>,</kbd>), under `Session list`. Each has a `Reset to defaults`:

- **Width** — the list's width. Drag the gutter for the same effect.
- **Compact rows where nothing needs doing** — keeps the state edge, the name and the chips, and drops the
  metrics line where it says nothing. Anything that needs a decision is still shown.
- **Show the session list** — untick it and the list becomes summoned rather than docked. The `☰` in the
  left bar is both the way to hide it and the way to bring it back; below 1024px of window the list is a
  drawer whatever this says.
- **Zen mode (reading focus)** — folds the window's own chrome and leaves the conversation. The session's
  details become a tab on the conversation's edge: hover to peek, click to pin, <kbd>Esc</kbd> to unpin.
  <kbd>⌥</kbd><kbd>⇧</kbd><kbd>Z</kbd> or <kbd>⌘</kbd><kbd>⇧</kbd><kbd>.</kbd> toggles it.
- **Fold small groups** — `Idle` and `Stopped` only. A folded group opens itself once when a session arrives
  in it, so a session finishing is still visible without expanding anything.

Nothing here can hide a session that needs you. That is not a preference, it is the rule the whole rail is
built around.

## The short version

- `New session` (<kbd>⌘</kbd><kbd>N</kbd>) → a scratch workspace you never have to think about.
- `Open in a directory…` (<kbd>⌘</kbd><kbd>⇧</kbd><kbd>O</kbd>) → a session sandboxed to a project, chosen once.
- Several sessions is normal; several in one directory are independent conversations over shared files.
- `Forget` (<kbd>⌘</kbd><kbd>F</kbd>) hides a row and keeps the file. `Delete transcript` (<kbd>⌘</kbd><kbd>⌫</kbd>)
  removes the file and cannot be undone.
- Sessions come back after a restart. Processes do not. A directory that is gone cannot be resumed, and the
  app says so rather than failing obscurely.

Next: [approvals](approvals.md) for the four requests that block a session, and
[reading a transcript](reading-a-transcript.md) for what the conversation and its folded machinery mean.
