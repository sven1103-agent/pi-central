---
reader: >-
  someone who wants to look at a file the agent mentioned, or who wants to show the agent an image
  rather than describe it.
type: >-
  How-to guide (problem-oriented).
rests-on: >-
  `packages/ui/src/files.ts` (the state machine, `TREE_REREAD_MS`, the closed set of refusal
  reasons, `showsHidden`, `showsWrapped`), `packages/ui/src/components/FilesPanel.tsx`,
  `FileTree.tsx`, `FilePane.tsx`, `FileErrorNote.tsx`, `components/ImageViewer.tsx`,
  `packages/orchestrator/src/files.ts` (`MAX_FILE_BYTES` 256 KiB, `resolveWithin`, the refusal
  reasons), `packages/orchestrator/src/os-actions.ts` (reveal in Finder),
  `packages/ui/src/attachments.ts` (`MAX_ATTACHMENTS` 4, `MAX_ATTACHMENT_BYTES` 3 MiB,
  `MAX_TOTAL_ENCODED_BYTES` 6 MiB, `ATTACHMENT_TYPES`),
  `packages/orchestrator/src/prompt-images.ts`, `packages/ui/src/components/Composer.tsx` (paste
  and drop), `packages/ui/src/components/AttachmentRail.tsx`, ADR-0007, ADR-0014.
---
# Files and images: reading a session's directory, and putting a picture in a prompt

## Sections this page must have, and what each must answer

### 1. Open the file panel

Questions to answer:

- Where is it? (Right-hand bar, `▤`, or the panel's own `Files` tab. The bar offers modes only on the Sessions
  page with a session focused. Verify: `App.tsx` right-bar gating, `panel.ts#PANEL_MODES`.)
- What width does it open at, and does it move itself later? (`Files` widens the panel to 720px **once**, and
  only while the reader has never dragged it. Verify: `DESIGN.md` §12 "Files widens the panel once"; check
  `App.tsx`/`panel.ts` for the constant.)
- What does a narrow panel do? (Below 560px of panel width, a container query: the document takes the whole
  panel and a `‹ Files` row returns to the tree. Verify: `FilesPanel.tsx` header, `styles.css`.)

### 2. The tree

Questions to answer:

- What is the root, and can it be anything else? (The session's working directory. Escaping it is refused.
  Verify: `orchestrator/src/files.ts#resolveWithin`, ADR-0007.)
- What are the three states a directory can be in, and why are they distinct? (`Not loaded yet.`, `Reading…`,
  a real empty answer, and a refusal — "an empty list where the truth is 'it failed'" is the defect this
  prevents. Verify: `FileTree.tsx` branches, `files.ts` header.)
- When does a listing go stale, and what re-reads it? (`TREE_REREAD_MS` — five seconds — because the tree once
  had no expiry and a file the agent created mid-session never appeared. Verify: `files.ts#TREE_REREAD_MS`
  comment.)
- What does `Show dotfiles` / `Hide dotfiles` actually do? (A server-side filter, not a client filter, because
  the orchestrator caps a listing — so toggling it is a request. Verify: `FileTree.tsx`, `App.tsx`
  `includeHidden`.)
- What are the two header buttons and their labels? (`Show in Finder`, with the accessible name
  `Reveal the working directory in Finder`; and the dotfile toggle. Verify: `FileTree.tsx`.)

### 3. Open a file

Questions to answer:

- What do you get for a text file? (Line numbers, size, `Copy path`, `Wrap lines` / `No wrap`, and a close
  control. Verify: `FilePane.tsx`.)
- Why is there no editing? (ADR-0007's scope; `FilePane.tsx` header says Save/Revert would go here, and they are
  not built. State the absence plainly.)
- Why `Copy path` rather than an `@` reference? (Pi's `@path` is an **argv** feature and Pi exits if it is used in
  RPC mode, so there is no `@` to delegate to; copying the relative path is the honest substitute because the
  agent already has a `read` tool. Verify: `FilePane.tsx` header, `DESIGN.md` §12.)
- What do the wrap controls say, and why is the label the action rather than the state? (`Wrap lines` when not
  wrapped, `No wrap` when wrapped. Verify: `FilePane.tsx`.)
- What happens for an image file? (`ImageViewer` renders it instead of text. Verify: `FilePane.tsx` import and
  branch.)

