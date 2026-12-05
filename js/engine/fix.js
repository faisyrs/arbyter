// Engine module: fix. Part of the shared engine (no DOM, no network); js/engine.js is the public entry.
// Fix Unit: rearrange a unit's models (with the units attached to it) so the move can end where they stand.
import { RULESET } from "../ruleset.js";
import { EPS, centresOf, convexHull, footprintTerrain, modelCenter, modelPolygon, modelPolygons, pointPoly, polyDistance, round2 } from "./geometry.js";
import { unitMembers } from "./datasheets.js";
import { ENGAGEMENT_RANGE, allowance, deploymentStatus, isOnTable, resetOrigin } from "./state.js";
import { END_ENGAGED_KINDS, awayFromStart, extendRoutes, moveCheck, moveCost, moveLifts, moveType, routesOf, tidyPath } from "./routes.js";
import { coherency, edgeDistances, footprintWithin, settingUp, walkedOnThisTurn } from "./board.js";
import { canonicalArrival } from "./vocabulary.js";

const midOf = (u, i) => (Number(u.models?.[i]?.mid) > 0 ? Number(u.models[i].mid) : i + 1);
const sameId = (a, b) => String(a) === String(b);

/**
 * Put models where `positions` says ([{ unit (id), mid (the model's number), x, y (its centre on the board) }]), as a
 * move of each unit named: during deployment the unit is set up again there (its move starts there); otherwise each
 * model's route is extended to its new place and tidied, and the move is costed (u.moveCost, u.moveCostAt).
 * `rulesOf(u)` gives the rules that can lift a check. A unit none of whose models changes place is left as it is.
 * Changes `state`; returns the units moved. Throws on a unit not on
 * the table, a model number the unit lacks, or a position without x and y.
 */
export function placeModels(state, positions, ctx, { rulesOf = () => [] } = {}) {
  const byUnit = new Map();
  for (const p of positions || []) {
    const u = (state.units || []).find((v) => sameId(v.id, p?.unit));
    if (!u || !isOnTable(u)) throw Error("unit " + p?.unit + " is not on the table");
    const i = (u.models || []).findIndex((m, k) => midOf(u, k) === Number(p.mid));
    if (i < 0) throw Error(u.name + " has no model #" + p.mid);
    if (!Number.isFinite(Number(p.x)) || !Number.isFinite(Number(p.y))) throw Error("x and y required");
    if (!byUnit.has(u)) byUnit.set(u, []);
    byUnit.get(u).push([i, Number(p.x), Number(p.y)]);
  }
  const deploying = deploymentStatus(state).active;
  // Correcting where a unit was set up this phase (deploying, or arriving) sets it up again: it is not a move.
  const setUp = new Set([...byUnit.keys()].filter((u) => deploying || settingUp(state, u)));
  // A unit whose models are all where they already stand is left untouched (no origin, route or cost change).
  for (const [u, list] of [...byUnit]) if (list.every(([i, x, y]) => { const c = modelCenter(u, u.models[i]); return Math.hypot(c.x - x, c.y - y) < 1e-9; })) byUnit.delete(u);
  for (const [u, list] of byUnit) {
    if (!u.origin || u.origin.models?.length !== u.models.length) resetOrigin(u);
    const a = -((u.angle ?? 0) * Math.PI) / 180, c = Math.cos(a), d = Math.sin(a);
    for (const [i, x, y] of list) { const dx = x - u.x, dy = y - u.y; u.models[i].x = dx * c - dy * d; u.models[i].y = dx * d + dy * c; }
    if (setUp.has(u)) { resetOrigin(u); continue; }
    const { lifted } = moveLifts(rulesOf(u) ?? [], moveType(state, u), u.moveTicks || []);
    if (!(Array.isArray(u.routes) && u.routes.length === u.models.length)) delete u.routes;
    extendRoutes(u, []);
    u.routes = u.routes.map((r, i) => tidyPath(state, u, i, r, ctx, lifted));
    u.moveCost = moveCost(state, u, ctx, lifted).cost;
    u.moveCostAt = centresOf(u);
  }
  return [...byUnit.keys()];
}

/* ---------- the push-apart ---------- */

const GAP = 0.02; // inches: how far apart a push leaves two bases, and the margin kept from what a model may not end near
const HULL_STEPS = [0, 0.25, 0.5, 0.75, 1, 1.5, 2, 2.5, 3]; // inches the group's outline may grow by
const MAX_ITER = 60;
const STALL = 12; // rounds of a push-apart without fewer problems before it gives up
const DIRS = Array.from({ length: 24 }, (_, k) => [Math.cos((k * Math.PI) / 12), Math.sin((k * Math.PI) / 12)]);
const OUT_OF_TIME = Symbol("out of time"); // thrown from the push-apart when the caller's deadline passes
const RADII = [...Array.from({ length: 20 }, (_, k) => (k + 1) * 0.05), ...Array.from({ length: 20 }, (_, k) => 1.25 + k * 0.25), ...Array.from({ length: 12 }, (_, k) => 6.5 + k * 0.5)];

