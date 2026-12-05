// Move helpers for a whole unit: where it could stand, nearest the target first, and placing it at one of those spots.
import { test } from "node:test";
import assert from "node:assert/strict";
import * as E from "../js/engine.js";

const line = (id, side, x, y, n = 5, extra = {}) => ({
  id, name: "Crew" + id, side, x, y, angle: 0, move: 6, bonus: 0, footprint: { kind: "base", w: 32, l: 32 }, locationState: "deployed",
  keywords: ["INFANTRY"], models: Array.from({ length: n }, (_, i) => ({ mid: i + 1, x: (i - (n - 1) / 2) * 1.4, y: 0 })), ...extra,
});
const game = (units) => {
  const s = E.upgradeState({ version: 2, board: { width: 44, height: 60 }, setup: { players: { p1: { role: "attacker" }, p2: { role: "defender" } } }, units });
  s.turn = { round: 2, active: "p1", first: "p1", phase: "movement", started: true };
  for (const u of s.units) E.resetOrigin(u);
  return s;
};
const sq = (x0, y0, x1, y1) => [[x0, y0], [x1, y0], [x1, y1], [x0, y1], [x0, y0]];
const objective = (x, y) => [
  { feature_id: "area", feature_type: "terrain_area", geometry: { type: "Polygon", coordinates: [sq(x - 3, y - 3, x + 3, y + 3)] } },
  { feature_id: "o1", feature_type: "centre_objective", geometry: { type: "Point", coordinates: [x, y] } },
];
const turnFrom = (a, b) => Math.abs(((((a - b) % 360) + 540) % 360) - 180);
const take = (it, n) => { const out = []; for (const c of it) { out.push(c); if (out.length >= n) break; } return out; };
const ALL = Array.from({ length: 24 }, (_, k) => k * 15);
/** Each model's centre on the board, by "<unit>:<mid>". */
const centres = (s, ids) => new Map(s.units.filter((v) => ids.includes(v.id)).flatMap((v) => v.models.map((m, i) => [v.id + ":" + (m.mid ?? i + 1), E.modelCenter(v, m)])));
const shifts = (before, after) => [...before].map(([k, c]) => Math.hypot(after.get(k).x - c.x, after.get(k).y - c.y));
const onTerrain = (s, ctx) => s.units.some((u) => E.endTerrainIssues(ctx, u, u.x, u.y).length);

test("unit candidates come nearest the target first, then with the least movement", () => {
  const features = objective(22, 30);
  const s = game([line(1, "p1", 22, 43)]), u = s.units[0];
  const target = E.planTarget(s, { objective: 1 }, features);
  const box = { x0: 16, y0: 31, x1: 28, y1: 44 };
  const first = take(E.unitCandidates(s, u, target, { boxes: [box], facings: ALL }), 50);
  assert.equal(first.length, 50);
  for (let i = 1; i < first.length; i++) assert.ok(first[i].distance >= first[i - 1].distance - 1e-9, `candidate ${i} is nearer than the one before`);
  for (const c of first) {
    assert.ok(c.x >= box.x0 && c.x <= box.x1 && c.y >= box.y0 && c.y <= box.y1, "inside the box");
    assert.equal(c.x % E.PATH_STEP, 0, "on the grid");
    assert.equal(c.y % E.PATH_STEP, 0, "on the grid");
  }
  const d = E.targetDistance({ ...u, x: first[0].x, y: first[0].y, angle: first[0].angle }, target).distance;
  assert.ok(Math.abs(d - first[0].distance) < 1e-9, "distance is targetDistance at the candidate");
  assert.equal(first[0].distance, 0, "a spot in the box reaches the objective");
  const moves = first.filter((c) => c.distance === 0).map((c) => movedMost(s, u, c));
  assert.ok(moves.every((m, i) => !i || m >= moves[i - 1] - 1e-6), "among spots that reach it, the least movement first");
});

/** The furthest any live model of u (alone: attached units move with it the same way) goes, in a straight line, to
    stand at candidate c; 0 for a unit not on the table. */
const movedMost = (s, u, c) => {
  if (!E.isOnTable(u)) return 0;
  const at = { ...u, x: c.x, y: c.y, angle: c.angle };
  return Math.max(...u.models.map((m) => { const a = E.modelCenter(u, m), b = E.modelCenter(at, m); return Math.hypot(a.x - b.x, a.y - b.y); }));
};

/** The candidates' full output against measuring every square and facing and sorting by distance, then (among those
    that reach) the most any model moves, then turn. */
const sameAsBruteForce = (s, u, target, boxes, facings, measure = (x, y, angle) => E.targetDistance({ ...u, x, y, angle }, target).distance) => {
  const got = [...E.unitCandidates(s, u, target, { boxes, facings })];
  const all = [], a0 = u.angle ?? 0;
  for (let x = 0; x <= 44; x += 0.5) for (let y = 0; y <= 60; y += 0.5) {
    if (!boxes.some((b) => x >= b.x0 && x <= b.x1 && y >= b.y0 && y <= b.y1)) continue;
    for (const angle of facings) all.push({ x, y, angle, distance: measure(x, y, angle) });
  }
  const moveOf = (c) => movedMost(s, u, c);
  const reachedMove = (c) => (c.distance === 0 ? moveOf(c) : 0);
  all.sort((a, b) => a.distance - b.distance || reachedMove(a) - reachedMove(b) || turnFrom(a.angle, a0) - turnFrom(b.angle, a0));
  assert.equal(got.length, all.length, "every square once, each facing once (overlapping boxes don't repeat a square)");
  got.forEach((c, i) => {
    assert.ok(Math.abs(c.distance - all[i].distance) < 1e-6, `candidate ${i}: ${c.distance} is not ${all[i].distance}`);
    if (i && c.distance === 0 && got[i - 1].distance === 0) assert.ok(moveOf(c) >= moveOf(got[i - 1]) - 1e-6, `candidate ${i}: a bigger move came first`);
    else if (i && c.distance <= got[i - 1].distance + 1e-6) assert.ok(turnFrom(c.angle, a0) >= turnFrom(got[i - 1].angle, a0), `candidate ${i}: a bigger turn came first`);
  });
  return got;
};

