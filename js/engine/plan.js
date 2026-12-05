// Engine module: plan. Part of the shared engine (no DOM, no network); js/engine.js is the public entry.
// Movement helpers: what a move or arrival is aiming at, how far a placement is from it, whether a placement meets the
// conditions the AI asked for, where a whole unit could stand, and the move that gets it nearest a goal. Nothing here
// changes the state it is given.
import { RULESET } from "../ruleset.js";
import { EPS, attachedPositions, endTerrainIssues, insidePoly, modelCenter, modelDims, modelPolygon, modelPolygons, modelSight, pointPoly, pointSegment, polyDistance, recentreUnit, rings, round2 } from "./geometry.js";
import { findUnit, unitMembers } from "./datasheets.js";
import { fixUnit } from "./fix.js";
import { PATH_FACINGS, PATH_STEP, reachMap, restoreReachMap, withinReach } from "./pathgrid.js";
import { ENGAGEMENT_RANGE, OBJECTIVE_MARKER_MM, OBJECTIVE_RANGE, allowance, hasEffect, isOnTable } from "./state.js";
import { engagedUnits, markArrival, objectivesFromFeatures, onObjective, placementError, walkedOnThisTurn } from "./board.js";
import { END_ENGAGED_KINDS, legIssues, moveCheck, moveLifts, moveType, routesOf } from "./routes.js";
import { terrainLabels } from "./terrain.js";
import { unitVisibility } from "./firing.js";
import { canonicalArrival } from "./vocabulary.js";

const FRIEND_REACH = 1; // a friendly unit is reached when a model is within this many inches of it
const OBJECTIVE_REACH = OBJECTIVE_RANGE + OBJECTIVE_MARKER_MM / 25.4 / 2; // a marker-only objective: range from its centre

const boxOf = (poly) => {
  let x0 = Infinity, y0 = Infinity, x1 = -Infinity, y1 = -Infinity;
  for (const [x, y] of poly) { if (x < x0) x0 = x; if (x > x1) x1 = x; if (y < y0) y0 = y; if (y > y1) y1 = y; }
  return { x0, y0, x1, y1 };
};
/** A lower bound on the distance between two boxes (0 when they overlap). */
const boxGap = (a, b) => Math.hypot(Math.max(a.x0 - b.x1, b.x0 - a.x1, 0), Math.max(a.y0 - b.y1, b.y0 - a.y1, 0));

/** Objectives for a feature list, worked out once per list. */
const objectiveCache = new WeakMap();
const objectivesOf = (features) => {
  if (!features || !features.length) return [];
  let list = objectiveCache.get(features);
  if (!list) objectiveCache.set(features, (list = objectivesFromFeatures(features)));
  return list;
};

/** Footprints of a unit's models that are still standing; slain models waiting to be removed count for nothing. */
const livePolys = (u) => modelPolygons(u).filter((_, i) => !u.models[i]?.slain);
/** The unit without its slain models (the unit itself when none is slain). */
const alive = (u) => (u.models.some((m) => m.slain) ? { ...u, models: u.models.filter((m) => !m.slain) } : u);
const knownUnit = (state, ref) => {
  const u = findUnit(state, ref);
  if (!u) throw new Error("Unknown unit " + ref);
  return u;
};
/** The unit a condition names, which must stand on the table. */
const tableUnit = (state, ref) => {
  const u = knownUnit(state, ref);
  if (!isOnTable(u)) throw new Error(u.name + " is not on the table");
  return u;
};
/** Refuses conditions naming a unit that is unknown or off the table (must_see, cover_from), before anything is tried. */
const checkConditionUnits = (state, conds) => {
  if (conds.must_see) tableUnit(state, conds.must_see.unit);
  if (conds.cover_from != null) tableUnit(state, conds.cover_from);
};

const shaped = (polys) => ({ polys, boxes: polys.map(boxOf) });

/**
 * What a move or arrival aims at. `ref` is a unit (id or name), `{ objective }` (an objective's id, or its 1-based
 * position in the map's objectives), `{ terrain }` (a terrain label such as A13 or F10, or a feature id) or `{ x, y }`.
 * A unit is a friend when it is on `side` (default: the active side) and an enemy otherwise.
 * Throws "Unknown target ..." for anything that does not exist.
 */
export function planTarget(state, ref, features = [], side = state.turn?.active) {
  if (ref && typeof ref === "object") {
    if (ref.objective != null) {
      const list = objectivesOf(features);
      const o = list.find((x) => String(x.id) === String(ref.objective)) || (Number.isInteger(ref.objective) ? list[ref.objective - 1] : null);
      if (!o) throw new Error("Unknown target: objective " + ref.objective);
      return { kind: "objective", name: "objective " + o.id, id: o.id, objective: o, x: o.x, y: o.y, rings: o.rings, boxes: (o.rings || []).map(boxOf) };
    }
    if (ref.terrain != null) {
      const want = String(ref.terrain).toLowerCase();
      const l = terrainLabels(features).find((t) => t.label.toLowerCase() === want || String(t.id).toLowerCase() === want);
      if (!l) throw new Error("Unknown target: terrain " + ref.terrain);
      const own = features.filter((f) => String(f.feature_id) === l.id && (l.kind === "piece" || !f.geometry?.physical_component));
      const rs = own.flatMap((f) => rings(f.geometry));
      return { kind: "terrain", name: l.label, id: l.id, rings: rs, boxes: rs.map(boxOf) };
    }
    if (Number.isFinite(ref.x) && Number.isFinite(ref.y)) return { kind: "point", name: `(${ref.x}, ${ref.y})`, x: ref.x, y: ref.y };
    throw new Error("Unknown target: " + JSON.stringify(ref));
  }
  const u = findUnit(state, ref);
  if (!u) throw new Error("Unknown target: " + ref);
  return { kind: u.side === side ? "friend" : "enemy", name: u.name, unit: u, ...shaped(livePolys(u)) };
}

/**
 * How far a placement is from a target, edge to edge from its nearest model, and whether it has reached it.
 * `placed` is a unit whose x, y and angle say where it would stand. A friend counts as reached within 1 inch (its
 * distance is then 0), an enemy never does, an objective or terrain piece when a footprint overlaps its area, a point
 * when a footprint covers it. Nothing is changed.
 */
export function targetDistance(placed, target) {
  return polysDistance(livePolys(placed), target);
}
/** targetDistance for footprints `mine`. */
function polysDistance(mine, target) {
  if (target.kind === "point") {
    let best = Infinity;
    for (const poly of mine) best = Math.min(best, pointPoly([target.x, target.y], poly));
    return { distance: best, reached: best < EPS };
  }
  if (target.kind === "objective" && !target.rings?.length) {
    let best = Infinity;
    for (const poly of mine) best = Math.min(best, pointPoly([target.x, target.y], poly));
    best = Math.max(0, best - OBJECTIVE_REACH);
    return { distance: best, reached: best < EPS };
  }
  const theirs = target.unit ? target.polys : target.rings, tboxes = target.boxes;
  let best = Infinity;
  for (const a of mine) {
    const ab = boxOf(a);
    for (let j = 0; j < theirs.length; j++) {
      if (boxGap(ab, tboxes[j]) >= best) continue;
      best = Math.min(best, polyDistance(a, theirs[j]));
      if (best < EPS) break;
    }
    if (best < EPS) break;
  }
  if (target.kind === "friend") return best <= FRIEND_REACH + EPS ? { distance: 0, reached: true } : { distance: best, reached: false };
  if (target.kind === "enemy") return { distance: best, reached: false };
  return { distance: best, reached: best < EPS };
}

/** The lowest charge roll that reaches a distance: the next whole number above it. Null when no roll can (over 12). */
export function minCharge(distance) {
  const roll = Math.max(2, Math.floor(distance + EPS) + 1); // 2d6 never rolls below 2
  return roll > 12 ? null : roll;
}

const unitsNamed = (state, refs, placed) => {
  if (refs === "enemies") return state.units.filter((u) => u.side !== placed.side && isOnTable(u));
  return (Array.isArray(refs) ? refs : [refs]).map((r) => knownUnit(state, r)).filter((u) => u !== placed && u.id !== placed.id && isOnTable(u));
};

/** Do at least `must.at_least` (default 1) of the footprints `mine` see a model of `must.unit`, within `must.range` when
    given? Stops once the count is reached, or can no longer be. */
function seesEnough(state, ctx, mine, must) {
  const theirs = livePolys(tableUnit(state, must.unit)), need = must.at_least ?? 1;
  let n = 0;
  for (let i = 0; i < mine.length && n < need; i++) {
    if (mine.length - i + n < need) break;
    if (theirs.some((q) => (must.range == null || polyDistance(mine[i], q) <= must.range + EPS) && modelSight(ctx, mine[i], q).visible)) n++;
  }
  return n >= need;
}

/** Does any model of `seers` see any model of `seen`? Stops at the first sight line found. */
function anySees(ctx, seers, seen) {
  for (const a of seers) for (const b of seen) if (modelSight(ctx, a, b).visible) return true;
  return false;
}

/**
 * Which of the asked-for conditions a placement fails, cheapest check first. `placed` is a unit whose x, y and angle
 * say where it would stand; other units are where they stand now.
 *   on_objective: true | false | "either"   some model on an objective (true), none on one (false)
 *   hide_from: [units] | "enemies"          no model is seen by any model of those units
 *   must_see: { unit, at_least = 1, range } at least N models see a model of that unit (within range when given)
 *   cover_from: unit                        every model of that unit that sees the placement sees it in cover
 * Returns the failing names ("on_objective", "must_see", "hide_from", "cover_from"); `opts.stop` ends at the first.
 * Throws "<name> is not on the table" when must_see or cover_from names a unit off the table.
 */
export function conditionFailures(state, ctx, placed, conds = {}, features = [], opts = {}) {
  const out = [];
  const fail = (name) => { out.push(name); return opts.stop === true; };
  let mine = null;
  const polys = () => mine || (mine = livePolys(placed));
  if (conds.on_objective === true || conds.on_objective === false) {
    const list = objectivesOf(features);
    const on = polys().some((poly) => list.some((o) => onObjective(poly, o)));
    if (on !== conds.on_objective && fail("on_objective")) return out;
  }
  if (conds.must_see && !seesEnough(state, ctx, polys(), conds.must_see) && fail("must_see")) return out;
  if (conds.hide_from != null) {
    const seen = unitsNamed(state, conds.hide_from, placed);
    if (seen.some((u) => anySees(ctx, livePolys(u), polys())) && fail("hide_from")) return out;
  }
  if (conds.cover_from != null) {
    const shooter = tableUnit(state, conds.cover_from);
    if (!unitVisibility(ctx, alive(shooter), alive(placed)).models.every((m) => m.sees === 0 || m.cover) && fail("cover_from")) return out;
  }
  return out;
}

/* ---------- moving a whole unit ---------- */

const turnOf = (a, from) => Math.abs(((((a - from) % 360) + 540) % 360) - 180);
const midOf = (u, i) => (Number(u.models?.[i]?.mid) > 0 ? Number(u.models[i].mid) : i + 1);

/**
 * The unit `u` and the units attached with it, standing as they do now, moved so u's centre is at (x, y) and turned
 * about that centre to `angle`: [{ unit, x, y, angle }] for each member, u first. A member that is not on the table
 * with u (a unit arriving) stands beside it as the app sets attached units up.
 */
