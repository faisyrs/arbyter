import { test } from "node:test";
import assert from "node:assert/strict";
import * as E from "../js/engine.js";

const inf = (id, side, x, y, n = 5, extra = {}) => ({
  id, name: "U" + id, side, x, y, angle: 0, move: 6, bonus: 0, footprint: { kind: "base", w: 32, l: 32 }, locationState: "deployed",
  models: Array.from({ length: n }, (_, i) => ({ x: i * 1.4, y: 0 })), ...extra,
});
const game = (units, extra = {}) => E.upgradeState({ version: 2, board: { width: 44, height: 60 }, setup: { players: { p1: { role: "attacker" }, p2: { role: "defender" } } }, units, ...extra });
const sq = (x0, y0, x1, y1) => [[x0, y0], [x1, y0], [x1, y1], [x0, y1], [x0, y0]];
const poly = (id, type, ring, extra = {}) => ({ feature_id: id, feature_type: type, geometry: { type: "Polygon", coordinates: [ring] },
  ...(type === "dense" || type === "light" ? { catalogue_id: "piece-t" } : {}), ...extra });
const lowAndFloor = [poly("p", "dense", sq(10, 10, 14, 14)), poly("p/floor-0", "piece_floor", sq(10, 10, 14, 12), { parent_feature_id: "p" }),
  poly("p/low-0", "piece_low", sq(10, 13, 14, 14), { parent_feature_id: "p" }), poly("l", "light", sq(20, 20, 22, 22))];

test("a leg through an enemy base is flagged; touching or passing beside it is not", () => {
  const me = inf(1, "p1", 5, 10, 1, { footprint: { kind: "base", w: 25.4, l: 25.4 } }), foe = inf(2, "p2", 10, 10, 1, { footprint: { kind: "base", w: 25.4, l: 25.4 } });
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
  const tank = inf(1, "p1", 10, 10, 1, { vehicle: true, footprint: { kind: "hull", w: 50.8, l: 152.4 }, models: [{ x: 0, y: 0 }] });
  assert.ok(E.legIssues(game([tank]), tank, 0, [10, 10, 0], [10, 10, 90], near).some((i) => i.check === "cross_solid"));
  assert.deepEqual(E.legIssues(game([tank]), tank, 0, [10, 10, 0], [10, 10, 90], far), []);
});
test("a base sliding along a wall face is not crossing it", () => {
  const ctx = E.terrainContext([], [{ kind: "solid", polygon: sq(10, 0, 11, 20) }]);
  const tank = inf(1, "p1", 9, 2, 1, { vehicle: true, footprint: { kind: "base", w: 50.8, l: 50.8 }, models: [{ x: 0, y: 0 }] }); // radius 1: its edge on x = 10
  assert.deepEqual(E.legIssues(game([tank]), tank, 0, [9, 2, 0], [9, 18, 0], ctx), []);
});
test("slain enemy models and units off the table are not in the way", () => {
  const me = inf(1, "p1", 5, 10, 1, { footprint: { kind: "base", w: 25.4, l: 25.4 } });
  const dead = inf(2, "p2", 10, 10, 1, { footprint: { kind: "base", w: 25.4, l: 25.4 }, models: [{ x: 0, y: 0, slain: true }] }), away = inf(3, "p2", 10, 10, 1, { locationState: "reserves" });
  const s = game([me, dead, away]);
  assert.deepEqual(E.legIssues(s, me, 0, [5, 10, 0], [15, 10, 0], E.terrainContext([])), []);
  assert.equal(E.legLegal(s, me, 0, [5, 10, 0], [15, 10, 0], E.terrainContext([])), true);
});
test("the inset is 0.05 on every side: a hull's nose into a wall by 0.1 is flagged, touching is not", () => {
  const ctx = E.terrainContext([], [{ kind: "solid", polygon: sq(5, 20, 9, 21) }]);
  const tank = inf(1, "p1", 7, 10, 1, { vehicle: true, footprint: { kind: "hull", w: 50.8, l: 152.4 }, models: [{ x: 0, y: 0 }] }); // 2 wide, 6 long
  const s = game([tank]);
  assert.deepEqual(E.legIssues(s, tank, 0, [7, 10, 0], [7, 17, 0], ctx), [], "nose exactly on the wall");
  assert.ok(E.legIssues(s, tank, 0, [7, 10, 0], [7, 17.1, 0], ctx).some((i) => i.check === "cross_solid"), "nose 0.1 into it");
  assert.ok(E.legIssues(s, tank, 0, [7, 10, 0], [7, 17.1, 180], ctx).some((i) => i.check === "cross_solid"), "tail first, turning");
});
test("a vehicle turning while crossing a dense wall is flagged; turning beside it is not", () => {
  const ctx = E.terrainContext(lowAndFloor);
  const tank = inf(1, "p1", 5, 12.5, 1, { vehicle: true, keywords: ["VEHICLE"], footprint: { kind: "hull", w: 25.4, l: 50.8 }, models: [{ x: 0, y: 0 }] });
  const s = game([tank]);
  assert.ok(E.legIssues(s, tank, 0, [5, 12.5, 0], [19, 12.5, 90], ctx).some((i) => i.check === "cross_dense"));
  assert.ok(E.legIssues(s, tank, 0, [5, 12.5, 90], [19, 12.5, 0], ctx).some((i) => i.check === "cross_dense"));
  assert.deepEqual(E.legIssues(s, tank, 0, [5, 4, 0], [19, 4, 90], ctx), []);
});

