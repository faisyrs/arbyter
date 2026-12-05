// Fix Unit: the engine rearranges a unit's models so none overlaps, stands on terrain it may not end on, ends within
// engagement range when the move doesn't allow it, leaves the board or its allowance, and the unit stays in coherency.
import { test } from "node:test";
import assert from "node:assert/strict";
import * as E from "../js/engine.js";

const inf = (id, side, x, y, n = 5, extra = {}) => ({
  id, name: "Crew" + id, side, x, y, angle: 0, move: 6, bonus: 0, footprint: { kind: "base", w: 32, l: 32 }, locationState: "deployed",
  models: Array.from({ length: n }, (_, i) => ({ mid: i + 1, x: i * 1.4, y: 0 })), ...extra,
});
const started = (units, extra = {}) => {
  const s = E.upgradeState({ version: 2, board: { width: 44, height: 60 }, setup: { players: { p1: { role: "attacker" }, p2: { role: "defender" } } }, units, ...extra });
  s.turn = { round: 2, active: "p1", first: "p1", phase: "movement", started: true };
  for (const u of s.units) E.resetOrigin(u);
  return s;
};
const sq = (x0, y0, x1, y1) => [[x0, y0], [x1, y0], [x1, y1], [x0, y1], [x0, y0]];
const dense = (id, ring) => ({ feature_id: id, feature_type: "dense", catalogue_id: "piece-t", geometry: { type: "Polygon", coordinates: [ring] } });
/** Move unit `id`'s models to the given offsets from (x, y) after its origin was set, as a drag would. */
const moveTo = (s, id, x, y, offsets) => {
  const u = s.units.find((v) => v.id === id);
  u.x = x; u.y = y;
  offsets.forEach(([dx, dy], i) => { u.models[i].x = dx; u.models[i].y = dy; });
  return u;
};
/** The state after the fix's positions are applied by the action. */
const applied = (s, r, ctx) => E.apply(s, { type: "fix_unit", unit: r.unit ?? s.units[0].id, positions: r.positions }, { terrain: ctx }).state;
const overlaps = (s) => {
  const polys = s.units.filter(E.isOnTable).flatMap((u) => u.models.map((m) => E.modelPolygon(u, m)));
  for (let i = 0; i < polys.length; i++) for (let j = i + 1; j < polys.length; j++) if (E.polyDistance(polys[i], polys[j]) < E.EPS) return true;
  return false;
};
const within = (s, id) => {
  const u = s.units.find((v) => v.id === id);
  return u.models.every((m, i) => { const c = E.modelCenter(u, m), o = u.origin.models[i]; return Math.hypot(c.x - o.x, c.y - o.y) <= E.allowance(u) + 1e-6; });
};

test("overlapping models are pushed apart, within their allowance and in coherency", () => {
  const s = started([inf(1, "p1", 20, 30, 5)]);
  moveTo(s, 1, 22, 30, [[0, 0], [0.5, 0], [1, 0], [1.5, 0], [2, 0]]);
  const ctx = E.terrainContext([]);
  const r = E.fixUnit(s, 1, ctx);
  assert.equal(r.ok, true, JSON.stringify(r.issues));
  assert.deepEqual(r.issues, []);
  assert.equal(r.positions.length, 5);
  for (const p of r.positions) assert.ok(p.unit === 1 && p.mid >= 1 && Number.isFinite(p.x) && Number.isFinite(p.y));
  const t = applied(s, r, ctx);
  assert.ok(!overlaps(t));
  assert.ok(within(t, 1));
  assert.ok(E.coherency(t, t.units[0]).ok);
});

test("Fix Unit stops when its deadline has passed and says it ran out of time, not that nothing fits", () => {
  const s = started([inf(1, "p1", 20, 30, 5)]);
  moveTo(s, 1, 22, 30, [[0, 0], [0.5, 0], [1, 0], [1.5, 0], [2, 0]]);
  const ctx = E.terrainContext([]);
  const r = E.fixUnit(s, 1, ctx, { deadline: Date.now() - 1 });
  assert.equal(r.ok, false);
  assert.equal(r.timedOut, true);
  assert.match(r.issues[0].text, /ran out of time/);
  // With nothing wrong, the deadline doesn't matter: the unit is ok as it stands.
  const fine = started([inf(1, "p1", 20, 30, 5)]);
  assert.equal(E.fixUnit(fine, 1, ctx, { deadline: Date.now() - 1 }).ok, true);
});

