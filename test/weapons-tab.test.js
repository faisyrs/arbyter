// The attack card's Weapons tab: targeting opens it, and each attack fired from it returns to it.
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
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

test("a weapon's rolled number of attacks is kept until its attack is applied, and the roll is logged", () => {
  const src = readFileSync(new URL("../js/card/weapons.js", import.meta.url), "utf8");
  const fire = src.slice(src.indexOf("function fire("), src.indexOf("\n}\n", src.indexOf("function fire(")));
  assert.match(fire, /W\.pending\.get\(/, "firing again reopens the pending attack");
  assert.match(fire, /W\.rolled\[l\.id\]/, "a label's kept roll is reused");
  assert.match(fire, /logDice\(/, "a new roll is logged");
  const drop = src.slice(src.indexOf("function drop("));
  assert.doesNotMatch(drop, /delete W\.rolled/, "moving a label keeps its roll");
  assert.match(src, /E\.weaponLabels\(\{[^}]*membersOf/, "reach counts every member of the target unit");
  assert.match(src, /E\.unplaceDestroyed\([\s\S]{0,120}membersOn\(/, "a target is gone only when none of its members has a living model");
});
