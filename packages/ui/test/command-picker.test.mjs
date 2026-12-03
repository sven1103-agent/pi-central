/**
 * The command picker's rendered markup, and the Escape ladder it joins (issue #326).
 *
 * The trigger, the offer and the replacement are pure functions and are covered in `commands.test.ts`. This file checks the
 * three things only a render can show:
 *
 *   1. the result list is a `listbox` wired for a keyboard, so the caret never leaves the field;
 *   2. the four states that LOOK alike but mean different things are distinguishable in the markup — asking, none,
 *      failed, and no-match — which is the failure this codebase keeps writing modules to prevent;
 *   3. Escape closes this picker before it considers stopping a run.
 */
import { test, before, after } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { JSDOM } from "jsdom";
import { createServer } from "vite";
import { createElement } from "react";
import { renderToString } from "react-dom/server";

const dom = new JSDOM("<!doctype html><html><body></body></html>", { url: "https://local.invalid/" });
globalThis.window = dom.window;
globalThis.document = dom.window.document;
Object.defineProperty(globalThis, "navigator", { value: dom.window.navigator, configurable: true });

let server, CommandPicker, escalation;

before(async () => {
  server = await createServer({
    root: new URL("..", import.meta.url).pathname,
    server: { middlewareMode: true },
    appType: "custom",
    logLevel: "error",
  });
  ({ CommandPicker } = await server.ssrLoadModule("/src/components/CommandPicker.tsx"));
  ({ escalation } = await server.ssrLoadModule("/src/queue.ts"));
});

after(async () => {
  await server?.close();
});

const rows = [
  {
    value: "review",
    command: { name: "review", description: "Review staged changes", source: "prompt", scope: "user" },
    origin: "user",
  },
  {
    value: "revision-history",
    command: { name: "revision-history", description: "Summarize the commits", source: "prompt", scope: "project" },
    origin: "project",
  },
  {
    // No description: legal in Pi, and the row must still render — a command the reader can run that reads vaguely is
    // still a command.
    value: "ace:audit",
    command: { name: "ace:audit", source: "extension", scope: "user" },
    origin: "user",
  },
];

/**
 * Render the picker, with SSR's comment markers removed.
 *
 * React separates adjacent expressions with `<!-- -->`, so a regex written against the source text matches nothing.
 * Stripping them once here keeps every assertion about the MARKUP rather than about React's serialisation.
 */
function render(overrides = {}) {
  return renderToString(
    createElement(CommandPicker, {
      rows,
      withheld: 0,
      loading: false,
      error: undefined,
      emptyReason: "This session reports no extension commands, prompt templates or skills.",
      hasCommands: true,
      selected: 0,
      onChoose: () => {},
      onRetry: () => {},
      ...overrides,
    }),
  ).replace(/<!-- -->/g, "");
}

// --- The listbox ---------------------------------------------------------------------------------