const boundsOf = (poly) => {
  let x0 = Infinity, y0 = Infinity, x1 = -Infinity, y1 = -Infinity;
  for (const [x, y] of poly) { x0 = Math.min(x0, x); y0 = Math.min(y0, y); x1 = Math.max(x1, x); y1 = Math.max(y1, y); }
  return { x0, y0, x1, y1 };
};
/** The radius of the largest circle about (cx, cy) inside the convex polygon `conv` (0 when the point is outside it). */
function inRadius(conv, cx = 0, cy = 0) {
  if (conv.length < 3) return 0;
  const area = conv.reduce((t, p, i) => { const q = conv[(i + 1) % conv.length]; return t + p[0] * q[1] - q[0] * p[1]; }, 0), sign = area < 0 ? -1 : 1;
  let r = Infinity;
  conv.forEach((p, i) => {
    const q = conv[(i + 1) % conv.length], dx = q[0] - p[0], dy = q[1] - p[1], l = Math.hypot(dx, dy);
    if (l > 1e-12) r = Math.min(r, (sign * (dx * (cy - p[1]) - dy * (cx - p[0]))) / l);
  });
  return Math.max(0, r);
}
/** Is the gap between polygons a and b (each with its centre c, outer radius r and inner radius rin) at most `limit`?
    The circles decide when they can; only between them is the exact distance worked out. */
const within = (a, b, limit) => {
  const cd = Math.hypot(a.c.x - b.c.x, a.c.y - b.c.y);
  if (cd - a.r - b.r > limit) return false;
  if (cd - a.rin - b.rin <= limit) return true;
  return polyDistance(typeof a.poly === "function" ? a.poly() : a.poly, typeof b.poly === "function" ? b.poly() : b.poly) <= limit;
};
const boxGap = (a, b) => Math.hypot(Math.max(0, a.x0 - b.x1, b.x0 - a.x1), Math.max(0, a.y0 - b.y1, b.y0 - a.y1));

/** The shortest push that separates convex polygons a and b ({ x, y } unit direction to move a, d its length), or null
    when they are more than `m` apart (bases closer than m are pushed too: d is then negative, less than the gap). */
function separation(a, b, m = 0) {
  let best = null;
  for (const p of [a, b])
    for (let i = 0; i < p.length; i++) {
      const q = p[(i + 1) % p.length], dx = q[0] - p[i][0], dy = q[1] - p[i][1], l = Math.hypot(dx, dy);
      if (l < 1e-9) continue;
      const x = -dy / l, y = dx / l;
      let al = Infinity, ah = -Infinity, bl = Infinity, bh = -Infinity;
      for (const v of a) { const t = v[0] * x + v[1] * y; al = Math.min(al, t); ah = Math.max(ah, t); }
      for (const v of b) { const t = v[0] * x + v[1] * y; bl = Math.min(bl, t); bh = Math.max(bh, t); }
      const left = ah - bl, right = bh - al;
      if (left <= -m || right <= -m) return null;
      const d = Math.min(left, right), sign = left < right ? -1 : 1;
      if (!best || d < best.d) best = { x: x * sign, y: y * sign, d };
    }
  return best;
}

/**
 * Fix Unit: rearrange the models of unit `unitId` and the units attached with it so that none overlaps another model,
 * stands on terrain a move may not end on (endTerrainIssues; unless a rule lifts `end_terrain`), ends within engagement
 * range of an enemy it was not already engaged with when its move kind may not (unless a rule lifts `end_engaged`),
 * leaves the board, goes further than its allowance from where its move began, or (while deploying) leaves its
 * deployment zone; and so the unit is in coherency. A unit that falls back may end within engagement range of no enemy.
 * A unit that came onto the table this phase keeps to its placement limits: wholly within 3″ of the transport it left
 * (and, if that transport walked on this turn, wholly within 6″ of a battlefield edge); arriving from reserves, more
 * than 8″ from every enemy, and walking on, wholly within 6″ of the edge it came on from. Models move as little as they can and stay inside the outline of
 * where they stand and where their move began, grown by up to 3″ when they must.
 * ctx: the terrain context; rules: the rules that can lift a check (or rulesOf(u), per member); zoneOf(u): the unit's
 * deployment zone, or null; keep: a Set of "<unitId>:<mid>" keys for the models that hold their place (the ones the
 * player just moved). Their unit-mates give way to them; a kept model moves only when it is itself somewhere it may not
 * end, or when none of its unit-mates can move to close a gap.
 * deadline: a Date.now() time after which the search stops: it then returns ok false and timedOut true (not known, not
 * proved impossible), with the models where they stand, and `step`, the outline growth it had got to; fromStep starts
 * there (the growths before it found no full solution), and the best try is then chosen among the growths it ran.
 * Returns { ok, moved, positions: [{ unit, mid, x, y }] (every model's centre), issues: [{ text, unit, mid }] }: ok when
 * nothing is left wrong; otherwise the best try (fewest problems, then least movement) and what is still wrong with it
 * (mid null: the unit as a whole). moved: whether any model is placed away from where it stands. The positions are what
 * the `fix_unit` action takes.
 */