test("a unit with nothing wrong is ok and nothing moves", () => {
  const s = started([inf(1, "p1", 20, 30, 3)]);
  const before = s.units[0].models.map((m) => E.modelCenter(s.units[0], m));
  const r = E.fixUnit(s, 1, E.terrainContext([]));
  assert.equal(r.ok, true);
  r.positions.forEach((p, i) => { assert.ok(Math.abs(p.x - before[i].x) < 1e-9 && Math.abs(p.y - before[i].y) < 1e-9); });
});

test("a model on a dense piece's wall is pushed off it", () => {
  const ctx = E.terrainContext([dense("w", sq(10, 10, 14, 14))]);
  const s = started([inf(1, "p1", 5, 12, 3)]);
  moveTo(s, 1, 8, 12, [[0, 0], [1.4, 0], [2.8, 0]]); // the third model's base reaches 1.4″ into the piece
  assert.ok(E.endTerrainIssues(ctx, s.units[0], s.units[0].x, s.units[0].y).length, "it starts on the piece");
  const r = E.fixUnit(s, 1, ctx);
  assert.equal(r.ok, true, JSON.stringify(r.issues));
  const t = applied(s, r, ctx), u = t.units[0];
  assert.deepEqual(E.endTerrainIssues(ctx, u, u.x, u.y), []);
  assert.ok(!overlaps(t) && within(t, 1) && E.coherency(t, u).ok);
});

test("a model on a solid obstacle is pushed off it", () => {
  const s = started([inf(1, "p1", 5, 30, 3)], { obstacles: [{ kind: "solid", polygon: [[10, 28], [13, 28], [13, 32], [10, 32]] }] });
  const ctx = E.terrainContext([], s.obstacles);
  moveTo(s, 1, 8.5, 30, [[0, 0], [1.4, 0], [2.4, 0]]);
  const r = E.fixUnit(s, 1, ctx);
  assert.equal(r.ok, true, JSON.stringify(r.issues));
  const t = applied(s, r, ctx), u = t.units[0];
  assert.deepEqual(E.endTerrainIssues(ctx, u, u.x, u.y), []);
});

test("a rule that lifts the end-of-move terrain check lets the model stay on the piece", () => {
  const ctx = E.terrainContext([dense("w", sq(10, 10, 14, 14))]);
  const s = started([inf(1, "p1", 5, 12, 3)]);
  moveTo(s, 1, 8, 12, [[0, 0], [1.4, 0], [2.8, 0]]);
  const before = s.units[0].models.map((m) => E.modelCenter(s.units[0], m));
  const rules = [{ name: "Phase Step", summary: "Ghostly.", lifts: ["end_terrain"] }];
  const r = E.fixUnit(s, 1, ctx, { rules });
  assert.equal(r.ok, true, JSON.stringify(r.issues));
  r.positions.forEach((p, i) => { assert.ok(Math.hypot(p.x - before[i].x, p.y - before[i].y) < 1e-9, "model " + p.mid + " stays"); });
  assert.ok(!E.moveCheck(s, s.units[0], ctx, { rules }).issues.some((i) => i.check === "end_terrain"), "the move check honours the lift too");
  assert.ok(E.moveCheck(s, s.units[0], ctx).issues.some((i) => i.check === "end_terrain"), "without the rule it is flagged");
});

test("a model within engagement range after a normal move is pushed out of it", () => {
  const s = started([inf(1, "p1", 20, 37, 3), inf(2, "p2", 20, 30, 1)]);
  moveTo(s, 1, 20, 32.6, [[-1.4, 0], [0, 0], [1.4, 0]]); // middle model's base 1.34″ from the enemy's
  const ctx = E.terrainContext([]);
  assert.ok(E.moveCheck(s, s.units[0], ctx).issues.some((i) => i.check === "end_engaged"));
  const r = E.fixUnit(s, 1, ctx);
  assert.equal(r.ok, true, JSON.stringify(r.issues));
  const t = applied(s, r, ctx);
  assert.ok(!E.moveCheck(t, t.units[0], ctx).issues.some((i) => i.check === "end_engaged"));
  assert.ok(within(t, 1) && E.coherency(t, t.units[0]).ok);
});

test("on a charge a model may end within engagement range, so it is left there", () => {
  const s = started([inf(1, "p1", 20, 37, 3), inf(2, "p2", 20, 30, 1)]);
  const u = moveTo(s, 1, 20, 32.6, [[-1.4, 0], [0, 0], [1.4, 0]]);
  u.moveKind = "charge";
  const before = u.models.map((m) => E.modelCenter(u, m));
  const r = E.fixUnit(s, 1, E.terrainContext([]));
  assert.equal(r.ok, true, JSON.stringify(r.issues));
  r.positions.forEach((p, i) => { assert.ok(Math.hypot(p.x - before[i].x, p.y - before[i].y) < 1e-9); });
});