const xy = (r) => r.map(([x, y]) => [x, y]);
test("a drag with nothing in the way tidies to one straight leg", () => {
  const me = inf(1, "p1", 5, 10, 1); const s = game([me]); E.resetOrigin(me);
  me.x = 11; E.extendRoutes(me, [[[6, 10.5, 0], [8, 11, 0], [11, 10, 0]]]);
  E.tidyRoutes(s, me, E.terrainContext([]));
  assert.deepEqual(xy(me.routes[0]), [[5, 10], [11, 10]]);
  assert.equal(me.moveCost, 6);
});
test("a route around an enemy keeps the corner it needs and costs what was drawn", () => {
  const me = inf(1, "p1", 5, 10, 1, { footprint: { kind: "base", w: 25.4, l: 25.4 } }), foe = inf(2, "p2", 10, 10, 1, { footprint: { kind: "base", w: 50.8, l: 50.8 } });
  const s = game([me, foe]); E.resetOrigin(me); me.x = 15;
  E.extendRoutes(me, [[[10, 13, 0], [15, 10, 0]]]);
  E.tidyRoutes(s, me, E.terrainContext([]));
  assert.equal(me.routes[0].length, 3, "start, corner, end");
  assert.equal(me.moveCost, E.round2(2 * Math.hypot(5, 3)));
  assert.equal(E.moveCost(s, me, E.terrainContext([])).models[0].used, "route");
});
test("dragging again extends the route, and drawing back removes corners", () => {
  const me = inf(1, "p1", 5, 10, 1, { footprint: { kind: "base", w: 25.4, l: 25.4 } }), foe = inf(2, "p2", 10, 10, 1, { footprint: { kind: "base", w: 50.8, l: 50.8 } });
  const s = game([me, foe]), ctx = E.terrainContext([]); E.resetOrigin(me);
  me.x = 10; me.y = 13; E.extendRoutes(me, [[[10, 13, 0]]]); E.tidyRoutes(s, me, ctx);
  const saved = JSON.parse(JSON.stringify(me)); // a save and reload in between
  saved.x = 5; saved.y = 12; E.extendRoutes(saved, [[[5, 12, 0]]]); E.tidyRoutes(s, saved, ctx);
  assert.deepEqual(xy(saved.routes[0]), [[5, 10], [5, 12]]);
});
test("routes with the wrong number of models measure straight", () => {
  const me = inf(1, "p1", 5, 10, 2); E.resetOrigin(me); me.routes = [[[5, 10, 0], [6, 10, 0]]];
  assert.equal(E.routesOf(me).length, 2);
  assert.deepEqual(xy(E.routesOf(me)[1]), [[6.4, 10], [6.4, 10]]);
});
test("model mode: models that did not move keep their routes", () => {
  const me = inf(1, "p1", 5, 10, 2); const s = game([me]); E.resetOrigin(me);
  me.models[0].x += 3; E.extendRoutes(me, [[[8, 10, 0]], []]);
  E.tidyRoutes(s, me, E.terrainContext([]));
  assert.deepEqual(xy(me.routes[0]), [[5, 10], [8, 10]]);
  assert.deepEqual(xy(me.routes[1]), [[6.4, 10], [6.4, 10]]);
  assert.equal(me.moveCost, 3);
});
const visitGame = () => {
  const s = game([inf(1, "p1", 10, 10, 1, { footprint: { kind: "base", w: 25.4, l: 25.4 } }), inf(2, "p2", 30, 40, 1)]);
  s.turn = { ...s.turn, round: 1, active: "p1", first: "p1", phase: "movement", started: true };
  E.resetOrigin(s.units[0]); E.resetOrigin(s.units[1]);
  return s;
};
test("a correction visit keeps routes and their cost", () => {
  let s = visitGame(); const u = s.units[0];
  u.x = 16; E.extendRoutes(u, [[[13, 10, 0], [16, 10, 0]]]); E.tidyRoutes(s, u, E.terrainContext([]));
  const routes = structuredClone(u.routes), cost = u.moveCost;
  assert.equal(cost, 6);
  s = E.apply(s, { type: "phase", visit: true, round: 1, active: "p1", to: "command" }).state;
  assert.equal(s.units[0].routes, undefined, "a visit starts a fresh move");
  s = E.apply(s, { type: "phase", return: true }).state;
  assert.deepEqual(s.units[0].routes, routes);
  assert.equal(s.units[0].moveCost, cost);
});
test("a correction visit shifts routes by however far the unit was nudged", () => {
  let s = visitGame(); const u = s.units[0];
  u.x = 16; E.extendRoutes(u, [[[16, 10, 0]]]); E.tidyRoutes(s, u, E.terrainContext([]));
  s = E.apply(s, { type: "phase", visit: true, round: 1, active: "p1", to: "command" }).state;
  s.units[0].x += 0.5;
  s = E.apply(s, { type: "phase", return: true }).state;
  assert.deepEqual(xy(s.units[0].routes[0]), [[10.5, 10], [16.5, 10]]);
});
test("resetOrigin clears routes, cost, kind and ticks", () => {
  const me = inf(1, "p1", 5, 10, 1); Object.assign(me, { routes: [[[5, 10, 0]]], moveCost: 3, moveKind: "advance", moveTicks: ["x"] });
  E.resetOrigin(me);
  for (const k of ["routes", "moveCost", "moveKind", "moveTicks"]) assert.equal(me[k], undefined, k);
});
test("recordMoves logs the route's cost as the distance", () => {
  const me = inf(1, "p1", 5, 10, 1, { footprint: { kind: "base", w: 25.4, l: 25.4 } }), foe = inf(2, "p2", 10, 10, 1, { footprint: { kind: "base", w: 50.8, l: 50.8 } });
  const s = game([me, foe]); s.turn = { round: 1, active: "p1", first: "p1", phase: "movement", started: true };
  E.resetOrigin(me); me.x = 15; E.extendRoutes(me, [[[10, 13, 0], [15, 10, 0]]]); E.tidyRoutes(s, me, E.terrainContext([]));
  E.recordMoves(s);
  assert.equal(s.log.findLast((e) => e.kind === "move").distance, E.round2(2 * Math.hypot(5, 3)));
});
test("a routed move's moved event gives the route's cost, the distance its log entry gives", () => {
  const me = inf(1, "p1", 5, 10, 1, { footprint: { kind: "base", w: 25.4, l: 25.4 } }), foe = inf(2, "p2", 10, 10, 1, { footprint: { kind: "base", w: 50.8, l: 50.8 } });
  const s = game([me, foe]); s.turn = { round: 1, active: "p1", first: "p1", phase: "movement", started: true };
  E.resetOrigin(me); const prev = structuredClone(s);
  me.x = 15; E.extendRoutes(me, [[[10, 13, 0], [15, 10, 0]]]); E.tidyRoutes(s, me, E.terrainContext([]));
  E.recordMoves(s);
  const moved = E.describeChanges(prev, s).find((c) => c.type === "moved"), logged = s.log.findLast((e) => e.kind === "move").distance;
  assert.equal(moved.distance, logged);
  assert.equal(moved.distance, E.round2(2 * Math.hypot(5, 3)), "the route round the enemy, not the straight 10");
  me.routes = null; // no route: the straight distance
  assert.equal(E.describeChanges(prev, s).find((c) => c.type === "moved").distance, 10);
});
// A drag's release tidies every model's route at once; this guards against tidying growing much slower than it is
// (about 110 ms on a development machine). The median of five runs, each on fresh routes (tidying changes them), keeps a slow moment on a
// busy machine from failing it, while a real slowdown still moves the median past the bound.
test("tidying 20 models of 200 raw points each takes under 250 ms (median of five)", () => {
  const run = () => {
    const me = inf(1, "p1", 5, 10, 20, { footprint: { kind: "base", w: 25.4, l: 25.4 } });
    me.models = Array.from({ length: 20 }, (_, i) => ({ x: (i % 5) * 1.4, y: Math.floor(i / 5) * 1.4 }));
    const foes = [inf(2, "p2", 20, 12, 1, { footprint: { kind: "base", w: 50.8, l: 50.8 } }), inf(3, "p2", 28, 8, 1, { footprint: { kind: "base", w: 50.8, l: 50.8 } }), inf(4, "p2", 36, 14, 1, { footprint: { kind: "base", w: 50.8, l: 50.8 } })];
    const s = game([me, ...foes]), ctx = E.terrainContext([]); E.resetOrigin(me);
    me.x += 40;
    const paths = me.models.map((_, k) => Array.from({ length: 200 }, (_, i) => [5 + (k % 5) * 1.4 + (i + 1) * 0.2, 10 + Math.floor(k / 5) * 1.4 + 6 * Math.sin(i / 12), 0]));
    E.extendRoutes(me, paths);
    const t0 = performance.now(); E.tidyRoutes(s, me, ctx); const ms = performance.now() - t0;
    assert.ok(me.routes.every((r) => r.length >= 2 && r.length < 200));
    return ms;
  };
  const times = Array.from({ length: 5 }, run).sort((a, b) => a - b);
  assert.ok(times[2] < 250, `median ${times[2].toFixed(0)} ms (runs: ${times.map((t) => t.toFixed(0)).join(", ")})`);
});
const foeGame = () => {
  const me = inf(1, "p1", 5, 10, 1, { footprint: { kind: "base", w: 25.4, l: 25.4 } }), foe = inf(2, "p2", 10, 10, 1, { footprint: { kind: "base", w: 50.8, l: 50.8 } });
  const s = game([me, foe]); s.turn = { round: 1, active: "p1", first: "p1", phase: "movement", started: true };
  E.resetOrigin(me); return { s, me };
};
test("a first drag seeds the route from the origin only, never the destination as a mid-route vertex", () => {
  const { s, me } = foeGame(); me.x = 15;
  E.extendRoutes(me, [[[10, 13, 0], [15, 10, 0]]]);
  assert.deepEqual(xy(me.routes[0]), [[5, 10], [10, 13], [15, 10]]);
  E.tidyRoutes(s, me, E.terrainContext([]));
  assert.equal(me.moveCost, E.round2(2 * Math.hypot(5, 3)));
});
test("a first drag that ends short of its last drawn point still ends the route at the model", () => {
  const { me } = foeGame(); me.x = 15;
  E.extendRoutes(me, [[[10, 13, 0]]]);
  assert.deepEqual(xy(me.routes[0]), [[5, 10], [10, 13], [15, 10]]);
});
test("a route cost is not logged once the unit has moved some other way", () => {
  const { s, me } = foeGame(); me.x = 15;
  E.extendRoutes(me, [[[10, 13, 0], [15, 10, 0]]]); E.tidyRoutes(s, me, E.terrainContext([]));
  me.x = 5; E.recordMoves(s);
  assert.equal(s.log.filter((e) => e.kind === "move").length, 0);
  me.x = 15; me.y = 11; E.recordMoves(s);
  assert.equal(s.log.findLast((e) => e.kind === "move").distance, E.round2(Math.hypot(10, 1)));
});
test("a correction visit keeps the move type override and ticked reminders", () => {
  let s = visitGame(); const u = s.units[0];
  u.x = 16; E.extendRoutes(u, [[[16, 10, 0]]]); E.tidyRoutes(s, u, E.terrainContext([])); u.moveKind = "advance"; u.moveTicks = ["Rule A"];
  s = E.apply(s, { type: "phase", visit: true, round: 1, active: "p1", to: "command" }).state;
  assert.equal(s.units[0].moveKind, undefined);
  s = E.apply(s, { type: "phase", return: true }).state;
  assert.equal(s.units[0].moveKind, "advance");
  assert.deepEqual(s.units[0].moveTicks, ["Rule A"]);
});
test("visiting back to a phase whose move was made shows its routes, for display only", () => {
  const { s: s0, me } = foeGame(); let s = s0; me.x = 15;
  E.extendRoutes(me, [[[10, 13, 0], [15, 10, 0]]]); E.tidyRoutes(s, me, E.terrainContext([]));
  const routes = structuredClone(me.routes), cost = me.moveCost;
  s = E.apply(s, { type: "phase", to: "next" }).state;
  assert.equal(s.units[0].routes, undefined, "the new phase starts fresh");
  s = E.apply(s, { type: "phase", visit: true, round: 1, active: "p1", to: "movement" }).state;
  assert.deepEqual(s.units[0].priorRoutes, routes);
  assert.equal(s.units[0].routes, undefined, "the visit's own move starts fresh");
  assert.equal(s.units[0].moveCost, undefined);
  s = E.apply(s, { type: "phase", return: true }).state;
  assert.equal(s.units[0].routes, undefined, "back in the later phase, nothing is carried over");
  assert.equal(s.units[0].priorRoutes, undefined);
});
test("a nudge in a visit costs the nudge, not the move already made", () => {
  const { s: s0, me } = foeGame(); let s = s0; me.x = 15;
  E.extendRoutes(me, [[[10, 13, 0], [15, 10, 0]]]); E.tidyRoutes(s, me, E.terrainContext([]));
  s = E.apply(s, { type: "phase", to: "next" }).state;
  s = E.apply(s, { type: "phase", visit: true, round: 1, active: "p1", to: "movement" }).state;
  const u = s.units[0]; u.x += 1;
  E.extendRoutes(u, [[[u.x, u.y, 0]]]); E.tidyRoutes(s, u, E.terrainContext([]));
  assert.equal(u.moveCost, 1);
  E.recordMoves(s);
  assert.equal(s.log.findLast((e) => e.kind === "move" && e.correction).distance, 1);
});

