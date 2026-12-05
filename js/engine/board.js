// Engine module: board. Part of the shared engine (no DOM, no network); js/engine.js is the public entry.
import { RULESET } from "../ruleset.js";
import { EPS, insidePoly, modelPolygons, pointPoly, polyDistance, rings, round2 } from "./geometry.js";
import { attachedGroup, rootOf, unitMembers } from "./datasheets.js";
import { ENGAGEMENT_RANGE, OBJECTIVE_MARKER_MM, OBJECTIVE_RANGE, deploymentStatus, hasEffect, isOnTable } from "./state.js";
import { awayFromStart, moveCheck } from "./routes.js";
import { meleeReach } from "./firing.js";
import { canonicalArrival } from "./vocabulary.js";

/* ---------- objectives ---------- */

/**
 * 11th edition: an objective is the terrain area whose footprint holds the marker (the logical area, when a map
 * also stores the area's physical pieces).
 * Each objective gets the rings of that area (MultiPolygon members); if no area
 * contains the marker, it falls back to a 3″ radius around the marker.
 */
export function objectivesFromFeatures(features = []) {
  // A ruin can be stored as its physical pieces plus one logical area for the whole; the objective is the whole.
  const all = features.filter((f) => f.feature_type === "terrain_area");
  const logical = all.filter((f) => !f.geometry?.physical_component);
  const areas = (logical.length ? logical : all).map((f) => ({ id: f.feature_id, rings: rings(f.geometry) }));
  return features
    .filter((f) => /objective$/.test(f.feature_type) && f.geometry?.type === "Point")
    .map((f, i) => {
      const p = f.geometry.coordinates;
      let area = areas.find((a) => a.rings.some((r) => insidePoly(p, r)));
      if (!area) {
        // Marker drawn just outside an outline: take the closest area within 1″.
        let best = null, bd = 1;
        for (const a of areas) for (const r of a.rings) { const d = pointPoly(p, r); if (d < bd) { bd = d; best = a; } }
        area = best;
      }
      return { id: f.feature_id || f.feature_type + "-" + i, kind: f.feature_type.replace("_objective", ""), side: f.geometry.side || null, x: p[0], y: p[1], area: area?.id || null, rings: area?.rings || null };
    });
}

/** Does a model footprint overlap (touch) any ring? */
/* Bounding boxes first: objective control runs on every frame the board is drawn, and almost every model is far from
   almost every area, so the exact polygon test runs only where the boxes meet. Ring boxes are kept per ring array. */
const ringBoxes = new WeakMap();
const boxOf = (pts) => {
  let x0 = Infinity, y0 = Infinity, x1 = -Infinity, y1 = -Infinity;
  for (const [x, y] of pts) { if (x < x0) x0 = x; if (x > x1) x1 = x; if (y < y0) y0 = y; if (y > y1) y1 = y; }
  return { x0, y0, x1, y1 };
};
const ringBox = (r) => { let b = ringBoxes.get(r); if (!b) ringBoxes.set(r, (b = boxOf(r))); return b; };
const boxesMeet = (a, b) => a.x0 <= b.x1 + EPS && b.x0 <= a.x1 + EPS && a.y0 <= b.y1 + EPS && b.y0 <= a.y1 + EPS;
export const overlapsAny = (poly, ringsList) => {
  if (!ringsList?.length) return false;
  const pb = boxOf(poly);
  return ringsList.some((r) => boxesMeet(pb, ringBox(r)) && polyDistance(poly, r) < EPS);
};

export function unitOC(u, opts = {}) {
  if (hasEffect(u, "shaken")) return 0;
  const mod = (u.effects || []).find((e) => e.mods && e.mods.oc != null);
  if (mod) return Number(mod.mods.oc);
  if (u.oc != null) return Number(u.oc);
  if (opts.datasheetOC != null) return Number(opts.datasheetOC);
  return u.vehicle ? 2 : 1;
}