function formationOf(state, u) {
  const a0 = u.angle ?? 0, onTable = isOnTable(u) && Number.isFinite(u.x) && Number.isFinite(u.y);
  if (!onTable) return (x, y, angle) => [{ unit: u, x, y, angle }, ...attachedPositions(state, u, { x, y, angle }, u.locationState)];
  const mates = unitMembers(state, u).filter((v) => String(v.id) !== String(u.id) && isOnTable(v));
  return (x, y, angle) => {
    const t = ((angle - a0) * Math.PI) / 180, c = Math.cos(t), s = Math.sin(t);
    return [{ unit: u, x, y, angle }, ...mates.map((v) => {
      const dx = v.x - u.x, dy = v.y - u.y;
      return { unit: v, x: x + dx * c - dy * s, y: y + dx * s + dy * c, angle: (v.angle ?? 0) + angle - a0 };
    })];
  };
}

/** A lower bound on the distance to `target` from anything within `r` of the point (x, y). */
function pointBound(target, x, y, r) {
  let d;
  if (target.kind === "point") d = Math.hypot(x - target.x, y - target.y);
  else if (target.kind === "objective" && !target.rings?.length) d = Math.hypot(x - target.x, y - target.y) - OBJECTIVE_REACH;
  else {
    d = Infinity;
    for (const b of target.boxes) d = Math.min(d, Math.hypot(Math.max(b.x0 - x, x - b.x1, 0), Math.max(b.y0 - y, y - b.y1, 0)));
  }
  return d - r;
}
/** A distance bound as targetDistance reports it: a friend within reach counts as 0. */
const reported = (target, d) => (target.kind === "friend" && d <= FRIEND_REACH + EPS ? 0 : Math.max(0, d));

/** A binary min-heap ordered by `less`. */
function heap(less) {
  const a = [];
  const up = (i) => { while (i > 0) { const p = (i - 1) >> 1; if (!less(a[i], a[p])) break; [a[i], a[p]] = [a[p], a[i]]; i = p; } };
  const down = (i) => {
    for (;;) {
      const l = 2 * i + 1, r = l + 1;
      let m = i;
      if (l < a.length && less(a[l], a[m])) m = l;
      if (r < a.length && less(a[r], a[m])) m = r;
      if (m === i) return;
      [a[i], a[m]] = [a[m], a[i]]; i = m;
    }
  };
  return {
    get size() { return a.length; },
    push(x) { a.push(x); up(a.length - 1); },
    pop() { const top = a[0], last = a.pop(); if (a.length) { a[0] = last; down(0); } return top; },
  };
}

/**
 * Where unit `u` could stand: each square of the PATH_STEP grid inside any of `boxes` ([{ x0, y0, x1, y1 }], places the
 * unit's centre may be) at each of `facings` (unit angles; default every 15° from its own), with the unit and the units
 * attached with it in their current formation. Yields { x, y, angle, distance } nearest `target` first (targetDistance,
 * from the nearest model of any member), then, among spots that reach it, by the least movement (the furthest any
 * member's model goes, in a straight line, to stand there; nothing for a unit not on the table), then by the smallest
 * turn from u's facing. A unit on the
 * table has the spot where it stands among the squares, on the grid or not, so one already where it is going stays put.
 * Lazy: a square is measured only
 * once nothing left unmeasured could come before what has been measured, so a caller that stops early pays little.
 * `admit(x, y, angle)`, when given, is asked before a candidate is measured; one it refuses is left out. `known`, a Map
 * kept by the caller, holds the distances measured, so searches of the same unit and target measure each spot once.
 */
export function* unitCandidates(state, u, target, { boxes = [], facings, admit = null, known = null } = {}) {
  const a0 = u.angle ?? 0;
  const angles = [...new Set((facings ?? Array.from({ length: PATH_FACINGS }, (_, k) => (((a0 + (k * 360) / PATH_FACINGS) % 360) + 360) % 360)).map(Number))];
  if (!angles.length) return;
  const place = formationOf(state, u);
  // Each live model's centre relative to the unit's centre at its own facing, and the radius its footprint reaches.
  const models = place(0, 0, a0).flatMap((p) => {
    const v = { ...p.unit, x: p.x, y: p.y, angle: p.angle };
    return v.models.flatMap((m) => {
      if (m.slain) return [];
      const c = modelCenter(v, m), poly = modelPolygons({ ...v, models: [m] })[0];
      return [{ x: c.x, y: c.y, r: Math.max(...poly.map(([px, py]) => Math.hypot(px - c.x, py - c.y))) }];
    });
  });
  if (!models.length) return;
  const reach = Math.max(...models.map((m) => Math.hypot(m.x, m.y) + m.r));
  const turns = angles.map((a) => turnOf(a, a0)), minTurn = Math.min(...turns);
  const rotated = angles.map((a) => {
    const t = ((a - a0) * Math.PI) / 180, c = Math.cos(t), s = Math.sin(t);
    return models.map((m) => ({ x: m.x * c - m.y * s, y: m.x * s + m.y * c, r: m.r }));
  });
  // Movement: model i at facing f stands (x - u.x, y - u.y) + shift[f][i] from where it stands now. Off the table
  // nothing has moved yet, so every spot is a move of 0. Over a square's facings, the least it can be is the
  // square's offset less the most any facing's nearest-centre model shifts (`slack`).
  const onTable = isOnTable(u);
  const shift = rotated.map((ms) => ms.map((m, i) => ({ x: m.x - models[i].x, y: m.y - models[i].y })));
  const slack = Math.max(...shift.map((ss) => Math.min(...ss.map((v) => Math.hypot(v.x, v.y)))));
  const movedMost = (x, y, f) => {
    if (!onTable) return 0;
    let most = 0;
    for (const v of shift[f]) most = Math.max(most, Math.hypot(x - u.x + v.x, y - u.y + v.y));
    return level(most);
  };
  const leastMove = (x, y) => (onTable ? level(Math.max(0, Math.hypot(x - u.x, y - u.y) - slack)) : 0);
  // Entries: a square (k 0, its bound over every facing), a facing at a square (k 1, a bound from its models' centres),
  // a measured candidate (k 2). Ordered by distance (to a millionth of an inch, so rounding noise doesn't outrank a
  // smaller turn), then, among spots that reach the target, movement, then turn; a measured one first on a tie, as
  // nothing can beat it. Short of the target, nearer is what counts, and the search's tries at fixing formations
  // go first to the spots it has always tried first.
  const level = (d) => Math.round(d * 1e6) / 1e6;
  const q = heap((p, r) => p.d < r.d || (p.d === r.d && (p.m < r.m || (p.m === r.m && (p.t < r.t || (p.t === r.t && p.k > r.k))))));
  const seen = new Set();
  const square = (x, y) => {
    const d = level(reported(target, pointBound(target, x, y, reach)));
    q.push({ k: 0, x, y, d, m: d === 0 ? leastMove(x, y) : 0, t: minTurn });
  };
  for (const b of boxes) {
    for (let i = Math.ceil(b.x0 / PATH_STEP - 1e-9); i * PATH_STEP <= b.x1 + 1e-9; i++)
      for (let j = Math.ceil(b.y0 / PATH_STEP - 1e-9); j * PATH_STEP <= b.y1 + 1e-9; j++) {
        const key = i + "," + j;
        if (seen.has(key)) continue;
        seen.add(key);
        square(i * PATH_STEP, j * PATH_STEP);
      }
  }
  if (onTable && !seen.has(u.x / PATH_STEP + "," + u.y / PATH_STEP) && boxes.some((b) => u.x >= b.x0 - 1e-9 && u.x <= b.x1 + 1e-9 && u.y >= b.y0 - 1e-9 && u.y <= b.y1 + 1e-9))
    square(u.x, u.y);
  while (q.size) {
    const e = q.pop();
    if (e.k === 0) {
      angles.forEach((angle, f) => {
        let d = Infinity;
        for (const m of rotated[f]) d = Math.min(d, pointBound(target, e.x + m.x, e.y + m.y, m.r));
        const at = Math.max(e.d, level(reported(target, d)));
        q.push({ k: 1, x: e.x, y: e.y, f, d: at, m: at === 0 ? movedMost(e.x, e.y, f) : 0, t: turns[f] });
      });
    } else if (e.k === 1) {
      if (admit && !admit(e.x, e.y, angles[e.f])) continue;
      const key = known && e.x + "|" + e.y + "|" + angles[e.f];
      let d = known?.get(key);
      if (d === undefined) {
        d = membersDistance(place(e.x, e.y, angles[e.f]).map((p) => ({ ...p.unit, x: p.x, y: p.y, angle: p.angle })), target);
        known?.set(key, d);
      }
      q.push({ k: 2, x: e.x, y: e.y, f: e.f, d: level(d), distance: d, m: level(d) === 0 ? e.m : 0, t: e.t });
    } else yield { x: e.x, y: e.y, angle: angles[e.f], distance: e.distance };
  }
}

/** How far placed members of a unit are from a target: targetDistance from the nearest of them. */
const membersDistance = (units, target) => Math.min(...units.map((v) => targetDistance(v, target).distance));

/**
 * Unit `u` (with the units attached to it) placed at candidate `cand` ({ x, y, angle }: its centre and facing) in its
 * current formation, as `fixUnit` judges it with every model kept in place: used as it is when nothing needs fixing;
 * taken with the fix when the fix is a full solution that shifts no model more than RULESET.tidyMax; otherwise
 * arranged freely around the spot by `fixUnit`, taken when that is a full solution; otherwise null. A result that
 * ends further from `target` than the candidate's distance (`cand.distance`, as unitCandidates measures it) plus
 * PATH_STEP is null too: the fix has taken the unit away from the spot. From a spot that reaches the target, a result
 * that no longer reaches it is null.
 * Returns { state, positions }: a new state with the members where they end (`state` itself is not changed), and
 * every model's centre in the form the `fix_unit` action takes. The members' routes and move costs are cleared: the
 * move to the spot has not been routed yet. { timedOut: true, fix } when `deadline` (a Date.now() time) passed during a fix:
 * `fix` ({ free, step }) passed back as `fixFrom` carries that fix on.
 */
export function placeCandidate(state, u, cand, target, ctx, rulesOf = () => [], deadline = null, fixFrom = null) {
  const placed = formationOf(state, u)(cand.x, cand.y, cand.angle);
  const copies = new Map(placed.map((p) => {
    const v = structuredClone(p.unit);
    v.x = p.x; v.y = p.y; v.angle = p.angle;
    delete v.routes; delete v.moveCost; delete v.moveCostAt;
    return [String(p.unit.id), v];
  }));
  const moved = { ...state, units: state.units.map((v) => copies.get(String(v.id)) ?? v) };
  const members = [...copies.values()];
  const keep = new Set(members.flatMap((v) => v.models.map((m, i) => String(v.id) + ":" + midOf(v, i))));
  const at = new Map(members.flatMap((v) => v.models.map((m, i) => [String(v.id) + ":" + midOf(v, i), modelCenter(v, m)])));
  const shift = (p) => { const c = at.get(String(p.unit) + ":" + p.mid); return c ? Math.hypot(p.x - c.x, p.y - c.y) : 0; };

  // A spot that reaches the target must still reach it once fixed; any other may end up to PATH_STEP further off.
  const d0 = cand.distance ?? membersDistance(members, target);
  const near = (d) => (d0 < EPS ? d < EPS : d <= d0 + PATH_STEP + 1e-9);
  // Two fixes, the models kept where they stand and then arranged freely; cut short, `fix` says where to go on from.
  let r = fixFrom?.free ? null : fixUnit(moved, u.id, ctx, { rulesOf, keep, deadline, fromStep: fixFrom?.step ?? 0 });
  if (r?.timedOut) return { timedOut: true, fix: { free: false, step: r.step ?? 0 } };
  if (r?.ok && !r.moved) return near(membersDistance(members, target)) ? { state: moved, positions: r.positions } : null;
  if (!(r?.ok && r.positions.every((p) => shift(p) <= RULESET.tidyMax + 1e-9))) {
    r = fixUnit(moved, u.id, ctx, { rulesOf, deadline, fromStep: fixFrom?.free ? fixFrom.step : 0 });
    if (r.timedOut) return { timedOut: true, fix: { free: true, step: r.step ?? 0 } };
    if (!r.ok) return null;
  }
  // Each model's place written into its copy, relative to its unit's centre and facing.
  for (const p of r.positions) {
    const v = members.find((w) => String(w.id) === String(p.unit)), i = v.models.findIndex((m, k) => midOf(v, k) === Number(p.mid));
    const t = -((v.angle ?? 0) * Math.PI) / 180, c = Math.cos(t), s = Math.sin(t), dx = p.x - v.x, dy = p.y - v.y;
    v.models[i] = { ...v.models[i], x: dx * c - dy * s, y: dx * s + dy * c };
  }
  return near(membersDistance(members, target)) ? { state: moved, positions: r.positions } : null;
}

