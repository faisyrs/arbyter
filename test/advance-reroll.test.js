// An Advance roll can be re-rolled once, by a rule or for 1 CP, or the Advance cancelled.
import { test } from "node:test";
import assert from "node:assert/strict";
import * as E from "../js/engine.js";

const inf = (id, side, x, y, extra = {}) => ({
  id, name: "U" + id, side, x, y, angle: 0, move: 6, bonus: 0, footprint: { kind: "base", w: 32, l: 32 }, locationState: "deployed",
  models: [{ x: 0, y: 0 }], ...extra,
});
const game = (units) => {
  const s = E.upgradeState({ version: 2, board: { width: 44, height: 60 }, setup: { players: { p1: { role: "attacker" }, p2: { role: "defender" } } }, units });
  s.turn = { round: 2, active: "p1", first: "p1", phase: "movement", started: true };
  return s;
};
const advanced = (roll = 2) => E.apply(game([inf(1, "p1", 10, 10), inf(2, "p1", 12, 10, { attachedTo: 1 }), inf(9, "p2", 30, 30)]), { type: "advance", unit: "U1", roll }).state;

test("advance_reroll replaces the roll, updates the allowance and logs both rolls", () => {
  const s0 = advanced(2);
  const r = E.apply(s0, { type: "advance_reroll", unit: "U1", roll: 5, via: "Swift Hunters" });
  const u = r.state.units[0], mate = r.state.units[1];
  assert.equal(E.allowance(u), 11);
  assert.equal(E.allowance(mate), 11);
  assert.equal(u.advanceRerolled, true);
  const e = r.state.log.at(-1);
  assert.deepEqual({ kind: e.kind, unit: e.unit, name: e.name, from: e.from, to: e.to, via: e.via, allowance: e.allowance }, { kind: "advance_reroll", unit: 1, name: "U1", from: 2, to: 5, via: "Swift Hunters", allowance: 11 });
  assert.equal(E.entryText(e), "U1 re-rolls its Advance (Swift Hunters): 2 → 5″");
  assert.equal(r.state.score.p1.cp, s0.score.p1.cp);
});

test("a second re-roll of the same Advance is refused", () => {
  const s = E.apply(advanced(2), { type: "advance_reroll", unit: "U1", roll: 5, via: "Swift Hunters" }).state;
  assert.throws(() => E.apply(s, { type: "advance_reroll", unit: "U1", roll: 6, via: "Swift Hunters" }), /re-rolled only once/);
  assert.throws(() => E.apply(game([inf(1, "p1", 10, 10)]), { type: "advance_reroll", unit: "U1", roll: 3, via: "x" }), /has not advanced/);
});

test("the mark clears when the Advanced effect expires, so a new Advance can be re-rolled", () => {
  const s = E.apply(advanced(2), { type: "advance_reroll", unit: "U1", roll: 5, via: "x" }).state;
  while (s.turn.active === "p1") E.advancePhase(s);
  assert.ok(!s.units[0].advanceRerolled);
  s.turn = { round: 3, active: "p1", first: "p1", phase: "movement", started: true };
  const again = E.apply(E.apply(s, { type: "advance", unit: "U1", roll: 1 }).state, { type: "advance_reroll", unit: "U1", roll: 4, via: "x" }).state;
  assert.equal(E.allowance(again.units[0]), 10);
});

test("a stratagem re-roll spends 1 CP and is refused without it", () => {
  const s0 = advanced(2);
  s0.score.p1.cp = 1;
  const r = E.apply(s0, { type: "advance_reroll", unit: "U1", roll: 4, via: "stratagem" });
  assert.equal(r.state.score.p1.cp, 0);
  assert.equal(r.state.score.p1.cpLog.at(-1).source, "stratagem");
  const poor = advanced(2);
  poor.score.p1.cp = 0;
  assert.throws(() => E.apply(poor, { type: "advance_reroll", unit: "U1", roll: 4, via: "stratagem" }), /Not enough CP/);
  assert.equal(poor.units[0].bonus, 2);
});

test("advance_cancel restores a normal move", () => {
  const s0 = E.apply(advanced(4), { type: "advance_reroll", unit: "U1", roll: 5, via: "x" }).state;
  const r = E.apply(s0, { type: "advance_cancel", unit: "U1" });
  for (const u of r.state.units.slice(0, 2)) { assert.equal(E.allowance(u), 6); assert.ok(!E.hasEffect(u, "Advanced")); assert.ok(!u.advanceRerolled); }
  const e = r.state.log.at(-1);
  assert.equal(e.kind, "advance_cancel");
  assert.equal(E.entryText(e), "U1 cancels its Advance");
  assert.throws(() => E.apply(r.state, { type: "advance_cancel", unit: "U1" }), /has not advanced/);
});

test("advanceRerollRules finds a rule that re-rolls Advance rolls and not one that only mentions both", () => {
  const a = { name: "Quick Feet", text: "You can re-roll Advance rolls made for this unit." };
  const b = { name: "Both", text: "Re-roll hit rolls of 1. This unit can Advance and shoot." };
  const c = { name: "Tagged", text: "Other.", tags: ["advance_reroll"] };
  assert.deepEqual(E.advanceRerollRules([a, b, c]).map((r) => r.name), ["Quick Feet", "Tagged"]);
});

test("entering a new roll after a re-roll keeps the re-roll used", () => {
  const s1 = E.apply(advanced(2), { type: "advance_reroll", unit: "U1", roll: 3, via: "Swift Hunters" }).state;
  const s2 = E.apply(s1, { type: "advance", unit: "U1", roll: 1 }).state;
  assert.ok(s2.units[0].advanceRerolled && s2.units[1].advanceRerolled);
  assert.equal(E.allowance(s2.units[0]), 7);
  assert.throws(() => E.apply(s2, { type: "advance_reroll", unit: "U1", roll: 6, via: "Swift Hunters" }), /re-rolled only once/);
});

test("an Advance die says who supplied it: the server's roll or the AI's own dice", () => {
  const s = E.apply(game([inf(1, "p1", 10, 10)]), { type: "advance", unit: "U1", roll: 4, rolledBy: "server" });
  const e = s.state.log.at(-1);
  assert.equal(e.rolledBy, "server");
  assert.match(E.entryText(e), /U1 advances \+4″ .* \(server roll\)$/);
  assert.deepEqual(s.applied[0], { op: "advance", unit: "U1", roll: 4, rolledBy: "server", allowance: 10 });
  const r = E.apply(s.state, { type: "advance_reroll", unit: "U1", roll: 6, via: "Swift Hunters", rolledBy: "ai" });
  assert.match(E.entryText(r.state.log.at(-1)), /: 4 → 6″ \(AI.s dice\)$/);
  const plain = E.apply(game([inf(1, "p1", 10, 10)]), { type: "advance", unit: "U1", roll: 4 });
  assert.equal(plain.state.log.at(-1).rolledBy, undefined, "the player's own roll carries no mark");
  assert.ok(!/server|AI/.test(E.entryText(plain.state.log.at(-1))));
});
