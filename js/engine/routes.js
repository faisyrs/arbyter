// Engine module: routes. Part of the shared engine (no DOM, no network); js/engine.js is the public entry.
import { CROSS_DENSE, CROSS_SOLID, ENGAGEMENT_RANGE, allowance, hasEffect, isOnTable, unitKeywords } from "./state.js";
import { ruleCondition } from "./rules.js";
import { EPS, bboxHit, centresOf, convexHull, modelCenter, endTerrainIssues, modelDims, modelPolygon, outlinePoints, pieceList, polyDistance, round2, segmentPolyIntersects, wallRuns } from "./geometry.js";

/* A leg is one straight stretch of a model's route. It is legal when the model's base, shrunk by SWEEP_INSET inches and
   swept from one end to the other, meets nothing the model may not cross. Every check is a warning, never a block. */
export const SWEEP_INSET = 0.05;
export const SWEEP_TURN_STEP = 5; // degrees: a leg that turns is tested in steps of at most this

/** The model's footprint in its own frame (centred on the origin, unrotated), inset by SWEEP_INSET on every side: each
    axis shrinks by its own half-width, so a long hull's nose and tail are inset by the same 0.05 as its flanks. */
export function localBase(u, m) {
  const { w, h } = modelDims(u, m), hw = w / 2, hh = h / 2;
  const kx = hw > SWEEP_INSET ? (hw - SWEEP_INSET) / hw : 0, ky = hh > SWEEP_INSET ? (hh - SWEEP_INSET) / hh : 0;
  return modelPolygon(u, { ...m, x: 0, y: 0, angle: 0 }, 0, 0, 0).map(([px, py]) => [px * kx, py * ky]);
}
/** Place points from the model's own frame at (x, y) with the unit heading `angle` (and the model's own facing). */
export function place(pts, m, x, y, angle) {
  const a = (((Number(m.angle) || 0) + Number(angle)) * Math.PI) / 180, c = Math.cos(a), d = Math.sin(a);
  return pts.map(([px, py]) => [x + px * c - py * d, y + px * d + py * c]);
}
const boundsOf = (poly) => {
  let x0 = Infinity, y0 = Infinity, x1 = -Infinity, y1 = -Infinity;
  for (const [x, y] of poly) { x0 = Math.min(x0, x); y0 = Math.min(y0, y); x1 = Math.max(x1, x); y1 = Math.max(y1, y); }
  return { x0, y0, x1, y1 };
};
const near = (a, b) => !(a.x1 + EPS < b.x0 || b.x1 + EPS < a.x0 || a.y1 + EPS < b.y0 || b.y1 + EPS < a.y0);

/** The steps of a leg: [x, y, angle] points from a to b, the angle going the shorter way round, at most SWEEP_TURN_STEP apart. */
export function legSteps(a, b) {
  const turn = ((((b[2] ?? 0) - (a[2] ?? 0)) % 360) + 540) % 360 - 180;
  const n = Math.max(1, Math.ceil(Math.abs(turn) / SWEEP_TURN_STEP - 1e-9));
  return Array.from({ length: n + 1 }, (_, i) => [a[0] + ((b[0] - a[0]) * i) / n, a[1] + ((b[1] - a[1]) * i) / n, (a[2] ?? 0) + (turn * i) / n]);
}

/** The point of `poly` nearest the convex shape `shape` (the midpoint of the nearest points when several are as near,
    so a flat base against a flat face is marked in the middle of their contact). */