/* ---------- planning a move ---------- */

const GAIN_MIN = 0.1; // inches: what stopped the unit is reported when without it the unit gets at least this much nearer
const CONDITIONS = ["on_objective", "hide_from", "must_see", "cover_from"];
const BLOCK_PROBES = 24; // blocked ways looked into, per search, to tell terrain from models
const FIX_TRIES = 6; // formations that need fixing placed, per search, nearest first
const lengthOf = (r) => r.reduce((t, p, i) => (i ? t + Math.hypot(p[0] - r[i - 1][0], p[1] - r[i - 1][1]) : 0), 0);

/** What a move check's problem says stopped the unit: its allowance, terrain, or models (another unit's bases, or ending
    in engagement range of an enemy other than the target: an enemy target always stops a move outside its range). */
const stoppedBy = (is, target) => (is.check === "allowance" ? "allowance"
  : is.check === "pass_models" || (is.check === "end_engaged" && !(target.kind === "enemy" && is.against === target.name)) ? "models"
  : is.check.startsWith("cross_") || is.check === "end_terrain" ? "terrain" : null);

/** The conditions a unit and its attached units, placed, fail together. must_see counts the models of every member
    together; on_objective (true) holds when any member meets it; the others are checked member by member, as
    conditionFailures checks a unit, and hold when every member meets them. */
function groupFailures(state, ctx, placed, conds, features) {
  const { must_see, ...rest } = conds;
  const each = placed.map((v) => new Set(conditionFailures(state, ctx, v, rest, features)));
  const anyMember = (n) => n === "on_objective" && conds.on_objective === true;
  const out = CONDITIONS.filter((n) => n !== "must_see" && (anyMember(n) ? each.every((f) => f.has(n)) : each.some((f) => f.has(n))));
  if (must_see && !seesEnough(state, ctx, placed.flatMap((v) => livePolys(v)), must_see)) out.push("must_see");
  return out;
}

/**
 * The move that takes unit `unitId`, with the units attached to it, nearest `toward` (a target as planTarget takes it)
 * within its allowance, and where it can reach `toward`, the least move that does. Candidates (unitCandidates) are tried nearest first. Each is pruned by every model's reach
 * map, placed by placeCandidate, held to `conditions` (as conditionFailures takes them), then confirmed: each model's
 * route (its centre's length within the allowance) and moveCheck on every member, with no problem. `advanceRoll` adds an
 * Advance of that roll; a unit that has Advanced this phase is planned with the roll it made (another `advanceRoll`
 * throws), with no table. Without one, `advance` gives the distance left for each roll from 1 up to the lowest that
 * reaches the target (`min_advance`), or to 6 + `advanceBonus` when none does; when the plain move reaches, there is no
 * table and `min_advance` is 0. No dice are rolled and `state` is not changed. One clock of `budgetMs` covers
 * everything; when it runs out the answer is the best found, with `complete` false, and `fits` is null (not known),
 * never false, when nothing was found.
 * Returns { fits, complete, reason?, placement?, distance_left?, reached?, limited_by?, advance?, min_advance?,
 * min_charge? }. `placement` is { unit, x, y, rotation, model_routes, moves }: `model_routes` holds each model's corners
 * after where it stands now ([x, y, angle], the model's facing there; the unit's models, then each attached unit's, in model order), and `moves` is the
 * placement as `move` actions, one per member, each `alone` with its models' places and routes. `limited_by` names what
 * stopped the unit getting nearer: "allowance", "terrain", "models", or a condition with the `gain` from dropping it.
 * `min_charge` is given when the target is an enemy unit. A unit that starts in engagement range can only Fall Back:
 * the answer is fits false with the reason. Each `advance` entry is planned as a move with that `advanceRoll`: an
 * Advance, with the checks the members' rules lift on an Advance.
 * `inspect`, for tests, is called once the reach maps are built with { nearestStand(roll), accepted(roll, before) }:
 * the lower bound a re-run is skipped by, and the distance of every placement a search trying every spot accepts
 * among candidates nearer than `before`.
 */
