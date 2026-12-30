import { test } from "node:test";
import assert from "node:assert/strict";
import { noticeGeometry, rectsIntersect, type NoticeRect } from "../src/notice-placement.ts";

function rect(left: number, top: number, right: number, bottom: number): NoticeRect {
  return { left, top, right, bottom, width: right - left, height: bottom - top };
}

test("the notice stack clears the HUD, composer, panel, and right bar", () => {
  const geometry = noticeGeometry({
    viewportWidth: 1440,
    viewportHeight: 900,
    topbar: rect(0, 0, 1440, 44),
    hud: rect(100, 60, 1340, 140),
    panel: rect(1080, 156, 1384, 800),
    rightBar: rect(1384, 156, 1440, 800),
    composer: rect(100, 820, 1080, 884),
  });
  assert.equal(geometry.top, 156);
  assert.equal(geometry.right, 376);
  assert.equal(geometry.width, 360);
  assert.equal(geometry.maxHeight, 648);
});

test("a narrow panel sheet becomes a lower bound instead of a right-hand obstacle", () => {
  const geometry = noticeGeometry({
    viewportWidth: 640,
    viewportHeight: 480,
    hud: rect(20, 60, 620, 140),
    panel: rect(8, 300, 632, 460),
    composer: rect(20, 400, 620, 460),
  });
  assert.equal(geometry.top, 156);
  assert.equal(geometry.right, 16);
  assert.equal(geometry.width, 360);
  assert.equal(geometry.maxHeight, 128);
});

test("an intersection predicate can assert the HUD and toast boxes are disjoint", () => {
  const hud = rect(1151, 65, 1183, 97);
  const toast = rect(1008, 156, 1368, 318);
  assert.equal(rectsIntersect(hud, toast), false);
  assert.equal(rectsIntersect(hud, rect(1151, 65, 1183, 200)), true);
});