function nearestOn(poly, shape) {
  const cands = [], closest = (p, a, b) => {
    const dx = b[0] - a[0], dy = b[1] - a[1], t = Math.max(0, Math.min(1, ((p[0] - a[0]) * dx + (p[1] - a[1]) * dy) / (dx * dx + dy * dy || 1)));
    return [a[0] + t * dx, a[1] + t * dy];
  };
  for (const p of shape) for (let j = 0; j < poly.length; j++) { const q = closest(p, poly[j], poly[(j + 1) % poly.length]); cands.push([Math.hypot(q[0] - p[0], q[1] - p[1]), q]); }
  for (const v of poly) for (let j = 0; j < shape.length; j++) { const q = closest(v, shape[j], shape[(j + 1) % shape.length]); cands.push([Math.hypot(q[0] - v[0], q[1] - v[1]), v]); }
  return midpoint(cands);
}
/** The mean of the points of [distance, point] pairs within 0.01 of the smallest distance. */
function midpoint(cands) {
  const best = Math.min(...cands.map((c) => c[0])), pts = cands.filter((c) => c[0] <= best + 0.01).map((c) => c[1]);
  return [round2(pts.reduce((a, p) => a + p[0], 0) / pts.length), round2(pts.reduce((a, p) => a + p[1], 0) / pts.length)];
}
const CONTACT_SPLITS = 10; // halvings of a sweep step when finding where it first touches something

/** Why model `mi` of unit u may not travel from a to b ([x, y, angle] of the model's centre): which of pass_models,
    cross_dense, cross_solid and off_board the leg breaks, each with `at`, the point where the model first touches what it
    runs into (a point of the wall, solid piece, enemy base or board edge). `lifted` is a Set of checks that do not apply;
    `where: false` leaves out `at` when only the problems matter. */