test("unit candidates are the same as sorting every square and facing", () => {
  const s = game([line(1, "p1", 10, 20, 3), line(2, "p2", 10, 10, 1)]), u = s.units[0];
  const boxes = [{ x0: 8, y0: 14, x1: 11, y1: 16 }, { x0: 10, y0: 15, x1: 12.2, y1: 17 }];
  sameAsBruteForce(s, u, E.planTarget(s, 2, []), boxes, [0, 90, 180, 270, 45]);
});

test("among candidates that reach the target, the least movement comes first", () => {
  const features = objective(22, 30);
  const s = game([line(1, "p1", 22, 38, 3, { angle: 30 })]), u = s.units[0];
  const got = sameAsBruteForce(s, u, E.planTarget(s, { objective: 1 }, features), [{ x0: 20, y0: 31, x1: 24, y1: 35 }], ALL);
  const reached = got.filter((c) => c.distance === 0);
  assert.ok(reached.length > 20, "many candidates reach the objective");
  assert.ok(reached[0].y >= 33, "the near edge of the objective first: " + JSON.stringify(reached[0]));
});

test("a unit that already stands where it is going is planned to stay put", () => {
  const features = objective(22, 30), ctx = E.terrainContext(features);
  const s = game([line(1, "p1", 21.3, 29.7, 3, { angle: 20 })]);
  const plan = E.planMove(s, 1, { objective: 1 }, ctx, { features });
  assert.equal(plan.fits, true, plan.reason);
  assert.equal(plan.reached, true);
  const m = plan.placement.moves[0];
  assert.ok(Math.abs(m.x - 21.3) < 1e-9 && Math.abs(m.y - 29.7) < 1e-9, "it stays where it is, off the grid: " + JSON.stringify(m));
  assert.equal(plan.placement.rotation, 20, "facing as it does");
});

test("a unit arriving with an attached leader is measured with the leader beside it", () => {
  const s = game([line(1, "p1", 0, 0, 3, { locationState: "reserves" }), line(2, "p1", 0, 0, 1, { locationState: "reserves", attachedTo: 1 }), line(3, "p2", 10, 30, 1)]);
  const u = s.units[0], target = E.planTarget(s, 3, []);
  const measure = (x, y, angle) => Math.min(...[{ unit: u, x, y, angle }, ...E.attachedPositions(s, u, { x, y, angle })].map((p) => E.targetDistance({ ...p.unit, x: p.x, y: p.y, angle: p.angle }, target).distance));
  sameAsBruteForce(s, u, target, [{ x0: 18, y0: 28, x1: 21, y1: 32 }], [0, 90, 180], measure);
  const [c] = take(E.unitCandidates(s, u, target, { boxes: [{ x0: 20, y0: 30, x1: 20, y1: 30 }], facings: [0] }), 1);
  assert.ok(Math.abs(c.distance - (20 - 1.4 - 0.63 - 0.2 - 0.63 - 0.63 - 10 - 0.63)) < 0.02, "the leader stands to the unit's left, nearer the enemy: " + c.distance);
});

test("an attached leader moves with its unit and counts toward the distance", () => {
  const s = game([line(1, "p1", 20, 30, 3), line(2, "p1", 17.2, 30, 1, { attachedTo: 1 }), { ...line(3, "p2", 10, 30, 1) }]), u = s.units[0];
  const target = E.planTarget(s, 3, []);
  const [c] = take(E.unitCandidates(s, u, target, { boxes: [{ x0: 20, y0: 30, x1: 20, y1: 30 }], facings: [0] }), 1);
  // The leader stands 2.8″ left of the unit's centre, nearer the enemy than any of the unit's own models.
  assert.ok(Math.abs(c.distance - (20 - 2.8 - 10 - 2 * 0.63)) < 0.02, String(c.distance));
  const before = JSON.stringify(s);
  const r = E.placeCandidate(s, u, { x: 24, y: 32, angle: 90 }, target, E.terrainContext([]), () => []);
  assert.equal(JSON.stringify(s), before, "the input state is unchanged");
  const lead = r.state.units.find((v) => v.id === 2);
  assert.ok(Math.abs(lead.x - 24) < 1e-9 && Math.abs(lead.y - (32 - 2.8)) < 1e-9, "the leader keeps its place in the formation, turned with it");
  assert.equal(lead.angle, 90);
  assert.deepEqual(r.positions.map((p) => p.unit).sort(), [1, 1, 1, 2]);
});

test("a candidate with nothing to fix is used as it is", () => {
  const s = game([line(1, "p1", 20, 30)]), u = s.units[0], ctx = E.terrainContext([]);
  const r = E.placeCandidate(s, u, { x: 22, y: 27, angle: 30 }, E.planTarget(s, { x: 22, y: 20 }), ctx, () => []);
  assert.ok(r);
  const v = r.state.units[0];
  assert.deepEqual([v.x, v.y, v.angle], [22, 27, 30]);
  assert.deepEqual(v.models, u.models, "the formation is kept");
  assert.equal(r.positions.length, 5);
  for (const p of r.positions) { const c = E.modelCenter(v, v.models[p.mid - 1]); assert.ok(Math.hypot(c.x - p.x, c.y - p.y) < 1e-9); }
});

