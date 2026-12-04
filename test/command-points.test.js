import { test } from "node:test";
import assert from "node:assert/strict";
import * as E from "../js/engine.js";

const game = () => E.upgradeState({ version: 2, board: { width: 44, height: 60 }, setup: { players: { p1: { role: "attacker" }, p2: { role: "defender" } }, names: { p1: "Rustbacks", p2: "Glass Choir" } }, units: [] });
const to = (s, phase) => { while (s.turn.phase !== phase) E.advancePhase(s); };

test("the command phase gives both sides 1 CP, counted as gained", () => {
  const s = game();
  E.advancePhase(s); to(s, "end"); E.advancePhase(s); // into the next command phase
  for (const side of ["p1", "p2"]) assert.equal(E.cpGained(s, side), 1);
  assert.equal(s.score.p1.cpLog.at(-1).source, "command");
  assert.equal(E.cpStatus(s, "p1").cap, 3);
});

test("manual gains may pass the cap and say so; spending does not change gained", () => {
  const s = game();
  s.turn.started = true;
  for (let i = 0; i < 3; i++) E.addVP(s, "p1", "cp", 1, "x");
  const r = E.cpChange(s, "p1", 2, { reason: "rule", source: "rule" });
  assert.equal(r.gained, 5); assert.equal(r.over, true); assert.equal(r.cap, 3);
  assert.equal(r.cp, s.score.p1.cp);
  E.cpChange(s, "p1", -2, { reason: "Strat", source: "stratagem" });
  assert.equal(E.cpGained(s, "p1"), 5);
  assert.equal(E.cpStatus(s, "p1").room, 0);
  assert.equal(s.score.p1.cp, 3);
  assert.equal(E.cpChange(s, "p1", -99, { reason: "x", source: "manual" }).cp, 0);
});

test("a gain's undo (negative with gain true) lowers gained", () => {
  const s = game();
  E.cpChange(s, "p1", 1, { reason: "a", source: "rule" });
  E.cpChange(s, "p1", -1, { reason: "undo", source: "rule", gain: true });
  assert.equal(E.cpGained(s, "p1"), 0);
});

test("the stratagem spend is a ledger row", () => {
  const s = game(); s.score.p1.cp = 4;
  E.useStratagem(s, "p1", { name: "Hold", cp: 1 });
  assert.equal(s.score.p1.cp, 3);
  const row = s.score.p1.cpLog.at(-1);
  assert.deepEqual([row.delta, row.source, row.reason, row.gain], [-1, "stratagem", "Hold", false]);
});

test("discarding gains 1 CP while room remains, else 0 and capped; undiscard takes back what it gained", () => {
  const s = game();
  for (const n of ["A", "B", "C"]) E.setSecondary(s, "p1", { name: n });
  const a = E.setSecondary(s, "p1", { name: "A", discard: true });
  assert.equal(a.cp, 1); assert.equal(s.score.p1.cp, 1);
  assert.equal(s.score.p1.secondaries[0].cpGained, 1);
  E.cpChange(s, "p1", 2, { reason: "r", source: "rule" }); // gained now 3
  const b = E.setSecondary(s, "p1", { name: "B", discard: true });
  assert.equal(b.cp, 0); assert.equal(b.capped, true);
  assert.equal(s.score.p1.secondaries[1].cpGained, 0);
  const before = s.score.p1.cp;
  E.setSecondary(s, "p1", { name: "B", discard: false });
  assert.equal(s.score.p1.cp, before);
  E.setSecondary(s, "p1", { name: "A", discard: false });
  assert.equal(s.score.p1.cp, before - 1);
  assert.equal(E.cpGained(s, "p1"), 2);
});

test("a new round resets gained", () => {
  const s = game();
  E.cpChange(s, "p1", 3, { reason: "r", source: "rule" });
  E.setPhase(s, { round: 2 });
  assert.equal(E.cpGained(s, "p1"), 0);
  assert.equal(E.cpGained(s, "p1", 1), 3);
});

test("addVP cp still works and is manual", () => {
  const s = game();
  const r = E.addVP(s, "p1", "cp", 2, "fix");
  assert.equal(r.cp, 2);
  assert.equal(s.score.p1.cpLog.at(-1).source, "manual");
  assert.equal(s.log.at(-1).kind, "score");
});

test("a zero or NaN change does nothing", () => {
  const s = game(); const n = s.log.length;
  for (const d of [0, NaN, undefined]) E.cpChange(s, "p1", d, { reason: "x", source: "rule" });
  assert.equal(s.score.p1.cpLog.length, 0); assert.equal(s.log.length, n); assert.equal(s.score.p1.cp, 0);
});

test("addVP cp reports gained, cap and over, and marks the ledger row that went over", () => {
  const s = game();
  const r1 = E.addVP(s, "p1", "cp", 3, "a");
  assert.deepEqual([r1.gained, r1.cap, r1.over], [3, 3, false]);
  assert.equal(s.score.p1.cpLog.at(-1).over, undefined);
  const r2 = E.addVP(s, "p1", "cp", 1, "b");
  assert.deepEqual([r2.gained, r2.over], [4, true]);
  assert.equal(s.score.p1.cpLog.at(-1).over, true);
  assert.equal(s.score.p1.history.length, 2);
  assert.equal(s.log.filter((e) => e.kind === "score").length, 2, "one score entry per change");
});

test("advancePhase with autoCP false gives no CP and no ledger row", () => {
  const s = game();
  to(s, "end"); E.advancePhase(s, { autoCP: false });
  assert.equal(s.score.p1.cp, 0); assert.equal(s.score.p2.cp, 0);
  assert.equal(s.score.p1.cpLog.length, 0); assert.equal(s.score.p2.cpLog.length, 0);
});
