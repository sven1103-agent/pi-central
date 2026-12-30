import { test } from "node:test";
import assert from "node:assert/strict";
import { shellOverlayPolicy } from "../src/shell-overlays.ts";

const closed = { modal: false, overview: false, railDrawer: false, setupPage: false };

test("true modals and the overview own the keyboard and suppress notices", () => {
  for (const surface of ["modal", "overview"] as const) {
    const policy = shellOverlayPolicy({ ...closed, [surface]: true });
    assert.equal(policy.keyboardOwned, true, `${surface} must stand down shell shortcuts`);
    assert.equal(policy.noticesHidden, true, `${surface} must suppress notices`);
  }
});

test("setup pages own the keyboard but keep useful notices visible", () => {
  const policy = shellOverlayPolicy({ ...closed, setupPage: true });
  assert.equal(policy.keyboardOwned, true);
  assert.equal(policy.noticesHidden, false);
});

test("the rail drawer suppresses notices without taking over rail navigation", () => {
  const policy = shellOverlayPolicy({ ...closed, railDrawer: true });
  assert.equal(policy.keyboardOwned, false);
  assert.equal(policy.noticesHidden, true);
});