test("a candidate overlapping a ruin wall is fixed within tidyMax", () => {
  const wall = { feature_id: "w", feature_type: "dense", catalogue_id: "piece-t", geometry: { type: "Polygon", coordinates: [sq(10, 24.4, 30, 24.8)] } };
  const ctx = E.terrainContext([wall]), s = game([line(1, "p1", 20, 30)]), u = s.units[0];
  const cand = { x: 20, y: 25.2, angle: 0 }; // the bases' near edges sit 0.23″ into the wall
  const moved = structuredClone(s);
  Object.assign(moved.units[0], cand);
  assert.ok(onTerrain(moved, ctx), "the formation as it stands touches the wall");
  const r = E.placeCandidate(s, u, cand, E.planTarget(s, { x: 20, y: 20 }), ctx, () => []);
  assert.ok(r, "placed");
  const d = shifts(centres(moved, [1]), centres(r.state, [1]));
  assert.ok(d.every((x) => x <= E.RULESET.tidyMax + 1e-9), "no model shifts more than tidyMax: " + d);
  assert.ok(d.some((x) => x > 0.01), "the models were nudged");
  assert.ok(!onTerrain(r.state, ctx), "off the wall");
  const again = E.fixUnit(r.state, 1, ctx);
  assert.ok(again.ok && !again.moved, "nothing is left to fix: " + again.issues.map((i) => i.text));
});

test("a 10-model unit next to a narrow building gets a free arrangement when the formation can't fit", () => {
  const building = { feature_id: "b", feature_type: "solid", geometry: { type: "Polygon", coordinates: [sq(19, 20, 21, 40)] } };
  const ctx = E.terrainContext([building]), s = game([line(1, "p1", 20, 44, 10, { move: 20 })]), u = s.units[0];
  const cand = { x: 20, y: 30, angle: 0 }; // the 12.6″ line crosses the 2″ wide building
  const moved = structuredClone(s);
  Object.assign(moved.units[0], cand);
  const r = E.placeCandidate(s, u, cand, E.planTarget(s, { x: 20, y: 20 }), ctx, () => []);
  assert.ok(r, "placed");
  const d = shifts(centres(moved, [1]), centres(r.state, [1]));
  assert.ok(d.some((x) => x > E.RULESET.tidyMax + 1e-9), "some model went further than a tidy");
  assert.ok(!onTerrain(r.state, ctx), "off the building");
  const again = E.fixUnit(r.state, 1, ctx);
  assert.ok(again.ok && !again.moved, "nothing is left to fix: " + again.issues.map((i) => i.text));
  assert.ok(E.coherency(r.state, r.state.units[0]).ok, "in coherency");
});

test("a candidate with no legal arrangement is rejected", () => {
  const building = { feature_id: "b", feature_type: "solid", geometry: { type: "Polygon", coordinates: [sq(5, 5, 39, 55)] } };
  const ctx = E.terrainContext([building]), s = game([line(1, "p1", 20, 57)]), u = s.units[0];
  delete u.origin; // no move begun: the models may only be arranged around the spot itself
  assert.equal(E.placeCandidate(s, u, { x: 22, y: 30, angle: 0 }, E.planTarget(s, { x: 22, y: 30 }), ctx, () => []), null);
});

test("a fix that takes the unit back toward where its move began is rejected", () => {
  // Inside the building there is nowhere to stand: fixUnit's free arrangement puts the models back by their origin,
  // about 25″ from the candidate.
  const building = { feature_id: "b", feature_type: "solid", geometry: { type: "Polygon", coordinates: [sq(5, 5, 39, 55)] } };
  const ctx = E.terrainContext([building]), s = game([line(1, "p1", 20, 57)]), u = s.units[0];
  const target = E.planTarget(s, { x: 22, y: 30 });
  const [cand] = take(E.unitCandidates(s, u, target, { boxes: [{ x0: 22, y0: 30, x1: 22, y1: 30 }], facings: [0] }), 1);
  assert.equal(cand.distance, 0);
  const free = E.fixUnit(Object.assign(structuredClone(s), { units: [{ ...structuredClone(u), x: 22, y: 30 }] }), 1, ctx);
  assert.ok(free.ok && free.positions.every((p) => p.y > 50), "the free arrangement drifts back by the origin");
  assert.equal(E.placeCandidate(s, u, cand, target, ctx, () => []), null);
});

test("a fix that ends within a grid step of the candidate's distance is kept", () => {
  const wall = { feature_id: "w", feature_type: "dense", catalogue_id: "piece-t", geometry: { type: "Polygon", coordinates: [sq(10, 24.4, 30, 24.8)] } };
  const ctx = E.terrainContext([wall]), s = game([line(1, "p1", 20, 30)]), u = s.units[0];
  const target = E.planTarget(s, { x: 20, y: 20 });
  const cand = { x: 20, y: 25.2, angle: 0 };
  const r = E.placeCandidate(s, u, cand, target, ctx, () => []);
  assert.ok(r, "placed");
  const after = Math.min(...r.state.units.map((v) => E.targetDistance(v, target).distance));
  const before = E.targetDistance({ ...u, ...cand }, target).distance;
  assert.ok(after > before && after <= before + E.PATH_STEP, `${before} -> ${after}`);
});

/* ---------- planMove ---------- */

/** Apply a plan's moves to a copy of the state, as the AI would propose them. */
const applyPlan = (s, plan, ctx) => E.applyAll(s, plan.placement.moves, { terrain: ctx }).state;
/** Every model of the planned units stands where the plan's routes end, and every unit's move passes moveCheck. */
const assertLands = (s, plan, ctx) => {
  const after = applyPlan(s, plan, ctx);
  const ids = plan.placement.moves.map((m) => m.unit);
  const units = ids.map((id) => after.units.find((v) => v.id === id));
  const before = ids.flatMap((id) => { const v = s.units.find((w) => w.id === id); return v.models.map((m) => E.modelCenter(v, m)); });
  const now = units.flatMap((v) => v.models.map((m) => E.modelCenter(v, m)));
  assert.equal(plan.placement.model_routes.length, now.length, "a route per model, members included");
  plan.placement.model_routes.forEach((r, k) => {
    const end = r.length ? r[r.length - 1] : [before[k].x, before[k].y];
    assert.ok(Math.hypot(now[k].x - end[0], now[k].y - end[1]) < 0.01, `model ${k + 1} ends where its route ends`);
  });
  for (const v of units) assert.deepEqual(E.moveCheck(after, v, ctx).issues, [], v.name + " moves legally");
  return after;
};