export function fixUnit(state, unitId, ctx, { rules = [], rulesOf = null, zoneOf = () => null, keep = null, deadline = null, fromStep = 0 } = {}) {
  const ruleFor = rulesOf || (() => rules);
  const late = () => deadline != null && Date.now() >= deadline;
  const u0 = (state.units || []).find((v) => sameId(v.id, unitId));
  if (!u0 || !isOnTable(u0)) return { ok: false, positions: [], issues: [{ text: "The unit is not on the table", unit: unitId, mid: null }] };
  const group = unitMembers(state, u0).filter(isOnTable), ids = new Set(group.map((v) => String(v.id)));
  const W = Number(state.board?.width) || 44, H = Number(state.board?.height) || 60;
  const ER = ENGAGEMENT_RANGE, RANGE = RULESET.coherency.range, SPREAD = RULESET.coherency.maxSpread;
  const deploying = deploymentStatus(state).active;

  const EDGE_NAME = ["left", "right", "top", "bottom"];
  /** The limits on where a unit that came onto the table this phase may stand: wholly within `near` of its transport
      (`hull`); wholly within `band` of a battlefield edge (walking on, or leaving a transport that walked on this turn);
      more than `enemy` from every enemy (arriving from reserves). Such a unit may not end within engagement range of an
      enemy either. Null for any other unit. */
  const placeRule = (v) => {
    if (deploying || !settingUp(state, v)) return null;
    const how = canonicalArrival(v.arrivalMethod), band = RULESET.reserves.edgeBand;
    if (how === "disembark") {
      const from = v.arrival?.from ?? v.transportId, carrier = (state.units || []).find((w) => sameId(w.id, from) && isOnTable(w));
      if (!carrier) return {};
      return { hull: v.arrival?.hull ?? modelPolygons(carrier), carrier: carrier.name, near: RULESET.disembark, band: walkedOnThisTurn(state, carrier) ? band : null };
    }
    if (how === "deploy reserves") return { band, enemy: RULESET.reserves.enemyDistance };
    if (how === "drop in" || how === "quick arrival") return { enemy: RULESET.reserves.enemyDistance };
    return null;
  };
  // Each member: the checks its rules lift for its kind of move, and what its move has cost so far.
  const members = group.map((v) => {
    const kind = moveType(state, v), { lifted } = moveLifts(ruleFor(v) ?? [], kind, v.moveTicks || []);
    // Setting a unit up is not a move: no allowance holds it.
    const place = placeRule(v), hasOrigin = !!v.origin && v.origin.models?.length === v.models.length, al = place ? null : allowance(v);
    const mc = hasOrigin && al != null ? moveCost(state, v, ctx, lifted) : null;
    // A unit that falls back leaves its combats: it may end within engagement range of no enemy at all. One that began
    // engaged and hasn't moved is only being tidied where it stands, so it stays in its combats.
    const leaves = (kind === "fall_back" && (v.moveKind === "fall_back" || awayFromStart(v))) || !!place;
    return { v, kind, routes: routesOf(v), zone: deploying ? zoneOf(v) || null : null, lifted, terrain: !lifted.has("end_terrain"),
      engage: !lifted.has("end_engaged") && (END_ENGAGED_KINDS.includes(kind) || !!place), leaves, place, hasOrigin, al, mc };
  });
  // Each living model: its footprint about its centre, and how far from where it may go (its anchor). A model measures
  // from where its move began, unless its route has corners and costs more than the straight line: then it has what is
  // left after the route, from where it stands.
  const items = [];
  for (const mem of members)
    mem.v.models.forEach((m, i) => {
      if (m.slain) return;
      const c = modelCenter(mem.v, m), shape = modelPolygon(mem.v, m).map(([x, y]) => [x - c.x, y - c.y]);
      const origin = mem.hasOrigin ? mem.v.origin.models[i] : c, used = mem.mc?.models[i];
      const straight = !used || used.used === "straight" || (mem.routes[i]?.length ?? 0) <= 2;
      const anchor = straight ? { x: origin.x, y: origin.y } : { x: c.x, y: c.y };
      const limit = mem.al == null ? Infinity : straight ? mem.al : Math.max(0, mem.al - used.cost);
      const xs = shape.map((p) => p[0]), ys = shape.map((p) => p[1]);
      items.push({ mem, v: mem.v, i, kept: !!keep?.has(String(mem.v.id) + ":" + midOf(mem.v, i)), origin: { x: origin.x, y: origin.y }, mid: midOf(mem.v, i), shape, conv: convexHull(shape),
        r: Math.max(...shape.map(([x, y]) => Math.hypot(x, y))), rin: inRadius(convexHull(shape)), minX: Math.min(...xs), maxX: Math.max(...xs), minY: Math.min(...ys), maxY: Math.max(...ys), p0: c, anchor, limit });
    });
  const positionsOf = (ps) => items.map((it, k) => ({ unit: it.v.id, mid: it.mid, x: ps[k].x, y: ps[k].y }));
  if (!items.length) return { ok: true, moved: false, positions: [], issues: [] };
  // A unit held to an edge band keeps to the edge its models are now nearest (the one the farthest of them is closest to).
  const edges = edgeDistances(W, H);
  for (const mem of members) {
    if (mem.place?.band == null) continue;
    const pts = items.filter((it) => it.mem === mem).flatMap((it) => it.shape.map(([x, y]) => [x + it.p0.x, y + it.p0.y]));
    const worst = edges.map((f) => Math.max(...pts.map(f)));
    mem.edge = worst.indexOf(Math.min(...worst));
  }
  /** Does a footprint break its unit's placement limits (transport, edge band)? Enemy distance is checked with the others. */
  // margin: how far inside the limit the push-apart keeps a model (the final check allows EPS over, like placementError).
  const placeOff = (mem, poly, margin = 1e-3) => {
    const pl = mem.place;
    if (!pl) return null;
    if (pl.hull && poly.some((q) => Math.min(...pl.hull.map((h) => pointPoly(q, h))) > pl.near - margin)) return "not wholly within " + pl.near + "″ of " + pl.carrier;
    if (pl.band != null && poly.some((q) => edges[mem.edge](q) > pl.band - margin)) return "not wholly within " + pl.band + "″ of the " + EDGE_NAME[mem.edge] + " battlefield edge";
    return null;
  };

  // What a model may not touch, culled to what is within its reach: other units' models (enemies also for engagement).
  const maxR = Math.max(...items.map((it) => it.r)), reach = 12 + ER + maxR;
  const area = { x0: Math.min(...items.map((it) => it.p0.x)) - reach, y0: Math.min(...items.map((it) => it.p0.y)) - reach, x1: Math.max(...items.map((it) => it.p0.x)) + reach, y1: Math.max(...items.map((it) => it.p0.y)) + reach };
  const others = [];
  for (const v of state.units || []) {
    if (ids.has(String(v.id)) || !isOnTable(v)) continue;
    for (const m of v.models || []) {
      if (m.slain) continue;
      const poly = modelPolygon(v, m), b = boundsOf(poly);
      if (boxGap(b, area) > 0) continue;
      const conv = convexHull(poly), c = { x: poly.reduce((t, p) => t + p[0], 0) / poly.length, y: poly.reduce((t, p) => t + p[1], 0) / poly.length };
      others.push({ poly, conv, b, c, r: Math.max(...poly.map(([x, y]) => Math.hypot(x - c.x, y - c.y))), rin: inRadius(conv, c.x, c.y), enemy: v.side !== u0.side, unit: String(v.id), name: v.name });
    }
  }
  // The enemy units each model was already engaged with: where its move began, and, outside the Movement phase (where
  // no move into combat is being corrected), where it stands. A fix never pushes a model away from them.
  const engagedAt = (it, p) => others.filter((o) => o.enemy && within({ c: p, r: it.r, rin: it.rin, poly: it.shape.map(([x, y]) => [x + p.x, y + p.y]) }, o, ER + EPS)).map((o) => o.unit);
  const inCombatAlready = state.turn?.phase !== "movement";
  for (const it of items) {
    const now = engagedAt(it, it.p0);
    it.engagedWith = it.mem.leaves ? new Set() : new Set([...engagedAt(it, it.origin), ...(inCombatAlready ? now : [])]);
    // The enemy units it is in combat with now and was already: it must stay within engagement range of each.
    it.stay = [...new Set(now.filter((id) => it.engagedWith.has(id)))].map((id) => others.filter((o) => o.unit === id));
  }
  // The group's outline (convex hull) as half-planes { x, y, c }: n·p <= c inside; and each model's reach along each normal.
  // Where the models stand and where their move began: stepping back along the move is always inside it.
  const outline = convexHull(items.flatMap((it) => [it.p0, it.origin].flatMap((p) => it.shape.map(([x, y]) => [x + p.x, y + p.y]))));
  const mid0 = outline.reduce((s, p) => ({ x: s.x + p[0] / outline.length, y: s.y + p[1] / outline.length }), { x: 0, y: 0 });
  const planes = outline.length < 3 ? [] : outline.map((p, i) => {
    const q = outline[(i + 1) % outline.length], dx = q[0] - p[0], dy = q[1] - p[1], l = Math.hypot(dx, dy) || 1;
    let x = dy / l, y = -dx / l, c = x * p[0] + y * p[1];
    if (x * mid0.x + y * mid0.y > c) { x = -x; y = -y; c = -c; }
    return { x, y, c };
  });
  const sup = items.map((it) => planes.map((h) => Math.max(...it.shape.map((v) => v[0] * h.x + v[1] * h.y))));

  const polyAt = (k, p) => items[k].shape.map(([x, y]) => [x + p.x, y + p.y]);
  const convAt = (k, p) => items[k].conv.map(([x, y]) => [x + p.x, y + p.y]);
  /** Model k at p as within() takes it (its outline worked out only when needed). */
  const disc = (k, p) => ({ c: p, r: items[k].r, rin: items[k].rin, poly: () => polyAt(k, p) });
  const boxAt = (k, p) => ({ x0: p.x + items[k].minX, y0: p.y + items[k].minY, x1: p.x + items[k].maxX, y1: p.y + items[k].maxY });
  /** Is centre p a place model k may stand: on the board, within its allowance, inside the outline grown by `grow`? */
  const admissible = (k, p, grow) => {
    const it = items[k];
    if (p.x + it.minX < -1e-9 || p.y + it.minY < -1e-9 || p.x + it.maxX > W + 1e-9 || p.y + it.maxY > H + 1e-9) return false;
    if (Math.hypot(p.x - it.anchor.x, p.y - it.anchor.y) > it.limit + 1e-7) return false;
    return planes.every((h, n) => p.x * h.x + p.y * h.y + sup[k][n] <= h.c + grow + 1e-6);
  };
  /** Bring centre p back inside what model k may do (outline, board, allowance), in place. */
  const project = (k, p, grow) => {
    const it = items[k];
    for (let round = 0; round < 5; round++) {
      planes.forEach((h, n) => { const d = p.x * h.x + p.y * h.y + sup[k][n] - h.c - grow; if (d > 0) { p.x -= d * h.x; p.y -= d * h.y; } });
      p.x = Math.max(-it.minX, Math.min(W - it.maxX, p.x)); p.y = Math.max(-it.minY, Math.min(H - it.maxY, p.y));
      const dx = p.x - it.anchor.x, dy = p.y - it.anchor.y, d = Math.hypot(dx, dy);
      if (d > it.limit) { const s = d > 0 ? it.limit / d : 0; p.x = it.anchor.x + dx * s; p.y = it.anchor.y + dy * s; }
    }
  };
  /** Is model k at p somewhere it may not end: touching another unit's model, on terrain it may not end on, (when its
      move may not end there) within the engagement range of an enemy it was not already engaged with, out of range of an
      enemy it is in combat with, or (while deploying) outside its deployment zone? */
  const blocked = (k, p) => {
    const it = items[k], d = disc(k, p), b = boxAt(k, p);
    for (const o of others) {
      const g = boxGap(b, o.b);
      if (g <= GAP && within(d, o, GAP / 2)) return true;
      if (o.enemy && it.mem.engage && !it.engagedWith.has(o.unit) && g <= ER + GAP && within(d, o, ER + GAP)) return true;
      const keep = it.mem.place?.enemy;
      if (o.enemy && keep != null && g <= keep + GAP && within(d, o, keep + GAP)) return true;
    }
    if (it.mem.place && placeOff(it.mem, polyAt(k, p))) return true;
    if (it.stay.some((foe) => !foe.some((o) => boxGap(b, o.b) <= ER && within(d, o, ER)))) return true;
    if (it.mem.zone && !footprintWithin(polyAt(k, p), it.mem.zone)) return true;
    return it.mem.terrain && footprintTerrain(ctx, polyAt(k, p)).length > 0;
  };
  const touching = (j, k, ps) => within(disc(j, ps[j]), disc(k, ps[k]), EPS);
  /** The nearest free place for model k: rings round p, the nearest ring with any; on it, the spot overlapping fewest of
      its own unit, then nearest where its move began (the way it came is clear of what it ran into). Null when none. */
  const escape = (k, ps, grow) => {
    const it = items[k], p = ps[k], cap = it.limit + Math.hypot(p.x - it.anchor.x, p.y - it.anchor.y);
    for (const r of RADII) {
      if (r > cap + 1e-9) break;
      if (late()) throw OUT_OF_TIME;
      let best = null;
      for (const [dx, dy] of DIRS) {
        const q = { x: p.x + dx * r, y: p.y + dy * r };
        if (!admissible(k, q, grow) || blocked(k, q)) continue;
        const save = ps[k]; ps[k] = q;
        let over = 0;
        for (let j = 0; j < items.length; j++) if (j !== k && touching(j, k, ps)) over++;
        ps[k] = save;
        const score = over * 1e6 + Math.hypot(q.x - it.anchor.x, q.y - it.anchor.y);
        if (!best || score < best.score) best = { q, score };
      }
      if (best) return best.q;
    }
    return null;
  };
  /** Model k's nearest fellow model: [index, gap between bases]. A model within coherency range of another is answered
      at once (with that one); far apart, the gap is the circles' (a little less than the bases'). */
  const nearestMate = (k, ps) => {
    let best = [-1, Infinity];
    const dk = disc(k, ps[k]);
    for (let j = 0; j < items.length; j++) {
      if (j === k) continue;
      const cd = Math.hypot(ps[j].x - ps[k].x, ps[j].y - ps[k].y), lo = cd - items[j].r - items[k].r;
      if (lo >= best[1]) continue;
      if (within(dk, disc(j, ps[j]), RANGE + EPS)) return [j, Math.max(0, lo)];
      best = [j, lo];
    }
    return best;
  };
  /** How many things are still wrong with an arrangement, as the push-apart sees them (0: it looks right). */
  const problems = (ps, grow) => {
    let n = 0;
    for (let k = 0; k < items.length; k++) {
      if (!admissible(k, ps[k], grow) || blocked(k, ps[k])) n++;
      for (let j = k + 1; j < items.length; j++) if (touching(j, k, ps)) n++;
      if (items.length > 1 && nearestMate(k, ps)[1] > RANGE + EPS) n++;
    }
    for (let k = 0; k < items.length; k++)
      for (let j = k + 1; j < items.length; j++)
        if (Math.hypot(ps[j].x - ps[k].x, ps[j].y - ps[k].y) - items[j].r - items[k].r > SPREAD) { n++; k = items.length; break; }
    return n;
  };
  // A kept model's movement counts ten times: of two tries, the one that moves its unit-mates instead is preferred.
  const moved = (ps) => ps.reduce((s, p, k) => s + Math.hypot(p.x - items[k].p0.x, p.y - items[k].p0.y) * (items[k].kept ? 10 : 1), 0);

  /** One push-apart with the outline grown by `grow`: from where the models stand, until nothing moves or it looks right. */
  const solve = (grow) => {
    const ps = items.map((it) => ({ ...it.p0 }));
    let fewest = Infinity, since = 0;
    for (let iter = 0; iter < MAX_ITER; iter++) {
      if (late()) throw OUT_OF_TIME;
      const before = ps.map((p) => ({ ...p }));
      // Apart from each other: each of an overlapping pair goes half the way.
      for (let k = 0; k < items.length; k++)
        for (let j = k + 1; j < items.length; j++) {
          if (Math.hypot(ps[j].x - ps[k].x, ps[j].y - ps[k].y) >= items[j].r + items[k].r + GAP) continue;
          const s = separation(convAt(k, ps[k]), convAt(j, ps[j]), GAP / 2);
          if (!s) continue;
          // A kept model holds its place: the other goes all the way, unless it may not end there. Otherwise half each,
          // unless that puts one where it may not end (terrain, engagement range): then the other goes all the way.
          const d = s.d + GAP;
          if (items[k].kept !== items[j].kept) {
            const [a, sign] = items[k].kept ? [j, -1] : [k, 1], q = { x: ps[a].x + sign * s.x * d, y: ps[a].y + sign * s.y * d };
            if (!blocked(a, q)) { ps[a] = q; project(a, ps[a], grow); continue; }
          }
          const kq = { x: ps[k].x + (s.x * d) / 2, y: ps[k].y + (s.y * d) / 2 }, jq = { x: ps[j].x - (s.x * d) / 2, y: ps[j].y - (s.y * d) / 2 };
          const kb = blocked(k, kq), jb = blocked(j, jq);
          if (kb && !jb) ps[j] = { x: ps[j].x - s.x * d, y: ps[j].y - s.y * d };
          else if (jb && !kb) ps[k] = { x: ps[k].x + s.x * d, y: ps[k].y + s.y * d };
          else { ps[k] = kq; ps[j] = jq; }
          project(k, ps[k], grow); project(j, ps[j], grow);
        }
      for (let k = 0; k < items.length; k++) {
        // Off other units' models, the whole way.
        const b = boxAt(k, ps[k]);
        for (const o of others) {
          if (boxGap(b, o.b) > GAP) continue;
          const s = separation(convAt(k, ps[k]), o.conv, GAP / 2);
          if (s) { ps[k].x += s.x * (s.d + GAP); ps[k].y += s.y * (s.d + GAP); }
        }
        project(k, ps[k], grow);
        // Out of terrain and engagement range: to the nearest free place.
        if (blocked(k, ps[k])) { const q = escape(k, ps, grow); if (q) ps[k] = q; }
        // Back into coherency: a stray model goes toward its nearest fellow model until it is in range. A stray kept model
        // stays, and its nearest fellow model comes to it instead, unless that one is kept too or may not end there.
        if (items.length > 1) {
          const [j, gap] = nearestMate(k, ps);
          if (j >= 0 && gap > RANGE + EPS) {
            const step = gap - RANGE + 0.1;
            const toward = (a, b) => {
              const dx = ps[b].x - ps[a].x, dy = ps[b].y - ps[a].y, l = Math.hypot(dx, dy) || 1, q = { x: ps[a].x + (dx / l) * step, y: ps[a].y + (dy / l) * step };
              project(a, q, grow);
              if (blocked(a, q)) return false;
              ps[a] = q;
              return true;
            };
            if (!(items[k].kept && !items[j].kept && toward(j, k))) toward(k, j);
          }
        }
      }
      // Max spread: the widest pair beyond it each step toward the other by half the excess (within outline, allowance,
      // and only to a place the model may end).
      if (items.length > 1) {
        let w = null;
        for (let k = 0; k < items.length; k++) for (let j = k + 1; j < items.length; j++) {
          const sp = Math.hypot(ps[j].x - ps[k].x, ps[j].y - ps[k].y) - items[j].r - items[k].r;
          if (sp > SPREAD + EPS && (!w || sp > w.sp)) w = { k, j, sp };
        }
        const toward = (a, b, step) => {
          const dx = ps[b].x - ps[a].x, dy = ps[b].y - ps[a].y, l = Math.hypot(dx, dy) || 1, q = { x: ps[a].x + (dx / l) * step, y: ps[a].y + (dy / l) * step };
          project(a, q, grow);
          if (blocked(a, q)) return false;
          ps[a] = q;
          return true;
        };
        // When one of the pair is kept, the other takes the whole step; the kept one is pulled only if that one cannot move.
        if (w && items[w.k].kept !== items[w.j].kept) {
          const [a, b] = items[w.k].kept ? [w.j, w.k] : [w.k, w.j];
          if (toward(a, b, w.sp - SPREAD + 0.1)) w = null;
        }
        if (w) for (const [a, b] of [[w.k, w.j], [w.j, w.k]]) toward(a, b, (w.sp - SPREAD) / 2 + 0.05);
      }
      const left = problems(ps, grow);
      if (!left) break;
      if (ps.every((p, k) => Math.hypot(p.x - before[k].x, p.y - before[k].y) < 1e-4)) break;
      // Shuffling without getting better: STALL rounds with no fewer problems than the fewest so far end the try.
      if (left < fewest) { fewest = left; since = 0; } else if (++since >= STALL) break;
    }
    return ps;
  };

  // The engine's own checks of an arrangement, on a copy of the group placed there: what is still wrong with it.
  const legKey = (is) => is.check + "|" + (is.against ?? "") + "|" + is.model;
  const legBefore = new Map(group.map((v) => [String(v.id), new Set(moveCheck(state, v, ctx, { rules: ruleFor(v) ?? [] }).issues.map(legKey))]));
  const LEGS = new Set(["pass_models", "cross_dense", "cross_solid", "off_board"]);
  const TERRAIN_WORD = { solid: "solid terrain", low: "low terrain", piece: "a terrain piece" };
  const validate = (ps) => {
    const copy = { ...state, units: (state.units || []).map((v) => (ids.has(String(v.id)) ? structuredClone(v) : v)) };
    const orig = new Map(group.map((v) => [String(v.id), v]));
    placeModels(copy, positionsOf(ps), ctx, { rulesOf: (v) => ruleFor(orig.get(String(v.id)) || v) ?? [] });
    const issues = [], mine = copy.units.filter((v) => ids.has(String(v.id))), label = (v, i) => v.name + " model #" + midOf(v, i);
    for (const v of mine) {
      const mem = members.find((x) => sameId(x.v.id, v.id)), chk = moveCheck(copy, v, ctx, { rules: ruleFor(mem.v) ?? [] });
      for (const is of chk.issues) {
        const text = is.text.replace(/ \(model \d+(, leg \d+)?\)$/, "");
        if (is.check === "end_engaged") continue; // worked out per enemy unit below, leaving out combats it was already in
        if (LEGS.has(is.check) && !legBefore.get(String(v.id)).has(legKey(is)) && !issues.some((x) => x.unit === v.id && x.mid === midOf(v, is.model) && x.text.endsWith(text)))
          issues.push({ text: label(v, is.model) + ": " + text, unit: v.id, mid: midOf(v, is.model) });
        else if (is.check === "allowance") {
          const over = chk.models.map((m, i) => [m, i]).filter(([m, i]) => !v.models[i].slain && m.cost > chk.allowance + EPS);
          if (!over.length) issues.push({ text: v.name + ": " + text, unit: v.id, mid: null });
          for (const [m, i] of over) issues.push({ text: label(v, i) + ": " + round2(m.cost) + "″ is over the " + chk.allowance + "″ allowance", unit: v.id, mid: midOf(v, i) });
        }
      }
      v.models.forEach((m, i) => {
        if (m.slain) return;
        const poly = modelPolygon(v, m);
        if (poly.some(([x, y]) => x < -EPS || y < -EPS || x > W + EPS || y > H + EPS)) issues.push({ text: label(v, i) + ": off the battlefield", unit: v.id, mid: midOf(v, i) });
        const it = items.find((x) => sameId(x.v.id, v.id) && x.i === i), here = { c: modelCenter(v, m), r: it.r, rin: it.rin, poly };
        if (mem.engage)
          for (const id of new Set(others.filter((o) => o.enemy && !it.engagedWith.has(o.unit) && within(here, o, ER + EPS)).map((o) => o.unit)))
            issues.push({ text: label(v, i) + ": ends within " + ER + "″ of " + others.find((o) => o.unit === id).name, unit: v.id, mid: midOf(v, i) });
        for (const foe of it.stay)
          if (!foe.some((o) => within(here, o, ER + EPS))) issues.push({ text: label(v, i) + ": no longer within " + ER + "″ of " + foe[0].name, unit: v.id, mid: midOf(v, i) });
        const off = placeOff(mem, poly, -EPS);
        if (off) issues.push({ text: label(v, i) + ": " + off, unit: v.id, mid: midOf(v, i) });
        const keep = mem.place?.enemy;
        if (keep != null)
          for (const id of new Set(others.filter((o) => o.enemy && within(here, o, keep + EPS)).map((o) => o.unit)))
            issues.push({ text: label(v, i) + ": within " + keep + "″ of " + others.find((o) => o.unit === id).name + " (an arriving unit must be more than " + keep + "″ away)", unit: v.id, mid: midOf(v, i) });
        if (mem.zone && !footprintWithin(poly, mem.zone)) issues.push({ text: label(v, i) + ": not wholly within its deployment zone", unit: v.id, mid: midOf(v, i) });
        if (mem.terrain) for (const t of footprintTerrain(ctx, poly)) issues.push({ text: label(v, i) + ": would end on " + TERRAIN_WORD[t], unit: v.id, mid: midOf(v, i) });
      });
    }
    // Overlaps: each pair of the group's models once, and each of its models with another unit's.
    const all = copy.units.filter(isOnTable).flatMap((v) => v.models.map((m, i) => (m.slain ? null : { v, i, poly: modelPolygon(v, m), mine: ids.has(String(v.id)) })).filter(Boolean));
    const boxes = all.map((a) => boundsOf(a.poly));
    all.forEach((a, x) => {
      if (!a.mine) return;
      all.forEach((b, y) => {
        if (x === y || (b.mine && y < x) || boxGap(boxes[x], boxes[y]) > EPS || polyDistance(a.poly, b.poly) >= EPS) return;
        issues.push({ text: label(a.v, a.i) + ": overlaps " + (b.mine ? label(b.v, b.i) : b.v.name), unit: a.v.id, mid: midOf(a.v, a.i) });
      });
    });
    const c = coherency(copy, mine[0]);
    for (const s of c.stray) {
      const v = mine.find((x) => sameId(x.id, s.unit));
      issues.push({ text: v.name + " model #" + s.mid + ": more than " + RANGE + "″ from the rest of the unit (nearest " + s.nearest + "″)", unit: v.id, mid: s.mid });
    }
    // The bodyguard comes first among the members: the unit as a whole is named by it.
    for (const t of c.issues) if (/apart/.test(t)) issues.push({ text: mine.map((v) => v.name).join(" + ") + ": " + t, unit: mine[0].id, mid: null });
    return issues;
  };

  const start = items.map((it) => ({ ...it.p0 }));
  const tries = [{ ps: start, quick: problems(start, 0), moved: 0 }];
  if (!tries[0].quick) {
    const issues = validate(start);
    if (!issues.length) return { ok: true, moved: false, positions: positionsOf(start), issues: [] };
    tries[0].issues = issues;
  }
  for (let n = fromStep; n < HULL_STEPS.length; n++) {
    const grow = HULL_STEPS[n];
    let ps;
    try { ps = solve(grow); } catch (e) {
      if (e !== OUT_OF_TIME) throw e;
      return { ok: false, timedOut: true, step: n, moved: false, positions: positionsOf(start), issues: [{ text: "Fix Unit ran out of time", unit: unitId, mid: null }] };
    }
    const quick = problems(ps, grow), t = { ps, quick, moved: moved(ps) };
    tries.push(t);
    if (quick) continue;
    t.issues = validate(ps);
    if (!t.issues.length) return { ok: true, moved: t.moved > 1e-9, positions: positionsOf(ps), issues: [] };
  }
  // No full solution: of the tries that look best, the one with the fewest problems, then the least movement.
  const byQuick = [...tries].sort((a, b) => a.quick - b.quick || a.moved - b.moved).slice(0, 3);
  if (!byQuick.includes(tries[0])) byQuick.push(tries[0]);
  for (const t of byQuick) t.issues ??= validate(t.ps);
  const best = byQuick.sort((a, b) => a.issues.length - b.issues.length || a.moved - b.moved)[0];
  return { ok: false, moved: best.moved > 1e-9, positions: positionsOf(best.ps), issues: best.issues };
}

/**
 * Tidy a unit after a move: Fix Unit (keep: the models that hold their place), taken only when it finds a full solution
 * that moves something and moves no model more than RULESET.tidyMax from where it stands. Returns { nudged (how many
 * models change place by more than 0.01″), positions } or null (nothing to fix, no full solution, or a fix bigger than a
 * small nudge). Does not change `state`.
 */
export function tidyUnit(state, unitId, ctx, { rulesOf = null, zoneOf, keep = null } = {}) {
  const r = fixUnit(state, unitId, ctx, { rulesOf, zoneOf, keep });
  if (!r.ok || !r.moved) return null;
  const shifts = r.positions.map((p) => {
    const u = state.units.find((v) => sameId(v.id, p.unit)), i = u.models.findIndex((m, k) => midOf(u, k) === p.mid), c = modelCenter(u, u.models[i]);
    return Math.hypot(p.x - c.x, p.y - c.y);
  });
  if (shifts.some((d) => d > RULESET.tidyMax + 1e-9)) return null; // a bigger fix is left as the player put it
  return { nudged: shifts.filter((d) => d > 0.01).length, positions: r.positions };
}