/** Is a model footprint on an objective: overlapping its area, or within the marker's range when no area holds it. */
export function onObjective(poly, o, range = OBJECTIVE_RANGE) {
  return o.rings ? overlapsAny(poly, o.rings) : pointPoly([o.x, o.y], poly) <= range + OBJECTIVE_MARKER_MM / 25.4 / 2 + EPS;
}

/** Objective control: sums OC of models whose footprint overlaps the objective's terrain area (any overlap counts). */
export function objectiveControl(state, objectives, opts = {}) {
  const range = opts.range ?? OBJECTIVE_RANGE;
  const prev = state.objectiveHolds || {};
  const result = objectives.map((o) => {
    const oc = { p1: 0, p2: 0 }, contributors = [];
    for (const u of state.units) {
      if (!isOnTable(u)) continue;
      const per = unitOC(u, opts);
      // Slain models waiting to be removed control nothing.
      const n = modelPolygons(u).filter((poly, i) => !u.models[i]?.slain && onObjective(poly, o, range)).length;
      if (n) { oc[u.side] += n * per; contributors.push({ unit: u.name, side: u.side, models: n, oc: n * per }); }
    }
    let controller = oc.p1 > oc.p2 ? "p1" : oc.p2 > oc.p1 ? "p2" : null;
    // Sticky control (e.g. "remains under your control") can be set by marking the objective.
    if (!controller && prev[o.id]?.sticky && oc.p1 === 0 && oc.p2 === 0) controller = prev[o.id].side;
    return { id: o.id, kind: o.kind, x: round2(o.x), y: round2(o.y), area: o.area ?? null, method: o.rings ? "terrain area" : "3in radius (no area found)", oc, controller, contributors };
  });
  return { objectives: result, held: { p1: result.filter((r) => r.controller === "p1").length, p2: result.filter((r) => r.controller === "p2").length } };
}

/* ---------- deployment zones ---------- */

export function deploymentZone(features, role) {
  const f = features.find((x) => x.feature_type === role + "_deployment");
  return f ? rings(f.geometry)[0] : null;
}

/** Unit wholly within its deployment zone? role = 'attacker'|'defender'. */
export function whollyWithin(u, zone, x = u.x, y = u.y, angle = u.angle ?? 0) {
  if (!zone) return null;
  return modelPolygons(u, x, y, angle).every((poly) => polyWithin(poly, zone));
}
/** One model's footprint wholly within the zone (a point on its edge, to 0.02″, counts as within). */
export const footprintWithin = (poly, zone) => poly.every((p) => insidePoly(p, zone) || pointPoly(p, zone) < 0.02);
const polyWithin = footprintWithin;

/** What is wrong with a unit's spot during deployment (it has no movement budget then): outside its deployment zone
 *  (when the zone is known), within 8" of an enemy model, overlapping another model, or out of coherency. */
export function deploymentIssues(state, u, zone, { coherent = true } = {}) {
  return deploymentProblems(state, u, zone, { coherent }).map((x) => x.text);
}
/** deploymentIssues with each problem's kind: "zone", "placement" or "coherency". */
function deploymentProblems(state, u, zone, { coherent = true } = {}) {
  const out = [], p = { x: u.x, y: u.y, angle: u.angle ?? 0 };
  if (zone && whollyWithin(u, zone, p.x, p.y, p.angle) === false) out.push({ kind: "zone", text: "not wholly within its deployment zone" });
  const e = placementError(state, u, p, { action: "drop in", enemy: RULESET.reserves.enemyDistance });
  if (e) out.push({ kind: "placement", text: e });
  if (coherent) for (const i of coherency(state, u).issues) out.push({ kind: "coherency", text: i });
  return out;
}
export function sideRole(setup, side) {
  return setup?.players?.[side]?.role || null;
}

/* ---------- placement checks (moved from the MCP) ---------- */

