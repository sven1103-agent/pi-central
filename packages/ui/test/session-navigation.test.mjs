/**
 * Session navigation: topbar tabs, the scratch rail group, the overview sheet, and combined stop-and-delete.
 *
 * Falsification notes:
 *   - removing the scratch grouping puts an idle scratch row back under Idle;
 *   - rendering active scratch in Scratch hides it from the attention section;
 *   - removing the overview trigger leaves no way to open SessionOverview from the rail;
 *   - making the close button imply lifecycle or sending delete instead of stopAndDelete fails the semantics tests;
 *   - dropping the scratch workspace from the confirmation hides what the operation removes.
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

const css = readFileSync(new URL("../src/styles.css", import.meta.url), "utf8").replace(/\/\*[\s\S]*?\*\//g, "");
const rule = (selector) => {
  const wanted = selector.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  return new RegExp(`(?:^|\\n)${wanted} ?\\{([^}]*)\\}`).exec(css)?.[1];
};

let server;
let TopbarTabs, SessionOverview, SessionRail, ConfirmDelete, sessionControlsFor;
before(async () => {
  server = await createServer({
    root: new URL("..", import.meta.url).pathname,
    server: { middlewareMode: true },
    appType: "custom",
    logLevel: "error",
    optimizeDeps: { noDiscovery: true, include: [] },
  });
  ({ TopbarTabs } = await server.ssrLoadModule("/src/components/TopbarTabs.tsx"));
  ({ SessionOverview } = await server.ssrLoadModule("/src/components/SessionOverview.tsx"));
  ({ SessionRail } = await server.ssrLoadModule("/src/components/SessionRail.tsx"));
  ({ ConfirmDelete } = await server.ssrLoadModule("/src/components/ConfirmDelete.tsx"));
  ({ sessionControlsFor } = await server.ssrLoadModule("/src/components/Inspector.tsx"));
});
after(async () => {
  await server?.close();
});

const session = (over = {}) => ({
  id: "s1",
  name: "work",
  cwd: "/x/work",
  state: "idle",
  mode: "sandboxed",
  isolation: "",
  command: "",
  scratch: false,
  messageCount: 1,
  pending: 0,
  contextPercent: 12,
  tokensTotal: null,
  cost: null,
  dialogs: [],
  warnings: [],
  startedAt: 0,
  sessionFile: "/s/work.jsonl",
  ...over,
});

const railBase = {
  focusedId: undefined,
  onFocusRow() {},
  onRetryRow() {},
  retryAvailable: true,
  onStartSession() {},
  onOpenDirectory() {},
  home: "/Users/x",
  historyTotal: 0,
};

test("the topbar tabs switch by session path and close as a view action", () => {
  const html = renderToString(createElement(TopbarTabs, {
    tabs: [
      { path: "/s/a.jsonl", label: "UI refinements", state: "idle", stateWord: "idle" },
      { path: "/s/b.jsonl", label: "\u201cfix the rail\u201d", state: "streaming", stateWord: "working", scratch: true },
    ],
    activePath: "/s/a.jsonl",
    onSelect() {},
    onClose() {},
  }));
  assert.match(html, /aria-label="Open sessions"/);
  assert.match(html, /aria-current="true"/);
  assert.match(html, /UI refinements, idle, active/);
  assert.match(html, /“fix the rail”, working/);
  assert.match(html, /aria-label="Close tab: UI refinements"/);
  assert.match(html, /Remove from tabs\. The session stays in the rail\./);
  assert.match(html, /All open tabs \(2\)/);
  // Close is a sibling control, not nested inside the tab switch button.
  assert.equal([...html.matchAll(/<button/g)].length, 5, "two tab switches, two close buttons and one overflow trigger");
});

test("the topbar tab strip is hidden in reading focus and has no add button", () => {
  assert.match(rule(".app.is-focus .session-tabs") ?? "", /display:\s*none/);
  assert.ok(!/session-tab-add|aria-label="New session"/.test(renderToString(createElement(TopbarTabs, {
    tabs: [{ path: "/s/a.jsonl", label: "A", state: "idle", stateWord: "idle" }],
    activePath: "/s/a.jsonl",
    onSelect() {},
    onClose() {},
  }))));
});

test("the rail groups idle and stopped scratch sessions under Scratch, while active scratch stays in attention order", () => {
  const rows = [
    { entry: { path: "/s/active.jsonl", name: "s2", cwd: "/ws/s2", scratch: true }, session: session({ id: "s2", name: "s2", sessionFile: "/s/active.jsonl", state: "streaming", scratch: true }) },
    { entry: { path: "/s/idle.jsonl", name: "s3", cwd: "/ws/s3", scratch: true }, session: session({ id: "s3", name: "s3", sessionFile: "/s/idle.jsonl", state: "idle", scratch: true }) },
    { entry: { path: "/s/project.jsonl", name: "project work", cwd: "/x/project", scratch: false }, session: session({ id: "s4", name: "project work", sessionFile: "/s/project.jsonl", state: "idle" }) },
  ];
  const html = renderToString(createElement(SessionRail, {
    ...railBase,
    rows,
    firstPromptFor: (row) => (row.entry.scratch ? "throwaway question" : undefined),
    ageFor: () => "12m ago",
    onOpenOverview() {},
  }));
  const doc = new JSDOM(`<body>${html}</body>`).window.document;
  const sections = [...doc.querySelectorAll("section")];
  const running = sections.find((s) => s.getAttribute("aria-label") === "Running");
  const idle = sections.find((s) => s.getAttribute("aria-label") === "Idle");
  const scratch = sections.find((s) => s.getAttribute("aria-label") === "Scratch");
  assert.ok(running?.textContent.includes("“throwaway question”"), "a streaming scratch session stays visible under Running");
  assert.ok(idle?.textContent.includes("project work"), "project work stays in Idle");
  assert.ok(!idle?.textContent.includes("throwaway question"), "idle scratch is not mixed into project Idle");
  assert.ok(scratch?.textContent.includes("“throwaway question”"), "idle scratch lives under Scratch");
  assert.match(scratch?.textContent ?? "", /scratch · s3 · 12m ago/, "the secondary line carries the scratch id and age");
  assert.ok(!html.includes("rail-row-delete") && !html.includes("rail-row-stop"), "destructive row buttons stay out of the rail");
});

test("the rail exposes the overview control and renders scratch as a foldable section", () => {
  const rows = [{ entry: { path: "/s/idle.jsonl", name: "s3", cwd: "/ws/s3", scratch: true }, session: session({ id: "s3", state: "idle", scratch: true }) }];
  const html = renderToString(createElement(SessionRail, {
    ...railBase,
    rows,
    onOpenOverview() {},
    onToggleFolded() {},
  }));
  assert.match(html, /class="rail-overview"/);
  assert.match(html, /Open session overview \(1 session\)/);
  assert.match(html, /Hide 1 scratch session/, "Scratch gets the same fold control as Idle and Stopped");
  const without = renderToString(createElement(SessionRail, { ...railBase, rows }));
  assert.ok(!without.includes("rail-overview"), "no capability, no overview affordance");
});

test("the overview groups active, projects and scratch, and offers state-aware actions", () => {
  const rows = [
    { path: "/s/active.jsonl", label: "urgent", cwd: "/x/project", scratch: false, state: "streaming", stateWord: "working", hasProcess: true },
    { path: "/s/project.jsonl", label: "project idle", cwd: "/x/project", scratch: false, state: "idle", stateWord: "idle", hasProcess: true },
    { path: "/s/scratch.jsonl", label: "throwaway", cwd: "/ws/s3", scratch: true, scratchId: "s3", state: "stopped", stateWord: "stopped", hasProcess: false },
  ];
  const html = renderToString(createElement(SessionOverview, {
    rows,
    home: "/x",
    onSelect() {},
    onClose() {},
    onStop() {},
    onStopAndDelete() {},
    onDelete() {},
  }));
  const doc = new JSDOM(`<body>${html}</body>`).window.document;
  assert.equal(doc.querySelector(".overview-sheet")?.getAttribute("role"), "dialog");
  const groups = [...doc.querySelectorAll(".overview-group-title")].map((h) => h.textContent ?? "");
  assert.ok(groups.some((g) => /^Active/.test(g)), "Active is first");
  assert.ok(groups.some((g) => /project/.test(g)), "project group uses the workspace");
  assert.ok(groups.some((g) => /^Scratch/.test(g)), "scratch is its own group");
  const activeRow = [...doc.querySelectorAll(".overview-row")].find((li) => li.textContent.includes("urgent"));
  assert.ok(activeRow?.textContent.includes("Stop"), "a live row offers Stop");
  assert.ok(activeRow?.textContent.includes("Stop & delete"), "and the combined action");
  const stoppedRow = [...doc.querySelectorAll(".overview-row")].find((li) => li.textContent.includes("throwaway"));
  assert.ok(stoppedRow?.textContent.includes("Delete"), "a stopped row offers Delete");
  assert.ok(stoppedRow?.textContent.includes("scratch · s3"), "scratch identity is visible");
  assert.match(rule(".overview-sheet") ?? "", /position:\s*absolute/, "the sheet overlays the transcript column, not the rail");
  assert.match(rule(".column") ?? "", /position:\s*relative/);
});

test("combined stop and delete is one control in the session action list and one confirmation", () => {
  const labels = sessionControlsFor(
    session({ state: "streaming", scratch: true, cwd: "/ws/s9" }),
    { onStop() {}, onStopAndDelete() {}, onCompact() {}, retryAvailable: true },
  );
  assert.deepEqual(labels.map((c) => c.label), ["Compact context", "Stop session", "Stop & delete session"]);
  assert.equal(labels.at(-1).danger, true, "the combined action is the destructive control");
  assert.match(labels.at(-1).title, /scratch workspace/);
  assert.match(labels.at(-1).title, /cannot be undone/);

  const html = renderToString(createElement(ConfirmDelete, {
    label: "throwaway",
    cwd: "/ws/s9",
    willStop: true,
    scratchWorkspace: "/ws/s9",
    onCancel() {},
    onConfirm() {},
  }));
  const text = new JSDOM(`<body>${html}</body>`).window.document.body.textContent ?? "";
  assert.match(text, /Stop and delete this session\?/);
  assert.match(text, /running process is stopped first/);
  assert.match(text, /scratch workspace/);
  assert.match(text, /\/ws\/s9/);
  assert.match(text, /Stop & delete/);
  assert.match(text, /Keep it/);
});

test("the shell sends the combined control, wires tabs and overview, and does not require stopping first", () => {
  const source = readFileSync(new URL("../src/App.tsx", import.meta.url), "utf8");
  assert.match(source, /kind: "stopAndDeleteSession"/);
  assert.match(source, /<TopbarTabs/);
  assert.match(source, /<SessionOverview/);
  assert.match(source, /onOpenOverview=\{openOverview\}/);
  assert.match(source, /supportsStopAndDelete/);
  assert.match(source, /prefs\.set\(TABS_KEY/);
});
