/**
 * The shared loading indicator.
 *
 * Falsification: remove the ring animation and the stylesheet contract fails; render a disabled prompt
 * instead of the large startup loader and `start-view.test.mjs` fails; restore the old boot spinner and
 * the boot/document assertions here fail.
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

let server;
let Loader;
let TranscriptView;

before(async () => {
  server = await createServer({
    root: new URL("..", import.meta.url).pathname,
    server: { middlewareMode: true },
    appType: "custom",
    logLevel: "error",
  });
  ({ Loader } = await server.ssrLoadModule("/src/components/Loader.tsx"));
  ({ TranscriptView } = await server.ssrLoadModule("/src/components/Transcript.tsx"));
});

after(async () => {
  await server?.close();
});

const source = (path) => readFileSync(new URL(path, import.meta.url), "utf8");
const css = source("../src/styles.css").replace(/\/\*[\s\S]*?\*\//g, "");
const rule = (selector) => {
  const escaped = selector.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  return new RegExp(`(?:^|\\n)${escaped}\\s*\\{([^}]*)\\}`).exec(css)?.[1] ?? "";
};

test("every loader has one rotating mark, one short phrase, and a polite status", () => {
  for (const [size, className] of [
    ["default", "loader-step"],
    ["inline", "loader-step is-inline"],
    ["large", "loader-step is-large"],
  ]) {
    const html = renderToString(createElement(Loader, { text: "Reading…", size }));
    assert.match(html, new RegExp(`class="${className}" role="status" aria-live="polite"`));
    assert.equal((html.match(/class="loader" aria-hidden="true"/g) ?? []).length, 1);
    assert.equal((html.match(/class="loader-step-text"/g) ?? []).length, 1);
    assert.match(html, /loader-step-text">Reading…</);
  }
});

test("the ring uses the supplied geometry and the Pi Central brand colour, with deliberate size variants", () => {
  const loader = rule(".loader");
  assert.match(loader, /--color-1: #fff/);
  assert.match(loader, /--color-2: var\(--brand\)/);
  assert.match(css, /--brand: #3fa383/, "the loader and logo share one colour token");
  assert.match(loader, /width: calc\(48 \* var\(--size\)\)/);
  assert.match(loader, /height: calc\(48 \* var\(--size\)\)/);
  assert.match(loader, /border: calc\(3 \* var\(--size\)\) solid var\(--color-1\)/);
  assert.match(loader, /border-radius: 50%/);
  assert.match(loader, /animation: rotation 1s linear infinite/);
  assert.match(rule(".loader::after"), /border-color: var\(--color-2\) transparent/);
  assert.match(rule(".loader-step .loader"), /--size: 0.5px/);
  assert.match(rule(".loader-step.is-inline .loader"), /--size: 0.25px/);
  assert.match(rule(".loader-step.is-large .loader"), /--size: 2px/);
  assert.match(css, /@keyframes rotation\s*\{\s*0% \{ transform: rotate\(0deg\); \}\s*100% \{ transform: rotate\(360deg\); \}\s*\}/);
  assert.match(css, /@media \(forced-colors: active\)\s*\{\s*\.loader \{ --color-1: CanvasText; --color-2: Highlight; \}/);
});

test("reduced motion leaves the phrase and a static ring, not an animation requirement", () => {
  assert.match(
    css,
    /@media \(prefers-reduced-motion: reduce\)\s*\{\s*\* \{ transition: none !important; animation: none !important; \}/,
  );
  assert.match(rule(".loader-step"), /line-height: 1.35/);
});

test("the old one-off spinners are gone from markup and stylesheet", () => {
  for (const path of ["../index.html", "../src/App.tsx", "../src/main.tsx", "../src/components/BoxProfilePanel.tsx", "../src/styles.css"]) {
    assert.doesNotMatch(source(path), /boot-spinner|box-setup-spinner|box-setup-spin|boot-welcome|boot-detail/, path);
  }
});

test("boot paints the same large loader and updates only its short phrase", () => {
  const html = source("../index.html");
  assert.match(html, /class="loader-step is-large" role="status" aria-live="polite"/);
  assert.match(html, /class="loader-step-text">Starting…</);
  const main = source("../src/main.tsx");
  assert.match(main, /shell\.querySelector\("\.loader-step-text"\)/);
  assert.match(main, /text\.textContent = step\.text/);
  assert.doesNotMatch(main, /boot-welcome|boot-detail|step\.detail/);
});

test("transcript history waits use the large loader and one phrase", () => {
  for (const props of [{ expectedCount: 2 }, { expectedCount: 0, loading: true }]) {
    const html = renderToString(createElement(TranscriptView, {
      transcript: { messages: [], tools: [] },
      busy: false,
      sessionId: "s1",
      sessionLabel: "Scratch session",
      ...props,
    }));
    assert.match(html, /loader-step is-large/);
    assert.match(html, /loader-step-text">Loading this session&#x27;s history…</);
    assert.ok(!html.includes("They are being fetched"), "a second loading paragraph is not needed");
  }
});
