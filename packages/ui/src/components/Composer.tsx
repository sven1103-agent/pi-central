/**
 * The composer.
 *
 * The design rule that matters: **the mode control only appears when the choice is real.**
 * When idle, only one thing can happen, so showing a prompt/steer selector would be a lie
 * about complexity. During a run the choice is real — the message either redirects the running
 * turn or waits for it — and the strip explains which of the two is selected and what that means.
 *
 * Both halves are now delivered, so there is no capability hint left to hedge: `steer` is sent as
 * `streamingBehavior: "steer"`, follow-up as `"followUp"`, and the label names the consequence
 * rather than the mechanism. Pi's own interactive mode uses steer for a plain Enter mid-run and
 * follow-up for Alt+Enter, and this matches that.
 *
 * Esc follows a precedence ladder, and the draft is never DISCARDED: the queue is cleared into
 * the draft, and the abort stops the run. Losing the user's text to a keystroke meant for the
 * agent was the bug this guarded against; now that Pi can hand the queue back, clearing it is
 * safe rather than lossy.
 */
import { useEffect, useRef, useState } from "react";
import type { CommandOption, LiveSession } from "@pi-central/protocol";
import { queuedMessages, type UiState } from "../store.ts";
import { escalation } from "../queue.ts";
import { matchesChord, QUEUE_CHORD } from "../shortcuts.ts";
import { QueueRail } from "./QueueRail.tsx";
import { QueueSheet } from "./QueueSheet.tsx";
import { AttachmentRail } from "./AttachmentRail.tsx";
import { canSend, type Attachment } from "../attachments.ts";
import { imageFilesFrom } from "../paste.ts";
import { MentionPicker } from "./MentionPicker.tsx";
import { CommandPicker } from "./CommandPicker.tsx";
import { apply, complete, mentionAt, moveSelection, type Completion, type Entry } from "../mentions.ts";
import {
  applyCommand,
  commandAt,
  moveHighlight,
  offerCommands,
  type CommandRow,
} from "../commands.ts";
import { hasProcess } from "../roster.ts";
import { Loader } from "./Loader.tsx";

export type QueueBehavior = "steer" | "followUp";

/*
 * Stable defaults for the attachment props, so an embedding that knows nothing about images does not have to pass them.
 *
 * Module-level constants rather than inline `[]` and `() => {}`: the composer compares `attachments` in `canSend` on every
 * keystroke, and a fresh array each render would make that comparison false every time for no reason.
 */
const noAttachments: readonly Attachment[] = Object.freeze([]);
const noAttach = () => {};
const noRemoveAttachment = () => {};

