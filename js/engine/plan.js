// Engine module: plan. Part of the shared engine (no DOM, no network); js/engine.js is the public entry.
// Movement helpers: what a move or arrival is aiming at, how far a placement is from it, and whether a placement
// meets the conditions the AI asked for. Everything here reads a placement and never changes it.
import { EPS, insidePoly, modelPolygons, modelSight, pointPoly, polyDistance, rings } from "./geometry.js";
import { findUnit } from "./datasheets.js";
import { OBJECTIVE_MARKER_MM, OBJECTIVE_RANGE, isOnTable } from "./state.js";
import { objectivesFromFeatures, onObjective } from "./board.js";
import { terrainLabels } from "./terrain.js";
import { unitVisibility } from "./firing.js";

const FRIEND_REACH = 1; // a friendly unit is reached when a model is within this many inches of it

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
    const reach = OBJECTIVE_RANGE + OBJECTIVE_MARKER_MM / 25.4 / 2;
    let best = Infinity;
    for (const poly of mine) best = Math.min(best, pointPoly([target.x, target.y], poly));
    best = Math.max(0, best - reach);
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
