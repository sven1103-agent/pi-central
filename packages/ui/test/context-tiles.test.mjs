/**
 * The HUD's deterministic context tiles and the composition card.
 *
 * Falsification, each named test:
 *   - switching tiles to a value-dependent gradient or changing the tile count fails "twenty 5% tiles fill by position";
 *   - removing the unknown case or drawing a zero meter fails "unmeasured context shows no tiles";
 *   - dropping the overrun wording fails "past the window keeps every tile filled and states the overrun";
 *   - removing the hover/focus card or its request fails "hover and focus show the estimated composition".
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
let server;
let ContextTiles;

before(async () => {
  server = await createServer({
    root: new URL("..", import.meta.url).pathname,
    server: { middlewareMode: true },
    appType: "custom",
    logLevel: "error",
  });
  ({ ContextTiles } = await server.ssrLoadModule("/src/components/ContextMeter.tsx"));
});

after(async () => {
  await server?.close();
});

function render(props) {
  return new JSDOM(`<!doctype html><body>${renderToString(createElement(ContextTiles, props))}</body>`).window.document;
}

function mount(props) {
  const container = document.createElement("div");
  document.body.append(container);
  const root = createRoot(container);
  act(() => root.render(createElement(ContextTiles, props)));
  return {
    container,
    unmount: () => {
      act(() => root.unmount());
      container.remove();
    },
  };
}

test("twenty 5% tiles fill by position, with whole bordered tiles", () => {
  const doc = render({ percent: 42, tokens: 84000, contextWindow: 200000 });
  const tiles = [...doc.querySelectorAll(".context-tile")];
  assert.equal(tiles.length, 20, "100% / 5% = twenty tiles");
  assert.equal(tiles.filter((tile) => tile.classList.contains("is-full")).length, 9, "42% rounds up to nine whole tiles");
  assert.equal(tiles.filter((tile) => tile.classList.contains("is-partial")).length, 0, "no tile is partially filled");
  assert.match(tiles[0].getAttribute("style"), /--tile-color:\s*var\(--ctx-tile-0\)/);
  assert.match(tiles[8].getAttribute("style"), /--tile-color:\s*var\(--ctx-tile-8\)/);
  assert.match(tiles[19].getAttribute("style"), /--tile-color:\s*var\(--ctx-tile-19\)/);
  assert.match(css, /--ctx-tile-0:\s*#2f7d59/, "the low end is a muted green");
  assert.match(css, /--ctx-tile-9:\s*#b48730/, "the 50% midpoint is muted amber");
  assert.match(css, /--ctx-tile-19:\s*#ab3f3f/, "the high end is a muted red");
  // The BASE rule: the forced-colours block also matches this selector, so pick the one that sizes the box.
  const tileRule = [...css.matchAll(/\.context-tile\s*\{([^}]*)\}/g)].map((m) => m[1]).find((body) => /box-sizing/.test(body)) ?? "";
  assert.match(tileRule, /border:\s*1px solid var\(--line\)/, "every tile carries the same border");
  assert.match(tileRule, /box-sizing:\s*border-box/, "so filled and empty slots have the same outer size");
  assert.doesNotMatch(css, /\.context-tile\.is-partial/, "partial fills are gone");
  assert.match(css, /\.context-tile\.is-full\s*\{[^}]*background:\s*var\(--tile-color/, "a filled tile paints the whole box with its fixed ramp colour");
  assert.match(css, /@media \(forced-colors: active\)[\s\S]*\.context-tile\.is-full\s*\{[^}]*background:\s*Highlight/);
});

test("unmeasured context shows no tiles", () => {
  const doc = render({ percent: null });
  assert.equal(doc.querySelector(".context-tiles-track"), null);
  assert.equal(doc.querySelector(".context-tile"), null);
  assert.match(doc.querySelector(".context-tiles").textContent, /ctx —/);
});

test("the label-less HUD row keeps only the tiles", () => {
  const measured = render({ percent: 42, showLabel: false });
  assert.equal(measured.querySelectorAll(".context-tile").length, 20);
  assert.equal(measured.querySelector(".context-meter-label"), null, "no ctx/% text beside the tiles");
  assert.doesNotMatch(measured.body.textContent, /ctx |42%/);
  const unknown = render({ percent: null, showLabel: false });
  assert.equal(unknown.querySelector(".context-tiles-track"), null);
  assert.equal(unknown.querySelector(".context-tiles").textContent, "—", "an unmeasured context says so without the ctx word");
});

test("past the window keeps every tile filled and states the overrun", () => {
  const doc = render({ percent: 137, tokens: 274000, contextWindow: 200000 });
  assert.equal(doc.querySelectorAll(".context-tile.is-full").length, 20);
  const meter = doc.querySelector('[role="meter"]');
  assert.match(doc.querySelector(".context-meter-label").textContent, /ctx 100% over by 37%/);
  assert.match(meter.getAttribute("aria-valuetext"), /over by 37%/);
  assert.match(meter.getAttribute("aria-valuetext"), /274,000 \/ 200,000 tokens/);
});

test("hover and focus show the estimated composition and request it when missing", () => {
  let requests = 0;
  const composition = {
    systemPrompt: 6000,
    tools: 5000,
    conversation: 13000,
    total: 24000,
    estimated: true,
  };
  const view = mount({
    percent: 12,
    tokens: 24000,
    contextWindow: 200000,
    composition,
    onRequestComposition: () => {
      requests += 1;
    },
  });
  const track = view.container.querySelector('[role="meter"]');
  act(() => track.focus());
  const tip = view.container.querySelector(".context-composition");
  assert.ok(tip, "focus opens the composition card");
  assert.match(tip.textContent, /System prompt/);
  assert.match(tip.textContent, /Tools/);
  assert.match(tip.textContent, /Conversation/);
  assert.match(tip.textContent, /~6,000/);
  assert.match(tip.textContent, /~5,000/);
  assert.match(tip.textContent, /~13,000/);
  assert.match(tip.textContent, /24,000 \/ 200,000 tokens/);
  assert.equal(requests, 0, "a composition for the current total is not requested again");
  act(() => track.blur());
  assert.equal(view.container.querySelector(".context-composition"), null, "blur closes the card");
  view.unmount();

  let missingRequests = 0;
  const missing = mount({
    percent: 12,
    tokens: 24000,
    contextWindow: 200000,
    onRequestComposition: () => {
      missingRequests += 1;
    },
  });
  const missingTrack = missing.container.querySelector('[role="meter"]');
  act(() => missingTrack.focus());
  assert.equal(missingRequests, 1, "opening the card asks for the composition");
  assert.match(missing.container.querySelector(".context-composition").textContent, /Reading context composition/);
  missing.unmount();
});
