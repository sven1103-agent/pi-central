/**
 * The Live turn card: one fixed-height row, a trace mark, a failure badge, and the activity bar.
 *
 * The card's shape is the load-bearing property. It sits at the tail of a tail-pinned transcript, so anything that
 * changes its height moves the scroller's maximum by the same amount and slides the card out from under the pointer
 * that just clicked it — measured at 22px of glide over seven frames when an inline tool list used to open. These
 * tests therefore assert absence as much as presence: no expanding section, no inline tool rows, no banner, and a
 * stylesheet whose status row and bar cannot reflow.
 *
 * Falsification, each named test:
 *   - restoring an inline tool list fails "the card has no expanding section" and the two fixed-height style checks;
 *   - removing the warning badge, or counting only the current step, fails "the badge counts the whole turn";
 *   - making the trace mark a plain action instead of the panel's own icon fails "the trace mark is the app's icon";
 *   - unpinning the thinking brain from the reasoning phase fails "only thinking breathes".
 */
import { test, before, after } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { JSDOM } from "jsdom";
import { createServer } from "vite";
import { act, createElement } from "react";
import { renderToString } from "react-dom/server";
import { createRoot } from "react-dom/client";

const dom = new JSDOM("<!doctype html><html><body></body></html>", { url: "https://local.invalid/" });
globalThis.window = dom.window;
globalThis.document = dom.window.document;
Object.defineProperty(globalThis, "navigator", { value: dom.window.navigator, configurable: true });
globalThis.IS_REACT_ACT_ENVIRONMENT = true;