test("a stray model is brought back into coherency", () => {
  const s = started([inf(1, "p1", 20, 30, 4)]);
  moveTo(s, 1, 21, 30, [[0, 0], [1.4, 0], [2.8, 0], [7, 0]]); // the last model is 2.94″ from the rest
  assert.equal(E.coherency(s, s.units[0]).ok, false);
  const r = E.fixUnit(s, 1, E.terrainContext([]));
  assert.equal(r.ok, true, JSON.stringify(r.issues));
  const t = applied(s, r, E.terrainContext([]));
  assert.ok(E.coherency(t, t.units[0]).ok && within(t, 1) && !overlaps(t));
});

test("when nothing fits, the best try comes back not ok, with its problems by unit and model", () => {
  // No allowance left: the overlapping models cannot move at all.
  const s = started([inf(1, "p1", 20, 30, 3, { move: 0 })]);
  moveTo(s, 1, 20, 30, [[0, 0], [0.5, 0], [1.0, 0]]);
  E.resetOrigin(s.units[0]);
  const r = E.fixUnit(s, 1, E.terrainContext([]));
  assert.equal(r.ok, false);
  assert.equal(r.positions.length, 3);
  assert.ok(r.issues.length > 0);
  for (const i of r.issues) assert.ok(typeof i.text === "string" && i.text && i.unit === 1, JSON.stringify(i));
  assert.ok(r.issues.some((i) => i.mid != null && /overlaps/.test(i.text)), JSON.stringify(r.issues));
});

test("an impossible terrain case returns the try with the fewest problems", () => {
  // The whole unit stands deep inside a wall it may not end on, with too little allowance to leave it.
  const ctx = E.terrainContext([dense("w", sq(10, 10, 30, 30))]);
  const s = started([inf(1, "p1", 20, 20, 2, { move: 1 })]);
  const r = E.fixUnit(s, 1, ctx);
  assert.equal(r.ok, false);
  assert.ok(r.issues.some((i) => /terrain piece/.test(i.text) && i.mid != null), JSON.stringify(r.issues));
});

test("the fix_unit action places the models, extends their routes and costs the move", () => {
  const s = started([inf(1, "p1", 20, 30, 3)]);
  moveTo(s, 1, 22, 30, [[0, 0], [0.5, 0], [1, 0]]);
  const ctx = E.terrainContext([]);
  const r = E.fixUnit(s, 1, ctx), t = applied(s, r, ctx), u = t.units[0];
  r.positions.forEach((p) => { const i = u.models.findIndex((m) => m.mid === p.mid), c = E.modelCenter(u, u.models[i]); assert.ok(Math.hypot(c.x - p.x, c.y - p.y) < 1e-9); });
  assert.equal(u.routes.length, 3);
  u.routes.forEach((route, i) => { const c = E.modelCenter(u, u.models[i]), l = route[route.length - 1]; assert.ok(Math.hypot(l[0] - c.x, l[1] - c.y) < 1e-9); });
  assert.equal(u.moveCost, E.moveCheck(t, u, ctx).cost);
  assert.ok(E.ACTION_TYPES.includes("fix_unit") && E.AGENT_ACTIONS.includes("fix_unit"), "the AI can propose a fix_unit too");
  assert.throws(() => E.apply(s, { type: "fix_unit", unit: 1, positions: [{ unit: 1, mid: 9, x: 1, y: 1 }] }), /model/);
});

test("a leader and its bodyguard are fixed together", () => {
  const body = inf(1, "p1", 20, 30, 3), lead = inf(2, "p1", 17, 30, 1, { attachedTo: 1 });
  const s = started([body, lead]);
  moveTo(s, 1, 22, 30, [[0, 0], [1.4, 0], [2.8, 0]]);
  moveTo(s, 2, 22.3, 30, [[0, 0]]); // the leader on top of the first bodyguard model
  const ctx = E.terrainContext([]);
  const r = E.fixUnit(s, 2, ctx);
  assert.equal(r.ok, true, JSON.stringify(r.issues));
  assert.deepEqual([...new Set(r.positions.map((p) => p.unit))].sort(), [1, 2]);
  const t = E.apply(s, { type: "fix_unit", unit: 2, positions: r.positions }, { terrain: ctx }).state;
  assert.ok(!overlaps(t) && E.coherency(t, t.units[0]).ok);
});

