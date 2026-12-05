// A charge that falls short of its target isn't a charge: the unit doesn't count as having charged.
import { test } from "node:test";
import assert from "node:assert/strict";
import * as E from "../js/engine.js";

const unit = (id, side, x, y) => ({ id, name: "Crew" + id, side, x, y, angle: 0, move: 6, bonus: 0, footprint: { kind: "base", w: 25.4, l: 25.4 }, locationState: "deployed", models: [{ mid: 1, x: 0, y: 0 }] });
const game = () => {
  const s = E.upgradeState({ version: 2, board: { width: 44, height: 60 }, setup: { players: { p1: { role: "attacker" }, p2: { role: "defender" } } }, units: [unit(1, "p1", 10, 30), unit(2, "p2", 10, 20)] });
  s.turn = { round: 2, active: "p1", first: "p1", phase: "charge", started: true };
  for (const u of s.units) E.resetOrigin(u);
  return s; // 10″ centre to centre, 9″ edge to edge
};

for (const via of ["engine", "action"]) {
  test(via + ": a roll that beats the distance charges; one that doesn't leaves the unit uncharged", () => {
    for (const [dice, charged] of [[[5, 5], true], [[4, 5], false], [[2, 3], false]]) {
      const s = game();
      const t = via === "engine" ? (E.rollCharge(s, s.units[0], dice, { target: 2 }), s) : E.apply(s, { type: "charge", unit: 1, dice, target: 2 }).state;
      const u = t.units.find((v) => v.id === 1);
      assert.equal(E.hasEffect(u, "Charged"), charged, dice.join("+") + " against 9″");
      assert.equal(E.canDragUnit(t, u), charged, "only a unit whose charge reaches moves in the Charge phase");
    }
  });
}
