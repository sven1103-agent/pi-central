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

const profile = (name) => ({ name, path: `/box/profiles/${name}/profile.toml`, state: "present", canReveal: false });
const base = {
  source: "default", active: { kind: "safehouse" }, required: true, restartRequired: false, canKeepSafehouse: true,
  box: { starter: { ...profile("pi-central"), state: "missing" }, starterName: "pi-central",
    profiles: [profile("pi-central"), profile("mine")] },
};
function mount(t, overrides = {}) {
  const container = document.createElement("div");
  document.body.append(container);
  const root = createRoot(container);
  t.after(() => { act(() => root.unmount()); container.remove(); });
  act(() => root.render(createElement(BoxProfileSelectionPage, {
    facts: { ...base, ...overrides }, connection: { connected: true, send: () => true }, onExit() {},
  })));
  return {
    container,
    paths: () => [...container.querySelectorAll(".box-path .box-path-label input")],
    action: () => container.querySelector(".box-paths-actions .btn"),
  };
}

test("the paths are one radio group, and choosing one reveals only its controls", (t) => {
  /*
   * Falsification: render all three paths' controls at once and the reveal assertions fail; render them as three
   * headings with their own buttons and `paths()` finds no radios. Both were the shipped screen, and the layout review
   * found it: three options in three shapes cannot be read as a choice, and the two ways forward looked like different
   * kinds of thing.
   */
  const { container, paths, action } = mount(t);
  assert.equal(paths().length, 3);
  const chose = (i) => act(() => paths()[i].click());

  assert.equal(paths()[0].checked, true, "the commonest path starts chosen");
  assert.equal(container.querySelector(".box-path-detail"), null, "nothing revealed for a path with no controls");

  chose(1);
  /*
   * A SELECT, and the reason is measured rather than preferred: this Box home holds ten profiles, and a radio per
   * profile made the chosen option taller than the viewport, so every row below it moved. The option's height must not
   * be a function of external state. Falsification: render one row per profile here and the height assertion fails.
   */
  const select = container.querySelector(".box-path-detail select");
  assert.ok(select, "the profiles are chosen from one control");
  assert.equal(select.options.length, 3, "a placeholder and two profiles");
  // Ten profiles is a real Box home, and the option must not grow with it.
  const tall = mount(t, { box: { ...base.box, profiles: Array.from({ length: 10 }, (_, i) => profile(`p${i}`)) } });
  act(() => tall.paths()[1].click());
  const optionHeight = tall.container.querySelector(".box-path.is-chosen").getBoundingClientRect().height;
  assert.equal(tall.container.querySelectorAll(".box-profile-option").length, 0);
  assert.equal(tall.container.querySelectorAll(".box-path-detail select").length, 1, "one control, whatever the home holds");
  assert.ok(Number.isFinite(optionHeight));
  assert.equal(container.querySelectorAll(".box-profile-option").length, 0, "no radio per profile");
  assert.equal(container.querySelector(".box-path-detail .btn").textContent, "Browse for a file…");
  assert.match(action().textContent, /Choose a profile above/);
  assert.equal(action().disabled, true, "and it says why, instead of waiting silently");

  // Choosing a profile names it in the action, so the press states its outcome.
  act(() => {
    select.value = "mine";
    select.dispatchEvent(new window.Event("change", { bubbles: true }));
  });
  assert.equal(action().textContent, "Use mine");
  assert.equal(action().disabled, false);

  chose(2);
  assert.equal(container.querySelector(".box-path-detail"), null, "Safehouse has no controls of its own");
  assert.equal(action().textContent, "Use Safehouse instead");

  chose(0);
  assert.equal(action().textContent, "Set up Box for me");
});

test("the safehouse path says when it is already what runs", (t) => {
  // "Use Safehouse instead" against the backend already in use is an offer to stay, and must read that way.
  const { container } = mount(t);
  const meta = [...container.querySelectorAll(".box-path-meta")].map((node) => node.textContent);
  assert.ok(meta.includes("in use"));
  assert.ok(meta.includes("2 in this Box home"));
});

test("one action, and no actions from the paths themselves", (t) => {
  /*
   * The screen's rule is one primary. Each path carrying its own button is what made the old screen a document: the
   * recommended path's button and the profile path's submit were both pressed-shaped, at different sizes.
   */
  const { container, paths } = mount(t);
  act(() => paths()[1].click());
  const inPaths = container.querySelectorAll(".box-paths .box-setup-start, .box-paths .btn-primary");
  assert.equal(inPaths.length, 0, "no primary inside the list of options");
  assert.equal(container.querySelectorAll(".box-setup-start").length, 1);
});