export function legIssues(state, u, mi, a, b, ctx, lifted = new Set(), { where = true } = {}) {
  const m = u.models?.[mi];
  if (!m) return [];
  const out = [], steps = legSteps(a, b), local = localBase(u, m);
  const polys = steps.map(([x, y, ang]) => place(local, m, x, y, ang));
  const hulls = polys.slice(1).map((p, i) => convexHull([...polys[i], ...p])), hb = hulls.map(boundsOf);
  const touches = (h, hbox, poly, pb) => near(hbox, pb) && polyDistance(h, poly) < EPS;
  // Does any step's swept hull meet poly? Bounds first, so only the hulls near it pay for the exact test.
  const meets = (poly) => { const pb = boundsOf(poly); return hulls.some((h, i) => touches(h, hb[i], poly, pb)); };
  // The ground swept from the start of step i to the fraction s of it.
  const sweep = (i, s) => {
    const p = steps[i], q = steps[i + 1];
    return convexHull([...polys[i], ...place(local, m, p[0] + (q[0] - p[0]) * s, p[1] + (q[1] - p[1]) * s, p[2] + (q[2] - p[2]) * s)]);
  };
  // The first step whose sweep `hit`s, and the sweep there just short of the hit (the start of the step's sweep when it
  // starts hit).
  const firstHit = (hit) => {
    const i = hulls.findIndex(hit);
    if (i < 0) return null;
    let lo = 0, hi = 1;
    for (let k = 0; k < CONTACT_SPLITS; k++) { const s = (lo + hi) / 2; if (hit(sweep(i, s))) hi = s; else lo = s; }
    return { order: i + hi, clear: lo ? sweep(i, lo) : polys[i], hit: sweep(i, hi) };
  };
  const reach = (poly) => { const pb = boundsOf(poly); return firstHit((h) => touches(h, boundsOf(h), poly, pb)); };
  const contact = (poly, f = reach(poly)) => (f ? nearestOn(poly, f.clear) : [round2(a[0]), round2(a[1])]);
  if (!lifted.has("pass_models"))
    for (const e of state.units || []) {
      if (e.side === u.side || !isOnTable(e)) continue;
      const all = (e.models || []).filter((em) => !em.slain).map((em) => modelPolygon(e, em));
      // Without `where`, the first base met is enough; with it, every base met, to find the one reached first.
      const bases = where ? all.filter(meets) : all.some(meets) ? all : [];
      if (!bases.length) continue;
      const is = { check: "pass_models", model: mi, text: `passes through ${e.name}`, against: e.name };
      // The base first touched: the one the sweep reaches soonest.
      if (where) {
        const [p, f] = bases.map((p) => [p, reach(p)]).reduce((x, y) => ((y[1]?.order ?? Infinity) < (x[1]?.order ?? Infinity) ? y : x));
        is.at = contact(p, f);
      }
      out.push(is);
    }
  if (!lifted.has("cross_dense") && !canCrossDense(u)) {
    // Only the walls near the ground the leg sweeps: every outline point's path lies inside it.
    const swept = hb.reduce((t, b) => ({ x0: Math.min(t.x0, b.x0), y0: Math.min(t.y0, b.y0), x1: Math.max(t.x1, b.x1), y1: Math.max(t.y1, b.y1) }), boundsOf(polys[0]));
    const pcs = pieceList(ctx).filter((pc) => pc.type === "dense");
    // Outline points are made once in the model's own frame and placed at each end, so point k at one end is point k at the other.
    const pts = [[0, 0], ...outlinePoints(local, 0.25)], pos = steps.map(([x, y, ang]) => place(pts, m, x, y, ang));
    // One problem per wall crossed, each named by its piece (its id, else its place in the list), so tidying never trades
    // one wall for another. Where: the first point of the base to run into the wall, at the first step that does.
    pcs.forEach((pc, n) => {
      if (!near(swept, pc.b)) return;
      const is = { check: "cross_dense", model: mi, text: "crosses a dense wall", against: pc.id != null ? "dense " + pc.id : "dense #" + n };
      for (let i = 0; i + 1 < pos.length; i++) {
        // Without `where`, the first outline point found entering the wall is enough.
        if (!where) {
          if (pos[i].some((p, k) => bboxHit(pc.b, p, pos[i + 1][k]) && wallRuns(pc, p, pos[i + 1][k]).length)) { out.push(is); break; }
          continue;
        }
        const entries = pos[i].flatMap((p, k) => {
          const q = pos[i + 1][k];
          if (!bboxHit(pc.b, p, q)) return [];
          const r = wallRuns(pc, p, q);
          return r.length ? [[r[0][0] * Math.hypot(q[0] - p[0], q[1] - p[1]), [p[0] + (q[0] - p[0]) * r[0][0], p[1] + (q[1] - p[1]) * r[0][0]]]] : [];
        });
        if (!entries.length) continue;
        is.at = midpoint(entries);
        out.push(is);
        break;
      }
    });
  }
  if (!lifted.has("cross_solid") && !canCrossSolid(u))
    (ctx.solid || []).forEach((poly, n) => {
      if (!meets(poly)) return;
      const is = { check: "cross_solid", model: mi, text: "crosses solid terrain", against: "solid " + n };
      if (where) is.at = contact(poly);
      out.push(is);
    });
  const W = Number(state.board?.width), H = Number(state.board?.height);
  if (!lifted.has("off_board") && W > 0 && H > 0) {
    const off = (h) => h.some(([x, y]) => x < -EPS || y < -EPS || x > W + EPS || y > H + EPS);
    if (hulls.some(off)) {
      const is = { check: "off_board", model: mi, text: "leaves the battlefield", against: "edge" };
      if (where) {
        // The edge point beside the part of the base furthest over it, just after the sweep first crosses.
        const f = firstHit(off), over = ([x, y]) => Math.max(-x, -y, x - W, y - H);
        is.at = midpoint(f.hit.map((p) => [-over(p), [Math.max(0, Math.min(W, p[0])), Math.max(0, Math.min(H, p[1]))]]));
      }
      out.push(is);
    }
  }
  return out;
}
/** The ground model `mi`'s full base covers along a route ([x, y, angle] points, angle the unit heading): one convex
    shape per step of each leg, turns stepped as the leg test steps them. A route of one point is the base itself. Drawn
    together they are the route's shadow. */
export function routeShadow(u, mi, route) {
  const m = u.models?.[mi];
  if (!m || !Array.isArray(route) || !route.length) return [];
  const base = modelPolygon(u, { ...m, x: 0, y: 0, angle: 0 }, 0, 0, 0);
  if (route.length === 1) return [place(base, m, route[0][0], route[0][1], route[0][2] ?? 0)];
  const out = [];
  for (let k = 0; k + 1 < route.length; k++) {
    const polys = legSteps(route[k], route[k + 1]).map(([x, y, ang]) => place(base, m, x, y, ang));
    for (let i = 1; i < polys.length; i++) out.push(convexHull([...polys[i - 1], ...polys[i]]));
  }
  return out;
}

export const legLegal = (state, u, mi, a, b, ctx, lifted) => legIssues(state, u, mi, a, b, ctx, lifted, { where: false }).length === 0;

