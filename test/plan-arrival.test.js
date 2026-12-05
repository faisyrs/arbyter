// Planning an arrival: where a unit dropping in, walking on or disembarking can be set up nearest a goal, or with sight
// of a unit, within the limits the location action holds it to.
import { test } from "node:test";
import assert from "node:assert/strict";
import * as E from "../js/engine.js";

const inf = (id, side, x, y, models, extra = {}) => ({
  id, name: "Crew" + id, side, x, y, angle: 0, move: 6, bonus: 0, footprint: { kind: "base", w: 32, l: 32 }, locationState: "deployed",
  keywords: ["INFANTRY"], models: models.map(([mx, my], i) => ({ mid: i + 1, x: mx, y: my })), ...extra,
});
const row = (n) => Array.from({ length: n }, (_, i) => [(i - (n - 1) / 2) * 1.4, 0]);
// A 4″ x 2.8″ transport hull against the left edge: x 1..5, y 28.6..31.4.
const carrier = (extra = {}) => inf(9, "p1", 3, 30, [[0, 0]], { name: "Carrier", vehicle: true, transport: true, keywords: ["VEHICLE", "TRANSPORT"], footprint: { kind: "hull", w: 101.6, l: 71.12 }, ...extra });
const TURN = { round: 2, active: "p1", first: "p1", phase: "movement", started: true };
const game = (units) => {
  const s = E.upgradeState({ version: 2, board: { width: 44, height: 60 }, setup: { players: { p1: { role: "attacker" }, p2: { role: "defender" } } }, units });
  s.turn = { ...TURN };
  for (const u of s.units) if (u.locationState === "deployed") E.resetOrigin(u);
  return s;
};
const walkedOn = { arrivalMethod: "deploy reserves", arrival: { round: 2, active: "p1", phase: "movement" } };
const sq = (x0, y0, x1, y1) => [[x0, y0], [x1, y0], [x1, y1], [x0, y1], [x0, y0]];
const poly = (id, type, box) => ({ feature_id: id, feature_type: type, geometry: { type: "Polygon", coordinates: [sq(...box)] } });
const polys = (u) => u.models.filter((m) => !m.slain).map((m) => E.modelPolygon(u, m));
const W = 44, H = 60;

/** The plan's placement applied with the location action (and any further changes it lists): the state after, and the
    warnings the action gave. */
const arrive = (s, plan, ctx) => {
  const r = E.applyAll(s, plan.placement.changes, { terrain: ctx });
  return { state: r.state, warnings: r.warnings };
};
const timed = (f) => { const t = Date.now(), v = f(); return { v, ms: Date.now() - t }; };

test("a drop-in near an enemy ends more than 8″ from every enemy model, and the lowest charge from there is 9", () => {
  const ctx = E.terrainContext([]);
  const s = game([inf(1, "p1", 0, 0, row(5), { locationState: "reserves" }), inf(2, "p2", 22, 30, row(5))]);
  const { v: plan, ms } = timed(() => E.planArrival(s, 1, "drop in", ctx, { near: 2 }));
  assert.equal(plan.fits, true, plan.reason);
  assert.equal(plan.complete, true);
  assert.ok(plan.distance_left > 8 && plan.distance_left < 9, `distance left ${plan.distance_left}`);
  assert.equal(plan.min_charge, 9);
  assert.equal(plan.reached, false);
  assert.equal(plan.placement.unit, 1);
  assert.equal(plan.placement.action, "drop in");
  assert.ok(!("advance" in plan) && !("min_advance" in plan));
  const { state: t, warnings } = arrive(s, plan, ctx);
  assert.deepEqual(warnings, []);
  const u = t.units.find((v) => v.id === 1), foe = t.units.find((v) => v.id === 2);
  assert.equal(u.locationState, "deployed");
  assert.equal(u.arrivalMethod, "drop in");
  for (const p of polys(u)) for (const q of polys(foe)) assert.ok(E.polyDistance(p, q) > 8, "more than 8″ from every enemy model");
  assert.ok(Math.abs(E.targetDistance(u, E.planTarget(t, 2)).distance - plan.distance_left) < 0.01, "distance_left is the placed unit's distance");
  assert.ok(ms < 2500, `took ${ms} ms`);
  assert.equal(s.units[0].locationState, "reserves", "the state given is not changed");
});