test("move type follows the game state, and an override wins", () => {
  const u = inf(1, "p1", 20, 20, 1, { footprint: { kind: "base", w: 25.4, l: 25.4 } }), foe = inf(2, "p2", 20, 30, 1, { footprint: { kind: "base", w: 25.4, l: 25.4 } });
  const s = game([u, foe]);
  s.turn.phase = "movement";
  E.resetOrigin(u);
  assert.equal(E.moveType(s, u), "move");
  E.addEffect(s, u, { label: "Advanced", expires: "end_of_turn" });
  assert.equal(E.moveType(s, u), "advance");
  E.removeEffect(s, u, "Advanced");
  u.origin.models = [{ x: 20, y: 28.5 }]; // started 1" from the enemy's edge
  assert.equal(E.moveType(s, u), "fall_back");
  s.turn.phase = "charge";
  assert.equal(E.moveType(s, u), "move");
  E.addEffect(s, u, { label: "Charged", expires: "end_of_turn" });
  assert.equal(E.moveType(s, u), "charge");
  u.moveKind = "surge";
  assert.equal(E.moveType(s, u), "surge");
  assert.ok(E.MOVE_KINDS.includes("surge"));
});
test("the full check lists each problem once, with its leg and model", () => {
  const u = inf(1, "p1", 10, 10, 1, { footprint: { kind: "base", w: 25.4, l: 25.4 }, move: 30 }), a = inf(2, "p2", 14.5, 11, 1, { footprint: { kind: "base", w: 25.4, l: 25.4 } }), b = inf(3, "p2", 19, 13, 1, { footprint: { kind: "base", w: 25.4, l: 25.4 } });
  const s = game([u, a, b]), ctx = E.terrainContext([]);
  s.turn.phase = "movement";
  E.resetOrigin(u);
  u.x = 19; u.y = 12; // ends touching enemy b
  u.routes = [[[10, 10, 0], [12, 10, 0], [19, 12, 0]]]; // the second leg runs through enemy a
  const c = E.moveCheck(s, u, ctx);
  const pass = c.issues.filter((i) => i.check === "pass_models");
  assert.equal(pass.length, 1);
  assert.equal(pass[0].leg, 1);
  assert.equal(pass[0].model, 0);
  assert.equal(pass[0].text, "passes through U2 (model 1, leg 2)");
  assert.equal(c.issues.filter((i) => i.check === "end_engaged").length, 1);
  assert.equal(c.kind, "move");
  s.turn.phase = "charge"; u.moveKind = "charge";
  assert.equal(E.moveCheck(s, u, ctx).issues.some((i) => i.check === "end_engaged"), false);
  const over = inf(4, "p1", 30, 30, 1, { move: 3 });
  over.origin = { x: 30, y: 30, angle: 0, models: [{ x: 30, y: 30 }] }; over.x = 36;
  const g = E.moveCheck(game([over]), over, ctx);
  assert.ok(g.issues.some((i) => i.check === "allowance" && i.text === "6″ is over the 3″ allowance"), JSON.stringify(g.issues));
  assert.equal(g.left, -3);
});
test("a rule that lets the unit move through models on a charge lifts that check for charges only", () => {
  const r = E.tagRule({ name: "Barge", summary: "When this unit makes a charge move it can move through models." });
  assert.deepEqual(r.lifts, ["pass_models:charge"]);
  assert.equal(E.moveLifts([r], "charge").lifted.has("pass_models"), true);
  assert.equal(E.moveLifts([r], "move").lifted.has("pass_models"), false);
});
test("a lift with a condition the engine can't check is a reminder until ticked", () => {
  const r = E.tagRule({ name: "Sneak", summary: "If this unit is within range of an objective, it can move through models." });
  assert.equal(E.moveLifts([r], "move").reminders.length, 1);
  assert.equal(E.moveLifts([r], "move", ["Sneak"]).lifted.has("pass_models"), true);
});
test("an ability row's explicit lifts are merged", () => {
  const sheet = { slug: "x", name: "X", keywords: [], abilities: [] };
  const rs = E.rulesForUnit({ rules: { core: [] }, abilities: { x: [["A", "unit", "Does a thing.", { lifts: ["cross_dense"] }]] } }, [sheet]);
  assert.ok(rs.find((r) => r.name === "A").lifts.includes("cross_dense"));
});

test("a rule that forbids moving through models or terrain gives no lift", () => {
  for (const t of ["This unit cannot move through enemy models.", "It can't move through terrain.", "This unit may not move through walls.", "It must not move through models.", "This unit is not able to move through enemy models.", "A unit can not move through ruins."])
    assert.deepEqual(E.tagRule({ name: "N", summary: t }).lifts, [], t);
  assert.deepEqual(E.tagRule({ name: "P", summary: "This unit can move through enemy models." }).lifts, ["pass_models"]);
});
test("a unit ending within 2 inches of an enemy is flagged for move, advance and fall back, not charge, and a rule can lift it", () => {
  const u = inf(1, "p1", 10, 10, 1, { footprint: { kind: "base", w: 25.4, l: 25.4 }, move: 30 }), foe = inf(2, "p2", 10, 11, 1, { footprint: { kind: "base", w: 25.4, l: 25.4 } });
  const s = game([u, foe]), ctx = E.terrainContext([]);
  E.resetOrigin(u);
  const has = (kind, rules) => { u.moveKind = kind; return E.moveCheck(s, u, ctx, { rules }).issues.some((i) => i.check === "end_engaged"); };
  for (const k of ["move", "advance", "fall_back"]) assert.equal(has(k), true, k);
  assert.equal(has("charge"), false);
  const lift = E.tagRule({ name: "Stay", summary: "Explicit.", lifts: ["end_engaged"] });
  assert.equal(has("advance", [lift]), false);
});

