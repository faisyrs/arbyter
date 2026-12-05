// The route finder: a grid over position and facing, searched for the shortest route of a model's centre, then
// straightened into legs the engine's own sweep check passes.
import { test } from "node:test";
import assert from "node:assert/strict";
import * as E from "../js/engine.js";

const unit = (id, side, x, y, extra = {}) => ({
  id, name: "Crew" + id, side, x, y, angle: 0, move: 6, bonus: 0, footprint: { kind: "base", w: 32, l: 32 }, locationState: "deployed",
  models: [{ mid: 1, x: 0, y: 0 }], ...extra,
});
// A 32 mm model whose keywords don't let it cross solid terrain.
const walker = (x, y, extra = {}) => unit(1, "p1", x, y, { keywords: ["VEHICLE", "WALKER"], vehicle: true, ...extra });
// A 4″ x 2.8″ hull: 4″ across x and 2.8″ along y at heading 0.
const hull = (x, y) => unit(1, "p1", x, y, { keywords: ["VEHICLE"], vehicle: true, footprint: { kind: "hull", w: 101.6, l: 71.12 } });
const game = (units) => {
  const s = E.upgradeState({ version: 2, board: { width: 44, height: 60 }, setup: { players: { p1: { role: "attacker" }, p2: { role: "defender" } } }, units });
  s.turn = { round: 2, active: "p1", first: "p1", phase: "movement", started: true };
  for (const u of s.units) E.resetOrigin(u);
  return s;
};
const sq = (x0, y0, x1, y1) => [[x0, y0], [x1, y0], [x1, y1], [x0, y1], [x0, y0]];
const solid = (...boxes) => E.terrainContext(boxes.map((b, i) => ({ feature_id: "w" + i, feature_type: "solid", geometry: { type: "Polygon", coordinates: [sq(...b)] } })));
const round2 = (n) => Math.round(n * 100) / 100;
const centreLength = (r) => r.reduce((s, p, i) => (i ? s + Math.hypot(p[0] - r[i - 1][0], p[1] - r[i - 1][1]) : 0), 0);
const turnFrom = (a, b) => Math.abs(((((a - b) % 360) + 540) % 360) - 180);
const legal = (s, u, route, ctx, lifted) => route.slice(1).every((p, i) => E.legLegal(s, u, 0, route[i], p, ctx, lifted));

test("a round base goes around a solid wall", () => {
  const ctx = solid([17, 24.5, 23, 25.5]), s = game([walker(20, 20)]), u = s.units[0];
  const r = E.findRoute(s, u, 0, [20, 30, 0], ctx);
  assert.ok(r.route, r.reason);
  assert.deepEqual(r.route[0], [20, 20, 0], "starts where the model stands");
  assert.deepEqual(r.route[r.route.length - 1], [20, 30, 0], "ends at the goal");
  assert.ok(legal(s, u, r.route, ctx), "every leg passes the sweep check");
  assert.ok(r.cost > 10 && r.cost <= 14, `cost ${r.cost}`);
  assert.equal(round2(r.cost), round2(centreLength(r.route)));
});

test("a long hull turns to get through a gap", () => {
  // Walls from both board edges leave a 3.4″ gap from x 20 to 23.4; the hull is 4″ across, 2.8″ deep.
  const ctx = solid([0, 29.5, 20, 30.5], [23.4, 29.5, 44, 30.5]), s = game([hull(21.7, 25)]), u = s.units[0];
  const t = Date.now(), r = E.findRoute(s, u, 0, [21.7, 35, 0], ctx), ms = Date.now() - t;
  assert.ok(r.route, r.reason);
  assert.ok(legal(s, u, r.route, ctx), "every leg passes the sweep check");
  assert.ok(r.route.some((p) => turnFrom(p[2], 0) >= 60), JSON.stringify(r.route));
  assert.equal(round2(r.cost), round2(centreLength(r.route)), "turning is free: the cost is the centre's length");
  assert.ok(ms < 1000, `took ${ms} ms`);
});

test("a gap too narrow has a reason", () => {
  const ctx = solid([0, 29.5, 20, 30.5], [22.5, 29.5, 44, 30.5]), s = game([hull(21.7, 25)]);
  const r = E.findRoute(s, s.units[0], 0, [21.7, 35, 0], ctx);
  assert.equal(r.route, null);
  assert.match(r.reason, /gap .* is 2\.\d″; the hull needs 2\.8″ at its narrowest/);
});

test("a route longer than the allowance says how long the way round is", () => {
  const ctx = solid([16, 22, 24, 23]), s = game([walker(20, 20)]);
  const r = E.findRoute(s, s.units[0], 0, [20, 25, 0], ctx, { maxCost: 6 });
  assert.equal(r.route, null);
  assert.match(r.reason, /the way round is \d+(\.\d)?″, over the 6″ allowance/);
  assert.ok(Number(r.reason.match(/is ([\d.]+)″/)[1]) >= 9, r.reason);
});

test("friendly models are not obstacles, enemy bases are", () => {
  const ctx = E.terrainContext([]);
  const friend = game([walker(10, 10), unit(2, "p1", 10, 15)]);
  assert.equal(round2(E.findRoute(friend, friend.units[0], 0, [10, 20, 0], ctx).cost), 10);
  const foe = game([walker(10, 10), unit(2, "p2", 10, 15)]), r = E.findRoute(foe, foe.units[0], 0, [10, 20, 0], ctx);
  assert.ok(r.route && r.cost > 10, JSON.stringify(r));
  assert.ok(legal(foe, foe.units[0], r.route, ctx));
});