/* ---------- routes ---------- */

const MIN_STEP = 0.25; // raw drag points closer than this to the last kept one are dropped, unless the heading changed
const MIN_TURN = 0.5; // degrees: a heading change of more than this is a turn, however short the move
const turnedFrom = (p, q) => Math.abs(((((p[2] ?? 0) - (q[2] ?? 0)) % 360) + 540) % 360 - 180) > MIN_TURN;
const pt = (p, a) => [p.x, p.y, a];
const lengthOf = (r) => r.reduce((s, p, i) => (i ? s + Math.hypot(p[0] - r[i - 1][0], p[1] - r[i - 1][1]) : 0), 0);

/** The heading the unit's move began with: the origin's. */
export const originAngle = (u) => u.origin?.angle ?? 0;

/** Has the unit (or model `mi`) moved or turned away from where its move began this phase? */
export function awayFromStart(u, mi = -1) {
  const o = u?.origin;
  if (!o || !Array.isArray(o.models) || o.models.length !== (u.models || []).length) return false;
  const wrap = (d) => Math.abs((((d % 360) + 540) % 360) - 180);
  // Headings are compared in the world: a model's angle is local to its unit's.
  const far = (m, i) => { const c = modelCenter(u, m), w = o.models[i]; return Math.hypot(c.x - w.x, c.y - w.y) > 0.05 || (w.angle != null && wrap((m.angle ?? 0) + (u.angle ?? 0) - w.angle - (o.angle ?? 0)) > 0.5); };
  if (mi >= 0) return !!u.models[mi] && far(u.models[mi], mi);
  return wrap((u.angle ?? 0) - (o.angle ?? 0)) > 0.5 || u.models.some(far);
}

/** One polyline of [x, y, angle] per model: u.routes when it fits the unit's models, else straight from the origin to now. */
export function routesOf(u) {
  const n = (u.models || []).length;
  if (Array.isArray(u.routes) && u.routes.length === n) return u.routes;
  const o = u.origin?.models, oa = originAngle(u);
  return (u.models || []).map((m, i) => {
    const now = pt(modelCenter(u, m), u.angle ?? 0);
    return [o?.length === n ? pt(o[i], oa) : now, now];
  });
}

/** u.moveCost when it is still about where the models are now (it is stored with the centres it was computed for), else null. */
export function currentMoveCost(u) {
  if (!Number.isFinite(u.moveCost) || !Array.isArray(u.moveCostAt)) return null;
  const now = centresOf(u);
  return now.length === u.moveCostAt.length && now.every((p, i) => Math.abs(p[0] - u.moveCostAt[i][0]) < 0.011 && Math.abs(p[1] - u.moveCostAt[i][1]) < 0.011) ? u.moveCost : null;
}

/** Append each model's raw drag points (an empty path leaves its route as it was), then end every route at the model's
    centre. With no stored route, a route starts at the origin alone: the straight [origin, now] is not drawn. */
export function extendRoutes(u, paths) {
  const had = Array.isArray(u.routes) && u.routes.length === (u.models || []).length;
  const routes = routesOf(u).map((r, i) => [...(had ? r : r.slice(0, 1)), ...(paths?.[i] || [])]);
  routes.forEach((r, i) => {
    const now = pt(modelCenter(u, u.models[i]), u.angle ?? 0), l = r[r.length - 1];
    if (r.length > 1 && Math.hypot(l[0] - now[0], l[1] - now[1]) < MIN_STEP && !turnedFrom(l, now)) r[r.length - 1] = now; else r.push(now);
  });
  u.routes = routes;
}

/** The fewest corners, using only points of the path: from the last kept point, extend the leg to the next point while
    the longer leg is legal, or while every problem it has (a check and what it runs into) is one the legs it replaces
    already had. A corner is kept only where cutting it would add a problem, so a path drawn straight through an enemy
    is one leg with one problem. */
