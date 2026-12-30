/**
 * The first-prompt surface: one automatic start, explicit alternatives, and a transcript-driven move.
 *
 * Falsification: remove the startup claim and its guard tests fail; make the actions inert and the
 * interactive test fails; centre from the send click rather than the transcript and the reducer-backed
 * render test fails; remove the grid transition and the stylesheet contract fails.
 */
import { test, before, after } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { JSDOM } from "jsdom";
import { createServer } from "vite";
import { createElement } from "react";
import { renderToString } from "react-dom/server";
import { claimStartupScratch, STARTUP_SCRATCH_KEY, windowNameStorage } from "../src/startup-scratch.ts";
import { seedTranscript } from "../src/transcript.ts";

const dom = new JSDOM("<!doctype html><html><body></body></html>", { url: "https://local.invalid/" });
globalThis.window = dom.window;
globalThis.document = dom.window.document;
Object.defineProperty(globalThis, "navigator", { value: dom.window.navigator, configurable: true });
globalThis.IS_REACT_ACT_ENVIRONMENT = true;

let server;
let Composer;
let StartLanding;
let TranscriptView;
let initialState;
let act;
let createRoot;

before(async () => {
  server = await createServer({
    root: new URL("..", import.meta.url).pathname,
    server: { middlewareMode: true },
    appType: "custom",
    logLevel: "error",
  });
  ({ Composer } = await server.ssrLoadModule("/src/components/Composer.tsx"));
  ({ StartLanding } = await server.ssrLoadModule("/src/components/StartLanding.tsx"));
  ({ TranscriptView } = await server.ssrLoadModule("/src/components/Transcript.tsx"));
  ({ initialState } = await server.ssrLoadModule("/src/store.ts"));
  ({ act } = await import("react"));
  ({ createRoot } = await import("react-dom/client"));
});

after(async () => {
  await server?.close();
});

function storage() {
  const values = new Map();
  return {
    values,
    getItem: (key) => values.get(key) ?? null,
    setItem: (key, value) => values.set(key, value),
  };
}

test("only the first eligible empty snapshot can claim the automatic scratch start", () => {
  const mark = storage();
  const eligible = { ready: true, liveCount: 0, setupBlocked: false };
  assert.equal(claimStartupScratch(eligible, mark), true);
  assert.equal(mark.getItem(STARTUP_SCRATCH_KEY), "requested");
  assert.equal(claimStartupScratch(eligible, mark), false, "a reload must not duplicate the in-flight start");
  assert.equal(claimStartupScratch(eligible, storage()), true, "a new window has its own tab-scoped mark");
});

test("the window-name mark still prevents a duplicate when web storage is denied", () => {
  window.name = "";
  const secondary = windowNameStorage();
  const eligible = { ready: true, liveCount: 0, setupBlocked: false };
  assert.equal(claimStartupScratch(eligible, storage(), secondary), true);
  assert.equal(secondary.getItem(STARTUP_SCRATCH_KEY), "requested");
  assert.equal(
    claimStartupScratch(eligible, storage(), secondary),
    false,
    "an empty replacement for denied sessionStorage must not erase the tab's second mark",
  );
  window.name = "";
  assert.equal(claimStartupScratch(eligible, storage(), windowNameStorage()), true, "a new window starts clean");
});

test("loading, existing sessions, and setup screens never claim an automatic start", () => {
  for (const facts of [
    { ready: false, liveCount: 0, setupBlocked: false },
    { ready: true, liveCount: 1, setupBlocked: false },
    { ready: true, liveCount: 0, setupBlocked: true },
  ]) {
    const mark = storage();
    assert.equal(claimStartupScratch(facts, mark), false);
    assert.equal(mark.values.size, 0, "a refused claim leaves no mark that could suppress a later valid start");
  }
});

