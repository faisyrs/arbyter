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

test("unit candidates come nearest the target first, then with the smallest turn", () => {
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
  assert.equal(first[0].angle, 0, "among spots that reach it, the unit's own facing comes first");
});

/** The candidates' full output against measuring every square and facing and sorting by (distance, turn). */
const sameAsBruteForce = (s, u, target, boxes, facings, measure = (x, y, angle) => E.targetDistance({ ...u, x, y, angle }, target).distance) => {
  const got = [...E.unitCandidates(s, u, target, { boxes, facings })];
  const all = [], a0 = u.angle ?? 0;
  for (let x = 0; x <= 44; x += 0.5) for (let y = 0; y <= 60; y += 0.5) {
    if (!boxes.some((b) => x >= b.x0 && x <= b.x1 && y >= b.y0 && y <= b.y1)) continue;
    for (const angle of facings) all.push({ x, y, angle, distance: measure(x, y, angle) });
  }
  all.sort((a, b) => a.distance - b.distance || turnFrom(a.angle, a0) - turnFrom(b.angle, a0));
  assert.equal(got.length, all.length, "every square once, each facing once (overlapping boxes don't repeat a square)");
  got.forEach((c, i) => {
    assert.ok(Math.abs(c.distance - all[i].distance) < 1e-6, `candidate ${i}: ${c.distance} is not ${all[i].distance}`);
    if (i) assert.ok(c.distance > got[i - 1].distance + 1e-6 || turnFrom(c.angle, a0) >= turnFrom(got[i - 1].angle, a0), `candidate ${i}: a bigger turn came first`);
  });
  return got;
};

test("unit candidates are the same as sorting every square and facing", () => {
  const s = game([line(1, "p1", 10, 20, 3), line(2, "p2", 10, 10, 1)]), u = s.units[0];
  const boxes = [{ x0: 8, y0: 14, x1: 11, y1: 16 }, { x0: 10, y0: 15, x1: 12.2, y1: 17 }];
  sameAsBruteForce(s, u, E.planTarget(s, 2, []), boxes, [0, 90, 180, 270, 45]);
});

test("among candidates that reach the target, the smallest turn comes first", () => {
  const features = objective(22, 30);
  const s = game([line(1, "p1", 22, 38, 3, { angle: 30 })]), u = s.units[0];
  const got = sameAsBruteForce(s, u, E.planTarget(s, { objective: 1 }, features), [{ x0: 20, y0: 31, x1: 24, y1: 35 }], ALL);
  const reached = got.filter((c) => c.distance === 0);
  assert.ok(reached.length > 20, "many candidates reach the objective");
  assert.ok(reached.slice(0, 5).every((c) => c.angle === 30), "the unit's own facing first");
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
