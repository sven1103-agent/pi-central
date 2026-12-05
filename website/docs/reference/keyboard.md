---
reader: >-
  someone who wants to drive the app without the mouse, or who pressed a key and got a result they
  did not expect.
type: >-
  Reference (information-oriented).
rests-on: >-
  `packages/ui/src/shortcuts.ts` — `SHORTCUTS` is the only list, `SHORTCUT_GROUPS` is the sheet's
  order, `displayChord` decides the notation, `resolveShortcut` decides precedence, `nextRowKey`
  decides what "next" means, `isEditableTarget` decides what a text field keeps.
  `packages/ui/src/components/ShortcutSheet.tsx` renders the same array.
---
# Keyboard shortcuts

*Complete and neutral.*

The app's own list is <kbd>⌘</kbd><kbd>K</kbd>, or the `?` at the foot of the left bar. It is generated from the
same registry as the bindings, so it cannot document a key that does not exist.

## Notation

- macOS prints the symbols its menus use, run together: `⌘⇧O`.
- Everywhere else spells them out with `+`: `Ctrl+Shift+O`.
- Which one you see is decided from the event's own modifiers rather than from the platform, so a Mac is not
  punished for a browser that reports Ctrl.

## Sessions

| Keys | Action | Note |
| --- | --- | --- |
| <kbd>⌘</kbd><kbd>N</kbd> | `New session` | A scratch workspace, with no directory to choose. |
| <kbd>⌘</kbd><kbd>⇧</kbd><kbd>O</kbd> | `Open a directory…` | Opens the directory sheet. |
| <kbd>⌘</kbd><kbd>.</kbd> | `Stop the focused session` | Asks first. Press the same keys again in the dialog to stop it. |
| <kbd>⌘</kbd><kbd>F</kbd> | `Forget the focused session` | Removes the row from the list. The transcript is kept, and History still finds it. |
| <kbd>⌘</kbd><kbd>⌫</kbd> | `Delete the focused session's transcript` | Asks first, and only when nothing is running: press again in the dialog to delete. |
| <kbd>⌥</kbd><kbd>↓</kbd> | `Next session in the list` | Walks the rows in the order they are shown, and wraps. |
| <kbd>⌥</kbd><kbd>↑</kbd> | `Previous session in the list` | In the session list. |

`⌘F` is claimed deliberately: it is find-in-page elsewhere, and this app has never had a find. The rail's own filter
field is how you find a session.

`⌘⌫` is **suppressed inside a text field**, where on macOS it deletes from the caret to the start of the line. It is
the only binding with that exemption, and it exists so a keystroke meaning "delete a few words" cannot mean "delete a
file" while you are mid-sentence.

`⌥↑` and `⌥↓` are handled by the session list rather than by the shell, because the list is the only thing that knows
the order the rows are shown in — including the filter and the folded sections.

## Pages

| Keys | Action | Note |
| --- | --- | --- |
| <kbd>⌘</kbd><kbd>1</kbd> | `Sessions` | |
| <kbd>⌘</kbd><kbd>2</kbd> | `History` | |
| <kbd>⌘</kbd><kbd>,</kbd> | `Settings` | |
| <kbd>⌥</kbd><kbd>⇧</kbd><kbd>Z</kbd> or <kbd>⌘</kbd><kbd>⇧</kbd><kbd>.</kbd> | `Zen mode` | Gives the conversation the window, and puts the chrome back when pressed again. |
| <kbd>⌘</kbd><kbd>K</kbd> | `All keyboard shortcuts` | This list. |

Two chords for Zen mode is one binding with two forms, not two bindings. `⌘⇧.` stays because it is the pair with
`⌘.`, which stops a run — the Shift is what keeps them apart.

`⌥⇧Z` works on a QWERTZ or AZERTY keyboard. The app reads the physical key when <kbd>⌥</kbd> is the only modifier,
because macOS turns <kbd>⌥</kbd> plus a letter into a dead-key composition and reports no letter at all.

## Writing

These belong to the composer, not to the shell — they are listed here so there is one place to look. A text field a
reader is typing in keeps its own keys.

| Keys | Action | Note |
| --- | --- | --- |
| <kbd>Enter</kbd> | `Send the message` | While a run is going, <kbd>Enter</kbd> **steers** it. |
| <kbd>⇧</kbd><kbd>Enter</kbd> | `New line, instead of sending` | |
| <kbd>⌥</kbd><kbd>Enter</kbd> | `Queue the message for after this run` | While a run is going. |
| <kbd>⌥</kbd><kbd>Q</kbd> | `Show what is queued` | While a run is going. |
| <kbd>↓</kbd> / <kbd>↑</kbd> | Move down / up the `@` suggestion list | Also the `/` command list. |
| <kbd>Tab</kbd> | `Accept the @ suggestion` | |
| <kbd>Esc</kbd> | `Cancel, then stop` | Closes the `@` picker, then a sheet, then a dialog; with nothing open it stops the run and keeps the queue. |

## The Escape ladder

One key, five rungs, in this order. It is the binding people rely on, so the order is the documented behaviour:

1. **A dialog is open** → cancel that dialog. The dock stops the event so the run is not also stopped.
2. **The `@` picker or the `/` command picker is open** → close the picker.
3. **The queued-messages sheet is open** → close the sheet.
4. **A run is going** → clear the queue and stop the run. The queued texts return to the composer.
5. **Nothing is open** → nothing happens. **<kbd>Esc</kbd> never clears your draft.**

## What stands down when

- **A modal is open** — a confirmation, Settings, or the keys sheet — no shell binding fires. The keys sheet is the
  exception: its content is the keyboard, so the keys keep working while it is open.
- **The directory sheet is open** — it is not modal, but it covers the window and has its own <kbd>Esc</kbd>, so the
  shell stands down while it is up.
- **A modal blocks <kbd>⌘N</kbd> specifically** so that a second dialog cannot stack on a first. Behind a delete
  confirmation, you could no longer tell which one the next key belongs to.

## Not bound, on purpose

| Key | Why not |
| --- | --- |
| <kbd>⌘</kbd><kbd>F</kbd> as find-in-page | The app has never had a find. It is `Forget` here. |
| <kbd>⌘</kbd><kbd>/</kbd> | `/` is <kbd>⇧</kbd><kbd>7</kbd> on a German keyboard, so the binding was listed, tooltipped and dead. The sheet moved to `⌘K`, a letter. |
| <kbd>⌘</kbd><kbd>&#92;</kbd> | An earlier design document promised it for the rail drawer. There is no binding; the `☰` in the left bar is the control. |
| <kbd>⌘</kbd><kbd>K</kbd> as a jump-to-session palette | It was floated in a design document and never built. It is this sheet. |
| any unmodified key | The app does not claim unmodified keys. They belong to whatever you are typing in. |

## Layout tolerance

Two fixes exist so a key is not dead on a non-US keyboard, and both are worth knowing if a chord "does not work":

- A **Shift the layout required** is not part of the chord. On a German layout `/` is <kbd>⇧</kbd><kbd>7</kbd>, and
  on AZERTY the digits are shifted; the app tries the exact chord first and then the unshifted form.
- **Letters never take that tolerant path**, because `⌘O` and `⌘⇧O` are different bindings here.

If a chord is genuinely dead, that is a defect worth reporting: the sheet is generated from the same registry the
dispatcher reads, and a test holds the two together by name.
