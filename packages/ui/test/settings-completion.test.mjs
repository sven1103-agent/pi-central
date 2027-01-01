/**
 * Settings' completion-notification controls (SN-5).
 *
 * The component is mounted in jsdom with React act so checkbox change handlers can be exercised. Falsification:
 * remove the off→on permission request guard and the "only from the checkbox" test fails; remove the persistence
 * gate and the non-installation test fails.
 */
import { test, before, after } from "node:test";
import assert from "node:assert/strict";
import { JSDOM } from "jsdom";
import { createServer } from "vite";
import { act, createElement } from "react";
import { createRoot } from "react-dom/client";

const dom = new JSDOM("<!doctype html><html><body></body></html>", { url: "https://local.invalid/" });
globalThis.window = dom.window;
globalThis.document = dom.window.document;
globalThis.IS_REACT_ACT_ENVIRONMENT = true;
Object.defineProperty(globalThis, "navigator", { value: dom.window.navigator, configurable: true });

let server, Settings, defaultCompletionPrefs, serializeCompletionToggle;
before(async () => {
  server = await createServer({ root: new URL("..", import.meta.url).pathname, server: { middlewareMode: true }, appType: "custom", logLevel: "error" });
  ({ Settings } = await server.ssrLoadModule("/src/components/Settings.tsx"));
  ({ defaultCompletionPrefs, serializeCompletionToggle } = await server.ssrLoadModule("/src/completion-prefs.ts"));
});
after(async () => { await server?.close(); dom.window.close(); });

function mount(element) {
  const container = document.createElement("div");
  document.body.append(container);
  const root = createRoot(container);
  act(() => root.render(element));
  return { container, unmount: () => { act(() => root.unmount()); container.remove(); } };
}

function installFacts() {
  return { version: "1.0.0", protocol: 23, sessionsRoot: "/s", workspaceRoot: "/w", agentRoot: "/a", agentRootManaged: true };
}

test("non-installation persistence shows the sentence and no checkboxes", () => {
  const view = mount(createElement(Settings, { install: installFacts(), ready: true, onClose() {}, prefsPersistence: "origin", initialSection: "display" }));
  try {
    const text = view.container.textContent;
    assert.match(text, /OS notifications require a Pi Central installation or the desktop app/);
    assert.equal(view.container.querySelector('input[aria-label="Notify when a task finishes"]'), null);
  } finally { view.unmount(); }
});

test("installation controls write the exact serialized values through the store, and permission is requested only from the checkbox", async () => {
  const writes = [];
  let prefs = defaultCompletionPrefs();
  let requests = 0;
  const view = mount(createElement(Settings, {
    install: installFacts(),
    ready: true,
    onClose() {},
    prefsPersistence: "installation",
    initialSection: "display",
    completionPermission: "default",
    completionPrefs: {
      get: () => prefs,
      set: (next) => {
        prefs = next;
        writes.push([serializeCompletionToggle(next.enabled), serializeCompletionToggle(next.backgroundOnly)]);
      },
    },
    onRequestCompletionPermission: () => { requests += 1; return "granted"; },
  }));
  try {
    const enabledBox = view.container.querySelector('input[aria-label="Notify when a task finishes"]');
    const backgroundBox = view.container.querySelector('input[aria-label="Only when Pi Central is not focused"]');
    assert.ok(enabledBox && backgroundBox, "both checkboxes are rendered");
    assert.equal(enabledBox.checked, true);
    assert.equal(backgroundBox.checked, false, "the default must notify while focused");
    assert.match(view.container.textContent, /Browser permission/);
    assert.equal(requests, 0, "no permission request on render");

    await act(async () => { enabledBox.click(); });
    assert.deepEqual(writes.at(-1), ["off", "off"]);
    assert.equal(requests, 0, "turning off does not request permission");

    await act(async () => { enabledBox.click(); });
    assert.deepEqual(writes.at(-1), ["on", "off"]);
    assert.equal(requests, 1, "turning back on with default permission requests once");

    await act(async () => { backgroundBox.click(); });
    assert.deepEqual(writes.at(-1), ["on", "on"]);
    assert.equal(requests, 1, "the background-only toggle never requests permission");
  } finally { view.unmount(); }
});

test("denied permission shows the state and the browser-allowed sentence without requesting again", () => {
  let requests = 0;
  const view = mount(createElement(Settings, {
    install: installFacts(), ready: true, onClose() {}, prefsPersistence: "installation", initialSection: "display",
    completionPermission: "denied",
    completionPrefs: { get: defaultCompletionPrefs, set() {} },
    onRequestCompletionPermission: () => { requests += 1; return "denied"; },
  }));
  try {
    assert.match(view.container.textContent, /denied/);
    assert.match(view.container.textContent, /browser must allow notifications for this site/);
    const box = view.container.querySelector('input[aria-label="Notify when a task finishes"]');
    act(() => { box.click(); box.click(); });
    assert.equal(requests, 0);
  } finally { view.unmount(); }
});

test("a fresh profile with enabled=on and permission default offers an explicit Allow action (R-4)", async () => {
  let requests = 0;
  let prefs = defaultCompletionPrefs();
  const view = mount(createElement(Settings, {
    install: installFacts(), ready: true, onClose() {}, prefsPersistence: "installation", initialSection: "display",
    completionPermission: "default",
    completionPrefs: { get: () => prefs, set: (next) => { prefs = next; } },
    onRequestCompletionPermission: () => { requests += 1; return "granted"; },
  }));
  try {
    assert.equal(requests, 0, "still no request on render");
    const allow = view.container.querySelector('button[aria-label="Allow notifications"]');
    assert.ok(allow, "the explicit Allow notifications control must be present while permission is default");
    await act(async () => { allow.click(); });
    assert.equal(requests, 1, "the explicit action requests permission without requiring an off/on toggle");
    assert.match(view.container.textContent, /Browser permission:/);
  } finally { view.unmount(); }
});
