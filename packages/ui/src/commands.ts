/**
 * The `/` command picker: where a command token starts, what it offers, and what accepting one writes.
 *
 * ## Why a module of pure functions, like `mentions.ts`
 *
 * Everything here is decided from a string and a list of commands, and none of it needs a DOM. The parts that are easy to
 * get wrong are exactly the parts a component test in this repository cannot reach — the caret arithmetic, the trigger
 * rule, and the replacement span. A picker that inserts a slash too many, or that reopens after Escape, looks like the
 * reader cannot type.
 *
 * ## The three questions, in the order they are asked
 *
 *   1. **Is the caret in a command token?** (`commandAt`) — the draft must START with `/` and the caret must still be in
 *      that first word. Anchoring at position 0 rather than "an `@`-style scan backwards" is what Pi itself does:
 *      `expandPromptTemplate` matches `/^\/([^\s]+)(?:\s+([\s\S]*))?$/`, so a `/` that is not the first character of the
 *      message is prose, and a picker that opened mid-sentence would offer to replace text Pi would never expand.
 *   2. **Which commands does it offer?** (`offerCommands`) — a case-insensitive substring match, narrowed by what Pi can
 *      actually run right now. Mid-run, extension commands are removed, because Pi refuses to queue one.
 *   3. **What does accepting write?** (`applyCommand`) — the whole `/name` token plus a space, with the caret after the
 *      space so the reader can type the arguments immediately.
 *
 * ## What this module deliberately does NOT do
 *
 * It does not run anything. A command runs by being SENT, and sending is the composer's existing path: accepting a row
 * only writes `/name ` into the draft, which is byte-for-byte what typing it produces. That is why there is no "invoke"
 * capability anywhere in this feature — the picker is a way to remember and type a name, not a second way to reach Pi.
 */
import type { CommandOption } from "@pi-central/protocol";

/** Where a command token starts and what has been typed after the `/`. */
export interface CommandToken {
  /** Always 0: a command is the whole message's first word or it is prose. Kept as a field so the span is `[start, caret)`. */
  start: number;
  /** Everything typed after the `/` and before the caret. May be empty (a bare `/`). */
  query: string;
}

/** One row of the picker. */
export interface CommandRow {
  /** What `applyCommand` writes, minus the `/` — Pi's own name, unprefixed. */
  value: string;
  /** The command itself, so a row can show its description and where it came from. */
  command: CommandOption;
  /** What the row says about where this came from: `project`, `user`, `npm:pi-subagents`, `Pi Central`. */
  origin: string;
}

/** What the picker can offer for one session right now. */
export interface Offer {
  /** The rows to show, already narrowed to what Pi can run. */
  rows: CommandRow[];
  /**
   * How many commands were withheld because Pi refuses to queue them during a run.
   *
   * Reported rather than silently dropped, because a shorter list with no explanation reads as a bug. The picker states
   * this count in its header; zero means nothing was withheld and nothing needs saying.
   */
  withheld: number;
}

/**
 * The command token the caret is in, or `undefined`.
 *
 * ## The rule, stated as the ways it must not fire
 *
 *   - **`/` must be the FIRST character of the draft.** `/rev` is a command; `fix this /rev` is prose, and Pi agrees.
 *   - **No whitespace between the `/` and the caret.** The first space ends the token: `/review the diff` is a command
 *     that has been given its arguments, and a picker still open there would replace the argument.
 *   - **No newline before the caret.** The caret on line 3 of a multi-line draft is not in the first word, even if that
 *     draft happens to start with `/`.
 *   - **The caret must be past the `/`.** `caret === 0` is before the character, so nothing has been typed yet.
 *
 * `/Users/me/file.ts` therefore does NOT open the picker, because the query may not contain a `/`. That is deliberate: a
 * pasted absolute path is the most common way a message begins with a slash, and offering to complete it as a command
 * would turn a paste into a mangled prompt. The reader who wants a path-typeahead has `@`, which is what it is for.
 */
export function commandAt(text: string, caret: number): CommandToken | undefined {
  // Nothing has been typed, or the caret is past the end (which a stale `selectionStart` can report).
  if (caret <= 0 || caret > text.length) return undefined;
  // A command is the first word of the message: the slash must be at position 0.
  if (text.charAt(0) !== "/") return undefined;
  const query = text.slice(1, caret);
  // A space ends the token; a `/` makes it a path; a newline means the caret has left the first word.
  if (query.length === 0) return { start: 0, query };
  if (/[\s/]/.test(query)) return undefined;
  return { start: 0, query };
}

/**
 * Which commands to offer, given what the session reports and whether a run is in flight.
 *
 * ## The one rule that removes rows rather than dimming them
 *
 * Pi refuses to QUEUE an extension command — its own words, from `agent-session.js`:
 * `Extension command "/x" cannot be queued. Use prompt() or execute the command when not streaming.` — and both steer and
 * follow-up travel through the queue. So during a run an extension command cannot do anything, and this repository's rule
 * is that a control appears only when the choice is real.
 *
 * The decision taken for this feature (issue #326) is that such a command is **not offered at all**, with the count
 * reported in the header so the shorter list is explained. A dimmed row was the alternative and was rejected: an offer
 * that cannot be accepted is a worse answer to "what can I type" than a list of what can.
 *
 * Prompt templates and skill commands stay, because they expand to TEXT before queueing (`_expandSkillCommand`, then
 * `expandPromptTemplate`, then `_queueSteer`) and a queued turn is exactly what they are for.
 *
 * `streaming === undefined` means the caller does not know — an embedding with no session, or a state not yet received.
 * That offers everything, because removing rows on a guess would be the fabricated-clean-result failure in its opposite
 * direction: a claim that something is unavailable that nobody checked.
 */