export function tidyPath(state, u, mi, path, ctx, lifted = new Set()) {
  if (path.length < 2) return path.map((p) => [...p]);
  const last = path[path.length - 1], pts = [path[0]];
  for (let i = 1; i < path.length - 1; i++) {
    const p = path[i], k = pts[pts.length - 1];
    if (Math.hypot(p[0] - k[0], p[1] - k[1]) >= MIN_STEP || turnedFrom(p, k)) pts.push(p);
  }
  pts.push(last);
  const problems = (a, b) => new Set(legIssues(state, u, mi, a, b, ctx, lifted, { where: false }).map((i) => i.check + "|" + (i.against ?? "")));
  const out = [pts[0]];
  let anchor = 0;
  while (anchor < pts.length - 1) {
    if (legLegal(state, u, mi, pts[anchor], last, ctx, lifted)) { out.push(last); break; }
    let j = anchor + 1, cur = problems(pts[anchor], pts[j]);
    while (j + 1 < pts.length) {
      const merged = problems(pts[anchor], pts[j + 1]);
      if (merged.size) {
        const step = problems(pts[j], pts[j + 1]);
        if (![...merged].every((k) => cur.has(k) || step.has(k))) break;
      }
      cur = merged; j++;
    }
    out.push(pts[j]); anchor = j;
  }
  return out.map((p) => [...p]);
}

/** The cost of the unit's move: per model, the straight line from its start when that is legal, else its route's length. */
export function moveCost(state, u, ctx, lifted = new Set()) {
  const routes = routesOf(u), o = u.origin?.models, n = (u.models || []).length;
  const models = (u.models || []).map((m, i) => {
    const route = routes[i], now = pt(modelCenter(u, m), u.angle ?? 0), from = o?.length === n ? pt(o[i], originAngle(u)) : route[0];
    if (legLegal(state, u, i, from, now, ctx, lifted)) return { cost: Math.hypot(now[0] - from[0], now[1] - from[1]), used: "straight", legs: 1 };
    return { cost: lengthOf(route), used: "route", legs: Math.max(1, route.length - 1) };
  });
  return { cost: round2(Math.max(0, ...models.map((m) => m.cost))), models };
}

/** Tidy every model's route and set u.routes and u.moveCost. */
export function tidyRoutes(state, u, ctx, lifted = new Set()) {
  u.routes = routesOf(u).map((r, i) => tidyPath(state, u, i, r, ctx, lifted));
  u.moveCost = moveCost(state, u, ctx, lifted).cost;
  u.moveCostAt = centresOf(u);
}

/* ---------- move type, lifts and the full check ---------- */

export const MOVE_KINDS = ["move", "advance", "fall_back", "charge", "pile_in", "consolidate", "surge", "reactive", "other"];
/** The kinds of move that may not end within engagement range of an enemy model. */
export const END_ENGAGED_KINDS = ["move", "advance", "fall_back", "reactive"];

/* Engagement range between models. A bounding box is never farther from another than its model is, so a model or a unit
   whose box is out of range is passed over before the exact edge-to-edge distance is worked out. */
const boxed = (poly) => ({ poly, ...boundsOf(poly) });
const boxGap = (a, b) => Math.hypot(Math.max(0, a.x0 - b.x1, b.x0 - a.x1), Math.max(0, a.y0 - b.y1, b.y0 - a.y1));
/** Each enemy unit on the table with its living models boxed, and a box round them all. */
function enemyBoxes(state, u) {
  return (state.units || []).filter((e) => e.side !== u.side && isOnTable(e)).map((e) => {
    const models = (e.models || []).filter((em) => !em.slain).map((em) => boxed(modelPolygon(e, em)));
    const all = { x0: Math.min(...models.map((b) => b.x0)), y0: Math.min(...models.map((b) => b.y0)), x1: Math.max(...models.map((b) => b.x1)), y1: Math.max(...models.map((b) => b.y1)) };
    return { unit: e, models, ...all };
  }).filter((f) => f.models.length);
}
/** Is the boxed model `own` within engagement range of a model of the boxed enemy unit `foe`? */
const inRangeOf = (own, foe) => boxGap(own, foe) <= ENGAGEMENT_RANGE + EPS
  && foe.models.some((b) => boxGap(own, b) <= ENGAGEMENT_RANGE + EPS && polyDistance(own.poly, b.poly) <= ENGAGEMENT_RANGE + EPS);