test("a move uses the whole allowance toward the target", () => {
  const features = objective(22, 20), ctx = E.terrainContext(features);
  const s = game([line(1, "p1", 22, 23 + 10 + 0.63, 3)]), before = JSON.stringify(s);
  const t0 = Date.now(), plan = E.planMove(s, 1, { objective: 1 }, ctx, { features, budgetMs: 8000 });
  assert.equal(JSON.stringify(s), before, "the state is unchanged");
  assert.equal(plan.fits, true);
  assert.equal(plan.complete, true);
  assert.ok(Math.abs(plan.distance_left - 4) <= 0.5, "distance left " + plan.distance_left);
  assert.equal(plan.reached, false);
  assert.ok(plan.limited_by.some((l) => l.by === "allowance"), JSON.stringify(plan.limited_by));
  assert.equal(plan.min_charge, undefined, "only toward an enemy unit");
  assert.ok(plan.min_advance === 4 || plan.min_advance === 5, "about 4″ more reaches: " + plan.min_advance);
  assert.deepEqual(plan.advance.map((a) => a.roll), Array.from({ length: plan.min_advance }, (_, k) => k + 1), "rolls up to min_advance");
  plan.advance.forEach((a) => assert.equal(a.distance_left, E.planMove(s, 1, { objective: 1 }, ctx, { features, advanceRoll: a.roll, budgetMs: 8000 }).distance_left));
  assertLands(s, plan, ctx);
});

test("hide_from limits the move and reports the gain", () => {
  // A solid block off to the right hides the unit from the enemy beyond it only in its shadow, which lies further back.
  const block = { feature_id: "blk", feature_type: "solid", geometry: { type: "Polygon", coordinates: [sq(30, 40, 33, 52)] } };
  const ctx = E.terrainContext([block]);
  const s = game([line(1, "p1", 22, 46, 1), line(2, "p2", 42, 34, 1)]);
  const open = E.planMove(s, 1, { x: 22, y: 20 }, ctx, {});
  const hidden = E.planMove(s, 1, { x: 22, y: 20 }, ctx, { conditions: { hide_from: [2] } });
  assert.equal(hidden.fits, true);
  assert.ok(hidden.distance_left >= open.distance_left + 2, `${open.distance_left} -> ${hidden.distance_left}`);
  const lim = hidden.limited_by.find((l) => l.by === "hide_from");
  assert.ok(lim && lim.gain >= 2, JSON.stringify(hidden.limited_by));
  const after = assertLands(s, hidden, ctx);
  assert.deepEqual(E.conditionFailures(after, ctx, after.units[0], { hide_from: [2] }), [], "the placement is hidden");
});

test("the lowest Advance roll that reaches", () => {
  const features = objective(22, 20), ctx = E.terrainContext(features);
  const s = game([line(1, "p1", 22, 23 + 9 + 0.63, 1)]);
  const plan = E.planMove(s, 1, { objective: 1 }, ctx, { features });
  assert.ok(plan.min_advance === 3 || plan.min_advance === 4, "min_advance " + plan.min_advance);
  assert.equal(plan.advance.find((a) => a.distance_left === 0).roll, plan.min_advance);
  assert.deepEqual(plan.advance.map((a) => a.roll), Array.from({ length: plan.min_advance }, (_, k) => k + 1), "rolls up to min_advance, no further");
  assert.ok(plan.advance[0].distance_left > 0);
  const rolled = E.planMove(s, 1, { objective: 1 }, ctx, { features, advanceRoll: plan.min_advance });
  assert.equal(rolled.distance_left, 0, "planned with that roll, the move reaches");
  assert.equal(rolled.advance, undefined, "no table once the roll is known");
});

test("the Advance table matches a plan made with each roll, near an objective in a ruin", () => {
  // A ruin wall runs across the objective: a plain move falls short, and the rolls that reach need the bases tidied off
  // the wall, which only a larger allowance allows.
  const wall = { feature_id: "w", feature_type: "dense", catalogue_id: "piece-t", geometry: { type: "Polygon", coordinates: [sq(12, 22.6, 32, 23)] } };
  const features = [...objective(22, 20), wall], ctx = E.terrainContext(features);
  const s = game([line(1, "p1", 22, 32, 3)]);
  const plan = E.planMove(s, 1, { objective: 1 }, ctx, { features, budgetMs: 8000 });
  assert.equal(plan.complete, true);
  const each = [1, 2, 3, 4, 5, 6].map((roll) => E.planMove(s, 1, { objective: 1 }, ctx, { features, advanceRoll: roll, budgetMs: 8000 }).distance_left);
  assert.equal(plan.min_advance, each.indexOf(0) + 1);
  assert.deepEqual(plan.advance.map((a) => a.distance_left), each.slice(0, plan.min_advance), "a prefix ending at min_advance, each as planned with that roll");
  assert.ok(plan.min_advance > 1, "a small roll falls short: " + JSON.stringify(each));
});

test("every Advance table entry is the plan made with that roll, over ruin-wall variants", () => {
  // Walls across and before the objective, each plan within the default budget.
  const wallAt = (id, y) => ({ feature_id: id, feature_type: "dense", catalogue_id: "piece-t", geometry: { type: "Polygon", coordinates: [sq(12, y, 32, y + 0.4)] } });
  const variants = [[3, 22.6, 33], [5, 22.6, 31], [3, 23.4, 31], [5, 24.2, 33]];
  for (const [n, wy, sy] of variants) {
    const features = [...objective(22, 20), wallAt("w", wy)], ctx = E.terrainContext(features);
    const s = game([line(1, "p1", 22, sy, n)]), opts = { features, budgetMs: 8000 }, name = JSON.stringify([n, wy, sy]);
    const plan = E.planMove(s, 1, { objective: 1 }, ctx, opts);
    assert.equal(plan.complete, true, name);
    const each = plan.advance.map((a) => E.planMove(s, 1, { objective: 1 }, ctx, { ...opts, advanceRoll: a.roll }).distance_left);
    assert.deepEqual(plan.advance.map((a) => a.distance_left), each, name);
    assert.equal(plan.min_advance, each.indexOf(0) + 1 || null, name + ": min_advance is the first roll that reaches");
    if (plan.min_advance == null) assert.equal(plan.advance.length, 6, name);
  }
});