/** Model polygons with their bounding boxes, so a pair far apart is passed over without working out its distance. */
const boxed = (polys) => polys.map((poly) => {
  let x0 = Infinity, y0 = Infinity, x1 = -Infinity, y1 = -Infinity;
  for (const [x, y] of poly) { if (x < x0) x0 = x; if (x > x1) x1 = x; if (y < y0) y0 = y; if (y > y1) y1 = y; }
  return { poly, x0, y0, x1, y1 };
});
/** Is any model of `as` within distance `d` of any model of `bs` (by `cmp`, "<" or "<=")? The boxes' gap is never more
    than the models' distance, so a pair whose boxes are farther apart than d is not checked. */
const anyWithin = (as, bs, d, cmp) => as.some((a) => bs.some((b) => {
  if (Math.hypot(Math.max(0, a.x0 - b.x1, b.x0 - a.x1), Math.max(0, a.y0 - b.y1, b.y0 - a.y1)) > d) return false;
  const dist = polyDistance(a.poly, b.poly);
  return cmp === "<" ? dist < d : dist <= d;
}));
/** Record how and when a unit came onto the table: its method (deploy, disembark, drop in, quick arrival, deploy
    reserves), the battle round, active side and phase, and (disembarking) the transport it left with the outline the
    transport had then (`hull`: the transport may move on after it). */
export function markArrival(state, u, method, from) {
  const t = state.turn || {}, carrier = from != null ? (state.units || []).find((v) => String(v.id) === String(from) && isOnTable(v)) : null;
  u.arrivalMethod = method;
  u.arrival = { round: t.round ?? null, active: t.active ?? null, phase: t.phase ?? null, ...(from != null ? { from: String(from) } : {}),
    ...(carrier ? { hull: modelPolygons(carrier).map((p) => p.map(([x, y]) => [round2(x), round2(y)])) } : {}) };
}
/** Is unit u still where it was set up this phase (being placed, or arrived this phase and not moved since)? Its
    placement limits hold there; a move it makes afterwards is a move like any other. */
export const settingUp = (state, u) => !!u?.placing || (arrivedThisTurn(state, u, true) && !awayFromStart(u));
/** Did unit u come onto the table this turn (and, with samePhase, this phase)? */
export function arrivedThisTurn(state, u, samePhase = false) {
  const a = u?.arrival, t = state.turn || {};
  return !!a && a.round === (t.round ?? null) && a.active === (t.active ?? null) && (!samePhase || a.phase === (t.phase ?? null));
}
/** Did unit v walk on from a battlefield edge this turn? A unit disembarking from it stays within the same edge band. */
export const walkedOnThisTurn = (state, v) => canonicalArrival(v?.arrivalMethod) === "deploy reserves" && arrivedThisTurn(state, v);
/** The battlefield's four edges as distance functions of a point [x, y]. */
export const edgeDistances = (W, H) => [(q) => q[0], (q) => W - q[0], (q) => q[1], (q) => H - q[1]];