/** Did any of the unit's models start its move within engagement range of an enemy? */
function startedEngaged(state, u) {
  const o = u.origin;
  if (!o || !Array.isArray(o.models) || o.models.length !== (u.models || []).length) return false;
  const mine = u.models.map((m, i) => boxed(modelPolygon(u, { ...m, x: 0, y: 0 }, o.models[i].x, o.models[i].y, originAngle(u))));
  const foes = enemyBoxes(state, u);
  return foes.some((f) => mine.some((p) => inRangeOf(p, f)));
}

/** What kind of move the unit is making: the override, else the move mode, else what the game state says. */
export function moveType(state, u) {
  if (u.moveKind) return u.moveKind;
  if (u.moveMode && u.moveMode !== "move") return u.moveMode;
  const phase = state.turn?.phase;
  if (phase === "movement") {
    if (hasEffect(u, "Advanced")) return "advance";
    if (startedEngaged(state, u)) return "fall_back";
    return "move";
  }
  if (phase === "charge" && hasEffect(u, "Charged")) return "charge";
  return "move";
}

/** The checks the rules lift for this kind of move. A rule with a condition the engine can't check is a reminder until
    its name is in `ticks`; then it applies. */
export function moveLifts(rules, kind, ticks = []) {
  const lifted = new Set(), applied = [], reminders = [];
  for (const r of rules || []) {
    const checks = [...new Set((r.lifts || []).map((tag) => String(tag).split(":")).filter(([, type]) => !type || type === kind).map(([check]) => check))];
    if (!checks.length) continue;
    const when = ruleCondition([r.name, r.summary, r.text].filter(Boolean).join(". ")).when;
    if (when && !ticks.includes(r.name)) { if (!reminders.some((x) => x.rule === r.name)) reminders.push({ rule: r.name, checks, when }); continue; }
    for (const check of checks) {
      lifted.add(check);
      if (!applied.some((x) => x.rule === r.name && x.check === check)) applied.push({ rule: r.name, check });
    }
  }
  return { lifted, applied, reminders };
}

/** The whole check of a unit's move: its type, cost against the allowance, and every problem with its model and leg.
    With `where: true`, each leg problem also carries `at`, where the model first touches what it runs into. */
export function moveCheck(state, u, ctx, { rules = [], where = false } = {}) {
  const kind = moveType(state, u), { lifted, applied, reminders } = moveLifts(rules, kind, u.moveTicks || []);
  const mc = moveCost(state, u, ctx, lifted), routes = routesOf(u), issues = [];
  mc.models.forEach((m, i) => {
    if (m.used === "straight") return;
    const r = routes[i];
    for (let k = 0; k + 1 < r.length; k++)
      for (const is of legIssues(state, u, i, r[k], r[k + 1], ctx, lifted, { where })) issues.push({ ...is, leg: k, text: `${is.text} (model ${i + 1}, leg ${k + 1})` });
  });
  if (!lifted.has("end_engaged") && END_ENGAGED_KINDS.includes(kind)) {
    const foes = enemyBoxes(state, u);
    (u.models || []).forEach((m, i) => {
      const p = boxed(modelPolygon(u, m));
      for (const f of foes)
        if (inRangeOf(p, f)) issues.push({ check: "end_engaged", model: i, text: `ends within ${ENGAGEMENT_RANGE}″ of ${f.unit.name} (model ${i + 1})`, against: f.unit.name });
    });
  }
  if (!lifted.has("end_terrain")) for (const text of endTerrainIssues(ctx, u, u.x, u.y, u.angle ?? 0)) issues.push({ check: "end_terrain", model: null, text });
  const al = allowance(u);
  if (al != null && mc.cost > al + EPS) issues.push({ check: "allowance", model: null, text: `${mc.cost}″ is over the ${al}″ allowance` });
  return { kind, allowance: al, cost: mc.cost, left: al == null ? null : round2(al - mc.cost), used: mc.models.some((m) => m.used === "route") ? "route" : "straight",
    legs: Math.max(1, ...mc.models.map((m) => m.legs)), models: mc.models, issues, applied, reminders };
}