test("a twenty-model unit beside terrain is fixed well under a second", () => {
  const ctx = E.terrainContext([dense("a", sq(14, 20, 18, 26)), dense("b", sq(26, 20, 30, 26)), { feature_id: "c", feature_type: "solid", geometry: { type: "Polygon", coordinates: [sq(19, 14, 25, 16)] } }]);
  const grid = Array.from({ length: 20 }, (_, i) => ({ mid: i + 1, x: ((i % 5) - 2) * 1.6, y: (Math.floor(i / 5) - 1.5) * 1.6 }));
  const s = started([inf(1, "p1", 22, 27, 20, { models: grid }), inf(2, "p2", 22, 8, 5)]);
  // Twenty models bunched up between two ruins and under a solid block, some on the walls, many overlapping.
  moveTo(s, 1, 22, 22, Array.from({ length: 20 }, (_, i) => [((i % 5) - 2) * 1.6, (Math.floor(i / 5) - 1.5) * 1.0]));
  const t0 = performance.now();
  const r = E.fixUnit(s, 1, ctx);
  const ms = performance.now() - t0;
  console.log("fixUnit 20 models near terrain: " + ms.toFixed(0) + " ms, ok " + r.ok + ", issues " + r.issues.length);
  assert.ok(ms < 1000, ms + " ms");
  assert.ok(r.ok, JSON.stringify(r.issues));
});

test("on a ruin, a model on the wall strip comes off it and models on the floor stay where they are", () => {
  const floor = { feature_id: "p/floor-0", feature_type: "piece_floor", parent_feature_id: "p", geometry: { type: "Polygon", coordinates: [sq(10, 11, 20, 20)] } };
  const ctx = E.terrainContext([dense("p", sq(10, 10, 20, 20)), floor]);
  const s = started([inf(1, "p1", 13, 16, 3)]);
  moveTo(s, 1, 13, 13, [[0, 0], [1.4, 0], [2.8, -2.1]]); // the third model's base reaches onto the wall strip along the top
  const u = s.units[0], before = u.models.map((m) => E.modelCenter(u, m));
  assert.ok(E.endTerrainIssues(ctx, u, u.x, u.y).length, "it starts on the wall");
  const r = E.fixUnit(s, 1, ctx);
  assert.equal(r.ok, true, JSON.stringify(r.issues));
  const t = applied(s, r, ctx), v = t.units[0];
  assert.deepEqual(E.endTerrainIssues(ctx, v, v.x, v.y), []);
  for (const i of [0, 1]) assert.ok(Math.hypot(r.positions[i].x - before[i].x, r.positions[i].y - before[i].y) < 1e-9, "model " + (i + 1) + " on the floor stays");
});

test("in the Fight phase an engaged unit stays engaged: only the overlap is fixed", () => {
  const s = started([inf(1, "p1", 20, 31.3, 3), inf(2, "p2", 20, 30, 1)]);
  s.turn.phase = "fight";
  moveTo(s, 1, 20, 31.3, [[-0.5, 0], [0, 0], [0.5, 0]]);
  const ctx = E.terrainContext([]);
  const r = E.fixUnit(s, 1, ctx);
  assert.equal(r.ok, true, JSON.stringify(r.issues));
  const t = applied(s, r, ctx);
  assert.ok(!overlaps(t));
  assert.ok(E.moveCheck(t, t.units[0], ctx).issues.some((i) => i.check === "end_engaged"), "still within engagement range");
  const e = t.units[1], foe = E.modelPolygon(e, e.models[0]);
  t.units[0].models.forEach((m) => assert.ok(E.polyDistance(E.modelPolygon(t.units[0], m), foe) <= E.ENGAGEMENT_RANGE + E.EPS, "model #" + m.mid + " still in combat"));
});

test("a unit dragged 4″ into a wall walks back out the side it came in", () => {
  const ctx = E.terrainContext([dense("w", sq(10, 5, 16, 25))]);
  const s = started([inf(1, "p1", 5, 15, 5, { models: Array.from({ length: 5 }, (_, i) => ({ mid: i + 1, x: 0, y: (i - 2) * 1.4 })) })]);
  moveTo(s, 1, 9.37 + 4, 15, Array.from({ length: 5 }, (_, i) => [0, (i - 2) * 1.4]));
  const r = E.fixUnit(s, 1, ctx);
  assert.equal(r.ok, true, JSON.stringify(r.issues));
  assert.ok(r.positions.every((p) => p.x < 10), "out on the west side: " + JSON.stringify(r.positions));
});