export function placementError(state, u, p, rule) {
  const W = Number(state.board?.width || 44), H = Number(state.board?.height || 60);
  const polys = modelPolygons(u, p.x, p.y, p.angle ?? u.angle ?? 0), points = polys.flat(), own = boxed(polys);
  if (points.some(([x, y]) => x < -EPS || x > W + EPS || y < -EPS || y > H + EPS)) return "All models must be on the battlefield.";
  const units = state.units;
  if (rule.action === "disembark") {
    const carrier = units.find((v) => String(v.id) === String(u.transportId) && v.locationState === "deployed");
    if (!carrier) return "Transport is not deployed.";
    const hull = modelPolygons(carrier);
    if (points.some((q) => Math.min(...hull.map((h) => pointPoly(q, h))) > rule.disembark + 1e-6)) return "Entire unit must be within " + rule.disembark + "″ of transport.";
    const band = rule.edge ?? RULESET.reserves.edgeBand;
    if (walkedOnThisTurn(state, carrier) && !edgeDistances(W, H).some((f) => points.every((q) => f(q) <= band + 1e-6)))
      return "Entire unit must be wholly within " + band + "″ of one battlefield edge: its transport walked on this turn.";
    const er = rule.engage ?? ENGAGEMENT_RANGE;
    for (const v of units.filter((v) => v.side !== u.side && v.locationState === "deployed"))
      if (anyWithin(own, boxed(modelPolygons(v)), er - EPS, "<")) return "Within engagement range (" + er + "″) of " + v.name + ".";
  } else {
    if (rule.action === "deploy reserves" && !edgeDistances(W, H).some((f) => points.every((q) => f(q) <= rule.edge + 1e-6)))
      return "Entire unit must be wholly within " + rule.edge + "″ of one battlefield edge.";
    for (const v of units.filter((v) => v.side !== u.side && v.locationState === "deployed"))
      if (anyWithin(own, boxed(modelPolygons(v)), rule.enemy + EPS, "<=")) return "Too close to " + v.name + " (must be more than " + rule.enemy + "″).";
  }
  for (const v of units.filter((v) => v.id !== u.id && v.locationState === "deployed"))
    if (anyWithin(own, boxed(modelPolygons(v)), EPS, "<")) return "Models overlap " + v.name + ".";
  return null;
}


/** The enemy units engaged with a unit: every enemy unit on the table (each member of an attached group listed on its own)
    with a model within engagement range of a model of the unit or of a unit attached with it. In state order. */
export function engagedUnits(state, unit) {
  if (!isOnTable(unit)) return [];
  // Bounding boxes first: only pairs whose boxes come within range get the exact edge-to-edge test.
  const box = (u) => { const p = modelPolygons(u).flat(); return [Math.min(...p.map((q) => q[0])), Math.min(...p.map((q) => q[1])), Math.max(...p.map((q) => q[0])), Math.max(...p.map((q) => q[1]))]; };
  const near = (a, b) => a[0] - b[2] <= ENGAGEMENT_RANGE + EPS && b[0] - a[2] <= ENGAGEMENT_RANGE + EPS && a[1] - b[3] <= ENGAGEMENT_RANGE + EPS && b[1] - a[3] <= ENGAGEMENT_RANGE + EPS;
  const group = attachedGroup(state, unit).filter((m) => isOnTable(m)).map((m) => [m, box(m)]);
  return state.units.filter((v) => {
    if (v.side === unit.side || !isOnTable(v)) return false;
    const bv = box(v);
    return group.some(([m, bm]) => near(bm, bv) && meleeReach(m, v).engaged);
  }).map((v) => v.id);
}

/* ---------- coherency ----------
   Every model within 2″ of at least one other model of its unit (a leader and its bodyguard count as one unit), and
   no two of its models more than 8″ apart. */

export function coherency(state, u) {
  const group = attachedGroup(state, u).filter(isOnTable);
  // Models by their own number (mid), which stays with a model after casualties.
  const polys = group.flatMap((v) => modelPolygons(v).map((poly, i) => {
    const m = v.models[i], mid = Number(m?.mid) > 0 ? Number(m.mid) : i + 1;
    return { poly, unit: v.id, mid, label: v.name + " model #" + mid, slain: m?.slain };
  }).filter((x) => !x.slain));
  const n = polys.length;
  if (n < 2) return { ok: true, issues: [], stray: [] };
  const near = Array(n).fill(0), nearest = Array(n).fill(Infinity);
  const issues = [];
  let worst = 0;
  for (let i = 0; i < n; i++)
    for (let j = i + 1; j < n; j++) {
      const d = polyDistance(polys[i].poly, polys[j].poly);
      if (d <= RULESET.coherency.range + EPS) { near[i]++; near[j]++; }
      nearest[i] = Math.min(nearest[i], d); nearest[j] = Math.min(nearest[j], d);
      worst = Math.max(worst, d);
    }
  // Each stray model by its own unit's name and number, with how far its nearest fellow model is.
  const stray = polys.flatMap((p, i) => (near[i] ? [] : [{ unit: p.unit, mid: p.mid, nearest: round2(nearest[i]) }]));
  const isolated = polys.map((p, i) => (near[i] ? null : p.label + " (nearest " + nearest[i].toFixed(2) + "″)")).filter(Boolean);
  if (isolated.length) issues.push("More than " + RULESET.coherency.range + "″ from the rest of the unit: " + isolated.join(", "));
  if (worst > RULESET.coherency.maxSpread + EPS) issues.push("Models more than " + RULESET.coherency.maxSpread + "″ apart (max " + worst.toFixed(2) + "″)");
  return { ok: !issues.length, issues, stray, maxSeparation: round2(worst) };
}

