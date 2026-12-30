/**
 * The two transcript companions: Session (standing choices) and Status (live facts and actions).
 *
 * Falsification: merging the topics back into one card fails the split assertions; removing the
 * Companion tab button's aria wiring or its Escape handling fails the interaction test; restoring a
 * stacked narrow band fails the layout assertions in components.test.mjs and session-peek.test.mjs.
 */
import { test, before, after } from "node:test";
import assert from "node:assert/strict";
import { JSDOM } from "jsdom";
import { createServer } from "vite";
import { createElement } from "react";
import { renderToString } from "react-dom/server";

const dom = new JSDOM("<!doctype html><html><body></body></html>", { url: "https://local.invalid/" });
globalThis.window = dom.window;
globalThis.document = dom.window.document;
Object.defineProperty(globalThis, "navigator", { value: dom.window.navigator, configurable: true });
globalThis.IS_REACT_ACT_ENVIRONMENT = true;

let server;
let SessionUmbrella;
let SessionStatus;
let Companion;
let act;
let createRoot;

before(async () => {
  server = await createServer({
    root: new URL("..", import.meta.url).pathname,
    server: { middlewareMode: true },
    appType: "custom",
    logLevel: "error",
  });
  ({ SessionUmbrella, SessionStatus } = await server.ssrLoadModule("/src/components/SessionHeader.tsx"));
  ({ Companion } = await server.ssrLoadModule("/src/components/Companion.tsx"));
  ({ act } = await import("react"));
  ({ createRoot } = await import("react-dom/client"));
});

after(async () => {
  await server?.close();
});

function session(over = {}) {
  return {
    id: "s1",
    name: "Scratch session",
    cwd: "/Users/you/project",
    state: "idle",
    mode: "sandboxed",
    isolation: "Safehouse workdir=/Users/you/project",
    command: "safehouse -- pi --mode rpc",
    scratch: false,
    messageCount: 4,
    pending: 2,
    contextPercent: 42,
    tokensTotal: 1200,
    cost: 1.234,
    dialogs: [],
    warnings: ["One warning"],
    startedAt: 0,
    ...over,
  };
}

function umbrella(over = {}) {
  return renderToString(
    createElement(SessionUmbrella, {
      session: session(over),
      home: "/Users/you",
      models: [],
      modelError: undefined,
      onRequestModels() {},
      onSelectModel() {},
      scope: { models: [] },
      onManageModels() {},
      thinking: { levels: undefined, error: undefined },
      onRequestThinkingLevels() {},
      onSelectThinkingLevel() {},
      onRename() {},
    }),
  );
}

function status(over = {}) {
  return renderToString(
    createElement(SessionStatus, {
      session: session(over),
      controls: { onStop() {}, retryAvailable: true },
      busy: false,
      warnings: [],
    }),
  );
}

test("Session holds the standing choices; Status holds state, usage and controls", () => {
  const umbrellaDoc = new JSDOM(`<body>${umbrella()}</body>`).window.document;
  assert.ok(umbrellaDoc.querySelector(".session-umbrella"), "the Session card is its own component");
  assert.match(umbrellaDoc.querySelector(".session-umbrella").textContent, /Session/, "it is labelled by topic");
  assert.ok(umbrellaDoc.querySelector(".session-umbrella .where-row"), "workspace stays with the Session umbrella");
  assert.equal(umbrellaDoc.querySelector(".new-in-dir"), null, "the sibling-session action lives in the control menu, not the workspace row");
  assert.equal(umbrellaDoc.querySelector(".session-umbrella .picker"), null, "model and thinking live in the canopy, not the Session card");
  assert.ok(!umbrellaDoc.querySelector(".session-umbrella .session-controls"), "controls are not part of Session");
  assert.ok(!umbrellaDoc.querySelector(".session-umbrella .header-stats"), "usage is not part of Session");

  const statusDoc = new JSDOM(`<body>${status()}</body>`).window.document;
  assert.ok(statusDoc.querySelector(".session-status"), "the Status card is its own component");
  assert.match(statusDoc.querySelector(".session-status").textContent, /Status/, "it is labelled by topic");
  assert.ok(statusDoc.querySelector(".session-status .chip-idle"), "session state lives in Status");
  assert.match(statusDoc.querySelector(".session-status").textContent, /queued/, "queued count lives in Status");
  assert.ok(statusDoc.querySelector(".session-status .header-stats"), "context and cost live in Status");
  assert.ok(statusDoc.querySelector(".session-status .session-controls"), "the action bar lives in Status");
  assert.ok(!statusDoc.querySelector(".session-status .where-row"), "workspace is not part of Status");
});

