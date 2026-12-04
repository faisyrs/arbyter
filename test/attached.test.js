// A leader attached to a bodyguard unit makes one unit with it. A member whose models are all removed stops counting,
// and the rest stay one unit.
import { test } from "node:test";
import assert from "node:assert/strict";
import * as E from "../js/engine.js";

const inf = (id, side, x, y, n = 5, extra = {}) => ({
  id, name: "U" + id, side, x, y, angle: 0, move: 6, bonus: 0, footprint: { kind: "base", w: 32, l: 32 }, locationState: "deployed",
  models: Array.from({ length: n }, (_, i) => ({ x: i * 1.4, y: 0 })), ...extra,
});
const game = (units) => {
  const s = E.upgradeState({ version: 2, board: { width: 44, height: 60 }, setup: { players: { p1: { role: "attacker" }, p2: { role: "defender" } } }, units });
  s.turn = { round: 2, active: "p1", first: "p1", phase: "shooting", started: true };
  return s;
};
// A bodyguard (3 models, 1 wound each) with a leader and a support character (1 model each, 3 wounds) attached.
const team = () => game([
  inf(1, "p2", 10, 10, 3, { wounds: 1 }), inf(2, "p2", 6, 10, 1, { wounds: 3, attachedTo: 1 }), inf(3, "p2", 8, 10, 1, { wounds: 3, attachedTo: 1 }),
  inf(9, "p1", 30, 30, 1),
]);
const ids = (us) => us.map((u) => u.id).sort();

test("unitMembers lists every member on the table, from any member", () => {
  const s = team();
  for (const id of [1, 2, 3]) assert.deepEqual(ids(E.unitMembers(s, s.units.find((u) => u.id === id))), [1, 2, 3]);
  assert.deepEqual(ids(E.unitMembers(s, s.units[3])), [9]);
});

test("a destroyed bodyguard drops out and its leaders stay one unit", () => {
  const s = team();
  E.destroyUnit(s, s.units[0]);
  assert.deepEqual(ids(E.unitMembers(s, s.units[1])), [2, 3]);
  assert.deepEqual(ids(E.unitMembers(s, s.units[2])), [2, 3]);
});

test("a member whose models are slain still counts until they are removed", () => {
  const s = team();
  let r = E.apply(s, { type: "attack", unit: 1, chunks: [1, 1, 1] });
  assert.deepEqual(ids(E.unitMembers(r.state, r.state.units[1])), [1, 2, 3], "slain models stay until the activation ends");
  r = E.apply(r.state, { type: "remove_slain", unit: "U1" });
  assert.deepEqual(ids(E.unitMembers(r.state, r.state.units[1])), [2, 3]);
});

test("damage goes to the bodyguard first, even when a leader is chosen", () => {
  const s = team();
  const r = E.apply(s, { type: "attack", unit: 2, chunks: [1, 1], order: [{ unit: 2, mid: s.units[1].models[0].mid }] });
  const [guns, lead, support] = r.state.units;
  assert.equal(guns.models.filter((m) => m.slain).length, 2);
  assert.equal(lead.models[0].wounds, 3);
  assert.equal(support.models[0].wounds, 3);
  assert.deepEqual(r.applied[0].slainModels.map((x) => x.unit), [1, 1]);
});

test("once the bodyguard is slain, the rest of the damage goes to the characters", () => {
  const s = team();
  const r = E.apply(s, { type: "attack", unit: 1, chunks: [1, 1, 1, 2, 2], order: [{ unit: 3, mid: s.units[2].models[0].mid }] });
  const [guns, lead, support] = r.state.units;
  assert.equal(guns.models.filter((m) => m.slain).length, 3);
  assert.equal(support.models[0].slain, true, "the chosen character takes the 2 + 2 and is slain");
  assert.equal(lead.models[0].wounds, 3);
  assert.equal(r.applied[0].wiped, false);
});

test("an attack that can pick out characters (precision) damages the chosen leader first", () => {
  const s = team();
  const r = E.apply(s, { type: "attack", unit: 1, chunks: [2], precision: true, order: [{ unit: 2, mid: s.units[1].models[0].mid }] });
  assert.equal(r.state.units[1].models[0].wounds, 1);
  assert.equal(r.state.units[0].models.filter((m) => m.slain).length, 0);
});

test("a wounded character doesn't soak damage while the bodyguard stands", () => {
  const s = team();
  s.units[1].models[0].wounds = 1;
  const r = E.apply(s, { type: "attack", unit: 1, chunks: [1] });
  assert.equal(r.state.units[1].models[0].wounds, 1);
  assert.equal(r.state.units[0].models.filter((m) => m.slain).length, 1);
});

test("the whole unit wiped out is reported as wiped", () => {
  const s = team();
  assert.equal(E.apply(s, { type: "attack", unit: 1, chunks: [1, 1, 1] }).applied[0].wiped, false, "the characters still stand");
  const r = E.apply(s, { type: "attack", unit: 1, chunks: [1, 1, 1, 3, 3] });
  assert.equal(r.applied[0].wiped, true);
});