export function Composer({
  session,
  state,
  start = false,
  autoFocus = false,
  startChoices,
  onStartSession,
  onChooseDirectory,
  unavailableReason,
  onSend,
  onClearQueueAndStop,
  onRestored,
  restored,
  draft,
  onDraftChange,
  attachments = noAttachments,
  onAttach = noAttach,
  onRemoveAttachment = noRemoveAttachment,
  canAttach = "unknown",
  notice,
  listDirectory,
  directoryEntries,
  onCompact,
  onReload,
  follow,
  commands,
  commandsError,
  onRequestCommands,
}: {
  session: LiveSession | undefined;
  /** The reducer state, for the queued texts. The mode itself comes from `composerMode`. */
  state: UiState;
  /** The centred first-prompt surface, before the transcript's first turn arrives. */
  start?: boolean | undefined;
  /** Focus the field as soon as a fresh session can accept a prompt. */
  autoFocus?: boolean | undefined;
  /**
   * The session's model and thinking controls, rendered inside the first-prompt surface.
   *
   * A slot rather than props: the composer owns the position on the start screen, while the shell owns the
   * pickers and their live session state. Rendered only when `start` is true and the session is not still
   * starting, and placed in the absolute details block so the field keeps its geometry through the first turn.
   */
  startChoices?: React.ReactNode;
  /** Start another scratch session from the first-prompt surface. */
  onStartSession?: (() => void) | undefined;
  /** Choose a project directory from the first-prompt surface. */
  onChooseDirectory?: (() => void) | undefined;
  /** Why the composer cannot be used, from `composerMode`. Undefined when it can. */
  unavailableReason: string | undefined;
  onSend: (message: string, behavior: QueueBehavior) => void;
  onClearQueueAndStop: () => void;
  /** Called once the cleared text has been merged into the draft, so it is not merged twice. */
  onRestored: () => void;
  /** Text that `clearQueue` returned, to be put back into the composer. */
  restored: string[];
  draft: string;
  onDraftChange: (draft: string) => void;
  /**
   * Images waiting to be sent with the next prompt.
   *
   * Owned by `App` and keyed per session, for the reason drafts are: an attachment that leaked between sessions would be
   * sent to a different agent in a different directory, and content leaking is worse than text leaking.
   */
  attachments?: readonly Attachment[] | undefined;
  /**
   * Hand a paste or a drop to the owner, which validates, downscales and stores it.
   *
   * The composer deliberately does not own attachment state. It would have to be lifted anyway (the send path needs it),
   * and a component that both captures and stores would make "what is attached" answerable in two places.
   */
  onAttach?: ((files: readonly File[]) => void) | undefined;
  onRemoveAttachment?: ((id: string) => void) | undefined;
  /**
   * Whether the model can accept an image at all — `imageSupport(model.input)`.
   *
   * `"no"` suppresses the paste affordance entirely, because offering one would produce a provider error the reader
   * cannot act on. `"unknown"` keeps it: Pi omitting the field is not a claim that the model is text-only.
   */
  canAttach?: "yes" | "no" | "unknown" | undefined;
  /** A refused paste or drop, or a sent acknowledgement. Rendered in the chrome row, where the eyes already are. */
  notice?: string | undefined;
  /**
   * Ask the owner to list a directory, for the `@` picker.
   *
   * Omitted in an embedding with no filesystem behind it, which makes the picker inert rather than wrongly empty: a reader
   * who types `@` against a session whose tree cannot be read should get nothing rather than "No match".
   */
  listDirectory?: ((path: string) => void) | undefined;
  /**
   * The entries of a directory, or `undefined` when it is not loaded.
   *
   * `undefined` is load-bearing: it is what makes the picker say "Reading…" rather than "No match". The distinction is the
   * same one `files.ts` protects for the directory tree.
   */
  directoryEntries?: ((path: string) => readonly Entry[] | undefined) | undefined;
  /**
   * Compact the session's context now (issue #263).
   *
   * Rendered as the composer's command list — the one place a reader is already composing the next turn and can
   * act without moving the pointer to the header. It is MANUAL: absent only when the orchestrator cannot compact or
   * the session has no process, never merely because the context is below the automatic threshold. Pi's automatic
   * compaction is the threshold mechanism; this is the reader's own decision.
   */
  onCompact?: (() => void) | undefined;
  /**
   * Open the reload confirmation (issue #274).
   *
   * Asks the SHELL to open the confirmation rather than sending the control: a reload during a run is refused by Pi
   * unless the run is abandoned, and that is a decision the reader makes with the run's cost in front of them — not
   * something a button in a chrome row can assume on their behalf.
   */
  onReload?: (() => void) | undefined;
  /**
   * The follow toggle, rendered in the composer's own chrome row.
   *
   * A SLOT rather than a prop pair, because the composer has no opinion about scrolling — the transcript owns that
   * behaviour and passes the control down. The composer only decides WHERE it goes, which is the thing that was wrong.
   */
  follow?: React.ReactNode;
  /**
   * The commands this session can be asked to run, from `listCommands` (issue #326).
   *
   * `undefined` means NOT ASKED YET, which the picker says differently from "this session has none" — the distinction
   * `models` protects one level up. An empty array is a real answer: a session with no extensions, prompt templates or
   * skills has nothing to offer, and that reads as a statement about the session rather than as a fault.
   */
  commands?: readonly CommandOption[] | undefined;
  /** Why the command list could not be read. Distinct from an empty list, deliberately. */
  commandsError?: string | undefined;
  /**
   * Ask the orchestrator for the command list.
   *
   * Omitted by an embedding whose peer cannot answer (`supportsCommands`), which makes the picker inert rather than
   * wrongly empty — a reader who types `/` against an older orchestrator should get nothing rather than a claim that
   * their agent has no commands.
   */
  onRequestCommands?: (() => void) | undefined;
}) {
  const textareaRef = useRef<HTMLTextAreaElement>(null);
  const streaming = session?.state === "streaming";
  const unavailable = unavailableReason !== undefined;
  const starting = start && session?.state === "starting";

  // A fresh session is ready for typing as soon as it leaves `starting`; no click into the field first.
  useEffect(() => {
    if (!autoFocus || unavailable) return;
    textareaRef.current?.focus();
  }, [autoFocus, unavailable, session?.id]);

  /*
   * NO MODE STATE.
   *
   * There used to be a `behavior` state behind a segmented control. The choice is now the KEY: `Enter` steers,
   * `Alt+Enter` queues for after the run - Pi's own bindings, which this control was mirroring anyway. Deleting the
   * state deleted the whole strip with it: three elements and 26px of permanent dock height to choose between two things.
   */
  const [sheetOpen, setSheetOpen] = useState(false);
  const sheetTriggerRef = useRef<HTMLButtonElement>(null);
  const queue = queuedMessages(state, session);

  /*
   * THE @ PICKER.
   *
   * `mention` is the token the caret is in, recomputed from the draft and the caret on every keystroke and every
   * selection change — not stored as text. Storing the query separately would let the two disagree the moment the reader
   * moves the caret with an arrow key, and the picker would offer completions for a token that is no longer under it.
   *
   * `dismissed` is the one piece of state that must persist: Escape closes the picker for THIS mention, and without it the
   * next keystroke would reopen it immediately, so Escape would do nothing visible — the bug every autocomplete has.
   * It is reset by any change to the mention's start offset or by typing a character, so the picker returns as soon as
   * the reader types something new.
   */
  const [caret, setCaret] = useState(0);
  const [dismissedAt, setDismissedAt] = useState<number | undefined>(undefined);
  const [selected, setSelected] = useState(0);

  /*
   * THE `/` COMMAND PICKER (issue #326).
   *
   * The same shape as the `@` picker above, and for the same reasons: the token is recomputed from the draft and the
   * caret on every keystroke rather than stored, so moving the caret with an arrow key cannot leave a picker open for a
   * token that is no longer under it; and `dismissedCommand` is the one piece of state that must persist, because Escape
   * closes the picker for THIS token and without it the next keystroke would reopen it immediately — the bug every
   * autocomplete has.
   *
   * A SEPARATE dismissal flag from `dismissedAt`, not a shared one: the two pickers track different tokens, and sharing
   * would let dismissing one teach the other that it is dismissed.
   */
  const [dismissedCommand, setDismissedCommand] = useState<boolean>(false);
  const [commandSelected, setCommandSelected] = useState(0);

  const commandToken = commandAt(draft, caret);
  /*
   * The picker is open when the caret is in a command token, a session can be asked for commands at all, and this token
   * has not been dismissed. `onRequestCommands` being absent is what makes it inert against a peer that cannot answer —
   * no list, no picker, rather than an empty one that claims there are no commands.
   */
  const commandPickerOpen =
    commandToken !== undefined && onRequestCommands !== undefined && !dismissedCommand;
  /*
   * `streaming` is passed as the REAL three-valued fact rather than a boolean: `session` may be undefined in an embedding,
   * and `offerCommands` treats unknown differently from false — it offers everything, because removing rows on a guess
   * would be a claim nobody checked.
   */
  const commandOffer = offerCommands(
    commands ?? [],
    session === undefined ? undefined : streaming,
    commandToken?.query ?? "",
  );
  const commandRows = commandOffer.rows;

  /*
   * The list is ASKED FOR when the picker opens, not when it is first needed.
   *
   * `get_commands` is an in-memory answer (measured inside the startup burst, alongside `get_state`), so asking on open
   * is cheap — and it is the only moment the answer can matter. Asking on mount instead would spend a round trip on every
   * session the reader focuses without ever typing `/`.
   *
   * A CACHED LIST IS USED IMMEDIATELY. `commands` is kept in the store keyed by session, so a second open renders the
   * previous answer while the refresh is in flight. Without that, every open would flash `Checking…` over a list the client
   * already had.
   */
  useEffect(() => {
    if (!commandPickerOpen) return;
    if (commands !== undefined) return;
    onRequestCommands?.();
  }, [commandPickerOpen, commands, onRequestCommands]);

  /*
   * The highlight resets when the OPTIONS change, not when the token does.
   *
   * Widening the query shrinks the list, and index 5 of a three-row list renders nothing selected — a picker where Enter
   * accepts an invisible row. The same rule as the `@` picker's `optionKey`.
   */
  const commandKey = commandRows.map((row) => row.value).join("\u0000");
  useEffect(() => {
    setCommandSelected(0);
  }, [commandKey]);

  const mention = mentionAt(draft, caret);
  const pickerOpen =
    mention !== undefined &&
    listDirectory !== undefined &&
    directoryEntries !== undefined &&
    dismissedAt !== mention.start;

  /** The directory the mention names, or `""` for the session root. */
  const mentionDirectory = mention === undefined ? "" : (mention.query.includes("/")
    ? mention.query.slice(0, mention.query.lastIndexOf("/"))
    : "");
  const entries = directoryEntries?.(mentionDirectory);
  const completions = mention === undefined ? [] : complete(mention, entries);

  /*
   * Ask for the directory the mention names, once.
   *
   * An effect rather than a call during render, because it dispatches. The receiver ignores a directory it already has,
   * so being called again is one map lookup — which matters because this runs on every keystroke.
   */
  useEffect(() => {
    if (!pickerOpen || listDirectory === undefined) return;
    if (entries !== undefined) return;
    listDirectory(mentionDirectory);
  }, [pickerOpen, listDirectory, mentionDirectory, entries]);

  /*
   * The highlight resets when the OPTIONS change, not when the mention does.
   *
   * Widening the query can shrink the list under the highlight, and index 3 of a two-item list would render nothing
   * selected — a picker where Enter accepts an invisible row.
   */
  const optionKey = completions.map((completion) => completion.value).join("\u0000");
  useEffect(() => {
    setSelected(0);
  }, [optionKey]);

  /**
   * Put cleared text back, once.
   *
   * Appended BELOW the draft rather than replacing it: the draft is what the user was typing
   * while the run went on, so overwriting it would lose the newer text to restore the older. The
   * blank line between them keeps two queued messages from reading as one.
   *
   * The guard is `restored.length > 0`, which is what makes this happen once per clear rather
   * than on every render — `onRestored` then clears the store field, and the empty array that
   * results is a no-op here.
   */
  useEffect(() => {
    if (restored.length === 0) return;
    const incoming = restored.filter((text) => text.trim().length > 0).join("\n\n");
    // Careful with the separator: a draft of only whitespace should not produce a leading blank
    // line, and an empty draft should not produce a trailing one.
    const current = draft.trim();
    if (incoming.length > 0) {
      onDraftChange(current.length > 0 ? `${current}\n\n${incoming}` : incoming);
      textareaRef.current?.focus();
    }
    onRestored();
    // `draft` and `onDraftChange` are deliberately absent: this reacts to `restored` arriving,
    // and including the draft would re-run it on every keystroke.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [restored]);

  // Esc precedence, implemented in ONE place so the ladder cannot drift between handlers.
  useEffect(() => {
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key !== "Escape") return;
      // The ladder lives in ONE place (`queue.ts`), because two components act on Escape - this one and the sheet - and a
      // ladder implemented twice is a ladder that drifts. Step 1 (a dialog open) is handled by the dialog dock, which
      // stops propagation before this runs.
      const action = escalation({ sheetOpen, pickerOpen, commandPickerOpen, streaming });
      if (action === "close-picker") {
        event.preventDefault();
        /*
         * Dismissed for THIS token only, and for whichever picker is open.
         *
         * `dismissedCommand` is a boolean rather than an offset because a command token always starts at 0 — there is
         * only ever one per draft, and clearing the draft clears it. The `@` picker's version is an OFFSET because a
         * draft can hold many mentions and dismissing one must not dismiss the next.
         */
        if (commandPickerOpen) {
          setDismissedCommand(true);
          return;
        }
        /*
         * `dismissedAt` is the mention's start offset, so typing `@` again later — at a different offset — opens the picker
         * as if it had never been dismissed. Resetting to `undefined` instead would reopen on the very next keystroke, which
         * makes Escape look broken.
         */
        setDismissedAt(mention?.start);
        return;
      }
      if (action === "close-sheet") {
        event.preventDefault();
        setSheetOpen(false);
        sheetTriggerRef.current?.focus();
        return;
      }
      if (action === "clear-and-stop") {
        event.preventDefault();
        onClearQueueAndStop();
        // Said here rather than inferred: the queue coming back into the box is the main feedback, but with nothing
        // queued there would otherwise be no sign the run is stopping.
        setJustStopped(true);
      }
      // `noop`: the draft is NEVER touched.
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [sheetOpen, streaming, onClearQueueAndStop, commandPickerOpen, pickerOpen, mention]);

  /*
   * Alt+Q opens the sheet, for the same reason the destination has a key: reaching the queue must not require a pointer.
   *
   * `matchesChord`, not `event.altKey && event.key === "q"` — the literal version was DEAD ON macOS for the reason
   * `shortcuts.ts` records: Option is a dead key for letters, so `⌥Q` reports `key: "œ"` and the comparison never held.
   * It was listed on the sheet as a key that works and it never did. The predicate reads the physical key, so the
   * binding matches what the reader actually presses.
   */
  useEffect(() => {
    if (!streaming) return undefined;
    const onKeyDown = (event: KeyboardEvent) => {
      if (matchesChord(event, QUEUE_CHORD)) {
        event.preventDefault();
        setSheetOpen(true);
      }
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [streaming]);

  const [justStopped, setJustStopped] = useState(false);

  // The notice is transient: it describes a transition, so it must not persist as a claim
  // about the current state.
  useEffect(() => {
    if (justStopped && !streaming) {
      const timer = setTimeout(() => setJustStopped(false), 6_000);
      return () => clearTimeout(timer);
    }
    return undefined;
  }, [justStopped, streaming]);

  const submit = () => {
    const message = draft.trim();
    /*
     * `canSend`, not `message.length > 0`.
     *
     * A screenshot with no words is a complete instruction ("what is this?"), and Pi accepts an empty message when images
     * are present because the image IS the content. Requiring text would force the reader to type filler.
     */
    if (!canSend(message, attachments) || unavailable) return;
    // Plain Enter STEERS while streaming. Sending "steer" for an idle prompt would be harmless to Pi and misleading to a
    // reader of the wire, so the behavior is only claimed when the choice was real.
    onSend(message, "steer");
    onDraftChange("");
  };

  /**
   * A paste that carries an image becomes an attachment; a paste that carries only text is left alone.
   *
   * `preventDefault` is called ONLY when images were found. A screenshot copy in Chromium puts an image AND its
   * placeholder text on the clipboard, so an unconditional preventDefault would swallow a text paste from a screenshot's
   * own alt text — and an unconditional pass-through would let the browser insert a filename into the field.
   */
  const onPaste = (event: React.ClipboardEvent<HTMLTextAreaElement>) => {
    if (canAttach === "no") return;
    const files = imageFilesFrom(event.clipboardData);
    if (files.length === 0) return;
    event.preventDefault();
    onAttach(files);
  };

  /**
   * Drop, on the whole composer rather than on the textarea.
   *
   * A drop aimed at the field's padding or at the rail beside it would otherwise fall through to the page, where the
   * browser navigates to the file — which loses the draft and is the worst possible outcome of a near miss.
   */
  const [dragging, setDragging] = useState(false);
  const onDragOver = (event: React.DragEvent) => {
    if (canAttach === "no") return;
    // Only claim the drop when the payload actually has a file, so dragging text into the field still selects text.
    if (!Array.from(event.dataTransfer.types).includes("Files")) return;
    event.preventDefault();
    event.dataTransfer.dropEffect = "copy";
    setDragging(true);
  };
  const onDragLeave = (event: React.DragEvent) => {
    // `relatedTarget` is the element being entered. Without this check a child boundary fires `leave` and the highlight
    // flickers as the pointer crosses the field.
    if (event.currentTarget.contains(event.relatedTarget as Node | null)) return;
    setDragging(false);
  };
  const onDrop = (event: React.DragEvent) => {
    setDragging(false);
    if (canAttach === "no") return;
    const files = imageFilesFrom(event.dataTransfer);
    if (files.length === 0) return;
    event.preventDefault();
    onAttach(files);
  };

  /** Accept one completion: replace the mention, move the caret, and keep the picker open for a directory. */
  const accept = (completion: Completion) => {
    if (mention === undefined) return;
    const next = apply(draft, mention, completion, caret);
    onDraftChange(next.text);
    // A directory leaves the mention open (its value ends in `/`), so the dismissal must be cleared for the NEW offset or
    // the picker would stay closed after descending into a folder.
    setDismissedAt(undefined);
    setSelected(0);
    /*
     * The caret is restored AFTER React has written the new value.
     *
     * Setting `selectionStart` during the event would apply to the old string, and the browser would then move the caret to
     * the end when the controlled value changed — so the reader's cursor would jump to the end of the draft after every
     * completion. `requestAnimationFrame` is the smallest correct delay: the value is committed, and the caret lands where
     * the inserted text ends.
     */
    requestAnimationFrame(() => {
      const field = textareaRef.current;
      if (field === null) return;
      field.focus();
      field.setSelectionRange(next.caret, next.caret);
      setCaret(next.caret);
    });
  };

  /**
   * Accept one command: rewrite the token as `/name ` and put the caret after the space.
   *
   * It does NOT send, and that is the whole rule (issue #326): the reader wants to add context to a command far more often
   * than they want to run it bare, so accepting is the start of a message rather than the end of one. The visible
   * consequence — `/review` + Enter closes the picker and then needs a second Enter to run — is stated in the picker's own
   * hint row instead of being special-cased away.
   */
  const acceptCommand = (row: CommandRow) => {
    if (commandToken === undefined) return;
    const next = applyCommand(draft, commandToken, row, caret);
    onDraftChange(next.text);
    /*
     * The picker CLOSES, permanently for this draft, because the token is finished: the draft is now `/name ` and the
     * trailing space is what ends the token, so `commandAt` returns nothing on the very next render. Setting the
     * dismissal is not what closes it — the space is — but it keeps Escape's meaning consistent if the reader backspaces
     * the space off again.
     */
    setDismissedCommand(true);
    setCommandSelected(0);
    // The caret after React has committed the new value, the same reason `accept` does it in a frame.
    requestAnimationFrame(() => {
      const field = textareaRef.current;
      if (field === null) return;
      field.focus();
      field.setSelectionRange(next.caret, next.caret);
      setCaret(next.caret);
    });
  };

  const onKeyDown = (event: React.KeyboardEvent<HTMLTextAreaElement>) => {
    /*
     * THE COMMAND PICKER CLAIMS THE SAME KEYS AS THE `@` PICKER, and is checked FIRST because it can only be open when the
     * draft begins with `/` — a state in which the `@` picker is not.
     *
     * The rule, decided for issue #326: **Enter accepts the highlighted row and never sends.** A command is far more often
     * given context than run bare, so accepting leaves `/review ` ready for arguments and running it takes a second Enter.
     * The cost is one keystroke for a bare command, stated in the picker's hint row rather than hidden in a special case.
     *
     * `chosen !== undefined` is the whole condition — and it is also the fall-through: with nothing highlighted (no match
     * for `/xyz`), Enter must reach the SEND path, because Pi passes unmatched slash text to the model as prose. A picker
     * that swallowed Enter there would make the composer feel broken at the moment the reader typed a name their session
     * does not have.
     */
    if (commandPickerOpen && commandToken !== undefined) {
      if (event.key === "ArrowDown" || event.key === "ArrowUp") {
        event.preventDefault();
        setCommandSelected((current) =>
          moveHighlight(current, commandRows.length, event.key === "ArrowDown" ? 1 : -1),
        );
        return;
      }
      if (event.key === "Tab" || (event.key === "Enter" && !event.shiftKey && !event.altKey)) {
        const chosen = commandRows[commandSelected];
        if (chosen !== undefined) {
          event.preventDefault();
          acceptCommand(chosen);
          return;
        }
        // Nothing to accept: Tab is swallowed (leaving the field would be worse), Enter falls through to send.
        if (event.key === "Tab") {
          event.preventDefault();
          return;
        }
      }
    }

    /*
     * THE PICKER CLAIMS FOUR KEYS, and only while it is open.
     *
     * They are checked BEFORE Enter's send behaviour, because with a picker open Enter means "accept the highlighted file",
     * not "send a half-typed path". `preventDefault` on each so the field does not also act on them.
     */
    if (pickerOpen) {
      if (event.key === "ArrowDown" || event.key === "ArrowUp") {
        event.preventDefault();
        setSelected((current) => moveSelection(current, completions.length, event.key === "ArrowDown" ? 1 : -1));
        return;
      }
      if (event.key === "Tab" || (event.key === "Enter" && !event.shiftKey && !event.altKey)) {
        const chosen = completions[selected];
        if (chosen !== undefined) {
          event.preventDefault();
          accept(chosen);
          return;
        }
        /*
         * No options: Enter falls THROUGH to sending.
         *
         * The reader may have finished typing a path that matches nothing — perhaps the file was created after the listing
         * was cached — and swallowing Enter there would make the composer feel broken. Tab is swallowed instead, because
         * leaving the field on Tab with a picker open is worse than doing nothing.
         */
        if (event.key === "Tab") {
          event.preventDefault();
          return;
        }
      }
    }

    // Enter sends; Shift+Enter is a newline. Matches every chat surface the user already knows.
    // Mid-run, Alt+Enter picks the other queue mode, which is Pi's own binding
    // (`interactive-mode.js`: Alt+Enter queues a follow-up).
    if (event.key === "Enter" && !event.shiftKey) {
      event.preventDefault();
      if (streaming && event.altKey) {
        // Alt+Enter sends as a follow-up directly. The key MEANS "queue this for after", so making the reader press
        // Enter again would be a second gesture for one intent - and with the toggle gone, the key is the whole choice.
        const message = draft.trim();
        // `canSend` for the same reason `submit` uses it: an image alone is a complete prompt.
        if (canSend(message, attachments) && !unavailable) {
          onSend(message, "followUp");
          onDraftChange("");
        }
        return;
      }
      submit();
    }
  };

  return (
    <div
      className={`composer${start ? " is-start" : ""}${dragging ? " is-dragging" : ""}`}
      aria-busy={starting || undefined}
      onDragOver={onDragOver}
      onDragLeave={onDragLeave}
      onDrop={onDrop}
    >
      {/*
        THE RAIL. At most two rows, whatever the count — see `queue.ts`. It sits between the transcript's scroller and
        the field, and its height is a function of how many KINDS are queued, never of how many messages are.
      */}
      <QueueRail queue={queue} onOpenSheet={() => setSheetOpen(true)} />

      {unavailable && unavailableReason && !start && (
        <div className="hint" role="note">
          {unavailableReason}
        </div>
      )}

      {/*
        ONE SURFACE, NO BUTTON.

        Enter sends — it is the natural way to submit a prompt, and it already worked. The button was a second
        affordance for the same action, sitting outside the input's box and therefore dragging the control's width
        away from the prose's. Removing it makes the input the whole composer: one rounded surface, one left edge,
        one width, and nothing to misalign.

        The button's LABEL still matters while streaming, because "Send", "Send steer" and "Queue follow-up" are
        different promises — so the state is stated in the hint line below rather than lost with the button.
      */}
      {starting && (
        <Loader
          size="large"
          className="session-start-loader"
          text={session.scratch ? "Preparing your scratch workspace…" : "Preparing this project session…"}
        />
      )}

      {start && !starting && <h2 className="start-title">How can I help you today?</h2>}

      {!starting && (<textarea
        ref={textareaRef}
        className="composer-input"
        value={draft}
        onChange={(event) => {
          onDraftChange(event.target.value);
          // The caret after the change, not before it. `selectionStart` on the event target is already the new position.
          setCaret(event.target.selectionStart);
          /*
           * Typing un-dismisses the picker.
           *
           * Escape closes it for one mention; without this, the very next character would leave it closed because the
           * mention's START offset has not changed — and the reader would have to retype the `@` to get it back.
           */
          setDismissedAt(undefined);
          /*
           * And the command picker, for the same reason one line up. Its dismissal is a boolean, so typing `/` again
           * after Escape gives the picker back — and typing AFTER a dismissal (adding a character to the query) brings it
           * back too, which is what makes Escape a dismissal rather than a switch.
           */
          setDismissedCommand(false);
        }}
        onKeyDown={onKeyDown}
        onPaste={onPaste}
        /*
         * Arrow keys, Home/End and a click all move the caret without changing the value, and the mention under the caret
         * changes with it. `onSelect` is the one event that covers all of them.
         */
        onSelect={(event) => setCaret(event.currentTarget.selectionStart)}
        aria-autocomplete={pickerOpen ? "list" : undefined}
        aria-expanded={pickerOpen || undefined}
        aria-controls={pickerOpen ? "mention-options" : undefined}
        aria-activedescendant={pickerOpen && completions.length > 0 ? `mention-option-${selected}` : undefined}
        placeholder={
          unavailable
            ? unavailableReason ?? "Unavailable"
            : start
              ? "Send a prompt…"
              : streaming
                ? "Steer this run…"
                : "Send a prompt…"
        }
        disabled={unavailable}
        aria-label="Prompt"
        /*
          The keys are stated on the field ITSELF, not only in the hint row below it.

          The hint row folds away in reading focus (issue #275, second slice), and a mode that removed the only written
          `Enter`/`Shift+Enter` explanation would trade a line of chrome for a piece of discoverability. `title` costs no
          height, is read where the reader is already typing, and is the same two facts in the same words — so the mode
          changes where they are stated, not whether they are.
        */
        title={
          streaming
            ? "Enter steers · Alt+Enter queues for after this run · Esc stops the run"
            : "Enter to send · Shift+Enter for a new line"
        }
        /*
         * THREE LINES, FIXED. A longer prompt scrolls inside the field rather than growing the composer.
         *
         * `rows` is the fallback for a browser that ignores the stylesheet's `height`; the CSS is the authority, because
         * the height has to be the same whether or not the browser supports everything else here. Three lines is the
         * smallest height that shows a short paragraph in full, which is the size of prompt this app is for.
         */
        rows={3}
      />)}

      {/*
        THE ATTACHMENTS, above the field.

        Above rather than below, because they are part of the MESSAGE being composed — the field's content follows them in
        reading order, and a chip strip between the field and the chrome row would sit where the hint belongs and grow the
        composer's permanent height on every paste.
      */}
      <AttachmentRail attachments={attachments} onRemove={onRemoveAttachment} />

      {start && (
        <div className="start-details">
          {!starting && startChoices !== undefined && (
            <div className="start-choices" role="group" aria-label="Model and thinking">
              {startChoices}
            </div>
          )}
          {!starting && (
            <p>
              {session?.scratch
                ? "This scratch workspace is ready. Files this session writes stay here."
                : "This session is ready for its first prompt."}
            </p>
          )}
          {(onStartSession !== undefined || onChooseDirectory !== undefined) && (
            <div className="start-actions" role="group" aria-label="Choose another starting point">
              {onStartSession !== undefined && (
                <button type="button" className="btn start-action" onClick={onStartSession}>
                  New session
                </button>
              )}
              {onChooseDirectory !== undefined && (
                <button type="button" className="btn start-action" onClick={onChooseDirectory}>
                  Open in a directory…
                </button>
              )}
            </div>
          )}
          {!starting && (
            <div className="start-hint hint">
              <kbd>Enter</kbd> to send · <kbd>Shift</kbd>+<kbd>Enter</kbd> for a new line
            </div>
          )}
        </div>
      )}

      {/*
        THE COMPOSER'S CHROME ROW: the hint, and the follow toggle.

        Both used to float: the toggle as a pill ABOVE the field, straddling its focus ring and shifting the gap between
        the pill and the text depending on whether the field was focused (`img_40` vs `img_41`). A reviewer's verdict was
        that `auto-follow` should be "part of the composer's chrome instead of a pill floating over it" — and that the
        hint row's empty right half was the place for it.

        So one row, inside the composer's own boundary, sharing the field's left edge. The toggle is right-aligned in the
        space the hint does not use, which also stops two pill systems (this and `Jump to latest`) competing above the
        field.
      */}
      {!start && (<div className="composer-chrome">
        <span className="composer-hint">
          {streaming ? (
            <>
              <kbd>Enter</kbd> steers · <kbd>Alt</kbd>+<kbd>Enter</kbd> queues for after this run ·{" "}
              <kbd>Esc</kbd> stops the run
            </>
          ) : (
            <>
              <kbd>Enter</kbd> to send · <kbd>Shift</kbd>+<kbd>Enter</kbd> for a new line
            </>
          )}
        </span>
        {/*
          THE COMPOSER'S COMMANDS (issues #263, #274).

          Two entries now, which is what the list was drawn for: a group with a label, so the second command arrived
          without a second layout. Both are MANUAL and both say what they cost — a compaction spends a model call, a
          reload shuts Pi's extension instances down and rebinds them — because the reader deciding whether to press
          deserves that before the click rather than after it.

          Neither is offered without a process (`hasProcess`): both are delivered to a live Pi, and a disabled button
          whose only possible outcome is a refusal is a button that should not be drawn.
        */}
        {session !== undefined &&
          hasProcess(session) &&
          (onCompact !== undefined || onReload !== undefined) && (
            <div className="composer-commands" role="group" aria-label="Composer commands">
              {onCompact !== undefined && (
                <button
                  type="button"
                  className="composer-command"
                  disabled={session.compacting === true}
                  title={
                    session.compacting === true
                      ? "A compaction is already running. It spends a model call and may take a minute."
                      : "Summarize this session's context now. This spends a model call and may take a minute."
                  }
                  onClick={onCompact}
                >
                  {session.compacting === true ? "Compacting…" : "Compact context"}
                </button>
              )}
              {onReload !== undefined && (
                <button
                  type="button"
                  className="composer-command"
                  disabled={session.reloading === true}
                  title={
                    session.reloading === true
                      ? "A reload is already running. Pi shuts down and rebinds its extensions, so this is not instant."
                      : "Re-read extensions, skills, prompt templates, MCP servers and context files. The transcript is untouched."
                  }
                  onClick={onReload}
                >
                  {session.reloading === true ? "Reloading…" : "Reload resources"}
                </button>
              )}
            </div>
          )}
        {follow !== undefined && follow}
      </div>)}

      {/*
        A refusal, or the acknowledgement of a sent prompt with images, in the composer's own chrome row.

        `role="status"` rather than `alert`: it is information about the reader's own action, not an interruption, and an
        alert here would fire while they are typing the next thing. The text is a sentence from `attachments.ts`, so the
        refusal the composer shows and the one the orchestrator would give cannot be worded differently.
      */}
      {notice !== undefined && (
        <div className="hint attach-notice" role="status">
          {notice}
        </div>
      )}

      {justStopped && (
        <div className="hint" role="status">
          Stopped the run.
        </div>
      )}

      {/*
        THE @ PICKER — a floating popover ABOVE the composer, not a row inside it.

        ## Why this moved, and what the first version did wrong

        It was rendered in the composer's flex column, which meant opening it GREW the composer: the transcript shrank,
        everything below the field moved down, and — because it sat between the field and the chrome row — the
        `Enter to send` hint and the auto-follow toggle were pushed past the bottom edge of the window. A reviewer's
        verdict was two blockers in one sentence: the hint row is literally sliced by the viewport, and every open/close
        is a ~200px layout jump of the element the reader is looking at.

        ## Why floating is right rather than merely tidier

        The same composer ALREADY has a popover that floats — the queue sheet, at `bottom: calc(100% + 8px)` against
        `.composer { position: relative }`. Two popovers on one composer behaving differently is the actual defect; this
        now matches the convention that was already here.

        The honest cost, stated: a floating panel COVERS the last few lines of the reply above it instead of shrinking the
        transcript. That is the better trade because `scrollTop` does not move — closing the picker returns the reader to
        exactly where they were, and nothing shifts twice. Covering is a temporary occlusions; pushing is a position the
        reader has to re-find.

        The chrome row therefore stays WELDED under the field, in its own place, whether the picker is open or not.
      */}
      {pickerOpen && (
        <MentionPicker
          directory={mentionDirectory}
          completions={completions}
          loading={entries === undefined}
          selected={selected}
          onChoose={accept}
        />
      )}

      {/*
        THE `/` COMMAND PICKER (issue #326) — the same floating popover, above the field.

        Floating for the reason the `@` picker floats: a panel in the composer's flex column GROWS the composer, which
        shrinks the transcript and pushes the hint row past the bottom edge of the window. Both pickers can only be open
        in different drafts (one begins with `/`, the mention is `@`), so they cannot overlap visually.
      */}
      {commandPickerOpen && commandToken !== undefined && (
        <CommandPicker
          rows={commandRows}
          withheld={commandOffer.withheld}
          loading={commands === undefined && commandsError === undefined}
          error={commandsError}
          emptyReason={
            session === undefined
              ? "This session has no commands."
              : "This session reports no extension commands, prompt templates or skills. Pi's own terminal commands are not reachable from here."
          }
          hasCommands={(commands ?? []).length > 0}
          selected={commandSelected}
          onChoose={acceptCommand}
          onRetry={onRequestCommands}
        />
      )}

      {sheetOpen && queue.total > 0 && (
        <QueueSheet
          queue={queue}
          onClose={() => {
            setSheetOpen(false);
            // Focus returns to the trigger: a surface opened from the keyboard must be closable from it.
            sheetTriggerRef.current?.focus();
          }}
          onClearQueueAndStop={() => {
            setSheetOpen(false);
            onClearQueueAndStop();
            setJustStopped(true);
          }}
        />
      )}
    </div>
  );
}
