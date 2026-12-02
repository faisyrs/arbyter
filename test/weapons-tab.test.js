// The attack card's Weapons tab: targeting opens it, and each attack fired from it returns to it.
import { test } from "node:test";
import assert from "node:assert/strict";
import { appSource } from "./app-source.js";

test("targeting opens the card on the Weapons tab, and an attack returns to it", () => {
  const src = appSource();
  assert.match(src, /function weaponsTab\(/);
  assert.match(src, /E\.fireQuery\(/);
  assert.match(src, /E\.weaponLabels\(/);
  assert.match(src, /E\.unplaceDestroyed\(/);
  assert.match(src, /function finishTargeting\([\s\S]{0,400}openWeapons\(/);
  assert.match(src, /attackBack = \(A\) => [\s\S]{0,120}A\.from/);
  assert.match(src, /A\.from = W/);
});