test("the shell spends its first-snapshot check through the guarded start callback", () => {
  const source = readFileSync(new URL("../src/App.tsx", import.meta.url), "utf8")
    .replace(/\/\*[\s\S]*?\*\//g, "");
  assert.match(source, /startupSnapshotChecked\.current = true/);
  assert.match(source, /\{ ready: state\.ready, liveCount: state\.live\.length, setupBlocked \}/);
  assert.match(source, /updateMarks,\s*startupWindowMark,/);
  assert.match(source, /if \(claimStartupScratch[\s\S]*?\) \{\s*onStartSession\(\);\s*\}/);
});

function session(overrides = {}) {
  return {
    id: "s1",
    name: "Scratch session",
    cwd: "/Users/you/.local/share/pi-central/workspaces/s1",
    state: "idle",
    mode: "sandboxed",
    isolation: "sandbox-exec",
    command: "safehouse -- pi --mode rpc",
    scratch: true,
    messageCount: 0,
    pending: 0,
    contextPercent: null,
    tokensTotal: null,
    cost: null,
    dialogs: [],
    warnings: [],
    startedAt: 0,
    ...overrides,
  };
}

function composerProps(overrides = {}) {
  return {
    session: session(),
    state: initialState(),
    unavailableReason: undefined,
    onSend() {},
    onClearQueueAndStop() {},
    onRestored() {},
    restored: [],
    draft: "",
    onDraftChange() {},
    ...overrides,
  };
}

test("the first-prompt composer offers the scratch explanation without repeating the rail's start actions", () => {
  const html = renderToString(createElement(Composer, composerProps({ start: true })));
  assert.match(html, /composer is-start/);
  assert.match(html, /<h2 class="start-title">How can I help you today\?<\/h2>/);
  assert.match(html, /placeholder="Send a prompt…"/);
  assert.match(html, /This scratch workspace is ready\. Files this session writes stay here\./);
  assert.ok(!html.includes("New session"), "the rail already offers that action; repeating it beside a fresh session is noise");
  assert.ok(!html.includes("Open in a directory…"), "the rail already has the directory entry point");
  assert.ok(!html.includes("start-actions"));
  assert.ok(!html.includes("composer-chrome"), "the dock's follow and command chrome stays out of the invitation");

  const docked = renderToString(createElement(Composer, composerProps({ start: false })));
  assert.ok(!docked.includes("start-title"), "the title leaves with the empty first-prompt surface");
});

test("the first-prompt surface carries the model and thinking choices until the session is ready", () => {
  const choices = createElement("div", { className: "choice-probe" }, "model and thinking controls");
  const ready = renderToString(createElement(Composer, composerProps({ start: true, startChoices: choices })));
  assert.match(ready, /class="start-choices"/, "the centered first prompt has a place for the choices");
  assert.match(ready, /choice-probe/, "the shell's pickers are rendered inside the first prompt");
  assert.match(ready, /aria-label="Model and thinking"/);

  const starting = renderToString(createElement(Composer, composerProps({
    session: session({ state: "starting" }),
    start: true,
    unavailableReason: "Waiting for the session to start…",
    startChoices: choices,
  })));
  assert.ok(!starting.includes("choice-probe"), "the preparation loader does not offer controls for a session that cannot act yet");
  assert.ok(!starting.includes("start-choices"));
});

test("the first-prompt composer owns the model and thinking choices until the transcript takes over", () => {
  const source = readFileSync(new URL("../src/App.tsx", import.meta.url), "utf8")
    .replace(/\/\*[\s\S]*?\*\//g, "");
  assert.match(source, /const startChoices = \(\s*<ModelChoices/);
  assert.match(source, /startChoices=\{startChoices\}/);
  assert.match(source, /<CanopyModelControl/, "the HUD keeps the same controls for the conversation");
});

test("a starting project session shows the large loader, not a disabled prompt or scratch copy", () => {
  const html = renderToString(createElement(Composer, composerProps({
    session: session({ scratch: false, state: "starting", cwd: "/Users/you/project" }),
    start: true,
    unavailableReason: "Waiting for the session to start…",
  })));
  assert.match(html, /loader-step is-large session-start-loader/);
  assert.match(html, /class="loader" aria-hidden="true"/);
  assert.match(html, /Preparing this project session/);
  assert.match(html, /aria-busy="true"/);
  assert.ok(!html.includes("start-title"), "the preparation loader keeps the stage to itself");
  assert.ok(!html.includes("<textarea"), "the field must not look ready while the session is building");
  assert.ok(!html.includes("New session"));
  assert.ok(!html.includes("Open in a directory…"));
  assert.ok(!html.includes("scratch workspace"), "the project path must not be mislabeled as scratch");
});

test("the ready first-prompt field takes focus and the composer carries no extra start buttons", async () => {
  const container = document.createElement("div");
  document.body.appendChild(container);
  const root = createRoot(container);
  try {
    await act(async () => {
      root.render(createElement(Composer, composerProps({ start: true, autoFocus: true })));
    });
    const field = container.querySelector("textarea");
    assert.equal(document.activeElement, field, "the user can type without finding and clicking the field");
    assert.equal(container.querySelectorAll("button").length, 0, "the start actions belong to the rail, not the composer");
  } finally {
    await act(async () => root.unmount());
    container.remove();
  }
});

function landingProps(overrides = {}) {
  return {
    state: initialState(),
    draft: "",
    onDraftChange() {},
    attachments: [],
    onAttach() {},
    onRemoveAttachment() {},
    attachNotice: undefined,
    onSend() {},
    onClearQueueAndStop() {},
    ...overrides,
  };
}

test("the no-session landing is the first-prompt surface, not an explanation in front of it", () => {
  const html = renderToString(createElement(StartLanding, landingProps()));
  assert.match(html, /class="transcript-shell is-composer-centered landing-shell"/);
  assert.match(html, /composer is-start/);
  assert.match(html, /<h2 class="start-title">How can I help you today\?<\/h2>/);
  assert.match(html, /placeholder="Send a prompt…"/);
  assert.match(html, /<textarea/);
  assert.match(html, /Your prompt opens a fresh scratch workspace\. Files it writes stay there\./);
  assert.ok(!html.includes("New session"), "the rail already offers it");
  assert.ok(!html.includes("Open in a directory…"), "the rail already has the directory entry point");
  assert.ok(!html.includes("Start with a prompt"), "the explanatory landing is replaced by the composer");
});

test("typing and pressing Enter on the landing submits the prompt to the shell", async () => {
  const container = document.createElement("div");
  document.body.appendChild(container);
  const root = createRoot(container);
  const sent = [];
  const drafts = [];
  try {
    await act(async () => {
      root.render(createElement(StartLanding, landingProps({
        draft: "Explain this repo",
        onSend: (message, behavior) => sent.push({ message, behavior }),
        onDraftChange: (draft) => drafts.push(draft),
      })));
    });
    const field = container.querySelector("textarea");
    assert.equal(document.activeElement, field, "the landing field takes focus so the reader can type at once");
    await act(async () => {
      field.dispatchEvent(new window.KeyboardEvent("keydown", { key: "Enter", bubbles: true, cancelable: true }));
    });
    assert.deepEqual(sent, [{ message: "Explain this repo", behavior: "steer" }]);
    assert.deepEqual(drafts, [""], "the composer clears once the shell has taken the prompt");
  } finally {
    await act(async () => root.unmount());
    container.remove();
  }
});

test("the shell starts a scratch session and parks the landing prompt until it is ready", () => {
  const source = readFileSync(new URL("../src/App.tsx", import.meta.url), "utf8")
    .replace(/\/\*[\s\S]*?\*\//g, "");
  assert.match(source, /if \(!focused\) \{\s*startLandingPrompt\(message\);/);
  assert.match(
    source,
    /if \(!state\.focusNextNewSession \|\| state\.focusNextOperation !== "start"\) \{\s*dispatch\(\{ kind: "expectNewSession", operation: "start" \}\);\s*if \(!send\(\{ kind: "start" \}\)\) \{\s*dispatch\(\{ kind: "cancelPendingSession" \}\);\s*return;/,
    "a start already in flight is reused instead of spending a second scratch session",
  );
  assert.match(source, /dispatch\(\{\s*kind: "queueStartPrompt"/);
  assert.match(source, /startPromptDecision\(pending, state\.live\)/);
  assert.match(source, /<StartLanding/);
});

test("a failed session replaces the disabled composer and empty copy with its recovery surface", () => {
  const source = readFileSync(new URL("../src/App.tsx", import.meta.url), "utf8")
    .replace(/\/\*[\s\S]*?\*\//g, "");
  assert.match(source, /<FailedSession/);
  assert.match(source, /const failedSession = session\.state === "failed"/);
  assert.match(source, /emptyState=\{failedSurface\}/);
  assert.match(source, /: failedSession\s*\?\s*\(failedInFooter \? failedSurface : undefined\)/);
});

test("the transcript, not the send click, releases the centred composer", () => {
  const empty = renderToString(createElement(TranscriptView, {
    transcript: { messages: [], tools: [] },
    busy: false,
    sessionId: "s1",
    sessionLabel: "Scratch session",
    centerEmptyComposer: true,
    footer: createElement("div", { className: "composer" }),
  }));
  assert.match(empty, /transcript-shell is-composer-centered/);
  assert.ok(!empty.includes("No messages yet"), "the invitation replaces the old empty-state paragraph");

  const transcript = seedTranscript([
    { role: "user", content: [{ type: "text", text: "The first prompt" }] },
  ]);
  const started = renderToString(createElement(TranscriptView, {
    transcript,
    busy: false,
    sessionId: "s1",
    sessionLabel: "Scratch session",
    expectedCount: 1,
    centerEmptyComposer: true,
    footer: createElement("div", { className: "composer" }),
  }));
  assert.ok(!started.includes("is-composer-centered"), "a true prop cannot centre beside an existing turn");
  assert.match(started, /The first prompt/);
});

test("the session sections live in the HUD, independent of the Session panel", () => {
  const source = readFileSync(new URL("../src/App.tsx", import.meta.url), "utf8")
    .replace(/\/\*[\s\S]*?\*\//g, "");
  assert.match(source, /hudTitle=\{/, "the centered title is a HUD slot");
  assert.match(source, /hudWorkspace=\{/, "workspace is a HUD slot");
  assert.match(source, /hudMetrics=\{/, "context/cost is a HUD slot");
  assert.match(source, /hudActions=\{/, "lifecycle controls are a HUD slot");
  assert.match(source, /<SessionTitle/, "the title is its own component");
  assert.match(source, /<SessionMetrics/, "and the metrics are separate");
  assert.doesNotMatch(source, /hudSession=|hudStatus=|sessionCompanion=|statusCompanion=/, "the margin companions are gone");
  assert.doesNotMatch(source, /showDetails=/, "opening the Session panel no longer gates the HUD sections");
  assert.doesNotMatch(source, /details=\{/, "the old single details block is gone");
});

test("the layout animates track space while the field keeps its geometry", () => {
  const css = readFileSync(new URL("../src/styles.css", import.meta.url), "utf8")
    .replace(/\/\*[\s\S]*?\*\//g, "");
  const rule = (selector) => {
    const escaped = selector.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
    return new RegExp(`(?:^|\\n)${escaped}\\s*\\{([^}]*)\\}`).exec(css)?.[1] ?? "";
  };
  const main = rule(".transcript-main");
  assert.match(main, /display:\s*grid/);
  assert.match(main, /grid-template-rows:\s*minmax\(0, 1fr\) auto minmax\(0, 0fr\)/);
  assert.match(main, /transition:\s*grid-template-rows 220ms/);
  assert.match(
    rule(".transcript-shell.is-composer-centered .transcript-main"),
    /grid-template-rows:\s*minmax\(0, 1fr\) auto minmax\(0, 1fr\)/,
  );
  assert.match(rule(".transcript-shell.is-composer-centered .hud"), /display:\s*none/, "the first-prompt surface hides the HUD");
  assert.match(rule(".start-title"), /position:\s*absolute/);
  assert.match(rule(".start-title"), /bottom:\s*calc\(100% \+ var\(--sp-4\)\)/);
  assert.match(rule(".start-title"), /font-size:\s*var\(--fs-md\)/);
  assert.match(rule(".start-details"), /position:\s*absolute/);
  assert.match(rule(".start-details"), /top:\s*calc\(100% \+ var\(--sp-3\)\)/);
  assert.match(rule(".start-choices"), /display:\s*flex/);
  assert.match(rule(".start-choices"), /justify-content:\s*center/);
  assert.match(rule(".start-choices .picker-grid"), /flex-wrap:\s*wrap/);
  assert.ok(!css.includes(".composer.is-start .composer-input"), "the start variant must not resize the field");
  assert.match(
    rule(".transcript-wrap.has-header > .companion"),
    /animation: transcript-header-arrive 160ms ease-out/,
    "opening Session details has a deliberate, short reveal",
  );
  assert.match(css, /@keyframes transcript-header-arrive/);
  assert.match(css, /@media \(prefers-reduced-motion: reduce\)\s*\{\s*\* \{ transition: none !important; animation: none !important; \}/);
});
