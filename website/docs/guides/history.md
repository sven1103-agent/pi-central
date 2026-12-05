---
reader: >-
  someone who needs to find a past conversation, reopen it, or clear out the ones they are done
  with.
type: >-
  How-to guide (problem-oriented).
rests-on: >-
  `packages/ui/src/components/History.tsx` (the action bar, the rows, `ResumeRefusal`, the two
  pagers, bulk selection), `packages/ui/src/history-view.ts` (`HISTORY_SORT_LABELS`,
  `HISTORY_PAGE_SIZE` 25, `pageOf`, `pruneSelection`, `togglePageSelected`),
  `packages/ui/src/store.ts` (`searchHistory` — name/cwd/first message scoring),
  `packages/orchestrator/src/registry.ts` (`discover`, the scratch flag, the cwd classification),
  `packages/orchestrator/src/resume.ts` (`checkResumable`, `inspectDirectory`,
  `classifyStatFailure`), `packages/protocol/src/envelopes.ts` (`HistoricalSession`),
  `packages/ui/src/format.ts` (`nameLabel`, `formatAge`, `formatBytes`),
  `packages/ui/src/shortcuts.ts` (`page.history`).
---
# History: finding a conversation you have already had

## Sections this page must have, and what each must answer

### 1. What History is, and what it is not

Questions to answer:

- Where does it come from? (Pi's own session store, the path the process printed at startup as `sessions root`
  and Settings shows as `Sessions`; Pi Central keeps no second copy. Verify: `registry.ts#discover`,
  `Settings.tsx` `Sessions` fact.)
- What is the difference from the session list? (The list is sessions *you are working with*, including ones with
  no live process; History is *every transcript on disk*, including ones you never opened in this browser.
  Verify: `roster.ts` header.)
- Where is it in the window? (`↺` in the left bar, or <kbd>⌘</kbd><kbd>2</kbd>. It is a full-width page: the
  session list and the context bar are not shown beside it, because they describe a live session and this page is
  about the archive. Verify: `App.tsx` `tab === "history"` branch, `DESIGN.md` §1.)

### 2. Find one

Questions to answer:

- What does the search match, and how is it ranked? (Name, then directory, then first message — weighted, with
  recency as the tiebreak. Verify: `store.ts#searchHistory`.)
- Is it a regular expression? (No — plain, case-insensitive substring over name, directory and first message.
  `DESIGN.md` §10 quotes an empty-result sentence mentioning a `regex`; the code's sentence is
  `No sessions match “<query>”.` — plain, no regex. Write what the app does.)
- What are the sort options, exactly? (`Newest first`, `Oldest first`, `Largest first`, `Name A–Z`. Verify:
  `HISTORY_SORT_LABELS`.)
- What is the page size, and where are the two pagers? (25 rows; one above the list and one below, sharing one
  page state, stating the range and total — `26–50 of 500` — rather than the page number. Verify:
  `HISTORY_PAGE_SIZE`, `HistoryPager`.)
- What does the count line say? (`885 sessions`, plus `· N matches` when a filter applies, plus `N selected ·`
  when a selection exists. Verify: `History.tsx` count span.)
- What resets the page? (Typing in the search box, and changing the sort. Verify: `History.tsx`.)

### 3. Read a row

Questions to answer:

- What is each row's label? (Pi's own session name if it has one, otherwise the first prompt in quotes,
  otherwise the handle; a scratch session with neither reads `Scratch session`. Verify: `format.ts#nameLabel`,
  `titleFromPrompt`.)
- What does the `scratch` chip mean here? (The session lived in the app-owned workspace root. Verify:
  `registry.ts` `scratch: isScratch(...)`.)
- What do the two directory chips mean, and why are they different? (`directory is gone` for a path that is not
  there; `directory unreadable` for a path that exists but this process may not read — `EPERM`/`EACCES`. Verify:
  `History.tsx` chip block, `envelopes.ts#cwdMissing`, `resume.ts#classifyStatFailure`.)
- What are the three facts on the right? (Age, message count, file size. Verify: `formatAge`, `formatBytes`.)

### 4. Reopen one

Questions to answer:

