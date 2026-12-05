// Move helpers: targets, distances to them, and the conditions a placement must meet.
import { test } from "node:test";
import assert from "node:assert/strict";
import * as E from "../js/engine.js";

const unit = (id, side, x, y, extra = {}) => ({
  id, name: "Crew" + id, side, x, y, angle: 0, move: 6, bonus: 0, footprint: { kind: "base", w: 32, l: 32 }, locationState: "deployed",
  keywords: ["INFANTRY"], models: [{ mid: 1, x: 0, y: 0 }], ...extra,
});
const game = (units) => {
  const s = E.upgradeState({ version: 2, board: { width: 44, height: 60 }, setup: { players: { p1: { role: "attacker" }, p2: { role: "defender" } } }, units });
  s.turn = { round: 2, active: "p1", first: "p1", phase: "movement", started: true };
  for (const u of s.units) E.resetOrigin(u);
  return s;
};
const sq = (x0, y0, x1, y1) => [[x0, y0], [x1, y0], [x1, y1], [x0, y1], [x0, y0]];
const poly = (id, type, box) => ({ feature_id: id, feature_type: type, geometry: { type: "Polygon", coordinates: [sq(...box)] } });
const near = (a, b, tol = 0.02) => assert.ok(Math.abs(a - b) <= tol, `${a} is not ${b}`);
const R = 0.63; // radius of a 32 mm base, inches

test("planTarget finds a unit by id or name, friend or enemy by the active side", () => {
  const s = game([unit(1, "p1", 10, 10), unit(2, "p2", 30, 30)]);
  assert.equal(E.planTarget(s, 1, []).kind, "friend");
  assert.equal(E.planTarget(s, "crew2", []).kind, "enemy");
  assert.equal(E.planTarget(s, "crew2", []).name, "Crew2");
  assert.equal(E.planTarget(s, "crew2", [], "p2").kind, "friend", "an explicit side overrides the active one");
});

test("planTarget finds objectives, terrain pieces and points, and throws on the unknown", () => {
  const features = [
    poly("logical-3", "terrain_area", [20, 20, 26, 26]),
    { feature_id: "o1", feature_type: "centre_objective", geometry: { type: "Point", coordinates: [23, 23] } },
  ];
  const s = game([unit(1, "p1", 10, 10)]);
  assert.equal(E.planTarget(s, { objective: 1 }, features).kind, "objective");
  assert.equal(E.planTarget(s, { terrain: "A3" }, features).kind, "terrain");
  assert.equal(E.planTarget(s, { x: 5, y: 6 }, features).kind, "point");
  assert.throws(() => E.planTarget(s, "nobody", features), /Unknown target/);
  assert.throws(() => E.planTarget(s, { objective: 9 }, features), /Unknown target/);
  assert.throws(() => E.planTarget(s, { terrain: "Z9" }, features), /Unknown target/);
});

test("distance to a friendly unit is edge to edge, reached within 1 inch", () => {
  const s = game([unit(1, "p1", 10, 10), unit(2, "p1", 20, 10)]);
  const t = E.planTarget(s, 2, []), mover = s.units[0];
  let d = E.targetDistance(mover, t);
  near(d.distance, 10 - 2 * R);
  assert.equal(d.reached, false);
  d = E.targetDistance({ ...mover, x: 20 - 2 * R - 0.9 }, t);
  assert.equal(d.reached, true);
  assert.equal(d.distance, 0);
  d = E.targetDistance({ ...mover, x: 20 - 2 * R - 1.1 }, t);
  assert.equal(d.reached, false);
});

test("an enemy unit is never reached, but its distance is reported", () => {
  const s = game([unit(1, "p1", 10, 10), unit(2, "p2", 20, 10)]);
  const t = E.planTarget(s, 2, []);
  const d = E.targetDistance({ ...s.units[0], x: 20 - 2 * R }, t);
  assert.equal(d.reached, false);
  near(d.distance, 0);
  near(E.targetDistance(s.units[0], t).distance, 10 - 2 * R);
});

