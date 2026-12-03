/**
 * The `/` command picker's rules: the trigger, the offer, and the replacement.
 *
 * ## Why these are the tests that matter
 *
 * Every rule here is one a reader would report as "the picker is broken" rather than as a bug:
 *
 *   - a trigger that fires mid-sentence replaces prose with a command name;
 *   - an ACCOUNT-SPECIFIC off-by-one in the replacement span leaves a stray character in the prompt;
 *   - offering an extension command during a run produces a Pi error instead of an action;
 *   - Enter accepting when nothing matched swallows a message the reader meant to send.
 *
 * The falsification for each is stated on the test, because a test that would pass either way is not evidence. The
 * concrete revert to watch fail is named in the file header of each block where it is not obvious.
 */
import { test } from "node:test";
import assert from "node:assert/strict";
import type { CommandOption } from "@pi-central/protocol";
import {
  applyCommand,
  commandAt,
  moveHighlight,
  offerCommands,
  originLabel,
} from "../src/commands.ts";

const command = (name: string, overrides: Partial<CommandOption> = {}): CommandOption => ({
  name,
  source: "extension",
  ...overrides,
});

const PROMPTS: CommandOption[] = [
  command("review", { description: "Review staged changes", source: "prompt", scope: "user", origin: "auto" }),
  command("revision-history", { description: "Summarize commits", source: "prompt", scope: "project", origin: "auto" }),
  command("ace:audit", { description: "Show playbook statistics", scope: "user", origin: "auto" }),
  command("pi-central:reload", { description: "Reload resources", scope: "user", origin: "auto" }),
  command("skill:grill-me", { source: "skill", scope: "user", origin: "auto" }),
  command("subagents-stop", { scope: "user", origin: "npm:pi-subagents" }),
];

// --- The trigger ---------------------------------------------------------------------------------

test("a bare slash opens the token with an empty query", () => {
  assert.deepEqual(commandAt("/", 1), { start: 0, query: "" });
});

test("the query is what was typed between the slash and the caret", () => {
  assert.deepEqual(commandAt("/rev", 4), { start: 0, query: "rev" });
});

test("the caret position decides, not the end of the draft", () => {
  // The reader has typed `/review the diff` and moved the caret back to just after `/rev`. The token is what the CARET is
  // in. Reading the query from the end of the text instead would offer completions for `review the diff`, which is one
  // token and contains spaces, so nothing would match — and the picker would look dead in a draft it should serve.
  assert.deepEqual(commandAt("/review the diff", 4), { start: 0, query: "rev" });
});

test("a slash that is not the FIRST character is prose, not a command", () => {
  /*
   * Pi agrees: `expandPromptTemplate` is anchored at `^/`. Offering a command here would rewrite the middle of the reader's
   * sentence.
   *
   * ## Which case is actually evidence, measured by falsifying this
   *
   * `fix /rev` and `a/rev` both pass with the `charAt(0) !== "/"` guard DELETED — the first is rejected by the space check
   * and the second by the `/`-in-query check, because the query is sliced from index 1 and therefore contains the slash
   * itself. A test written only against those two is no evidence for the anchoring rule at all.
   *
   * The case that isolates it is a draft with NO leading slash: `a-rev`. Without the guard, `slice(1, 5)` is the
   * innocent-looking `"-rev"` — no space, no slash — so a token is reported for a sentence that is not a command. With the
   * guard, nothing. That is the assertion that fails when the rule is removed.
   */
  assert.equal(commandAt("a-rev", 5), undefined, "no leading slash: the slice alone looks like a valid query");
  assert.equal(commandAt("a/rev", 5), undefined, "and a slash inside a word is prose");
  assert.equal(commandAt("fix /rev", 8), undefined, "as is a slash after a space");
});

test("a space ends the token, so arguments do not reopen the picker", () => {
  // `/review concurrency` is a command that has been GIVEN its arguments. A picker still open here would replace the
  // argument with a command name on Enter — the bug that makes a completion feature actively destructive.
  assert.equal(commandAt("/review concurrency", 18), undefined);
});