test("a unit that may cross solid terrain is not blocked by it", () => {
  const ctx = solid([17, 24.5, 23, 25.5]), s = game([walker(20, 20)]);
  const r = E.findRoute(s, s.units[0], 0, [20, 30, 0], ctx, { lifted: new Set(["cross_solid"]) });
  assert.equal(round2(r.cost), 10);
  assert.deepEqual(r.route, [[20, 20, 0], [20, 30, 0]]);
});

test("the reach map gives a cost for every pose in constant time, and routes to any of them", () => {
  const ctx = solid([17, 24.5, 23, 25.5]), s = game([walker(20, 20)]), u = s.units[0];
  const m = E.reachMap(s, u, 0, ctx, { maxCost: 8 });
  assert.equal(m.step, E.PATH_STEP);
  assert.equal(m.facings, 1, "a round base needs one facing");
  assert.equal(m.complete, true);
  assert.equal(m.costAt(20, 20, 0), 0);
  assert.equal(m.costAt(20, 30, 0), Infinity, "behind the wall, beyond the allowance");
  assert.ok(Math.abs(m.costAt(20, 23.5, 0) - 3.5) < 1e-6, "just short of the wall");
  assert.equal(m.costAt(20, 24, 0), Infinity, "the base would touch the wall");
  assert.equal(m.costAt(20, 25, 0), Infinity, "inside the wall");
  const r = m.routeTo(24, 22, 0);
  assert.ok(r && legal(s, u, r, ctx));
  const h = game([hull(21.7, 25)]), hm = E.reachMap(h, h.units[0], 0, E.terrainContext([]), { maxCost: 6 });
  assert.equal(hm.facings, E.PATH_FACINGS);
  assert.equal(hm.costAt(21.7, 25, 90), 0, "turning in place is free");
  assert.equal(E.reachMap(h, h.units[0], 0, E.terrainContext([]), { deadline: Date.now() - 1 }).complete, false, "out of time");
});

test("a vehicle goes around a dense piece's walls", () => {
  const poly = (id, type, ring, extra = {}) => ({ feature_id: id, feature_type: type, geometry: { type: "Polygon", coordinates: [ring] }, ...extra });
  const ctx = E.terrainContext([poly("p", "dense", sq(16, 23, 24, 27), { catalogue_id: "piece-t" }), poly("p/floor-0", "piece_floor", sq(16, 23, 24, 25), { parent_feature_id: "p" })]);
  const s = game([hull(20, 20)]), u = s.units[0], r = E.findRoute(s, u, 0, [20, 31, 0], ctx);
  assert.ok(r.route, r.reason);
  assert.ok(legal(s, u, r.route, ctx), "every leg passes the sweep check");
  assert.ok(r.cost > 11, `cost ${r.cost}`);
  const m = E.reachMap(s, u, 0, ctx, { maxCost: 12 });
  assert.ok(Math.abs(m.costAt(20, 23.5, 0) - 3.5) < 1e-6, "onto the floor, open from the near side");
  assert.equal(m.costAt(20, 24.5, 0), Infinity, "into the wall behind it");
});

test("a model off its unit's centre, in a unit turned 30 degrees, routes from where it stands", () => {
  const ctx = solid([17, 24.5, 23, 25.5]);
  const s = game([walker(20, 20, { angle: 30, footprint: { kind: "hull", w: 50.8, l: 76.2 }, models: [{ mid: 1, x: -1, y: 0 }, { mid: 2, x: 2, y: 0.5 }] })]), u = s.units[0];
  const c = E.modelCenter(u, u.models[1]), m = E.reachMap(s, u, 1, ctx, { maxCost: 14 });
  assert.equal(m.costAt(c.x, c.y, 30), 0);
  const r = m.routeTo(c.x, 30, 30);
  assert.ok(r, "a route round the wall");
  assert.deepEqual(r[0], [c.x, c.y, 30]);
  assert.ok(r.slice(1).every((p, i) => E.legLegal(s, u, 1, r[i], p, ctx)));
});

test("a full-length move off an axis is within reach though its grid cost is over the allowance", () => {
  const ctx = E.terrainContext([]), s = game([walker(20, 20)]), u = s.units[0], a = (22.5 * Math.PI) / 180;
  const gx = 20 + 6 * Math.cos(a), gy = 20 + 6 * Math.sin(a), m = E.reachMap(s, u, 0, ctx, { maxCost: 6 });
  const c = m.costAt(gx, gy, 0);
  assert.ok(c > 6, `grid cost ${c}`);
  assert.equal(E.withinReach(c, 6), true);
  assert.equal(E.withinReach(c, 5), false);
  const r = E.findRoute(s, u, 0, [gx, gy, 0], ctx, { maxCost: 6 });
  assert.ok(r.route && r.cost <= 6, JSON.stringify(r));
});

test("a reach map cut short and carried on from its snapshot is the map made in one go", () => {
  const s = game([hull(22, 30)]), ctx = solid([18, 24, 26, 25], [27, 26, 28, 34]);
  const whole = E.reachMap(s, s.units[0], 0, ctx, { maxCost: 8 });
  let snap = null, map, pieces = 0;
  do {
    // A deadline already past stops the search at its first look at the clock.
    map = E.reachMap(s, s.units[0], 0, ctx, { maxCost: 8, deadline: Date.now() - 1, resume: snap });
    snap = map.snapshot();
    pieces++;
  } while (!map.complete && pieces < 500);
  assert.ok(pieces > 2, `${pieces} pieces`);
  assert.equal(map.complete, true);
  assert.deepEqual([...map.cost], [...whole.cost]);
  assert.deepEqual(map.routeTo(25, 22, 90), whole.routeTo(25, 22, 90));
  const rebuilt = E.restoreReachMap(s, s.units[0], 0, ctx, {}, snap);
  assert.deepEqual([...rebuilt.cost], [...whole.cost]);
});