test("a straight drag through an enemy tidies to one leg with one pass-through problem", () => {
  const me = inf(1, "p1", 5, 10, 1, { footprint: { kind: "base", w: 25.4, l: 25.4 }, move: 20 }), foe = inf(2, "p2", 12, 10, 1, { footprint: { kind: "base", w: 25.4, l: 25.4 } });
  const s = game([me, foe]), ctx = E.terrainContext([]);
  const raw = Array.from({ length: 21 }, (_, i) => [5 + i * 0.7, 10, 0]); // 5 -> 19 through the enemy at 12
  const tidy = E.tidyPath(s, me, 0, raw, ctx);
  assert.equal(tidy.length, 2, "one leg: every corner kept would have its own problem anyway");
  E.resetOrigin(me); me.x = 19; me.routes = [raw];
  E.tidyRoutes(s, me, ctx);
  const chk = E.moveCheck(s, me, ctx);
  assert.equal(chk.legs, 1);
  assert.deepEqual(chk.issues.filter((i) => i.check === "pass_models").map((i) => i.against), ["U2"]);
});
test("a corner that keeps a route off a second enemy stays when the first is passed through anyway", () => {
  // Through U2 at (12,10) is drawn; the path then bends round U3 at (19,10) instead of through it.
  const me = inf(1, "p1", 5, 10, 1, { footprint: { kind: "base", w: 25.4, l: 25.4 }, move: 30 }), a = inf(2, "p2", 12, 10, 1, { footprint: { kind: "base", w: 25.4, l: 25.4 } }), b = inf(3, "p2", 19, 10, 1, { footprint: { kind: "base", w: 25.4, l: 25.4 } });
  const s = game([me, a, b]), ctx = E.terrainContext([]);
  const raw = [...Array.from({ length: 16 }, (_, i) => [5 + i * 0.7, 10, 0]), [16, 13, 0], [19, 14, 0], [22, 13, 0], [24, 10, 0]];
  const tidy = E.tidyPath(s, me, 0, raw, ctx);
  assert.ok(tidy.length >= 3, "the bend round U3 keeps a corner");
  for (let k = 0; k + 1 < tidy.length; k++) assert.ok(!E.legIssues(s, me, 0, tidy[k], tidy[k + 1], ctx).some((i) => i.against === "U3"), "no leg passes through U3");
});

// A path drawn through wall A, then round wall B: the straight line from the start crosses both.
const line = (pts) => pts.slice(1).flatMap((b, i) => { const a = pts[i], n = Math.ceil(Math.hypot(b[0] - a[0], b[1] - a[1]) / 0.5); return Array.from({ length: n }, (_, k) => [a[0] + ((b[0] - a[0]) * (k + 1)) / n, a[1] + ((b[1] - a[1]) * (k + 1)) / n, 0]); });
const throughAroundB = [[5, 12, 0], ...line([[5, 12], [14, 12], [14, 23], [24, 23], [24, 12]])];
const throughA = [[5, 12, 0], ...line([[5, 12], [14, 12]])];
for (const kind of ["dense", "solid"]) {
  test(`a corner that keeps a route off a second ${kind} wall stays when the path crosses a first one anyway`, () => {
    const A = sq(8, 8, 9, 16), B = sq(16, 4, 18, 20);
    const ctx = kind === "dense" ? E.terrainContext([poly("A", "dense", A), poly("B", "dense", B)]) : E.terrainContext([], [{ kind: "solid", polygon: A }, { kind: "solid", polygon: B }]);
    const me = inf(1, "p1", 5, 12, 1, { footprint: { kind: "base", w: 25.4, l: 25.4 }, move: 40, vehicle: true, keywords: ["VEHICLE"] }); // a vehicle may cross neither kind
    const s = game([me]), check = "cross_" + kind;
    const walls = (a, b) => E.legIssues(s, me, 0, a, b, ctx).filter((i) => i.check === check).map((i) => i.against);
    assert.equal(new Set(walls([5, 12, 0], [24, 12, 0])).size, 2, "each wall crossed is its own problem");
    const tidy = E.tidyPath(s, me, 0, throughAroundB, ctx);
    assert.ok(tidy.length > 2, "the bend round B keeps its corners");
    const crossed = tidy.slice(1).flatMap((b, k) => walls(tidy[k], b));
    assert.equal(new Set(crossed).size, 1, "only wall A is crossed, as drawn");
    assert.equal(E.tidyPath(s, me, 0, throughA, ctx).length, 2, "a path through A alone is one leg");
  });
}