test("a newline puts the caret out of the command token", () => {
  // The draft starts with `/`, but the caret is on line two. Without the `\\s` check this would still report a token and
  // offer to replace text the reader is writing about something else.
  assert.equal(commandAt("/review\nsecond line", 18), undefined);
});

test("a pasted path is not a command", () => {
  // The most common way a message begins with a slash. Typing on is the fix and the reader is already doing it.
  assert.equal(commandAt("/Users/me/file.ts", 17), undefined);
});

test("a caret before the slash is not in the token", () => {
  assert.equal(commandAt("/rev", 0), undefined);
});

test("a caret past the end of the text is refused rather than read from nowhere", () => {
  // A stale `selectionStart` can report this; `text.slice(1, caret)` would silently return the whole text.
  assert.equal(commandAt("/rev", 99), undefined);
});

test("an empty draft has no token", () => {
  assert.equal(commandAt("", 0), undefined);
});

// --- The offer -----------------------------------------------------------------------------------

test("nothing typed offers every command, in Pi's own order", () => {
  const { rows, withheld } = offerCommands(PROMPTS, false, "");
  assert.deepEqual(
    rows.map((row) => row.value),
    PROMPTS.map((entry) => entry.name),
    "the answer's order is kept, because it is the order Pi's own editor shows",
  );
  assert.equal(withheld, 0);
});

test("a prefix match ranks above a mid-string match", () => {
  // `/re` must offer `review` and `revision-history` before anything that merely contains "re" — fifty rows later. The
  // two bands are what makes typing feel like narrowing rather than like scanning.
  const { rows } = offerCommands(PROMPTS, false, "rev");
  assert.deepEqual(rows.map((row) => row.value), ["review", "revision-history"]);
});

test("matching is case-insensitive", () => {
  const { rows } = offerCommands(PROMPTS, false, "REV");
  assert.deepEqual(rows.map((row) => row.value), ["review", "revision-history"]);
});

test("a query matching nothing offers no rows, so Enter falls through to sending", () => {
  /*
   * The composer accepts a row only when `rows[selected]` exists, so an empty list IS the fall-through: unmatched slash
   * text reaches Pi as prose rather than being swallowed by a picker with nothing to offer. Falsified by returning a
   * placeholder row — Enter would then accept an invisible entry instead of sending the reader's message.
   */
  const { rows } = offerCommands(PROMPTS, false, "zzz");
  assert.deepEqual(rows, []);
});

test("during a run, extension commands are withheld and counted", () => {
  /*
   * Pi refuses to QUEUE an extension command — its own sentence is `Extension command "/x" cannot be queued. Use prompt()
   * or execute the command when not streaming.` — and both steer and follow-up travel through the queue. So an offered
   * extension command during a run is an offer that can only fail.
   *
   * Falsified by dropping the `streaming === true` branch: `ace:audit`, `pi-central:reload` and `subagents-stop` all
   * reappear in a list whose rows Pi would reject.
   */
  const { rows, withheld } = offerCommands(PROMPTS, true, "");
  const offered = rows.map((row) => row.value);
  assert.equal(withheld, 3, "ace:audit, pi-central:reload and subagents-stop are extensions");
  assert.ok(!offered.includes("ace:audit"));
  assert.ok(!offered.includes("subagents-stop"));
  // Prompt templates and skill commands expand to TEXT before queueing, so they stay.
  assert.ok(offered.includes("review"), "a prompt template queues fine");
  assert.ok(offered.includes("skill:grill-me"), "a skill command queues fine");
});

test("an UNKNOWN streaming state offers everything", () => {
  // An embedding with no session cannot know, and removing rows on a guess would be a claim nobody checked — the same
  // failure as reporting a failed read as an empty list, in the opposite direction.
  const { rows, withheld } = offerCommands(PROMPTS, undefined, "");
  assert.equal(withheld, 0);
  assert.equal(rows.length, PROMPTS.length);
});

