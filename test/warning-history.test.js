import { test } from "node:test";
import assert from "node:assert/strict";
import * as E from "../js/engine.js";

// Invented names only (test/names.test.js).
const inf = (id, side, x, y, n = 3, extra = {}) => ({
  id, name: "Squad " + id, side, x, y, angle: 0, move: 6, bonus: 0, footprint: { kind: "base", w: 25.4, l: 25.4 }, locationState: "deployed",
  keywords: ["INFANTRY"], models: Array.from({ length: n }, (_, i) => ({ x: i * 1.5, y: 0 })), ...extra,
});
const game = (units, turn = {}) => E.upgradeState({ version: 2, board: { width: 44, height: 60 }, setup: { players: { p1: { role: "attacker" }, p2: { role: "defender" } }, deployed: true },
  turn: { started: true, round: 2, active: "p1", phase: "movement", first: "p1", ...turn }, units });
const opts = () => ({ ctx: E.terrainContext([]), rulesOf: () => [], zoneOf: () => null });
const arrive = (s, u, method) => { E.markArrival(s, u, method); E.resetOrigin(u); };

test("a unit that dropped in within 8 inches of an enemy has an arrival warning while it stands where it arrived", () => {
  const a = inf(1, "p1", 10, 10), foe = inf(2, "p2", 10, 16);
  const s = game([a, foe]);
  arrive(s, a, "drop in");
  const row = E.unitWarnings(s, opts()).find((r) => r.kind === "arrival");
  assert.ok(row, "an arrival row");
  assert.deepEqual(row.units, [1]);
  assert.match(row.text, /Squad 1: Too close to Squad 2 \(must be more than 8″\)/);
  a.y = 3; // moved on since: a move like any other, no arrival limits
  assert.equal(E.unitWarnings(s, opts()).find((r) => r.kind === "arrival"), undefined);
});

test("an arrival more than 8 inches away has no warning", () => {
  const a = inf(1, "p1", 10, 10), foe = inf(2, "p2", 10, 30);
  const s = game([a, foe]);
  arrive(s, a, "drop in");
  assert.equal(E.unitWarnings(s, opts()).find((r) => r.kind === "arrival"), undefined);
});

test("a save keeps the unit's warnings on its placement entry, and the card lists them in a later phase of the round", () => {
  const a = inf(1, "p1", 10, 10), foe = inf(2, "p2", 10, 16);
  const prior = game([{ ...a, locationState: "reserves" }, foe]);
  const s = game([a, foe]);
  arrive(s, a, "drop in");
  E.recordSave(prior, s, { warnings: E.unitWarnings(s, opts()) });
  const placed = s.log.find((e) => e.kind === "placement");
  assert.deepEqual(placed.warnings, ["Squad 1: Too close to Squad 2 (must be more than 8″)."]);
  // Still the Movement phase: the live row says it, so there is nothing earlier to list.
  assert.deepEqual(E.earlierWarnings(s, 1), []);
  E.advancePhase(s); // Shooting
  assert.deepEqual(E.earlierWarnings(s, 1), [{ round: 2, side: "p1", phase: "movement", lines: ["Squad 1: Too close to Squad 2 (must be more than 8″)."] }]);
  assert.deepEqual(E.earlierWarnings(s, 2), []);
});

test("a later save in the same phase with the problem gone clears the entry's warnings", () => {
  const a = inf(1, "p1", 10, 10), foe = inf(2, "p2", 10, 16);
  const prior = game([{ ...a, locationState: "reserves" }, foe]);
  const s = game([a, foe]);
  arrive(s, a, "drop in");
  E.recordSave(prior, s, { warnings: E.unitWarnings(s, opts()) });
  a.y = 4; foe.y = 30; E.resetOrigin(a); // set up again further off
  E.recordSave(prior, s, { warnings: E.unitWarnings(s, opts()) });
  assert.equal(s.log.find((e) => e.kind === "placement").warnings, undefined);
});

test("a move saved with a problem keeps it on the move entry; warnings from the last battle round are not listed", () => {
  const a = inf(1, "p1", 10, 10), foe = inf(2, "p2", 10, 22);
  const s = game([a, foe]);
  E.resetOrigin(a);
  a.y = 19; // ends within 2″ of the enemy after a Normal move
  E.recordSave(s, s, { warnings: E.unitWarnings(s, opts()) });
  const mv = s.log.find((e) => e.kind === "move");
  assert.ok(mv.warnings?.some((l) => /Squad 1/.test(l)), JSON.stringify(mv));
  E.advancePhase(s);
  assert.equal(E.earlierWarnings(s, 1).length, 1);
  s.turn.round = 3; // a new battle round
  assert.deepEqual(E.earlierWarnings(s, 1), []);
});

test("a save without warnings (they weren't worked out) leaves the entries as they were", () => {
  const a = inf(1, "p1", 10, 10), foe = inf(2, "p2", 10, 16);
  const prior = game([{ ...a, locationState: "reserves" }, foe]);
  const s = game([a, foe]);
  arrive(s, a, "drop in");
  E.recordSave(prior, s, { warnings: E.unitWarnings(s, opts()) });
  E.recordSave(prior, s);
  assert.equal(s.log.find((e) => e.kind === "placement").warnings.length, 1);
});
