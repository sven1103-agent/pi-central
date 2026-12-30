import { test } from "node:test";
import assert from "node:assert/strict";
import {
  TABS_KEY,
  TABS_MAX,
  activateTab,
  closeTab,
  openTab,
  parseTabs,
  reconcileTabs,
  serializeTabs,
} from "../src/tabs.ts";

test("the stored key names the session tabs view", () => {
  assert.equal(TABS_KEY, "pi-central.tabs");
});

test("corrupt or non-path values degrade to an empty strip", () => {
  for (const raw of [null, "", "{bad", "[]", '"x"', JSON.stringify({ paths: "nope" })]) {
    assert.deepEqual(parseTabs(raw), { paths: [], activePath: undefined });
  }
  const parsed = parseTabs(JSON.stringify({ paths: ["/a.jsonl", "/a.jsonl", "relative", "/b\0.jsonl", "/b.jsonl"], activePath: "/b.jsonl" }));
  assert.deepEqual(parsed, { paths: ["/a.jsonl", "/b.jsonl"], activePath: "/b.jsonl" });
});

test("tabs keep insertion order; focusing an existing tab does not move it", () => {
  let tabs = openTab({ paths: [], activePath: undefined }, "/a.jsonl");
  tabs = openTab(tabs, "/b.jsonl");
  tabs = openTab(tabs, "/c.jsonl");
  assert.deepEqual(tabs.paths, ["/a.jsonl", "/b.jsonl", "/c.jsonl"]);
  assert.equal(tabs.activePath, "/c.jsonl");
  tabs = activateTab(tabs, "/a.jsonl");
  assert.deepEqual(tabs.paths, ["/a.jsonl", "/b.jsonl", "/c.jsonl"]);
  assert.equal(tabs.activePath, "/a.jsonl");
  assert.equal(openTab(tabs, "/a.jsonl"), tabs, "already-active open is a no-op");
});

test("closing the active tab focuses the previous tab, then the next when it was first", () => {
  const tabs = { paths: ["/a.jsonl", "/b.jsonl", "/c.jsonl"], activePath: "/b.jsonl" };
  const afterMiddle = closeTab(tabs, "/b.jsonl");
  assert.deepEqual(afterMiddle, { paths: ["/a.jsonl", "/c.jsonl"], activePath: "/a.jsonl" });
  const afterFirst = closeTab({ ...afterMiddle, activePath: "/a.jsonl" }, "/a.jsonl");
  assert.deepEqual(afterFirst, { paths: ["/c.jsonl"], activePath: "/c.jsonl" });
  assert.deepEqual(closeTab(afterFirst, "/c.jsonl"), { paths: [], activePath: undefined });
  // Closing a background tab leaves the active one alone.
  const background = closeTab(tabs, "/c.jsonl");
  assert.deepEqual(background, { paths: ["/a.jsonl", "/b.jsonl"], activePath: "/b.jsonl" });
});

test("the strip is bounded, dropping an older non-active tab before the new one", () => {
  let tabs: ReturnType<typeof parseTabs> = { paths: [], activePath: undefined };
  for (let i = 0; i < TABS_MAX + 2; i++) tabs = openTab(tabs, `/tab-${i}.jsonl`);
  assert.equal(tabs.paths.length, TABS_MAX);
  assert.equal(tabs.paths.at(-1), `/tab-${TABS_MAX + 1}.jsonl`);
  assert.equal(tabs.paths.includes("/tab-0.jsonl"), false);
  assert.equal(tabs.activePath, `/tab-${TABS_MAX + 1}.jsonl`);
});

test("reconciliation drops missing paths and clears an active tab that disappeared", () => {
  const tabs = { paths: ["/a.jsonl", "/b.jsonl", "/c.jsonl"], activePath: "/b.jsonl" };
  assert.deepEqual(reconcileTabs(tabs, ["/a.jsonl", "/c.jsonl"]), {
    paths: ["/a.jsonl", "/c.jsonl"],
    activePath: undefined,
  });
  // Keeping the active path preserves the object identity when nothing changed.
  assert.equal(reconcileTabs(tabs, ["/a.jsonl", "/b.jsonl", "/c.jsonl"]), tabs);
});

test("serialize/parse round-trips the view state and drops an active path not in the list", () => {
  const tabs = { paths: ["/a.jsonl", "/b.jsonl"], activePath: "/b.jsonl" };
  assert.deepEqual(parseTabs(serializeTabs(tabs)), tabs);
  assert.deepEqual(JSON.parse(serializeTabs({ paths: ["/a.jsonl"], activePath: "/gone.jsonl" })), { paths: ["/a.jsonl"] });
});
