import { test } from "node:test";
import assert from "node:assert/strict";
import * as E from "../js/engine.js";

const inf = (id, side, x, y, n = 5, extra = {}) => ({
  id, name: "U" + id, side, x, y, angle: 0, move: 6, bonus: 0, baseSize: 32, locationState: "deployed",
  models: Array.from({ length: n }, (_, i) => ({ x: i * 1.4, y: 0 })), ...extra,
});
const game = (units, extra = {}) => E.upgradeState({ version: 2, board: { width: 44, height: 60 }, setup: { players: { p1: { role: "attacker" }, p2: { role: "defender" } } }, units, ...extra });
const sq = (x0, y0, x1, y1) => [[x0, y0], [x1, y0], [x1, y1], [x0, y1], [x0, y0]];
const poly = (id, type, ring, extra = {}) => ({ feature_id: id, feature_type: type, geometry: { type: "Polygon", coordinates: [ring] },
  ...(type === "dense" || type === "light" ? { catalogue_id: "piece-t" } : {}), ...extra });
const lowAndFloor = [poly("p", "dense", sq(10, 10, 14, 14)), poly("p/floor-0", "piece_floor", sq(10, 10, 14, 12), { parent_feature_id: "p" }),
  poly("p/low-0", "piece_low", sq(10, 13, 14, 14), { parent_feature_id: "p" }), poly("l", "light", sq(20, 20, 22, 22))];

test("a leg through an enemy base is flagged; touching or passing beside it is not", () => {
  const me = inf(1, "p1", 5, 10, 1, { baseSize: 25.4 }), foe = inf(2, "p2", 10, 10, 1, { baseSize: 25.4 });
  const s = game([me, foe]), ctx = E.terrainContext([]);
  assert.deepEqual(E.legIssues(s, me, 0, [5, 10, 0], [15, 10, 0], ctx).map((i) => i.check), ["pass_models"]);
  assert.deepEqual(E.legIssues(s, me, 0, [5, 9, 0], [15, 9, 0], ctx), [], "bases exactly touching (1″ apart, 1″ bases)");
  assert.deepEqual(E.legIssues(s, me, 0, [5, 8, 0], [15, 8, 0], ctx), []);
  assert.deepEqual(E.legIssues(s, me, 0, [5, 10, 0], [15, 10, 0], ctx, new Set(["pass_models"])), [], "lifted");
});
test("a vehicle's leg across a dense wall or solid terrain is flagged; infantry's is not", () => {
  const ctx = E.terrainContext(lowAndFloor, [{ kind: "solid", polygon: sq(30, 0, 31, 20) }]);
  const tank = inf(1, "p1", 5, 12.5, 1, { vehicle: true, keywords: ["VEHICLE"] }), boy = inf(2, "p1", 5, 12.5, 1, { keywords: ["INFANTRY"] });
  const s = game([tank, boy]);
  assert.ok(E.legIssues(s, tank, 0, [5, 12.5, 0], [20, 12.5, 0], ctx).some((i) => i.check === "cross_dense"));
  assert.ok(E.legIssues(s, tank, 0, [25, 5, 0], [36, 5, 0], ctx).some((i) => i.check === "cross_solid"));
  assert.deepEqual(E.legIssues(s, boy, 0, [5, 12.5, 0], [20, 12.5, 0], ctx), []);
});
test("a vehicle turning on the spot is caught by a wall its corner swings through, not by one the turn clears", () => {
  // A 2x6 hull at (10,10) turning 0 -> 90 degrees: its corners sweep a circle of radius ~3.16.
  // The corner arc from (11,13) to (7,11) bulges past the chord between the start and end footprints' corners (9,13)-(7,11)
  // (the line y = x + 4) on the down-left diagonal. A small wall there lies outside both footprints and their hull
  // but inside the circle; one further out is clear.
  const near = E.terrainContext([], [{ kind: "solid", polygon: sq(7.6, 12.1, 7.95, 12.45) }]);
  const far = E.terrainContext([], [{ kind: "solid", polygon: sq(7.2, 12.6, 7.4, 12.8) }]);
  const tank = inf(1, "p1", 10, 10, 1, { vehicle: true, widthMm: 50.8, lengthMm: 152.4, models: [{ x: 0, y: 0 }] });
  assert.ok(E.legIssues(game([tank]), tank, 0, [10, 10, 0], [10, 10, 90], near).some((i) => i.check === "cross_solid"));
  assert.deepEqual(E.legIssues(game([tank]), tank, 0, [10, 10, 0], [10, 10, 90], far), []);
});
test("a base sliding along a wall face is not crossing it", () => {
  const ctx = E.terrainContext([], [{ kind: "solid", polygon: sq(10, 0, 11, 20) }]);
  const tank = inf(1, "p1", 9, 2, 1, { vehicle: true, baseSize: 50.8, models: [{ x: 0, y: 0 }] }); // radius 1: its edge on x = 10
  assert.deepEqual(E.legIssues(game([tank]), tank, 0, [9, 2, 0], [9, 18, 0], ctx), []);
});
test("slain enemy models and units off the table are not in the way", () => {
  const me = inf(1, "p1", 5, 10, 1, { baseSize: 25.4 });
  const dead = inf(2, "p2", 10, 10, 1, { baseSize: 25.4, models: [{ x: 0, y: 0, slain: true }] }), away = inf(3, "p2", 10, 10, 1, { locationState: "reserves" });
  const s = game([me, dead, away]);
  assert.deepEqual(E.legIssues(s, me, 0, [5, 10, 0], [15, 10, 0], E.terrainContext([])), []);
  assert.equal(E.legLegal(s, me, 0, [5, 10, 0], [15, 10, 0], E.terrainContext([])), true);
});
test("the inset is 0.05 on every side: a hull's nose into a wall by 0.1 is flagged, touching is not", () => {
  const ctx = E.terrainContext([], [{ kind: "solid", polygon: sq(5, 20, 9, 21) }]);
  const tank = inf(1, "p1", 7, 10, 1, { vehicle: true, widthMm: 50.8, lengthMm: 152.4, models: [{ x: 0, y: 0 }] }); // 2 wide, 6 long
  const s = game([tank]);
  assert.deepEqual(E.legIssues(s, tank, 0, [7, 10, 0], [7, 17, 0], ctx), [], "nose exactly on the wall");
  assert.ok(E.legIssues(s, tank, 0, [7, 10, 0], [7, 17.1, 0], ctx).some((i) => i.check === "cross_solid"), "nose 0.1 into it");
  assert.ok(E.legIssues(s, tank, 0, [7, 10, 0], [7, 17.1, 180], ctx).some((i) => i.check === "cross_solid"), "tail first, turning");
});
test("a vehicle turning while crossing a dense wall is flagged; turning beside it is not", () => {
  const ctx = E.terrainContext(lowAndFloor);
  const tank = inf(1, "p1", 5, 12.5, 1, { vehicle: true, keywords: ["VEHICLE"], widthMm: 25.4, lengthMm: 50.8, models: [{ x: 0, y: 0 }] });
  const s = game([tank]);
  assert.ok(E.legIssues(s, tank, 0, [5, 12.5, 0], [19, 12.5, 90], ctx).some((i) => i.check === "cross_dense"));
  assert.ok(E.legIssues(s, tank, 0, [5, 12.5, 90], [19, 12.5, 0], ctx).some((i) => i.check === "cross_dense"));
  assert.deepEqual(E.legIssues(s, tank, 0, [5, 4, 0], [19, 4, 90], ctx), []);
});
