// Placement limits after arriving: a unit leaving a transport that walked on this turn stays wholly within the edge
// band as well as near its transport, and Fix Unit keeps arriving, disembarking and falling-back units to their limits.
import { test } from "node:test";
import assert from "node:assert/strict";
import * as E from "../js/engine.js";

const inf = (id, side, x, y, models, extra = {}) => ({
  id, name: "Crew" + id, side, x, y, angle: 0, move: 6, bonus: 0, footprint: { kind: "base", w: 32, l: 32 }, locationState: "deployed",
  models: models.map(([mx, my], i) => ({ mid: i + 1, x: mx, y: my })), ...extra,
});
// A 4″ x 2.8″ transport hull against the left edge: x 1..5, y 28.6..31.4.
const carrier = (extra = {}) => inf(9, "p1", 3, 30, [[0, 0]], { name: "Carrier", vehicle: true, transport: true, footprint: { kind: "hull", w: 101.6, l: 71.12 }, ...extra });
const TURN = { round: 2, active: "p1", first: "p1", phase: "movement", started: true };
const game = (units) => {
  const s = E.upgradeState({ version: 2, board: { width: 44, height: 60 }, setup: { players: { p1: { role: "attacker" }, p2: { role: "defender" } } }, units });
  s.turn = { ...TURN };
  for (const u of s.units) if (u.locationState === "deployed") E.resetOrigin(u);
  return s;
};
const walkedOn = { arrivalMethod: "deploy reserves", arrival: { round: 2, active: "p1", phase: "movement" } };
const ctx = E.terrainContext([]);
const applied = (s, r) => E.apply(s, { type: "fix_unit", unit: 1, positions: r.positions }, { terrain: ctx }).state;
const polys = (u) => u.models.filter((m) => !m.slain).map((m) => E.modelPolygon(u, m));

test("the location action records how, when and from what a unit arrived", () => {
  const s = game([carrier(), inf(1, "p1", 0, 0, [[0, 0]], { locationState: "embarked", transportId: 9 })]);
  const t = E.apply(s, { type: "location", unit: 1, action: "disembark", x: 3, y: 33 }, { terrain: ctx }).state;
  const u = t.units.find((v) => v.id === 1);
  assert.equal(u.arrivalMethod, "disembark");
  const { hull, ...when } = u.arrival;
  assert.deepEqual(when, { round: 2, active: "p1", phase: "movement", from: "9" });
  assert.ok(hull.length === 1 && hull[0].length >= 4, "the transport's outline when the unit left it");
  assert.equal(E.arrivedThisTurn(t, u, true), true);
  t.turn.phase = "shooting";
  assert.equal(E.arrivedThisTurn(t, u, true), false);
  assert.equal(E.arrivedThisTurn(t, u), true);
  t.turn.active = "p2";
  assert.equal(E.arrivedThisTurn(t, u), false);
});

test("leaving a transport that walked on this turn: wholly within 3″ of it and within 6″ of the battlefield edge", () => {
  const ride = inf(1, "p1", 0, 0, [[0, 0]], { locationState: "embarked", transportId: 9 });
  const rule = { action: "disembark", disembark: 3, edge: 6 };
  // 1.57″ from the hull, but its base reaches 7.83″ from the left edge.
  const s = game([carrier(walkedOn), ride]);
  assert.match(E.placementError(s, ride, { x: 7.2, y: 30 }, rule), /wholly within 6″ of one battlefield edge: its transport walked on/);
  assert.equal(E.placementError(s, ride, { x: 3, y: 32.2 }, rule), null, "inside both limits");
  assert.match(E.placementError(s, ride, { x: 3, y: 35 }, rule), /within 3″ of transport/, "both limits apply");
  // A transport that arrived another way, or walked on in an earlier turn, sets no edge band.
  for (const c of [carrier(), carrier({ ...walkedOn, arrival: { round: 1, active: "p1", phase: "movement" } }), carrier({ ...walkedOn, arrivalMethod: "drop in" })])
    assert.equal(E.placementError(game([c, ride]), ride, { x: 7.2, y: 30 }, rule), null);
});

test("Fix Unit brings a model that has left the edge band back into it, after leaving a walked-on transport", () => {
  const arrived = { locationState: "deployed", arrivalMethod: "disembark", arrival: { ...walkedOn.arrival, from: "9" } };
  const s = game([carrier(walkedOn), inf(1, "p1", 3, 32.2, [[0, 0], [1.4, 0], [2.8, 0]], arrived)]); // #3 reaches 6.43″ from the edge
  const r = E.fixUnit(s, 1, ctx);
  assert.equal(r.ok, true, JSON.stringify(r.issues));
  assert.equal(r.moved, true);
  const u = applied(s, r).units.find((v) => v.id === 1), hull = E.modelPolygons(s.units[0]);
  for (const p of polys(u)) for (const q of p) {
    assert.ok(q[0] <= 6 + 1e-6, "within 6″ of the left edge");
    assert.ok(Math.min(...hull.map((h) => E.pointPoly(q, h))) <= 3 + 1e-6, "within 3″ of the transport");
  }
  // The same unit beside a transport that didn't walk on has nothing to fix.
  const s2 = game([carrier(), inf(1, "p1", 3, 32.2, [[0, 0], [1.4, 0], [2.8, 0]], arrived)]);
  const r2 = E.fixUnit(s2, 1, ctx);
  assert.equal(r2.ok, true);
  assert.equal(r2.moved, false);
});