export function offerCommands(
  commands: readonly CommandOption[],
  streaming: boolean | undefined,
  query = "",
): Offer {
  const wanted = query.toLowerCase();
  let withheld = 0;
  /*
   * TWO PASSES rather than one with insertion arithmetic.
   *
   * A prefix match is a better answer than a mid-string match, and the first version of this tried to keep that property
   * while appending in one pass — which needed a `splice` that put each prefix match after the last one. That is three
   * lines of index arithmetic to express "starts-with first", and it is the kind of arithmetic that is right until two
   * commands share a prefix. Collecting the two bands separately says the same thing and cannot be off by one.
   */
  const starting: CommandRow[] = [];
  const containing: CommandRow[] = [];
  for (const command of commands) {
    if (streaming === true && command.source === "extension") {
      withheld += 1;
      continue;
    }
    const name = command.name.toLowerCase();
    const row: CommandRow = { value: command.name, command, origin: originLabel(command) };
    if (name.startsWith(wanted)) starting.push(row);
    else if (name.includes(wanted)) containing.push(row);
  }
  /*
   * Within each band the order is Pi's own, kept rather than re-sorted.
   *
   * Pi answers extensions, then prompt templates, then skills — the order its terminal editor shows — and a reader
   * arriving from there should recognise the shape. Re-sorting alphabetically would interleave the three and lose the
   * one grouping Pi and this picker agree on; `Array.prototype.sort` is not called at all, so the two bands are stable
   * by construction rather than by relying on the sort being stable.
   */
  return { rows: [...starting, ...containing], withheld };
}

/**
 * Where a command came from, in the fewest words that are still true.
 *
 * ## Why this is derived rather than sent
 *
 * Pi reports `scope` (`user` / `project` / `temporary`) and `source` (`auto`, `builtin`, `npm:<package>`, …), and neither
 * is a display word. Both matter to the reader: a **project** prompt template is a trust decision — Pi loads project
 * resources only after the project is trusted — and forty commands installed from one package should read as one group.
 *
 * The bundle label is deliberately `Pi Central` rather than the package name: this app installs exactly one extension and
 * the reader knows it by the app's name, not by `pi-central/extensions/reload.js`.
 */
export function originLabel(command: CommandOption): string {
  // The one command this app itself provisions, recognised by the name it was registered under. It is an extension from
  // the reader's own agent directory, so scope and origin would both label it "user" — which is true and useless.
  if (command.name.startsWith("pi-central:")) return "Pi Central";
  if (command.scope === "project") return "project";
  if (command.origin !== undefined && command.origin.startsWith("npm:")) return command.origin;
  if (command.origin === "builtin") return "Pi";
  if (command.scope === "user") return "user";
  if (command.scope === "temporary") return "temporary";
  // Unknown, and said so rather than filled in with a plausible guess (C14's family, one field over).
  return "unknown source";
}

/**
 * Replace the command token with a chosen command, and say where the caret goes.
 *
 * ## Why a trailing space, always
 *
 * Accepting a command is the START of a message, not the end of one: `/review` on its own is legal but rare, and
 * `/review concurrency` is the common case. Writing the space and parking the caret after it means the reader types the
 * argument immediately instead of backspacing over a caret glued to the name.
 *
 * ## Why nothing else is normalised
 *
 * The result must be byte-for-byte what the reader could have typed, because it is what Pi will receive and expand. No
 * quoting, no trimming of the arguments already present, and no slash invented from the name — `value` never carries the
 * prefix, and the one slash written here is the one the token already had.
 */
export function applyCommand(
  text: string,
  token: CommandToken,
  row: CommandRow,
  caret: number,
): { text: string; caret: number } {
  const inserted = `/${row.value} `;
  const after = text.slice(caret);
  return { text: `${inserted}${after}`, caret: token.start + inserted.length };
}

/**
 * Move the highlight, wrapping — the same behaviour every command palette has, and the same as `mentions.ts`.
 */
export function moveHighlight(current: number, count: number, delta: number): number {
  if (count <= 0) return 0;
  return ((current + delta) % count + count) % count;
}

/**
 * How far to scroll a list so the highlighted row is fully inside it.
 *
 * Re-exported from `mentions.ts` rather than reimplemented, and that is the decision rather than laziness: the arithmetic
 * carries a measured fix — `scrollIntoView` scrolls every scrollable ancestor, which here is the transcript, so a
 * keystroke in a helper jumped the whole reading area. One implementation, one bug report, one fix, and both pickers get
 * it. `mentions.test.ts` covers the arithmetic.
 */
export { scrollToShow } from "./mentions.ts";