test("distance uses the nearest model of the placed unit", () => {
  const s = game([unit(1, "p1", 10, 10, { models: [{ mid: 1, x: 0, y: 0 }, { mid: 2, x: 4, y: 0 }] }), unit(2, "p1", 20, 10)]);
  near(E.targetDistance(s.units[0], E.planTarget(s, 2, [])).distance, 6 - 2 * R);
});

test("an objective is reached when a footprint overlaps its area", () => {
  const features = [poly("logical-3", "terrain_area", [20, 20, 26, 26]), { feature_id: "o1", feature_type: "centre_objective", geometry: { type: "Point", coordinates: [23, 23] } }];
  const s = game([unit(1, "p1", 10, 23)]), t = E.planTarget(s, { objective: 1 }, features), m = s.units[0];
  let d = E.targetDistance(m, t);
  near(d.distance, 10 - R);
  assert.equal(d.reached, false);
  d = E.targetDistance({ ...m, x: 20 }, t);
  assert.deepEqual([d.reached, d.distance], [true, 0]);
  d = E.targetDistance({ ...m, x: 19.2 }, t);
  assert.equal(d.reached, false);
  near(d.distance, 0.17);
});

test("an objective with no area is reached within the marker range", () => {
  const features = [{ feature_id: "o1", feature_type: "centre_objective", geometry: { type: "Point", coordinates: [23, 23] } }];
  const s = game([unit(1, "p1", 10, 23)]), t = E.planTarget(s, { objective: 1 }, features), m = s.units[0];
  assert.equal(E.targetDistance(m, t).reached, false);
  const reach = E.OBJECTIVE_RANGE + E.OBJECTIVE_MARKER_MM / 25.4 / 2;
  const d = E.targetDistance({ ...m, x: 23 - R - reach + 0.05 }, t);
  assert.equal(d.reached, true);
  assert.equal(d.distance, 0);
  near(E.targetDistance(m, t).distance, 13 - R - reach);
});

test("a terrain piece is reached when a footprint overlaps its area", () => {
  const features = [poly("layer-7", "dense", [20, 5, 24, 9])];
  const s = game([unit(1, "p1", 10, 7)]), t = E.planTarget(s, { terrain: "F7" }, features), m = s.units[0];
  near(E.targetDistance(m, t).distance, 10 - R);
  assert.equal(E.targetDistance({ ...m, x: 20.2 }, t).reached, true);
  assert.equal(E.targetDistance({ ...m, x: 18 }, t).reached, false);
});

test("a point is reached when a footprint covers it", () => {
  const s = game([unit(1, "p1", 10, 10)]), t = E.planTarget(s, { x: 14, y: 10 }, []), m = s.units[0];
  near(E.targetDistance(m, t).distance, 4 - R);
  assert.equal(E.targetDistance({ ...m, x: 14.3 }, t).reached, true);
  assert.equal(E.targetDistance({ ...m, x: 15 }, t).reached, false);
});

test("minCharge is the next whole number above the distance, null over 12", () => {
  assert.equal(E.minCharge(8.01), 9);
  assert.equal(E.minCharge(8), 9);
  assert.equal(E.minCharge(11.5), 12);
  assert.equal(E.minCharge(12), null);
  assert.equal(E.minCharge(30), null);
});

const wallCtx = () => E.terrainContext([poly("w", "solid", [14, 0, 16, 40])]);
test("hide_from passes behind a solid wall and fails in the open", () => {
  const s = game([unit(1, "p1", 10, 20), unit(2, "p2", 22, 20)]), ctx = wallCtx();
  const open = { ...s.units[0], x: 18 }, behind = s.units[0];
  assert.deepEqual(E.conditionFailures(s, ctx, open, { hide_from: [2] }), ["hide_from"]);
  assert.deepEqual(E.conditionFailures(s, ctx, behind, { hide_from: [2] }), []);
  assert.deepEqual(E.conditionFailures(s, ctx, behind, { hide_from: "enemies" }), []);
  assert.deepEqual(E.conditionFailures(s, ctx, open, { hide_from: "enemies" }), ["hide_from"]);
  assert.deepEqual(E.conditionFailures(s, ctx, open, {}), []);
});