/** A move check's problems as lines: the same problem (a check and what it runs into; for walls and solid terrain, the
    kind) on several models or legs is one line, naming them: "passes through X (models 1–3, leg 2)". */
export function issueLines(chk) {
  const groups = new Map();
  for (const i of chk?.issues || []) {
    const text = i.text.replace(/ \(model \d+(, leg \d+)?\)$/, ""), wall = i.check.startsWith("cross_");
    const key = i.check + "|" + (wall ? "" : i.against ?? "") + "|" + text;
    if (!groups.has(key)) groups.set(key, { check: i.check, text, against: new Set(), legs: new Map() });
    const g = groups.get(key);
    g.against.add(i.against);
    if (i.model == null) continue;
    const leg = i.leg == null ? "" : i.leg + 1;
    if (!g.legs.has(leg)) g.legs.set(leg, new Set());
    g.legs.get(leg).add(i.model + 1);
  }
  const list = (word, set) => {
    const l = [...set].sort((a, b) => a - b), run = l.length > 2 && l[l.length - 1] - l[0] === l.length - 1;
    return l.length === 1 ? word + " " + l[0] : word + "s " + (run ? l[0] + "–" + l[l.length - 1] : l.join(", "));
  };
  const WALLS = { cross_dense: (n) => `crosses ${n} dense walls`, cross_solid: (n) => `crosses ${n} pieces of solid terrain` };
  return [...groups.values()].map(({ check, text, against, legs }) => {
    // Legs with the same models read as one place: "model 1, legs 1, 2".
    const byModels = new Map();
    for (const [leg, models] of legs) {
      const k = list("model", models);
      if (!byModels.has(k)) byModels.set(k, []);
      if (leg !== "") byModels.get(k).push(leg);
    }
    const where = [...byModels].map(([models, ls]) => models + (ls.length ? ", " + list("leg", ls) : "")).join("; ");
    return (against.size > 1 && WALLS[check] ? WALLS[check](against.size) : text) + (where ? " (" + where + ")" : "");
  });
}

/* ---------- terrain movement validation ---------- */

/** Can the unit move through a dense piece's walls (11th: INFANTRY, BEASTS, SWARM and MOBILE)? */
export function canCrossDense(u) {
  const k = unitKeywords(u);
  if (k.some((x) => CROSS_DENSE.includes(x))) return true;
  // Without datasheet keywords, assume non-vehicles are infantry-like.
  if (!k.length) return !u.vehicle;
  return false;
}

export function canCrossSolid(u) {
  const k = unitKeywords(u);
  if (k.some((x) => CROSS_SOLID.includes(x))) return true;
  if (k.includes("FLY")) return true;
  // Without datasheet keywords, assume non-vehicles are infantry-like.
  if (!k.length) return !u.vehicle;
  return false;
}

/** Validate a straight move of unit u to (x,y,angle) against terrain obstacles. */
export function terrainMoveIssues(ctx, u, x, y, angle = u.angle ?? 0) {
  const issues = endTerrainIssues(ctx, u, x, y, angle);
  if (!canCrossDense(u)) {
    const from = (u.models || []).map((m) => modelCenter(u, m)), to = (u.models || []).map((m) => modelCenter(u, m, x, y, angle));
    outer: for (let i = 0; i < from.length; i++) {
      const p = [from[i].x, from[i].y], q = [to[i].x, to[i].y];
      for (const pc of pieceList(ctx)) if (pc.type === "dense" && bboxHit(pc.b, p, q) && wallRuns(pc, p, q).length) { issues.push("Path crosses a dense terrain piece"); break outer; }
    }
  }
  if (!canCrossSolid(u)) {
    const from = (u.models || []).map((m) => modelCenter(u, m));
    const to = (u.models || []).map((m) => modelCenter(u, m, x, y, angle));
    for (let i = 0; i < from.length; i++)
      for (const s of ctx.solid)
        if (segmentPolyIntersects([from[i].x, from[i].y], [to[i].x, to[i].y], s)) { issues.push("Path crosses solid terrain (unit cannot move through)"); i = from.length; break; }
  }
  return [...new Set(issues)];
}