export function planMove(state, unitId, toward, ctx, { features = [], rulesOf = () => [], advanceRoll = null, advanceBonus = 0, conditions = {}, budgetMs = 2000, inspect = null, resume = null } = {}) {
  const deadline = Date.now() + budgetMs, late = () => Date.now() >= deadline;
  const u = knownUnit(state, unitId);
  if (!isOnTable(u)) throw new Error(u.name + " is not on the table");
  // A unit that has Advanced this phase moves with the roll it made: that roll is planned with, and no other.
  if (state.turn?.phase === "movement" && hasEffect(u, "Advanced")) {
    const made = Number(u.bonus || 0);
    if (advanceRoll != null && Number(advanceRoll) !== made) throw new Error(`${u.name} has Advanced with a roll of ${made}, not ${advanceRoll}`);
    advanceRoll = made;
  }
  const target = planTarget(state, toward, features, u.side);
  const members = formationOf(state, u)(u.x, u.y, u.angle ?? 0).map((p) => p.unit);
  const ids = new Set(members.map((v) => String(v.id)));
  if (target.unit && ids.has(String(target.unit.id))) throw new Error(u.name + " can't move toward itself");
  if (target.unit && !isOnTable(target.unit)) throw new Error(target.unit.name + " is not on the table");
  const engaged = engagedUnits(state, u).map((id) => findUnit(state, id)?.name ?? id);
  if (engaged.length) return { fits: false, complete: true, reason: `${u.name} starts within engagement range of ${engaged.join(", ")}: it can Fall Back, not make a Normal Move or Advance` };
  const allowFor = (v, roll) => (roll == null ? allowance(v) : allowance({ ...v, bonus: roll }));
  const still = members.find((v) => allowFor(v, advanceRoll) == null);
  if (still) return { fits: false, complete: true, reason: `${still.name} has no Move characteristic to plan a move with` };
  const rolls = advanceRoll == null ? Array.from({ length: 6 + Math.max(0, Number(advanceBonus) || 0) }, (_, k) => k + 1) : [];
  const conds = Object.fromEntries(CONDITIONS.filter((n) => (n === "on_objective" ? typeof conditions.on_objective === "boolean" : conditions[n] != null)).map((n) => [n, conditions[n]]));
  checkConditionUnits(state, conds);
  const condNames = Object.keys(conds);
  const timedOut = () => ({ fits: null, complete: false, reason: "no placement was found in time" });

  // Every live model with where it stands.
  const slots = members.flatMap((v, j) => v.models.map((m, i) => ({ v, j, i, m })).filter((s) => !s.m.slain));
  if (!slots.length) return { fits: false, complete: true, reason: `${u.name} has no models left` };
  // The radius of the circle about a model's centre that its base covers.
  const innerOf = (v, m) => { const c = modelCenter(v, m), poly = modelPolygons({ ...v, models: [m] })[0]; return Math.min(...poly.map((p, i) => pointSegment([c.x, c.y], p, poly[(i + 1) % poly.length]))); };
  for (const s of slots) { const c = modelCenter(s.v, s.m); s.start = [c.x, c.y, s.v.angle ?? 0]; s.inner = innerOf(s.v, s.m); }
  // A unit that has moved this phase goes on from where it stands, with what is left of its allowance: each model's
  // route so far is what it has spent (moveCheck charges no more, as the straight line from the start is no longer),
  // and the planned route is added to it.
  for (const s of slots) { const r = routesOf(s.v)[s.i], d = lengthOf(r); s.spent = d > 1e-9 ? d : 0; s.prior = s.spent ? r : null; }
  const spentMost = Math.max(...slots.map((s) => s.spent));
  // What a kind of move is planned with: the checks each member's rules lift for it, whether it may end within
  // engagement range, and (built below) a reach map per model. An allowance with an Advance roll (the main answer
  // given advanceRoll, and every Advance-table entry) is planned as an Advance; the plain move as the unit's own kind.
  const kindOf = (v, roll) => (roll != null ? "advance" : moveType(state, v));
  const modeFor = (roll) => {
    const lifted = new Map(members.map((v) => [v, moveLifts(rulesOf(v) ?? [], kindOf(v, roll), v.moveTicks || []).lifted]));
    const endEngaged = END_ENGAGED_KINDS.includes(kindOf(u, roll)) && !lifted.get(u).has("end_engaged");
    const foes = target.kind === "enemy" && endEngaged ? target.unit.models.filter((m) => !m.slain).map((m) => ({ ...modelCenter(target.unit, m), inner: innerOf(target.unit, m) })) : null;
    return { key: roll != null ? "advance" : "plain", lifted, endEngaged, foes, maps: [] };
  };
  const sameMode = (a, b) => a.endEngaged === b.endEngaged && members.every((v) => a.lifted.get(v).size === b.lifted.get(v).size && [...a.lifted.get(v)].every((c) => b.lifted.get(v).has(c)));
  const mainMode = modeFor(advanceRoll);
  const advMode = advanceRoll != null || !rolls.length ? mainMode : ((m) => (sameMode(m, mainMode) ? mainMode : m))(modeFor(1));
  const modeOf = (roll) => (roll == null ? mainMode : advMode);
  const a0 = u.angle ?? 0, round = slots.length === 1 && ["circle", "hexagon"].includes(modelDims(slots[0].v, slots[0].m).shape);
  const facings = round ? [a0] : Array.from({ length: PATH_FACINGS }, (_, k) => (((a0 + (k * 360) / PATH_FACINGS) % 360) + 360) % 360);
  const W = Number(state.board?.width) || 44, H = Number(state.board?.height) || 60;
  // Where u's centre may be, facing by facing, for every model to be within its allowance in a straight line: the
  // formation turned about u's centre puts model k at the centre plus its turned offset, so the centre lies within the
  // allowance of the model's start less that offset. Facings that leave no such place are not candidates.
  const reachArea = (allow, foes) => {
    const boxes = [], turns = [];
    for (const a of facings) {
      const t = ((a - a0) * Math.PI) / 180, cs = Math.cos(t), sn = Math.sin(t);
      let x0 = 0, y0 = 0, x1 = W, y1 = H;
      for (const s of slots) {
        const ox = s.start[0] - u.x, oy = s.start[1] - u.y, qx = s.start[0] - (ox * cs - oy * sn), qy = s.start[1] - (ox * sn + oy * cs), r = allow[s.j] - s.spent + EPS;
        x0 = Math.max(x0, qx - r); x1 = Math.min(x1, qx + r); y0 = Math.max(y0, qy - r); y1 = Math.min(y1, qy + r);
      }
      if (x0 <= x1 && y0 <= y1) { boxes.push({ x0, y0, x1, y1 }); turns.push(a); }
    }
    // Within the boxes, a candidate is measured only when every model is within its allowance in a straight line, and
    // (toward an enemy) no model is sure to end within its engagement range: the circles inside two bases are that close.
    const turned = new Map(turns.map((a) => {
      const t = ((a - a0) * Math.PI) / 180, cs = Math.cos(t), sn = Math.sin(t);
      return [a, slots.map((s) => { const ox = s.start[0] - u.x, oy = s.start[1] - u.y; return [ox * cs - oy * sn, ox * sn + oy * cs, s.start[0], s.start[1], allow[s.j] - s.spent + EPS, s.inner]; })];
    }));
    const admit = (x, y, a) => {
      const list = turned.get(a);
      for (const [ox, oy, sx, sy, r] of list) if (Math.hypot(x + ox - sx, y + oy - sy) > r) return false;
      if (foes) for (const [ox, oy, , , , inner] of list) for (const f of foes) if (Math.hypot(x + ox - f.x, y + oy - f.y) - inner - f.inner <= ENGAGEMENT_RANGE) return false;
      return true;
    };
    return { boxes, facings: turns, admit, turned };
  };
  // Terrain no model may end on, and is a model's centre on it at the spot (x, y, angle)? Then the formation there
  // surely needs fixing.
  const noEnd = [...(ctx.solid || []), ...(ctx.low || [])].map((r) => ({ r, b: boxOf(r) }));
  const onTerrain = (M, turned, x, y, a) => noEnd.length > 0 && turned.get(a).some(([ox, oy], k) => {
    if (M.lifted.get(slots[k].v).has("end_terrain")) return false;
    const px = x + ox, py = y + oy;
    return noEnd.some(({ r, b }) => px >= b.x0 && px <= b.x1 && py >= b.y0 && py <= b.y1 && insidePoly([px, py], r));
  });

  // One reach map per model and kind of move, as far as the largest allowance planned with it. Maps made by an earlier
  // call (resume.grids, in the order they were made) are rebuilt from their data; those made now are handed back in
  // progress.grids, to keep for the next call.
  // A map cut short is handed back too, unfinished: the next call carries its search on. `gridsFrom` is the place in the
  // order of the first map handed back (the ones before it are kept as they were).
  const madeBefore = resume?.grids ?? [], made = [];
  const keptWhole = madeBefore.findIndex((sn) => !sn.complete), gridsFrom = keptWhole < 0 ? madeBefore.length : keptWhole;
  const cutShort = () => ({ ...timedOut(), progress: { log: [], at: { step: 0, from: null }, unchecked: 0, grids: made, gridsFrom } });
  let gridNo = 0;
  for (const M of new Set([mainMode, advMode])) {
    const asked = [...(modeOf(advanceRoll) === M ? [advanceRoll] : []), ...rolls.filter((r) => modeOf(r) === M)];
    for (const s of slots) {
      const n = gridNo++;
      if (n < gridsFrom) { M.maps.push(restoreReachMap(state, s.v, s.i, ctx, { lifted: M.lifted.get(s.v) }, madeBefore[n])); continue; }
      if (late()) return cutShort();
      const maxCost = Math.max(0, Math.max(...asked.map((r) => allowFor(s.v, r))) - s.spent);
      const map = reachMap(state, s.v, s.i, ctx, { lifted: M.lifted.get(s.v), maxCost, deadline, resume: n === gridsFrom ? madeBefore[n] ?? null : null });
      made.push(map.snapshot());
      if (!map.complete) return cutShort();
      M.maps.push(map);
    }
  }

  // The state each allowance is planned in: the members carry the Advance roll, so placeCandidate and moveCheck hold
  // them to that allowance.
  const prepared = new Map();
  const prep = (roll) => {
    if (!prepared.has(roll)) {
      const ps = roll == null ? state : { ...state, units: state.units.map((v) => (ids.has(String(v.id)) ? { ...v, bonus: roll, moveKind: "advance" } : v)) };
      prepared.set(roll, { state: ps, u: ps.units.find((v) => String(v.id) === String(u.id)), allow: members.map((v) => allowFor(v, roll)), mode: modeOf(roll) });
    }
    return prepared.get(roll);
  };
  const place = formationOf(state, u);
  // Model k at `pose`: out of its allowance in a straight line, out of its reach map's reach ("blocked"), or fine.
  const reachOf = (k, pose, P) => {
    const s = slots[k];
    if (Math.hypot(pose[0] - s.start[0], pose[1] - s.start[1]) > P.allow[s.j] - s.spent + EPS) return "allowance";
    return withinReach(P.mode.maps[k].costAt(pose[0], pose[1], pose[2]), P.allow[s.j] - s.spent) ? null : "blocked";
  };
  const firstOut = (poses, P, only = () => true) => {
    let blocked = null;
    for (let k = 0; k < slots.length; k++) {
      if (!only(k)) continue;
      const r = reachOf(k, poses[k], P);
      if (r === "allowance") return { kind: r, k, pose: poses[k] };
      if (r && !blocked) blocked = { kind: r, k, pose: poses[k] };
    }
    return blocked;
  };
  // What is in model k's straight way to `pose`: another unit's bases, or terrain.
  const blockedBy = (M, k, pose) => {
    const s = slots[k], checks = legIssues(state, s.v, s.i, s.start, pose, ctx, M.lifted.get(s.v), { where: false }).map((is) => is.check);
    return checks.includes("pass_models") ? "models" : checks.some((c) => c.startsWith("cross_")) ? "terrain" : null;
  };
  // What a formation at a candidate needs fixing for, before placeCandidate is asked: another unit's bases ("models"),
  // terrain it may not end on ("terrain"), the board edge (kind null); null when it needs nothing of these.
  const needsFix = (M, rigid) => {
    const mine = rigid.flatMap((w) => livePolys(w)), mb = mine.map(boxOf);
    if (mb.some((b) => b.x0 < -EPS || b.y0 < -EPS || b.x1 > W + EPS || b.y1 > H + EPS)) return { kind: null };
    for (const v of state.units) {
      if (ids.has(String(v.id)) || !isOnTable(v)) continue;
      for (const q of livePolys(v)) { const qb = boxOf(q); if (mine.some((p, n) => boxGap(mb[n], qb) < EPS && polyDistance(p, q) < EPS)) return { kind: "models" }; }
    }
    return rigid.some((w, j) => !M.lifted.get(members[j]).has("end_terrain") && endTerrainIssues(ctx, w, w.x, w.y, w.angle ?? 0).length) ? { kind: "terrain" } : null;
  };

  // Each candidate's checks, kept per allowance: the plans for each roll and without each condition share them.
  const shapes = new Map(), memo = new Map(), distances = new Map();
  function evaluate(c, roll, ignore, fixes, thorough, fixFrom = null) {
    const P = prep(roll), spot = P.mode.key + "|" + c.x + "|" + c.y + "|" + c.angle;
    // What holds for the formation at the spot whatever the allowance (g), and what depends on the allowance (e).
    // An enemy target is never reached: a formation within its engagement range can't end there.
    if (target.kind === "enemy" && P.mode.endEngaged && c.distance <= ENGAGEMENT_RANGE + EPS) return { kind: null };
    let g = shapes.get(spot), e = memo.get(roll + "|" + spot);
    if (!g) {
      const pl = place(c.x, c.y, c.angle), rigid = members.map((v, j) => ({ ...v, x: pl[j].x, y: pl[j].y, angle: pl[j].angle }));
      shapes.set(spot, (g = { rigid, poses: slots.map((s) => { const w = rigid[s.j], cc = modelCenter(w, s.m); return [cc.x, cc.y, w.angle ?? 0]; }) }));
    }
    if (!e) memo.set(roll + "|" + spot, (e = {}));
    if (e.reach === undefined) e.reach = firstOut(g.poses, P);
    if (e.reach) return e.reach;
    // A formation that needs fixing costs placeCandidate two fixUnit solves to turn down: only the nearest few are tried.
    if (g.fix === undefined) g.fix = needsFix(P.mode, g.rigid);
    if (e.placed === undefined && g.fix && fixes.left <= 0) return { ...g.fix, skipped: true };
    const failing = (list) => list.some((n) => n !== ignore);
    // Conditions on the formation as it stands at the candidate first: a placement that fails them is not tried.
    if (condNames.length) {
      g.conds ??= groupFailures(state, ctx, g.rigid, conds, features);
      // A formation that needs fixing may meet them once fixed: skipping it is a shortcut.
      if (failing(g.conds) && !(thorough && g.fix)) return { kind: null, skipped: !!g.fix };
    }
    if (e.placed === undefined) {
      // A fix cut short is not kept: the next call carries it on from where it got to, and counts it then.
      const placed = settle(c, P, g, fixFrom);
      if (placed.timedOut) return placed;
      if (g.fix) fixes.left--;
      e.placed = placed;
    }
    if (!e.placed.ok) return e.placed;
    if (condNames.length) {
      e.conds ??= e.placed.ok.moved ? groupFailures(state, ctx, e.placed.ok.copies, conds, features) : g.conds;
      if (failing(e.conds)) return { kind: null };
    }
    return e.placed;
  }
  // The candidate placed, every model routed within its allowance, and every member's move checked.
  function settle(c, P, g, fixFrom) {
    const r = placeCandidate(P.state, P.u, c, target, ctx, rulesOf, deadline, fixFrom);
    if (r?.timedOut) return { kind: null, timedOut: true, fix: r.fix };
    if (!r) return { kind: g.fix?.kind ?? null };
    const copies = members.map((v) => r.state.units.find((w) => String(w.id) === String(v.id)));
    copies.forEach(recentreUnit);
    const poses = slots.map((s) => { const w = copies[s.j], cc = modelCenter(w, w.models[s.i]); return [cc.x, cc.y, w.angle ?? 0]; });
    const moved = poses.some((p, k) => Math.hypot(p[0] - g.poses[k][0], p[1] - g.poses[k][1]) > 1e-6 || p[2] !== g.poses[k][2]);
    const out = moved ? firstOut(poses, P, (k) => poses[k][0] !== g.poses[k][0] || poses[k][1] !== g.poses[k][1] || poses[k][2] !== g.poses[k][2]) : null;
    if (out) return out;
    const routes = [];
    for (let k = 0; k < slots.length; k++) {
      const route = P.mode.maps[k].routeTo(...poses[k]);
      if (!route) return { kind: "blocked", k, pose: poses[k] };
      if (lengthOf(route) > P.allow[slots[k].j] - slots[k].spent + EPS) return { kind: "allowance", k, pose: poses[k] };
      routes.push(route);
    }
    copies.forEach((w, j) => {
      const before = routesOf(members[j]);
      w.routes = w.models.map((m, i) => {
        const k = slots.findIndex((s) => s.j === j && s.i === i);
        let route;
        if (k >= 0) route = routes[k];
        else { const a = modelCenter(members[j], members[j].models[i]), b = modelCenter(w, m); route = [[a.x, a.y, members[j].angle ?? 0], [b.x, b.y, w.angle ?? 0]]; } // a slain model goes straight
        // After a move earlier this phase, the route so far comes first (it ends where the new one starts).
        return lengthOf(before[i]) > 1e-9 ? [...before[i].slice(0, -1), ...route] : route;
      });
    });
    for (const w of copies) {
      const issues = moveCheck(r.state, w, ctx, { rules: rulesOf(w) ?? [] }).issues;
      if (issues.length) return { kind: issues.map((is) => stoppedBy(is, target)).find(Boolean) ?? null };
    }
    return { ok: { copies, routes, moved } };
  }
  // The nearest candidate that passes, for an allowance; `firsts` records the nearest distance each kind of obstacle
  // stopped a candidate at. Formations that need fixing are tried only so far (FIX_TRIES, the conditions checked before
  // the fix): `skipped` says a candidate nearer than the answer was passed over that way. `thorough` tries them all.
  // As planArrival's: what the plan has done is a log of its searches and a bookmark in the one cut short; `resume`
  // replays the log and carries that search on.
  const log = resume?.log ?? [], at = resume?.at ?? null;
  let steps = 0, stopped = null, unchecked = resume?.unchecked ?? 0;
  function search(roll, opts = {}) {
    if (opts.each) return searchFrom(roll, opts, {});
    const n = steps++;
    if (n < log.length) return replay(roll, log[n], opts);
    if (stopped || late()) { stopped ??= { step: n, from: null }; return { complete: false, skipped: false }; }
    const go = at && at.step === n && at.from != null ? at : null;
    if (go?.firsts && opts.firsts) for (const [k, d] of go.firsts) opts.firsts.set(k, d);
    const stuck = (go?.tries ?? 0) >= 1;
    if (stuck) unchecked++;
    const r = searchFrom(roll, opts, !go ? {} : stuck ? { ...go, done: go.done + 1, fix: null } : go);
    if (r.complete) log.push({ cand: r.cand ? spotOf(r.cand) : null, skipped: r.skipped, firsts: opts.firsts ? [...opts.firsts] : null });
    else {
      const same = !stuck && go && r.at === go.from && r.done === go.done && JSON.stringify(r.fix ?? null) === JSON.stringify(go.fix ?? null);
      stopped = { step: n, from: r.at, done: r.done, fix: r.fix ?? null, fixesLeft: r.fixesLeft, probes: r.probes, skipped: r.skipped, tries: same ? (go.tries ?? 0) + 1 : 0, firsts: opts.firsts ? [...opts.firsts] : null };
    }
    return r;
  }
  /** A finished search, from the log: the spot it found placed again. */
  function replay(roll, e, opts) {
    if (opts.firsts && e.firsts) for (const [k, d] of e.firsts) opts.firsts.set(k, d);
    if (e.cand) {
      const r = evaluate(e.cand, roll, opts.ignore ?? null, { left: Infinity }, true);
      if (r.ok) return { complete: true, found: r.ok, cand: e.cand, skipped: e.skipped, shape: shapes.get(prep(roll).mode.key + "|" + e.cand.x + "|" + e.cand.y + "|" + e.cand.angle) };
    }
    return { complete: true, skipped: e.skipped };
  }
  // The nearest candidate that passes, for an allowance; `firsts` records the nearest distance each kind of obstacle
  // stopped a candidate at. Formations that need fixing are tried only so far (FIX_TRIES, the conditions checked before
  // the fix): `skipped` says a candidate nearer than the answer was passed over that way. `thorough` tries them all.
  // It starts at the bookmark { from, done, fix, ... } an earlier call stopped at; cut short, it says where it got to.
  function searchFrom(roll, { ignore = null, before = Infinity, firsts = null, thorough = false, each = null } = {}, { from = -Infinity, done = 0, fix = null, fixesLeft = null, probes: probes0 = 0, skipped: skipped0 = false } = {}) {
    const P = prep(roll), area = reachArea(P.allow, P.mode.foes);
    let probes = probes0, skipped = skipped0, atD = -Infinity, atN = 0, passed = 0, fixFrom = fix;
    const fixes = { left: fixesLeft ?? (thorough ? Infinity : FIX_TRIES) };
    // Once the fixes are spent, a formation with a model standing on terrain is not even measured.
    const admit = (x, y, a) => {
      if (!area.admit(x, y, a)) return false;
      if (fixes.left > 0 || !onTerrain(P.mode, area.turned, x, y, a)) return true;
      skipped = true;
      return false;
    };
    const cut = (f) => ({ complete: false, skipped, at: atD, done: atN, fix: f, fixesLeft: Number.isFinite(fixes.left) ? fixes.left : null, probes });
    for (const c of unitCandidates(state, u, target, { boxes: area.boxes, facings: area.facings, admit, known: distances })) {
      if (c.distance < from - 1e-9) continue;
      if (Math.abs(c.distance - from) <= 1e-9 && passed < done) { passed++; continue; }
      if (Math.abs(c.distance - atD) > 1e-9) { atD = c.distance; atN = Math.abs(atD - from) <= 1e-9 ? passed : 0; }
      if (late()) return cut(fixFrom);
      if (c.distance >= before - 1e-9) break;
      const r = evaluate(c, roll, ignore, fixes, thorough, fixFrom);
      fixFrom = null; // only the spot the last call stopped at carries a fix on
      if (r.timedOut) return cut(r.fix);
      atN++;
      if (r.ok && each) { each(distanceOf(r.ok)); continue; }
      if (r.ok) return { complete: true, found: r.ok, cand: c, skipped, shape: shapes.get(P.mode.key + "|" + c.x + "|" + c.y + "|" + c.angle) };
      if (r.skipped) skipped = true;
      if (!firsts || !r.kind) continue;
      let kind = r.kind;
      if (kind === "blocked") kind = firsts.has("terrain") && firsts.has("models") || probes++ >= BLOCK_PROBES ? null : blockedBy(P.mode, r.k, r.pose);
      if (kind && !firsts.has(kind)) firsts.set(kind, c.distance);
    }
    return { complete: true, skipped };
  }
  /** The plan for one allowance (`roll`, null for the plain move), the one path the main answer and every Advance
      table entry take. Answers are exact to within PATH_STEP, as the grid is: when the search passed spots over, it is
      run again trying everything more than PATH_STEP nearer than its answer, and every spot that reaches when the
      answer doesn't. Having found nothing, it tries everything: only that proves nothing fits. Cut short by the clock,
      the answer stands, incomplete. */
  const planAt = (roll, opts = {}) => {
    const r = search(roll, opts);
    if (!r.complete || !r.skipped) return r;
    const d = r.found ? distanceOf(r.found) : Infinity;
    const before = r.found ? (d > 0 ? Math.max(d - PATH_STEP, 1e-6) : 0) : opts.before ?? Infinity;
    if (before <= 0) return r;
    // Nothing the rerun could find would come nearer than the nearest any model can stand: then it is not run.
    if (r.found && nearestStand(roll) >= before - 1e-9) return r;
    const t = search(roll, { ...opts, firsts: null, thorough: true, before });
    if (t.found) return t;
    return t.complete ? r : { ...r, complete: false };
  };
  // The nearest candidate a larger allowance (by PATH_STEP twice) would bring within reach in a straight line.
  const furtherReach = (roll) => {
    const P = prep(roll);
    for (const c of unitCandidates(state, u, target, reachArea(P.allow.map((a) => a + 2 * PATH_STEP), P.mode.foes))) return c.distance;
    return Infinity;
  };
  const distanceOf = (found) => membersDistance(found.copies, target);
  /** A lower bound on how near the target any placement for an allowance can end: over every model, the nearest grid
      pose its reach map reaches within the allowance (and within it in a straight line), less the most a pose off the
      grid can gain (half a square's diagonal, and for a base that turns, a facing's swing). Any placement passes the
      same reach test at the grid pose its models snap to, so none ends nearer. Where a base may end is not asked: a
      model pressed against terrain it may not end on can snap to a grid pose on it. */
  const standMemo = new Map();
  const nearestStand = (roll) => {
    if (standMemo.has(roll)) return standMemo.get(roll);
    const P = prep(roll);
    let best = Infinity;
    slots.forEach((s, k) => {
      const map = P.mode.maps[k], F = map.facings, A = P.allow[s.j] - s.spent;
      const poly0 = modelPolygon(s.v, { ...s.m, x: 0, y: 0 }, 0, 0, 0), reach = Math.max(...poly0.map(([x, y]) => Math.hypot(x, y)));
      const slack = Math.SQRT1_2 * PATH_STEP + (F > 1 ? reach * 2 * Math.sin(Math.PI / (2 * F)) : 0);
      for (let id = 0; id < map.cost.length; id++) {
        if (!withinReach(map.cost[id], A)) continue;
        const q = Math.floor(id / F), x = map.x0 + (q % map.cols) * map.step, y = map.y0 + Math.floor(q / map.cols) * map.step;
        if (Math.hypot(x - s.start[0], y - s.start[1]) > A + Math.SQRT1_2 * PATH_STEP + EPS) continue; // out of reach in a straight line
        best = Math.min(best, reported(target, pointBound(target, x, y, reach) - slack));
      }
    });
    standMemo.set(roll, best);
    return best;
  };

  if (inspect) inspect({ nearestStand, accepted: (roll, before) => { const out = []; return search(roll, { thorough: true, before, each: (d) => out.push(d) }).complete ? out : null; } });
  let complete = true;
  const answer = {};
  const firsts = new Map();
  // A unit with no movement left has nothing to plan, but an Advance may still give it some.
  const spentAll = slots.every((s) => allowFor(s.v, advanceRoll) - s.spent <= EPS);
  const main = spentAll ? { complete: true } : planAt(advanceRoll, { firsts });
  complete &&= main.complete;
  if (main.found) {
    const { copies, routes } = main.found, d = distanceOf(main.found);
    const routeOf = (j, i) => { const k = slots.findIndex((s) => s.j === j && s.i === i); return k < 0 ? [] : routes[k].slice(1).map((p) => [p[0], p[1], p[2]]); };
    const moves = copies.map((w, j) => ({ type: "move", unit: w.id, x: w.x, y: w.y, rotation: w.angle ?? 0, models: w.models.map((m) => ({ x: m.x, y: m.y })), model_routes: w.models.map((_, i) => routeOf(j, i)), alone: true }));
    Object.assign(answer, {
      fits: true,
      placement: { unit: u.id, x: copies[0].x, y: copies[0].y, rotation: copies[0].angle ?? 0, model_routes: moves.flatMap((m) => m.model_routes), moves },
      distance_left: round2(d),
      reached: copies.some((w) => targetDistance(w, target).reached),
      limited_by: [],
    });
    if (!answer.reached && !firsts.has("allowance")) firsts.set("allowance", furtherReach(advanceRoll));
    // A fix that pushed the formation back from the spot limits it too: what it pushed it off, or out of range of.
    let pushed = null;
    if (d >= main.cand.distance + GAIN_MIN) {
      const rigid = main.shape.rigid.flatMap((w) => livePolys(w));
      const foe = state.units.some((v) => v.side !== u.side && isOnTable(v) && v !== target.unit && livePolys(v).some((q) => rigid.some((p) => polyDistance(p, q) <= ENGAGEMENT_RANGE + EPS)));
      pushed = main.shape.fix?.kind ?? (foe ? "models" : null);
    }
    answer.limited_by = ["allowance", "terrain", "models"].filter((k) => k === pushed || (firsts.has(k) && firsts.get(k) <= main.cand.distance - GAIN_MIN)).map((by) => ({ by }));
    for (const n of condNames) {
      if (late()) { complete = false; break; }
      const r = search(advanceRoll, { ignore: n, before: main.cand.distance - GAIN_MIN });
      complete &&= r.complete;
      const gain = r.found ? round2(d - distanceOf(r.found)) : 0;
      if (gain >= GAIN_MIN) answer.limited_by.push({ by: n, gain });
    }
    if (target.kind === "enemy") answer.min_charge = minCharge(d);
  } else if (!main.complete) Object.assign(answer, timedOut());
  else if (spentAll) {
    Object.assign(answer, { fits: false, reason: `${u.name} has already moved ${round2(spentMost)}″ of its ${round2(allowFor(u, advanceRoll))}″ allowance this phase: it has none left`, limited_by: [{ by: "allowance" }] });
  } else {
    const limited = [];
    for (const n of condNames) {
      if (late()) { complete = false; break; }
      const r = planAt(advanceRoll, { ignore: n });
      complete &&= r.complete;
      if (r.found) limited.push({ by: n });
    }
    const kinds = ["allowance", "terrain", "models"].filter((k) => firsts.has(k));
    Object.assign(answer, {
      fits: false,
      reason: limited.length ? `no placement within reach meets ${limited.map((l) => l.by).join(" and ")}`
        : `no placement within the ${spentMost ? round2(allowFor(u, advanceRoll) - spentMost) + "″ left of the " : ""}${round2(allowFor(u, advanceRoll))}″ allowance passes every check${kinds.length ? " (stopped by " + kinds.join(", ") + ")" : ""}`,
      limited_by: [...kinds.map((by) => ({ by })), ...limited],
    });
  }
  // A plain move that reaches needs no Advance: min_advance is 0, with no table.
  if (advanceRoll == null && answer.reached) answer.min_advance = 0;
  else if (advanceRoll == null) {
    // Rolls in rising order, each planned as a move with that roll would be, up to the first that reaches the target:
    // that one is min_advance, and larger rolls are left out.
    answer.advance = [];
    for (const roll of rolls) {
      if (late()) { complete = false; answer.advance.push({ roll, distance_left: null }); continue; }
      const r = planAt(roll);
      complete &&= r.complete;
      const d = r.found ? round2(distanceOf(r.found)) : null;
      answer.advance.push({ roll, distance_left: d });
      if (d === 0) break;
    }
    answer.min_advance = answer.advance.find((a) => a.distance_left === 0)?.roll ?? null;
  }
  answer.complete = complete && !stopped && !unchecked;
  if (unchecked) answer.unchecked = unchecked;
  if (!(complete && !stopped)) answer.progress = { log, at: stopped ?? { step: steps, from: null }, unchecked, grids: made, gridsFrom };
  // An answer that ran out of time never says it doesn't fit, even when only the Advance table or a re-plan was cut short.
  if (!answer.complete && answer.fits === false) Object.assign(answer, { fits: null, reason: answer.reason + "; the search ran out of time before it finished" });
  return answer;
}

