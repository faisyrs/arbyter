// What each tap means while choosing shooting targets (js/ui/targeting.js).
import { test } from "node:test";
import assert from "node:assert/strict";
import { tapTarget } from "../js/ui/targeting.js";

const enemy = (id, eligible = true) => ({ id, friendly: false, eligible });
const friend = (id) => ({ id, friendly: true, eligible: false });

test("no attacker: a friendly tap makes it the attacker", () => {
  assert.deepEqual(tapTarget({ attacker: null, targets: [] }, friend("1")), { sel: { attacker: "1", targets: [] }, action: "attacker" });
});

test("no attacker: an enemy tap only inspects", () => {
  assert.deepEqual(tapTarget({ attacker: null, targets: [] }, enemy("2")), { sel: { attacker: null, targets: [] }, action: "inspect" });
});

test("tapping the attacker changes nothing", () => {
  assert.deepEqual(tapTarget({ attacker: "1", targets: ["2"] }, friend("1")), { sel: { attacker: "1", targets: ["2"] }, action: "none" });
});

test("an ineligible enemy is refused and not added", () => {
  assert.deepEqual(tapTarget({ attacker: "1", targets: ["2"] }, enemy("3", false)), { sel: { attacker: "1", targets: ["2"] }, action: "refuse" });
});

test("one target: tapping it again shoots", () => {
  assert.deepEqual(tapTarget({ attacker: "1", targets: ["2"] }, enemy("2")), { sel: { attacker: "1", targets: ["2"] }, action: "shoot" });
});

test("A then B, B again shoots, A removes, friendly restarts", () => {
  let sel = { attacker: "1", targets: [] }, r;
  r = tapTarget(sel, enemy("2")); assert.equal(r.action, "add"); assert.deepEqual(r.sel.targets, ["2"]); sel = r.sel;
  r = tapTarget(sel, enemy("3")); assert.equal(r.action, "add"); assert.deepEqual(r.sel.targets, ["2", "3"]); sel = r.sel;
  r = tapTarget(sel, enemy("3")); assert.equal(r.action, "shoot"); assert.deepEqual(r.sel.targets, ["2", "3"]); sel = r.sel;
  r = tapTarget(sel, enemy("2")); assert.equal(r.action, "remove"); assert.deepEqual(r.sel.targets, ["3"]); sel = r.sel;
  r = tapTarget(sel, friend("4")); assert.deepEqual(r, { sel: { attacker: "4", targets: [] }, action: "attacker" });
});

test("the input is not mutated", () => {
  const sel = Object.freeze({ attacker: "1", targets: Object.freeze(["2", "3"]) });
  for (const tap of [enemy("2"), enemy("3"), enemy("4"), enemy("5", false), friend("1"), friend("6")]) assert.doesNotThrow(() => tapTarget(sel, tap));
  assert.deepEqual(sel, { attacker: "1", targets: ["2", "3"] });
});

test("a unit that has fired: tapping one of its targets reopens its card", () => {
  assert.deepEqual(tapTarget({ attacker: "1", targets: ["2"], fired: true }, enemy("2")), { sel: { attacker: "1", targets: ["2"], fired: true }, action: "reopen" });
});

test("a unit that has fired: a new target starts afresh, and tapping it again shoots", () => {
  const r = tapTarget({ attacker: "1", targets: ["2"], fired: true }, enemy("3"));
  assert.deepEqual(r, { sel: { attacker: "1", targets: ["3"], fired: false }, action: "add" });
  assert.equal(tapTarget(r.sel, enemy("3")).action, "shoot");
});
