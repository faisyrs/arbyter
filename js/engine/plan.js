// Engine module: plan. Part of the shared engine (no DOM, no network); js/engine.js is the public entry.
// Movement helpers: what a move or arrival is aiming at, how far a placement is from it, whether a placement meets the
// conditions the AI asked for, and where a whole unit could stand. Nothing here changes the state it is given.
import { RULESET } from "../ruleset.js";
import { EPS, attachedPositions, insidePoly, modelCenter, modelPolygons, modelSight, pointPoly, polyDistance, rings } from "./geometry.js";
import { findUnit, unitMembers } from "./datasheets.js";
import { fixUnit } from "./fix.js";
import { PATH_FACINGS, PATH_STEP } from "./pathgrid.js";
import { OBJECTIVE_MARKER_MM, OBJECTIVE_RANGE, isOnTable } from "./state.js";
import { objectivesFromFeatures, onObjective } from "./board.js";
import { terrainLabels } from "./terrain.js";
import { unitVisibility } from "./firing.js";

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
  const mine = livePolys(placed);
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
  const must = conds.must_see;
  if (must) {
    const target = knownUnit(state, must.unit), need = must.at_least ?? 1;
    const theirs = livePolys(target);
    let n = 0;
    const mp = polys();
    for (let i = 0; i < mp.length && n < need; i++) {
      if (mp.length - i + n < need) break;
      const ok = theirs.some((q) => (must.range == null || polyDistance(mp[i], q) <= must.range + EPS) && modelSight(ctx, mp[i], q).visible);
      if (ok) n++;
    }
    if (n < need && fail("must_see")) return out;
  }
  if (conds.hide_from != null) {
    const seen = unitsNamed(state, conds.hide_from, placed);
    if (seen.some((u) => anySees(ctx, livePolys(u), polys())) && fail("hide_from")) return out;
  }
  if (conds.cover_from != null) {
    const shooter = knownUnit(state, conds.cover_from);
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
 * from the nearest model of any member), then by the smallest turn from u's facing. Lazy: a square is measured only
 * once nothing left unmeasured could come before what has been measured, so a caller that stops early pays little.
 */
export function* unitCandidates(state, u, target, { boxes = [], facings } = {}) {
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
  // Entries: a square (k 0, its bound over every facing), a facing at a square (k 1, a bound from its models' centres),
  // a measured candidate (k 2). Ordered by distance (to a millionth of an inch, so rounding noise doesn't outrank a
  // smaller turn), then turn; a measured one first on a tie, as nothing can beat it.
  const level = (d) => Math.round(d * 1e6) / 1e6;
  const q = heap((p, r) => p.d < r.d || (p.d === r.d && (p.t < r.t || (p.t === r.t && p.k > r.k))));
  const seen = new Set();
  for (const b of boxes) {
    for (let i = Math.ceil(b.x0 / PATH_STEP - 1e-9); i * PATH_STEP <= b.x1 + 1e-9; i++)
      for (let j = Math.ceil(b.y0 / PATH_STEP - 1e-9); j * PATH_STEP <= b.y1 + 1e-9; j++) {
        const key = i + "," + j;
        if (seen.has(key)) continue;
        seen.add(key);
        const x = i * PATH_STEP, y = j * PATH_STEP;
        q.push({ k: 0, x, y, d: level(reported(target, pointBound(target, x, y, reach))), t: minTurn });
      }
  }
  while (q.size) {
    const e = q.pop();
    if (e.k === 0) {
      angles.forEach((angle, f) => {
        let d = Infinity;
        for (const m of rotated[f]) d = Math.min(d, pointBound(target, e.x + m.x, e.y + m.y, m.r));
        q.push({ k: 1, x: e.x, y: e.y, f, d: Math.max(e.d, level(reported(target, d))), t: turns[f] });
      });
    } else if (e.k === 1) {
      const d = membersDistance(place(e.x, e.y, angles[e.f]).map((p) => ({ ...p.unit, x: p.x, y: p.y, angle: p.angle })), target);
      q.push({ k: 2, x: e.x, y: e.y, f: e.f, d: level(d), distance: d, t: e.t });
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
 * PATH_STEP is null too: the fix has taken the unit away from the spot.
 * Returns { state, positions }: a new state with the members where they end (`state` itself is not changed), and
 * every model's centre in the form the `fix_unit` action takes. The members' routes and move costs are cleared: the
 * move to the spot has not been routed yet.
 */
export function placeCandidate(state, u, cand, target, ctx, rulesOf = () => []) {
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

  const limit = (cand.distance ?? membersDistance(members, target)) + PATH_STEP + 1e-9;
  let r = fixUnit(moved, u.id, ctx, { rulesOf, keep });
  if (r.ok && !r.moved) return membersDistance(members, target) <= limit ? { state: moved, positions: r.positions } : null;
  if (!(r.ok && r.positions.every((p) => shift(p) <= RULESET.tidyMax + 1e-9))) {
    r = fixUnit(moved, u.id, ctx, { rulesOf });
    if (!r.ok) return null;
  }
  // Each model's place written into its copy, relative to its unit's centre and facing.
  for (const p of r.positions) {
    const v = members.find((w) => String(w.id) === String(p.unit)), i = v.models.findIndex((m, k) => midOf(v, k) === Number(p.mid));
    const t = -((v.angle ?? 0) * Math.PI) / 180, c = Math.cos(t), s = Math.sin(t), dx = p.x - v.x, dy = p.y - v.y;
    v.models[i] = { ...v.models[i], x: dx * c - dy * s, y: dx * s + dy * c };
  }
  return membersDistance(members, target) <= limit ? { state: moved, positions: r.positions } : null;
}