/* ---------- planning an arrival ---------- */

/* What a plan cut short has done, as JSON: Infinity is written as null. */
const spotOf = (c) => ({ x: c.x, y: c.y, angle: c.angle, distance: c.distance });
const toLogEntry = (e) => ({ ...e, skippedAt: Number.isFinite(e.skippedAt) ? e.skippedAt : null });
const fromLogEntry = (e) => ({ ...e, skippedAt: e.skippedAt ?? Infinity });

const ARRIVALS = { "drop in": "reserves", "deploy reserves": "reserves", "disembark": "embarked" };
const AREA_KINDS = ["terrain", "models", "edge_band", "transport"]; // what can stop an arrival nearer its goal

/**
 * Where unit `unitId`, with the units attached to it, can be set up by `method` ("drop in", "deploy reserves" or
 * "disembark", the location actions) nearest `near` (a target as planTarget takes it), or, with only `sees`, nearest the
 * unit `sees` names. `sees` is a must_see condition on that unit (it replaces any must_see in `conditions`). No routes
 * are tested: each spot (unitCandidates, nearest first, over the whole board for a drop-in, the battlefield edge bands for
 * a walk-on, the 3″ around the transport for a disembark, clipped to the edge band when it walked on this turn) is placed
 * by placeCandidate with the unit set up there, so fixUnit holds it to the arrival's limits, then checked member by
 * member with placementError and the rule fields the location action passes, and held to `conditions`. Answers are
 * exact to within PATH_STEP, and one clock of `budgetMs` covers everything, as for planMove: out of time, the answer is
 * the nearest found with `complete` false, and `fits` null (not known) when nothing was found, never false. No dice are
 * rolled and `state` is not changed. Throws when neither `near` nor `sees` is given, for an unknown method, and when the
 * unit is not where the method takes it from.
 * Returns { fits, complete, reason?, placement?, distance_left?, reached?, limited_by?, min_charge? }. `placement` is
 * { unit, action, x, y, rotation, models?, changes }: `changes` is the placement as actions, a `location` change, then,
 * for a unit with attached units whose models had to be rearranged, a `fix_unit` change setting every model where the
 * plan puts it (correcting where a unit was just set up is not a move). `models` (the unit's own models, relative to x,
 * y and rotation) is given for a unit with nothing attached. `limited_by` names what stopped the unit getting nearer:
 * "terrain", "models" (other units' bases, or enemies other than the target), "edge_band", "transport", or a condition
 * with the `gain` from dropping it. `min_charge` is given when `near` is an enemy unit.
 */
