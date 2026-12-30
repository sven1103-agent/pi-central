/**
 * The session controls menu: one control-wheel button in the HUD corner, opening the session's actions with icons and
 * labels.
 *
 * Falsification, each named test:
 *   - filtering compact out of the menu fails "the wheel menu lists compact and stop with icons and labels";
 *   - dropping the icon or the visible label fails the same test;
 *   - removing menu semantics, Escape or outside-click handling fails "the menu is a keyboard menu and closes on Escape";
 *   - rendering items for an action `sessionControlsFor` withheld fails "a session with no actions renders no trigger".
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
const read = (name) => readFileSync(new URL(`../src/${name}`, import.meta.url), "utf8");
const headerSource = read("components/SessionHeader.tsx").replace(/\/\*[\s\S]*?\*\//g, "");

let server;
let SessionControlMenu;

before(async () => {
  server = await createServer({
    root: new URL("..", import.meta.url).pathname,
    server: { middlewareMode: true },
    appType: "custom",
    logLevel: "error",
  });
  ({ SessionControlMenu } = await server.ssrLoadModule("/src/components/SessionControlMenu.tsx"));
});

after(async () => {
  await server?.close();
});

const session = (over = {}) => ({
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
  contextPercent: 12,
  tokensTotal: 4820,
  cost: 0.02,
  dialogs: [],
  warnings: [],
  startedAt: 0,
  ...over,
});

const caps = (calls = []) => ({
  onStop: () => calls.push("stop"),
  onCompact: () => calls.push("compact"),
  onRetry: () => calls.push("retry"),
  retryAvailable: true,
  onForget: () => calls.push("forget"),
  onDelete: () => calls.push("delete"),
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

test("a session with no actions renders no trigger", () => {
  const html = renderToString(createElement(SessionControlMenu, { session: session({ state: "stopped" }) }));
  assert.equal(html, "", "no controls means no orphan wheel button");
});

test("the wheel menu lists compact and stop with icons and labels", () => {
  const view = mount(createElement(SessionControlMenu, { session: session(), ...caps() }));
  const trigger = view.container.querySelector(".hud-controls-trigger");
  assert.ok(trigger, "the wheel trigger renders");
  assert.equal(trigger.getAttribute("aria-label"), "Session controls");
  assert.equal(trigger.getAttribute("aria-haspopup"), "menu");
  assert.equal(trigger.getAttribute("aria-expanded"), "false");
  assert.ok(trigger.querySelector(".navrail-icon"), "the trigger reuses the main Settings gear icon");
  assert.ok(trigger.querySelector("svg circle"), "the gear is the drawn activity-bar mark, not a font glyph");
  assert.equal(view.container.querySelector(".session-control-menu-list"), null, "closed by default");

  act(() => trigger.click());
  const menu = view.container.querySelector(".session-control-menu-list");
  assert.ok(menu, "clicking the wheel opens the menu");
  assert.equal(menu.getAttribute("role"), "menu");
  assert.equal(trigger.getAttribute("aria-expanded"), "true");
  assert.equal(trigger.getAttribute("aria-controls"), menu.id);

  const items = [...menu.querySelectorAll('[role="menuitem"]')];
  assert.deepEqual(
    items.map((item) => item.querySelector(".session-control-menu-label").textContent),
    ["Compact context", "Stop session"],
    "compact and stop are offered with their labels",
  );
  for (const item of items) {
    assert.ok(item.querySelector(".session-control-menu-icon svg"), `${item.textContent} carries its icon`);
  }
  assert.equal(document.activeElement, items[0], "focus lands on the first enabled item");

  const calls = [];
  view.unmount();
  const second = mount(createElement(SessionControlMenu, { session: session(), ...caps(calls) }));
  act(() => second.container.querySelector(".hud-controls-trigger").click());
  act(() => [...second.container.querySelectorAll('[role="menuitem"]')][0].click());
  assert.deepEqual(calls, ["compact"], "compact reaches the shell");
  assert.equal(second.container.querySelector(".session-control-menu-list"), null, "choosing closes the menu");
  assert.equal(document.activeElement, second.container.querySelector(".hud-controls-trigger"), "and returns focus to the wheel");
  second.unmount();
});

test("the menu is a keyboard menu and closes on Escape", () => {
  const view = mount(createElement(SessionControlMenu, { session: session({ state: "failed" }), ...caps() }));
  const trigger = view.container.querySelector(".hud-controls-trigger");
  act(() => trigger.click());
  const menu = view.container.querySelector(".session-control-menu-list");
  const items = [...menu.querySelectorAll('[role="menuitem"]')];
  assert.deepEqual(
    items.map((item) => item.querySelector(".session-control-menu-label").textContent),
    ["Retry", "Forget", "Delete session"],
  );
  assert.match(items.at(-1).className, /is-danger/, "the destructive action is styled as destructive");

  act(() => {
    document.activeElement.dispatchEvent(new window.KeyboardEvent("keydown", { key: "ArrowDown", bubbles: true }));
  });
  assert.equal(document.activeElement, items[1], "ArrowDown moves to the next item");

  const escaped = [];
  const probe = (event) => escaped.push(event.key);
  window.addEventListener("keydown", probe);
  try {
    act(() => {
      document.activeElement.dispatchEvent(new window.KeyboardEvent("keydown", { key: "Escape", bubbles: true }));
    });
    assert.equal(view.container.querySelector(".session-control-menu-list"), null, "Escape closes the menu");
    assert.equal(document.activeElement, trigger, "and returns focus to the wheel");
    assert.deepEqual(escaped, [], "the composer's Escape listener never sees the dismissal");
  } finally {
    window.removeEventListener("keydown", probe);
    act(() => document.body.dispatchEvent(new window.Event("pointerdown", { bubbles: true })));
    view.unmount();
  }
});

test("workspace actions sit together in the menu after a separator", () => {
  const calls = [];
  const view = mount(
    createElement(SessionControlMenu, {
      session: session(),
      ...caps(calls),
      onNewInDirectory: (cwd) => calls.push(`new:${cwd}`),
      onCopyWorkspace: () => calls.push("copy"),
      onRevealWorkspace: () => calls.push("reveal"),
    }),
  );
  act(() => view.container.querySelector(".hud-controls-trigger").click());
  const menu = view.container.querySelector(".session-control-menu-list");
  const labels = [...menu.querySelectorAll('[role="menuitem"] .session-control-menu-label')].map((el) => el.textContent);
  assert.deepEqual(labels, [
    "Compact context",
    "Stop session",
    "New session here",
    "Copy workspace path",
    "Show in file manager",
  ]);
  const separator = menu.querySelector('[role="separator"]');
  assert.ok(separator, "workspace actions are separated from the session lifecycle actions");
  const items = [...menu.querySelectorAll('[role="menuitem"]')];
  assert.equal(separator.nextElementSibling, items[2], "the workspace section starts directly after the separator");
  assert.equal(items.at(-2).querySelector(".session-control-menu-label").textContent, "Copy workspace path");
  assert.equal(items.at(-1).querySelector(".session-control-menu-label").textContent, "Show in file manager");
  for (const item of items.slice(2)) assert.ok(item.querySelector(".session-control-menu-icon svg"), `${item.textContent} carries an icon`);

  act(() => items.at(-2).click());
  assert.deepEqual(calls, ["copy"], "copy reaches the shell");
  view.unmount();
});

test("New session here is a separated workspace action in the menu", () => {
  const calls = [];
  const view = mount(
    createElement(SessionControlMenu, {
      session: session(),
      ...caps(),
      onNewInDirectory: (cwd) => calls.push(cwd),
    }),
  );
  act(() => view.container.querySelector(".hud-controls-trigger").click());
  const menu = view.container.querySelector(".session-control-menu-list");
  const labels = [...menu.querySelectorAll('[role="menuitem"] .session-control-menu-label')].map((el) => el.textContent);
  assert.deepEqual(labels, ["Compact context", "Stop session", "New session here"]);
  const separator = menu.querySelector('[role="separator"]');
  assert.ok(separator, "the workspace action is separated from the session's own lifecycle actions");
  const items = [...menu.querySelectorAll('[role="menuitem"]')];
  assert.equal(items.at(-2).nextElementSibling, separator, "the separator sits directly before the workspace section");
  assert.equal(separator.nextElementSibling, items.at(-1));
  assert.ok(items.at(-1).querySelector(".session-control-menu-icon svg"), "the new-session entry carries its plus icon");

  act(() => items.at(-1).click());
  assert.deepEqual(calls, ["/Users/you/project"], "the entry starts a session in this session's directory");
  assert.equal(view.container.querySelector(".session-control-menu-list"), null, "choosing closes the menu");
  view.unmount();

  const scratch = mount(
    createElement(SessionControlMenu, {
      session: session({ scratch: true }),
      ...caps(),
      onNewInDirectory: (cwd) => calls.push(cwd),
    }),
  );
  act(() => scratch.container.querySelector(".hud-controls-trigger").click());
  assert.ok(
    ![...scratch.container.querySelectorAll('[role="menuitem"]')].some((item) => /New session here/.test(item.textContent)),
    "scratch sessions are not offered a new session in an app-owned workspace",
  );
  assert.equal(scratch.container.querySelector('[role="separator"]'), null, "and no empty separator is drawn");
  scratch.unmount();
});

test("a compacting session shows a disabled item, and outside clicks close the menu", () => {
  const view = mount(
    createElement(SessionControlMenu, { session: session({ compacting: true }), ...caps() }),
  );
  const trigger = view.container.querySelector(".hud-controls-trigger");
  act(() => trigger.click());
  const items = [...view.container.querySelectorAll('[role="menuitem"]')];
  assert.equal(items[0].disabled, true, "Compacting context is disabled while a compaction is running");
  assert.match(items[0].textContent, /Compacting context/);
  assert.equal(document.activeElement, items[1], "focus skips the disabled item");

  act(() => document.body.dispatchEvent(new window.Event("pointerdown", { bubbles: true })));
  assert.equal(view.container.querySelector(".session-control-menu-list"), null, "an outside press closes the menu");
  view.unmount();
});

test("SessionActions renders the wheel menu instead of the old icon bar", () => {
  const actionsSource = /export function SessionActions[\s\S]*?\n\}\n/.exec(headerSource)?.[0] ?? "";
  assert.ok(actionsSource.length > 0, "SessionActions must exist");
  assert.match(actionsSource, /<SessionControlMenu/, "the HUD actions slot uses the menu component");
  assert.ok(!/cardControls|onCompact:\s*undefined|onReload:\s*undefined/.test(actionsSource), "compact is not filtered out, and no reload capability remains");

  const trigger = /(?:^|\n)\.hud-controls-trigger\s*\{([^}]*)\}/.exec(css)?.[1] ?? "";
  assert.match(trigger, /background:\s*var\(--panel-3\)/, "the trigger declares its own surface");
  assert.match(trigger, /font:\s*inherit/, "and its own font");
  const list = /(?:^|\n)\.session-control-menu-list\s*\{([^}]*)\}/.exec(css)?.[1] ?? "";
  assert.match(list, /position:\s*absolute/);
  assert.match(list, /z-index:\s*40/);
  assert.match(list, /background:\s*var\(--panel\)/);
  assert.ok(!/\.session-control-menu-backdrop/.test(css), "the menu has no modal backdrop");
});
