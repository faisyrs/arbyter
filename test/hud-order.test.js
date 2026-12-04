// js/hud.js runs top to bottom, and the first render happens while it is still loading: a `let` read by render-time
// code must be declared before that code, or the first render throws "Cannot access … before initialization".
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";

test("replay is declared before any code in js/hud.js reads it", () => {
  // Comments don't run: blank them out (line comments only; the module has no block comments mentioning replay).
  const src = readFileSync(new URL("../js/hud.js", import.meta.url), "utf8").replace(/\/\/[^\n]*/g, (c) => " ".repeat(c.length));
  const decl = src.indexOf("let replay = null");
  assert.ok(decl > 0, "replay is declared");
  const firstUse = src.search(/[!(\s]replay\b(?! = null)/);
  assert.ok(decl < firstUse, "declared at " + decl + ", first read at " + firstUse + ": " + src.slice(firstUse - 40, firstUse + 20));
});

test("lastPressedModel is declared before any code in js/hud.js reads it", () => {
  const src = readFileSync(new URL("../js/hud.js", import.meta.url), "utf8").replace(/\/\/[^\n]*/g, (c) => " ".repeat(c.length));
  const decl = src.indexOf("let lastPressedModel = null");
  assert.ok(decl > 0);
  const firstUse = src.search(/[,(\s]lastPressedModel\b(?! = null)/);
  assert.ok(decl < firstUse, "declared at " + decl + ", first read at " + firstUse);
});