test("while deploying, the fix keeps every model wholly within the deployment zone", () => {
  const zone = [[0, 0], [44, 0], [44, 12], [0, 12]];
  const s = E.upgradeState({ version: 2, board: { width: 44, height: 60 }, setup: { players: { p1: { role: "attacker" }, p2: { role: "defender" } } }, units: [inf(1, "p1", 20, 11, 5)] });
  E.startDeployment(s, { attacker: "p1" });
  assert.ok(E.deploymentStatus(s).active);
  moveTo(s, 1, 20, 11.2, [[0, 0], [0.4, 0], [0.8, 0], [1.2, 0], [1.6, 0]]);
  E.resetOrigin(s.units[0]);
  const r = E.fixUnit(s, 1, E.terrainContext([]), { zoneOf: () => zone });
  assert.equal(r.ok, true, JSON.stringify(r.issues));
  const t = applied(s, r, E.terrainContext([])), u = t.units[0];
  assert.ok(u.models.every((m) => E.footprintWithin(E.modelPolygon(u, m), zone)), "all inside the zone");
  assert.ok(!overlaps(t));
});

test("a unit with nothing wrong comes back ok and not moved", () => {
  const s = started([inf(1, "p1", 20, 30, 3)]);
  const r = E.fixUnit(s, 1, E.terrainContext([]));
  assert.equal(r.ok, true); assert.equal(r.moved, false);
  const s2 = started([inf(1, "p1", 20, 30, 3)]);
  moveTo(s2, 1, 21, 30, [[0, 0], [0.5, 0], [1, 0]]);
  assert.equal(E.fixUnit(s2, 1, E.terrainContext([])).moved, true);
});

test("each model already in combat stays within engagement range of its enemy, whichever phase it is", () => {
  const ctx = E.terrainContext([]);
  for (const phase of ["fight", "shooting", "movement"]) for (const off of [0.3, 0.6, 0.9]) {
    // #1 is 1.9″ from the enemy's base; #2 overlaps it on the enemy's side.
    const s = started([inf(1, "p1", 20, 33.16, 2, { models: [{ mid: 1, x: 0, y: 0 }, { mid: 2, x: 0, y: -off }] }), inf(2, "p2", 20, 30, 1)]);
    s.turn.phase = phase;
    const r = E.fixUnit(s, 1, ctx);
    assert.equal(r.ok, true, phase + " " + off + ": " + JSON.stringify(r.issues));
    const t = applied(s, r, ctx), u = t.units[0], foe = E.modelPolygon(t.units[1], t.units[1].models[0]);
    assert.ok(!overlaps(t));
    u.models.forEach((m) => assert.ok(E.polyDistance(E.modelPolygon(u, m), foe) <= E.ENGAGEMENT_RANGE + E.EPS, phase + " " + off + ": model #" + m.mid));
  }
});

test("an engagement with a second enemy unit of the same name is new, and is reported", () => {
  // In combat with one "Twin" where its move began; dragged into range of another "Twin" too. Solid terrain covers every
  // place in range of the first Twin but not the second, so the fix cannot get it out.
  const ctx = E.terrainContext([{ feature_id: "s", feature_type: "solid", geometry: { type: "Polygon", coordinates: [sq(10, 20, 21, 40)] } }]);
  const s = started([inf(1, "p1", 18.5, 31.5, 1), inf(2, "p2", 20, 30, 1, { name: "Twin" }), inf(3, "p2", 22.6, 30, 1, { name: "Twin" })]);
  moveTo(s, 1, 21.8, 32.3, [[0, 0]]).moveKind = "move"; // a move that may stay in the combat it began in (not a Fall Back)
  const r = E.fixUnit(s, 1, ctx);
  assert.equal(r.ok, false);
  assert.ok(r.issues.some((i) => /ends within 2″ of Twin/.test(i.text)), JSON.stringify(r.issues));
});

test("a unit spread more than 8″ is drawn together", () => {
  const ctx = E.terrainContext([]);
  const models = Array.from({ length: 10 }, (_, i) => ({ mid: i + 1, x: 0, y: (i - 4.5) * 1.4 }));
  const s = started([inf(1, "p1", 20, 30, 10, { models })]);
  assert.ok(E.coherency(s, s.units[0]).issues.some((i) => /apart/.test(i)), "12.6″ end to end");
  const t0 = performance.now(), r = E.fixUnit(s, 1, ctx), ms = performance.now() - t0;
  console.log("fixUnit 10-model column over max spread: " + ms.toFixed(0) + " ms");
  assert.equal(r.ok, true, JSON.stringify(r.issues));
  const t = applied(s, r, ctx);
  assert.ok(E.coherency(t, t.units[0]).ok && !overlaps(t) && within(t, 1));
});

test("fix_unit that changes no position leaves the game as it was, journal included", () => {
  const s = started([inf(1, "p1", 20, 30, 3)]), u = s.units[0];
  const positions = u.models.map((m) => ({ unit: 1, mid: m.mid, ...E.modelCenter(u, m) }));
  const r = E.apply(s, { type: "fix_unit", unit: 1, positions }, { terrain: E.terrainContext([]) });
  assert.deepEqual(r.state.units, s.units);
  assert.deepEqual(r.state.journal ?? [], s.journal ?? []);
  assert.equal(r.applied[0].unchanged, true);
});