const routedUnit = () => {
  const me = inf(1, "p1", 5, 10, 3, { footprint: { kind: "base", w: 25.4, l: 25.4 } }), foe = inf(2, "p2", 12, 10, 1, { footprint: { kind: "base", w: 25.4, l: 25.4 } });
  const s = game([me, foe]); s.turn = { ...s.turn, round: 1, active: "p1", first: "p1", phase: "movement", started: true };
  E.resetOrigin(me); E.resetOrigin(foe);
  me.x = 20; E.extendRoutes(me, me.models.map(() => [[12, 13, 0], [20, 10, 0]]));
  E.tidyRoutes(s, me, E.terrainContext([]));
  return { s, me };
};
test("a unit that loses a model keeps the route its survivors took", () => {
  const { s, me } = routedUnit(), ctx = E.terrainContext([]);
  E.recordMoves(s);
  const before = structuredClone(me.routes), cost = me.moveCost;
  assert.ok(before[0].length > 2, "the route has a corner");
  E.removeModels(s, me, [1]);
  assert.deepEqual(me.routes, [before[0], before[2]]);
  assert.equal(me.moveCostAt.length, 2);
  assert.equal(E.currentMoveCost(me), cost, "the stored cost still applies to the survivors");
  assert.deepEqual(E.moveCheck(s, me, ctx).issues.filter((i) => i.check === "pass_models"), [], "no false pass-through");
  E.recordMoves(s);
  const entry = s.log.findLast((e) => e.kind === "move");
  assert.deepEqual(entry.paths.map((p) => p.mid), [1, 2, 3], "the lost model keeps its path");
  assert.deepEqual(entry.paths.filter((p) => p.mid !== 2).map((p) => p.pts), [before[0], before[2]].map((r) => r.map((p) => p.map(E.round2))));
  assert.equal(entry.routed, true);
});
const movePaths = (s) => s.log.findLast((e) => e.kind === "move").paths;
const centre = (u, m) => { const c = E.modelCenter(u, m); return [E.round2(c.x), E.round2(c.y)]; };
test("a move entry carries every model's path by model id, straight or routed", () => {
  const me = inf(1, "p1", 10, 10, 3, { footprint: { kind: "base", w: 25.4, l: 25.4 } });
  const s = game([me]); s.turn = { ...s.turn, round: 1, active: "p1", first: "p1", phase: "movement", started: true };
  E.resetOrigin(me); const start = me.models.map((m) => centre(me, m));
  me.x = 14; E.recordMoves(s);
  const paths = movePaths(s);
  assert.deepEqual(paths.map((p) => p.mid), [1, 2, 3]);
  assert.ok(paths.every((p) => p.pts.length === 2), "a straight move has two points");
  assert.deepEqual(paths.map((p) => p.pts[0]), start.map((c) => [...c, 0]));
  assert.deepEqual(paths.map((p) => p.pts[1]), me.models.map((m) => [...centre(me, m), 0]), "each ends at its model's centre");
  const { s: r, me: rm } = routedUnit(); E.recordMoves(r);
  const routed = r.log.findLast((e) => e.kind === "move");
  assert.equal(routed.routed, true);
  assert.deepEqual(routed.paths, rm.routes.map((pts, i) => ({ mid: rm.models[i].mid, pts: pts.map((p) => p.map(E.round2)) })));
});
test("a straight move's path turns with the unit; a model turned alone faces its own way", () => {
  const me = inf(1, "p1", 10, 10, 2, { footprint: { kind: "base", w: 25.4, l: 25.4 } });
  const s = game([me]); s.turn = { ...s.turn, round: 1, active: "p1", first: "p1", phase: "movement", started: true };
  E.resetOrigin(me); me.x = 13; me.angle = 90; me.models[1].angle = 45; E.recordMoves(s);
  const paths = movePaths(s);
  assert.deepEqual(paths.map((p) => [p.pts[0][2], p.pts[1][2]]), [[0, 90], [0, 135]]);
});
test("a model slain after moving keeps its path; a revive then two kills keeps paths on the right models", () => {
  for (const routed of [false, true]) {
    const me = inf(1, "p1", 10, 10, 5, { footprint: { kind: "base", w: 25.4, l: 25.4 } }), foe = inf(2, "p2", 18, 10, 1, { footprint: { kind: "base", w: 50.8, l: 50.8 } });
    const s = game([me, foe]); s.turn = { ...s.turn, round: 1, active: "p1", first: "p1", phase: "movement", started: true };
    E.resetOrigin(me); E.resetOrigin(foe); me.x = 25;
    if (routed) { E.extendRoutes(me, me.models.map(() => [[18, 14, 0]])); E.tidyRoutes(s, me, E.terrainContext([])); }
    E.recordMoves(s);
    const before = structuredClone(movePaths(s));
    assert.deepEqual(before.map((p) => p.mid), [1, 2, 3, 4, 5]);
    if (routed) assert.ok(before.every((p) => p.pts.length > 2), "the route has a corner");
    E.removeModelsById(s, me, [2]); E.recordMoves(s);
    E.reviveModel(s, me); E.recordMoves(s);
    E.removeModelsById(s, me, [4, 5]); E.recordMoves(s);
    const after = movePaths(s);
    assert.deepEqual([...after].sort((a, b) => a.mid - b.mid), before, routed ? "routed" : "straight");
  }
});
test("a model with its own facing heads the unit's way plus its own along its route", () => {
  const { s, me } = routedUnit(); me.models[0].angle = 30; me.routes = me.routes.map((r) => r.map((q) => [q[0], q[1], 340])); E.recordMoves(s);
  const [own, plain] = movePaths(s);
  assert.equal(s.log.findLast((e) => e.kind === "move").routed, true);
  assert.ok(own.pts.length > 2);
  assert.equal(own.pts[0][2], 340, "it starts facing as it stood at the origin");
  assert.deepEqual(own.pts.slice(1).map((q) => q[2]), own.pts.slice(1).map(() => 10), "340 + 30, within 0..360");
  assert.deepEqual(plain.pts.map((q) => q[2]), plain.pts.map(() => 340));
});
test("a path keeps the point where the move was measured again from, even when it was never recorded", () => {
  for (const routed of [false, true]) {
    const { s, me } = foeGame(); me.x = 8; E.recordMoves(s);
    me.y = 6; E.resetOrigin(me); // the measurement cleared with nothing recorded since (as the app's clear button does)
    me.x = 15;
    if (routed) { E.extendRoutes(me, [[[12, 4, 0]]]); E.tidyRoutes(s, me, E.terrainContext([])); }
    E.recordMoves(s);
    const pts = movePaths(s)[0].pts.map((p) => p.slice(0, 2));
    assert.deepEqual([pts[0], pts[1], pts[2], pts.at(-1)], [[5, 10], [8, 10], [8, 6], [15, 6]], routed ? "routed" : "straight");
  }
});
test("a nudge in a correction visit does not double the path of the move it returns to", () => {
  for (const routed of [false, true]) {
    const { s: s0, me } = foeGame(); let s = s0; me.x = 15;
    if (routed) { E.extendRoutes(me, [[[10, 13, 0], [15, 10, 0]]]); E.tidyRoutes(s, me, E.terrainContext([])); }
    E.recordMoves(s);
    const before = structuredClone(movePaths(s)[0].pts);
    s = E.apply(s, { type: "phase", visit: true, round: 1, active: "p1", to: "command" }).state;
    s.units[0].x += 0.5;
    s = E.apply(s, { type: "phase", return: true }).state;
    E.recordMoves(s);
    const after = s.log.findLast((e) => e.kind === "move" && !e.correction).paths[0].pts;
    assert.equal(after.length, before.length, routed ? "routed" : "straight");
    assert.deepEqual(after[0], before[0], "it keeps its start");
    assert.deepEqual(after.at(-1).slice(0, 2), [before.at(-1)[0] + 0.5, before.at(-1)[1]], "it ends where the model stands");
    const open = s.log.findLast((e) => e.kind === "move" && !e.correction), fix = s.log.findLast((e) => e.kind === "move" && e.correction);
    assert.equal(open.nudged, true, "the open entry says it takes in the correction");
    assert.ok(fix && fix.seq > open.seq && fix.round === 1 && fix.phase === "command", "the nudge is its own correction entry");
  }
});
test("a unit that returns to its start after taking in a nudge moves on as a fresh move", () => {
  const { s: s0, me } = foeGame(); let s = s0; me.x = 15;
  E.extendRoutes(me, [[[10, 13, 0], [15, 10, 0]]]); E.tidyRoutes(s, me, E.terrainContext([]));
  E.recordMoves(s);
  s = E.apply(s, { type: "phase", visit: true, round: 1, active: "p1", to: "command" }).state;
  s.units[0].x += 0.5;
  s = E.apply(s, { type: "phase", return: true }).state;
  E.recordMoves(s);
  const u = s.units[0];
  assert.equal(u.origin.nudged, true);
  const start = s.log.findLast((e) => e.kind === "move" && !e.correction).from;
  u.x = start.x; u.y = start.y; u.routes = null; u.moveCost = undefined; E.recordMoves(s); // back where the move began: the entry goes
  assert.equal(s.log.filter((e) => e.kind === "move" && !e.correction).length, 0);
  assert.equal(u.origin.nudged, undefined, "the nudge was taken in by the move that is gone");
  u.x += 4; E.recordMoves(s); u.x += 1; E.recordMoves(s);
  const moved = s.log.findLast((e) => e.kind === "move" && !e.correction);
  assert.equal(moved.nudged, undefined, "the new move does not take in the nudge");
});
test("a nudge to a unit that had not moved in the phase returned to stays its own correction", () => {
  let s = visitGame(); s = E.apply(s, { type: "phase", visit: true, round: 1, active: "p1", to: "command" }).state;
  s.units[0].x += 0.5;
  s = E.apply(s, { type: "phase", return: true }).state;
  s.units[0].x += 4; E.recordMoves(s); s.units[0].x += 1; E.recordMoves(s);
  const fix = s.log.find((e) => e.kind === "move" && e.correction), moved = s.log.findLast((e) => e.kind === "move" && !e.correction);
  assert.ok(fix, "the correction entry stands");
  assert.equal(moved.nudged, undefined, "the move made after the visit does not take it in");
  assert.deepEqual(moved.paths[0].pts.map((p) => p[0]), [10.5, 15.5]);
});
test("a revived model joins the unit's routes standing still", () => {
  const { s, me } = routedUnit();
  E.removeModels(s, me, [2]);
  E.reviveModel(s, me);
  assert.equal(me.routes.length, 3);
  assert.equal(me.moveCostAt.length, 3);
});
test("a reactive move has a type the readout knows", () => {
  const s = game([inf(1, "p1", 10, 10, 1)]); s.turn = { ...s.turn, phase: "movement" };
  const u = s.units[0]; u.moveMode = "reactive";
  assert.equal(E.moveType(s, u), "reactive");
  assert.ok(E.MOVE_KINDS.includes(E.moveCheck(s, u, E.terrainContext([])).kind));
  assert.ok(E.MOVE_KINDS.every((k) => E.MOVE_MODES.includes(k)));
});
test("a reactive move is flagged for ending within 2 inches of an enemy", () => {
  const me = inf(1, "p1", 10, 10, 1, { footprint: { kind: "base", w: 25.4, l: 25.4 } }), foe = inf(2, "p2", 11.5, 10, 1, { footprint: { kind: "base", w: 25.4, l: 25.4 } });
  const s = game([me, foe]); s.turn = { ...s.turn, phase: "movement" }; me.moveMode = "reactive";
  assert.ok(E.moveCheck(s, me, E.terrainContext([])).issues.some((i) => i.check === "end_engaged"));
});
test("visiting a phase restores the move's own type", () => {
  let s = visitGame(); const u = s.units[0];
  u.x = 14; u.moveKind = "surge"; E.recordMoves(s);
  assert.equal(s.log.findLast((e) => e.kind === "move").moveKind, "surge");
  s = E.apply(s, { type: "phase", visit: true, round: 1, active: "p1", to: "charge" }).state;
  s = E.apply(s, { type: "phase", visit: true, round: 1, active: "p1", to: "movement" }).state;
  assert.equal(E.moveType(s, s.units[0]), "surge");
});
test("losing two models at once keeps the other's route", () => {
  const { s, me } = routedUnit(), keep = structuredClone(me.routes[1]);
  E.removeModels(s, me, [0, 2]);
  assert.deepEqual(me.routes, [keep]);
  assert.equal(me.moveCostAt.length, 1);
});