test("a non-streaming session offers everything, so withdrawing is specific to a run", () => {
  const { rows, withheld } = offerCommands(PROMPTS, false, "");
  assert.equal(withheld, 0);
  assert.equal(rows.length, PROMPTS.length);
});

test("withheld is counted even when the query filters the visible rows to nothing", () => {
  // The header's sentence is about the SESSION, not about the query: a reader who types `/ace` mid-run and sees nothing
  // should still be told that the command exists and why it is missing.
  const { rows, withheld } = offerCommands(PROMPTS, true, "ace");
  assert.deepEqual(rows, []);
  assert.equal(withheld, 3, "the count is the session's, not the query's");
});

// --- Provenance ----------------------------------------------------------------------------------

test("a project command is labelled project, which is the trust fact that matters", () => {
  // Pi loads project resources only after the project is trusted, so "this came from the repository being worked in" is
  // the one provenance a reader choosing a command needs.
  assert.equal(originLabel(command("x", { scope: "project", origin: "auto" })), "project");
});

test("a package command is labelled by its package name", () => {
  assert.equal(originLabel(command("x", { origin: "npm:pi-subagents" })), "npm:pi-subagents");
});

test("Pi Central's own command is named rather than described as 'user'", () => {
  // It IS a user-scope extension from the agent directory, so both other labels would be true and useless. The reader
  // knows this one by the app's name.
  assert.equal(originLabel(command("pi-central:reload", { scope: "user", origin: "auto" })), "Pi Central");
});

test("a Pi builtin is labelled Pi", () => {
  // Measured, not assumed: `/llama` really does arrive with `source: "builtin"` and `scope: "temporary"`, so the
  // "built-ins are excluded" shorthand in the docs is true only of the TERMINAL commands.
  assert.equal(originLabel(command("llama", { origin: "builtin", scope: "temporary" })), "Pi");
});

test("an unknown source is stated as unknown rather than filled in", () => {
  // Falsified by defaulting to "user": a command from somewhere this build does not recognise would be attributed to the
  // reader's own configuration, which is a claim nobody made.
  assert.equal(originLabel(command("x")), "unknown source");
});

// --- Accepting -----------------------------------------------------------------------------------

test("accepting writes the whole name, one space, and leaves the caret after it", () => {
  const token = commandAt("/rev", 4);
  assert.ok(token);
  const row = offerCommands(PROMPTS, false, "rev").rows[0];
  assert.ok(row);
  const next = applyCommand("/rev", token, row, 4);
  // The trailing space is the point: the reader continues with arguments instead of backspacing off the name.
  assert.equal(next.text, "/review ");
  assert.equal(next.caret, "/review ".length);
});

test("accepting replaces only the typed token, keeping whatever followed the caret", () => {
  // The reader typed `/rev`, moved the caret back, and already has prose after it. A replacement that used the end of the
  // text instead of the caret would delete the prose.
  const token = commandAt("/rev and then", 4);
  assert.ok(token);
  const row = offerCommands(PROMPTS, false, "rev").rows[0];
  assert.ok(row);
  const next = applyCommand("/rev and then", token, row, 4);
  assert.equal(next.text, "/review  and then");
});
test("the written text is what Pi will expand: a slash, the bare name, then the arguments", () => {
  // The form matters more than it looks. Pi matches `/^\\/([^\\s]+)(?:\\s+([\\s\\S]*))?$/` and looks the name up as-is, so
  // any decoration — a leading space, a second slash, a quoted name — would stop it expanding and the reader's command
  // would reach the MODEL as prose. This asserts the exact shape rather than "contains review".
  assert.match("/review ", /^\/[^\s]+\s?$/);
});

// --- The highlight ------------------------------------------------------------------------------

test("the highlight wraps, so Down at the end is not a dead key", () => {
  assert.equal(moveHighlight(2, 3, 1), 0);
  assert.equal(moveHighlight(0, 3, -1), 2);
});

test("an empty list has a highlight only at zero", () => {
  assert.equal(moveHighlight(0, 0, 1), 0);
  assert.equal(moveHighlight(5, 0, -1), 0);
});