test("the list is a listbox with one option marked current", () => {
  /*
   * `role="listbox"` with `aria-activedescendant` on the input is the shape that says "focus stays in the field, one
   * option is current". A real menu would move focus out and take the caret with it, which for a completion affordance is
   * the whole feature gone.
   */
  const html = render({ selected: 1 });
  assert.match(html, /role="listbox"/);
  assert.match(html, /aria-label="Commands"/, "the list names itself");
  assert.equal([...html.matchAll(/role="option"/g)].length, 3);
  assert.match(html, /aria-selected="true"[^>]*class="mention-option is-selected/, "the current one is marked twice");
  assert.equal([...html.matchAll(/aria-selected="true"/g)].length, 1, "exactly one, or the highlight is meaningless");
});

test("a row shows the slash-prefixed name, its description, and where it came from", () => {
  /*
   * Three facts, and each is a different question: WHAT do I type, WHAT does it do, and WHOSE is it. The third matters
   * most for a project command, because Pi loads project resources only after the project is trusted.
   */
  const html = render();
  assert.match(html, /\/review</, "the name as the reader will type it, with the slash");
  assert.match(html, /Review staged changes/, "the description");
  assert.match(html, /command-origin">project</, "and a project command says so");
});

test("a command with no description still renders, because it still runs", () => {
  // Pi allows an extension command registered without a description. Hiding such a row would remove a command the reader
  // can run on the grounds that it is not pretty.
  const html = render();
  assert.match(html, /\/ace:audit</);
});

test("the header states how many of how many, so a filtered list has a denominator", () => {
  assert.match(render(), /mention-count">3 of 3</);
});

// --- The four states that must not collapse ------------------------------------------------------

test("a list that has not been answered yet says Checking…", () => {
  // "Something is coming" — distinct from "there is nothing". Collapsing the two tells the reader to give up on an answer
  // that is in flight.
  const html = render({ rows: [], loading: true });
  assert.match(html, /Checking…/);
  assert.ok(!/No match/.test(html));
});

test("an empty session names the reason, and does not read as a failed fetch", () => {
  const html = render({ rows: [], loading: false, hasCommands: false });
  assert.match(html, /no extension commands, prompt templates or skills/);
  assert.ok(!/Could not read/.test(html), "an empty answer is not a failure");
});

test("the empty state also says that slash text still reaches the model", () => {
  /*
   * The fact that makes typing on safe. Without it a reader who typed `/review` into a session with no commands would
   * reasonably assume their message was refused, when Pi simply expands nothing and sends it as prose.
   */
  const html = render({ rows: [], loading: false, hasCommands: false });
  assert.match(html, /ordinary text/);
});

test("a query that matches nothing says No match, and does not explain the session", () => {
  // The reason belongs to the session and would be an answer to a question the reader did not ask.
  const html = render({ rows: [], loading: false, hasCommands: true });
  assert.match(html, /No match/);
  assert.ok(!/no extension commands/.test(html));
});

test("a failure is reported with a retry, and never as an empty list", () => {
  /*
   * C14's family: "there are none" and "I could not ask" are opposite claims. Falsified by rendering the rows branch on an
   * error — a stale list from an earlier successful read would then be shown as if it were current.
   */
  const html = render({ rows: [], error: "this session is not running" });
  assert.match(html, /Could not read the command list/);
  assert.match(html, /this session is not running/);
  assert.match(html, /Try again/);
});

// --- The withheld line ---------------------------------------------------------------------------

test("withheld commands are stated in one quiet sentence, with the reason", () => {
  /*
   * Pi refuses to QUEUE an extension command and both steer and follow-up go through the queue, so during a run those
   * rows are not offered at all. Without this line the list would simply be shorter, which reads as a fault rather than as
   * a rule.
   */
  const html = render({ withheld: 2 });
  assert.match(html, /2 extension commands not offered while a run is in flight/);
  assert.match(html, /refuses to queue/);
});

test("the withheld sentence is singular for one, and absent for none", () => {
  assert.match(render({ withheld: 1 }), /1 extension command not offered/);
  assert.ok(!/mention-note/.test(render({ withheld: 0 })), "nothing withheld, nothing to say");
});

test("the withheld count explains a list that a query filtered away entirely", () => {
  // A reader who types `/ace` mid-run sees no rows. The sentence is about the SESSION, so it is still true and still
  // needed — it is what says the command exists rather than that the name is wrong.
  const html = render({ rows: [], withheld: 3, hasCommands: true });
  assert.match(html, /3 extension commands not offered/);
});

// --- The styles ---------------------------------------------------------------------------------

test("the selected row is marked by a LEFT RULE as well as a tint, so forced-colors cannot hide it", () => {
  // The tint is invisible in a palette that flattens colours; the rule is not. Same rule as the mention picker's, and this
  // asserts the command picker inherited it rather than defining a second convention.
  const css = readFileSync(new URL("../src/styles.css", import.meta.url), "utf8").replace(/\/\*[\s\S]*?\*\//g, "");
  const selected = /\.mention-option\.is-selected\s*\{([^}]*)\}/.exec(css)?.[1] ?? "";
  assert.match(selected, /background:/, "a tint");
  assert.match(selected, /border-left-color:/, "…and a rule that survives a palette which drops the tint");
  assert.equal(/\.command-row\b/.test(css), false, "no second row convention: the picker reuses .mention-option");
});

// --- The Escape ladder ---------------------------------------------------------------------------

test("Escape closes the COMMAND picker before it considers stopping a run", () => {
  /*
   * The ladder in `queue.ts`, extended rather than re-implemented. Falsified by leaving `commandPickerOpen` out of the
   * argument list in the composer: Escape while typing `/` would then fall through to `clear-and-stop` during a run, which
   * aborts the session instead of dismissing a list.
   */
  assert.equal(escalation({ sheetOpen: false, commandPickerOpen: true, streaming: true }), "close-picker");
  assert.equal(escalation({ sheetOpen: false, commandPickerOpen: true, streaming: false }), "close-picker");
  // And with it closed, the older steps are unchanged.
  assert.equal(escalation({ sheetOpen: false, commandPickerOpen: false, streaming: true }), "clear-and-stop");
  assert.equal(escalation({ sheetOpen: false, commandPickerOpen: false, streaming: false }), "noop");
  assert.equal(escalation({ sheetOpen: true, commandPickerOpen: false, streaming: true }), "close-sheet");
});

test("the two pickers have separate steps, so dismissing one cannot dismiss the other", () => {
  // Both can be open in principle — a draft beginning with `/` that also contains an `@` mention — and one flag for both
  // would make Escape close an unspecified one.
  assert.equal(escalation({ sheetOpen: false, pickerOpen: true, commandPickerOpen: false, streaming: true }), "close-picker");
  assert.equal(escalation({ sheetOpen: false, pickerOpen: false, commandPickerOpen: true, streaming: true }), "close-picker");
  // A command token begins the draft, so in practice only one is open — but the ladder must not depend on that.
  assert.equal(escalation({ sheetOpen: false, pickerOpen: true, commandPickerOpen: true, streaming: true }), "close-picker");
});
