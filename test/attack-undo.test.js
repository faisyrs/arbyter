// The attack card's undo: each change to an unapplied attack is one step back, to the attack as it was opened.
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { recordUndo, undoAttack, canUndo } from "../js/card/undo.js";

const fresh = () => ({ hit: null, over: {}, conds: [], ui: { step: "hit" } });

test("nothing to undo at first", () => {
  const A = fresh();
  recordUndo(A);
  assert.equal(canUndo(A), false);
  assert.equal(undoAttack(A), false);
});

test("each change is one undo step, back to the attack as opened", () => {
  const A = fresh();
  recordUndo(A);
  A.hit = [1, 4, 6]; recordUndo(A);
  A.ui.step = "wound"; recordUndo(A);
  assert.equal(undoAttack(A), true);
  assert.equal(A.ui.step, "hit");
  assert.deepEqual(A.hit, [1, 4, 6]);
  assert.equal(undoAttack(A), true);
  assert.equal(A.hit, null);
  assert.equal(canUndo(A), false);
});

test("redrawing without a change adds nothing", () => {
  const A = fresh();
  recordUndo(A); recordUndo(A);
  assert.equal(A.undo.length, 1);
});

test("a die sent back (a Set) and a switched rule are restored", () => {
  const A = { ...fresh(), reroll: { hit: new Set([2]) }, conds: [{ id: "x", on: true }] };
  recordUndo(A);
  A.reroll.hit.add(4); A.conds[0].on = false; recordUndo(A);
  undoAttack(A);
  assert.ok(A.reroll.hit instanceof Set);
  assert.deepEqual([...A.reroll.hit], [2]);
  assert.equal(A.conds[0].on, true);
});

test("undo survives leaving and reopening the attack", () => {
  const A = fresh();
  recordUndo(A);
  A.hit = [3]; recordUndo(A);
  A.hit = [3, 5]; recordUndo(A);
  undoAttack(A);
  recordUndo(A); // the reopened card draws again
  assert.equal(A.undo.length, 2);
  assert.equal(canUndo(A), true);
});

test("the card records every redraw and shows the button only before the attack is applied", () => {
  const src = readFileSync(new URL("../js/card/card.js", import.meta.url), "utf8");
  const draw = src.slice(src.indexOf("const draw = () => {"), src.indexOf("box.replaceChildren(head"));
  assert.match(draw, /recordUndo\(A\)/);
  assert.match(draw, /!A\.applied \? el\("button", \{ class: "ac-undo"/);
});

test("a datasheet correction is not something undo takes back", async () => {
  const { rebaseUndo } = await import("../js/card/undo.js");
  const A = { ...fresh(), damage: "1" };
  recordUndo(A);
  A.hit = [4]; recordUndo(A);
  A.damage = "2"; rebaseUndo(A, ["damage"]); recordUndo(A); // the correction redraws the card
  assert.equal(A.undo.length, 2, "the correction adds no undo step");
  undoAttack(A);
  assert.deepEqual([A.hit, A.damage], [null, "2"]);
});
