/**
 * Completion preference parsing (SN-5).
 *
 * Falsification: make any unknown or missing value parse as anything other than the default, and the assertions fail.
 */
import { test } from "node:test";
import assert from "node:assert/strict";
import {
  COMPLETION_NOTIFICATIONS_BACKGROUND_ONLY_KEY,
  COMPLETION_NOTIFICATIONS_KEY,
  defaultCompletionPrefs,
  loadCompletionPrefs,
  parseCompletionToggle,
  serializeCompletionToggle,
} from "../src/completion-prefs.ts";

test("missing, on, off and unknown values parse with defaults for the unknown ones", () => {
  assert.deepEqual(defaultCompletionPrefs(), { enabled: "on", backgroundOnly: "off" });
  assert.equal(parseCompletionToggle(null, "on"), "on");
  assert.equal(parseCompletionToggle(undefined, "on"), "on");
  assert.equal(parseCompletionToggle("on", "off"), "on");
  assert.equal(parseCompletionToggle("off", "on"), "off");
  assert.equal(parseCompletionToggle("maybe", "on"), "on");
  assert.equal(parseCompletionToggle("", "off"), "off");
  assert.equal(serializeCompletionToggle("on"), "on");
  assert.equal(serializeCompletionToggle("off"), "off");
});

test("loadCompletionPrefs uses the installation keys and defaults independently", () => {
  const values: Record<string, string> = {
    [COMPLETION_NOTIFICATIONS_KEY]: "off",
    [COMPLETION_NOTIFICATIONS_BACKGROUND_ONLY_KEY]: "bogus",
  };
  const prefs = loadCompletionPrefs((key) => values[key] ?? null);
  assert.deepEqual(prefs, { enabled: "off", backgroundOnly: "off" });
  assert.deepEqual(loadCompletionPrefs(() => null), defaultCompletionPrefs());
});