test("must_see needs at least N models to see, within range when given", () => {
  const two = { models: [{ mid: 1, x: 0, y: 0 }, { mid: 2, x: 0, y: 8 }] };
  const s = game([unit(1, "p1", 10, 16, two), unit(2, "p2", 22, 20)]);
  const ctx = E.terrainContext([poly("w", "solid", [14, 0, 16, 22])]); // hides the model at y 16, not the one at y 24
  const m = s.units[0];
  assert.deepEqual(E.conditionFailures(s, ctx, m, { must_see: { unit: 2 } }), []);
  assert.deepEqual(E.conditionFailures(s, ctx, m, { must_see: { unit: 2, at_least: 2 } }), ["must_see"]);
  assert.deepEqual(E.conditionFailures(s, ctx, m, { must_see: { unit: 2, range: 5 } }), ["must_see"]);
  assert.deepEqual(E.conditionFailures(s, ctx, m, { must_see: { unit: 2, range: 15 } }), []);
});

test("on_objective true, false and either", () => {
  const features = [poly("logical-3", "terrain_area", [20, 20, 26, 26]), { feature_id: "o1", feature_type: "centre_objective", geometry: { type: "Point", coordinates: [23, 23] } }];
  const s = game([unit(1, "p1", 23, 23)]), ctx = E.terrainContext(features), on = s.units[0], off = { ...on, x: 10 };
  assert.deepEqual(E.conditionFailures(s, ctx, on, { on_objective: false }, features), ["on_objective"]);
  assert.deepEqual(E.conditionFailures(s, ctx, off, { on_objective: false }, features), []);
  assert.deepEqual(E.conditionFailures(s, ctx, on, { on_objective: true }, features), []);
  assert.deepEqual(E.conditionFailures(s, ctx, off, { on_objective: true }, features), ["on_objective"]);
  assert.deepEqual(E.conditionFailures(s, ctx, off, { on_objective: "either" }, features), []);
  assert.deepEqual(E.conditionFailures(s, ctx, on, { on_objective: "either" }, features), []);
});

test("cover_from matches unitVisibility's per-attacker cover for a unit in a ruin", () => {
  const features = [poly("logical-1", "terrain_area", [18, 18, 26, 26])];
  const s = game([unit(1, "p1", 10, 22), unit(2, "p2", 40, 22)]), ctx = E.terrainContext(features);
  const inRuin = { ...s.units[0], x: 22 }, open = { ...s.units[0], x: 32 }, hidden = s.units[0];
  for (const placed of [inRuin, open, hidden]) {
    const vis = E.unitVisibility(ctx, s.units[1], placed);
    const expect = vis.models.filter((m) => m.sees > 0).every((m) => m.cover);
    assert.equal(E.conditionFailures(s, ctx, placed, { cover_from: 2 }).length === 0, expect);
  }
  assert.deepEqual(E.conditionFailures(s, ctx, inRuin, { cover_from: 2 }), []);
  assert.deepEqual(E.conditionFailures(s, ctx, open, { cover_from: 2 }), ["cover_from"]);
  assert.deepEqual(E.conditionFailures(s, ctx, hidden, { cover_from: 2 }), [], "nothing sees it, so nothing lacks cover");
});

test("several failing conditions are all named; stop ends at the first", () => {
  const s = game([unit(1, "p1", 18, 20), unit(2, "p2", 22, 20)]), ctx = wallCtx();
  const c = { on_objective: true, hide_from: [2] };
  assert.deepEqual(E.conditionFailures(s, ctx, s.units[0], c).sort(), ["hide_from", "on_objective"]);
  assert.equal(E.conditionFailures(s, ctx, s.units[0], c, [], { stop: true }).length, 1);
});

test("the helpers do not change the state or the placed unit", () => {
  const s = game([unit(1, "p1", 18, 20), unit(2, "p2", 22, 20)]), ctx = wallCtx(), before = JSON.stringify(s);
  E.conditionFailures(s, ctx, s.units[0], { hide_from: "enemies", must_see: { unit: 2 }, cover_from: 2, on_objective: false });
  E.targetDistance(s.units[0], E.planTarget(s, 2, []));
  assert.equal(JSON.stringify(s), before);
});