test("a walk-on stays wholly within 6″ of one battlefield edge, as near the goal as that allows", () => {
  const ctx = E.terrainContext([]);
  const s = game([inf(1, "p1", 0, 0, row(5), { locationState: "reserves" })]);
  const plan = E.planArrival(s, 1, "deploy reserves", ctx, { near: { x: 12, y: 30 } });
  assert.equal(plan.fits, true, plan.reason);
  assert.equal(plan.complete, true);
  const { state: t, warnings } = arrive(s, plan, ctx);
  assert.deepEqual(warnings, []);
  const pts = polys(t.units[0]).flat();
  assert.ok(pts.every(([x]) => x <= 6 + 1e-6), "wholly within 6″ of the left edge");
  // The nearest the band allows is 6″ from the point, less the base reaching across the band's line: within a grid step.
  assert.ok(plan.distance_left >= 6 - 1e-6 && plan.distance_left <= 6 + E.PATH_STEP, `distance left ${plan.distance_left}`);
  assert.ok(plan.limited_by.some((l) => l.by === "edge_band"), JSON.stringify(plan.limited_by));
});

test("a disembark from a transport that walked on this turn keeps within 3″ of it and within 6″ of the edge", () => {
  const ctx = E.terrainContext([]);
  const ride = () => inf(1, "p1", 0, 0, row(3), { locationState: "embarked", transportId: 9 });
  const hullOf = (t) => E.modelPolygons(t.units.find((v) => v.id === 9));
  const within3 = (t, u) => polys(u).flat().every((q) => Math.min(...hullOf(t).map((h) => E.pointPoly(q, h))) <= 3 + 1e-6);

  const s = game([carrier(walkedOn), ride()]);
  const plan = E.planArrival(s, 1, "disembark", ctx, { near: { x: 20, y: 30 } });
  assert.equal(plan.fits, true, plan.reason);
  assert.equal(plan.complete, true);
  const { state: t, warnings } = arrive(s, plan, ctx);
  assert.deepEqual(warnings, []);
  const u = t.units.find((v) => v.id === 1);
  assert.equal(u.arrivalMethod, "disembark");
  assert.ok(polys(u).flat().every(([x]) => x <= 6 + 1e-6), "wholly within 6″ of the left edge");
  assert.ok(within3(t, u), "wholly within 3″ of the transport");
  assert.ok(Math.abs(plan.distance_left - 14) <= E.PATH_STEP + 1e-6, `distance left ${plan.distance_left}`);

  // The same transport, not walked on this turn: the 3″ limit alone, so the unit gets 2″ nearer.
  const s2 = game([carrier(), ride()]);
  const plan2 = E.planArrival(s2, 1, "disembark", ctx, { near: { x: 20, y: 30 } });
  assert.equal(plan2.fits, true, plan2.reason);
  const t2 = arrive(s2, plan2, ctx);
  assert.deepEqual(t2.warnings, []);
  assert.ok(within3(t2.state, t2.state.units.find((v) => v.id === 1)));
  assert.ok(Math.abs(plan2.distance_left - 12) <= E.PATH_STEP + 1e-6, `distance left ${plan2.distance_left}`);
});

test("sees alone orders by distance to that unit, and the answer sees it", () => {
  // The enemy stands in a closed chamber of solid walls with one narrow channel running down from it: only spots below
  // the channel's mouth, 18″ away, see it.
  const ctx = E.terrainContext([
    poly("t", "solid", [19, 20, 25, 21.2]), poly("l", "solid", [19, 20, 20.2, 32]), poly("r", "solid", [23.8, 20, 25, 32]),
    poly("bl", "solid", [19, 31, 21.5, 32.2]), poly("br", "solid", [22.5, 31, 25, 32.2]),
    poly("cl", "solid", [20.5, 31, 21.5, 44]), poly("cr", "solid", [22.5, 31, 23.5, 44]),
  ]);
  const s = game([inf(1, "p1", 0, 0, [[0, 0]], { locationState: "reserves" }), inf(2, "p2", 22, 26, [[0, 0]])]);
  // Spots by the walls need fixing, and each is tried before the answer is known to be exact: the MCP's budget.
  const plan = E.planArrival(s, 1, "drop in", ctx, { sees: 2, budgetMs: 5000 });
  assert.equal(plan.fits, true, plan.reason);
  assert.equal(plan.complete, true);
  const { state: t, warnings } = arrive(s, plan, ctx);
  assert.deepEqual(warnings, []);
  const u = t.units.find((v) => v.id === 1);
  assert.deepEqual(E.conditionFailures(t, ctx, u, { must_see: { unit: 2 } }), [], "the placement sees the unit");
  assert.ok(plan.distance_left > 8, "and stays more than 8″ from it");
  assert.equal(plan.min_charge, undefined, "min_charge is for near, not sees");
  // Nearer spots exist that don't see it: the nearest arrival at all is nearer.
  const nearest = E.planArrival(s, 1, "drop in", ctx, { near: 2 });
  assert.ok(nearest.distance_left < plan.distance_left - E.PATH_STEP, `${nearest.distance_left} vs ${plan.distance_left}`);
  // Every spot nearer than the answer (by more than a grid step) that is legal for a drop-in fails to see it.
  const target = E.planTarget(s, 2);
  for (let x = 0.5; x < W; x += 1) for (let y = 0.5; y < H; y += 1) {
    const at = { ...s.units[0], x, y, locationState: "deployed" };
    const d = E.targetDistance(at, target).distance;
    if (d >= plan.distance_left - E.PATH_STEP) continue;
    if (E.placementError(s, s.units[0], { x, y, angle: 0 }, { action: "drop in", enemy: 8 })) continue;
    if (E.endTerrainIssues(ctx, at, x, y, 0).length) continue;
    assert.deepEqual(E.conditionFailures(s, ctx, at, { must_see: { unit: 2 } }), ["must_see"], `(${x}, ${y}) is nearer and sees it`);
  }
});