const centreOf = (s, id, mid) => { const u = s.units.find((v) => v.id === id), m = u.models.find((x) => x.mid === mid); return E.modelCenter(u, m); };
const posOf = (r, id, mid) => r.positions.find((p) => p.unit === id && p.mid === mid);

test("a dragged model keeps its place: its unit-mates make room", () => {
  // Five models in a row; #3 is dragged onto #4.
  const s = started([inf(1, "p1", 20, 30, 5)]);
  moveTo(s, 1, 20, 30, [[0, 0], [1.4, 0], [3.9, 0], [4.2, 0], [5.6, 0]]);
  const dropped = centreOf(s, 1, 3), ctx = E.terrainContext([]);
  const r = E.fixUnit(s, 1, ctx, { keep: new Set(["1:3"]) });
  assert.equal(r.ok, true, JSON.stringify(r.issues));
  const p = posOf(r, 1, 3);
  assert.ok(Math.hypot(p.x - dropped.x, p.y - dropped.y) < 1e-6, "#3 stays where it was dropped: " + JSON.stringify(p));
  const t = applied(s, r, ctx);
  assert.ok(!overlaps(t) && E.coherency(t, t.units[0]).ok);
});

test("a kept model is nudged only when it is blocked itself (on terrain)", () => {
  // #1 is kept but dropped 0.5″ into a dense piece's wall.
  const ctx = E.terrainContext([dense("w", sq(10, 10, 14, 14))]);
  const s = started([inf(1, "p1", 5, 12, 3)]);
  const r0 = E.modelPolygon(s.units[0], s.units[0].models[0]).reduce((m, [x]) => Math.max(m, x), -Infinity) - centreOf(s, 1, 1).x;
  moveTo(s, 1, 10.5 - r0, 12, [[0, 0], [-1.4, 0], [-2.8, 0]]);
  const dropped = centreOf(s, 1, 1);
  assert.ok(E.endTerrainIssues(ctx, s.units[0], s.units[0].x, s.units[0].y).length, "it starts on the piece");
  const r = E.fixUnit(s, 1, ctx, { keep: new Set(["1:1"]) });
  assert.equal(r.ok, true, JSON.stringify(r.issues));
  const t = applied(s, r, ctx), u = t.units[0], p = posOf(r, 1, 1);
  assert.deepEqual(E.endTerrainIssues(ctx, u, u.x, u.y), []);
  assert.ok(Math.hypot(p.x - dropped.x, p.y - dropped.y) < 1, "#1 is moved less than 1″: " + JSON.stringify(p));
});

test("with every model kept, an overlap with another unit moves only the overlapping model, the least it can", () => {
  // The whole unit is kept. #3 overlaps, from below, an enemy-free friendly unit's base by 0.2″.
  const s = started([inf(1, "p1", 20, 30, 3)]);
  const d = 2 * (E.modelPolygon(s.units[0], s.units[0].models[0]).reduce((m, [x]) => Math.max(m, x), -Infinity) - centreOf(s, 1, 1).x);
  s.units.push(inf(2, "p1", 20 + 2.8, 30 + d - 0.2, 1));
  E.resetOrigin(s.units[1]);
  const before = [1, 2, 3].map((mid) => centreOf(s, 1, mid)), ctx = E.terrainContext([]);
  const r = E.fixUnit(s, 1, ctx, { keep: new Set(["1:1", "1:2", "1:3"]) });
  assert.equal(r.ok, true, JSON.stringify(r.issues));
  const dist = [1, 2, 3].map((mid, i) => { const p = posOf(r, 1, mid); return Math.hypot(p.x - before[i].x, p.y - before[i].y); });
  assert.ok(dist[0] < 1e-9 && dist[1] < 1e-9, "#1 and #2 stay: " + dist);
  assert.ok(dist[2] > 0 && dist[2] < 0.3, "#3 moves less than 0.3″: " + dist[2]);
  assert.ok(!overlaps(applied(s, r, ctx)));
});