export function planArrival(state, unitId, method, ctx, { features = [], rulesOf = () => [], near = null, sees = null, conditions = {}, budgetMs = 2000, resume = null, inspect = null } = {}) {
  if (near == null && sees == null) throw new Error("plan_arrival needs near or sees");
  const how = canonicalArrival(method), from = ARRIVALS[how];
  if (!from) throw new Error("Unknown arrival method " + method);
  const deadline = Date.now() + budgetMs, late = () => Date.now() >= deadline;
  const u = knownUnit(state, unitId);
  if (u.locationState !== from) throw new Error(u.name + (from === "embarked" ? " is not embarked" : " is not in reserves"));
  const W = Number(state.board?.width) || 44, H = Number(state.board?.height) || 60;
  const carrier = how === "disembark" ? state.units.find((v) => String(v.id) === String(u.transportId) && v.locationState === "deployed") : null;
  if (how === "disembark" && !carrier) throw new Error(u.name + "'s transport is not on the table");
  const target = planTarget(state, near ?? sees, features, u.side);
  if (target.unit && !isOnTable(target.unit)) throw new Error(target.unit.name + " is not on the table");
  const conds = Object.fromEntries(CONDITIONS.filter((n) => (n === "on_objective" ? typeof conditions.on_objective === "boolean" : conditions[n] != null)).map((n) => [n, conditions[n]]));
  if (sees != null) conds.must_see = { unit: sees };
  checkConditionUnits(state, conds);
  const condNames = Object.keys(conds);
  const timedOut = () => ({ fits: null, complete: false, reason: "no placement was found in time" });

  // The unit and the units arriving with it set up on a copy of the state, as the location action sets them up (at a
  // spot that is only a reference: every candidate moves them), so placeCandidate and fixUnit see units being set up.
  const p0 = { x: W / 2, y: H / 2, angle: u.angle ?? 0 };
  const laid = new Map([[String(u.id), p0], ...attachedPositions(state, u, p0, from).map((r) => [String(r.unit.id), r])]);
  if (target.unit && laid.has(String(target.unit.id))) throw new Error(u.name + " can't arrive toward itself");
  const arriving = { ...state, units: state.units.map((v) => {
    const q = laid.get(String(v.id));
    if (!q) return v;
    const w = structuredClone(v);
    Object.assign(w, { x: q.x, y: q.y, angle: q.angle, locationState: "deployed" });
    for (const k of ["origin", "routes", "moveCost", "moveCostAt", "trail", "spent"]) delete w[k];
    return w;
  }) };
  for (const w of arriving.units) if (laid.has(String(w.id))) markArrival(arriving, w, how, how === "disembark" ? w.transportId : null);
  const uA = arriving.units.find((v) => String(v.id) === String(u.id));
  const place = formationOf(arriving, uA);
  const members = place(p0.x, p0.y, p0.angle).map((p) => p.unit);
  const rule = { action: how, disembark: RULESET.disembark, enemy: RULESET.reserves.enemyDistance, edge: RULESET.reserves.edgeBand, engage: ENGAGEMENT_RANGE };
  const band = how === "deploy reserves" || (how === "disembark" && walkedOnThisTurn(state, carrier)) ? rule.edge : null;
  // How near any enemy a member may be set up: more than 8″ arriving from reserves, outside engagement range disembarking.
  const enemyGap = how === "disembark" ? rule.engage : rule.enemy;
  const floor = target.kind === "enemy" ? enemyGap - EPS : -Infinity; // no placement is nearer an enemy target than this

  // Each live model's centre and inner radius (the circle its base covers) relative to u's centre at u's facing.
  const innerOf = (poly, c) => Math.min(...poly.map((p, i) => pointSegment([c.x, c.y], p, poly[(i + 1) % poly.length])));
  const base = place(0, 0, p0.angle).flatMap((p, j) => {
    const v = { ...p.unit, x: p.x, y: p.y, angle: p.angle };
    return v.models.filter((m) => !m.slain).map((m) => {
      const c = modelCenter(v, m), poly = modelPolygons({ ...v, models: [m] })[0];
      return { x: c.x, y: c.y, inner: innerOf(poly, c), outer: Math.max(...poly.map(([px, py]) => Math.hypot(px - c.x, py - c.y))), lead: j === 0 };
    });
  });
  if (!base.length) return { fits: false, complete: true, reason: u.name + " has no models left" };
  const a0 = p0.angle;
  const round = base.length === 1 && modelDims(uA, uA.models.find((m) => !m.slain)).shape === "circle";
  const facings = round ? [a0] : Array.from({ length: PATH_FACINGS }, (_, k) => (((a0 + (k * 360) / PATH_FACINGS) % 360) + 360) % 360);
  const turned = new Map(facings.map((a) => {
    const t = ((a - a0) * Math.PI) / 180, cs = Math.cos(t), sn = Math.sin(t);
    return [a, base.map((m) => ({ x: m.x * cs - m.y * sn, y: m.x * sn + m.y * cs, inner: m.inner, outer: m.outer }))];
  }));

  // The search area for u's centre: the boxes its own models' centroid can be in (u's centre is within `off` of it).
  const lead = base.filter((m) => m.lead), off = Math.hypot(lead.reduce((t, m) => t + m.x, 0) / lead.length, lead.reduce((t, m) => t + m.y, 0) / lead.length);
  const grow = (b, r) => ({ x0: b.x0 - r, y0: b.y0 - r, x1: b.x1 + r, y1: b.y1 + r });
  const cut = (a, b) => ({ x0: Math.max(a.x0, b.x0), y0: Math.max(a.y0, b.y0), x1: Math.min(a.x1, b.x1), y1: Math.min(a.y1, b.y1) });
  const board = { x0: 0, y0: 0, x1: W, y1: H };
  let boxes = [grow(board, off)];
  if (band != null) boxes = [{ ...board, x1: band }, { ...board, x0: W - band }, { ...board, y1: band }, { ...board, y0: H - band }].map((b) => grow(b, off));
  const hull = carrier ? modelPolygons(carrier) : null;
  if (hull) {
    const hb = grow(boxOf(hull.flat()), rule.disembark + off);
    boxes = boxes.map((b) => cut(b, hb));
  }
  boxes = boxes.filter((b) => b.x0 <= b.x1 && b.y0 <= b.y1);
  // Enemy models as the circles their bases cover; a placement's models stand clear of each by more than enemyGap.
  const foes = state.units.filter((v) => v.side !== u.side && v.locationState === "deployed").flatMap((v) => v.models.map((m) => {
    const c = modelCenter(v, m);
    return { x: c.x, y: c.y, inner: innerOf(modelPolygons({ ...v, models: [m] })[0], c), target: v === target.unit };
  }));
  const tooNear = (gap) => (how === "disembark" ? gap < enemyGap - EPS : gap <= enemyGap);
  // A lower bound on a spot's distance, from its models' centres.
  const spotBound = (x, y, a) => reported(target, Math.min(...turned.get(a).map((m) => pointBound(target, x + m.x, y + m.y, m.outer))));
  const known = new Map();

  // What placementError says is wrong, as a kind: "models" (another unit's bases, or an enemy other than the target),
  // "edge_band", "transport", or null (the board edge, or the target itself).
  const kindOf = (err) => (/on the battlefield/.test(err) ? null : /overlap/.test(err) ? "models"
    : /Too close|engagement range/.test(err) ? (target.unit && err.includes(" " + target.unit.name + (how === "disembark" ? "." : " (")) ? null : "models")
    : /battlefield edge/.test(err) ? "edge_band" : /transport/i.test(err) ? "transport" : null);
  const errorOf = (ws) => {
    for (const w of ws) { const e = placementError(state, w, { x: w.x, y: w.y, angle: w.angle ?? 0 }, rule); if (e) return { kind: kindOf(e) }; }
    return null;
  };
  const endsFree = new Map(members.map((v) => [v, moveLifts(rulesOf(v) ?? [], moveType(arriving, v), v.moveTicks || []).lifted.has("end_terrain")]));

  // How far the target is outside the area the arrival holds the unit to, as targetDistance reports it (0 when the unit
  // can reach it from inside): the edge band, and the transport's reach.
  const asReported = (gap) => reported(target, target.kind === "objective" && !target.rings?.length ? gap - OBJECTIVE_REACH : gap);
  const targetShapes = target.kind === "point" || (target.kind === "objective" && !target.rings?.length) ? [[[target.x, target.y]]] : target.unit ? target.polys : target.rings;
  const areaGap = {
    edge_band: band == null ? 0 : asReported(Math.min(...targetShapes.map((poly) => Math.max(0, Math.min(...poly.map(([x, y]) => Math.min(x - band, W - band - x, y - band, H - band - y))))))),
    transport: !hull ? 0 : asReported(Math.min(...targetShapes.flatMap((poly) => hull.map((h) => (poly.length > 1 ? polyDistance(poly, h) : pointPoly(poly[0], h))))) - rule.disembark),
  };
  // Every model of a placement stands clear of every enemy model: its centre more than enemyGap and both bases' inner
  // radii from the enemy's centre. Over a half-PATH_STEP grid of the board, the nearest the target any such centre can
  // be (a grid point within the grid's slack of one), less the most a base reaches from its centre, bounds every
  // placement from below.
  // A model's base covers the circle of its inner radius, so a model wholly within the edge band, or within 3″ of its
  // transport, has its centre that much inside the limit: centres elsewhere bound nothing either.
  let clearBound = -Infinity;
  {
    const S = PATH_STEP / 2, slack = S * Math.SQRT1_2, innerMin = Math.min(...base.map((m) => m.inner)), outerMax = Math.max(...base.map((m) => m.outer));
    const hullBoxes = hull?.map(boxOf);
    const foeShapes = state.units.filter((v) => v.side !== u.side && v.locationState === "deployed").flatMap((v) => livePolys(v)).map((poly) => ({ poly, b: boxOf(poly) }));
    const allowed = (x, y) => (band == null || Math.min(x, W - x, y, H - y) <= band - innerMin + slack + EPS)
      && (!hull || hull.some((h, n) => boxGap({ x0: x, y0: y, x1: x, y1: y }, hullBoxes[n]) <= rule.disembark - innerMin + slack + EPS && pointPoly([x, y], h) <= rule.disembark - innerMin + slack + EPS));
    let best = Infinity;
    if (foes.length || band != null || hull) for (let x = 0; x <= W + 1e-9; x += S) for (let y = 0; y <= H + 1e-9; y += S) {
      if (!allowed(x, y)) continue;
      const reachIn = enemyGap - EPS + innerMin - slack; // a centre this near an enemy base can't be clear of it
      if (foeShapes.some((f) => boxGap({ x0: x, y0: y, x1: x, y1: y }, f.b) <= reachIn && pointPoly([x, y], f.poly) <= reachIn)) continue;
      best = Math.min(best, pointBound(target, x, y, outerMax + slack));
    }
    if (foes.length || band != null || hull) clearBound = reported(target, best);
  }
  // No placement ends nearer the target than this: the enemy limit toward an enemy, enemies' clearance, and the area's
  // own gap.
  let bound = Math.max(floor, clearBound, areaGap.edge_band, areaGap.transport);
  /** A tighter lower bound, worked out only before a thorough search (which tries every formation that needs fixing,
      and is slow): over the half-step grid nearest the target first, each model's own base at each facing, set clear
      of every enemy base, inside the edge band and the transport's reach and on the board (each within the grid's slack
      of a true placement), and its distance to the target less that slack. Any legal placement has a model standing
      within the slack of such a grid point, at one of the facings, so no placement ends nearer. Kept with the plan's
      progress. */
  let tight = resume?.bound ?? null, tightAt = resume?.tightAt ?? { next: 0, best: null };
  const tightBound = () => {
    if (tight != null) return tight;
    const S = PATH_STEP / 2, slack = S * Math.SQRT1_2;
    const memberIds = new Set(members.map((v) => String(v.id)));
    const shape = (v) => livePolys(v).map((poly) => ({ poly, b: boxOf(poly) }));
    const foeShapes = state.units.filter((v) => v.side !== u.side && v.locationState === "deployed").flatMap(shape);
    const others = state.units.filter((v) => !memberIds.has(String(v.id)) && v.locationState === "deployed").flatMap(shape);
    const near = (gap) => (how === "disembark" ? gap < enemyGap - slack - EPS : gap <= enemyGap - slack);
    // Each kind of model: its base at each facing, about its centre, and the radii of the circles inside and round it.
    const kinds = new Map();
    for (const p of place(0, 0, p0.angle)) for (const m of p.unit.models) if (!m.slain) {
      const key = JSON.stringify(modelDims(p.unit, m));
      if (kinds.has(key)) continue;
      const at = (a) => modelPolygon({ ...p.unit, x: 0, y: 0, angle: a, models: [{ ...m, x: 0, y: 0 }] }, { ...m, x: 0, y: 0 });
      const local = facings.map((a) => at(a)), ring = local[0];
      kinds.set(key, { local, inner: Math.min(...ring.map((q, n) => pointSegment([0, 0], q, ring[(n + 1) % ring.length]))), outer: Math.max(...ring.map(([x, y]) => Math.hypot(x, y))) });
    }
    const innerMin = Math.min(...[...kinds.values()].map((k) => k.inner)), outerMax = Math.max(...[...kinds.values()].map((k) => k.outer));
    const edgeGaps = (x, y) => [x, W - x, y, H - y];
    // A model's base covers the circle of its inner radius, so its centre is at least that far outside every other base.
    const taken = (x, y) => others.some((o) => {
      if (boxGap({ x0: x, y0: y, x1: x, y1: y }, o.b) >= innerMin - slack) return false;
      const edge = Math.min(...o.poly.map((q, n) => pointSegment([x, y], q, o.poly[(n + 1) % o.poly.length])));
      return insidePoly([x, y], o.poly) ? edge > slack : edge < innerMin - slack - EPS;
    });
    const points = [];
    for (let x = 0; x <= W + 1e-9; x += S) for (let y = 0; y <= H + 1e-9; y += S) points.push({ x, y, lb: reported(target, pointBound(target, x, y, outerMax + slack)) });
    points.sort((a, b) => a.lb - b.lb);
    // Out of time, where it got to is kept for the next call (null: not known yet).
    let best = tightAt.best ?? Infinity;
    for (let n = tightAt.next; n < points.length; n++) {
      const pt = points[n], { x, y } = pt;
      if (pt.lb >= best) break;
      if (n % 64 === 0 && late()) { tightAt = { next: n, best: Number.isFinite(best) ? best : null }; return null; }
      if (taken(x, y)) continue;
      for (const k of kinds.values()) {
        // From the centre alone: each limit is surely met at every facing, surely broken at every facing, or to be
        // tried facing by facing.
        const lo = k.inner - slack, hi = k.outer + slack;
        const foes = foeShapes.filter((f) => boxGap({ x0: x, y0: y, x1: x, y1: y }, f.b) <= enemyGap + hi).map((f) => ({ ...f, d: pointPoly([x, y], f.poly) }));
        // The base reaches at least its inner radius toward an enemy, at most its outer radius (each give or take the slack).
        if (foes.some((f) => (how === "disembark" ? f.d - lo < enemyGap - EPS : f.d - lo <= enemyGap))) continue;
        const foesOpen = foes.filter((f) => near(f.d - hi));
        const eg = edgeGaps(x, y), edgeOk = band == null || eg.some((e) => e <= band - hi + EPS);
        if (band != null && !eg.some((e) => e <= band - lo + EPS)) continue;
        const hd = hull ? Math.min(...hull.map((h) => pointPoly([x, y], h))) : 0, hullOk = !hull || hd <= rule.disembark - hi + EPS;
        if (hull && hd > rule.disembark - lo + EPS) continue;
        const boardOk = x >= hi && y >= hi && x <= W - hi && y <= H - hi;
        for (const local of k.local) {
          const poly = local.map(([px, py]) => [px + x, py + y]);
          if (!boardOk && poly.some(([px, py]) => px < -slack || py < -slack || px > W + slack || py > H + slack)) continue;
          if (!edgeOk && ![(q) => q[0], (q) => W - q[0], (q) => q[1], (q) => H - q[1]].some((edge) => poly.every((q) => edge(q) <= band + slack + EPS))) continue;
          if (!hullOk && !poly.every((q) => Math.min(...hull.map((h) => pointPoly(q, h))) <= rule.disembark + slack + EPS)) continue;
          if (foesOpen.length) { const pb = boxOf(poly); if (foesOpen.some((f) => boxGap(pb, f.b) <= enemyGap && near(polyDistance(poly, f.poly)))) continue; }
          best = Math.min(best, reported(target, polysDistance([poly], target).distance - slack));
        }
      }
    }
    return (tight = Math.max(bound, best));
  };
  if (inspect) inspect({ tightBound });
  // A spot is not measured when its circles put it surely nearer than any placement can end, even after a fix taking it
  // PATH_STEP further (toward an enemy target: within that distance of it). A spot whose formation is surely too near an
  // enemy is a formation that needs fixing: a search that doesn't try them all passes it over unmeasured too, and `skip`
  // hears how near it can be. `firsts` records the nearest an enemy other than the target turned a spot down ("models").
  const admitFor = (thorough, skip, firsts) => (!foes.length ? null : (x, y, a) => {
    let gapT = Infinity, near = false, other = false;
    for (const m of turned.get(a)) for (const f of foes) {
      const gap = Math.hypot(x + m.x - f.x, y + m.y - f.y) - m.inner - f.inner;
      if (f.target && gap < gapT) gapT = gap;
      if (tooNear(gap)) { near = true; other ||= !f.target; }
    }
    if (gapT + PATH_STEP + 1e-9 < bound) return false;
    if (thorough || !near) return true;
    const lb = spotBound(x, y, a);
    skip(lb);
    if (firsts && other && !(firsts.get("models") <= lb)) {
      const key = x + "|" + y + "|" + a;
      if (!known.has(key)) known.set(key, membersDistance(place(x, y, a).map((p) => ({ ...p.unit, x: p.x, y: p.y, angle: p.angle })), target));
      if (!(firsts.get("models") <= known.get(key))) firsts.set("models", known.get(key));
    }
    return false;
  });

  const shapes = new Map();
  /** A candidate's checks, kept per spot: searches without a condition share them. */
  function evaluate(c, ignore, fixes, thorough, fixFrom = null) {
    // A spot so near that even a fix taking the unit PATH_STEP further leaves it nearer than any placement can be.
    if (c.distance + PATH_STEP + 1e-9 < bound) return { kind: null };
    const spot = c.x + "|" + c.y + "|" + c.angle;
    let g = shapes.get(spot);
    if (!g) {
      const pl = place(c.x, c.y, c.angle), rigid = members.map((v, j) => ({ ...v, x: pl[j].x, y: pl[j].y, angle: pl[j].angle }));
      const fix = errorOf(rigid) ?? (rigid.some((w, j) => !endsFree.get(members[j]) && endTerrainIssues(ctx, w, w.x, w.y, w.angle ?? 0).length) ? { kind: "terrain" } : null);
      shapes.set(spot, (g = { rigid, fix }));
    }
    // A formation that needs fixing costs placeCandidate two fixUnit solves to turn down: only the nearest few are
    // tried, and none nearer than any placement can be (a fix there ends within PATH_STEP of that bound).
    if (g.placed === undefined && g.fix && (fixes.left <= 0 || (!thorough && c.distance <= bound))) return { ...g.fix, skipped: true };
    const failing = (list) => list.some((n) => n !== ignore);
    if (condNames.length) {
      g.conds ??= groupFailures(state, ctx, g.rigid, conds, features);
      if (failing(g.conds) && !(thorough && g.fix)) return { kind: null, skipped: !!g.fix };
    }
    if (g.placed === undefined) {
      // A fix cut short is not kept: the next call carries it on from where it got to, and counts it then.
      const placed = settle(c, g, fixFrom);
      if (placed.timedOut) return placed;
      if (g.fix) fixes.left--;
      g.placed = placed;
    }
    if (!g.placed.ok) return g.placed;
    if (condNames.length) {
      g.pconds ??= g.placed.ok.moved ? groupFailures(state, ctx, g.placed.ok.copies, conds, features) : g.conds;
      if (failing(g.pconds)) return { kind: null };
    }
    return g.placed;
  }
  // The candidate placed by placeCandidate, every member then checked as the location action checks it.
  function settle(c, g, fixFrom) {
    const r = placeCandidate(arriving, uA, c, target, ctx, rulesOf, deadline, fixFrom);
    if (r?.timedOut) return { kind: null, timedOut: true, fix: r.fix };
    if (!r) return { kind: g.fix?.kind ?? null };
    const copies = members.map((v) => r.state.units.find((w) => String(w.id) === String(v.id)));
    const err = errorOf(copies);
    if (err) return err;
    const moved = copies.some((w, j) => w.models.some((m, i) => { const a = modelCenter(w, m), b = modelCenter(g.rigid[j], g.rigid[j].models[i]); return Math.hypot(a.x - b.x, a.y - b.y) > 1e-6; }));
    return { ok: { copies, positions: r.positions, moved } };
  }
  /** The nearest candidate that passes. Formations that need fixing are tried only so far: `skippedAt` is the nearest
      passed over that way. `thorough` tries them all. */
  // The plan runs the same searches in the same order every time, so what it has done is a log: each finished
  // search's outcome, and where the one stopped short had got to. `resume` replays the log and carries that search on.
  // A spot whose check alone outlasts a call stops the search where it is twice running: the second time it is passed
  // over, unchecked, and the plan can't be complete.
  const log = (resume?.log ?? []).map(fromLogEntry), at = resume?.at ?? null;
  let steps = 0, stopped = null, unchecked = resume?.unchecked ?? 0;
  function search(opts = {}) {
    const n = steps++;
    if (n < log.length) return replay(log[n], opts);
    if (stopped || late()) { stopped ??= { step: n, from: null, skippedAt: Infinity, firsts: null }; return { complete: false, skippedAt: Infinity }; }
    const go = at && at.step === n && at.from != null ? fromLogEntry(at) : null;
    if (go?.firsts && opts.firsts) for (const [k, d] of go.firsts) opts.firsts.set(k, d);
    const stuck = (go?.tries ?? 0) >= 1;
    if (stuck) unchecked++;
    const r = searchFrom(opts, go && !stuck ? go : { from: go?.from ?? -Infinity, done: (go?.done ?? 0) + (stuck ? 1 : 0), skippedAt: go?.skippedAt ?? Infinity, fixesLeft: go?.fixesLeft });
    if (r.complete) log.push({ cand: r.cand ? spotOf(r.cand) : null, skippedAt: r.skippedAt, firsts: opts.firsts ? [...opts.firsts] : null });
    else {
      const same = !stuck && go && r.at === go.from && r.done === go.done && JSON.stringify(r.fix ?? null) === JSON.stringify(go.fix ?? null);
      stopped = { step: n, from: r.at, done: r.done, fix: r.fix ?? null, fixesLeft: r.fixesLeft, tries: same ? (go.tries ?? 0) + 1 : 0, skippedAt: r.skippedAt, firsts: opts.firsts ? [...opts.firsts] : null };
    }
    return r;
  }
  /** A finished search, from the log: the spot it found placed again. */
  function replay(e, opts) {
    if (opts.firsts && e.firsts) for (const [k, d] of e.firsts) opts.firsts.set(k, d);
    if (e.cand) {
      const r = evaluate(e.cand, opts.ignore ?? null, { left: Infinity }, true);
      if (r.ok) return { complete: true, found: r.ok, cand: e.cand, skippedAt: e.skippedAt, shape: shapes.get(e.cand.x + "|" + e.cand.y + "|" + e.cand.angle) };
    }
    return { complete: true, skippedAt: e.skippedAt };
  }
  /** The nearest candidate that passes, from the `done`+1st candidate at distance `from` on (candidates come in the
      same order every time, many at the same distance). Cut short, `at` and `done` say where it had got to. */
  function searchFrom({ ignore = null, before = Infinity, firsts = null, thorough = false } = {}, { from = -Infinity, done = 0, skippedAt: skipped = Infinity, fixesLeft = null, fix = null } = {}) {
    const fixes = { left: fixesLeft ?? (thorough ? Infinity : FIX_TRIES) };
    let skippedAt = skipped, atD = -Infinity, atN = 0, passed = 0, fixFrom = fix;
    const admit = admitFor(thorough, (d) => { skippedAt = Math.min(skippedAt, d); }, firsts);
    for (const c of unitCandidates(arriving, uA, target, { boxes, facings, admit, known })) {
      if (c.distance < from - 1e-9) continue;
      if (Math.abs(c.distance - from) <= 1e-9 && passed < done) { passed++; continue; }
      if (Math.abs(c.distance - atD) > 1e-9) { atD = c.distance; atN = Math.abs(atD - from) <= 1e-9 ? passed : 0; }
      if (late()) return { complete: false, skippedAt, at: atD, done: atN, fix: fixFrom, fixesLeft: fixes.left };
      if (c.distance >= before - 1e-9) break;
      const r = evaluate(c, ignore, fixes, thorough, fixFrom);
      fixFrom = null; // only the spot the last call stopped at carries a fix on
      if (r.timedOut) return { complete: false, skippedAt, at: atD, done: atN, fix: r.fix, fixesLeft: fixes.left };
      atN++;
      if (r.ok) return { complete: true, found: r.ok, cand: c, skippedAt, shape: shapes.get(c.x + "|" + c.y + "|" + c.angle) };
      if (r.skipped) skippedAt = Math.min(skippedAt, c.distance);
      if (firsts && r.kind && !(firsts.get(r.kind) <= c.distance)) firsts.set(r.kind, c.distance);
    }
    return { complete: true, skippedAt };
  }
  const distanceOf = (found) => membersDistance(found.copies, target);
  /** As planMove's planAt: exact to within PATH_STEP. Spots passed over are tried when they are more than PATH_STEP
      nearer than the answer (or reach it when the answer doesn't) and `bound` allows a placement that near;
      having found nothing, everything is tried, as only that proves nothing fits. */
  const planAt = (opts = {}) => {
    const r = search(opts);
    if (!r.complete || !(r.skippedAt < Infinity)) return r;
    let before = opts.before ?? Infinity;
    if (r.found) {
      const d = distanceOf(r.found);
      before = d > 0 ? Math.max(d - PATH_STEP, 1e-6) : 0;
      if (before <= 0 || r.skippedAt >= before - 1e-9 || bound >= before - 1e-9) return r;
      const tb = tightBound();
      if (tb == null) { stopped ??= { step: steps, from: null, skippedAt: Infinity, firsts: null }; return { ...r, complete: false }; }
      if (tb >= before - 1e-9) return r;
    }
    const t = search({ ...opts, firsts: null, thorough: true, before });
    if (t.found) return t;
    return t.complete ? r : { ...r, complete: false };
  };
  let complete = true;
  const answer = {};
  const firsts = new Map();
  const main = planAt({ firsts });
  complete &&= main.complete;
  if (main.found) {
    const { copies, positions, moved } = main.found, d = distanceOf(main.found), c = main.cand;
    let placement;
    if (copies.length === 1) {
      const w = copies[0];
      recentreUnit(w);
      placement = { unit: u.id, action: how, x: w.x, y: w.y, rotation: w.angle ?? 0, models: w.models.map((m) => ({ x: m.x, y: m.y })) };
      placement.changes = [{ type: "location", ...placement }];
    } else {
      placement = { unit: u.id, action: how, x: c.x, y: c.y, rotation: c.angle };
      placement.changes = [{ type: "location", ...placement }, ...(moved ? [{ type: "fix_unit", unit: u.id, positions }] : [])];
    }
    Object.assign(answer, { fits: true, placement, distance_left: round2(d), reached: copies.some((w) => targetDistance(w, target).reached), limited_by: [] });
    // The area limits the unit when the target lies outside it by more than an enemy target lets the unit come anyway.
    const fenced = (k) => areaGap[k] >= (target.kind === "enemy" ? enemyGap : 0) + GAIN_MIN;
    const pushed = d >= c.distance + GAIN_MIN ? main.shape.fix?.kind ?? null : null;
    answer.limited_by = AREA_KINDS.filter((k) => k === pushed || fenced(k) || (firsts.has(k) && firsts.get(k) <= c.distance - GAIN_MIN)).map((by) => ({ by }));
    for (const n of condNames) {
      if (late()) { complete = false; break; }
      const r = search({ ignore: n, before: c.distance - GAIN_MIN });
      complete &&= r.complete;
      const gain = r.found ? round2(d - distanceOf(r.found)) : 0;
      if (gain >= GAIN_MIN) answer.limited_by.push({ by: n, gain });
    }
    if (near != null && target.kind === "enemy") answer.min_charge = minCharge(d);
  } else if (!main.complete) Object.assign(answer, timedOut());
  else {
    const limited = [];
    for (const n of condNames) {
      if (late()) { complete = false; break; }
      const r = planAt({ ignore: n });
      complete &&= r.complete;
      if (r.found) limited.push({ by: n });
    }
    const kinds = AREA_KINDS.filter((k) => firsts.has(k));
    const where = how === "drop in" ? "on the battlefield" : how === "deploy reserves" ? `wholly within ${band}″ of a battlefield edge`
      : `wholly within ${rule.disembark}″ of ${carrier.name}${band != null ? ` and ${band}″ of a battlefield edge` : ""}`;
    Object.assign(answer, {
      fits: false,
      reason: limited.length ? `no ${how} placement ${where} meets ${limited.map((l) => l.by).join(" and ")}`
        : `no ${how} placement ${where} passes every check${kinds.length ? " (stopped by " + kinds.join(", ") + ")" : ""}`,
      limited_by: [...kinds.map((by) => ({ by })), ...limited],
    });
  }
  answer.complete = complete && !stopped && !unchecked;
  if (unchecked) answer.unchecked = unchecked;
  if (!answer.complete && answer.fits === false) Object.assign(answer, { fits: null, reason: answer.reason + "; the search ran out of time before it finished" });
  if (!(complete && !stopped)) answer.progress = { log: log.map(toLogEntry), at: toLogEntry(stopped ?? { step: steps, from: null, skippedAt: Infinity, firsts: null }), unchecked, ...(tight != null ? { bound: tight } : { tightAt }) };
  return answer;
}