export function coherencyAll(state, side) {
  const seen = new Set(), out = [];
  for (const u of state.units) {
    if (!isOnTable(u) || (side && u.side !== side)) continue;
    const r = rootOf(state, u);
    if (seen.has(r)) continue;
    seen.add(r);
    const c = coherency(state, u);
    if (!c.ok) out.push({ unit: unitMembers(state, u).map((v) => v.name).join(" + "), ...c }); // the attached unit as a whole, bodyguard first
  }
  return out;
}

/* ---------- the table's warnings ---------- */

// Move checks that mean the move as drawn breaks a rule; the rest (ending on terrain) are cautions.
const BLOCKING_MOVE_CHECKS = new Set(["pass_models", "cross_dense", "cross_solid", "off_board", "allowance", "end_engaged"]);
// Arrivals whose limits hold while the unit stands where it was set up.
const ARRIVAL_LIMITS = ["drop in", "quick arrival", "deploy reserves"];
const midOf = (u, i) => (Number(u.models?.[i]?.mid) > 0 ? Number(u.models[i].mid) : i + 1);

/**
 * Every warning the table has now, by attached unit and kind: coherency for every unit on the table of both armies; the
 * move problems of each unit that has moved this phase (when the terrain context `ctx` is given; `rulesOf(u)` gives
 * the rules that can lift a check); each unit that arrived this phase and stands where it was set up, against the
 * arrival's limits (more than RULESET.reserves.enemyDistance from enemies; a walk-on within the edge band); while deploying, each placed unit's deployment problems (`zoneOf(u)` gives its
 * deployment zone, or null) and the dedicated transports on the table with no unit embarked.
 * One row per attached unit and kind: { unit (the attached unit's name, bodyguard first), units (its member ids), side,
 * mids ({ member id: [every model number a line names] }; an empty list: only lines about the member as a whole), kind
 * ("coherency" | "move" | "arrival" | "deployment"), severity (the worst line's: "problem" | "caution"), lines (one per problem),
 * lineMids and lineSeverity (each line's own mids and severity, in the lines' order; in a line's mids an empty list is
 * the member as a whole, and a line that names no member has none), text (the lines joined) }. Rows follow the units'
 * order in the state.
 */
