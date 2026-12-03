// Engine module: geometry. Part of the shared engine (no DOM, no network); js/engine.js is the public entry.
import { RULESET } from "../ruleset.js";
import { attachedGroup, modelCarries, modelView, rootOf } from "./datasheets.js";
import { CROSS_DENSE, CROSS_SOLID, ENGAGEMENT_RANGE, EPS, clamp, isOnTable, unitKeywords } from "./state.js";

/* ---------- geometry ---------- */

/* ---------- footprints ----------
   Every model stands on a base (round, or oval) or is a hull (width x length, or a polygon). Footprints come from data
   only: the datasheet's base text, a hull entry, or a size the player set. There is no guessing from names or
   keywords; a model with none is "size unknown" and is drawn as a 1" hexagon until someone sets it.
   fp = { kind: "base" | "hull", w, l } in mm (w across, l front to back), with an optional hull polygon [[x, y] mm]. */
const fpOk = (fp) => fp && (fp.kind === "base" || fp.kind === "hull") && Number(fp.w) > 0 && Number(fp.l) > 0;
/** A footprint the unit records itself, from fields set before footprints existed: baseSize, or widthMm x lengthMm with a shape. */
function legacyFootprint(u, m = {}) {
  const w = Number(m.widthMm || u.widthMm), l = Number(m.lengthMm || u.lengthMm), shape = m.shape || u.shape;
  // widthMm x lengthMm with no shape was how a hull's size was recorded.
  if (w > 0 && l > 0) return { kind: !shape || shape === "rectangle" ? "hull" : "base", w, l };
  if (Number(u.baseSize) > 0) return { kind: "base", w: Number(u.baseSize), l: Number(u.baseSize) };
  return null;
}
/** The footprint a model stands on, or null when its size is unknown. */
export function modelFootprint(u, m = {}) {
  for (const fp of [m.footprint, u.footprint]) if (fpOk(fp)) return fp;
  if (u.footprint?.unknown) return null; // the datasheet says hull, with no size on record
  return legacyFootprint(u, m);
}
export const sizeUnknown = (u) => (u.models || []).some((m) => !modelFootprint(u, m));
/** A unit's nominal size in inches (its first model's longest side; 1" when unknown). */
export function unitDiam(u) {
  const fp = modelFootprint(u, u.models?.[0]);
  return fp ? Math.max(fp.w, fp.l) / 25.4 : 1;
}

export function modelDims(u, m = {}) {
  const fp = modelFootprint(u, m);
  if (!fp) return { w: 1, h: 1, shape: "hexagon", unknown: true }; // a 1" hexagon marks "size unknown"
  return { w: fp.w / 25.4, h: fp.l / 25.4, shape: fp.kind === "hull" ? (fp.polygon ? "polygon" : "rectangle") : fp.w === fp.l ? "circle" : "oval", polygon: fp.polygon };
}

/** Footprints from a datasheet's base text: "32mm", "90 x 52mm", "60mm flying", "32mm (Boss 40mm)" for a model kind with
 *  its own base, or "hull 150 x 90mm" for a model measured to its hull (width across x length front to back). A hull
 *  with no size ("model", "hull") is unknown. Returns { unit, kinds: {Boss: fp} }; unit is null when unknown. */