const css = readFileSync(new URL("../src/styles.css", import.meta.url), "utf8").replace(/\/\*[\s\S]*?\*\//g, "");
const rule = (selector) =>
  new RegExp(`(?:^|\\n)${selector.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}\\s*\\{([^}]*)\\}`).exec(css)?.[1] ?? "";

let server;
let LiveTurnCard;
let TranscriptView;
let applyRecord;
let emptyTranscript;

before(async () => {
  server = await createServer({
    root: new URL("..", import.meta.url).pathname,
    server: { middlewareMode: true },
    appType: "custom",
    logLevel: "error",
  });
  ({ LiveTurnCard } = await server.ssrLoadModule("/src/components/LiveTurn.tsx"));
  ({ TranscriptView } = await server.ssrLoadModule("/src/components/Transcript.tsx"));
  ({ applyRecord, emptyTranscript } = await server.ssrLoadModule("/src/transcript.ts"));
});

after(async () => {
  await server?.close();
});

const tool = (id, step, over = {}) => ({
  toolCallId: id,
  toolName: "read",
  args: { path: `src/${id}.ts` },
  result: "",
  isError: false,
  running: false,
  startedAt: 0,
  afterMessage: 1,
  step,
  ...over,
});

const render = (props) => new JSDOM(`<body>${renderToString(createElement(LiveTurnCard, props))}</body>`).window.document;

test("the card is one row: step, timer, status sentence, trace mark", () => {
  const doc = render({ step: 2, phase: "reasoning", startedAt: Date.now() - 72_900 });
  const card = doc.querySelector(".live-turn");
  assert.ok(card, "the card renders");
  assert.equal(card.getAttribute("aria-label"), "Step 2", "the step is named for assistive tech");
  assert.equal(card.querySelector(".live-turn-index-number").textContent, "2");
  assert.equal(card.querySelector(".live-turn-index-label").textContent, "Step");
  assert.match(card.querySelector(".live-turn-time").textContent, /1m 1[23]s/, "minute/second units");
  assert.equal(card.querySelector(".live-turn-status-text").textContent, "Thinking");
  assert.ok(card.querySelector(".live-turn-trace"), "the trace mark is in the row");
  assert.ok(!/Reasoning|Acting|Observing/.test(card.textContent), "no loop-phase vocabulary reaches the reader");
  assert.equal(doc.querySelector(".live-turn-phase"), null, "the phase stepper is gone");
  assert.equal(doc.querySelector(".live-turn-loop"), null);
});

test("without a recorded start time the card is honest and shows an em dash", () => {
  const doc = render({ step: 1, phase: "reasoning" });
  assert.equal(doc.querySelector(".live-turn-time").textContent.trim(), "—");
  assert.equal(doc.querySelector(".live-turn-time").getAttribute("aria-label"), "Elapsed time unavailable");
});

test("the card has no expanding section, so it cannot change height", () => {
  // Every mode prop is passed at once: if any of them still selected a list, this is the assertion that would catch it.
  for (const mode of ["calm", "tools"]) {
    const doc = render({
      step: 3,
      phase: "acting",
      startedAt: Date.now(),
      mode,
      onModeChange: () => {},
      toolCalls: [tool("one", 3, { running: true }), tool("two", 3, { toolName: "bash", isError: true })],
    });
    const card = doc.querySelector(".live-turn");
    assert.equal(doc.querySelector(".live-turn-tools"), null, `no inline tool list in ${mode}`);
    assert.equal(doc.querySelector(".live-turn-mode-toggle"), null, `no density toggle in ${mode}`);
    assert.equal(doc.querySelectorAll(".live-turn-tool").length, 0, "no per-call rows");
    assert.equal(card.querySelectorAll("button").length, 1, "the only control is the trace mark");
  }
});

test("the trace mark is the app's own icon and opens the trace", () => {
  const container = document.createElement("div");
  document.body.appendChild(container);
  const root = createRoot(container);
  const opened = [];
  try {
    act(() => {
      root.render(createElement(LiveTurnCard, { step: 1, phase: "acting", startedAt: Date.now(), onOpenTrace: () => opened.push("trace") }));
    });
    const mark = container.querySelector(".live-turn-trace");
    assert.ok(mark, "the trace mark renders");
    assert.equal(mark.getAttribute("aria-label"), "Open the trace for this turn", "it carries a spoken name");
    assert.ok(mark.getAttribute("title"), "and an OS tooltip");
    // The ledger mark from `mode-trace`: a picture, not a codepoint, and the same one the right bar shows.
    const paths = mark.querySelectorAll("svg path");
    assert.equal(paths.length, 3, "three ledger rules, like the bar item it repeats");
    act(() => mark.click());
    assert.deepEqual(opened, ["trace"], "a click opens the trace");
  } finally {
    act(() => root.unmount());
    container.remove();
  }
});

test("the badge counts the whole turn, not just the current step", () => {
  const doc = render({
    step: 4,
    phase: "reasoning",
    startedAt: Date.now(),
    toolCalls: [
      tool("early", 1, { isError: true }),
      tool("middle", 2, { unfinished: true }),
      tool("now", 4, { running: true }),
    ],
    onOpenTrace: () => {},
  });
  const card = doc.querySelector(".live-turn");
  assert.match(card.className, /has-warning/);
  const badge = card.querySelector(".live-turn-warn");
  assert.ok(badge, "a warning badge is present");
  assert.equal(badge.querySelector(".live-turn-warn-count").textContent, "2", "1 failed + 1 unfinished, across steps");
  assert.match(badge.textContent, /2 tool calls in this turn failed/, "the sentence is the accessible name");
});

test("a clean turn shows no badge and no warning colour", () => {
  const doc = render({ step: 2, phase: "acting", startedAt: Date.now(), toolCalls: [tool("ok", 2, { result: "fine" })] });
  const card = doc.querySelector(".live-turn");
  assert.equal(card.querySelector(".live-turn-warn"), null);
  assert.ok(!/has-warning/.test(card.className));
});

test("with failures, the trace mark opens the first failed call instead of the bare trace", () => {
  const container = document.createElement("div");
  document.body.appendChild(container);
  const root = createRoot(container);
  const opened = [];
  try {
    act(() => {
      root.render(
        createElement(LiveTurnCard, {
          step: 2,
          phase: "acting",
          startedAt: Date.now(),
          toolCalls: [tool("fine", 2, {}), tool("broken", 2, { isError: true })],
          onOpenTrace: () => opened.push("trace"),
          onOpenTool: (id) => opened.push(id),
        }),
      );
    });
    act(() => container.querySelector(".live-turn-trace").click());
    assert.deepEqual(opened, ["broken"], "a warning means 'show me what broke'");
  } finally {
    act(() => root.unmount());
    container.remove();
  }
});

test("only thinking breathes; a tool in flight leaves the brain off", () => {
  const thinking = render({ step: 1, phase: "reasoning", startedAt: Date.now() });
  assert.ok(thinking.querySelector(".live-turn-brain.is-breathing"), "reasoning lights and pulses the brain");

  const acting = render({ step: 1, phase: "acting", startedAt: Date.now() });
  assert.equal(acting.querySelector(".live-turn-brain"), null, "a running tool is not thinking");
  assert.ok(acting.querySelector(".live-turn-cog"), "the cog stands in, static");
  assert.equal(acting.querySelector(".is-breathing"), null, "nothing else pulses");
});

test("the stylesheet keeps the card's height fixed and breathes only the brain", () => {
  const card = rule(".live-turn");
  assert.match(card, /position:\s*relative/, "the activity bar is positioned against the card");
  assert.match(card, /overflow:\s*hidden/, "the travelling segment is clipped by the card's corner");
  assert.match(rule(".live-turn-status"), /height:\s*24px/, "the status row cannot reflow as the sentence changes");
  assert.match(rule(".live-turn-status-text"), /white-space:\s*nowrap/);
  assert.match(rule(".live-turn-status-text"), /text-overflow:\s*ellipsis/);

  assert.ok(!/\.live-turn-tools\b/.test(css), "the inline list's rules are gone");
  assert.ok(!/\.live-turn-mode-toggle\b/.test(css), "the density toggle's rules are gone");
  assert.ok(!/\.live-turn-phase\b/.test(css), "the phase stepper's rules are gone");

  const breathe = /(?:^|\n)\.live-turn-brain\.is-breathing\s*\{([^}]*)\}/.exec(css)?.[1] ?? "";
  assert.match(breathe, /animation:\s*live-turn-think/);
  assert.match(breathe, /color:\s*var\(--brand\)/, "the pulse is the logo green");
  assert.match(css, /@keyframes live-turn-think/);
  assert.ok(!/@keyframes\s+live-turn-pulse/.test(css), "the old phase pulse is gone");
});