test("slain models count for nothing in the conditions or the distances", () => {
  const ctx = wallCtx();
  // The model at y 20 is behind the wall from the enemy; the slain one at y 30 stands in the open.
  const slainOpen = { models: [{ mid: 1, x: 0, y: 0 }, { mid: 2, x: 8, y: 10, slain: true }] };
  const s = game([unit(1, "p1", 10, 20, slainOpen), unit(2, "p2", 22, 20)]);
  assert.deepEqual(E.conditionFailures(s, ctx, s.units[0], { hide_from: [2] }), [], "a slain model in the open does not break hiding");
  // The enemy's only visible model is slain.
  const enemy = unit(2, "p2", 22, 20, { models: [{ mid: 1, x: 0, y: 0, slain: true }, { mid: 2, x: 0, y: 8 }] });
  const s2 = game([unit(1, "p1", 18, 20), enemy]);
  assert.deepEqual(E.conditionFailures(s2, ctx, s2.units[0], { must_see: { unit: 2 } }), [], "a live enemy model is in view");
  const s3 = game([unit(1, "p1", 18, 20), unit(2, "p2", 22, 20, { models: [{ mid: 1, x: 0, y: 0, slain: true }] })]);
  assert.deepEqual(E.conditionFailures(s3, ctx, s3.units[0], { must_see: { unit: 2 } }), ["must_see"], "a slain model is not seen");
  const s4 = game([unit(1, "p1", 18, 20, { models: [{ mid: 1, x: 0, y: 0, slain: true }] }), unit(2, "p2", 22, 20)]);
  assert.deepEqual(E.conditionFailures(s4, ctx, s4.units[0], { hide_from: [2] }), [], "a slain model is not seen");
  const s5 = game([unit(1, "p1", 10, 10), unit(2, "p1", 20, 10, { models: [{ mid: 1, x: 0, y: 0, slain: true }, { mid: 2, x: 5, y: 0 }] })]);
  near(E.targetDistance(s5.units[0], E.planTarget(s5, 2, [])).distance, 15 - 2 * R);
});

test("an unknown unit in a condition throws", () => {
  const s = game([unit(1, "p1", 10, 20), unit(2, "p2", 22, 20)]), ctx = wallCtx();
  assert.throws(() => E.conditionFailures(s, ctx, s.units[0], { hide_from: ["typo"] }), /Unknown unit typo/);
  assert.throws(() => E.conditionFailures(s, ctx, s.units[0], { must_see: { unit: "typo" } }), /Unknown unit typo/);
  assert.throws(() => E.conditionFailures(s, ctx, s.units[0], { cover_from: "typo" }), /Unknown unit typo/);
});

test("must_see and cover_from naming a unit off the table are refused with a reason", () => {
  const ctx = E.terrainContext([]);
  const s = game([unit(1, "p1", 10, 10), unit(2, "p2", 30, 30), unit(3, "p2", 0, 0, { locationState: "reserves" }), unit(4, "p1", 0, 0, { locationState: "reserves" })]);
  const placed = s.units[0];
  assert.throws(() => E.conditionFailures(s, ctx, placed, { must_see: { unit: 3 } }), /^Error: Crew3 is not on the table$/);
  assert.throws(() => E.conditionFailures(s, ctx, placed, { cover_from: 3 }), /^Error: Crew3 is not on the table$/);
  // Refused before any placement is tried, whether or not one would be.
  assert.throws(() => E.planMove(s, 1, { x: 12, y: 10 }, ctx, { conditions: { must_see: { unit: 3 } } }), /Crew3 is not on the table/);
  assert.throws(() => E.planMove(s, 1, { x: 12, y: 10 }, ctx, { conditions: { cover_from: 3 } }), /Crew3 is not on the table/);
  assert.throws(() => E.planArrival(s, 4, "drop in", ctx, { near: 2, conditions: { cover_from: 3 } }), /Crew3 is not on the table/);
  assert.throws(() => E.planArrival(s, 4, "drop in", ctx, { near: 2, sees: 3 }), /Crew3 is not on the table/);
});