export function footprintsFromSheet(sheet) {
  const text = String(sheet?.base || "");
  const one = (t) => {
    let m = t.match(/(\d+(?:\.\d+)?)\s*x\s*(\d+(?:\.\d+)?)\s*mm/i);
    if (m) return { kind: "base", w: +m[1], l: +m[2] };
    m = t.match(/(\d+(?:\.\d+)?)\s*mm/i);
    return m ? { kind: "base", w: +m[1], l: +m[1] } : null;
  };
  const kinds = {};
  for (const [, who, size] of text.matchAll(/\(\s*([A-Za-z][A-Za-z' -]*?)\s+(\d[^)]*mm)\s*\)/g)) { const fp = one(size); if (fp) kinds[who.trim()] = fp; }
  const main = text.replace(/\([^)]*\)/g, "");
  const hull = /\b(model|hull)\b/i.test(main), size = one(main);
  const unit = hull ? (size ? { ...size, kind: "hull" } : null) : size;
  return { unit, kinds };
}
/** Give a unit, and each model of a kind with its own size, its footprint from the datasheet, unless already set. */
export function applyFootprints(u, sheet) {
  if (!sheet) return false;
  const { unit, kinds } = footprintsFromSheet(sheet);
  let changed = false;
  // The datasheet's size replaces sizes recorded before footprints existed; a size the player set (fp.set) is kept.
  if (!u.footprint?.set) {
    const fp = unit || { unknown: true };
    if (JSON.stringify(u.footprint) !== JSON.stringify(fp)) { u.footprint = fp; changed = true; }
  }
  for (const m of [...(u.models || []), ...(u.casualties || [])]) {
    const k = Object.keys(kinds).find((who) => new RegExp("\\b" + who.replace(/[.*+?^${}()|[\]\\]/g, "\\$&") + "\\b", "i").test(String(m.kind || "")));
    if (k && !m.footprint?.set && JSON.stringify(m.footprint) !== JSON.stringify(kinds[k])) { m.footprint = kinds[k]; changed = true; }
  }
  return changed;
}

/** Units attached to `u` (leaders, support characters) on its side, optionally only those in location `from`. */
export function attachedUnits(state, u, from) {
  return (state?.units || []).filter((v) => v.attachedTo != null && String(v.attachedTo) === String(u.id) && v.side === u.side && (from == null || (v.locationState ?? "deployed") === from));
}
/** Where attached units stand when their unit is placed at p {x, y, angle}: side by side to the unit's left (its -x side),
 *  0.2" apart, as the app places them. Returns [{ unit, x, y, angle }]. */
export function attachedPositions(state, root, p, from = root.locationState) {
  const a = ((Number(p.angle) || 0) * Math.PI) / 180, out = [];
  const halfW = (v) => Math.max(...(v.models || [{ x: 0 }]).map((m) => Math.abs(Number(m.x) || 0) + modelDims(v, m).w / 2));
  let offset = Math.min(...(root.models || [{ x: 0 }]).map((m) => (Number(m.x) || 0) - modelDims(root, m).w / 2));
  for (const v of attachedUnits(state, root, from)) {
    const r = halfW(v);
    offset -= r + 0.2;
    out.push({ unit: v, x: p.x + offset * Math.cos(a), y: p.y + offset * Math.sin(a), angle: Number(p.angle) || 0 });
    offset -= r;
  }
  return out;
}

export function modelCenter(u, m, x = u.x, y = u.y, angle = u.angle ?? 0) {
  const a = (Number(angle) * Math.PI) / 180;
  return { x: x + m.x * Math.cos(a) - m.y * Math.sin(a), y: y + m.x * Math.sin(a) + m.y * Math.cos(a) };
}

/** Put a unit's centre (x, y) in the middle of its models without moving any model: dragging a single model in model
    mode moves the model, not the unit, and the unit's position (distances, summaries) would drift away from it.
    Returns true if anything changed. */
export function recentreUnit(u) {
  const ms = u?.models || [];
  if (!ms.length || !Number.isFinite(u.x) || !Number.isFinite(u.y)) return false;
  const cs = ms.map((m) => modelCenter(u, m));
  const cx = cs.reduce((a, c) => a + c.x, 0) / cs.length, cy = cs.reduce((a, c) => a + c.y, 0) / cs.length;
  if (Math.hypot(cx - u.x, cy - u.y) < 0.01) return false;
  const a = -((u.angle ?? 0) * Math.PI) / 180, cos = Math.cos(a), sin = Math.sin(a);
  ms.forEach((m, i) => { const dx = cs[i].x - cx, dy = cs[i].y - cy; m.x = dx * cos - dy * sin; m.y = dx * sin + dy * cos; });
  u.x = cx; u.y = cy;
  return true;
}
export function modelPolygon(u, m, x = u.x, y = u.y, angle = u.angle ?? 0, segments = 32) {
  const a = (Number(angle) * Math.PI) / 180, c = Math.cos(a), d = Math.sin(a);
  const { w, h, shape, polygon } = modelDims(u, m), hw = w / 2, hh = h / 2;
  const local = shape === "polygon" ? polygon.map(([px, py]) => [px / 25.4, py / 25.4])
    : shape === "hexagon" ? Array.from({ length: 6 }, (_, i) => [hw * Math.cos((i * Math.PI) / 3), hh * Math.sin((i * Math.PI) / 3)])
    : shape === "rectangle"
    ? [[-hw, -hh], [hw, -hh], [hw, hh], [-hw, hh]]
    : Array.from({ length: segments }, (_, i) => [hw * Math.cos((i * 2 * Math.PI) / segments), hh * Math.sin((i * 2 * Math.PI) / segments)]);
  const ma = ((Number(m.angle) || 0) * Math.PI) / 180, mc = Math.cos(ma), ms = Math.sin(ma); // per-model facing within the unit
  return local.map(([qx, qy]) => { const px = qx * mc - qy * ms, py = qx * ms + qy * mc; return [x + (px + m.x) * c - (py + m.y) * d, y + (px + m.x) * d + (py + m.y) * c]; });
}

export function modelPolygons(u, x = u.x, y = u.y, angle = u.angle ?? 0) {
  return (u.models || []).map((m) => modelPolygon(u, m, x, y, angle));
}

export function pointSegment(p, a, b) {
  const dx = b[0] - a[0], dy = b[1] - a[1];
  const t = clamp(((p[0] - a[0]) * dx + (p[1] - a[1]) * dy) / (dx * dx + dy * dy || 1), 0, 1);
  return Math.hypot(p[0] - a[0] - t * dx, p[1] - a[1] - t * dy);
}

export function insidePoly(p, poly) {
  let hit = false;
  for (let i = 0, j = poly.length - 1; i < poly.length; j = i++) {
    const a = poly[i], b = poly[j];
    if (a[1] > p[1] !== b[1] > p[1] && p[0] < ((b[0] - a[0]) * (p[1] - a[1])) / (b[1] - a[1]) + a[0]) hit = !hit;
  }
  return hit;
}

export function pointPoly(p, poly) {
  return insidePoly(p, poly) ? 0 : Math.min(...poly.map((a, i) => pointSegment(p, a, poly[(i + 1) % poly.length])));
}

const cross = (p, q, r) => (q[0] - p[0]) * (r[1] - p[1]) - (q[1] - p[1]) * (r[0] - p[0]);
export function segmentsIntersect(p, q, r, s) {
  const d1 = cross(p, q, r), d2 = cross(p, q, s), d3 = cross(r, s, p), d4 = cross(r, s, q);
  return d1 * d2 < 0 && d3 * d4 < 0;
}

export function polyDistance(a, b) {
  for (let i = 0; i < a.length; i++)
    for (let j = 0; j < b.length; j++)
      if (segmentsIntersect(a[i], a[(i + 1) % a.length], b[j], b[(j + 1) % b.length])) return 0;
  if (insidePoly(a[0], b) || insidePoly(b[0], a)) return 0;
  return Math.min(...a.map((p) => pointPoly(p, b)), ...b.map((p) => pointPoly(p, a)));
}

export function segmentPolyIntersects(p, q, poly) {
  if (insidePoly(p, poly) || insidePoly(q, poly)) return true;
  for (let i = 0; i < poly.length; i++) if (segmentsIntersect(p, q, poly[i], poly[(i + 1) % poly.length])) return true;
  return false;
}

/** Rings of a GeoJSON-like Polygon or MultiPolygon (outer rings only). */
export function rings(geometry) {
  if (!geometry?.coordinates) return [];
  if (geometry.type === "Polygon") return [geometry.coordinates[0]];
  if (geometry.type === "MultiPolygon") return geometry.coordinates.map((p) => p[0]);
  return [];
}

/* ---------- distances, range, visibility ---------- */

export function unitDistance(a, b) {
  const pa = modelPolygons(a), pb = modelPolygons(b);
  let best = Infinity;
  for (const x of pa) for (const y of pb) best = Math.min(best, polyDistance(x, y));
  return best;
}

/** Per-model ranges from attacker models to the nearest target model (edge to edge). */
export function modelsInRange(attacker, target, range) {
  const pa = modelPolygons(attacker), pt = modelPolygons(target);
  const out = pa.map((poly, i) => {
    let best = Infinity, idx = -1;
    pt.forEach((q, j) => { const d = polyDistance(poly, q); if (d < best) { best = d; idx = j; } });
    return { model: i, distance: round2(best), nearestTarget: idx, inRange: range == null ? undefined : best <= range + EPS };
  });
  return { count: range == null ? undefined : out.filter((m) => m.inRange).length, total: out.length, models: out };
}

export const round2 = (n) => Math.round(n * 100) / 100;
const edgeDist = (p, poly) => Math.min(...poly.map((a, i) => pointSegment(p, a, poly[(i + 1) % poly.length])));

/**
 * Terrain context for line-of-sight checks.
 * features: map feature rows [{feature_type, geometry}], obstacles: state.obstacles.
 */
export function terrainContext(features = [], obstacles = []) {
  const ruins = [], dense = [], light = [], solid = [], low = [];
  // Terrain areas for line of sight: one entry per area, possibly several pieces (MultiPolygon logical groups).
  // Maps that carry both physical pieces and logical groups (physical_component false) use the logical groups.
  const ta = features.filter((f) => f.feature_type === "terrain_area");
  const logical = ta.filter((f) => (f.geometry?.physical_component ?? f.physical_component) === false);
  const seenArea = new Set(), areas = [];
  for (const f of logical.length ? logical : ta) {
    const rs = rings(f.geometry), k = JSON.stringify(rs);
    if (rs.length && !seenArea.has(k)) { seenArea.add(k); areas.push(rs); }
  }
  for (const f of features) {
    const rs = rings(f.geometry);
    if (f.feature_type === "terrain_area") ruins.push(...rs);
    else if (f.feature_type === "dense") dense.push(...rs);
    else if (f.feature_type === "light") light.push(...rs);
    else if (f.feature_type === "solid") solid.push(...rs);
    else if (f.feature_type === "low") low.push(...rs);
  }
  for (const o of obstacles || []) {
    if (!Array.isArray(o.polygon) || o.polygon.length < 3) continue;
    (o.kind === "low" ? low : solid).push(o.polygon);
  }
  // Maps list each footprint both as a physical piece and inside its logical group: drop exact duplicates.
  const uniq = (list) => { const seen = new Set(); return list.filter((r) => { const k = JSON.stringify(r); return !seen.has(k) && seen.add(k); }); };
  // Pieces placed from the terrain catalogue, with their open parts (floors and low sections): walls are the rest.
  // Traced outlines (maps or features without a placement) carry no parts, so they keep the area rules only.
  const byId = new Map(), pieces = [], seenPiece = new Set();
  for (const f of features) {
    if ((f.feature_type !== "dense" && f.feature_type !== "light") || !f.catalogue_id) continue;
    const parts = byId.get(f.feature_id) || { open: [], floors: [] };
    if (f.feature_id != null) byId.set(f.feature_id, parts);
    for (const r of rings(f.geometry)) {
      const k = JSON.stringify(r);
      if (!seenPiece.has(k)) { seenPiece.add(k); pieces.push({ id: f.feature_id ?? null, poly: r, type: f.feature_type, open: parts.open, floors: parts.floors }); }
    }
  }
  for (const f of features) {
    const parts = (f.feature_type === "piece_floor" || f.feature_type === "piece_low") && byId.get(f.parent_feature_id);
    if (!parts) continue;
    parts.open.push(...rings(f.geometry));
    if (f.feature_type === "piece_floor") parts.floors.push(...rings(f.geometry));
  }
  return { ruins: uniq(ruins), areas, joins: cornerJoins(areas), dense: uniq(dense), light: uniq(light), solid, low, pieces };
}

/* Where two terrain areas touch at a corner, a sight line could slip through the touching point between them. A join is
 * a small shape filling that pinch: the hull of both outlines within JOIN_R of the point. It counts as part of both
 * areas for sight only, so a line through the point passes through terrain. Outlines closer than JOIN_TOL touch, which
 * also closes snapping gaps. Where areas share a side or meet in a step, the hull lies inside them or in the notch
 * between their edges, so every line that crosses it enters an area anyway and nothing else changes. */
const JOIN_TOL = 0.05, JOIN_R = 0.25;
function cornerJoins(areas) {
  const list = [];
  areas.forEach((g, gi) => g.forEach((r) => list.push({ r, gi, b: polyBounds(r) })));
  const near = (b1, b2) => b1.x0 - JOIN_TOL <= b2.x1 && b2.x0 - JOIN_TOL <= b1.x1 && b1.y0 - JOIN_TOL <= b2.y1 && b2.y0 - JOIN_TOL <= b1.y1;
  const out = [];
  for (let i = 0; i < list.length; i++) for (let j = i + 1; j < list.length; j++) {
    const A = list[i], B = list[j];
    if (!near(A.b, B.b)) continue;
    const contacts = [...A.r.filter((v) => edgeDist(v, B.r) < JOIN_TOL), ...B.r.filter((v) => edgeDist(v, A.r) < JOIN_TOL)];
    const clusters = [];
    for (const c of contacts) {
      const k = clusters.find((k) => Math.hypot(k[0][0] - c[0], k[0][1] - c[1]) < 2 * JOIN_R);
      if (k) k.push(c); else clusters.push([c]);
    }
    for (const k of clusters) {
      const c = [k.reduce((s, p) => s + p[0], 0) / k.length, k.reduce((s, p) => s + p[1], 0) / k.length];
      const hull = convexHull([...k, ...boundaryNear(A.r, c, JOIN_R), ...boundaryNear(B.r, c, JOIN_R)]);
      if (hull.length >= 3 && Math.abs(polyArea(hull)) > 1e-6) out.push({ ring: hull, groups: [A.gi, B.gi] });
    }
  }
  return out;
}
/** End points of the parts of a ring's edges within r of c. */
function boundaryNear(ring, c, r) {
  const pts = [];
  for (let i = 0; i < ring.length; i++) {
    const a = ring[i], b = ring[(i + 1) % ring.length], dx = b[0] - a[0], dy = b[1] - a[1], fx = a[0] - c[0], fy = a[1] - c[1];
    const qa = dx * dx + dy * dy;
    if (qa < 1e-12) continue;
    const qb = 2 * (fx * dx + fy * dy), disc = qb * qb - 4 * qa * (fx * fx + fy * fy - r * r);
    if (disc < 0) continue;
    const t0 = Math.max(0, (-qb - Math.sqrt(disc)) / (2 * qa)), t1 = Math.min(1, (-qb + Math.sqrt(disc)) / (2 * qa));
    if (t0 > t1) continue;
    pts.push([a[0] + dx * t0, a[1] + dy * t0], [a[0] + dx * t1, a[1] + dy * t1]);
  }
  return pts;
}
export function convexHull(points) {
  const ps = [...points].sort((p, q) => p[0] - q[0] || p[1] - q[1]);
  if (ps.length < 3) return ps;
  const half = (list) => {
    const h = [];
    for (const p of list) { while (h.length >= 2 && cross(h[h.length - 2], h[h.length - 1], p) <= 0) h.pop(); h.push(p); }
    h.pop();
    return h;
  };
  return [...half(ps), ...half(ps.reverse())];
}
const polyArea = (ring) => ring.reduce((s, p, i) => { const q = ring[(i + 1) % ring.length]; return s + p[0] * q[1] - q[0] * p[1]; }, 0) / 2;

function polyBounds(poly) {
  let x0 = Infinity, y0 = Infinity, x1 = -Infinity, y1 = -Infinity;
  for (const [x, y] of poly) { x0 = Math.min(x0, x); y0 = Math.min(y0, y); x1 = Math.max(x1, x); y1 = Math.max(y1, y); }
  return { x0, y0, x1, y1 };
}
const center = (poly) => { const b = polyBounds(poly); return [(b.x0 + b.x1) / 2, (b.y0 + b.y1) / 2]; };

/* Line of sight (11th, 2D): sight lines run from any part of one footprint to any part of another.
 * A line is blocked by a terrain area only if it passes THROUGH it: enters from outside and leaves again.
 * Lines may start inside an area (shooting out) or end inside one (shooting in). Solid obstacles block any line touching them. */

const boxOverlap = (b, p, q) => !(Math.max(p[0], q[0]) < b.x0 || Math.min(p[0], q[0]) > b.x1 || Math.max(p[1], q[1]) < b.y0 || Math.min(p[1], q[1]) > b.y1);
/** Does segment p→q meet box b (Liang–Barsky clip)? An exact pre-filter before polygon tests. */
export function bboxHit(b, p, q) {
  if (!boxOverlap(b, p, q)) return false;
  const dx = q[0] - p[0], dy = q[1] - p[1], e = 1e-9;
  let t0 = 0, t1 = 1;
  for (const [pp, qq] of [[-dx, p[0] - b.x0 + e], [dx, b.x1 - p[0] + e], [-dy, p[1] - b.y0 + e], [dy, b.y1 - p[1] + e]]) {
    if (pp === 0) { if (qq < 0) return false; continue; }
    const r = qq / pp;
    if (pp < 0) { if (r > t1) return false; if (r > t0) t0 = r; } else { if (r < t0) return false; if (r < t1) t1 = r; }
  }
  return true;
}
const areaList = (ctx) => (ctx._areas ??= (ctx.areas || ctx.ruins.map((r) => [r])).map((pieces) => {
  const bs = pieces.map(polyBounds);
  return { pieces, bs, b: { x0: Math.min(...bs.map((b) => b.x0)), y0: Math.min(...bs.map((b) => b.y0)), x1: Math.max(...bs.map((b) => b.x1)), y1: Math.max(...bs.map((b) => b.y1)) } };
}));
/** Inside-runs of p→q across every piece of one terrain area. */
const areaRuns = (a, p, q) => a.pieces.flatMap((poly, i) => (bboxHit(a.bs[i], p, q) ? insideRuns(p, q, poly) : []));
const joinList = (ctx) => (ctx._joins ??= (ctx.joins || []).map((j) => ({ ...j, b: polyBounds(j.ring) })));
/** For each corner join p→q passes through: where it enters the join, and its runs inside the two joined areas. A join
    never counts as inside an area: it stops only lines that pass through it, and never one that starts or ends inside
    either joined area. */
function joinCrossings(ctx, p, q) {
  const areas = areaList(ctx), out = [];
  for (const j of joinList(ctx)) {
    if (!bboxHit(j.b, p, q)) continue;
    const through = insideRuns(p, q, j.ring).filter(([t0, t1]) => t0 > 1e-6 && t1 < 1 - 1e-6);
    if (!through.length) continue;
    const own = [...new Set(j.groups)].flatMap((g) => (bboxHit(areas[g].b, p, q) ? areaRuns(areas[g], p, q) : []));
    out.push({ entered: through[0][0], through, own });
  }
  return out;
}
const solidList = (ctx) => (ctx._solids ??= ctx.solid.map((poly) => ({ poly, b: polyBounds(poly) })));
export const pieceList = (ctx) => (ctx._pieces ??= (ctx.pieces || []).map((pc) => ({ ...pc, b: polyBounds(pc.poly) })));
/** Stretches [t0, t1] of p→q inside a piece's walls: inside its outline and outside all its open parts. */
export function wallRuns(pc, p, q) {
  let runs = insideRuns(p, q, pc.poly);
  for (const ring of pc.open) {
    if (!runs.length) break;
    const cut = insideRuns(p, q, ring), next = [];
    for (let [a, b] of runs) {
      for (const [c, d] of cut) {
        if (d <= a || c >= b) continue;
        if (c > a) next.push([a, c]);
        a = Math.max(a, d);
        if (a >= b) break;
      }
      if (a < b) next.push([a, b]);
    }
    runs = next;
  }
  const len = Math.hypot(q[0] - p[0], q[1] - p[1]) || 1;
  return runs.filter(([a, b]) => (b - a) * len > 0.01);
}

/** Parameters t∈[0,1] where segment p→q crosses polygon edges. */
function crossings(p, q, poly) {
  const ts = [], dx = q[0] - p[0], dy = q[1] - p[1];
  for (let i = 0; i < poly.length; i++) {
    const a = poly[i], b = poly[(i + 1) % poly.length], ex = b[0] - a[0], ey = b[1] - a[1];
    const den = dx * ey - dy * ex;
    if (Math.abs(den) < 1e-12) continue;
    const t = ((a[0] - p[0]) * ey - (a[1] - p[1]) * ex) / den, u = ((a[0] - p[0]) * dy - (a[1] - p[1]) * dx) / den;
    if (t >= -1e-9 && t <= 1 + 1e-9 && u >= -1e-9 && u <= 1 + 1e-9) ts.push(Math.min(1, Math.max(0, t)));
  }
  return ts;
}

/** Inside-runs of segment p→q within poly, as [t0, t1] pairs. */
function insideRuns(p, q, poly) {
  const ts = [0, ...crossings(p, q, poly), 1].sort((x, y) => x - y), runs = [];
  for (let i = 0; i < ts.length - 1; i++) {
    const t0 = ts[i], t1 = ts[i + 1];
    if (t1 - t0 < 1e-6) continue;
    const m = (t0 + t1) / 2;
    if (insidePoly([p[0] + (q[0] - p[0]) * m, p[1] + (q[1] - p[1]) * m], poly)) {
      if (runs.length && Math.abs(runs[runs.length - 1][1] - t0) < 1e-6) runs[runs.length - 1][1] = t1; else runs.push([t0, t1]);
    }
  }
  return runs;
}

/** Why a sight line p→q is blocked ('solid' | 'dense' for a dense piece's walls | 'terrain' for an area), or null. */
export function sightBlocked(ctx, p, q) {
  for (const s of solidList(ctx)) if (bboxHit(s.b, p, q) && segmentPolyIntersects(p, q, s.poly)) return "solid";
  for (const pc of pieceList(ctx)) if (pc.type === "dense" && bboxHit(pc.b, p, q) && wallRuns(pc, p, q).length) return "dense";
  for (const a of areaList(ctx)) {
    if (!bboxHit(a.b, p, q)) continue;
    const runs = areaRuns(a, p, q);
    // Blocked only when the line passes through the area: starts outside all its pieces and ends outside all of them.
    if (runs.length && !runs.some(([t0]) => t0 <= 1e-4) && !runs.some(([, t1]) => t1 >= 1 - 1e-4)) return "terrain";
  }
  for (const j of joinCrossings(ctx, p, q)) if (!j.own.some(([t0, t1]) => t0 <= 1e-4 || t1 >= 1 - 1e-4)) return "terrain";
  return null;
}

/** Visible stretches [t0, t1] along the ray p→q (same rules as sightBlocked, evaluated for every point on the ray). */
export function visibleIntervals(ctx, p, q) {
  const groups = [], cuts = new Set([0, 1]);
  let solidStop = 1;
  for (const s of solidList(ctx)) {
    if (!bboxHit(s.b, p, q) || insidePoly(p, s.poly)) continue;
    for (const t of crossings(p, q, s.poly)) solidStop = Math.min(solidStop, t);
  }
  // A dense piece's wall stops the ray where it is entered (a wall the ray starts inside does not).
  for (const pc of pieceList(ctx)) {
    if (pc.type !== "dense" || !bboxHit(pc.b, p, q)) continue;
    for (const [t0] of wallRuns(pc, p, q)) if (t0 > 1e-6) { solidStop = Math.min(solidStop, t0); break; }
  }
  for (const a of areaList(ctx)) {
    if (!bboxHit(a.b, p, q)) continue;
    const runs = areaRuns(a, p, q);
    if (!runs.length || runs.some(([t0]) => t0 <= 1e-6)) continue; // never entered, or we start inside it
    groups.push({ entered: Math.min(...runs.map(([t0]) => t0)), own: runs });
    for (const [t0, t1] of runs) { cuts.add(t0); cuts.add(t1); }
  }
  // Past a corner join the ray sees only into the two joined areas (unless it starts inside one of them).
  for (const j of joinCrossings(ctx, p, q)) {
    if (j.own.some(([t0]) => t0 <= 1e-6)) continue;
    groups.push(j);
    for (const [t0, t1] of [...j.through, ...j.own]) { cuts.add(t0); cuts.add(t1); }
  }
  const ts = [...cuts].filter((t) => t <= solidStop).concat(solidStop).sort((x, y) => x - y), out = [];
  for (let i = 0; i < ts.length - 1; i++) {
    const t0 = ts[i], t1 = ts[i + 1];
    if (t1 - t0 < 1e-6) continue;
    const m = (t0 + t1) / 2;
    // A point is hidden by an area if the ray entered that area earlier and the point is not inside one of its pieces.
    const hidden = groups.some((g) => g.entered < m && !g.own.some(([a, b]) => a <= m && m <= b));
    if (!hidden) { if (out.length && Math.abs(out[out.length - 1][1] - t0) < 1e-6) out[out.length - 1][1] = t1; else out.push([t0, t1]); }
  }
  return out;
}

/** Points along a footprint outline (vertices plus extra points so gaps are ≤ step). */
export function outlinePoints(poly, step = 0.35) {
  const out = [];
  for (let i = 0; i < poly.length; i++) {
    const a = poly[i], b = poly[(i + 1) % poly.length], n = Math.max(1, Math.ceil(Math.hypot(b[0] - a[0], b[1] - a[1]) / step));
    for (let k = 0; k < n; k++) out.push([a[0] + ((b[0] - a[0]) * k) / n, a[1] + ((b[1] - a[1]) * k) / n]);
  }
  return out;
}

/** Can footprint a see footprint b? Returns the first clear sight line found (closest pairs tried first). */
export function modelSight(ctx, a, b) {
  const ap = outlinePoints(a), bp = outlinePoints(b), pairs = [];
  for (const p of ap) for (const q of bp) pairs.push([p, q, (p[0] - q[0]) ** 2 + (p[1] - q[1]) ** 2]);
  pairs.sort((x, y) => x[2] - y[2]);
  const blockers = new Set();
  for (const [p, q] of pairs) { const why = sightBlocked(ctx, p, q); if (!why) return { visible: true, line: [p, q] }; blockers.add(why); }
  return { visible: false, line: null, blockers: [...blockers] };
}

/** Obscured: no point on footprint a sees every point of footprint b along lines touching no terrain piece (walls, floors,
    low sections, dense or light). A piece the attacking point stands in does not count. Gives cover whatever the target's
    keywords. */
export function modelObscured(ctx, a, b) {
  const all = pieceList(ctx);
  if (!all.length) return false;
  const bp = outlinePoints(b, 0.6);
  for (const p of outlinePoints(a, 0.6)) {
    const others = all.filter((pc) => !insidePoly(p, pc.poly));
    if (bp.every((q) => !others.some((pc) => bboxHit(pc.b, p, q) && segmentPolyIntersects(p, q, pc.poly)))) return false;
  }
  return true;
}

/** In cover (11th): footprint overlaps a terrain area or light feature. Eligibility (INFANTRY/SWARM) is the caller's call. */
export const modelInCover = (ctx, poly) => [...ctx.light, ...ctx.ruins].some((r) => polyDistance(poly, r) < EPS);

/** Back-compat wrapper. */
export function modelVisibility(ctx, a, b) {
  const s = modelSight(ctx, a, b);
  return { visible: s.visible, line: s.line, cover: modelInCover(ctx, b), dense: ctx.dense.some((r) => polyDistance(b, r) < EPS), blockers: s.blockers || [] };
}

/**
 * Per-model visibility of attacker unit vs target unit.
 * Each attacking model checks every target model. A model can fire at the unit if it sees at least one target model
 * (and, per weapon, the target unit is within range of it). The target has cover against that model's attacks only if
 * every target model it can see is in cover (INFANTRY/SWARM only). Damage is allocated to the unit as a whole.
 * opts.weapons: [{name, range}] → per-weapon count of models that can fire it.
 */
export function unitVisibility(ctx, attacker, target, opts = {}) {
  const pa = modelPolygons(attacker), pt = modelPolygons(target);
  // Cover is per target model, from its own keywords (an INFANTRY character attached to a vehicle unit gets it).
  const eligible = (j) => { const k = modelView(target, target.models[j] || {}).keywords; return k.length ? k.includes("INFANTRY") || k.includes("SWARM") : !target.vehicle; };
  const tCover = pt.map((q, j) => eligible(j) && modelInCover(ctx, q));
  const seenBy = pt.map(() => 0);
  const models = pa.map((poly, i) => {
    const sees = [], lines = [];
    let near = Infinity;
    pt.forEach((q, j) => {
      near = Math.min(near, polyDistance(poly, q));
      const s = modelSight(ctx, poly, q);
      if (s.visible) { sees.push(j); lines.push(s.line); seenBy[j]++; }
    });
    // A seen target model is in cover against this model if it touches an area (and qualifies) or a piece obscures it.
    const clearShot = sees.some((j) => !tCover[j] && !modelObscured(ctx, poly, pt[j]));
    return { model: i, sees: sees.length, line: lines[0] || null, lines, distance: round2(near), cover: sees.length > 0 && !clearShot };
  });
  const seeing = models.filter((m) => m.sees > 0);
  const range = opts.range;
  // Per weapon: models that carry it (per their recorded loadout), see the target and have it in range; `shots` counts
  // carried instances (e.g. a gun truck with 4 heavy guns). Without a loadout every model is assumed to carry everything.
  const carry = (i, w) => { const m = attacker.models[i]; return Array.isArray(m?.gear) ? m.gear.filter((g) => modelCarries({ gear: [g] }, w.name)).length : 1; };
  const weapons = (opts.weapons || []).map((w) => {
    const able = seeing.filter((m) => m.distance <= w.range + EPS && carry(m.model, w) > 0);
    const half = able.filter((m) => m.distance <= w.range / 2 + EPS);
    return { name: w.name, range: w.range, models: able.length, shots: able.reduce((n, m) => n + carry(m.model, w), 0),
      halfShots: half.reduce((n, m) => n + carry(m.model, w), 0), coverShots: able.filter((m) => m.cover).reduce((n, m) => n + carry(m.model, w), 0) };
  });
  // "Can fire" = models that see the target and have at least one carried weapon in range (range alone if no weapons given).
  const canFire = opts.weapons?.length ? seeing.filter((m) => opts.weapons.some((w) => m.distance <= w.range + EPS && carry(m.model, w) > 0)) : null;
  return {
    attacker: attacker.name, target: target.name, range: range ?? null,
    distance: round2(unitDistance(attacker, target)),
    visible: seeing.length > 0,
    attackersEligible: canFire ? canFire.length : range == null ? seeing.length : seeing.filter((m) => m.distance <= range + EPS).length,
    attackersTotal: pa.length,
    attackersWithCover: seeing.filter((m) => m.cover).length,
    targetModelsVisible: seenBy.filter((n) => n > 0).length, targetModelsTotal: pt.length,
    targetInCover: seeing.length > 0 && seeing.every((m) => m.cover),
    targetObscuredByDense: pt.length > 0 && pt.every((q) => ctx.dense.some((r) => polyDistance(q, r) < EPS)),
    weapons, models,
    note: "2D: sight runs base-to-base; terrain areas block lines passing through them and dense pieces' walls block lines crossing them (floors and low sections don't). Cover is per firing model (all models it sees are in cover): a target model is in cover if it touches a terrain area (INFANTRY/SWARM) or is obscured (no point on the firing model sees all of it past every terrain piece).",
  };
}

/**
 * Visible region for a unit: for each sample point on its models' outlines, cast rays and stop each at the exit of the
 * first terrain area it passes through (or at a solid obstacle). Returns one fan polygon per sample point; their union
 * is everything the unit can see. A target model is visible iff some part of its footprint lies in that union.
 */
/** Who can fight a target (11th): the attacker's models within engagement range (2") of it, edge to edge, and for each
    melee weapon how many of those models carry it and how many they carry (instances). */
export function meleeReach(attacker, target, weapons = [], range = ENGAGEMENT_RANGE) {
  const pa = modelPolygons(attacker), pt = modelPolygons(target);
  const dist = pa.map((q) => Math.min(Infinity, ...pt.map((r) => polyDistance(q, r))));
  const models = dist.map((d, i) => [d, i]).filter(([d]) => d <= range + EPS).map(([, i]) => i);
  const carry = (i, w) => { const m = attacker.models[i]; return Array.isArray(m?.gear) ? m.gear.filter((g) => modelCarries({ gear: [g] }, w.name)).length : 1; };
  return {
    models, engaged: models.length > 0, distance: round2(Math.min(Infinity, ...dist)),
    weapons: weapons.map((w) => { const able = models.filter((i) => carry(i, w) > 0); return { name: w.name, models: able.length, instances: able.reduce((n, i) => n + carry(i, w), 0) }; }),
  };
}

export function sightFans(ctx, unit, opts = {}) {
  const W = opts.width || 44, H = opts.height || 60, rays = opts.rays || 360, maxPts = opts.maxPoints || 72;
  let pts = modelPolygons(unit).flatMap((poly) => outlinePoints(poly, 0.6));
  if (pts.length > maxPts) { const k = pts.length / maxPts; pts = Array.from({ length: maxPts }, (_, i) => pts[Math.floor(i * k)]); }
  const reach = Math.hypot(W, H) + 1;
  return pts.map((p) => {
    const dirs = [], spans = [], fan = [];
    for (let k = 0; k < rays; k++) {
      const ang = (k / rays) * Math.PI * 2, d = [Math.cos(ang) * reach, Math.sin(ang) * reach];
      const iv = visibleIntervals(ctx, p, [p[0] + d[0], p[1] + d[1]]);
      dirs.push(d); spans.push(iv);
      const stop = iv.length && iv[0][0] <= 1e-6 ? iv[0][1] : 0;
      fan.push([p[0] + d[0] * stop, p[1] + d[1] * stop]);
    }
    return { origin: p, fan, dirs, spans };
  });
}

/** Quads covering every visible stretch of a sightFans entry (for drawing; includes patches beyond partly-entered areas). */
export function sightQuads(f) {
  const n = f.dirs.length, out = [], [px, py] = f.origin;
  for (let k = 0; k < n; k++) {
    const d0 = f.dirs[k], d1 = f.dirs[(k + 1) % n];
    for (const [a, b] of f.spans[k]) out.push([[px + d0[0] * a, py + d0[1] * a], [px + d0[0] * b, py + d0[1] * b], [px + d1[0] * b, py + d1[1] * b], [px + d1[0] * a, py + d1[1] * a]]);
  }
  return out;
}

/* ---------- coherency ----------
   Every model within 2″ of at least one other model of its unit (a leader and its bodyguard count as one unit), and
   no two of its models more than 8″ apart. */

export function coherency(state, u) {
  const group = attachedGroup(state, u).filter(isOnTable);
  const polys = group.flatMap((v) => modelPolygons(v).map((poly, i) => ({ poly, label: v.name + " #" + (i + 1), slain: v.models[i]?.slain })).filter((x) => !x.slain));
  const n = polys.length;
  if (n < 2) return { ok: true, issues: [] };
  const near = Array(n).fill(0);
  const issues = [];
  let worst = 0;
  for (let i = 0; i < n; i++)
    for (let j = i + 1; j < n; j++) {
      const d = polyDistance(polys[i].poly, polys[j].poly);
      if (d <= RULESET.coherency.range + EPS) { near[i]++; near[j]++; }
      worst = Math.max(worst, d);
    }
  const isolated = polys.filter((_, i) => !near[i]).map((p) => p.label);
  if (isolated.length) issues.push("More than " + RULESET.coherency.range + "″ from the rest of its unit: " + isolated.join(", "));
  if (worst > RULESET.coherency.maxSpread + EPS) issues.push("Models more than " + RULESET.coherency.maxSpread + "″ apart (max " + worst.toFixed(2) + "″)");
  return { ok: !issues.length, issues, maxSeparation: round2(worst) };
}

export function coherencyAll(state, side) {
  const seen = new Set(), out = [];
  for (const u of state.units) {
    if (!isOnTable(u) || (side && u.side !== side)) continue;
    const r = rootOf(state, u);
    if (seen.has(r)) continue;
    seen.add(r);
    const c = coherency(state, u);
    if (!c.ok) out.push({ unit: u.name, ...c });
  }
  return out;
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

/** Does footprint poly stand on any part of a piece other than its floors? */
function onPiece(pc, poly) {
  const onFloor = (p) => pc.floors.some((f) => pointPoly(p, f) < EPS);
  // Footprint points inside the piece (not just touching its edge) and off its floors.
  if (outlinePoints(poly, 0.2).some((p) => insidePoly(p, pc.poly) && edgeDist(p, pc.poly) > EPS && !onFloor(p))) return true;
  // A piece (or a stretch of wall) smaller than the footprint: its own outline points inside the footprint.
  return outlinePoints(pc.poly, 0.2).some((p) => insidePoly(p, poly) && edgeDist(p, poly) > EPS && !onFloor(p));
}

export function canCrossSolid(u) {
  const k = unitKeywords(u);
  if (k.some((x) => CROSS_SOLID.includes(x))) return true;
  if (k.includes("FLY")) return true;
  // Without datasheet keywords, assume non-vehicles are infantry-like.
  if (!k.length) return !u.vehicle;
  return false;
}

/** Where a unit would end at (x, y, angle): the terrain its models would stand on. */
export function endTerrainIssues(ctx, u, x, y, angle = u.angle ?? 0) {
  const issues = [];
  const after = modelPolygons(u, x, y, angle);
  for (const poly of after) {
    for (const s of ctx.solid) if (polyDistance(poly, s) < EPS) { issues.push("Model would end on solid terrain"); break; }
    for (const s of ctx.low) if (polyDistance(poly, s) < EPS) { issues.push("Model would end on low terrain"); break; }
    const b = polyBounds(poly);
    for (const pc of pieceList(ctx)) {
      if (pc.b.x1 < b.x0 || pc.b.x0 > b.x1 || pc.b.y1 < b.y0 || pc.b.y0 > b.y1) continue;
      if (onPiece(pc, poly)) { issues.push("Model would end on a terrain piece"); break; }
    }
  }
  return [...new Set(issues)];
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

