// The enemy units within 2" of the selected unit are ringed on the board, redrawn every render (so during drags too).
import { test } from "node:test";
import assert from "node:assert/strict";
import { appSource } from "./app-source.js";

test("the selected unit's engaged enemies are ringed on every render", () => {
  const src = appSource();
  assert.match(src, /function drawEngaged\(/);
  assert.match(src, /E\.engagedUnits\(/);
  assert.match(src, /drawEngaged\(\)[\s\S]{0,200}drawTargeting\(\)/);
});

test("nothing is ringed with no unit selected", () => {
  assert.match(appSource(), /function drawEngaged\(\) \{\s*if \(selected == null\) return;/);
});