export function unitWarnings(state, { ctx = null, rulesOf = () => [], zoneOf = () => null } = {}) {
  const rows = new Map();
  const row = (u, kind) => {
    const members = unitMembers(state, u), key = String(members[0]?.id ?? u.id) + "|" + kind;
    if (!rows.has(key)) rows.set(key, { unit: members.map((v) => v.name).join(" + "), units: members.map((v) => v.id), side: u.side, mids: {}, kind, severity: "caution", lines: [], lineMids: [], lineSeverity: [] });
    return rows.get(key);
  };
  // `mids` null adds the line without naming the member; [] names the member as a whole.
  const add = (r, member, mids, line, severity) => {
    let i = r.lines.indexOf(line);
    if (i < 0) { i = r.lines.push(line) - 1; r.lineMids.push({}); r.lineSeverity.push(severity); }
    else if (severity === "problem") r.lineSeverity[i] = "problem";
    if (mids)
      for (const into of [r.mids, r.lineMids[i]]) {
        const list = (into[member.id] ??= []);
        for (const mid of mids) if (!list.includes(mid)) list.push(mid);
        list.sort((a, b) => a - b);
      }
    if (severity === "problem") r.severity = "problem";
  };
  const units = (state.units || []).filter(isOnTable);
  const byId = (id) => units.find((v) => String(v.id) === String(id));
  const dep = deploymentStatus(state);
  // Coherency, both armies, each attached unit once.
  const seen = new Set();
  for (const u of units) {
    const root = rootOf(state, u);
    if (seen.has(root)) continue;
    seen.add(root);
    const c = coherency(state, u);
    if (c.ok) continue;
    const r = row(u, "coherency");
    for (const line of c.issues) add(r, u, null, line, "problem");
    for (const s of c.stray) { const v = byId(s.unit); if (v) add(r, v, [s.mid], c.issues[0], "problem"); }
    // Only the spread is too wide, with no model on its own: the whole unit is named.
    if (!c.stray.length) for (const v of unitMembers(state, u)) add(r, v, [], c.issues[0], "problem");
  }
  // This phase's moves.
  if (ctx && !dep.active)
    for (const u of units) {
      if (!awayFromStart(u)) continue;
      const chk = moveCheck(state, u, ctx, { rules: rulesOf(u) || [] });
      if (!chk.issues.length) continue;
      const r = row(u, "move");
      // The same problem on several models (or legs) is one line naming the models by number.
      const groups = new Map();
      for (const is of chk.issues) {
        const text = is.text.replace(/ \(model \d+(, leg \d+)?\)$/, ""), key = is.check + "|" + text;
        if (!groups.has(key)) groups.set(key, { check: is.check, text, mids: [] });
        const g = groups.get(key);
        if (is.model != null) { const mid = midOf(u, is.model); if (!g.mids.includes(mid)) g.mids.push(mid); }
      }
      for (const g of groups.values()) {
        g.mids.sort((a, b) => a - b);
        const who = g.mids.length ? u.name + " model " + g.mids.map((m) => "#" + m).join(", ") : u.name;
        add(r, u, g.mids, who + ": " + g.text, BLOCKING_MOVE_CHECKS.has(g.check) ? "problem" : "caution");
      }
    }
  // Arrivals this phase, while the unit stands where it was set up: more than the arrival distance from every enemy, and
  // a walk-on wholly within the edge band. (A disembark's limits are checked as it is placed.)
  if (!dep.active)
    for (const u of units) {
      const action = canonicalArrival(u.arrivalMethod);
      if (!ARRIVAL_LIMITS.includes(action) || u.placing || !settingUp(state, u)) continue;
      const err = placementError(state, u, { x: u.x, y: u.y, angle: u.angle ?? 0 }, { action, enemy: RULESET.reserves.enemyDistance, edge: RULESET.reserves.edgeBand });
      if (err) add(row(u, "arrival"), u, [], u.name + ": " + err, "problem");
    }
  // Deployment.
  if (dep.active) {
    for (const u of units) {
      const zone = zoneOf(u) || null, problems = deploymentProblems(state, u, zone, { coherent: false });
      if (!problems.length) continue;
      const r = row(u, "deployment");
      // Out of the zone: the models not wholly within it.
      const outside = () => modelPolygons(u).flatMap((poly, i) => (polyWithin(poly, zone) ? [] : [midOf(u, i)]));
      for (const x of problems) add(r, u, x.kind === "zone" ? outside() : [], u.name + ": " + x.text, "problem");
    }
    const empty = new Set(Object.values(dep.emptyTransports || {}).flat().map(String));
    for (const u of units) if (empty.has(String(u.id))) add(row(u, "deployment"), u, [], u.name + ": a dedicated transport with no unit embarked", "caution");
  }
  return [...rows.values()].map(({ lines, ...r }) => ({ ...r, lines, text: lines.join("; ") }));
}