test("a route's shadow is the ground the full base covers along each leg, turns included", () => {
  const me = inf(1, "p1", 5, 10, 1, { footprint: { kind: "base", w: 25.4, l: 25.4 } }); // a 1″ base
  const shapes = E.routeShadow(me, 0, [[5, 10, 0], [15, 10, 0], [15, 20, 0]]);
  const inside = (p) => shapes.some((poly) => E.insidePoly(p, poly));
  assert.ok(inside([10, 10.45]) && inside([15.45, 15]), "the base's full width along both legs");
  assert.ok(!inside([10, 10.6]) && !inside([10, 12]), "nothing wider than the base");
  assert.ok(!inside([12, 15]), "the corner is not cut");
  // A 2x6 hull turning 90° on the spot sweeps past its start and end footprints.
  const tank = inf(2, "p1", 10, 10, 1, { vehicle: true, footprint: { kind: "hull", w: 50.8, l: 152.4 }, models: [{ x: 0, y: 0 }] });
  const turn = E.routeShadow(tank, 0, [[10, 10, 0], [10, 10, 90]]);
  const on = (r) => [[1, 1], [1, -1], [-1, 1], [-1, -1]].map(([sx, sy]) => [10 + sx * r * Math.SQRT1_2, 10 + sy * r * Math.SQRT1_2]);
  const covered = (p) => turn.some((poly) => E.insidePoly(p, poly));
  assert.ok(on(3.05).some(covered), "a corner's swing, beyond the start and end footprints' hull (2.83″ on the diagonal), is covered");
  assert.ok(!on(3.3).some(covered), "nothing beyond the corners' reach (3.16″)");
  assert.deepEqual(E.routeShadow(me, 0, [[5, 10, 0]]).length, 1, "a route that has not moved is the base itself");
});

/* ---------- rule tagging reads movement rules ---------- */

test("a rule naming a move type only in its name lifts for every move type", () => {
  const r = E.tagRule({ name: "Advance Guard", summary: "This unit can move through enemy models." });
  assert.deepEqual(r.lifts, ["pass_models"]);
});
test("a move type named in an earlier sentence of the same rule carries to the lifting sentence", () => {
  const r = E.tagRule({ name: "Rule A", summary: "When this unit makes a charge move, this applies. It can move through models." });
  assert.deepEqual(r.lifts, ["pass_models:charge"]);
  const own = E.tagRule({ name: "Rule B", summary: "In a charge move this applies. It can move through models when it advances." });
  assert.deepEqual(own.lifts, ["pass_models:advance"], "the lifting sentence's own type wins");
});
test("never, does not and unable to move through are not lifts", () => {
  for (const t of ["This unit is unable to move through enemy models.", "It never moves through models.", "This unit does not move through terrain.", "It doesn't move through walls.", "Units do not move through ruins."])
    assert.deepEqual(E.tagRule({ name: "N", summary: t }).lifts, [], t);
});
test("a rule that lets a unit end a Normal move within engagement range lifts end_engaged for normal moves", () => {
  const r = E.tagRule({ name: "Rule C", summary: "This unit can end a Normal move within engagement range of enemy units." });
  assert.deepEqual(r.lifts, ["end_engaged:move"]);
  assert.deepEqual(E.tagRule({ name: "Rule D", summary: "This unit cannot end a move within engagement range." }).lifts, []);
});
test("a conditional terrain lift is one reminder listing both checks", () => {
  const r = E.tagRule({ name: "Rule E", summary: "If this unit is within range of an objective, it can move through terrain as if it were not there." });
  const { reminders, lifted } = E.moveLifts([r], "move");
  assert.equal(lifted.size, 0);
  assert.equal(reminders.length, 1);
  assert.equal(reminders[0].rule, "Rule E");
  assert.deepEqual(reminders[0].checks, ["cross_dense", "cross_solid"]);
  assert.ok(reminders[0].when);
  assert.deepEqual([...E.moveLifts([r], "move", ["Rule E"]).lifted].sort(), ["cross_dense", "cross_solid"]);
});
test("the move's start heading is the origin's in routesOf, startedEngaged and moveCost", () => {
  const tank = inf(1, "p1", 10, 10, 1, { vehicle: true, footprint: { kind: "hull", w: 50.8, l: 152.4 }, angle: 0, models: [{ x: 0, y: 0 }], origin: { x: 10, y: 10, angle: 90, models: [{ x: 10, y: 10, angle: 0 }] } });
  assert.equal(E.originAngle(tank), 90);
  assert.equal(E.routesOf(tank)[0][0][2], 90);
  const foe = (x, y) => inf(2, "p2", x, y, 1, { footprint: { kind: "base", w: 25.4, l: 25.4 } });
  // heading 90 turns the hull's long side along the other axis, so a foe 4.5 inches off on one axis is engaged and on the other is not
  const engagedAt = (x, y) => { const s = game([tank, foe(x, y)]); s.turn.phase = "movement"; return E.moveType(s, tank) === "fall_back"; };
  assert.deepEqual([engagedAt(14.5, 10), engagedAt(10, 14.5)], [true, false]);
  const ctx = E.terrainContext([]), s = game([tank]);
  assert.equal(E.moveCost(s, tank, ctx).models[0].used, "straight");
});