### 4. The refusals, one by one

Questions to answer — each needs its exact label from `FileErrorNote.tsx#reasonLabel`:

| Situation | Label the reader sees |
| --- | --- |
| path outside the session's directory | `Outside the working directory` |
| absolute path where a relative one is required | `Not a relative path` |
| NUL byte or otherwise unusable | `Not a usable path` |
| above the size limit | `Too large to read` |
| not decodable as text | `Not a text file` |
| permission denied | `Permission denied` |
| absent | `Not found` |
| not a directory | `Not a directory` |
| a directory where a file was expected | `That is a directory` |
| reveal attempted off macOS | `Cannot show in Finder here` |

Also answer: what is the size limit, and is a large file clipped or refused? (256 KiB, **refused rather than
truncated** — verify `MAX_FILE_BYTES` and the comment at the `too-large` branch in
`orchestrator/src/files.ts`.) And: what is the long explanation? (The orchestrator's own message, quoted
verbatim below the label.)

### 5. Put an image in a prompt

Questions to answer:

- How do you attach one? (Paste it into the composer, or drop it on the composer — the whole composer, not just
  the field, because a drop aimed at the padding would otherwise navigate the page away and lose the draft.
  Verify: `Composer.tsx#onPaste`, `#onDragOver`.)
- What is accepted? (`image/png`, `image/jpeg`, `image/gif`, `image/webp`. Verify: `ATTACHMENT_TYPES`.)
- What are the limits, and what happens at each? (Four per prompt; 3 MiB decoded per image; 6 MiB of base64 in
  total. The fourth-over, the oversize image and the over-budget paste are each a sentence, not a silent drop.
  Verify: `attachments.ts` constants and `refuseAttachment`; the total exists because four maximal images would
  blow the 8 MB frame limit and the socket would close with no reply.)
- What does the attachment strip show? (`N images attached`, one chip per image with its label — a filename for a
  drop, `pasted image` for a paste — and a remove button per chip. Verify: `AttachmentRail.tsx`.)
- Can you send an image with no text? (Yes: `canSend` treats an image alone as a complete prompt. Verify:
  `attachments.ts#canSend`, `Composer.tsx#submit`.)
- When are attachments cleared? (On send, on abort, and on a session switch — they are per session, because
  leaking one into another session would send content to the wrong agent in the wrong directory. Verify:
  `attachments.ts` header, `App.tsx` `clearAttachments` call sites.)
- **State the limit plainly:** attachments are held in memory as base64 and are never written to storage. A
  page reload loses them, and that is why a stale-page reload is withheld while a draft or an attachment exists.
  Verify: `attachments.ts` header, `update-check.ts#isReloadBlocked`.)

### 6. Images inside a conversation

Questions to answer:

- How is an image the agent read shown? (Inline where it belongs in the conversation, not as a text note.
  Verify: `TranscriptImage.tsx`, `ToolTrace.tsx` for images a tool returned.)
- Is it clickable? What does the viewer show? (Verify: `ImageViewer.tsx`.)
- Is there a cap on how many stay decoded? (`MAX_LIVE_IMAGES` 24, LRU, invisible eviction. Verify: `images.ts`.)

### 7. Paths, and where they appear

Questions to answer:

- Where can you copy a path from? (`Copy path` on the open document; `Copy` beside `Workspace` and `Session file`
  in the `Session` panel; `Copy` in the resume refusal dialog. Verify: `CopyButton.tsx` usage,
  `Inspector.tsx`, `History.tsx`.)
- What is the difference between the workspace path and the session file? (The directory the session works in,
  versus Pi's `.jsonl` transcript under the sessions root. Verify: `Inspector.tsx` `Paths` block.)
- Why does a scratch session show `scratch · s1` rather than its path? (The path is an implementation detail and
  hiding it keeps the rail scannable; the full path is in the panel. Verify: `format.ts#whereLine`.)

## Source notes

- The refusal labels are a closed set on purpose. If `FileErrorNote.tsx#reasonLabel` gains a case, this page gains
  a row.
- Do not promise an editor. The panel is read-only and `FilePane.tsx` says so.
- The size and count limits are duplicated between the UI's pre-check and the orchestrator's authority, and a
  test asserts the two agree (`packages/ui/test/attachments.test.mjs`). Quote the numbers, not one side.