test("Fix Unit keeps a disembarked unit wholly within 3″ of its transport", () => {
  const arrived = { locationState: "deployed", arrivalMethod: "disembark", arrival: { ...TURN, from: "9" } };
  delete arrived.arrival.first; delete arrived.arrival.started;
  // #3's base reaches 3.23″ below the hull.
  const s = game([carrier(), inf(1, "p1", 3, 32.2, [[0, 0], [1.4, 0], [1.4, 1.8]], arrived)]);
  const hull = E.modelPolygons(s.units[0]);
  const far = (u) => Math.max(...polys(u).flat().map((q) => Math.min(...hull.map((h) => E.pointPoly(q, h)))));
  assert.ok(far(s.units[1]) > 3);
  const r = E.fixUnit(s, 1, ctx);
  assert.equal(r.ok, true, JSON.stringify(r.issues));
  assert.ok(far(applied(s, r).units.find((v) => v.id === 1)) <= 3 + 1e-6);
});

test("Fix Unit keeps a unit walking on from reserves more than 8″ from the enemy and within 6″ of its edge", () => {
  const s = game([inf(1, "p1", 20, 57, [[0, 0], [1.4, 0], [2.8, 0]], walkedOn), inf(2, "p2", 21.4, 48.5, [[0, 0]])]); // 7.24″ apart
  const r = E.fixUnit(s, 1, ctx);
  assert.equal(r.ok, true, JSON.stringify(r.issues));
  const t = applied(s, r), u = t.units.find((v) => v.id === 1), foe = E.modelPolygon(t.units[1], t.units[1].models[0]);
  for (const p of polys(u)) {
    assert.ok(E.polyDistance(p, foe) > 8, "more than 8″ from the enemy");
    for (const q of p) assert.ok(60 - q[1] <= 6 + 1e-6 && q[1] <= 60 + 1e-6, "wholly within 6″ of the bottom edge");
  }
});

test("Fix Unit takes a unit that falls back out of engagement range instead of keeping it in combat", () => {
  // It began 0.74″ from the enemy and fell back to 1.74″: still within engagement range.
  const s = game([inf(1, "p1", 18.6, 32, [[0, 0], [1.4, 0], [2.8, 0]]), inf(2, "p2", 20, 30, [[0, 0]])]);
  const u = s.units[0];
  u.y = 33; u.moveKind = "fall_back";
  const r = E.fixUnit(s, 1, ctx);
  assert.equal(r.ok, true, JSON.stringify(r.issues));
  assert.equal(r.moved, true);
  const t = applied(s, r), foe = E.modelPolygon(t.units[1], t.units[1].models[0]);
  for (const p of polys(t.units[0])) assert.ok(E.polyDistance(p, foe) > E.ENGAGEMENT_RANGE, "out of engagement range");
});

test("the limits hold where the unit was set up, not on a move it makes afterwards or after its transport moves on", () => {
  const s = game([carrier(walkedOn), inf(1, "p1", 0, 0, [[0, 0], [1.4, 0], [2.8, 0]], { locationState: "embarked", transportId: 9 })]);
  const t = E.apply(s, { type: "location", unit: 1, action: "disembark", x: 2.5, y: 32.2 }, { terrain: ctx }).state; // inside both limits
  const u = t.units.find((v) => v.id === 1);
  assert.equal(E.fixUnit(t, 1, ctx).moved, false);
  assert.ok(u.arrival.hull?.length, "the transport's outline is recorded");
  assert.equal(E.settingUp(t, u), true);
  // The transport drives 6″ on: the unit was set up beside it, and that still stands.
  const c = t.units.find((v) => v.id === 9);
  c.x += 6;
  let r = E.fixUnit(t, 1, ctx);
  assert.equal(r.ok, true, JSON.stringify(r.issues));
  assert.equal(r.moved, false);
  // The unit then makes a 5″ normal move, away from the transport and out of the edge band: a move like any other.
  u.x += 5; u.y += 1;
  assert.equal(E.settingUp(t, u), false);
  r = E.fixUnit(t, 1, ctx);
  assert.equal(r.ok, true, JSON.stringify(r.issues));
  assert.equal(r.moved, false);
});

test("fixing where a unit was set up sets it up again: it costs no move and its limits still hold", () => {
  const arrived = { locationState: "deployed", arrivalMethod: "disembark", arrival: { ...walkedOn.arrival, from: "9" } };
  const s = game([carrier(walkedOn), inf(1, "p1", 3, 32.2, [[0, 0], [1.4, 0], [2.8, 0]], arrived)]);
  const r = E.fixUnit(s, 1, ctx);
  assert.equal(r.moved, true);
  const u = applied(s, r).units.find((v) => v.id === 1);
  assert.ok(!u.moveCost, "no move is costed");
  assert.equal(E.awayFromStart(u), false, "the unit's move starts where it now stands");
  assert.equal(E.settingUp(s, u), true);
});

test("a unit being placed keeps to its limits however far its models have been dragged", () => {
  const s = game([carrier(walkedOn), inf(1, "p1", 3, 32.2, [[0, 0], [1.4, 0], [2.8, 0]], { locationState: "deployed", transportId: 9, placing: true })]);
  E.markArrival(s, s.units[1], "disembark", 9);
  s.units[1].x += 0.5; // dragged on, away from where it was first put down
  assert.equal(E.settingUp(s, s.units[1]), true);
  const r = E.fixUnit(s, 1, ctx);
  assert.equal(r.ok, true, JSON.stringify(r.issues));
  assert.equal(r.moved, true);
  for (const q of r.positions) assert.ok(q.x + 0.63 <= 6 + 1e-6, "back within the 6″ edge band");
});
