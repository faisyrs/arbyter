// The unit menu opens on a double tap (two quick taps on the same unit), not on a long press: holding a unit while
// moving it a little or turning it never opens the menu.
import { test } from "node:test";
import assert from "node:assert/strict";
import { doubleTapper } from "../js/ui/doubleTap.js";

test("a second quick press on the same unit, after a tap that didn't drag, is a double tap", () => {
  const dt = doubleTapper({ ms: 350, px: 12 });
  dt.up({ t: 0, x: 100, y: 100, key: 5, start: { t: -80, x: 100, y: 100 } });
  assert.equal(dt.down({ t: 200, x: 104, y: 98, key: 5 }), true);
});

test("too slow, too far, another unit, or a first press that dragged or was held: not a double tap", () => {
  const dt = doubleTapper({ ms: 350, px: 12 });
  const tap = (t, key = 5) => dt.up({ t, x: 100, y: 100, key, start: { t: t - 80, x: 100, y: 100 } });
  tap(0); assert.equal(dt.down({ t: 500, x: 100, y: 100, key: 5 }), false, "too slow");
  tap(1000); assert.equal(dt.down({ t: 1100, x: 140, y: 100, key: 5 }), false, "too far");
  tap(2000); assert.equal(dt.down({ t: 2100, x: 100, y: 100, key: 6 }), false, "another unit");
  dt.up({ t: 3000, x: 130, y: 100, key: 5, start: { t: 2900, x: 100, y: 100 } });
  assert.equal(dt.down({ t: 3100, x: 130, y: 100, key: 5 }), false, "the first press dragged the unit");
  dt.up({ t: 4000, x: 100, y: 100, key: 5, start: { t: 3300, x: 100, y: 100 } });
  assert.equal(dt.down({ t: 4100, x: 100, y: 100, key: 5 }), false, "the first press was a long hold");
});

test("a double tap is used once: a third quick press starts over", () => {
  const dt = doubleTapper({ ms: 350, px: 12 });
  dt.up({ t: 0, x: 100, y: 100, key: 5, start: { t: -50, x: 100, y: 100 } });
  assert.equal(dt.down({ t: 150, x: 100, y: 100, key: 5 }), true);
  assert.equal(dt.down({ t: 250, x: 100, y: 100, key: 5 }), false);
});