test("two ruin walls too close to stand between: out of time, the plan never says it doesn't fit", () => {
  // Proving no spot between the walls fits can take longer than the default budget.
  const wallAt = (id, y) => ({ feature_id: id, feature_type: "dense", catalogue_id: "piece-t", geometry: { type: "Polygon", coordinates: [sq(12, y, 32, y + 0.4)] } });
  const features = [...objective(22, 20), wallAt("w", 23.4), wallAt("v", 25)], ctx = E.terrainContext(features);
  const s = game([line(1, "p1", 22, 32, 5)]);
  const plan = E.planMove(s, 1, { objective: 1 }, ctx, { features });
  assert.notEqual(plan.fits, false, "out of time is never fits: false");
  const four = E.planMove(s, 1, { objective: 1 }, ctx, { features, advanceRoll: 4, budgetMs: 8000 });
  assert.equal(four.complete, true);
  assert.equal(four.distance_left, 0, "past both walls takes a 4");
});

test("no placement ends nearer than the bound a re-run is skipped by", () => {
  // A model pressed against a ruin wall it may cross but not end on stands off the grid, nearer than any grid pose
  // clear of the wall.
  const wall = (y0, y1) => ({ feature_id: "w", feature_type: "dense", catalogue_id: "piece-t", geometry: { type: "Polygon", coordinates: [sq(12, y0, 32, y1)] } });
  const bounded = (s, toward, features, roll, window) => {
    let out;
    E.planMove(s, 1, toward, E.terrainContext(features), { features, budgetMs: 60000, inspect: ({ nearestStand, accepted }) => {
      const bound = nearestStand(roll);
      out = { bound, accepted: accepted(roll, bound + window) };
    } });
    return out;
  };
  for (const sy of [34.4, 34.6, 34.9, 34.95]) {
    const { bound, accepted } = bounded(game([line(1, "p1", 22, sy, 1)]), { x: 22, y: 20 }, [wall(24.3, 27.3)], 1, 1);
    assert.ok(accepted.length > 0, "placements near the bound are tried");
    for (const d of accepted) assert.ok(bound <= d + 1e-9, `start y ${sy}: a placement ${d} is nearer than the bound ${bound}`);
  }
  // A unit whose Advance takes it against the wall's far side reaches the objective: the bound must allow that.
  const features = [...objective(22, 24.3), wall(20, 27.3)], s = game([line(1, "p1", 22, 34.9, 3)]);
  const { bound } = bounded(s, { objective: 1 }, features, 4, 0);
  assert.equal(E.planMove(s, 1, { objective: 1 }, E.terrainContext(features), { features, advanceRoll: 4, budgetMs: 8000 }).distance_left, 0);
  assert.ok(bound <= 0, "a placement reaches; the bound is " + bound);
  // A friend counts as reached within 1″: vehicles turned against a thin solid wall, off the grid, reach the friend
  // beyond it while every grid pose they reach is more than 1″ off.
  const thin = { feature_id: "blk", feature_type: "solid", geometry: { type: "Polygon", coordinates: [sq(4, 34.8, 40, 35.6)] } };
  const near = game([line(1, "p1", 22, 40, 3, { keywords: ["VEHICLE"] }), line(2, "p1", 22, 34.1, 1)]);
  const friend = bounded(near, 2, [thin], null, 0.6);
  assert.ok(friend.accepted.some((d) => d === 0), "a placement reaches the friend");
  for (const d of friend.accepted) assert.ok(friend.bound <= d + 1e-9, `toward a friend: a placement ${d} is nearer than the bound ${friend.bound}`);
});

test("an Advance table entry lifts the checks a rule lifts only on an Advance", () => {
  // A vehicle can't cross the solid block; its rule lets it do so when it Advances, but not on a plain move.
  const rule = { name: "Over", summary: "Explicit.", lifts: ["cross_solid:advance"] };
  const block = { feature_id: "blk", feature_type: "solid", geometry: { type: "Polygon", coordinates: [sq(4, 32, 40, 34)] } };
  const s = game([line(1, "p1", 22, 38, 1, { keywords: ["VEHICLE"] })]), ctx = E.terrainContext([block]), to = { x: 22, y: 20 };
  const plan = E.planMove(s, 1, to, ctx, { rulesOf: () => [rule], budgetMs: 8000 });
  assert.equal(plan.complete, true);
  assert.equal(plan.distance_left, E.planMove(s, 1, to, ctx, {}).distance_left, "the plain move is not lifted");
  plan.advance.forEach((a) => {
    const rolled = E.planMove(s, 1, to, ctx, { rulesOf: () => [rule], advanceRoll: a.roll });
    assert.equal(a.distance_left, rolled.distance_left, "roll " + a.roll);
    assert.ok(rolled.distance_left < E.planMove(s, 1, to, ctx, { advanceRoll: a.roll }).distance_left, "the rule takes roll " + a.roll + " past the block");
  });
});