test("one nerve test for the whole unit: the result is on every member, logged once", () => {
  const s = team();
  let r = E.apply(s, { type: "nerve_test", unit: 2, dice: [1, 1], ld: 6 });
  assert.deepEqual(r.state.units.slice(0, 3).map((u) => E.hasEffect(u, "shaken")), [true, true, true]);
  assert.equal(r.events.filter((e) => e.kind === "nerve").length, 1);
  r = E.apply(r.state, { type: "nerve_test", unit: 1, dice: [6, 6], ld: 6 });
  assert.deepEqual(r.state.units.slice(0, 3).map((u) => E.hasEffect(u, "shaken")), [false, false, false]);
});

test("the best Leadership in the unit is the one tested", () => {
  assert.equal(E.bestLeadership(["7+", "6+", null, "8"]), 6);
  assert.equal(E.bestLeadership([null]), null);
});

test("moving any member moves the whole unit by the same amount, unless it moves alone", () => {
  const s = team();
  s.turn.phase = "movement";
  for (const u of s.units) E.resetOrigin(u);
  let r = E.apply(s, { type: "move", unit: 2, x: 8, y: 12 });
  assert.deepEqual(r.state.units.slice(0, 3).map((u) => [u.x, u.y]), [[12, 12], [8, 12], [10, 12]]);
  assert.equal(r.applied.length, 3, "each member's move is reported");
  r = E.apply(s, { type: "move", unit: 2, x: 8, y: 12, alone: true });
  assert.deepEqual(r.state.units.slice(0, 3).map((u) => [u.x, u.y]), [[10, 10], [8, 12], [8, 10]]);
});

test("an AI player can resolve an attack on a unit, so its bodyguard takes the damage first", () => {
  assert.ok(E.AGENT_ACTIONS.includes("attack"));
});

test("advance, charge and pile-in rolls apply to every member, so the unit moves on together", () => {
  const s = team();
  s.turn.phase = "movement";
  for (const u of s.units) E.resetOrigin(u);
  let r = E.apply(s, { type: "advance", unit: 1, roll: 4 });
  assert.deepEqual(r.state.units.slice(0, 3).map((u) => E.allowance(u)), [10, 10, 10]);
  r = E.apply(r.state, { type: "move", unit: 1, x: 19, y: 10 });
  assert.deepEqual(r.warnings, []);
  s.turn.phase = "charge";
  r = E.apply(s, { type: "charge", unit: 2, dice: [4, 5] });
  assert.deepEqual(r.state.units.slice(0, 3).map((u) => E.allowance(u)), [9, 9, 9]);
  assert.equal(r.events.filter((e) => e.kind === "charge").length, 1, "one charge roll for the unit");
  s.turn.phase = "fight";
  r = E.apply(s, { type: "pile_in", unit: 1 });
  assert.deepEqual(r.state.units.slice(0, 3).map((u) => E.allowance(u)), [3, 3, 3]);
});

test("a leader leads only while its bodyguard is still in the battle", () => {
  const s = team();
  assert.equal(E.isLeading(s, s.units[1]), true);
  assert.equal(E.isLeading(s, s.units[0]), false);
  E.destroyUnit(s, s.units[0]);
  assert.equal(E.isLeading(s, s.units[1]), false);
});

test("under precision, the chosen character takes the damage before a wounded bodyguard model", () => {
  const s = team();
  s.units[0].models[0].wounds = 0.5; // wounded (fractional: still alive)
  const r = E.apply(s, { type: "attack", unit: 1, chunks: [1], precision: true, order: [{ unit: 2, mid: s.units[1].models[0].mid }] });
  assert.equal(r.state.units[1].models[0].wounds, 2);
});

test("characters may be chosen for the damage left once the bodyguard falls", () => {
  const s = team();
  const r = E.apply(s, { type: "attack", unit: 1, chunks: [1, 1, 1, 1], order: [{ unit: 3, mid: s.units[2].models[0].mid }] });
  assert.equal(r.state.units[2].models[0].wounds, 2, "the chosen character took the 4th");
  assert.equal(r.state.units[1].models[0].wounds, 3);
});

test("an attack with exact hits damages exactly those models, in order", () => {
  const s = team(), leadMid = s.units[1].models[0].mid, gunMid = s.units[0].models[1].mid;
  const r = E.apply(s, { type: "attack", unit: 1, hits: [{ unit: 2, mid: leadMid, damage: 3 }, { unit: 1, mid: gunMid, damage: 1 }, { unit: 1, mid: gunMid, damage: 1 }] });
  const [guns, lead, support] = r.state.units;
  assert.deepEqual([lead.models[0].slain, guns.models[1].slain, !!guns.models[0].slain, support.models[0].wounds], [true, true, false, 3]);
  assert.deepEqual(r.applied[0].slainModels, [{ unit: 1, mid: gunMid }, { unit: 2, mid: leadMid }]);
  assert.equal(r.state.log.at(-1).allocation.length, 3);
});

test("an exact hit on a model that isn't in the unit is refused", () => {
  const s = team();
  assert.throws(() => E.apply(s, { type: "attack", unit: 1, hits: [{ unit: 1, mid: 999, damage: 1 }] }), /999/);
});
