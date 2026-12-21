/**
 * The `/` command picker, anchored above the composer's field.
 *
 * ## Why it is the same shape as `MentionPicker`
 *
 * Both are text-completion affordances: the reader is mid-sentence, the caret must stay in the field, and the answer is a
 * list one row of which is current. So this is a `<ul role="listbox">` with `aria-activedescendant`, presentational, and
 * owned by the composer exactly as the `@` picker is — the field keeps the keyboard and this only renders what it is
 * given. The two also share one geometry helper (`scrollToShow`), because the defect that produced it — a keystroke in a
 * helper scrolling the transcript — would be reintroduced by a second copy.
 *
 * The class names are the mention picker's, deliberately: one popover convention on this composer, not two. What differs
 * is content — a command has a description and a provenance, where a file has neither.
 *
 * ## The four states, which are four different facts
 *
 *   - **not asked yet** → `Checking…`, because something is coming;
 *   - **asked, and this session has none** → the reason, in words, because a bare empty list reads as a fault;
 *   - **the question failed** → the failure and a retry, because "there are none" and "I could not ask" are opposite
 *     claims and only one of them is worth retrying (C14's family);
 *   - **asked, has some, none match the query** → `No match`, plus the sentence that an unmatched `/text` is sent to the
 *     model as ordinary text, so typing on is not a mistake.
 *
 * Collapsing any two of these is the failure this codebase keeps writing modules to prevent.
 */
import { useEffect, useRef } from "react";
import { scrollToShow, type CommandRow } from "../commands.ts";
import { Loader } from "./Loader.tsx";

export function CommandPicker({
  rows,
  withheld,
  loading,
  error,
  emptyReason,
  hasCommands,
  selected,
  onChoose,
  onRetry,
}: {
  /** The rows to show, already narrowed by `offerCommands`. */
  rows: readonly CommandRow[];
  /** How many commands are withheld because Pi cannot queue them during a run. Zero says nothing. */
  withheld: number;
  /** True when the list has been asked for and not yet answered. */
  loading: boolean;
  /** Why the list could not be read, when it could not. */
  error: string | undefined;
  /** Why this session has no commands at all — rendered only when the answer arrived, was empty, and nothing was withheld. */
  emptyReason: string;
  /** Whether the session reported ANY command. Separates "none exist" from "none match what I typed". */
  hasCommands: boolean;
  /** The current row's index, owned by the composer so the arrow keys and the highlight cannot disagree. */
  selected: number;
  onChoose: (row: CommandRow) => void;
  /** Ask again after a failure. Absent when the embedding cannot ask. */
  onRetry?: (() => void) | undefined;
}) {
  const listRef = useRef<HTMLUListElement>(null);

  /*
   * Keep the selected row inside the list, scrolling the LIST and nothing else.
   *
   * The same measured reasoning as `MentionPicker`: `scrollIntoView` scrolls every scrollable ancestor, and here that is
   * the transcript — so arrowing through a helper would jump the conversation. `offsetTop` is measured in the list's own
   * coordinate space because the list is not the offset parent (`.mention` is), which is the asymmetry that made the
   * mention picker "work down but not up".
   */
  const rowCount = rows.length;
  useEffect(() => {
    const list = listRef.current;
    if (list === null || selected < 0 || selected >= rowCount) return;
    const row = list.children[selected] as HTMLElement | undefined;
    if (row === undefined) return;
    const offsetParent = row.offsetParent;
    const rowTop = list.offsetParent === offsetParent ? row.offsetTop - list.offsetTop : row.offsetTop;
    const offset = scrollToShow(
      { top: rowTop, height: row.offsetHeight },
      { scrollTop: list.scrollTop, height: list.clientHeight },
      2,
    );
    if (offset === undefined) return;
    list.scrollTop = offset;
  }, [selected, rowCount]);

  const total = rows.length + withheld;

  return (
    <div className="mention" role="presentation">
      <div className="mention-head">
        <span className="mention-dir mono">commands</span>
        {rows.length > 0 && (
          <span className="mention-count">
            {rows.length} of {total}
          </span>
        )}
        <span className="mention-hint">
          <kbd>↑</kbd>
          <kbd>↓</kbd> · <kbd>Enter</kbd> insert · <kbd>Esc</kbd> dismiss
        </span>
      </div>

      {/*
        THE WITHHELD LINE.

        One quiet sentence, shown only when something was actually removed. Pi refuses to QUEUE an extension command, and
        both steer and follow-up go through the queue, so during a run those rows cannot do anything — they are not
        offered at all rather than dimmed. Without this line the list would simply be shorter mid-run, which reads as a
        fault rather than as a rule.

        It names the COUNT and the reason, and it is not an offer: there is nothing here to click, because there is
        nothing that would work if it were clicked.
      */}
      {withheld > 0 && (
        <p className="mention-note" role="status">
          {withheld} extension command{withheld === 1 ? "" : "s"} not offered while a run is in flight — Pi refuses to
          queue one.
        </p>
      )}

      {error !== undefined ? (
        /*
         * A FAILED READ IS NOT AN EMPTY LIST. The order of these branches is the point: the error is checked before the
         * rows, so a stale list from an earlier successful read cannot be shown as if it were current.
         */
        <p className="mention-empty" role="status">
          Could not read the command list: {error}
          {onRetry !== undefined && (
            <>
              {" "}
              <button type="button" className="btn btn-quiet btn-inline" onClick={onRetry}>
                Try again
              </button>
            </>
          )}
        </p>
      ) : rows.length > 0 ? (
        <ul className="mention-list" role="listbox" id="command-options" aria-label="Commands" ref={listRef}>
          {rows.map((row, index) => (
            <li
              key={row.value}
              id={`command-option-${index}`}
              role="option"
              aria-selected={index === selected}
              className={`mention-option${index === selected ? " is-selected" : ""}`}
              /*
               * `onMouseDown` with `preventDefault`, not `onClick`: a click fires after the field has lost focus, and the
               * blur closes the picker — so the click would land on nothing. The same fix the mention picker records.
               */
              onMouseDown={(event) => {
                event.preventDefault();
                onChoose(row);
              }}
            >
              <span className="mention-name mono">/{row.value}</span>
              {/*
                The description takes the remaining width and elides. A row without one still renders its name — an
                extension command registered without a description is legal in Pi, and hiding it would remove a command
                the reader can run.
              */}
              {row.command.description !== undefined && (
                <span className="command-desc">{row.command.description}</span>
              )}
              <span className="command-origin">{row.origin}</span>
            </li>
          ))}
        </ul>
      ) : loading ? (
        <Loader size="inline" className="mention-empty" text="Checking…" />
      ) : (
        /*
         * THE TWO EMPTY STATES THAT LOOK ALIKE AND ARE NOT.
         *
         *   - the session has NO commands → say so, and say what happens if the reader types on anyway. The second half
         *     matters: an unmatched slash text is not an error, it is prose Pi expands nothing from, and a reader told
         *     only "none" would assume their message was refused.
         *   - the session HAS commands and none match → say "no match" and stop. Appending the reason there would
         *     explain a fact about the session in answer to a question about the query.
         */
        <p className="mention-empty" role="status">
          {hasCommands ? (
            <>
              No match. Anything starting with <span className="mono">/</span> is sent to the model as ordinary text.
            </>
          ) : (
            <>
              {emptyReason} Anything starting with <span className="mono">/</span> is sent to the model as ordinary
              text.
            </>
          )}
        </p>
      )}
    </div>
  );
}