test("the activity bar is a travelling segment in the brand colour", () => {
  const track = rule(".live-turn::before");
  assert.match(track, /position:\s*absolute/);
  assert.match(track, /background:\s*rgba\(63, 163, 131/, "the track is the brand green at low alpha");
  const segment = rule(".live-turn::after");
  assert.match(segment, /background:\s*var\(--brand\)/, "the travelling segment is the brand token");
  assert.match(segment, /animation:\s*live-turn-activity/);
  assert.match(segment, /transform:\s*translateX/, "it travels by transform, not by animating `left`");
  assert.ok(!/left:\s*\d+%/.test(segment), "no layout property is animated");
  assert.match(
    css,
    /@keyframes live-turn-activity\s*\{\s*0%\s*\{\s*transform:\s*translateX\(-100%\);\s*\}\s*100%\s*\{\s*transform:\s*translateX\(300%\);\s*\}\s*\}/,
  );
  assert.match(css, /--brand:\s*#3fa383/, "the bar, the brain and the logo share one token");
});

test("reduced motion stops the bar and places it where it is still visible", () => {
  const block = /@media \(prefers-reduced-motion: reduce\)\s*\{[^}]*\.live-turn::after\s*\{([^}]*)\}/.exec(css)?.[1] ?? "";
  assert.match(block, /animation:\s*none/);
  assert.match(block, /transform:\s*translateX\(100%\)/, "parked mid-track, not off the left edge where nothing shows");
  const brain = /@media \(prefers-reduced-motion: reduce\)\s*\{[^}]*\.live-turn-brain\.is-breathing\s*\{([^}]*)\}/.exec(css)?.[1] ?? "";
  assert.match(brain, /animation:\s*none/);
  assert.match(brain, /color:\s*var\(--brand\)/, "still lit, so the state is still visible");
});