test("tidyUnit returns null when there is nothing to fix or no full solution, and the nudged count otherwise", () => {
  const ctx = E.terrainContext([]);
  // Nothing to fix.
  assert.equal(E.tidyUnit(started([inf(1, "p1", 20, 30, 3)]), 1, ctx), null);
  // No full solution: no allowance left to separate overlapping models.
  const stuck = started([inf(1, "p1", 20, 30, 3, { move: 0 })]);
  moveTo(stuck, 1, 20, 30, [[0, 0], [0.5, 0], [1.0, 0]]);
  E.resetOrigin(stuck.units[0]);
  assert.equal(E.tidyUnit(stuck, 1, ctx), null);
  // #3 dropped onto #4: the fix moves some of its unit-mates, and the state is left as it was.
  const s = started([inf(1, "p1", 20, 30, 5)]);
  moveTo(s, 1, 20, 30, [[0, 0], [1.4, 0], [3.9, 0], [4.2, 0], [5.6, 0]]);
  const snapshot = structuredClone(s);
  const t = E.tidyUnit(s, 1, ctx, { keep: new Set(["1:3"]) });
  assert.deepEqual(s, snapshot, "the state is unchanged");
  assert.ok(t && Array.isArray(t.positions) && t.positions.length === 5, JSON.stringify(t));
  const changed = t.positions.filter((p) => { const c = centreOf(s, 1, p.mid); return Math.hypot(p.x - c.x, p.y - c.y) > 0.01; }).length;
  assert.equal(t.nudged, changed);
  assert.ok(t.nudged >= 1 && !t.positions.some((p) => p.mid === 3 && Math.hypot(p.x - centreOf(s, 1, 3).x, p.y - centreOf(s, 1, 3).y) > 1e-6));
});

test("tidyUnit makes only small nudges: a fix that would shift a model more than an inch is left as the player put it", () => {
  const ctx = E.terrainContext([]);
  // Model mode: #1 dragged 5″ forward on its own. Pulling #2 after it would move #2 about 2″, so nothing is tidied.
  const far = started([inf(1, "p1", 20, 30, 5)]);
  moveTo(far, 1, 20, 30, [[0, -5], [1.4, 0], [2.8, 0], [4.2, 0], [5.6, 0]]);
  const full = E.fixUnit(far, 1, ctx, { keep: new Set(["1:1"]) });
  assert.ok(full.ok && full.moved, "Fix Unit from the menu still finds the bigger fix");
  assert.equal(E.tidyUnit(far, 1, ctx, { keep: new Set(["1:1"]) }), null);
  // A small overlap (#2 dropped half an inch into #3) is still tidied, with no model moved more than an inch.
  const near = started([inf(1, "p1", 20, 30, 5)]);
  moveTo(near, 1, 20, 30, [[0, 0], [2.3, 0], [2.8, 0], [4.2, 0], [5.6, 0]]);
  const t = E.tidyUnit(near, 1, ctx, { keep: new Set(["1:2"]) });
  assert.ok(t && t.nudged >= 1, JSON.stringify(t));
  for (const p of t.positions) { const c = centreOf(near, 1, p.mid); assert.ok(Math.hypot(p.x - c.x, p.y - c.y) <= E.RULESET.tidyMax + 1e-9, "mid " + p.mid); }
});

test("a fix_unit is checked like a move: over the allowance it fails (or warns with allow_overrun), onto a unit it warns", () => {
  const s = started([inf(1, "p1", 20, 30, 2), inf(2, "p1", 30, 40, 1)]);
  const far = [{ unit: 1, mid: 1, x: 20, y: 30 }, { unit: 1, mid: 2, x: 29, y: 30 }];
  assert.throws(() => E.apply(s, { type: "fix_unit", unit: 1, positions: far }, { terrain: E.terrainContext([]) }), /over by/);
  const r = E.apply(s, { type: "fix_unit", unit: 1, positions: far }, { terrain: E.terrainContext([]) }, { allow_overrun: true });
  assert.ok(r.warnings.some((w) => /Crew1 moves over by/.test(w)), JSON.stringify(r.warnings));
  const onto = E.apply(s, { type: "fix_unit", unit: 1, positions: [{ unit: 1, mid: 1, x: 20, y: 30 }, { unit: 1, mid: 2, x: 22, y: 30 }] }, { terrain: E.terrainContext([]) });
  assert.deepEqual(onto.warnings, [], "a legal arrangement has no warnings");
  const s2 = started([inf(1, "p1", 26, 40, 2), inf(2, "p1", 30, 40, 1)]);
  const bump = E.apply(s2, { type: "fix_unit", unit: 1, positions: [{ unit: 1, mid: 1, x: 26, y: 40 }, { unit: 1, mid: 2, x: 30, y: 40.5 }] }, { terrain: E.terrainContext([]) });
  assert.ok(bump.warnings.some((w) => /Crew1 overlaps Crew2/.test(w)), JSON.stringify(bump.warnings));
  assert.throws(() => E.apply(s2, { type: "fix_unit", unit: 1, positions: [{ unit: 1, mid: 1, x: 26, y: 40 }, { unit: 1, mid: 2, x: 26, y: 59.9 }] }, { terrain: E.terrainContext([]) }, { allow_overrun: true }), /off the battlefield/);
});