/* ---------- where a leg runs into something, and the move's problems as lines ---------- */
const near1 = (a, b, tol = 0.25) => Math.abs(a - b) <= tol;
test("a leg's problem says where the model first touches what it runs into", () => {
  const tank = inf(1, "p1", 25, 10, 1, { vehicle: true, keywords: ["VEHICLE"], footprint: { kind: "base", w: 50.8, l: 50.8 }, models: [{ x: 0, y: 0 }] }); // radius 1
  const s = game([tank]);
  const wall = E.terrainContext([poly("w", "dense", sq(30, 0, 32, 20))]);
  const [d] = E.legIssues(s, tank, 0, [25, 10, 0], [35, 10, 0], wall);
  assert.equal(d.check, "cross_dense");
  assert.ok(Array.isArray(d.at) && near1(d.at[0], 30) && near1(d.at[1], 10), JSON.stringify(d.at));
  const solid = E.terrainContext([], [{ kind: "solid", polygon: sq(30, 0, 32, 20) }]);
  const [o] = E.legIssues(s, tank, 0, [25, 10, 0], [35, 10, 0], solid);
  assert.ok(o.check === "cross_solid" && near1(o.at[0], 30, 0.1) && near1(o.at[1], 10, 0.1), JSON.stringify(o.at));
  const foe = inf(2, "p2", 31, 10, 1, { footprint: { kind: "base", w: 25.4, l: 25.4 } }); // radius 0.5: its near side at x = 30.5
  const [p] = E.legIssues(game([tank, foe]), tank, 0, [25, 10, 0], [35, 10, 0], E.terrainContext([]));
  assert.ok(p.check === "pass_models" && near1(p.at[0], 30.5, 0.1) && near1(p.at[1], 10, 0.1), JSON.stringify(p.at));
  const [e] = E.legIssues(s, tank, 0, [3, 10, 0], [-2, 10, 0], E.terrainContext([]));
  assert.ok(e.check === "off_board" && near1(e.at[0], 0, 0.01) && near1(e.at[1], 10, 0.1), JSON.stringify(e));
  assert.deepEqual(E.legIssues(s, tank, 0, [3, 10, 0], [1, 10, 0], E.terrainContext([])), [], "the base's edge on the board edge is not off it");
});
test("a leg into two walls has two problems, each at its own wall", () => {
  const tank = inf(1, "p1", 25, 10, 1, { vehicle: true, keywords: ["VEHICLE"], footprint: { kind: "base", w: 50.8, l: 50.8 }, models: [{ x: 0, y: 0 }] });
  const ctx = E.terrainContext([poly("a", "dense", sq(30, 0, 31, 20)), poly("b", "dense", sq(36, 0, 37, 20))]);
  const is = E.legIssues(game([tank]), tank, 0, [25, 10, 0], [40, 10, 0], ctx);
  assert.equal(is.length, 2);
  assert.deepEqual(is.map((i) => Math.round(i.at[0])), [30, 36], JSON.stringify(is));
});
test("a piece with id 2 and the third piece without an id are different walls", () => {
  const tank = inf(1, "p1", 5, 10, 1, { vehicle: true, keywords: ["VEHICLE"], footprint: { kind: "base", w: 25.4, l: 25.4 }, models: [{ x: 0, y: 0 }] });
  const anon = { ...poly(null, "dense", sq(30, 0, 31, 20)) }; delete anon.feature_id;
  const ctx = E.terrainContext([poly("a", "dense", sq(10, 0, 11, 20)), poly(2, "dense", sq(20, 0, 21, 20)), anon]);
  const against = E.legIssues(game([tank]), tank, 0, [5, 10, 0], [40, 10, 0], ctx).map((i) => i.against);
  assert.equal(against.length, 3);
  assert.equal(new Set(against).size, 3, JSON.stringify(against));
});
test("the move's problems name each model and leg", () => {
  const u = inf(1, "p1", 10, 10, 1, { footprint: { kind: "base", w: 25.4, l: 25.4 }, move: 30, name: "Mine" }), a = inf(2, "p2", 14.5, 11, 1, { footprint: { kind: "base", w: 25.4, l: 25.4 }, name: "Squad A" });
  const s = game([u, a]); s.turn.phase = "movement";
  E.resetOrigin(u); u.x = 19; u.y = 12;
  u.routes = [[[10, 10, 0], [12, 10, 0], [19, 12, 0]]];
  const pass = E.moveCheck(s, u, E.terrainContext([])).issues.filter((i) => i.check === "pass_models");
  assert.equal(pass[0].text, "passes through Squad A (model 1, leg 2)");
  assert.equal("at" in pass[0], false, "contact points only when asked for");
  const placed = E.moveCheck(s, u, E.terrainContext([]), { where: true }).issues.find((i) => i.check === "pass_models");
  assert.ok(Array.isArray(placed.at) && placed.text === pass[0].text, JSON.stringify(placed));
  const at = [14, 11];
  const issue = (model, leg) => ({ check: "pass_models", model, leg, against: "Squad A", text: `passes through Squad A (model ${model + 1}, leg ${leg + 1})`, at });
  assert.deepEqual(E.issueLines({ issues: [issue(2, 1)] }), ["passes through Squad A (model 3, leg 2)"]);
  assert.deepEqual(E.issueLines({ issues: [issue(0, 1), issue(1, 1), issue(2, 1)] }), ["passes through Squad A (models 1–3, leg 2)"]);
  assert.deepEqual(E.issueLines({ issues: [issue(0, 0), issue(0, 1), issue(3, 2)] }), ["passes through Squad A (model 1, legs 1, 2; model 4, leg 3)"]);
  const wall = (against) => ({ check: "cross_dense", model: 0, leg: 0, against, text: "crosses a dense wall (model 1, leg 1)", at });
  assert.deepEqual(E.issueLines({ issues: [wall("dense a"), wall("dense b")] }), ["crosses 2 dense walls (model 1, leg 1)"]);
  assert.deepEqual(E.issueLines({ issues: [{ check: "end_engaged", model: 1, against: "Squad A", text: "ends within 1″ of Squad A (model 2)" }] }), ["ends within 1″ of Squad A (model 2)"]);
});
test("without `where`, a leg has the same problems, with no contact points", () => {
  const tank = inf(1, "p1", 5, 10, 3, { vehicle: true, keywords: ["VEHICLE"], footprint: { kind: "base", w: 25.4, l: 25.4 } });
  const foe = inf(2, "p2", 25, 10, 3, { footprint: { kind: "base", w: 25.4, l: 25.4 } });
  const ctx = E.terrainContext([poly("a", "dense", sq(10, 0, 11, 20)), poly("b", "dense", sq(15, 0, 16, 20))], [{ kind: "solid", polygon: sq(20, 0, 21, 20) }]);
  const s = game([tank, foe]), leg = [[5, 10, 0], [38, 10, 0]];
  const full = E.legIssues(s, tank, 0, ...leg, ctx), bare = E.legIssues(s, tank, 0, ...leg, ctx, new Set(), { where: false });
  assert.deepEqual(full.map((i) => i.check).sort(), ["cross_dense", "cross_dense", "cross_solid", "pass_models"]);
  assert.ok(full.every((i) => Array.isArray(i.at)));
  assert.deepEqual(bare, full.map(({ at, ...rest }) => rest));
});

test("lifting cross_dense or cross_solid clears a vehicle's wall legs", () => {
  const ctx = E.terrainContext(lowAndFloor, [{ kind: "solid", polygon: sq(30, 0, 31, 20) }]);
  const tank = inf(1, "p1", 5, 12.5, 1, { vehicle: true, keywords: ["VEHICLE"] }), s = game([tank]);
  assert.deepEqual(E.legIssues(s, tank, 0, [5, 12.5, 0], [20, 12.5, 0], ctx, new Set(["cross_dense"])), []);
  assert.deepEqual(E.legIssues(s, tank, 0, [25, 5, 0], [36, 5, 0], ctx, new Set(["cross_solid"])), []);
  assert.ok(E.legIssues(s, tank, 0, [25, 5, 0], [36, 5, 0], ctx, new Set(["cross_dense"])).some((i) => i.check === "cross_solid"), "the other check still applies");
});
test("keyword-less and infantry units cross solid terrain; a vehicle does not", () => {
  const ctx = E.terrainContext([], [{ kind: "solid", polygon: sq(30, 0, 31, 20) }]);
  const bare = inf(1, "p1", 25, 5, 1), boy = inf(2, "p1", 25, 5, 1, { keywords: ["INFANTRY"] }), tank = inf(3, "p1", 25, 5, 1, { vehicle: true, keywords: ["VEHICLE"] });
  const s = game([bare, boy, tank]);
  assert.deepEqual(E.legIssues(s, bare, 0, [25, 5, 0], [36, 5, 0], ctx), []);
  assert.deepEqual(E.legIssues(s, boy, 0, [25, 5, 0], [36, 5, 0], ctx), []);
  assert.deepEqual(E.legIssues(s, tank, 0, [25, 5, 0], [36, 5, 0], ctx).map((i) => i.check), ["cross_solid"]);
});
test("a leg through two enemy units has a pass_models problem against each", () => {
  const me = inf(1, "p1", 5, 10, 1, { footprint: { kind: "base", w: 25.4, l: 25.4 } });
  const a = inf(2, "p2", 10, 10, 1, { footprint: { kind: "base", w: 25.4, l: 25.4 } }), b = inf(3, "p2", 15, 10, 1, { footprint: { kind: "base", w: 25.4, l: 25.4 } });
  const issues = E.legIssues(game([me, a, b]), me, 0, [5, 10, 0], [20, 10, 0], E.terrainContext([]));
  assert.deepEqual(issues.map((i) => [i.check, i.against]), [["pass_models", "U2"], ["pass_models", "U3"]]);
});
test("tidyPath drops a jitter point within 0.25 of the corner a route needs; extendRoutes keeps an end point exactly 0.25 away", () => {
  const me = inf(1, "p1", 5, 10, 1, { footprint: { kind: "base", w: 25.4, l: 25.4 } }), foe = inf(2, "p2", 10, 10, 1, { footprint: { kind: "base", w: 50.8, l: 50.8 } });
  const s = game([me, foe]), ctx = E.terrainContext([]);
  assert.deepEqual(xy(E.tidyPath(s, me, 0, [[5, 10, 0], [10, 13, 0], [10.1, 13.05, 0], [15, 10, 0]], ctx)), [[5, 10], [10, 13], [15, 10]]);
  const near = inf(3, "p1", 5, 10, 1); E.resetOrigin(near); near.x = 8.1;
  E.extendRoutes(near, [[[8, 10, 0]]]);
  assert.deepEqual(xy(near.routes[0]), [[5, 10], [8.1, 10]], "a drawn point 0.1 short of the model is replaced by the model's centre");
  const edge = inf(4, "p1", 5, 10, 1); E.resetOrigin(edge); edge.x = 8.25;
  E.extendRoutes(edge, [[[8, 10, 0]]]);
  assert.deepEqual(xy(edge.routes[0]), [[5, 10], [8, 10], [8.25, 10]], "exactly 0.25 away is its own point");
});
test("a turn in place is its own route point in tidyPath and extendRoutes, however short the move", () => {
  // One wall the hull clears turning on the spot at (5, 14) but strikes if the turn is spread over a leg, and one across the diagonal.
  const wall = E.terrainContext([], [{ kind: "solid", polygon: sq(5.8, 13, 5.9, 13.1) }, { kind: "solid", polygon: sq(8, 11.5, 9, 12.5) }]);
  const tank = inf(1, "p1", 5, 10, 1, { vehicle: true, keywords: ["VEHICLE"], footprint: { kind: "hull", w: 25.4, l: 50.8 }, models: [{ x: 0, y: 0 }] }), s = game([tank]);
  assert.deepEqual(E.tidyPath(s, tank, 0, [[5, 10, 0], [5, 14, 0], [5, 14, 90], [12, 14, 90]], wall), [[5, 10, 0], [5, 14, 0], [5, 14, 90], [12, 14, 90]]);
  assert.deepEqual(E.tidyPath(s, tank, 0, [[5, 10, 0], [5, 14, 0], [5, 14.1, 90.2], [12, 14, 90]], E.terrainContext([])), [[5, 10, 0], [12, 14, 90]], "a 0.2 degree change is no turn");
  E.resetOrigin(tank); tank.y = 14; tank.angle = 90;
  E.extendRoutes(tank, [[[5, 14, 0]]]);
  assert.deepEqual(tank.routes[0], [[5, 10, 0], [5, 14, 0], [5, 14, 90]], "the drawn point before an in-place turn stays");
});
test("a vehicle that drags, turns 90 degrees and drags again keeps each heading and the turn a wall needs", () => {
  const wall = E.terrainContext([], [{ kind: "solid", polygon: sq(5.8, 13, 5.9, 13.1) }, { kind: "solid", polygon: sq(8, 11.5, 9, 12.5) }]);
  const tank = inf(1, "p1", 5, 10, 1, { vehicle: true, keywords: ["VEHICLE"], footprint: { kind: "hull", w: 25.4, l: 50.8 }, models: [{ x: 0, y: 0 }] });
  const s = game([tank]);
  E.resetOrigin(tank);
  tank.x = 5; tank.y = 14; E.extendRoutes(tank, [[[5, 12, 0], [5, 14, 0]]]);
  tank.angle = 90; tank.x = 12; E.extendRoutes(tank, [[[5, 14, 90], [9, 14, 90], [12, 14, 90]]]);
  E.tidyRoutes(s, tank, wall);
  const r = tank.routes[0];
  assert.deepEqual(r, [[5, 10, 0], [5, 14, 0], [5, 14, 90], [12, 14, 90]], "each point carries its heading, the turn in place included");
  for (let k = 0; k + 1 < r.length; k++) assert.deepEqual(E.legIssues(s, tank, 0, r[k], r[k + 1], wall), [], "leg " + (k + 1));
  // The same turn swinging through a wall beside its corner is flagged.
  const swing = E.terrainContext([], [{ kind: "solid", polygon: sq(4.28, 14.7, 4.30, 14.72) }]);
  assert.ok(E.legIssues(s, tank, 0, [5, 14, 0], [5, 14, 90], swing).some((i) => i.check === "cross_solid"));
  assert.deepEqual(E.legIssues(s, tank, 0, [5, 14, 0], [5, 14, 0], swing), [], "clear of the start footprint");
  assert.deepEqual(E.legIssues(s, tank, 0, [5, 14, 90], [5, 14, 90], swing), [], "clear of the end footprint");
  assert.deepEqual(E.legIssues(s, tank, 0, [5, 14, 0], [5, 14, 90], wall), []);
});