test("the transcript shows the assistant working in its bubble during a live turn", () => {
  const waiting = renderToString(
    createElement(TranscriptView, {
      transcript: {
        messages: [
          {
            id: "m0",
            role: "user",
            blocks: [{ kind: "text", text: "Check the spacing.", complete: true }],
            complete: true,
            streaming: false,
          },
        ],
        tools: [],
        liveRun: { startedAt: Date.now(), step: 1, phase: "reasoning" },
      },
      busy: true,
      sessionId: "s1",
      sessionLabel: "review-ui",
    }),
  );
  const waitingDoc = new JSDOM(`<body>${waiting}</body>`).window.document;
  const pending = waitingDoc.querySelector(".turn-assistant.is-answering .answering-dots .typing-loader");
  assert.ok(pending, "an empty assistant bubble carries the animated dots in its second row while the turn is active");
  assert.equal(waitingDoc.querySelector(".turn-assistant.is-answering .role")?.textContent, "Assistant");
  assert.doesNotMatch(waitingDoc.querySelector(".turn-assistant.is-answering")?.textContent ?? "", /working/i);

  const streaming = renderToString(
    createElement(TranscriptView, {
      transcript: {
        messages: [
          {
            id: "m0",
            role: "user",
            blocks: [{ kind: "text", text: "Check the spacing.", complete: true }],
            complete: true,
            streaming: false,
          },
          {
            id: "m1",
            role: "assistant",
            blocks: [{ kind: "text", text: "Looking now", complete: false }],
            complete: false,
            streaming: true,
          },
        ],
        tools: [],
      },
      busy: true,
      sessionId: "s1",
      sessionLabel: "review-ui",
    }),
  );
  const streamingDoc = new JSDOM(`<body>${streaming}</body>`).window.document;
  assert.ok(streamingDoc.querySelector(".turn-assistant .typing-loader"), "a streaming assistant bubble shows the dots too");
  assert.match(streamingDoc.querySelector(".turn-assistant .role-status")?.textContent ?? "", /responding/);
  assert.equal(streamingDoc.querySelector(".turn-assistant.is-answering"), null, "no second assistant bubble is added beside the streaming one");

  assert.match(css, /\.typing-loader[^{]*\{[^}]*animation:\s*bblFadInOut/);
  assert.match(css, /@keyframes bblFadInOut/);
});

test("the transcript renders no failure banner and no settled tool rows", () => {
  const fold = (records, seed = emptyTranscript()) => records.reduce(applyRecord, seed);
  const transcript = fold([
    { type: "agent_start" },
    { type: "turn_start" },
    { type: "message_end", message: { role: "user", content: [{ type: "text", text: "Do the work" }] } },
    { type: "tool_execution_start", toolCallId: "t1", toolName: "bash", args: { command: "false" } },
    { type: "tool_execution_end", toolCallId: "t1", result: "boom", isError: true },
    { type: "agent_settled", aborted: false },
  ]);
  const html = renderToString(
    createElement(TranscriptView, { transcript, busy: false, sessionId: "s1", sessionLabel: "s1", onOpenTool: () => {} }),
  );
  const doc = new JSDOM(`<body>${html}</body>`).window.document;
  assert.equal(doc.querySelector(".turn-failure"), null, "no failure banner in the conversation");
  assert.equal(doc.querySelector(".activity"), null, "no inline tool rows");
  assert.equal(doc.querySelector(".live-turn"), null, "and no live card once the run has settled");
  assert.match(doc.body.textContent, /Do the work/, "the conversation itself still renders");
});