test("must_see counts the models of the unit and its leader together", () => {
  const s = game([line(1, "p1", 20, 40, 3), line(2, "p1", 17.2, 40, 1, { attachedTo: 1 }), line(3, "p2", 20, 20, 1)]);
  const plan = E.planMove(s, 1, { x: 20, y: 30 }, E.terrainContext([]), { conditions: { must_see: { unit: 3, at_least: 4 } }, budgetMs: 8000 });
  assert.equal(plan.fits, true, plan.reason);
  assert.ok(!plan.limited_by.some((l) => l.by === "must_see"));
  const five = E.planMove(s, 1, { x: 20, y: 30 }, E.terrainContext([]), { conditions: { must_see: { unit: 3, at_least: 5 } }, budgetMs: 10000 });
  assert.equal(five.fits, false, "four models can't make five"); // proving it tries every spot: time to finish
});

test("min_charge from 8.01″ is 9", () => {
  // Straight ahead, a full 6″ move ends 8.01″ from the enemy, edge to edge.
  const s = game([line(1, "p1", 22, 40, 1), line(2, "p2", 22, 40 - 6 - 8.01 - 1.26, 1)]), ctx = E.terrainContext([]);
  const plan = E.planMove(s, 1, 2, ctx, {});
  assert.ok(Math.abs(plan.distance_left - 8.01) < 0.005, String(plan.distance_left));
  assert.equal(plan.min_charge, 9);
  assert.equal(plan.reached, false);
});

test("an attached leader moves with its unit", () => {
  const features = objective(30, 22), ctx = E.terrainContext(features);
  const s = game([line(1, "p1", 20, 40, 3), line(2, "p1", 17.2, 40, 1, { attachedTo: 1 })]);
  const plan = E.planMove(s, 1, { objective: 1 }, ctx, { features });
  assert.equal(plan.fits, true);
  assert.deepEqual(plan.placement.moves.map((m) => m.unit), [1, 2], "one move per member");
  assert.notEqual(plan.placement.rotation, 0, "the formation turns toward the objective, the leader with it");
  assert.equal(plan.placement.moves[1].rotation, plan.placement.rotation);
  assert.equal(plan.placement.model_routes.length, 4, "the leader's model has a route too");
  const after = assertLands(s, plan, ctx);
  const lead = after.units.find((v) => v.id === 2), was = s.units.find((v) => v.id === 2);
  assert.ok(Math.hypot(lead.x - was.x, lead.y - was.y) > 4, "the leader moved with the unit");
  assert.equal(E.coherency(after, after.units[0]).ok, true, "the unit and its leader stay together");
});

test("a placement fixed off a ruin wall lands as planned", () => {
  // A full 6″ puts the bases 0.43″ into the wall; the tidy pushes them back out, still nearer than any clean spot.
  const wall = { feature_id: "w", feature_type: "dense", catalogue_id: "piece-t", geometry: { type: "Polygon", coordinates: [sq(10, 24.4, 30, 24.8)] } };
  const ctx = E.terrainContext([wall]), s = game([line(1, "p1", 20, 31)]);
  const plan = E.planMove(s, 1, { x: 20, y: 20 }, ctx, { budgetMs: 8000 });
  assert.equal(plan.fits, true);
  assert.ok(plan.distance_left > 4.37 && plan.distance_left < 4.87, "the tidied spot: " + plan.distance_left);
  assert.ok(plan.limited_by.some((l) => l.by === "terrain"), "the wall pushed it back: " + JSON.stringify(plan.limited_by));
  const after = assertLands(s, plan, ctx);
  assert.equal(E.endTerrainIssues(ctx, after.units[0], after.units[0].x, after.units[0].y).length, 0, "off the wall");
});

test("another unit in the way shows in limited_by", () => {
  const s = game([line(1, "p1", 22, 40, 3), line(3, "p1", 22, 34, 5)]), ctx = E.terrainContext([]);
  const plan = E.planMove(s, 1, { x: 22, y: 20 }, ctx, { budgetMs: 8000 });
  assert.equal(plan.fits, true);
  assert.equal(plan.min_advance, null, "no roll reaches 20″ off");
  assert.deepEqual(plan.advance.map((a) => a.roll), [1, 2, 3, 4, 5, 6], "with none reaching, every roll");
  assert.ok(plan.limited_by.some((l) => l.by === "models"), JSON.stringify(plan.limited_by));
  assertLands(s, plan, ctx);
});

test("a condition no placement can meet gives fits: false naming it", () => {
  const s = game([line(1, "p1", 22, 40, 1), line(2, "p2", 22, 10, 1)]);
  const plan = E.planMove(s, 1, { x: 22, y: 30 }, E.terrainContext([]), { conditions: { hide_from: "enemies" } });
  assert.equal(plan.fits, false);
  assert.equal(plan.complete, true);
  assert.match(plan.reason, /hide_from/);
  assert.ok(plan.limited_by.some((l) => l.by === "hide_from"));
  assert.equal(plan.placement, undefined);
});

test("a unit that starts engaged gets fits: false with the reason", () => {
  const s = game([line(1, "p1", 20, 30, 1), line(2, "p2", 20, 28.5, 1)]);
  const plan = E.planMove(s, 1, { x: 20, y: 10 }, E.terrainContext([]), {});
  assert.equal(plan.fits, false);
  assert.equal(plan.placement, undefined);
  assert.match(plan.reason, /engagement range of Crew2/);
});

test("a target in a board corner never puts models off the board", () => {
  const s = game([line(1, "p1", 5, 5, 5)]), ctx = E.terrainContext([]);
  const plan = E.planMove(s, 1, { x: 0.2, y: 0.2 }, ctx, {});
  assert.equal(plan.fits, true);
  const after = assertLands(s, plan, ctx);
  for (const poly of E.modelPolygons(after.units[0])) for (const [x, y] of poly) assert.ok(x >= -1e-6 && y >= -1e-6 && x <= 44 + 1e-6 && y <= 60 + 1e-6, `(${x}, ${y}) is off the board`);
});

test("out of time: complete false, never fits false", () => {
  const features = objective(22, 20), ctx = E.terrainContext(features);
  const s = game([line(1, "p1", 22, 40, 5)]);
  const plan = E.planMove(s, 1, { objective: 1 }, ctx, { features, budgetMs: 0 });
  assert.equal(plan.complete, false);
  assert.notEqual(plan.fits, false);
  assert.match(plan.reason, /in time/);
});

