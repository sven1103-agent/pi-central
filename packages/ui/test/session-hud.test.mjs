/**
 * The session HUD replaces the two margin companions.
 *
 * Falsification, each named test:
 *   - rendering the old Companion frame from Transcript fails "the transcript mounts one HUD, not the companion frame";
 *   - moving the title into a side column or changing the equal side tracks fails "the session name is centered on top of the HUD";
 *   - putting the session name anywhere but the centered top of the HUD fails "the session name is centered on top of the HUD";
 *   - printing a `working` / `idle` chip beside the live sentence fails "the metrics omit the redundant working and idle state chips";
 *   - dropping the dense layout or the Details disclosure fails "narrow containers and reading focus fold the HUD and unfold the controls";
 *   - removing the Details button's aria wiring or Escape handling fails "Details exposes the drawer and Escape returns
 *     focus to the toggle";
 *   - making the HUD no wider than the reading lane fails "the HUD is allowed to grow wider than the transcript lane".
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

const read = (name) => readFileSync(new URL(`../src/${name}`, import.meta.url), "utf8");
const css = read("styles.css").replace(/\/\*[\s\S]*?\*\//g, "");
const transcriptSource = read("components/Transcript.tsx").replace(/\/\*[\s\S]*?\*\//g, "");
const appSource = read("App.tsx").replace(/\/\*[\s\S]*?\*\//g, "");

let server;
let SessionHud;
let SessionMetrics;
let SessionBadges;
let SessionWorkspace;

before(async () => {
  server = await createServer({
    root: new URL("..", import.meta.url).pathname,
    server: { middlewareMode: true },
    appType: "custom",
    logLevel: "error",
  });
  ({ SessionHud } = await server.ssrLoadModule("/src/components/SessionHud.tsx"));
  ({ SessionMetrics, SessionBadges, SessionWorkspace } = await server.ssrLoadModule("/src/components/SessionHeader.tsx"));
});

after(async () => {
  await server?.close();
});

const props = (over = {}) => ({
  liveTurn: undefined,
  toolCalls: [],
  stateWord: "idle",
  controls: createElement("button", { type: "button", className: "probe-model" }, "Model"),
  sessionLabel: "review-ui",
  title: createElement("h2", { className: "hud-session-title" }, "review-ui"),
  workspace: createElement("div", { className: "where-row" }, createElement("span", { className: "where" }, "~/project")),
  metrics: createElement("div", { className: "probe-metrics" }, "+2 queued"),
  context: createElement("div", { className: "probe-context" }, "context"),
  actions: createElement("button", { type: "button", className: "probe-action" }, "Stop"),
  warnings: [],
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

test("the session name is centered on top of the HUD", () => {
  const doc = new JSDOM(`<!doctype html><body>${renderToString(createElement(SessionHud, props()))}</body>`).window.document;
  const hud = doc.querySelector(".hud");
  assert.ok(hud, "the HUD renders");
  assert.equal(hud.getAttribute("aria-label"), "Session HUD for review-ui");
  const head = hud.querySelector(".hud-head");
  assert.ok(head.querySelector(".hud-title .hud-session-title"), "the title sits in the HUD head");
  assert.ok(head.querySelector(".hud-head-tools .hud-actions .probe-action"), "lifecycle actions sit at the right of the head");
  assert.ok(hud.querySelector(".hud-workspace .where-row"), "the workspace is its own row under the title");
  assert.match(css, /\.where-copy\s*\{[^}]*background:\s*transparent/, "the workspace copy target stays visually quiet");
  assert.ok(hud.querySelector(".hud-main .canopy .canopy-metrics .probe-metrics"), "status chips sit inside the live row");
  assert.ok(hud.querySelector(".hud-main .canopy .probe-model"), "the model/reasoning trigger shares the live row");
  const main = hud.querySelector(".hud-main");
  assert.equal(main?.nextElementSibling?.className, "hud-context-row", "the context gauge owns the row below the live row");
  assert.ok(hud.querySelector(".hud-context-row .probe-context"), "context usage is rendered only in that row");
  assert.equal(hud.querySelector(".hud-status, .hud-session, .hud-glance"), null, "no leftover left/right sections or duplicate glance");

  const headRule = /(?:^|\n)\.hud-head\s*\{([^}]*)\}/.exec(css)?.[1] ?? "";
  assert.match(headRule, /grid-template-columns:\s*minmax\(0, 1fr\) auto minmax\(0, 1fr\)/, "equal side tracks keep the title truly centered");
  const titleRule = /(?:^|\n)\.hud-title\s*\{([^}]*)\}/.exec(css)?.[1] ?? "";
  assert.match(titleRule, /grid-column:\s*2/, "the title is the center column");
  assert.match(titleRule, /justify-content:\s*center/);
  const mainRule = /(?:^|\n)\.hud-main\s*\{([^}]*)\}/.exec(css)?.[1] ?? "";
  assert.match(mainRule, /justify-content:\s*center/, "live action, metrics and trigger share the centered row");

  const titleRow = /(?:^|\n)\.hud-session-title\s*\{([^}]*)\}/.exec(css)?.[1] ?? "";
  assert.match(titleRow, /display:\s*grid/, "the name and badge use balanced tracks instead of shifting the group");
  assert.match(titleRow, /grid-template-columns:\s*1fr auto 1fr/, "the name owns the centre track");
  assert.match(css, /\.hud-session-title \.session-name\s*\{[^}]*grid-column:\s*2/, "the name is centred in the middle track");
  assert.match(css, /\.hud-session-title \.chip-scratch\s*\{[^}]*grid-column:\s*3/, "the scratch badge sits beside it without moving the name");

  const canopyRule = /(?:^|\n)\.hud \.canopy\s*\{([^}]*)\}/.exec(css)?.[1] ?? "";
  assert.match(canopyRule, /display:\s*grid/, "the main row shares the header's equal side tracks");
  assert.match(canopyRule, /grid-template-columns:\s*1fr auto 1fr/, "the live row keeps equal side tracks around status chips");
  assert.match(css, /\.hud \.canopy > \.live-turn\s*\{[^}]*grid-column:\s*1/, "live turn is the left track");
  assert.match(css, /\.hud \.canopy > \.canopy-metrics\s*\{[^}]*grid-column:\s*2/, "chips are the centre track");
  assert.match(css, /\.hud \.canopy > \.canopy-controls\s*\{[^}]*grid-column:\s*3/, "the model trigger is the right track");

  const indexRule = /\.canopy \.live-turn-index\s*\{([^}]*)\}/.exec(css)?.[1] ?? "";
  assert.match(indexRule, /align-items:\s*center/, "the step/label/clock row aligns on centres rather than baselines");
  assert.match(indexRule, /height:\s*24px/, "and shares the status row's 24px line");
  // The base rule, not the ≤560px override that hides the clock: the one that lays the group out.
  const clockRule = [...css.matchAll(/\.canopy \.live-turn-clock\s*\{([^}]*)\}/g)].map((m) => m[1]).find((body) => /order:/.test(body)) ?? "";
  assert.match(clockRule, /align-items:\s*center/, "the clock icon and time share one centre");
  assert.match(clockRule, /line-height:\s*1/);
  assert.match(css, /\.live-turn-clock-icon\s*\{[^}]*display:\s*block/, "the SVG is a block box, so no inline baseline can move it");

  const contextRow = /(?:^|\n)\.hud-context-row\s*\{([^}]*)\}/.exec(css)?.[1] ?? "";
  assert.match(contextRow, /width:\s*50%/, "the context row is half the HUD width");
  assert.match(contextRow, /margin:\s*0 auto/, "and stays centred under the live row");
  assert.match(css, /\.hud-context-row \.context-tiles\s*\{[^}]*width:\s*100%/, "the tiles fill that row");
  assert.match(css, /\.hud-context-row \.context-tile\s*\{[^}]*flex:\s*1 1 0/, "the twenty tiles share the row width");
});

test("the status chips omit idle and streaming, and carry no cost or context text", () => {
  for (const state of ["idle", "streaming"]) {
    const doc = new JSDOM(
      `<!doctype html><body>${renderToString(createElement(SessionBadges, { session: session({ state }) }))}</body>`,
    ).window.document;
    assert.equal(doc.querySelector(".hud-metrics"), null, `${state} prints no redundant state chip`);
  }
  for (const [state, label] of [
    ["awaiting-approval", "needs you"],
    ["failed", "failed"],
    ["stopped", "stopped"],
  ]) {
    const doc = new JSDOM(
      `<!doctype html><body>${renderToString(createElement(SessionBadges, { session: session({ state }) }))}</body>`,
    ).window.document;
    assert.match(doc.querySelector(".hud-metrics").textContent, new RegExp(label), `${state} keeps its meaningful state word`);
  }
  const queued = new JSDOM(
    `<!doctype html><body>${renderToString(createElement(SessionBadges, { session: session({ pending: 2 }) }))}</body>`,
  ).window.document;
  assert.match(queued.querySelector(".hud-metrics").textContent, /\+2 queued/, "queued work remains visible");
  assert.doesNotMatch(queued.querySelector(".hud-metrics").textContent, /\$0\.0200|ctx /, "cost and context have moved out of the live row");
});

test("the HUD context row shows tiles only, with no ctx label or cost", () => {
  const doc = new JSDOM(
    `<!doctype html><body>${renderToString(createElement(SessionMetrics, { session: session({}) }))}</body>`,
  ).window.document;
  assert.equal(doc.querySelectorAll(".context-tile").length, 20);
  assert.equal(doc.querySelector(".context-meter-label"), null, "the ctx/% label is removed from the HUD row");
  assert.equal(doc.querySelector(".hud-metrics"), null, "the tiles are not mixed into the live row");
  assert.doesNotMatch(doc.body.textContent, /ctx |\$0\.0200/, "no context text or cost in the row");
});

test("the transcript mounts one HUD, not the companion frame", () => {
  const hud = transcriptSource.indexOf("<SessionHud");
  const main = transcriptSource.indexOf('<div className="transcript-main">');
  assert.ok(hud > 0 && main > 0, "the HUD and the reading column both render");
  assert.ok(hud < main, "the HUD is a sibling before the reading column");
  assert.ok(!/companion|Companion/i.test(transcriptSource), "the margin companions and their tabs are gone");
  assert.ok(!/has-header/.test(transcriptSource), "the old companion grid mode is not part of the transcript any more");
  assert.match(appSource, /hudTitle=\{/, "the shell passes the centered title into the HUD");
  assert.match(appSource, /hudMetrics=\{/, "and the status chips");
  assert.match(appSource, /hudContext=\{/, "and the dedicated context row");
  assert.match(appSource, /hudActions=\{/, "and the lifecycle actions");
  assert.ok(!/hudSession|hudStatus|sessionCompanion|statusCompanion/.test(appSource), "no old section slots remain");
});

test("the idle HUD keeps the last turn's stats in the live row", () => {
  const doc = new JSDOM(
    `<!doctype html><body>${renderToString(createElement(SessionHud, props({ lastTurn: { step: 3, phase: "reasoning", startedAt: 0, endedAt: 42_000 } })))}</body>`,
  ).window.document;
  const card = doc.querySelector(".hud .canopy .live-turn");
  assert.ok(card, "the finished turn is rendered in the existing live row");
  assert.equal(card.querySelector(".live-turn-index-number").textContent, "3");
  assert.equal(card.querySelector(".live-turn-time").textContent, "42s");
  assert.equal(card.querySelector(".live-turn-status-text").textContent, "Done");
  assert.equal(doc.querySelector(".live-turn.is-idle"), null, "no placeholder replaces the last turn");
});

test("the HUD sizes to its content and is capped wider than the transcript lane", () => {
  const hud = /(?:^|\n)\.hud\s*\{([^}]*)\}/.exec(css)?.[1] ?? "";
  assert.match(hud, /width:\s*fit-content/, "the HUD is only as wide as its content needs");
  assert.match(hud, /max-width:\s*min\(calc\(100% - 36px\), 1244px\)/, "capped so a long status or warning cannot outgrow the column");
  assert.match(hud, /padding:\s*var\(--sp-2\) var\(--sp-4\)/, "a little horizontal padding keeps the content un-squeezed");
  assert.match(hud, /background:\s*var\(--panel\)/, "one unified surface, not two margin cards");
  assert.match(hud, /border-radius:\s*var\(--r-3\)/);
  const narrow = /@container transcript \(max-width: 900px\)\s*\{([\s\S]*?)\n\}/.exec(css)?.[1] ?? "";
  assert.match(narrow, /\.hud\s*\{\s*width:\s*calc\(100% - 36px\);\s*max-width:\s*none;/, "the dense form uses the available narrow width instead of shrinking to a sliver");

  const lane = /(?:^|\n)\.transcript-main\s*\{([^}]*)\}/.exec(css)?.[1] ?? "";
  assert.match(lane, /max-width:\s*var\(--reading-measure\)/, "the conversation keeps its own, narrower measure");
  const centring = /\.transcript-wrap:not\(\.has-header\) \.transcript-main\s*\{([^}]*)\}/.exec(css)?.[1] ?? "";
  assert.match(centring, /margin-inline:\s*auto/, "and stays centred below the wider HUD");
});

test("narrow containers and reading focus fold the HUD and unfold the controls", () => {
  const narrow = /@container transcript \(max-width: 900px\)\s*\{([\s\S]*?)\n\}/.exec(css)?.[1] ?? "";
  assert.ok(narrow.length > 0, "the HUD has a narrow container form");
  assert.match(narrow, /\.hud-actions\s*\{\s*display:\s*none;/, "lifecycle actions hide in the dense row");
  assert.match(narrow, /\.hud\.is-open \.hud-actions\s*\{\s*display:\s*flex;/, "and come back when the drawer opens");
  assert.doesNotMatch(narrow, /\.hud-workspace\s*\{\s*display:\s*none;/, "the workspace row stays visible in the dense form");
  assert.match(narrow, /\.hud-workspace\s*\{\s*padding-top:\s*2px;/, "and keeps its place under the centered title");
  assert.match(narrow, /\.hud-toggle\s*\{\s*display:\s*inline-flex;/, "the Details button appears in the dense form");
  assert.match(narrow, /\.hud \.canopy\s*\{\s*gap:\s*var\(--sp-2\);/, "the central row tightens in the dense form");

  const veryNarrow = /@container transcript \(max-width: 560px\)\s*\{([\s\S]*?)\n\}/.exec(css)?.[1] ?? "";
  assert.match(veryNarrow, /\.hud-toggle-text\s*\{\s*display:\s*none;/, "the smallest form reduces Details to its chevron");
  assert.match(veryNarrow, /\.hud \.hud-metrics \.header-cost\s*\{\s*display:\s*none;/, "and drops cost before context or the live sentence");
  assert.match(veryNarrow, /\.hud \.canopy \.live-turn-clock\s*\{\s*display:\s*none;/, "the clock yields before the live status sentence is clipped");
  assert.match(veryNarrow, /\.hud \.canopy-model-sep,\s*\n\s*\.hud \.canopy-model-level\s*\{\s*display:\s*none;/, "and the trigger reduces to the model name");

  assert.match(/(?:^|\n)\.app\.is-focus \.hud-actions\s*\{([^}]*)\}/.exec(css)?.[1] ?? "", /display:\s*none/, "reading focus folds the HUD");
  assert.match(/(?:^|\n)\.app\.is-focus \.hud\.is-open \.hud-actions\s*\{([^}]*)\}/.exec(css)?.[1] ?? "", /display:\s*flex/, "and Details still reveals the controls");
  assert.match(/(?:^|\n)\.app\.is-focus \.hud-toggle\s*\{([^}]*)\}/.exec(css)?.[1] ?? "", /display:\s*inline-flex/);
});

test("Details exposes the drawer and Escape returns focus to the toggle", () => {
  const view = mount(createElement(SessionHud, props()));
  const toggle = view.container.querySelector(".hud-toggle");
  const workspace = view.container.querySelector(".hud-workspace");
  const actions = view.container.querySelector(".hud-actions");
  assert.ok(toggle && workspace && actions);
  assert.equal(toggle.getAttribute("aria-expanded"), "false");
  assert.equal(toggle.getAttribute("aria-controls"), actions.id, "it names the controls region it unfolds");
  assert.equal(view.container.querySelector(".hud").className, "hud");

  act(() => toggle.click());
  assert.match(view.container.querySelector(".hud").className, /is-open/);
  assert.equal(toggle.getAttribute("aria-expanded"), "true");
  assert.match(toggle.textContent, /Less/);
  assert.equal(toggle.getAttribute("aria-label"), "Hide session controls");

  const escaped = [];
  const probe = (event) => escaped.push(event.key);
  window.addEventListener("keydown", probe);
  try {
    act(() => {
      workspace.querySelector(".where").dispatchEvent(new window.KeyboardEvent("keydown", { key: "Escape", bubbles: true }));
    });
    assert.doesNotMatch(view.container.querySelector(".hud").className, /is-open/, "Escape collapses the drawer");
    assert.equal(document.activeElement, toggle, "and returns focus to Details");
    assert.deepEqual(escaped, [], "the composer's Escape listener never sees the dismissal");
  } finally {
    window.removeEventListener("keydown", probe);
    view.unmount();
  }
});

test("the activity bar rides the HUD's top edge only while the session is active", () => {
  const live = new JSDOM(
    `<!doctype html><body>${renderToString(createElement(SessionHud, props({ liveTurn: { step: 2, phase: "reasoning" } })))}</body>`,
  ).window.document;
  const bar = live.querySelector(".hud.is-active .hud-progress");
  assert.ok(bar, "a live turn gets the top-edge activity bar");
  assert.equal(bar.getAttribute("aria-hidden"), "true", "the bar is decoration; the live card already states the phase");

  const working = new JSDOM(
    `<!doctype html><body>${renderToString(createElement(SessionHud, props({ stateWord: "working" })))}</body>`,
  ).window.document;
  assert.ok(working.querySelector(".hud.is-active .hud-progress"), "streaming without a turn record still shows activity");

  for (const stateWord of ["idle", "failed", "stopped", "needs you"]) {
    const idle = new JSDOM(
      `<!doctype html><body>${renderToString(createElement(SessionHud, props({ stateWord })))}</body>`,
    ).window.document;
    assert.equal(idle.querySelector(".hud-progress"), null, `${stateWord} shows no activity bar`);
    assert.doesNotMatch(idle.querySelector(".hud").className, /is-active/);
  }

  const rule = (selector) => new RegExp(`(?:^|\\n)${selector.replace(/[.*+?^${}()|[\\]\\\\]/g, "\\\\$&")}\\s*\\{([^}]*)\\}`).exec(css)?.[1] ?? "";
  const track = rule(".hud-progress");
  assert.match(track, /position:\s*absolute/);
  assert.match(track, /overflow:\s*hidden/, "the bar clips its travelling segment without clipping the popover");
  assert.match(track, /background:\s*rgba\(63, 163, 131/, "the brand-green track");
  const segment = /(?:^|\n)\.hud-progress::after\s*\{([^}]*)\}/.exec(css)?.[1] ?? "";
  assert.match(segment, /background:\s*var\(--brand\)/, "the travelling segment is the brand token");
  assert.match(segment, /animation:\s*live-turn-activity/);
  assert.match(segment, /transform:\s*translateX/, "it travels by transform, not a layout property");
  assert.match(css, /@media \(prefers-reduced-motion: reduce\)\s*\{[^}]*\.hud-progress::after\s*\{[^}]*transform:\s*translateX\(100%\)/, "reduced motion parks the segment visible");
  const forced = [...css.matchAll(/@media \(forced-colors: active\)\s*\{([\s\S]*?)\n\}/g)]
    .map((match) => match[1])
    .find((block) => block.includes(".hud-progress"));
  assert.ok(forced, "a forced-colors block styles the HUD bar");
  assert.match(forced, /\.hud-progress::after\s*\{[^}]*background:\s*Highlight/, "forced colours keep the bar visible");
  assert.match(rule(".canopy .live-turn::before,\n.canopy .live-turn::after"), /display:\s*none/, "the live card's old bar is hidden so only the HUD carries one");
});

test("warnings stay visible along the HUD's bottom edge", () => {
  const doc = new JSDOM(
    `<!doctype html><body>${renderToString(createElement(SessionHud, props({ warnings: ["one warning", "another"] })))}</body>`,
  ).window.document;
  const warnings = doc.querySelector(".hud .hud-warnings");
  assert.ok(warnings, "warnings render in the HUD");
  assert.equal(warnings.getAttribute("role"), "note");
  assert.match(warnings.textContent, /one warning/);
  assert.match(warnings.textContent, /another/);
});

test("the HUD workspace path is itself the quiet copy target with an inline confirmation", () => {
  const html = renderToString(createElement(SessionWorkspace, {
    session: session(),
    home: "/Users/you",
    onCopyWorkspace() {},
    workspaceCopy: "copied",
  }));
  const doc = new JSDOM(`<body>${html}</body>`).window.document;
  const row = doc.querySelector(".where-row");
  assert.ok(row, "the workspace path keeps its row in the HUD");
  assert.equal(row.querySelectorAll(".where-action").length, 0, "no permanent action cluster crowds the path row");
  const copy = row.querySelector(".where-copy");
  assert.equal(copy?.tagName, "BUTTON");
  assert.equal(copy?.getAttribute("aria-label"), "Copy workspace path /Users/you/project");
  assert.match(copy?.textContent ?? "", /project/, "the path stays visible while the confirmation appears beside it");
  assert.notEqual(copy?.textContent, "Copied");
  assert.equal(row.querySelector(".where-copy-feedback")?.textContent, "Copied");
  assert.equal(row.querySelector(".where-copy-feedback")?.getAttribute("role"), "status");
  assert.match(css, /\.where-row\s*\{[^}]*position:\s*relative/, "the row anchors the overlay");
  assert.match(/\.where-copy-feedback\s*\{([^}]*)\}/.exec(css)?.[1] ?? "", /position:\s*absolute/, "the confirmation does not participate in layout");
  assert.match(/\.where-copy-feedback\s*\{([^}]*)\}/.exec(css)?.[1] ?? "", /transform:\s*translate\(calc\(100% \+ var\(--sp-2\)\), -50%\)/, "and is painted beside the path without expanding the row");
  assert.equal(new JSDOM(`<body>${renderToString(createElement(SessionWorkspace, { session: session(), home: "/Users/you" }))}</body>`).window.document.querySelector(".where-copy"), null, "without a handler the path stays a plain label");
});

test("the HUD keeps the model/reasoning popover above the whole surface", () => {
  assert.match(/(?:^|\n)\.hud\s*\{([^}]*)\}/.exec(css)?.[1] ?? "", /z-index:\s*10/, "the HUD is the popover's stacking context");
  assert.match(/(?:^|\n)\.canopy-popover\s*\{([^}]*)\}/.exec(css)?.[1] ?? "", /z-index:\s*30/, "the popover sits above the conversation");
});