test("a unit too long to fit beside its transport is arranged afresh, and the changes set every model where planned", () => {
  // Ten models in a row (and a leader beside them) can't stand wholly within 3″ of a 4″ hull in a line, so the plan
  // arranges them. The unit carries an origin from an earlier game turn: it is set up afresh all the same.
  const ctx = E.terrainContext([]);
  for (const leader of [false, true]) {
    const units = [
      { ...carrier(), x: 22 },
      inf(1, "p1", 5, 5, row(10), { locationState: "embarked", transportId: 9 }),
      ...(leader ? [inf(3, "p1", 0, 0, [[0, 0]], { name: "Boss", locationState: "embarked", transportId: 9, attachedTo: 1 })] : []),
    ];
    const s = game(units);
    E.resetOrigin(s.units[1]); // where it stood before it embarked
    const plan = E.planArrival(s, 1, "disembark", ctx, { near: { x: 40, y: 30 } });
    assert.equal(plan.fits, true, plan.reason);
    assert.equal(plan.complete, true);
    // 13″: the point is 16″ from the hull's right side, less the 3″ the unit may stand from it.
    assert.ok(plan.distance_left >= 13 - 1e-6 && plan.distance_left <= 13 + E.PATH_STEP, `distance left ${plan.distance_left}`);
    if (leader) assert.deepEqual(plan.placement.changes.map((c) => c.type), ["location", "fix_unit"], "the leader's unit is rearranged after it is set up");
    else {
      assert.deepEqual(plan.placement.changes.map((c) => c.type), ["location"]);
      assert.equal(plan.placement.models.length, 10);
    }
    const t = E.applyAll(s, plan.placement.changes, { terrain: ctx }).state;
    const group = t.units.filter((v) => v.id !== 9);
    if (leader) for (const p of plan.placement.changes[1].positions) {
      const v = group.find((w) => w.id === p.unit), c = E.modelCenter(v, v.models.find((m) => m.mid === p.mid));
      assert.ok(Math.hypot(c.x - p.x, c.y - p.y) < 1e-6, `${v.name} #${p.mid} stands where planned`);
    }
    for (const v of group) {
      assert.equal(v.locationState, "deployed");
      assert.equal(v.arrivalMethod, "disembark");
      assert.equal(E.placementError(t, { ...v, transportId: 9 }, { x: v.x, y: v.y, angle: v.angle }, { action: "disembark", disembark: 3, engage: 1 }), null, v.name);
    }
    const fix = E.fixUnit(t, 1, ctx);
    assert.equal(fix.ok, true, JSON.stringify(fix.issues));
    assert.equal(fix.moved, false, "nothing left to fix where the changes put it");
    assert.ok(Math.abs(Math.min(...group.map((v) => E.targetDistance(v, E.planTarget(t, { x: 40, y: 30 })).distance)) - plan.distance_left) < 0.01);
  }
});