test("Status keeps lifecycle controls; compact stays in the composer helm only", () => {
  const html = renderToString(
    createElement(SessionStatus, {
      session: session({ state: "streaming" }),
      controls: { onStop() {}, retryAvailable: true, onCompact() {} },
      busy: true,
      warnings: [],
    }),
  );
  const doc = new JSDOM(`<body>${html}</body>`).window.document;
  const labels = [...doc.querySelectorAll(".session-control")].map((el) => el.getAttribute("aria-label"));
  assert.ok(labels.includes("Stop session"), "Stop stays in the status card");
  assert.ok(!labels.includes("Compact context"), "Compact is not repeated in the status card");
  assert.ok(!labels.includes("Reload resources"), "Reload is gone from Pi Central (ADR-0029)");
});

test("a scratch session keeps its scratch marker in Session and offers no sibling action", () => {
  const doc = new JSDOM(`<body>${umbrella({ scratch: true, cwd: "/Users/you/.local/share/pi-central/workspaces/s1" })}</body>`).window.document;
  assert.match(doc.querySelector(".session-umbrella").textContent, /scratch/);
  assert.equal(doc.querySelector(".new-in-dir"), null, "scratch workspaces are not shared project directories");
});

test("Companion gives the card one shared frame and an accessible tab", () => {
  const html = renderToString(
    createElement(
      Companion,
      {
        side: "leading",
        label: "Session details for Scratch session",
        tab: createElement("span", { className: "tab-mark" }, "S"),
        pinned: false,
        onPinned() {},
      },
      createElement("p", null, "Content"),
    ),
  );
  const doc = new JSDOM(`<body>${html}</body>`).window.document;
  const aside = doc.querySelector(".companion.companion-leading");
  assert.ok(aside, "the side drives the grid placement class");
  const tab = aside.querySelector(".companion-tab");
  assert.ok(tab, "the edge tab is a real button");
  assert.equal(tab.tagName, "BUTTON");
  assert.equal(tab.getAttribute("aria-label"), "Session details for Scratch session");
  assert.equal(tab.getAttribute("aria-expanded"), "false");
  const panel = aside.querySelector(".companion-panel");
  assert.equal(tab.getAttribute("aria-controls"), panel.id, "the tab names the panel it opens");
  assert.ok(panel.querySelector(".transcript-header"), "wide and narrow frames share the same content frame");
});

test("pinning opens a companion and Escape closes it without reaching the composer", () => {
  const container = document.createElement("div");
  document.body.appendChild(container);
  const root = createRoot(container);
  let pinned = false;
  const stopBubbling = [];
  const escapeProbe = (event) => stopBubbling.push(event.key);
  window.addEventListener("keydown", escapeProbe);
  try {
    const render = () =>
      act(() => {
        root.render(
          createElement(
            Companion,
            {
              side: "trailing",
              label: "Session status",
              tab: createElement("span", null, "•"),
              pinned,
              onPinned(next) {
                pinned = next;
                render();
              },
            },
            createElement("p", null, "Status content"),
          ),
        );
      });
    render();
    const tab = container.querySelector(".companion-tab");
    act(() => tab.click());
    assert.equal(pinned, true, "clicking the tab pins the card open");
    assert.ok(container.querySelector(".companion.is-open"), "the open state is applied");
    assert.equal(container.querySelector(".companion-tab").getAttribute("aria-expanded"), "true");

    act(() => {
      window.dispatchEvent(new window.KeyboardEvent("keydown", { key: "Escape", bubbles: true }));
    });
    assert.equal(pinned, false, "Escape unpins the card");
    assert.ok(!container.querySelector(".companion.is-open"), "and it closes");
    assert.deepEqual(stopBubbling, [], "the composer's Escape listener never sees the dismissal");
  } finally {
    window.removeEventListener("keydown", escapeProbe);
    act(() => root.unmount());
    container.remove();
  }
});