test("the end-in-engagement check and the fall-back test give the same results as measuring every pair of models", () => {
  const er = E.ENGAGEMENT_RANGE, d = 1 + er; // centre gap at which 1″ bases are exactly in range
  const me = inf(1, "p1", 10, 10, 3, { footprint: { kind: "base", w: 25.4, l: 25.4 }, move: 30 });
  const diag = (d + 0.15) / Math.SQRT2; // edges just out of range diagonally, boxes within it
  const foes = [
    inf(2, "p2", 10 + 2 * 1.4 + d - 0.01, 10, 1, { footprint: { kind: "base", w: 25.4, l: 25.4 } }), // just in range of model 3
    inf(3, "p2", 10 - diag, 10 - diag, 1, { footprint: { kind: "base", w: 25.4, l: 25.4 } }), // diagonal, just out
    inf(4, "p2", 10 + 1.4, 10 + d + 0.01, 2, { footprint: { kind: "base", w: 25.4, l: 25.4 } }), // just out below model 2
    inf(5, "p2", 10, 10 - d, 2, { footprint: { kind: "base", w: 25.4, l: 25.4 } }), // model 1 in range of model 1
    inf(6, "p2", 30, 40, 5), // far off
    inf(7, "p2", 10 + 1.4, 10 + d - 0.2, 1, { footprint: { kind: "base", w: 25.4, l: 25.4 } }), // in range, but slain
  ];
  foes[5].models[0].slain = true;
  const s = game([me, ...foes]), ctx = E.terrainContext([]);
  s.turn.phase = "movement";
  E.resetOrigin(me);
  me.moveKind = "move";
  const brute = (u) => u.models.flatMap((m, i) => s.units.filter((e) => e.side !== u.side && E.isOnTable(e)
    && e.models.some((em) => !em.slain && E.polyDistance(E.modelPolygon(u, m), E.modelPolygon(e, em)) <= er + E.EPS)).map((e) => [i, e.name]));
  const got = E.moveCheck(s, me, ctx).issues.filter((i) => i.check === "end_engaged").map((i) => [i.model, i.against]);
  assert.deepEqual(got, brute(me));
  assert.deepEqual(got, [[0, "U5"], [1, "U5"], [2, "U2"]]);
  // Started engaged: falls back. Moved clear of everything: no problem left, and still a fall back.
  delete me.moveKind;
  me.y += 20;
  assert.equal(E.moveCheck(s, me, ctx).kind, "fall_back");
  assert.deepEqual(E.moveCheck(s, me, ctx).issues.filter((i) => i.check === "end_engaged"), []);
  // Started only diagonally near (boxes within range, edges not): a plain move.
  const lone = inf(8, "p1", 10, 10, 1, { footprint: { kind: "base", w: 25.4, l: 25.4 }, move: 30 });
  const s2 = game([lone, inf(9, "p2", 10 - diag, 10 - diag, 1, { footprint: { kind: "base", w: 25.4, l: 25.4 } })]);
  s2.turn.phase = "movement";
  E.resetOrigin(lone);
  lone.y += 5;
  assert.equal(E.moveCheck(s2, lone, ctx).kind, "move");
});

test("a move's unit route with facings swings each model round the unit's centre as the unit turns", () => {
  // Two models side by side, 1.4″ apart along x; the unit turns 90° at the first corner and goes on.
  const s = game([inf(1, "p1", 20, 30, 2, { models: [{ x: -0.7, y: 0 }, { x: 0.7, y: 0 }] })]);
  s.turn = { round: 2, active: "p1", first: "p1", phase: "movement", started: true };
  E.resetOrigin(s.units[0]);
  const r = E.apply(s, { type: "move", unit: 1, x: 20, y: 25, rotation: 90, route: [[20, 28, 90], [20, 25, 90]] }, { terrain: E.terrainContext([]) });
  const routes = r.state.units[0].routes.map((l) => l.map((p) => p.map(E.round2)));
  assert.deepEqual(routes[0].slice(1), [[20, 27.3, 90], [20, 24.3, 90]], "model 1 swung to the unit's other side");
  assert.deepEqual(routes[1].slice(1), [[20, 28.7, 90], [20, 25.7, 90]]);
  // A corner without a facing keeps the start's, and the model only shifts.
  const plain = E.apply(s, { type: "move", unit: 1, x: 20, y: 25, route: [[20, 28], [20, 25]] }, { terrain: E.terrainContext([]) });
  assert.deepEqual(plain.state.units[0].routes[0].slice(1).map((p) => p.map(E.round2)), [[19.3, 28, 0], [19.3, 25, 0]]);
});