- What happens when you click a row with a live directory? (It resumes — or focuses the already-running session
  for that file. Verify: `App.tsx#onResume` for History.)
- What happens when the directory is gone? (Nothing spawns. A dialog says `This session's directory is gone`,
  names the path, and says `Restore it, or start a new session in the directory you want to work in. Pi Central
  does not move a session between directories.`, with `Close` and a copy button. Verify: `ResumeRefusal`.)
- What about an unreadable directory? (`This session's directory cannot be read`, a different sentence naming the
  likely causes, and the OS code when there is one. Verify: `ResumeRefusal`.)
- Why is it refused rather than attempted? (Pi exits 1 on a missing cwd in RPC mode rather than prompting, so
  spawning would produce a second, less informative failure. Verify: `resume.ts` header, C2.)
- Is there a "continue in a different directory" action? (No, and the dialog says so in as many words. Verify:
  ADR-0008, `ResumeRefusal`.)

### 5. Delete, one or many

Questions to answer:

- Why is deletion only a bulk action here? (There is no per-row delete: every path goes through a selection and
  one confirmation, so the dialog can state a count. Verify: `History.tsx` `onDeleteMany` doc comment.)
- What is the exact control sequence? (`Delete` is always present and disabled until something is selected; then
  `Delete N`; `Select this page` is the header checkbox, with the accessible name
  `Select all N sessions on this page`; `Clear` drops the selection. Verify: `History.tsx` toolbar.)
- Why can "select all" only reach this page? (A selection must not include rows the reader has never seen. Verify:
  `history-view.ts#togglePageSelected`, `History.tsx` comment.)
- What does the confirmation say for a bulk delete? (`Delete N sessions?`, `Their transcript files will be
  removed from disk`, then `Delete N transcripts` / `Keep it`. Verify: `ConfirmDelete.tsx` with `count`.)
- **What is deleted, exactly?** The `.jsonl` transcript, and its sibling sidecar **directory** of the same stem
  that holds subagent records. Verify: `orchestrator/src/delete-session.ts` header and `deleteSessionFile`.
- What is refused? (A path outside the session store, a non-`.jsonl` file, a directory, and a session whose
  process is still running. Verify: `delete-session.ts` refusal list, `App.tsx#requestDeleteFocused`.)

### 6. When History will not load

Questions to answer:

- What does an empty store say? (Verified: heading `No sessions in this history yet`, then
  `History comes from <sessions root>.` when the orchestrator reported a root, then
  `A session appears here after its first message.`)
- What does an empty search say? (Verified: heading `No sessions match “<query>”.` and one button,
  `Clear search`.)
- What happens when discovery itself fails? (**Verified gap:** `DESIGN.md` §10 claims the page shows
  `History is unavailable` + `discovery failed: …` + `Try again`. No such strings exist in
  `packages/ui/src`. A discovery failure reaches the general error strip, whose `Dismiss` button is the
  only control. Say what the app actually does, and list the design-doc claim in the manual's report as a
  contradiction rather than repeating it.)
- Does History show a session that was started but never prompted? (No — there is no transcript until the first
  message. Verify: `supervisor.ts#resume` comment "NO TRANSCRIPT YET means 'start fresh'".)

### 7. Settings that affect it

Questions to answer:

- Which preferences touch this page? (Verify — most panel preferences are Sessions-page only; the reading
  preferences affect transcript text, not this list. Check `Settings.tsx` sections and `prefs-store.ts` keys.)
- Where do preferences live, and does that matter here? (The installation's store, not `localStorage` per origin —
  verify `prefs-store.ts` header, and `Settings.tsx` `Preferences` fact wording.)

## Source notes

- `DESIGN.md` §10 is a design document, and two of its strings have already gone stale once. Quote the component,
  cite the design doc only as the intent.
- The `cwdExists` boolean cannot be read alone: `cwdMissing` is what distinguishes gone from unreadable, and an
  older orchestrator omits it. Say what the app does in each case.
- Do not describe History as searchable *by content of the transcript*. It searches the name, the directory and
  the first message. If the placeholder text says otherwise, quote the placeholder and then say what it matches.