test("a fix_unit of a unit just arriving is checked against where it may be set up", () => {
  const s = started([inf(1, "p1", 0, 0, 2, { locationState: "reserves" }), inf(9, "p2", 20, 10, 1)]);
  const t = E.apply(s, { type: "location", unit: 1, action: "drop in", x: 20, y: 30 }, { terrain: E.terrainContext([]) }).state;
  const ok = E.apply(t, { type: "fix_unit", unit: 1, positions: [{ unit: 1, mid: 1, x: 20, y: 30 }, { unit: 1, mid: 2, x: 20, y: 31.5 }] }, { terrain: E.terrainContext([]) });
  assert.deepEqual(ok.warnings, []);
  const near = E.apply(t, { type: "fix_unit", unit: 1, positions: [{ unit: 1, mid: 1, x: 20, y: 30 }, { unit: 1, mid: 2, x: 20, y: 18 }] }, { terrain: E.terrainContext([]) });
  assert.ok(near.warnings.some((w) => /Crew1: Too close to Crew9/.test(w)), JSON.stringify(near.warnings));
});

test("a fix_unit can't carry a unit deployed mid-game, or one being placed, across the table", () => {
  const zone = { feature_id: "z", feature_type: "attacker_deployment", geometry: { type: "Polygon", coordinates: [sq(0, 44, 44, 60)] } };
  const world = { map: { features: [zone] }, terrain: E.terrainContext([]) };
  const s = started([inf(1, "p1", 0, 0, 2, { locationState: "undeployed" }), inf(9, "p2", 20, 10, 1)]);
  const t = E.apply(s, { type: "deploy", unit: 1, action: "deploy", x: 20, y: 50 }, world).state;
  assert.equal(E.settingUp(t, t.units[0]), true, "the unit is being set up");
  const far = [{ unit: 1, mid: 1, x: 20, y: 12.5 }, { unit: 1, mid: 2, x: 21.5, y: 12.5 }];
  const r = E.apply(t, { type: "fix_unit", unit: 1, positions: far }, world);
  assert.ok(r.warnings.some((w) => /not wholly within the attacker deployment zone/.test(w)), JSON.stringify(r.warnings));
  const placing = started([inf(1, "p1", 20, 50, 2, { placing: true }), inf(9, "p2", 20, 10, 1)]);
  assert.throws(() => E.apply(placing, { type: "fix_unit", unit: 1, positions: far }, world), /being set up, but not by a known arrival/);
});

test("a fix_unit of a unit just arriving warns when it sets a model on terrain it may not end on, as the arrival does", () => {
  const ctx = E.terrainContext([{ feature_id: "s", feature_type: "solid", geometry: { type: "Polygon", coordinates: [sq(21, 34, 25, 38)] } }]);
  const s = started([inf(1, "p1", 0, 0, 2, { locationState: "reserves" }), inf(9, "p2", 20, 10, 1)]);
  const t = E.apply(s, { type: "location", unit: 1, action: "drop in", x: 20, y: 30 }, { terrain: ctx });
  assert.deepEqual(t.warnings, [], "the drop-in itself is clear");
  const r = E.apply(t.state, { type: "fix_unit", unit: 1, positions: [{ unit: 1, mid: 1, x: 20, y: 30 }, { unit: 1, mid: 2, x: 23, y: 36 }] }, { terrain: ctx });
  assert.ok(r.warnings.some((w) => /^Crew1: .*end.* solid terrain/.test(w)), JSON.stringify(r.warnings));
});

test("during deployment, a fix_unit after a unit is deployed onto terrain it may not end on keeps the warning", () => {
  const ctx = E.terrainContext([], [{ kind: "solid", polygon: [[15, 0], [17, 0], [17, 20], [15, 20]] }]);
  const d = E.upgradeState({ version: 2, board: { width: 44, height: 60 }, setup: { players: { p1: { role: "attacker" }, p2: { role: "defender" } } }, units: [inf(1, "p1", 10, 10, 1), inf(2, "p1", 0, 0, 2, { locationState: "undeployed" })] });
  const s = E.apply(d, { type: "start_deployment", attacker: "p1" }).state;
  assert.ok(E.deploymentStatus(s).active);
  const r = E.applyAll(s, [{ type: "deploy", unit: 2, action: "deploy", x: 16, y: 10 }, { type: "fix_unit", unit: 2, positions: [{ unit: 2, mid: 1, x: 16, y: 10 }, { unit: 2, mid: 2, x: 16, y: 11.5 }] }], { terrain: ctx });
  assert.ok(r.warnings.some((w) => /^Crew2: .*solid terrain/.test(w)), JSON.stringify(r.warnings));
});
