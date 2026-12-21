import assert from "node:assert/strict";
import { after, before, test } from "node:test";
import { JSDOM } from "jsdom";
import { createServer } from "vite";

const dom = new JSDOM("<!doctype html><html><body></body></html>", { url: "https://local.invalid/" });
globalThis.window = dom.window;
globalThis.document = dom.window.document;
Object.defineProperty(globalThis, "navigator", { value: dom.window.navigator, configurable: true });
globalThis.IS_REACT_ACT_ENVIRONMENT = true;

let server, BoxProfileSelectionPage, act, createElement, createRoot;
before(async () => {
  server = await createServer({
    root: new URL("..", import.meta.url).pathname,
    server: { middlewareMode: true, hmr: false },
    appType: "custom",
    logLevel: "error",
    optimizeDeps: { noDiscovery: true, include: [] },
  });
  ({ BoxProfileSelectionPage } = await server.ssrLoadModule("/src/components/BoxProfileSelectionPage.tsx"));
  ({ act, createElement } = await import("react"));
  ({ createRoot } = await import("react-dom/client"));
});
after(async () => {
  await server?.close();
  dom.window.close();
});

const starter = { name: "pi-central", path: "/p/profile.toml", state: "missing", canReveal: false };
const facts = {
  active: { kind: "box", profile: starter.name }, source: "default", required: true,
  restartRequired: false, canKeepSafehouse: false,
  box: { starter, starterName: starter.name, profiles: [] },
};
const available = [
  { name: "alpha", host: "alpha.test", modelCount: 2 },
  { name: "beta", host: "beta.test", modelCount: 1, blocked: "Set the credential before creating the profile." },
];
function preview(names, ticket) {
  return { status: "preview", cwd: "/check", ticket, preview: {
    providers: available.filter(({ name }) => names.includes(name)).map((provider) => ({
      ...provider, route: provider.blocked === undefined ? "active" : "inactive",
    })),
    available, files: [], notes: [], model: ticket,
    ...(names.length === 0 ? { problem: "Choose at least one provider." } : {}),
  } };
}
function mount(t) {
  const container = document.createElement("div");
  document.body.append(container);
  const root = createRoot(container);
  t.after(() => { act(() => root.unmount()); container.remove(); });
  const sent = [];
  const send = (control) => { sent.push(control); return true; };
  function render(reply) {
    act(() => root.render(createElement(BoxProfileSelectionPage, {
      facts, connection: { connected: true, send, reply }, onExit() {},
    })));
  }
  render();
  return { container, sent, answer(request, outcome) { render({ requestId: request.requestId, outcome }); } };
}

// Hold the reply: navigating at send time would replace the choice page with a bare review header.
test("starter setup stays on the choice page until a complete review arrives", (t) => {
  const { container, sent, answer } = mount(t);
  const choice = container.querySelector("h1");
  const start = container.querySelector(".box-setup-start");
  act(() => { start.focus(); start.click(); });
  assert.equal(sent[0]?.operation.action, "previewSelection");
  assert.ok(container.querySelector("h1") === choice);
  assert.ok(document.activeElement === start);
  assert.equal(container.querySelector(".box-profile-review"), null);
  assert.ok(container.querySelector(".loader"), "the wait is visible while the review is being prepared");

  answer(sent[0], preview(["alpha", "beta"], "initial"));
  assert.equal(container.querySelector("h1").textContent, "Review the suggested setup");
  assert.equal(container.querySelectorAll(".box-provider-choice input").length, 2);
  assert.equal(container.querySelector(".loader"), null, "the loader leaves when the review arrives");
  assert.equal(sent.length, 1, "the review must not send a duplicate preview on mount");
});

test("cancelling preparation ignores a late reply and a failure stays on the choice page", (t) => {
  const { container, sent, answer } = mount(t);
  const start = container.querySelector(".box-setup-start");
  act(() => start.click());
  act(() => window.dispatchEvent(new window.KeyboardEvent("keydown", { key: "Escape", cancelable: true })));
  answer(sent[0], preview(["alpha"], "cancelled"));
  assert.ok(container.querySelector(".box-setup-start") === start);

  act(() => start.click());
  answer(sent[1], { status: "error", message: "Could not read Pi settings." });
  assert.match(container.querySelector('[role="alert"]').textContent, /Could not read Pi settings/);
  assert.equal(start.getAttribute("aria-disabled"), null);
});

// Withhold replies so this fails if checkboxes wait on the server, if a waiting line appears,
// or if a newer click is dropped while the older request still holds the ticket.
test("rapid checkbox edits paint once, keep focus, and save only the latest confirmed selection", (t) => {
  const { container, sent, answer } = mount(t);
  act(() => container.querySelector(".box-setup-start").click());
  answer(sent[0], preview(["alpha", "beta"], "initial"));
  const review = container.querySelector(".box-profile-review");
  const heading = container.querySelector("h1");
  const save = container.querySelector(".box-setup-actions .btn-primary");
  const [alpha, beta] = container.querySelectorAll(".box-provider-choice input");
  const details = container.querySelector("details");
  details.open = true;

  act(() => { beta.focus(); beta.click(); });
  assert.deepEqual([alpha.checked, beta.checked], [true, false], "the click is shown before the reply");
  assert.deepEqual(sent[1].operation.providers, ["alpha"]);
  assert.equal(save.getAttribute("aria-disabled"), "true");
  act(() => save.click());
  assert.equal(sent.length, 2, "a pending preview cannot save using an older ticket");

  act(() => { alpha.focus(); alpha.click(); });
  assert.deepEqual([alpha.checked, beta.checked], [false, false]);
  assert.equal(save.disabled, true);
  assert.match(container.querySelector('.box-provider-status > span:not([aria-hidden])').textContent, /Choose at least one provider/);
  assert.equal(sent.length, 2, "do not overlap ticket-issuing requests");
  assert.doesNotMatch(review.textContent, /Working out what this profile would contain/);

  answer(sent[1], preview(["alpha"], "old"));
  assert.deepEqual(sent[2].operation.providers, []);
  assert.deepEqual([alpha.checked, beta.checked], [false, false], "an older reply cannot roll back the checkmarks");
  assert.equal(container.querySelector(".box-starting-model").textContent, "initial", "skip superseded preview details too");
  answer(sent[2], preview([], "empty"));
  assert.equal(save.disabled, true);

  act(() => alpha.click());
  assert.equal(alpha.checked, true);
  assert.equal(save.getAttribute("aria-disabled"), "true");
  answer(sent[3], preview(["alpha"], "confirmed"));
  assert.ok(container.querySelector("h1") === heading);
  assert.ok(container.querySelector(".box-profile-review") === review);
  assert.ok(container.querySelector("details") === details && details.open);
  assert.ok(document.activeElement === alpha);
  assert.equal(container.querySelector(".loader"), null);
  act(() => save.click());
  assert.deepEqual(sent[4].operation, { action: "createSelection", ticket: "confirmed" });
});
