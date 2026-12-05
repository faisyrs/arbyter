// Routing on release: a model dropped across terrain it can't cross is routed round it, within its allowance.
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import * as E from "../js/engine.js";

const unit = (id, side, x, y, extra = {}) => ({
  id, name: "Crew" + id, side, x, y, angle: 0, move: 6, bonus: 0, footprint: { kind: "base", w: 32, l: 32 }, locationState: "deployed",
  models: [{ mid: 1, x: 0, y: 0 }], ...extra,
});
// 32 mm models whose keywords don't let them cross solid terrain.
const walker = (x, y, extra = {}) => unit(1, "p1", x, y, { keywords: ["VEHICLE", "WALKER"], vehicle: true, ...extra });
const game = (units) => {
  const s = E.upgradeState({ version: 2, board: { width: 44, height: 60 }, setup: { players: { p1: { role: "attacker" }, p2: { role: "defender" } } }, units });
  s.turn = { round: 2, active: "p1", first: "p1", phase: "movement", started: true };
  for (const u of s.units) E.resetOrigin(u);
  return s;
};
const sq = (x0, y0, x1, y1) => [[x0, y0], [x1, y0], [x1, y1], [x0, y1], [x0, y0]];
const solid = (...boxes) => E.terrainContext(boxes.map((b, i) => ({ feature_id: "w" + i, feature_type: "solid", geometry: { type: "Polygon", coordinates: [sq(...b)] } })));
const centreLength = (r) => r.reduce((s, p, i) => (i ? s + Math.hypot(p[0] - r[i - 1][0], p[1] - r[i - 1][1]) : 0), 0);
const legal = (s, u, mi, route, ctx) => route.slice(1).every((p, i) => E.legLegal(s, u, mi, route[i], p, ctx));
// Move the unit's model by (dx, dy) as a drag does, with the drag's raw trail of points every half inch.
function drag(u, dx, dy) {
  const sx = u.x, sy = u.y, n = Math.ceil(Math.hypot(dx, dy) / 0.5);
  const trail = Array.from({ length: n + 1 }, (_, k) => [sx + (dx * k) / n, sy + (dy * k) / n, 0]);
  u.x += dx; u.y += dy;
  E.extendRoutes(u, [trail]);
}

// A 6″ wall 1″ thick across the way, 4.5″ below the model.
const wall = () => solid([17, 24.5, 23, 25.5]);

test("a model dropped across a solid wall is routed round it within its allowance, every leg legal", () => {
  const ctx = wall(), s = game([walker(20, 20, { move: 12 })]), u = s.units[0];
  drag(u, 0, 8);
  const routes = E.routeDrop(s, u, ctx);
  const r = routes.get(0);
  assert.ok(r, "routed");
  assert.ok(r.length > 2, "bends round the wall");
  assert.deepEqual(r[0], [20, 20, 0], "starts at the start");
  assert.deepEqual(r[r.length - 1], [20, 28, 0], "ends where it was dropped");
  assert.ok(legal(s, u, 0, r, ctx), "every leg passes the sweep check");
  assert.ok(centreLength(r) <= 12 + 1e-6, `within the allowance: ${centreLength(r)}`);
});

test("tidying the route keeps it bending round the wall and legal", () => {
  const ctx = wall(), s = game([walker(20, 20, { move: 12 })]), u = s.units[0];
  drag(u, 0, 8);
  const routes = E.routeDrop(s, u, ctx);
  u.routes = u.routes.map((l, i) => routes.get(i) || l);
  E.tidyRoutes(s, u, ctx);
  const r = u.routes[0];
  assert.ok(r.length > 2, JSON.stringify(r));
  assert.ok(legal(s, u, 0, r, ctx), "every leg passes the sweep check");
  assert.ok(u.moveCost <= 12 + 1e-6 && u.moveCost > 8, `cost ${u.moveCost}`);
});

test("every model of a unit dropped across the wall is routed", () => {
  const ctx = wall(), s = game([walker(20, 20, { move: 12, models: [{ mid: 1, x: -1, y: 0 }, { mid: 2, x: 1, y: 0 }] })]), u = s.units[0];
  u.y += 8;
  E.extendRoutes(u, [[], []]);
  const routes = E.routeDrop(s, u, ctx);
  assert.deepEqual([...routes.keys()].sort(), [0, 1]);
  for (const [i, r] of routes) assert.ok(legal(s, u, i, r, ctx), "model " + i);
});

test("a model with a corner of the player's own is left as dropped", () => {
  // A second wall just past the start: the corner the player made goes round it, so tidying keeps the corner.
  const ctx = solid([17, 24.5, 23, 25.5], [18, 21.5, 22, 22.5]), s = game([walker(20, 20, { move: 20 })]), u = s.units[0];
  u.routes = [[[20, 20, 0], [25.5, 21.5, 0]]];
  u.x = 20; u.y = 28;
  E.extendRoutes(u, [[]]);
  assert.equal(E.tidyPath(s, u, 0, u.routes[0], ctx).length, 3, "the corner is kept");
  assert.equal(E.routeDrop(s, u, ctx).size, 0);
  // Without the corner, the same drop is routed.
  delete u.routes;
  E.extendRoutes(u, [[]]);
  assert.equal(E.routeDrop(s, u, ctx).size, 1);
});

