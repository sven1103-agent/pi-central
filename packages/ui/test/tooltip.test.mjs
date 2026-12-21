/** Activity-bar tooltips are reading text, not 10px metadata. */
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";

const css = readFileSync(new URL("../src/styles.css", import.meta.url), "utf8")
  .replace(/\/\*[\s\S]*?\*\//g, "");

function rule(selector) {
  const escaped = selector.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  return new RegExp(`(?:^|\\n)${escaped}\\s*\\{([^}]*)\\}`).exec(css)?.[1] ?? "";
}

test("the activity-bar tooltip uses the 15px reading size", () => {
  // Falsification: restoring --fs-2xs (10px) fails this test. The label is the explanation a reader is
  // trying to read on hover or keyboard focus, not a metadata chip beside a value.
  const label = rule(".navrail-label");
  assert.match(label, /font-size:\s*var\(--fs-md\)/);
  assert.match(css, /--fs-md:\s*15px/, "the reading-size token is 15px");
  assert.doesNotMatch(label, /font-size:\s*var\(--fs-2xs\)/);
});

test("the larger label keeps its non-reflowing hover and keyboard presentation", () => {
  const label = rule(".navrail-label");
  assert.match(label, /position:\s*absolute/);
  assert.match(label, /transform:\s*translateY\(-50%\) scaleX\(0\)/);
  assert.match(label, /white-space:\s*nowrap/);
  assert.match(label, /pointer-events:\s*none/);
  assert.match(css, /\.navrail-item:hover \.navrail-label,\s*\n\.navrail-item:focus-visible \.navrail-label\s*\{/);
  assert.match(rule(".navrail-right .navrail-label"), /right:\s*calc\(100% \+ 2px\)/);
});
