/**
 * The application notice stack: one window-level surface, never a transcript slot.
 *
 * The placement bug was not in the reducer: notices lived in state but were rendered through
 * page-specific slots, so History and the stopped-session view had nowhere to show them. These
 * tests pin the shell contract and the CSS contract; the browser review covers the measured boxes.
 */
import { test, before, after } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { JSDOM } from "jsdom";
import { createServer } from "vite";
import { act, createElement } from "react";
import { createRoot } from "react-dom/client";
import { renderToString } from "react-dom/server";

const dom = new JSDOM("<!doctype html><html><body></body></html>", { url: "https://local.invalid/" });
globalThis.window = dom.window;
globalThis.document = dom.window.document;
globalThis.IS_REACT_ACT_ENVIRONMENT = true;
Object.defineProperty(globalThis, "navigator", { value: dom.window.navigator, configurable: true });

let server, ToastStack, HistoryView;
const css = readFileSync(new URL("../src/styles.css", import.meta.url), "utf8")
  .replace(/\/\*[\s\S]*?\*\//g, "");
const app = readFileSync(new URL("../src/App.tsx", import.meta.url), "utf8")
  .replace(/\/\*[\s\S]*?\*\//g, "");
const transcript = readFileSync(new URL("../src/components/Transcript.tsx", import.meta.url), "utf8")
  .replace(/\/\*[\s\S]*?\*\//g, "");
const landing = readFileSync(new URL("../src/components/StartLanding.tsx", import.meta.url), "utf8")
  .replace(/\/\*[\s\S]*?\*\//g, "");

before(async () => {
  server = await createServer({
    root: new URL("..", import.meta.url).pathname,
    server: { middlewareMode: true },
    appType: "custom",
    logLevel: "error",
  });
  ({ ToastStack } = await server.ssrLoadModule("/src/components/ToastStack.tsx"));
  ({ HistoryView } = await server.ssrLoadModule("/src/components/History.tsx"));
});

after(async () => {
  await server?.close();
  dom.window.close();
});

const notices = [
  { id: "n1", severity: "error", source: "orchestrator", message: "first failure", count: 1 },
  { id: "n2", severity: "warning", source: "local", message: "second failure", count: 1 },
];

function rule(selector) {
  const escaped = selector.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  const matches = [...css.matchAll(new RegExp(`(?:^|\\n)${escaped}\\s*\\{([^}]*)\\}`, "g"))];
  return matches.at(-1)?.[1] ?? "";
}

test("the shell owns one notice stack outside page-specific content", () => {
  assert.equal((app.match(/<ToastStack/g) ?? []).length, 1, "there is one stack implementation in the shell");
  assert.match(app, /const noticeStack = \(/);
  assert.match(app, /\{noticeStack\}/);
  assert.doesNotMatch(transcript, /notices\?:/);
  assert.doesNotMatch(landing, /notices\?:/);
});

test("a modal suppresses the stack instead of covering its controls", () => {
  assert.equal(renderToString(createElement(ToastStack, {
    notices,
    onDismiss() {},
    hiddenByModal: true,
  })), "");
  assert.match(app, /hiddenByModal=\{overlayPolicy\.noticesHidden/);
  assert.match(app, /const overlayPolicy = shellOverlayPolicy/);
  assert.match(app, /railDrawer: railOverlay \|\| railPinnedOpen/);
  assert.match(app, /overview: overviewOpen/);
});

test("History reports its resume dialog opening and closing to the shell", async () => {
  const events = [];
  const container = document.createElement("div");
  document.body.append(container);
  const root = createRoot(container);
  try {
    await act(async () => {
      root.render(createElement(HistoryView, {
        history: [{
          path: "/sessions/gone.jsonl",
          id: "gone",
          cwd: "/gone",
          created: "",
          modifiedMs: 0,
          bytes: 1,
          messageCount: 1,
          firstMessage: "resume me",
          cwdExists: false,
          cwdMissing: "missing",
        }],
        historyTotal: 1,
        home: "/home",
        onResume() {},
        onModalOpenChange(open) { events.push(open); },
      }));
    });
    assert.equal(events.at(-1), false, "the page starts without a modal");

    await act(async () => {
      container.querySelector(".history-row").click();
    });
    assert.equal(events.at(-1), true, "the resume refusal opens a modal");
    assert.ok(container.querySelector(".modal[role='alertdialog']"), "the refusal is rendered");

    await act(async () => {
      container.querySelector(".modal .dialog-actions button").click();
    });
    assert.equal(events.at(-1), false, "closing the refusal releases the shell");
    assert.equal(container.querySelector(".modal"), null);
  } finally {
    await act(async () => root.unmount());
    container.remove();
  }
});

test("the stack is fixed to the window and its geometry comes from measured obstacles", () => {
  const stack = rule(".toasts");
  assert.match(stack, /position:\s*fixed/);
  assert.match(stack, /overflow-y:\s*auto/);
  assert.doesNotMatch(stack, /position:\s*absolute/);
  const source = readFileSync(new URL("../src/components/ToastStack.tsx", import.meta.url), "utf8")
    .replace(/\/\*[\s\S]*?\*\//g, "");
  assert.match(source, /ResizeObserver/);
  assert.match(source, /MutationObserver/);
  assert.match(source, /\.transcript-footer/);
  assert.match(source, /\.panel/);
  assert.match(source, /\.navrail-right/);
  assert.match(source, /\.hud/);
  assert.match(source, /noticeGeometry/);
  assert.doesNotMatch(source, /--notice-right|--notice-bar-width|--notice-panel-width/);
});

test("the toast action row keeps its copy control visible", () => {
  assert.match(css, /\.toast-actions\s*\{[^}]*display:\s*flex/);
});

test("a modal-free stack still renders every visible notice and dismiss-all", () => {
  const html = renderToString(createElement(ToastStack, {
    notices,
    onDismiss() {},
    onDismissAll() {},
  }));
  assert.match(html, /aria-label="Notifications"/);
  assert.match(html, /Dismiss all/);
  assert.match(html, /first failure/);
  assert.match(html, /second failure/);
});

test("copy feedback distinguishes clipboard success from failure", async () => {
  const { CopyButton } = await server.ssrLoadModule("/src/components/CopyButton.tsx");
  const original = Object.getOwnPropertyDescriptor(globalThis, "navigator");
  const container = document.createElement("div");
  document.body.append(container);
  const root = createRoot(container);
  const click = async () => {
    await act(async () => {
      container.querySelector("button").click();
      await Promise.resolve();
    });
  };
  try {
    Object.defineProperty(globalThis, "navigator", {
      configurable: true,
      value: { clipboard: { writeText: async () => { throw new Error("denied"); } } },
    });
    await act(async () => root.render(createElement(CopyButton, { text: "payload", label: "notice" })));
    await click();
    assert.match(container.querySelector("button").textContent, /Copy notice failed/);

    Object.defineProperty(globalThis, "navigator", {
      configurable: true,
      value: { clipboard: { writeText: async () => undefined } },
    });
    await act(async () => root.render(createElement(CopyButton, { text: "payload", label: "notice" })));
    await click();
    assert.equal(container.querySelector("button").textContent, "Copied");
  } finally {
    await act(async () => root.unmount());
    container.remove();
    if (original !== undefined) Object.defineProperty(globalThis, "navigator", original);
  }
});