test("a path the player drew round the wall is left as drawn", () => {
  const ctx = wall(), s = game([walker(20, 20, { move: 16 })]), u = s.units[0];
  const trail = [[20, 20, 0], [24.5, 22, 0], [24.5, 27, 0], [20, 28, 0]];
  u.y += 8;
  E.extendRoutes(u, [trail]);
  assert.equal(E.routeDrop(s, u, ctx).size, 0);
});

test("a legal drop is left as it is", () => {
  const ctx = wall(), s = game([walker(30, 20)]), u = s.units[0];
  drag(u, 0, 5);
  assert.equal(E.routeDrop(s, u, ctx).size, 0);
});

test("a drop whose way round is over the allowance is left as dropped", () => {
  const ctx = wall(), s = game([walker(20, 20, { move: 10 })]), u = s.units[0];
  drag(u, 0, 8);
  assert.equal(E.routeDrop(s, u, ctx).size, 0);
});

test("with no time to search, nothing is routed", () => {
  const ctx = wall(), s = game([walker(20, 20, { move: 12 })]), u = s.units[0];
  drag(u, 0, 8);
  assert.equal(E.routeDrop(s, u, ctx, { budgetMs: 0 }).size, 0);
});

/* ---------- the app: releasing a drag ---------- */

const hudText = () => readFileSync(new URL("../js/hud.js", import.meta.url), "utf8");
/** The source of one assignment from `start` to the brace that closes its body. */
function sourceOf(text, start) {
  const i = text.indexOf(start);
  assert.ok(i >= 0, "found " + start);
  let k = text.indexOf("{", text.indexOf("=>", i)), depth = 0;
  for (let j = k; j < text.length; j++) {
    if (text[j] === "{") depth++;
    else if (text[j] === "}" && --depth === 0) return text.slice(i, j + 1);
  }
  throw Error("unclosed " + start);
}
/** window.finishRoute with stubs, recording the engine calls in order. */
function finishWith({ deploying = false, placing = false } = {}) {
  const calls = [];
  const u = { id: 7, locationState: "deployed", placing, models: [{}], routes: [[[0, 0, 0], [0, 8, 0]]] };
  const vars = {
    window: {}, replay: null, moveRules: { ready: true }, gs: () => ({ st: 1 }), terrain: () => ({ ctx: 1 }), unitById: () => u, liftsFor: () => new Set(["x"]),
    E: {
      deploymentStatus: () => ({ active: deploying }), isOnTable: () => true, routesOf: (v) => v.routes, round2: (n) => n,
      extendRoutes: (v, paths) => calls.push(["extend", paths]),
      routeDrop: (st, v, ctx, opts) => { calls.push(["routeDrop", st, ctx, [...opts.lifted]]); return new Map([[0, [[0, 0, 0], [3, 4, 0], [0, 8, 0]]]]); },
      tidyRoutes: (st, v) => calls.push(["tidy", JSON.stringify(v.routes)]),
    },
  };
  const finish = new Function(...Object.keys(vars), sourceOf(hudText(), "window.finishRoute = ") + ";\nreturn window.finishRoute;")(...Object.values(vars));
  return { finish, calls, u };
}
const trail = [[[0, 0, 0], [0, 4, 0], [0, 8, 0]]];

test("releasing a drag routes the dropped models before the routes are tidied", () => {
  const { finish, calls } = finishWith();
  finish({ id: 7, raw: [{ id: 7, paths: trail }] });
  assert.deepEqual(calls.map((c) => c[0]), ["extend", "routeDrop", "tidy"]);
  assert.deepEqual(calls[1].slice(1), [{ st: 1 }, { ctx: 1 }, ["x"]], "with the game, the terrain and the unit's lifted checks");
  assert.equal(calls[2][1], JSON.stringify([[[0, 0, 0], [3, 4, 0], [0, 8, 0]]]), "the routed route is what is tidied");
});

test("Ctrl on release skips the routing, not the tidying of the route", () => {
  const { finish, calls } = finishWith();
  finish({ id: 7, skipFix: true, raw: [{ id: 7, paths: trail }] });
  assert.deepEqual(calls.map((c) => c[0]), ["extend", "tidy"]);
});

test("no routing while placing or during deployment", () => {
  for (const opt of [{ placing: true }, { deploying: true }]) {
    const { finish, calls } = finishWith(opt);
    finish({ id: 7, raw: [{ id: 7, paths: trail }] });
    assert.ok(!calls.some((c) => c[0] === "routeDrop"), JSON.stringify(opt));
  }
});
