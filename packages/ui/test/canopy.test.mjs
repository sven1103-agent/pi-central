/**
 * The canopy: the live turn's home and the model/reasoning trigger.
 *
 * Falsification, each named test:
 *   - keeping the live card at the transcript tail fails "the live turn lives in the canopy, not the lane";
 *   - making the canopy disappear when idle fails "the idle canopy keeps the controls inside the HUD";
 *   - rendering the pickers inside the leading companion again fails "the model/reasoning trigger is the only picker";
 *   - dropping the dialog semantics or Escape handling fails "the popover opens as an exposed dialog and closes on Escape";
 *   - removing the disabled reason fails "a session with no process states why the trigger cannot open".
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
const source = (name) =>
  readFileSync(new URL(`../src/components/${name}`, import.meta.url), "utf8").replace(/\/\*[\s\S]*?\*\//g, "");
const transcriptSource = source("Transcript.tsx");
const appSource = readFileSync(new URL("../src/App.tsx", import.meta.url), "utf8").replace(/\/\*[\s\S]*?\*\//g, "");

let server;
let Canopy, CanopyModelControl, TranscriptView, emptyTranscript, seedTranscript;

before(async () => {
  server = await createServer({
    root: new URL("..", import.meta.url).pathname,
    server: { middlewareMode: true },
    appType: "custom",
    logLevel: "error",
  });
  ({ Canopy } = await server.ssrLoadModule("/src/components/Canopy.tsx"));
  ({ CanopyModelControl } = await server.ssrLoadModule("/src/components/CanopyModelControl.tsx"));
  ({ TranscriptView } = await server.ssrLoadModule("/src/components/Transcript.tsx"));
  ({ emptyTranscript, seedTranscript } = await server.ssrLoadModule("/src/transcript.ts"));
});

after(async () => {
  await server?.close();
});

const SESSION = {
  id: "s1",
  name: "review-ui",
  cwd: "/Users/you/project",
  state: "streaming",
  mode: "sandboxed",
  isolation: "sandbox-exec",
  command: "safehouse -- pi --mode rpc",
  scratch: false,
  messageCount: 1,
  pending: 0,
  contextPercent: 42,
  tokensTotal: 4820,
  cost: 0.02,
  dialogs: [],
  warnings: [],
  startedAt: 1766228400000,
  model: "claude-sonnet-4-5",
  modelName: "Sonnet 4.5",
  provider: "anthropic",
  thinkingLevel: "medium",
};

const MODELS = [
  { provider: "anthropic", id: "claude-sonnet-4-5", name: "Sonnet 4.5", reasoning: true, input: ["text", "image"] },
  { provider: "anthropic", id: "claude-haiku-4-5", name: "Haiku 4.5", reasoning: true, input: ["text", "image"] },
];

const controlProps = (over = {}) => ({
  session: SESSION,
  models: MODELS,
  modelError: undefined,
  onRequestModels() {},
  onSelectModel() {},
  scope: { models: [] },
  onManageModels() {},
  thinking: { levels: ["low", "medium", "high"], error: undefined },
  onRequestThinkingLevels() {},
  onSelectThinkingLevel() {},
  ...over,
});

function mount(element) {
  const container = document.createElement("div");
  document.body.append(container);
  const root = createRoot(container);
  act(() => root.render(element));
  return {
    container,
    unmount: () => {
      act(() => root.unmount());
      container.remove();
    },
  };
}

test("the live turn lives in the canopy, not the lane", () => {
  const transcript = seedTranscript([{ role: "user", content: [{ type: "text", text: "Check the spacing." }] }]);
  const html = renderToString(
    createElement(TranscriptView, {
      transcript,
      busy: true,
      sessionId: "s1",
      sessionLabel: "review-ui",
      statusStateWord: "working",
      canopyControls: createElement("button", { type: "button", className: "probe-control" }, "Model"),
      footer: createElement("div", { className: "composer" }),
    }),
  );
  const doc = new JSDOM(`<body>${html}</body>`).window.document;
  assert.ok(doc.querySelector(".canopy .live-turn"), "the canopy contains the live turn");
  assert.equal(doc.querySelector(".transcript-lane .live-turn"), null, "the tail no longer carries a second live card");
  assert.ok(doc.querySelector(".canopy .probe-control"), "the controls slot renders on the right");
  assert.ok(doc.querySelector(".transcript-lane").textContent.includes("Check the spacing."), "the conversation remains in the lane");
  assert.ok(!transcriptSource.includes("LiveTurnCard"), "TranscriptView delegates the live card to Canopy");
  assert.match(appSource, /<CanopyModelControl/, "the shell passes the model/reasoning control into the canopy");
});

test("the idle canopy shows a stable placeholder row until activity starts", () => {
  const renderCanopy = (liveTurn) =>
    new JSDOM(
      `<!doctype html><body>${renderToString(
        createElement(Canopy, {
          liveTurn,
          stateWord: "failed",
          controls: createElement("button", { type: "button", className: "probe-control" }, "Model"),
          sessionLabel: "review-ui",
        }),
      )}</body>`,
    ).window.document;

  const idle = renderCanopy(undefined);
  assert.ok(idle.querySelector(".canopy:not(.is-live)"), "an idle session still renders the strip");
  const placeholder = idle.querySelector(".live-turn.is-idle");
  assert.ok(placeholder, "the idle state keeps the live row's placeholder structure");
  assert.match(placeholder.querySelector(".live-turn-status-text").textContent, /failed/);
  assert.equal(placeholder.querySelector(".live-turn-index-number").textContent, "—", "step is an em dash until a run exists");
  assert.equal(placeholder.querySelector(".live-turn-time").textContent, "—", "the clock is an em dash until a run exists");
  assert.ok(placeholder.querySelector(".live-turn-trace-placeholder"), "the trace slot reserves its geometry without a live action");
  assert.equal(placeholder.querySelector(".live-turn-trace"), null, "no clickable trace control on the idle placeholder");
  assert.ok(idle.querySelector(".canopy .probe-control"), "the trigger stays reachable between runs");

  const live = renderCanopy({ step: 2, phase: "reasoning", startedAt: Date.now() - 1000 });
  for (const selector of [
    ".live-turn-index-number",
    ".live-turn-index-label",
    ".live-turn-clock",
    ".live-turn-status-icon",
    ".live-turn-status-text",
  ]) {
    assert.ok(placeholder.querySelector(selector), `idle placeholder carries ${selector}`);
    assert.ok(live.querySelector(selector), `live card carries ${selector}`);
  }
  assert.ok(live.querySelector(".live-turn:not(.is-idle) .live-turn-trace"), "activity replaces the placeholder trace slot with the real control");

  const hud = /(?:^|\n)\.hud\s*\{([^}]*)\}/.exec(css)?.[1] ?? "";
  assert.match(hud, /width:\s*fit-content/, "the HUD is only as wide as its content needs");
  assert.match(hud, /max-width:\s*min\(calc\(100% - 36px\), 1244px\)/, "capped so a long line cannot outgrow the column");
  assert.match(hud, /padding:\s*var\(--sp-2\) var\(--sp-4\)/, "a little horizontal padding keeps the content off the edge");
  const head = /(?:^|\n)\.hud-head\s*\{([^}]*)\}/.exec(css)?.[1] ?? "";
  assert.match(head, /grid-template-columns:\s*minmax\(0, 1fr\) auto minmax\(0, 1fr\)/, "the wide HUD centers the identifier and keeps actions at the edge");
});

test("the model/reasoning trigger is the only picker, and it reads model and level", () => {
  const doc = new JSDOM(
    `<!doctype html><body>${renderToString(createElement(CanopyModelControl, controlProps()))}</body>`,
  ).window.document;
  const trigger = doc.querySelector(".canopy-model-trigger");
  assert.ok(trigger, "the trigger renders");
  assert.equal(trigger.tagName, "BUTTON");
  assert.equal(trigger.getAttribute("aria-haspopup"), "dialog");
  assert.equal(trigger.getAttribute("aria-expanded"), "false");
  assert.match(trigger.textContent, /Sonnet 4\.5/);
  assert.match(trigger.textContent, /medium/);
  assert.match(trigger.getAttribute("aria-label"), /Model and reasoning: Sonnet 4\.5, reasoning medium/);
  assert.equal(doc.querySelector(".canopy-popover"), null, "closed by default");

  // The leading companion no longer renders a picker; the canopy's trigger is the single home.
  const umbrella = readFileSync(new URL("../src/components/SessionHeader.tsx", import.meta.url), "utf8").replace(
    /\/\*[\s\S]*?\*\//g,
    "",
  );
  assert.ok(!/ModelPicker|ThinkingPicker/.test(umbrella), "the Session card does not duplicate the pickers");
});

test("a session with no process states why the trigger cannot open", () => {
  for (const state of ["starting", "stopped", "failed"]) {
    const doc = new JSDOM(
      `<!doctype html><body>${renderToString(createElement(CanopyModelControl, controlProps({ session: { ...SESSION, state } })))}</body>`,
    ).window.document;
    const trigger = doc.querySelector(".canopy-model-trigger");
    assert.equal(trigger.disabled, true, `${state} disables the trigger`);
    assert.match(trigger.getAttribute("aria-label"), /Unavailable/, `${state} explains why in the name`);
    assert.match(trigger.getAttribute("title"), /available once/, `${state} explains why on hover`);
  }
});

test("the trigger label does not change when the model catalogue arrives", () => {
  const session = { ...SESSION, model: "gpt-5", modelName: "GPT-5", provider: "openai" };
  const models = [{ provider: "openai", id: "gpt-5", name: "GPT-5", reasoning: true, input: ["text"] }];
  const render = (catalogue) =>
    new JSDOM(
      `<!doctype html><body>${renderToString(createElement(CanopyModelControl, controlProps({ session, models: catalogue })))}</body>`,
    ).window.document.querySelector(".canopy-model-name").textContent;
  assert.equal(render(undefined), "GPT-5", "before the catalogue loads, the snapshot's display name is shown");
  assert.equal(render(models), "GPT-5", "and the catalogue arriving does not change it after reload");
  const rawSession = { ...session, modelName: undefined };
  const renderRaw = (catalogue) =>
    new JSDOM(
      `<!doctype html><body>${renderToString(createElement(CanopyModelControl, controlProps({ session: rawSession, models: catalogue })))}</body>`,
    ).window.document.querySelector(".canopy-model-name").textContent;
  assert.equal(renderRaw(undefined), "gpt-5", "an old orchestrator without modelName falls back to the raw id");
  assert.equal(renderRaw(models), "gpt-5", "and stays there rather than flipping when the catalogue arrives");
});
test("the trigger shows the model's own name; the picker keeps the full slug", () => {
  const slug = "deepseek-ai/DeepSeek-V4.1-Flash-1417";
  const props = controlProps({
    session: { ...SESSION, model: slug, modelName: slug, provider: "openrouter" },
    models: [{ provider: "openrouter", id: slug, name: slug, reasoning: true, input: ["text"] }],
  });
  const view = mount(createElement(CanopyModelControl, props));
  const trigger = view.container.querySelector(".canopy-model-trigger");
  assert.equal(trigger.querySelector(".canopy-model-name").textContent, "DeepSeek-V4.1-Flash-1417");
  assert.match(trigger.getAttribute("aria-label"), /Model and reasoning: DeepSeek-V4\.1-Flash-1417, reasoning medium/);
  act(() => trigger.click());
  const option = view.container.querySelector(".picker-select option");
  assert.ok(option.textContent.includes(slug), "the selection menu keeps the full name");
  view.unmount();

  const beforeCatalogue = new JSDOM(
    `<!doctype html><body>${renderToString(
      createElement(CanopyModelControl, controlProps({ session: { ...SESSION, model: slug, modelName: slug }, models: undefined })),
    )}</body>`,
  ).window.document;
  assert.equal(beforeCatalogue.querySelector(".canopy-model-name").textContent, "DeepSeek-V4.1-Flash-1417");
});

test("the popover opens as an exposed dialog and closes on Escape", () => {
  const props = controlProps();
  const view = mount(createElement(CanopyModelControl, props));
  const trigger = view.container.querySelector(".canopy-model-trigger");
  act(() => trigger.click());

  const popover = view.container.querySelector(".canopy-popover");
  assert.ok(popover, "clicking the trigger opens the popover");
  assert.equal(popover.getAttribute("role"), "dialog");
  assert.equal(popover.getAttribute("aria-label"), "Model and reasoning");
  assert.equal(trigger.getAttribute("aria-expanded"), "true");
  assert.equal(trigger.getAttribute("aria-controls"), popover.id);
  assert.ok(popover.querySelector(".picker-select"), "the existing model select is inside the popover");
  assert.equal(popover.querySelectorAll(".picker-select").length, 2, "both model and thinking selects are present");
  assert.equal(document.activeElement, popover.querySelector("select"), "focus moves into the first control");

  const escaped = [];
  const probe = (event) => escaped.push(event.key);
  window.addEventListener("keydown", probe);
  try {
    act(() => {
      popover.querySelector("select").dispatchEvent(new window.KeyboardEvent("keydown", { key: "Escape", bubbles: true }));
    });
    assert.equal(view.container.querySelector(".canopy-popover"), null, "Escape closes it");
    assert.equal(document.activeElement, trigger, "and focus returns to the trigger");
    assert.deepEqual(escaped, [], "the composer's Escape listener never sees the dismissal");
  } finally {
    window.removeEventListener("keydown", probe);
    view.unmount();
  }
});

test("the popover selects reach the shell, and an outside pointer press closes it", () => {
  const selected = [];
  const levels = [];
  const view = mount(
    createElement(
      CanopyModelControl,
      controlProps({
        onSelectModel: (provider, modelId) => selected.push(`${provider}/${modelId}`),
        onSelectThinkingLevel: (level) => levels.push(level),
      }),
    ),
  );
  const trigger = view.container.querySelector(".canopy-model-trigger");
  act(() => trigger.click());
  const selects = view.container.querySelectorAll("select");
  const modelSelect = selects[0];
  const thinkingSelect = selects[1];

  act(() => {
    modelSelect.value = "anthropic/claude-haiku-4-5";
    modelSelect.dispatchEvent(new window.Event("change", { bubbles: true }));
  });
  assert.deepEqual(selected, ["anthropic/claude-haiku-4-5"]);

  act(() => {
    thinkingSelect.value = "high";
    thinkingSelect.dispatchEvent(new window.Event("change", { bubbles: true }));
  });
  assert.deepEqual(levels, ["high"]);

  act(() => {
    document.body.dispatchEvent(new window.Event("pointerdown", { bubbles: true }));
  });
  assert.equal(view.container.querySelector(".canopy-popover"), null, "an outside press closes the popover");
  view.unmount();
});

test("a streaming change states that it applies to the next turn", () => {
  const view = mount(createElement(CanopyModelControl, controlProps()));
  act(() => view.container.querySelector(".canopy-model-trigger").click());
  assert.match(view.container.querySelector(".canopy-popover-note")?.textContent ?? "", /next turn/);
  view.unmount();
});

test("the HUD model trigger gives the short model name room and wraps when narrow", () => {
  assert.match(css, /\.hud \.canopy-model-trigger \{\s*max-width:\s*300px;/, "the wide HUD has room for a full short model name");
  const narrow = /@container transcript \(max-width: 900px\)\s*\{([\s\S]*?)\n\}/.exec(css)?.[1] ?? "";
  assert.match(narrow, /\.hud \.canopy-model-trigger\s*\{\s*max-width:\s*260px;/, "the dense form still reserves room for the name");
  assert.match(narrow, /\.hud \.canopy\s*\{[^}]*flex-wrap:\s*wrap;/, "and wraps the trigger instead of clipping the live turn or the name");
  const veryNarrow = /@container transcript \(max-width: 560px\)\s*\{([\s\S]*?)\n\}/.exec(css)?.[1] ?? "";
  assert.match(veryNarrow, /\.hud \.canopy-model-trigger\s*\{\s*max-width:\s*210px;/, "the smallest form fits the name without the level");
  const focus = /\.app\.is-focus \.hud \.canopy\s*\{([^}]*)\}/.exec(css)?.[1] ?? "";
  assert.match(focus, /flex-wrap:\s*wrap;/, "reading focus wraps too");
});

test("the canopy's popover is positioned, above the conversation, and not modal", () => {
  const popover = /(?:^|\n)\.canopy-popover\s*\{([^}]*)\}/.exec(css)?.[1] ?? "";
  assert.match(popover, /position:\s*absolute/, "anchored to the trigger");
  assert.match(popover, /z-index:\s*30/, "above the transcript");
  assert.match(popover, /right:\s*0/, "opens inward from the canopy's right edge");
  assert.ok(!/\.canopy-popover-backdrop/.test(css), "there is no modal backdrop");
  const popoverSource = source("CanopyModelControl.tsx");
  assert.ok(!/aria-modal/.test(popoverSource), "it must not claim modality over the app");
  assert.match(popoverSource, /role="dialog"/);
  assert.match(popoverSource, /aria-expanded=\{open\}/);
  assert.match(popoverSource, /event\.key !== "Escape"/);
  assert.match(popoverSource, /addEventListener\("pointerdown"/);
});
