// The Attacks layer: what has attacked what in the current phase, from the game log.
import { test } from "node:test";
import assert from "node:assert/strict";
import * as E from "../js/engine.js";

const at = (round, active, phase) => ({ turn: { round, active, phase, started: true }, log: [] });
const attack = (s, attacker, target, weapon, slain = 0, melee = false) => E.logEntry(s, { kind: "attack", attacker, target, weapon, slain, melee });

test("attacks this phase: one per attacker and target, with the weapons fired and the models slain", () => {
  const s = at(2, "p1", "shooting");
  attack(s, 1, 9, "Shoota", 1);
  attack(s, 1, 9, "Big shoota", 2);
  attack(s, 1, 9, "Shoota", 0);
  attack(s, 2, 9, "Rokkit", 1);
  attack(s, 1, 8, "Shoota");
  assert.deepEqual(E.attacksThisPhase(s), [
    { attacker: 1, target: 9, melee: false, weapons: ["Shoota", "Big shoota"], slain: 3 },
    { attacker: 2, target: 9, melee: false, weapons: ["Rokkit"], slain: 1 },
    { attacker: 1, target: 8, melee: false, weapons: ["Shoota"], slain: 0 },
  ]);
});

test("attacks this phase leave out earlier phases, other turns, other kinds of entry and attacks with no attacker", () => {
  const s = at(2, "p1", "shooting");
  attack(s, 1, 9, "Shoota");
  s.turn = { ...s.turn, phase: "charge" };
  assert.deepEqual(E.attacksThisPhase(s), [], "the shooting phase is over");
  s.turn = { round: 2, active: "p2", phase: "shooting", started: true };
  assert.deepEqual(E.attacksThisPhase(s), [], "the other player's turn");
  s.turn = { round: 2, active: "p1", phase: "shooting", started: true };
  E.logEntry(s, { kind: "dice", dice: [3] });
  E.logEntry(s, { kind: "attack", target: 9, slain: 1 });
  assert.equal(E.attacksThisPhase(s).length, 1, "only the attack with an attacker");
});

test("melee attacks are their own entries", () => {
  const s = at(3, "p2", "fight");
  attack(s, 4, 7, "Choppa", 1, true);
  attack(s, 7, 4, "Power sword", 2, true);
  assert.deepEqual(E.attacksThisPhase(s).map((a) => [a.attacker, a.target, a.melee, a.slain]), [[4, 7, true, 1], [7, 4, true, 2]]);
});