test("a hull that turns through a gap is proposed with its turns, and the move has no leg issues", () => {
  // Walls from both board edges leave a 3.4″ gap from x 20 to 23.4; the hull is 4″ across, 2.8″ deep, so it must turn.
  const walls = [[0, 29.5, 20, 30.5], [23.4, 29.5, 44, 30.5]].map((b, i) => ({ feature_id: "w" + i, feature_type: "solid", geometry: { type: "Polygon", coordinates: [sq(...b)] } }));
  const ctx = E.terrainContext(walls);
  const s = game([{ ...line(1, "p1", 21.7, 25, 1), keywords: ["VEHICLE"], vehicle: true, move: 12, footprint: { kind: "hull", w: 101.6, l: 71.12 } }]);
  const plan = E.planMove(s, 1, { x: 21.7, y: 36 }, ctx, { budgetMs: 8000 });
  assert.equal(plan.fits, true, plan.reason);
  const corners = plan.placement.model_routes[0];
  assert.ok(corners.some((p) => p.length === 3 && turnFrom(p[2], 0) >= 60), "the route carries the hull's turn: " + JSON.stringify(corners));
  const r = E.applyAll(s, plan.placement.moves, { terrain: ctx });
  assert.deepEqual(r.warnings, []);
  const u = r.state.units[0];
  assert.deepEqual(E.moveCheck(r.state, u, ctx).issues, [], "no leg issues");
  assert.ok(u.y > 31, "through the gap: " + u.y);
});