test("a drop-in beside another enemy keeps more than 8″ from it, as near the goal as that allows", () => {
  // The point is 0.43″ from the enemy's leftmost base: no model may come within 8″ of that base, so the nearest is 8.43″.
  const ctx = E.terrainContext([]);
  const s = game([inf(1, "p1", 0, 0, row(5), { locationState: "reserves" }), inf(2, "p2", 25, 30, row(5))]);
  const { v: plan, ms } = timed(() => E.planArrival(s, 1, "drop in", ctx, { near: { x: 22, y: 30 } }));
  assert.equal(plan.fits, true, plan.reason);
  assert.equal(plan.complete, true, `complete within the default budget (${ms} ms)`);
  assert.ok(plan.distance_left >= 8.43 - 0.01 && plan.distance_left <= 8.43 + E.PATH_STEP, `distance left ${plan.distance_left}`);
  assert.ok(plan.limited_by.some((l) => l.by === "models"), JSON.stringify(plan.limited_by));
  assert.equal(plan.min_charge, undefined);
  const { state: t, warnings } = arrive(s, plan, ctx);
  assert.deepEqual(warnings, []);
  for (const p of polys(t.units[0])) for (const q of polys(t.units[1])) assert.ok(E.polyDistance(p, q) > 8);
});

test("a unit with a leader drops in as one location change when nothing needs fixing", () => {
  const ctx = E.terrainContext([]);
  const s = game([
    inf(1, "p1", 0, 0, row(5), { locationState: "reserves" }),
    inf(3, "p1", 0, 0, [[0, 0]], { name: "Boss", locationState: "reserves", attachedTo: 1 }),
    inf(4, "p1", 22, 30, row(3)),
  ]);
  const plan = E.planArrival(s, 1, "drop in", ctx, { near: 4 });
  assert.equal(plan.fits, true, plan.reason);
  assert.equal(plan.complete, true);
  assert.equal(plan.distance_left, 0, "within 1″ of the friendly unit");
  assert.deepEqual(plan.placement.changes.map((c) => c.type), ["location"]);
  const { state: t, warnings } = arrive(s, plan, ctx);
  assert.deepEqual(warnings, []);
  for (const id of [1, 3]) assert.equal(t.units.find((v) => v.id === id).locationState, "deployed");
  const fix = E.fixUnit(t, 1, ctx);
  assert.equal(fix.ok && !fix.moved, true, "nothing to fix");
});

test("an arrival out of time is incomplete and never says it doesn't fit; one with no room says so", () => {
  const ctx = E.terrainContext([]);
  const s = game([inf(1, "p1", 0, 0, row(5), { locationState: "reserves" }), inf(2, "p2", 22, 30, row(5))]);
  const late = E.planArrival(s, 1, "drop in", ctx, { near: 2, budgetMs: 0 });
  assert.equal(late.complete, false);
  assert.equal(late.fits, null);
  // A transport in mid-table that walked on this turn: nowhere within 3″ of it is within 6″ of an edge.
  const s2 = game([{ ...carrier(walkedOn), x: 22 }, inf(1, "p1", 0, 0, row(3), { locationState: "embarked", transportId: 9 })]);
  const none = E.planArrival(s2, 1, "disembark", ctx, { near: { x: 30, y: 30 } });
  assert.equal(none.complete, true);
  assert.equal(none.fits, false);
  assert.match(none.reason, /within 3″ of Carrier and 6″ of a battlefield edge/);
});

test("an arrival keeps to its time even while a unit is being rearranged", () => {
  // Ten models in a row can't stand wholly within 3″ of a 4″ hull: every spot needs Fix Unit, and the clock is
  // checked inside it, not only between spots.
  const ctx = E.terrainContext([]);
  const s = game([{ ...carrier(), x: 22 }, inf(1, "p1", 5, 5, row(10), { locationState: "embarked", transportId: 9 })]);
  const full = timed(() => E.planArrival(s, 1, "disembark", ctx, { near: { x: 40, y: 30 } }));
  assert.equal(full.v.complete, true);
  const budgetMs = Math.max(5, Math.floor(full.ms / 4));
  const { v, ms } = timed(() => E.planArrival(s, 1, "disembark", ctx, { near: { x: 40, y: 30 }, budgetMs }));
  assert.ok(ms <= budgetMs * 1.5 + 50, `took ${ms} ms on a ${budgetMs} ms budget (${full.ms} ms in full)`);
  if (!v.complete) assert.notEqual(v.fits, false, "out of time, it never says nothing fits");
});

