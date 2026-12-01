import { test } from "node:test";
import assert from "node:assert/strict";
import * as E from "../js/engine.js";

test("players are p1 and p2, and states are version 2", () => {
  assert.deepEqual(E.SIDES, ["p1", "p2"]);
  assert.equal(E.STATE_VERSION, 2);
  assert.equal(E.otherSide("p1"), "p2");
});

test("checkState accepts version 2 and refuses an older saved game with a clear message", () => {
  const ok = { version: 2, units: [] };
  assert.equal(E.checkState(ok), ok);
  assert.throws(() => E.checkState({ version: 1, units: [] }), /older version of the app/);
  assert.throws(() => E.checkState({ units: [{ side: "marauder" }] }), /older version of the app/);
  assert.throws(() => E.checkState(null), /older version of the app/);
});

test("sideName: the army's name, Player N without one, and the player when both armies share a name", () => {
  assert.equal(E.sideName({}, "p2"), "Player 2");
  const one = { rosters: { p1: { faction: "Grunts" } } };
  assert.equal(E.sideName(one, "p1"), "Grunts");
  assert.equal(E.sideName(one, "p2"), "Player 2");
  const twins = { rosters: { p1: { faction: "Grunts" }, p2: { faction: "Grunts" } } };
  assert.equal(E.sideName(twins, "p1"), "Player 1 (Grunts)");
  assert.equal(E.sideName(twins, "p2"), "Player 2 (Grunts)");
});

test("setup per player: role, detachment and disposition live under the player's slot", () => {
  const st = { version: 2, units: [], setup: {} };
  E.setPlayerSetup(st, "p2", { role: "attacker", detachment: "Test Wing" });
  assert.deepEqual(E.playerSetup(st, "p2"), { role: "attacker", detachment: "Test Wing" });
  assert.deepEqual(E.playerSetup(st, "p1"), {});
});

test("sideShort: two armies with the same name are P1 and P2, without brackets", () => {
  const twins = { rosters: { p1: { faction: "Grunts" }, p2: { faction: "Grunts" } } };
  assert.equal(E.sideShort(twins, "p1"), "P1");
  assert.equal(E.sideShort(twins, "p2"), "P2");
  assert.equal(E.sideShort({}, "p2"), "P2", "no army lists");
});