test("a move toward itself, toward a unit off the table, or of a unit off the table is refused with a reason", () => {
  const s = game([line(1, "p1", 20, 40, 3), line(2, "p2", 0, 0, 1, { locationState: "reserves" })]), ctx = E.terrainContext([]);
  assert.throws(() => E.planMove(s, 1, 1, ctx, {}), /can't move toward itself/);
  assert.throws(() => E.planMove(s, 1, 2, ctx, {}), /Crew2 is not on the table/);
  assert.throws(() => E.planMove(s, 2, 1, ctx, {}), /Crew2 is not on the table/);
  assert.throws(() => E.planMove(s, 1, "Nobody", ctx, {}), /Unknown target/);
});

test("a unit moving toward its leader's side applies its planned moves without overlap warnings between them", () => {
  const ctx = E.terrainContext([]);
  const s = game([line(1, "p1", 20, 40, 3), line(2, "p1", 17.2, 40, 1, { attachedTo: 1 })]);
  const plan = E.planMove(s, 1, { x: 15, y: 40 }, ctx);
  assert.equal(plan.fits, true, plan.reason);
  const r = E.applyAll(s, plan.placement.moves, { terrain: ctx });
  assert.deepEqual(r.warnings, []);
});

test("members of one unit are checked for overlaps once the whole batch is applied, and still warned when they end overlapping", () => {
  const ctx = E.terrainContext([]);
  const s = game([line(1, "p1", 20, 40, 1), line(2, "p1", 21.5, 40, 1, { attachedTo: 1 })]);
  const swap = [{ type: "move", unit: 1, x: 21.5, y: 40, alone: true }, { type: "move", unit: 2, x: 20, y: 40, alone: true }];
  assert.deepEqual(E.applyAll(s, swap, { terrain: ctx }).warnings, [], "swapping places: each passes through the other's old spot");
  const onto = E.applyAll(s, [{ type: "move", unit: 1, x: 21, y: 40, alone: true }], { terrain: ctx }).warnings;
  assert.deepEqual(onto, ["Crew1 overlaps Crew2"]);
});

test("a plain move that reaches needs no Advance: min_advance is 0 and the Advance table is left out", () => {
  const features = objective(22, 20), ctx = E.terrainContext(features);
  const s = game([line(1, "p1", 22, 23 + 4 + 0.63, 3)]);
  const plan = E.planMove(s, 1, { objective: 1 }, ctx, { features });
  assert.equal(plan.reached, true, JSON.stringify(plan));
  assert.equal(plan.min_advance, 0);
  assert.equal(plan.advance, undefined);
});

test("a unit that has Advanced is planned with its recorded roll, with no Advance table, and another roll is refused", () => {
  const ctx = E.terrainContext([]);
  const s0 = game([line(1, "p1", 22, 50, 3)]);
  const s = E.applyAll(s0, [{ type: "advance", unit: 1, roll: 4 }], { terrain: ctx }).state;
  const plan = E.planMove(s, 1, { x: 22, y: 20 }, ctx);
  assert.equal(plan.fits, true, plan.reason);
  assert.equal(plan.advance, undefined, "no table once the unit has Advanced");
  assert.equal(plan.min_advance, undefined);
  const same = E.planMove(s, 1, { x: 22, y: 20 }, ctx, { advanceRoll: 4 });
  assert.equal(same.distance_left, plan.distance_left, "the recorded roll is the roll planned with");
  assert.ok(Math.abs(plan.distance_left - (50 - 20 - 0.63 - 10)) <= 0.5, "a 10″ move: " + plan.distance_left);
  assert.throws(() => E.planMove(s, 1, { x: 22, y: 20 }, ctx, { advanceRoll: 6 }), /Crew1 has Advanced with a roll of 4, not 6/);
  const r = E.applyAll(s, plan.placement.moves, { terrain: ctx });
  assert.deepEqual(r.warnings, []);
});

test("a unit that has already moved this phase is planned with the allowance it has left, and the plan applies cleanly", () => {
  const ctx = E.terrainContext([]);
  const s0 = game([line(1, "p1", 20, 40, 3)]);
  const startY = E.modelCenter(s0.units[0], s0.units[0].models[0]).y;
  const cases = [
    ["moved 3″", E.applyAll(s0, [{ type: "move", unit: 1, x: 20, y: 37 }], { terrain: ctx }).state, {}, 6],
    ["moved 3″, planned with an Advance of 4", E.applyAll(s0, [{ type: "move", unit: 1, x: 20, y: 37 }], { terrain: ctx }).state, { advanceRoll: 4 }, 10],
    ["Advanced 4, moved 3″", E.applyAll(s0, [{ type: "advance", unit: 1, roll: 4 }, { type: "move", unit: 1, x: 20, y: 37 }], { terrain: ctx }).state, {}, 10],
  ];
  for (const [label, s, opts, whole] of cases) {
    const t0 = Date.now(), plan = E.planMove(s, 1, { x: 20, y: 20 }, ctx, opts), ms = Date.now() - t0;
    assert.equal(plan.fits, true, label + ": " + plan.reason);
    assert.equal(plan.complete, true, label);
    assert.ok(ms < 1500, label + ": " + ms + " ms");
    const first = opts.advanceRoll ? [{ type: "advance", unit: 1, roll: opts.advanceRoll }] : [];
    const r = E.applyAll(s, [...first, ...plan.placement.moves], { terrain: ctx });
    assert.deepEqual(r.warnings, [], label);
    const u = r.state.units[0], y = E.modelCenter(u, u.models[0]).y;
    assert.ok(Math.abs(startY - y - whole) <= 0.5 + 1e-6, `${label}: ${E.round2(startY - y)}″ in all, not ${whole}″`);
    assert.ok(r.applied.at(-1).moved <= whole + 1e-6, label + ": " + JSON.stringify(r.applied));
  }
  // With the whole move used, the plan says so; an Advance would still give it the roll's inches.
  const used = E.applyAll(s0, [{ type: "move", unit: 1, x: 20.2, y: 34 }], { terrain: ctx }).state;
  const plan = E.planMove(used, 1, { x: 20, y: 20 }, ctx);
  assert.equal(plan.fits, false);
  assert.match(plan.reason, /^Crew1 has already moved 6″ of its 6″ allowance this phase/);
  assert.ok(Math.abs(plan.advance[0].distance_left - (34 - 20 - 0.63 - 1)) <= 0.5, JSON.stringify(plan.advance));
});

test("a unit and its leader that went round a wall earlier this phase are planned with what is left after their routes", () => {
  const wall = { feature_id: "w", feature_type: "solid", geometry: { type: "Polygon", coordinates: [sq(18, 38.4, 20.6, 38.8)] } };
  const ctx = E.terrainContext([wall]);
  // Mounted models can't cross solid terrain.
  const s0 = game([line(1, "p1", 20, 40, 1, { keywords: ["MOUNTED"] }), line(2, "p1", 18.6, 40, 1, { attachedTo: 1, keywords: ["MOUNTED"] })]);
  // Each round its side of the wall, where the straight line from the start is blocked.
  const s = E.applyAll(s0, [
    { type: "move", unit: 1, x: 20, y: 37.4, alone: true, model_routes: [[[21.4, 39], [21.4, 38]]] },
    { type: "move", unit: 2, x: 18.6, y: 37.4, alone: true, model_routes: [[[17.2, 39], [17.2, 38]]] },
  ], { terrain: ctx });
  assert.deepEqual(s.warnings, []);
  const spent = s.applied[0].moved;
  assert.ok(spent > 4, "the route is charged, not the 2.6″ straight line: " + spent);
  const plan = E.planMove(s.state, 1, { x: 20, y: 20 }, ctx);
  assert.equal(plan.fits, true, plan.reason);
  assert.equal(plan.complete, true);
  const r = E.applyAll(s.state, plan.placement.moves, { terrain: ctx });
  assert.deepEqual(r.warnings, []);
  // Each charged its route so far plus the planned one; the member with least left uses about all of it.
  assert.ok(r.applied.every((a) => a.moved <= 6 + 1e-6), JSON.stringify(r.applied));
  assert.ok(Math.max(...r.applied.map((a) => a.moved)) >= 5.5, JSON.stringify(r.applied));
});

test("a move planned a slice at a time, its reach grids kept between slices, gives the answer it gives in one go", () => {
  // A hull (every facing searched) and a squad behind a wall, toward a point beyond it, with the Advance table.
  const ctx = E.terrainContext([{ feature_id: "w", feature_type: "solid", geometry: { type: "Polygon", coordinates: [sq(18, 20, 26, 21)] } }]);
  const s = game([line(1, "p1", 22, 26, 5), line(2, "p1", 30, 28, 1, { name: "Hull", vehicle: true, footprint: { kind: "hull", w: 85, l: 65 } })]);
  for (const [unit, toward] of [[1, { x: 22, y: 12 }], [2, { x: 30, y: 16 }]]) {
    const t0 = Date.now(), whole = E.planMove(s, unit, toward, ctx), ms = Date.now() - t0;
    assert.equal(whole.complete, true);
    assert.equal(whole.progress, undefined);
    let resume = null, plan, calls = 0, grids = [];
    do {
      plan = E.planMove(structuredClone(s), unit, toward, ctx, { budgetMs: Math.max(15, Math.ceil(ms * 0.4)), resume });
      calls++;
      if (!plan.progress) break;
      // As the server keeps it: the grids aside, the rest as JSON.
      grids = [...grids.slice(0, plan.progress.gridsFrom), ...plan.progress.grids]; // an unfinished grid is replaced
      const { grids: _, gridsFrom: _f, ...rest } = plan.progress;
      resume = { ...JSON.parse(JSON.stringify(rest)), grids };
    } while (calls < 30);
    assert.ok(calls >= 2, `unit ${unit}: cut short at least once`);
    assert.equal(plan.complete, true, `unit ${unit}: ${JSON.stringify(plan).slice(0, 300)}`);
    assert.deepEqual(plan.placement, whole.placement);
    assert.deepEqual(plan.advance, whole.advance);
    assert.equal(plan.distance_left, whole.distance_left);
  }
});