test("an arrival planned a slice at a time, resuming from its progress, gives the answer it gives in one go", () => {
  // Ten models beside a transport: every spot near the goal needs Fix Unit, so slices stop inside fixes too.
  const ctx = E.terrainContext([]);
  const s = game([{ ...carrier(), x: 22, y: 45 }, inf(1, "p1", 5, 5, row(10), { locationState: "embarked", transportId: 9 })]);
  const near = { x: 40, y: 45 };
  const whole = timed(() => E.planArrival(s, 1, "disembark", ctx, { near }));
  assert.equal(whole.v.complete, true);
  assert.equal(whole.v.progress, undefined, "a complete plan has no progress to carry on");
  let resume = null, plan, calls = 0;
  do {
    plan = E.planArrival(structuredClone(s), 1, "disembark", ctx, { near, budgetMs: Math.max(20, Math.ceil(whole.ms * 0.6)), resume });
    resume = plan.progress ? JSON.parse(JSON.stringify(plan.progress)) : null; // as the token carries it
    calls++;
  } while (resume && calls < 20);
  assert.ok(calls >= 2, "cut short at least once");
  assert.equal(plan.complete, true, JSON.stringify(plan));
  assert.equal(plan.distance_left, whole.v.distance_left);
  assert.deepEqual(plan.placement, whole.v.placement);
});

test("the bound that skips an arrival's thorough search is never nearer the goal than a placement the plan finds", () => {
  // Walk-ons and disembarks beside enemy lines and friendly bases, oval and round bases, at goals all round them.
  const ctx = E.terrainContext([]);
  const oval = { footprint: { kind: "base", w: 75, l: 42 } };
  const cases = [];
  for (const [gx, gy] of [[7, 30], [3, 20], [4, 44], [20, 4], [40, 50]]) {
    cases.push(["deploy reserves", game([inf(1, "p1", 0, 0, [[-1.54, -0.89], [1.54, -0.89], [-1.54, 0.89]], { ...oval, locationState: "reserves" }),
      inf(2, "p2", 9, 30, [[0, -6], [0, -3], [0, 0], [0, 3], [0, 6]]), inf(3, "p1", 3, 50, [[0, 0], [1.4, 0]])]), { x: gx, y: gy }]);
  }
  cases.push(["disembark", game([{ ...carrier(), x: 22, y: 45 }, inf(1, "p1", 5, 5, row(4), { locationState: "embarked", transportId: 9 }), inf(2, "p2", 22, 50, row(3))]), { x: 22, y: 52 }]);
  for (const [how, s, near] of cases) {
    let bound = null;
    // Worked out at the start, with the whole budget ahead; any placement found, complete or not, is legal.
    const plan = E.planArrival(s, 1, how, ctx, { near, budgetMs: 3000, inspect: ({ tightBound }) => { bound = tightBound(); } });
    assert.equal(plan.fits, true, JSON.stringify([how, near, plan.reason]));
    assert.equal(typeof bound, "number");
    assert.ok(bound <= plan.distance_left + 1e-9, `${how} toward ${JSON.stringify(near)}: bound ${bound} over the answer ${plan.distance_left}`);
  }
});

test("an arrival needs near or sees", () => {
  const s = game([inf(1, "p1", 0, 0, row(3), { locationState: "reserves" })]);
  assert.throws(() => E.planArrival(s, 1, "drop in", E.terrainContext([]), {}), /plan_arrival needs near or sees/);
});

test("an arrival planned with a fix_unit applies without warnings: the set-up is checked where the fix leaves it", () => {
  const ctx = E.terrainContext([]);
  const boss = (extra) => inf(3, "p1", 0, 0, [[0, 0]], { name: "Boss", attachedTo: 1, ...extra });
  const off = game([{ ...carrier(), x: 22 }, inf(1, "p1", 5, 5, row(10), { locationState: "embarked", transportId: 9 }), boss({ locationState: "embarked", transportId: 9 })]);
  const drop = game([inf(1, "p1", 0, 0, row(10), { locationState: "reserves" }), boss({ locationState: "reserves" }), inf(2, "p2", 22, 30, row(5)), inf(5, "p2", 10, 15, row(5))]);
  for (const [label, s, plan] of [["disembark", off, E.planArrival(off, 1, "disembark", ctx, { near: { x: 40, y: 30 } })], ["drop in", drop, E.planArrival(drop, 1, "drop in", ctx, { near: 2 })]]) {
    assert.equal(plan.fits, true, label + ": " + plan.reason);
    assert.deepEqual(plan.placement.changes.map((c) => c.type), ["location", "fix_unit"], label + ": the leader's unit is rearranged");
    assert.deepEqual(arrive(s, plan, ctx).warnings, [], label);
  }
});
