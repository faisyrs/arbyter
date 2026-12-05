// supabase/functions/battlefield-mcp/server.ts

// js/ruleset.js
var RULESET = Object.freeze({
  phases: Object.freeze(["command", "movement", "shooting", "charge", "fight", "end"]),
  rounds: 5,
  // the battle ends after this many battle rounds
  engagementRange: 2,
  // inches, horizontal, model to model
  pileIn: 3,
  // pile-in and consolidate move (inches)
  objectiveRange: 3,
  // fallback reach from the marker edge (inches) when no terrain area holds the marker
  objectiveMarkerMm: 40,
  // objective marker diameter
  critOn: 6,
  // unmodified roll that is a critical hit or wound
  coherency: Object.freeze({ range: 2, maxSpread: 8 }),
  // every model within range of another model of its unit; no two models more than maxSpread apart
  reserves: Object.freeze({ fromRound: 2, enemyDistance: 8, edgeBand: 6 }),
  // arrival round, keep-out from enemies, and the band a walk-on stays wholly within (inches)
  disembark: 3,
  // a disembarking unit is set up wholly within this of its transport (inches)
  rerollCp: 1,
  // Command points a re-roll stratagem costs
  cpPerRoundCap: 3,
  // Command points a side may gain in one battle round (the command phases' CP included)
  cpPerCommandPhase: 1,
  // Command points each side gains at the start of every command phase (both players')
  tidyMax: 1,
  // the furthest an automatic tidy after a move may shift any one model (inches)
  chargeRange: 12,
  // targets a charge can be declared against (inches)
  // Limits after all modifiers. AP is held as penetration (AP -2 is 2), so "AP never worse than 0" is a minimum of 0.
  limits: Object.freeze({
    A: Object.freeze({ min: 1 }),
    S: Object.freeze({ min: 1 }),
    T: Object.freeze({ min: 1 }),
    D: Object.freeze({ min: 1 }),
    AP: Object.freeze({ min: 0 }),
    Ld: Object.freeze({ min: 5, max: 8 }),
    charge: Object.freeze({ max: 12 }),
    cpRise: 1
  })
});
var LABELS = Object.freeze({
  shaken: "Shaken",
  // a unit that failed its nerve test
  nerveTest: "Nerve test",
  // 2D6 against Leadership for a unit below half strength
  dropIn: "Drop in",
  // arriving from reserves anywhere far enough from the enemy
  quickArrival: "Quick arrival",
  // arriving from reserves at the end of the opponent's movement phase
  hardToHit: "Hard to hit",
  // -1 to be hit by ranged attacks
  ignoreWounds: "Ignore wounds",
  // a roll per wound lost; on the value or better it isn't lost
  rerollStratagem: "Re-roll stratagem",
  // spends command points to re-roll one roll
  cover: "Cover"
  // the target is in cover from the attacker: one worse to hit
});
var EFFECTS = Object.freeze({
  autoHit: () => "hits automatically",
  critAutoWound: () => "critical hits wound automatically",
  critMortals: () => "critical wounds become mortal wounds equal to its Damage",
  critExtraHits: (v) => "critical hits score " + v + " extra hit" + (v === "1" ? "" : "s"),
  critWoundsVs: (v) => "critical wounds on " + (v?.on ?? "?") + "+ against " + (v?.keyword ?? "the keyword"),
  woundReroll: () => "re-roll the wound roll",
  ignoreCover: () => "the target gets no benefit of cover",
  stationaryHit: () => "+1 to hit if it remained stationary",
  chargeWound: () => "+1 to wound on a turn it charged",
  halfRangeAttacks: (v) => "+" + v + " attacks at half range",
  halfRangeDamage: (v) => "+" + v + " damage at half range",
  perFiveAttacks: (v) => "+" + v + " attack per 5 models in the target",
  hazard: () => "risks wounding the bearer",
  indirect: () => "can fire at targets it can't see",
  precision: () => "can pick out characters",
  ignoreWounds: (v) => "ignores each wound lost on a " + v + "+",
  hardToHit: () => "-1 to be hit by ranged attacks",
  deathBlast: (v) => "may explode when destroyed (" + v + ")",
  snapShot: () => "hits only on an unmodified 6; no critical hits; no hit re-rolls"
});

// js/engine/geometry.js
var EPS = 5e-3;
var clamp = (n, a, b) => Math.max(a, Math.min(b, n));
var fpOk = (fp) => fp && (fp.kind === "base" || fp.kind === "hull") && Number(fp.w) > 0 && Number(fp.l) > 0;
function sizeFieldFootprint(u, m = {}) {
  const w = Number(m.widthMm || u.widthMm), l = Number(m.lengthMm || u.lengthMm), shape = m.shape || u.shape;
  return w > 0 && l > 0 ? { kind: !shape || shape === "rectangle" ? "hull" : "base", w, l } : null;
}
function modelFootprint(u, m = {}) {
  for (const fp of [m.footprint, u.footprint]) if (fpOk(fp)) return fp;
  if (u.footprint?.unknown) return null;
  return sizeFieldFootprint(u, m);
}
function modelDims(u, m = {}) {
  const fp = modelFootprint(u, m);
  if (!fp) return { w: 1, h: 1, shape: "hexagon", unknown: true };
  return { w: fp.w / 25.4, h: fp.l / 25.4, shape: fp.kind === "hull" ? fp.polygon ? "polygon" : "rectangle" : fp.w === fp.l ? "circle" : "oval", polygon: fp.polygon };
}
function footprintsFromSheet(sheet) {
  const text = String(sheet?.base || "");
  const one = (t) => {
    let m = t.match(/(\d+(?:\.\d+)?)\s*x\s*(\d+(?:\.\d+)?)\s*mm/i);
    if (m) return { kind: "base", w: +m[1], l: +m[2] };
    m = t.match(/(\d+(?:\.\d+)?)\s*mm/i);
    return m ? { kind: "base", w: +m[1], l: +m[1] } : null;
  };
  const kinds = {};
  for (const [, who, size3] of text.matchAll(/\(\s*([A-Za-z][A-Za-z' -]*?)\s+(\d[^)]*mm)\s*\)/g)) {
    const fp = one(size3);
    if (fp) kinds[who.trim()] = fp;
  }
  const main = text.replace(/\([^)]*\)/g, "");
  const hull = /\b(model|hull)\b/i.test(main), size2 = one(main);
  const unit = hull ? size2 ? { ...size2, kind: "hull" } : null : size2;
  return { unit, kinds };
}
function applyFootprints(u, sheet) {
  if (!sheet) return false;
  const { unit, kinds } = footprintsFromSheet(sheet);
  let changed = false;
  if (!u.footprint?.set) {
    const fp = unit || { unknown: true };
    if (JSON.stringify(u.footprint) !== JSON.stringify(fp)) {
      u.footprint = fp;
      changed = true;
    }
  }
  for (const m of [...u.models || [], ...u.casualties || []]) {
    const k = Object.keys(kinds).find((who) => new RegExp("\\b" + who.replace(/[.*+?^${}()|[\]\\]/g, "\\$&") + "\\b", "i").test(String(m.kind || "")));
    if (k && !m.footprint?.set && JSON.stringify(m.footprint) !== JSON.stringify(kinds[k])) {
      m.footprint = kinds[k];
      changed = true;
    }
  }
  return changed;
}
function attachedUnits(state2, u, from) {
  return (state2?.units || []).filter((v) => v.attachedTo != null && String(v.attachedTo) === String(u.id) && v.side === u.side && (from == null || (v.locationState ?? "deployed") === from));
}
function attachedPositions(state2, root, p, from = root.locationState) {
  const a = (Number(p.angle) || 0) * Math.PI / 180, out = [];
  const halfW = (v) => Math.max(...(v.models || [{ x: 0 }]).map((m) => Math.abs(Number(m.x) || 0) + modelDims(v, m).w / 2));
  let offset = Math.min(...(root.models || [{ x: 0 }]).map((m) => (Number(m.x) || 0) - modelDims(root, m).w / 2));
  for (const v of attachedUnits(state2, root, from)) {
    const r = halfW(v);
    offset -= r + 0.2;
    out.push({ unit: v, x: p.x + offset * Math.cos(a), y: p.y + offset * Math.sin(a), angle: Number(p.angle) || 0 });
    offset -= r;
  }
  return out;
}
function modelCenter(u, m, x = u.x, y = u.y, angle = u.angle ?? 0) {
  const a = Number(angle) * Math.PI / 180;
  return { x: x + m.x * Math.cos(a) - m.y * Math.sin(a), y: y + m.x * Math.sin(a) + m.y * Math.cos(a) };
}
function recentreUnit(u) {
  const ms = u?.models || [];
  if (!ms.length || !Number.isFinite(u.x) || !Number.isFinite(u.y)) return false;
  const cs = ms.map((m) => modelCenter(u, m));
  const cx = cs.reduce((a2, c) => a2 + c.x, 0) / cs.length, cy = cs.reduce((a2, c) => a2 + c.y, 0) / cs.length;
  if (Math.hypot(cx - u.x, cy - u.y) < 0.01) return false;
  const a = -((u.angle ?? 0) * Math.PI) / 180, cos = Math.cos(a), sin = Math.sin(a);
  ms.forEach((m, i) => {
    const dx = cs[i].x - cx, dy = cs[i].y - cy;
    m.x = dx * cos - dy * sin;
    m.y = dx * sin + dy * cos;
  });
  u.x = cx;
  u.y = cy;
  return true;
}
function modelPolygon(u, m, x = u.x, y = u.y, angle = u.angle ?? 0, segments = 32) {
  const a = Number(angle) * Math.PI / 180, c = Math.cos(a), d = Math.sin(a);
  const { w, h, shape, polygon } = modelDims(u, m), hw = w / 2, hh = h / 2;
  const local = shape === "polygon" ? polygon.map(([px, py]) => [px / 25.4, py / 25.4]) : shape === "hexagon" ? Array.from({ length: 6 }, (_, i) => [hw * Math.cos(i * Math.PI / 3), hh * Math.sin(i * Math.PI / 3)]) : shape === "rectangle" ? [[-hw, -hh], [hw, -hh], [hw, hh], [-hw, hh]] : Array.from({ length: segments }, (_, i) => [hw * Math.cos(i * 2 * Math.PI / segments), hh * Math.sin(i * 2 * Math.PI / segments)]);
  const ma = (Number(m.angle) || 0) * Math.PI / 180, mc = Math.cos(ma), ms = Math.sin(ma);
  return local.map(([qx, qy]) => {
    const px = qx * mc - qy * ms, py = qx * ms + qy * mc;
    return [x + (px + m.x) * c - (py + m.y) * d, y + (px + m.x) * d + (py + m.y) * c];
  });
}
function modelPolygons(u, x = u.x, y = u.y, angle = u.angle ?? 0) {
  return (u.models || []).map((m) => modelPolygon(u, m, x, y, angle));
}
function pointSegment(p, a, b) {
  const dx = b[0] - a[0], dy = b[1] - a[1];
  const t = clamp(((p[0] - a[0]) * dx + (p[1] - a[1]) * dy) / (dx * dx + dy * dy || 1), 0, 1);
  return Math.hypot(p[0] - a[0] - t * dx, p[1] - a[1] - t * dy);
}
function insidePoly(p, poly) {
  let hit = false;
  for (let i = 0, j2 = poly.length - 1; i < poly.length; j2 = i++) {
    const a = poly[i], b = poly[j2];
    if (a[1] > p[1] !== b[1] > p[1] && p[0] < (b[0] - a[0]) * (p[1] - a[1]) / (b[1] - a[1]) + a[0]) hit = !hit;
  }
  return hit;
}
function pointPoly(p, poly) {
  return insidePoly(p, poly) ? 0 : Math.min(...poly.map((a, i) => pointSegment(p, a, poly[(i + 1) % poly.length])));
}
var cross = (p, q, r) => (q[0] - p[0]) * (r[1] - p[1]) - (q[1] - p[1]) * (r[0] - p[0]);
function segmentsIntersect(p, q, r, s) {
  const d1 = cross(p, q, r), d2 = cross(p, q, s), d3 = cross(r, s, p), d4 = cross(r, s, q);
  return d1 * d2 < 0 && d3 * d4 < 0;
}
function ringBox(poly) {
  let x0 = Infinity, y0 = Infinity, x1 = -Infinity, y1 = -Infinity;
  for (const p of poly) {
    if (p[0] < x0) x0 = p[0];
    if (p[0] > x1) x1 = p[0];
    if (p[1] < y0) y0 = p[1];
    if (p[1] > y1) y1 = p[1];
  }
  return { x0, y0, x1, y1 };
}
function vertexEdgeMin(a, b, B, best) {
  const n = b.length;
  for (let i = 0; i < a.length; i++) {
    const px = a[i][0], py = a[i][1];
    const bx = px < B.x0 ? B.x0 - px : px > B.x1 ? px - B.x1 : 0, by = py < B.y0 ? B.y0 - py : py > B.y1 ? py - B.y1 : 0;
    if (bx * bx + by * by >= best) continue;
    for (let j2 = 0; j2 < n; j2++) {
      const q = b[j2], r = b[j2 + 1 === n ? 0 : j2 + 1], dx = r[0] - q[0], dy = r[1] - q[1];
      const t = clamp(((px - q[0]) * dx + (py - q[1]) * dy) / (dx * dx + dy * dy || 1), 0, 1);
      const ex = px - q[0] - t * dx, ey = py - q[1] - t * dy, d2 = ex * ex + ey * ey;
      if (d2 < best) best = d2;
    }
  }
  return best;
}
function polyDistance(a, b) {
  const A = ringBox(a), B = ringBox(b);
  if (A.x0 > B.x1 || B.x0 > A.x1 || A.y0 > B.y1 || B.y0 > A.y1) return gapOf(a, A, b, B);
  for (let i = 0; i < a.length; i++)
    for (let j2 = 0; j2 < b.length; j2++)
      if (segmentsIntersect(a[i], a[(i + 1) % a.length], b[j2], b[(j2 + 1) % b.length])) return 0;
  if (insidePoly(a[0], b) || insidePoly(b[0], a)) return 0;
  return gapOf(a, A, b, B);
}
var gapOf = (a, A, b, B) => Math.sqrt(vertexEdgeMin(b, a, A, vertexEdgeMin(a, b, B, Infinity)));
function segmentPolyIntersects(p, q, poly) {
  if (insidePoly(p, poly) || insidePoly(q, poly)) return true;
  for (let i = 0; i < poly.length; i++) if (segmentsIntersect(p, q, poly[i], poly[(i + 1) % poly.length])) return true;
  return false;
}
function rings(geometry) {
  if (!geometry?.coordinates) return [];
  if (geometry.type === "Polygon") return [geometry.coordinates[0]];
  if (geometry.type === "MultiPolygon") return geometry.coordinates.map((p) => p[0]);
  return [];
}
function unitDistance(a, b) {
  const pa = modelPolygons(a), pb = modelPolygons(b);
  let best = Infinity;
  for (const x of pa) for (const y of pb) best = Math.min(best, polyDistance(x, y));
  return best;
}
function modelsInRange(attacker, target, range) {
  const pa = modelPolygons(attacker), pt2 = modelPolygons(target);
  const out = pa.map((poly, i) => {
    let best = Infinity, idx = -1;
    pt2.forEach((q, j2) => {
      const d = polyDistance(poly, q);
      if (d < best) {
        best = d;
        idx = j2;
      }
    });
    return { model: i, distance: round2(best), nearestTarget: idx, inRange: range == null ? void 0 : best <= range + EPS };
  });
  return { count: range == null ? void 0 : out.filter((m) => m.inRange).length, total: out.length, models: out };
}
var round2 = (n) => Math.round(n * 100) / 100;
var centresOf = (u) => (u.models || []).map((m) => {
  const c = modelCenter(u, m);
  return [round2(c.x), round2(c.y)];
});
var edgeDist = (p, poly) => Math.min(...poly.map((a, i) => pointSegment(p, a, poly[(i + 1) % poly.length])));
function terrainContext(features = [], obstacles = []) {
  const ruins = [], dense = [], light = [], solid = [], low = [];
  const ta = features.filter((f) => f.feature_type === "terrain_area");
  const logical = ta.filter((f) => (f.geometry?.physical_component ?? f.physical_component) === false);
  const seenArea = /* @__PURE__ */ new Set(), areas = [];
  for (const f of logical.length ? logical : ta) {
    const rs = rings(f.geometry), k = JSON.stringify(rs);
    if (rs.length && !seenArea.has(k)) {
      seenArea.add(k);
      areas.push(rs);
    }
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
  const uniq = (list) => {
    const seen = /* @__PURE__ */ new Set();
    return list.filter((r) => {
      const k = JSON.stringify(r);
      return !seen.has(k) && seen.add(k);
    });
  };
  const byId = /* @__PURE__ */ new Map(), pieces = [], seenPiece = /* @__PURE__ */ new Set();
  for (const f of features) {
    if (f.feature_type !== "dense" && f.feature_type !== "light" || !f.catalogue_id) continue;
    const parts = byId.get(f.feature_id) || { open: [], floors: [] };
    if (f.feature_id != null) byId.set(f.feature_id, parts);
    for (const r of rings(f.geometry)) {
      const k = JSON.stringify(r);
      if (!seenPiece.has(k)) {
        seenPiece.add(k);
        pieces.push({ id: f.feature_id ?? null, poly: r, type: f.feature_type, open: parts.open, floors: parts.floors });
      }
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
var JOIN_TOL = 0.05;
var JOIN_R = 0.25;
function cornerJoins(areas) {
  const list = [];
  areas.forEach((g, gi) => g.forEach((r) => list.push({ r, gi, b: polyBounds(r) })));
  const near2 = (b1, b2) => b1.x0 - JOIN_TOL <= b2.x1 && b2.x0 - JOIN_TOL <= b1.x1 && b1.y0 - JOIN_TOL <= b2.y1 && b2.y0 - JOIN_TOL <= b1.y1;
  const out = [];
  for (let i = 0; i < list.length; i++) for (let j2 = i + 1; j2 < list.length; j2++) {
    const A = list[i], B = list[j2];
    if (!near2(A.b, B.b)) continue;
    const contacts = [...A.r.filter((v) => edgeDist(v, B.r) < JOIN_TOL), ...B.r.filter((v) => edgeDist(v, A.r) < JOIN_TOL)];
    const clusters = [];
    for (const c of contacts) {
      const k = clusters.find((k2) => Math.hypot(k2[0][0] - c[0], k2[0][1] - c[1]) < 2 * JOIN_R);
      if (k) k.push(c);
      else clusters.push([c]);
    }
    for (const k of clusters) {
      const c = [k.reduce((s, p) => s + p[0], 0) / k.length, k.reduce((s, p) => s + p[1], 0) / k.length];
      const hull = convexHull([...k, ...boundaryNear(A.r, c, JOIN_R), ...boundaryNear(B.r, c, JOIN_R)]);
      if (hull.length >= 3 && Math.abs(polyArea(hull)) > 1e-6) out.push({ ring: hull, groups: [A.gi, B.gi] });
    }
  }
  return out;
}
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
function convexHull(points) {
  const ps = [...points].sort((p, q) => p[0] - q[0] || p[1] - q[1]);
  if (ps.length < 3) return ps;
  const half = (list) => {
    const h = [];
    for (const p of list) {
      while (h.length >= 2 && cross(h[h.length - 2], h[h.length - 1], p) <= 0) h.pop();
      h.push(p);
    }
    h.pop();
    return h;
  };
  return [...half(ps), ...half(ps.reverse())];
}
var polyArea = (ring) => ring.reduce((s, p, i) => {
  const q = ring[(i + 1) % ring.length];
  return s + p[0] * q[1] - q[0] * p[1];
}, 0) / 2;
function polyBounds(poly) {
  let x0 = Infinity, y0 = Infinity, x1 = -Infinity, y1 = -Infinity;
  for (const [x, y] of poly) {
    x0 = Math.min(x0, x);
    y0 = Math.min(y0, y);
    x1 = Math.max(x1, x);
    y1 = Math.max(y1, y);
  }
  return { x0, y0, x1, y1 };
}
var boxOverlap = (b, p, q) => !(Math.max(p[0], q[0]) < b.x0 || Math.min(p[0], q[0]) > b.x1 || Math.max(p[1], q[1]) < b.y0 || Math.min(p[1], q[1]) > b.y1);
function bboxHit(b, p, q) {
  if (!boxOverlap(b, p, q)) return false;
  const dx = q[0] - p[0], dy = q[1] - p[1], e = 1e-9;
  let t0 = 0, t1 = 1;
  for (const [pp, qq] of [[-dx, p[0] - b.x0 + e], [dx, b.x1 - p[0] + e], [-dy, p[1] - b.y0 + e], [dy, b.y1 - p[1] + e]]) {
    if (pp === 0) {
      if (qq < 0) return false;
      continue;
    }
    const r = qq / pp;
    if (pp < 0) {
      if (r > t1) return false;
      if (r > t0) t0 = r;
    } else {
      if (r < t0) return false;
      if (r < t1) t1 = r;
    }
  }
  return true;
}
var areaList = (ctx) => ctx._areas ??= (ctx.areas || ctx.ruins.map((r) => [r])).map((pieces) => {
  const bs = pieces.map(polyBounds);
  return { pieces, bs, b: { x0: Math.min(...bs.map((b) => b.x0)), y0: Math.min(...bs.map((b) => b.y0)), x1: Math.max(...bs.map((b) => b.x1)), y1: Math.max(...bs.map((b) => b.y1)) } };
});
var areaRuns = (a, p, q) => a.pieces.flatMap((poly, i) => bboxHit(a.bs[i], p, q) ? insideRuns(p, q, poly) : []);
var joinList = (ctx) => ctx._joins ??= (ctx.joins || []).map((j2) => ({ ...j2, b: polyBounds(j2.ring) }));
function joinCrossings(ctx, p, q) {
  const areas = areaList(ctx), out = [];
  for (const j2 of joinList(ctx)) {
    if (!bboxHit(j2.b, p, q)) continue;
    const through = insideRuns(p, q, j2.ring).filter(([t0, t1]) => t0 > 1e-6 && t1 < 1 - 1e-6);
    if (!through.length) continue;
    const own = [...new Set(j2.groups)].flatMap((g) => bboxHit(areas[g].b, p, q) ? areaRuns(areas[g], p, q) : []);
    out.push({ entered: through[0][0], through, own });
  }
  return out;
}
var solidList = (ctx) => ctx._solids ??= ctx.solid.map((poly) => ({ poly, b: polyBounds(poly) }));
var pieceList = (ctx) => ctx._pieces ??= (ctx.pieces || []).map((pc) => ({ ...pc, b: polyBounds(pc.poly) }));
function wallRuns(pc, p, q) {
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
function insideRuns(p, q, poly) {
  const ts = [0, ...crossings(p, q, poly), 1].sort((x, y) => x - y), runs = [];
  for (let i = 0; i < ts.length - 1; i++) {
    const t0 = ts[i], t1 = ts[i + 1];
    if (t1 - t0 < 1e-6) continue;
    const m = (t0 + t1) / 2;
    if (insidePoly([p[0] + (q[0] - p[0]) * m, p[1] + (q[1] - p[1]) * m], poly)) {
      if (runs.length && Math.abs(runs[runs.length - 1][1] - t0) < 1e-6) runs[runs.length - 1][1] = t1;
      else runs.push([t0, t1]);
    }
  }
  return runs;
}
function sightBlocked(ctx, p, q) {
  for (const s of solidList(ctx)) if (bboxHit(s.b, p, q) && segmentPolyIntersects(p, q, s.poly)) return "solid";
  for (const pc of pieceList(ctx)) if (pc.type === "dense" && bboxHit(pc.b, p, q) && wallRuns(pc, p, q).length) return "dense";
  for (const a of areaList(ctx)) {
    if (!bboxHit(a.b, p, q)) continue;
    const runs = areaRuns(a, p, q);
    if (runs.length && !runs.some(([t0]) => t0 <= 1e-4) && !runs.some(([, t1]) => t1 >= 1 - 1e-4)) return "terrain";
  }
  for (const j2 of joinCrossings(ctx, p, q)) if (!j2.own.some(([t0, t1]) => t0 <= 1e-4 || t1 >= 1 - 1e-4)) return "terrain";
  return null;
}
function outlinePoints(poly, step = 0.35) {
  const out = [];
  for (let i = 0; i < poly.length; i++) {
    const a = poly[i], b = poly[(i + 1) % poly.length], n = Math.max(1, Math.ceil(Math.hypot(b[0] - a[0], b[1] - a[1]) / step));
    for (let k = 0; k < n; k++) out.push([a[0] + (b[0] - a[0]) * k / n, a[1] + (b[1] - a[1]) * k / n]);
  }
  return out;
}
function modelSight(ctx, a, b) {
  const ap = outlinePoints(a), bp = outlinePoints(b), pairs = [];
  for (const p of ap) for (const q of bp) pairs.push([p, q, (p[0] - q[0]) ** 2 + (p[1] - q[1]) ** 2]);
  pairs.sort((x, y) => x[2] - y[2]);
  const blockers = /* @__PURE__ */ new Set();
  for (const [p, q] of pairs) {
    const why = sightBlocked(ctx, p, q);
    if (!why) return { visible: true, line: [p, q] };
    blockers.add(why);
  }
  return { visible: false, line: null, blockers: [...blockers] };
}
function modelObscured(ctx, a, b) {
  const all = pieceList(ctx);
  if (!all.length) return false;
  const bp = outlinePoints(b, 0.6);
  for (const p of outlinePoints(a, 0.6)) {
    const others = all.filter((pc) => !insidePoly(p, pc.poly));
    if (bp.every((q) => !others.some((pc) => bboxHit(pc.b, p, q) && segmentPolyIntersects(p, q, pc.poly)))) return false;
  }
  return true;
}
var modelInCover = (ctx, poly) => [...ctx.light, ...ctx.ruins].some((r) => polyDistance(poly, r) < EPS);
function onPiece(pc, poly) {
  const onFloor = (p) => pc.floors.some((f) => pointPoly(p, f) < EPS);
  if (outlinePoints(poly, 0.2).some((p) => insidePoly(p, pc.poly) && edgeDist(p, pc.poly) > EPS && !onFloor(p))) return true;
  return outlinePoints(pc.poly, 0.2).some((p) => insidePoly(p, poly) && edgeDist(p, poly) > EPS && !onFloor(p));
}
function footprintTerrain(ctx, poly) {
  const out = [], b = polyBounds(poly), off = (q) => q.x1 < b.x0 || q.x0 > b.x1 || q.y1 < b.y0 || q.y0 > b.y1;
  for (const kind of ["solid", "low"]) if ((ctx[kind] || []).some((r) => !off(polyBounds(r)) && polyDistance(poly, r) < EPS)) out.push(kind);
  if (pieceList(ctx).some((pc) => !off(pc.b) && onPiece(pc, poly))) out.push("piece");
  return out;
}
var TERRAIN_WORD = { solid: "solid terrain", low: "low terrain", piece: "a terrain piece" };
function endTerrainIssues(ctx, u, x, y, angle = u.angle ?? 0, verb = "would end on") {
  const issues = [];
  for (const poly of modelPolygons(u, x, y, angle)) for (const k of footprintTerrain(ctx, poly)) issues.push("Model " + verb + " " + TERRAIN_WORD[k]);
  return [...new Set(issues)];
}

// js/engine/vocabulary.js
var VOCAB = null;
var KW = [];
var PHRASES = { events: {}, conditions: {}, affects: {} };
function setVocabulary(v) {
  VOCAB = v && typeof v === "object" ? v : null;
  KW = Object.entries(VOCAB?.keywords || {}).map(([name, x]) => ({ name: name.toUpperCase(), effect: x.effect, value: x.value || null })).filter((x) => EFFECTS[x.effect]).sort((a, b) => b.name.length - a.name.length);
  PHRASES = { events: {}, conditions: {}, affects: {} };
  for (const g of Object.keys(PHRASES)) for (const [tag, src] of Object.entries(VOCAB?.phrases?.[g] || {})) {
    try {
      PHRASES[g][tag] = new RegExp(src, "i");
    } catch {
    }
  }
}
var label = (id) => VOCAB?.labels?.[id] || LABELS[id] || id;
var titleCase = (s) => s.toLowerCase().replace(/(^|[\s-])([a-z])/g, (_m, a, b) => a + b.toUpperCase());
var squash = (t) => String(t ?? "").toLowerCase().replace(/[^a-z0-9]+/g, "");
var ARRIVAL = { dropIn: "drop in", quickArrival: "quick arrival" };
function canonicalArrival(action) {
  const k = squash(action);
  for (const [id, canon] of Object.entries(ARRIVAL)) if ([canon, LABELS[id], VOCAB?.labels?.[id]].some((x) => x && squash(x) === k)) return canon;
  return action;
}
var TAG_NAME = {
  nerve_test: ["label", "nerveTest"],
  shaken: ["label", "shaken"],
  ignore_wounds: ["label", "ignoreWounds"],
  crit_extra_hits: ["effect", "critExtraHits"],
  crit_auto_wound: ["effect", "critAutoWound"],
  crit_mortals: ["effect", "critMortals"],
  ignore_cover: ["effect", "ignoreCover"]
};
var tagSlug = (t) => String(t).toLowerCase().replace(/[^a-z0-9]+/g, "_").replace(/^_|_$/g, "");
function tagDisplay(tag) {
  const n = TAG_NAME[tag];
  if (!n) return tag;
  const name = n[0] === "label" ? VOCAB?.labels?.[n[1]] : KW.find((x) => x.effect === n[1])?.name;
  return name ? tagSlug(name) : tag;
}
function canonicalTag(tag) {
  const k = squash(tag);
  for (const t of Object.keys(TAG_NAME)) if (squash(t) === k || squash(tagDisplay(t)) === k) return t;
  return tag;
}
function effectName(effect, value) {
  const k = KW.find((x) => x.effect === effect);
  if (!k) return EFFECTS[effect] ? EFFECTS[effect](value) : effect;
  if (k.value === "kw x+") return titleCase(k.name) + titleCase(String(value?.keyword ?? "")) + " " + (value?.on ?? "?") + "+";
  return titleCase(k.name) + (k.value && value != null && value !== true ? " " + value + (k.value === "x+" ? "+" : "") : "");
}
function keywordEffect(text) {
  const k = String(text || "").trim().toUpperCase();
  for (const x of KW) {
    if (x.value === "kw x+") {
      if (!k.startsWith(x.name)) continue;
      const m = k.slice(x.name.length).match(/^(.+?)\s+(\d)\+$/);
      if (m) return { effect: x.effect, value: { keyword: m[1].trim(), on: Number(m[2]) } };
      continue;
    }
    if (k === x.name) return { effect: x.effect, value: x.value ? x.value === "x+" ? null : "1" : true };
    if (x.value && k.startsWith(x.name + " ")) {
      const v = k.slice(x.name.length).trim();
      return { effect: x.effect, value: x.value === "x+" ? Number(v.replace(/\+$/, "")) || null : v };
    }
  }
  return null;
}

// js/engine/datasheets.js
var catalog = [];
function useDatasheets(list) {
  catalog = Array.isArray(list) ? list : [];
}
var sheetOf = (u) => matchDatasheet(u, catalog);
var statNum = (v) => {
  const n = parseFloat(String(v ?? "").replace(/[^0-9.\-]/g, ""));
  return Number.isFinite(n) ? n : null;
};
function modelProfile(sheet, m) {
  const ps = sheet?.profiles || [];
  if (!ps.length) return null;
  const k = m?.kind;
  return k && (ps.find((p) => normName(p.name) === normName(k)) || ps.find((p) => looseName(p.name) === looseName(k))) || ps[0];
}
var maxWounds = (u, m, sheet = sheetOf(u)) => statNum(u?.override?.W) ?? statNum(modelProfile(sheet, m)?.W) ?? statNum(u?.wounds);
function upgradeUnit(u) {
  u.locationState ??= "deployed";
  u.models ??= [];
  u.casualties ??= [];
  u.effects ??= [];
  if (u.wounds === void 0) u.wounds = null;
  for (const m of u.models) if (m.wounds == null && maxWounds(u, m)) m.wounds = maxWounds(u, m);
  u.nextMid = Math.max(Number(u.nextMid) || 0, ...[...u.models, ...u.casualties].map((m) => Number(m.mid) || 0));
  for (const m of u.models) if (!(Number(m.mid) > 0)) m.mid = ++u.nextMid;
  return u;
}
function modelLabel(u, m) {
  const gear = (m.gear || []).map((g) => typeof g === "string" ? g : (g.count > 1 ? g.count + "\xD7 " : "") + g.name).filter(Boolean);
  return "#" + m.mid + " " + (m.kind || u.name + " model") + (gear.length ? " (" + gear.join(", ") + ")" : "");
}
var vpTotal = (sc) => Number(sc.primary || 0) + Number(sc.secondary || 0) + (sc.painted ? 10 : 0);
function findUnit(state2, ref) {
  const units = state2.units || [];
  return units.find((u) => String(u.id) === String(ref)) || units.find((u) => String(u.name || "").toLowerCase() === String(ref ?? "").toLowerCase());
}
function attachedGroup(state2, u) {
  const root = rootOf(state2, u);
  return state2.units.filter((v) => rootOf(state2, v) === root && v.locationState === u.locationState);
}
function unitMembers(state2, u) {
  const all = attachedGroup(state2, u), root = rootOf(state2, u);
  return [...all.filter((v) => String(v.id) === root), ...all.filter((v) => String(v.id) !== root)];
}
function isLeading(state2, u) {
  if (u?.attachedTo == null) return false;
  const b = state2.units.find((v) => String(v.id) === String(u.attachedTo));
  return !!b && b.locationState !== "destroyed" && b.locationState === u.locationState;
}
function rootOf(state2, u) {
  let cur = u;
  const seen = /* @__PURE__ */ new Set();
  while (cur.attachedTo != null && !seen.has(String(cur.id))) {
    seen.add(String(cur.id));
    const p = state2.units.find((v) => String(v.id) === String(cur.attachedTo));
    if (!p) break;
    cur = p;
  }
  return String(cur.id);
}
var datasheetAlias = (n) => {
  for (const [k, v] of Object.entries(VOCAB?.aliases || {})) if (datasheetKey(k) === n) return datasheetKey(v);
  return n;
};
var datasheetKey = (n) => String(n || "").replace(/^(left|right|center|centre)\s+/i, "").replace(/\s*(—.*|×\s*\d+|x\s*\d+|\d+)$/i, "").replace(/^\d+\s+/, "").trim().toLowerCase();
function matchDatasheet(u, sheets) {
  if (!sheets?.length || !u) return null;
  if (u.datasheet) {
    const s = sheets.find((x) => x.slug === u.datasheet || x.name === u.datasheet);
    if (s) return s;
  }
  let n = datasheetAlias(datasheetKey(u.name));
  const plain = (x) => x.toLowerCase().replace(/[’']/g, "");
  return sheets.find((s) => s.name.toLowerCase() === n) || sheets.find((s) => plain(s.name) === plain(n)) || sheets.find((s) => n.length > 3 && s.name.toLowerCase().startsWith(n)) || null;
}
function applyDatasheet(u, s) {
  if (!s) return false;
  let changed = false;
  if (!u.datasheet) {
    u.datasheet = s.slug;
    changed = true;
  }
  const p = s.profiles?.[0];
  if (p && u.wounds == null && Number(p.W)) {
    u.wounds = Number(p.W);
    (u.models || []).forEach((m) => {
      if (m.wounds == null) m.wounds = u.wounds;
    });
    changed = true;
  }
  if (p && u.oc == null && p.OC != null && p.OC !== "-" && !isNaN(Number(p.OC))) {
    u.oc = Number(p.OC);
    changed = true;
  }
  if (!u.keywords?.length && s.keywords?.length) {
    u.keywords = s.keywords;
    changed = true;
  }
  if (!u.woundsFromSheet && (s.profiles || []).some((p2) => statNum(p2.W))) {
    for (const m of u.models || []) {
      const W = maxWounds(u, m, s);
      if (W && (m.wounds == null || Number(m.wounds) === Number(u.wounds))) m.wounds = W;
    }
    u.woundsFromSheet = true;
    changed = true;
  }
  if (applyFootprints(u, s)) changed = true;
  return changed;
}
var normName = (s) => String(s || "").toLowerCase().replace(/[’‘`´]/g, "'").replace(/[–—]/g, "-").replace(/\s+/g, " ").trim();
var looseName = (s) => normName(s).replace(/[^a-z0-9]/g, "").replace(/s$/, "");
var profileBase = (p) => p.replace(/\s+(-|–|\().*$/, "");
function itemNames(item, profileName) {
  const n = normName(item), p = normName(profileName);
  return p === n || p.startsWith(n + " -") || p.startsWith(n + " (") || looseName(item) === looseName(profileBase(p));
}
function profilesFor(sheet, item) {
  return [...sheet?.ranged || [], ...sheet?.melee || []].filter((w) => itemNames(item, w.name));
}
function modelCarries(m, profileName) {
  if (!Array.isArray(m?.gear)) return true;
  return m.gear.some((g) => itemNames(g, profileName));
}
function unmatchedGear(u, sheet) {
  if (!sheet) return [];
  const items = [...new Set((u?.models || []).flatMap((m) => m.gear || []))];
  return items.filter((g) => !profilesFor(sheet, g).length);
}
function equippedProfiles(sheet, u, kind = "ranged") {
  const list = sheet?.[kind] || [];
  if (!(u?.models || []).some((m) => Array.isArray(m.gear))) return list;
  return list.filter((w) => u.models.some((m) => modelCarries(m, w.name)));
}
var detachmentList = (d) => (Array.isArray(d) ? d : String(d || "").split(/\s*,\s*/)).map((x) => x.trim()).filter(Boolean);

// js/engine/actions.js
var isPhaseAdvance = (c) => (c?.type ?? c?.op) === "phase" && !c.visit && !c.return && (c.to === "next" || !c.to && !c.phase && c.round == null);
var AGENT_ACTIONS = [
  "move",
  "pile_in",
  "consolidate",
  "advance",
  "advance_reroll",
  "charge",
  "location",
  "deploy",
  "damage",
  "attack",
  "fix_unit",
  "remove_slain",
  "remove_models",
  "destroy",
  "restore",
  "effect",
  "score",
  "cp",
  "phase",
  "stratagem",
  "secondary",
  "set"
];
var ACTION_TYPES = [
  "move",
  "pile_in",
  "consolidate",
  "advance",
  "advance_reroll",
  "advance_cancel",
  "charge",
  "location",
  "deploy",
  "damage",
  "remove_slain",
  "remove_models",
  "destroy",
  "restore",
  "effect",
  "score",
  "cp",
  "phase",
  "stratagem",
  "secondary",
  "set",
  "revive_model",
  "unit_edit",
  "nerve_test",
  "player_setup",
  "attack",
  "dice",
  "declare",
  "start_deployment",
  "finish_deployment",
  "roster_import",
  "terrain",
  "layout",
  "datasheet_fix",
  "move_start",
  "move_type",
  "move_reset",
  "fix_unit",
  "muster_map",
  "muster_done",
  "muster_clear_army"
];
var MUSTER_OVER = "Muster is over: armies and the map are fixed for this game";
var musterDispositions = (state2) => JSON.stringify(SIDES.map((s) => playerSetup(state2, s).disposition ?? null));
var MUSTER_FIRST = "Finish Muster first: both armies and the map are needed before deployment";
var typeOf = (a) => a?.type ?? a?.op;
function validateAction(a) {
  if (!a || typeof a !== "object" || Array.isArray(a)) return "an action is an object";
  const t = typeOf(a);
  if (!ACTION_TYPES.includes(t)) return "unknown action " + t;
  return null;
}
var startJournal = (state2) => ({ ...state2, journal: [] });
function applyAll(input, actions, world = {}, opts = {}) {
  const state2 = structuredClone(input);
  const logBefore = (state2.log || []).length;
  const warnings = [], applied = [];
  const m = world.map || null, ctx = world.terrain || terrainContext(m?.features || []);
  const touched = /* @__PURE__ */ new Set();
  const setUpWarnings = /* @__PURE__ */ new Map();
  const unitOf = (ref, fail) => findUnit(state2, ref) || fail("Unit not found: " + ref);
  const modelCorners = (u, c, fail) => {
    const per = Array.isArray(c.model_routes), unit = Array.isArray(c.route);
    if (!per && !unit) return null;
    const o = u.origin, oa = o.angle ?? 0, num2 = (v) => Number.isFinite(Number(v)) && v !== null && v !== "";
    const bad = (l) => !Array.isArray(l) || l.some((p) => !Array.isArray(p) || p.length < 2 || p.length > 3 || !num2(p[0]) || !num2(p[1]) || p.length === 3 && !num2(p[2]));
    if (per ? c.model_routes.some((l) => l != null && bad(l)) : bad(c.route)) fail((per ? "model_routes" : "route") + " is a list of [x, y] or [x, y, angle] points");
    const facing = (p) => p.length === 3 ? Number(p[2]) : oa;
    const corners = u.models.map((mm, i) => {
      const from = o.models[i];
      const turned = (p) => {
        const t = (facing(p) - oa) * Math.PI / 180, dx = from.x - o.x, dy = from.y - o.y;
        return [Number(p[0]) + dx * Math.cos(t) - dy * Math.sin(t), Number(p[1]) + dx * Math.sin(t) + dy * Math.cos(t), ...p.slice(2)];
      };
      const mine = per ? c.model_routes[i] || [] : c.route.map(turned);
      return mine.map((p) => [Number(p[0]), Number(p[1]), facing(p)]);
    });
    return corners.some((l) => l.length) ? corners : null;
  };
  const overlap = (a, b) => modelPolygons(a).some((pa) => modelPolygons(b).some((pb) => polyDistance(pa, pb) < EPS));
  const memberPairs = /* @__PURE__ */ new Map();
  const overlapWarnings = (u) => {
    const mine = new Set(unitMembers(state2, u).map((v) => String(v.id)));
    for (const v of state2.units) {
      if (v.id === u.id || !isOnTable(v)) continue;
      if (mine.has(String(v.id))) {
        const key = [String(u.id), String(v.id)].sort().join("|");
        if (!memberPairs.has(key)) memberPairs.set(key, [u.id, v.id]);
      } else if (overlap(u, v)) warnings.push(u.name + " overlaps " + v.name);
    }
  };
  const relocate = (u, c, op, fail) => {
    if (u.locationState !== "deployed") fail("unit is off-board; use location");
    if (!Number.isFinite(c.x) || !Number.isFinite(c.y)) fail("x and y required");
    if (!u.origin || u.origin.models?.length !== u.models.length) resetOrigin(u);
    const angle = c.rotation ?? u.angle ?? 0;
    const deploying = op === "move" && deploymentStatus(state2).active;
    if (deploying) for (const t of terrainMoveIssues(ctx, u, c.x, c.y, angle)) warnings.push(u.name + ": " + t);
    u.x = c.x;
    u.y = c.y;
    u.angle = angle;
    if (Array.isArray(c.models)) {
      if (c.models.length !== u.models.length) fail("models length mismatch");
      u.models.forEach((mm, k) => {
        if (Number.isFinite(c.models[k].x)) mm.x = c.models[k].x;
        if (Number.isFinite(c.models[k].y)) mm.y = c.models[k].y;
      });
    }
    let used = 0, allow = allowance(u);
    if (deploying) {
      const role = sideRole(state2.setup, u.side), zone = m && role ? deploymentZone(m.features, role) : null;
      for (const t of deploymentIssues(state2, u, zone, { coherent: false })) warnings.push(u.name + ": " + t);
      resetOrigin(u);
    } else {
      const rules = world.rules?.(u) ?? [], { lifted } = moveLifts(rules, moveType(state2, u), u.moveTicks);
      const corners = modelCorners(u, c, fail);
      if (!(Array.isArray(u.routes) && u.routes.length === u.models.length)) delete u.routes;
      extendRoutes(u, corners || []);
      if (!corners) u.routes = u.routes.map((r, i) => tidyPath(state2, u, i, r, ctx, lifted));
      const chk = moveCheck(state2, u, ctx, { rules });
      u.moveCost = chk.cost;
      u.moveCostAt = centresOf(u);
      used = chk.cost;
      allow = chk.allowance;
      for (const t of issueLines({ issues: chk.issues.filter((is) => is.check !== "allowance") })) warnings.push(u.name + ": " + t);
      if (allow != null && used > allow + 1e-6) {
        const t = u.name + " moves over by " + round2(used - allow) + "\u2033 (Move " + round2(allow) + "\u2033, used " + round2(used) + "\u2033)";
        if (opts.allow_overrun) warnings.push(t);
        else fail(t);
      }
    }
    if (u.vehicle) u.trail = [[u.origin.x, u.origin.y], [u.x, u.y]];
    const W = Number(state2.board.width), H = Number(state2.board.height);
    if (modelPolygons(u).flat().some(([x, y]) => x < 0 || x > W || y < 0 || y > H)) fail("model off the battlefield");
    overlapWarnings(u);
    touched.add(rootOf(state2, u));
    applied.push({ op, unit: u.name, moved: round2(used), allowance: allow == null ? "no limit" : round2(allow) });
  };
  const checkPlaced = (v, fail) => {
    const W = Number(state2.board.width), H = Number(state2.board.height);
    if (modelPolygons(v).flat().some(([x, y]) => x < 0 || x > W || y < 0 || y > H)) fail("model off the battlefield");
    const how = canonicalArrival(v.arrivalMethod), deploying = deploymentStatus(state2).active;
    if (!deploying && settingUp(state2, v)) {
      const at3 = { x: v.x, y: v.y, angle: v.angle ?? 0 };
      if (how === "deploy") {
        const role = sideRole(state2.setup, v.side), zone = m && role ? deploymentZone(m.features, role) : null;
        const ww = whollyWithin(v, zone, at3.x, at3.y, at3.angle);
        if (ww === false) warnings.push(v.name + " is not wholly within the " + role + " deployment zone");
        if (ww === null) warnings.push("Deployment zone unavailable; verify manually");
        const e = placementError(state2, v, at3, { action: "deploy", enemy: -1 });
        if (e) warnings.push(v.name + ": " + e);
      } else if (["disembark", "drop in", "quick arrival", "deploy reserves"].includes(how)) {
        const rule = { action: how, disembark: RULESET.disembark, enemy: RULESET.reserves.enemyDistance, edge: RULESET.reserves.edgeBand, engage: ENGAGEMENT_RANGE };
        const e = placementError(state2, { ...v, transportId: v.arrival?.from ?? v.transportId }, at3, rule);
        if (e) warnings.push(v.name + ": " + e);
      } else fail(v.name + " is being set up, but not by a known arrival: it can't be rearranged");
      for (const t of terrainMoveIssues(ctx, { ...v, keywords: ["INFANTRY"] }, at3.x, at3.y, at3.angle)) if (t.includes("end")) warnings.push(v.name + ": " + t);
      return;
    }
    if (deploying) {
      const role = sideRole(state2.setup, v.side), zone = m && role ? deploymentZone(m.features, role) : null;
      for (const t of deploymentIssues(state2, v, zone, { coherent: false })) warnings.push(v.name + ": " + t);
    } else if (awayFromStart(v)) {
      const chk = moveCheck(state2, v, ctx, { rules: world.rules?.(v) ?? [] });
      for (const t of issueLines({ issues: chk.issues.filter((is) => is.check !== "allowance") })) warnings.push(v.name + ": " + t);
      if (chk.allowance != null && chk.cost > chk.allowance + 1e-6) {
        const t = v.name + " moves over by " + round2(chk.cost - chk.allowance) + "\u2033 (Move " + round2(chk.allowance) + "\u2033, used " + round2(chk.cost) + "\u2033)";
        if (opts.allow_overrun) warnings.push(t);
        else fail(t);
      }
    }
    overlapWarnings(v);
  };
  const mates = (u) => unitMembers(state2, u).filter((v) => v.id !== u.id && v.locationState === "deployed");
  const together = (u, from, c, op, fail) => {
    const dx = u.x - from.x, dy = u.y - from.y;
    if (c.alone || !dx && !dy) return;
    let unitCorners = null;
    if (Array.isArray(c.route)) unitCorners = c.route;
    else if (Array.isArray(c.model_routes) && Array.isArray(c.model_routes[0]) && c.model_routes[0].length) {
      const o0 = u.origin?.models?.[0];
      unitCorners = c.model_routes[0].map((p) => [Number(p[0]) - (o0 ? o0.x - u.origin.x : 0), Number(p[1]) - (o0 ? o0.y - u.origin.y : 0)]);
    }
    for (const v of unitMembers(state2, u)) if (v.id !== u.id && v.locationState === "deployed") {
      if (!v.origin || v.origin.models?.length !== v.models.length) resetOrigin(v);
      const route = unitCorners && u.origin ? unitCorners.map((p) => [Number(p[0]) + v.origin.x - u.origin.x, Number(p[1]) + v.origin.y - u.origin.y]) : void 0;
      relocate(v, { x: v.x + dx, y: v.y + dy, rotation: v.angle ?? 0, route }, op, fail);
    }
  };
  if (!Array.isArray(state2.journal)) state2.journal = [];
  const at2 = opts.at ?? (/* @__PURE__ */ new Date()).toISOString();
  for (const [i, c0] of actions.entries()) {
    const op = typeOf(c0), c = { ...c0, op };
    const { op: _op, by: actionBy, ...rest } = c0 || {};
    state2.journal.push({ action: { type: op, ...rest, type: op }, by: actionBy ?? opts.by ?? "player", at: at2 });
    const where = "#" + (i + 1) + " " + op + (c.unit != null ? " " + c.unit : "");
    const fail = (t) => {
      throw Error(where + ": " + t);
    };
    const bad = validateAction(c0);
    if (bad) fail(bad);
    const u = c.unit != null ? unitOf(c.unit, fail) : null;
    const dispositions = musterActive(state2) ? musterDispositions(state2) : null;
    switch (op) {
      case "move": {
        if (!u) fail("unit required");
        const from = { x: u.x, y: u.y };
        relocate(u, c, "move", fail);
        together(u, from, c, "move", fail);
        break;
      }
      case "pile_in":
      case "consolidate": {
        if (!u) fail("unit required");
        if (u.locationState !== "deployed") fail("unit is off-board");
        startPileIn(state2, u, op);
        for (const v of mates(u)) {
          resetOrigin(v, op);
          v.bonus = PILE_IN - Number(v.move || 0);
        }
        if (c.x != null || c.y != null || c.rotation != null || Array.isArray(c.models)) {
          const from = { x: u.x, y: u.y };
          relocate(u, { ...c, x: c.x ?? u.x, y: c.y ?? u.y }, op, fail);
          together(u, from, c, op, fail);
        } else applied.push({ op, unit: u.name, allowance: allowance(u) });
        break;
      }
      case "move_type": {
        if (!u) fail("unit required");
        if (!MOVE_KINDS.includes(c.kind)) fail("kind must be one of " + MOVE_KINDS.join(", "));
        for (const v of [u, ...mates(u)]) v.moveKind = c.kind;
        applied.push({ op: "move_type", unit: u.name, kind: c.kind });
        break;
      }
      case "move_reset": {
        if (!u) fail("unit required");
        if (!u.origin || u.origin.models?.length !== u.models.length) fail("no move to undo");
        const back = (v, only) => {
          const o = v.origin, oa = o.angle ?? 0, ca = Math.cos(oa * Math.PI / 180), sa = Math.sin(oa * Math.PI / 180);
          const put = (m2, i2) => {
            const w = o.models[i2], dx = w.x - o.x, dy = w.y - o.y;
            m2.x = dx * ca + dy * sa;
            m2.y = -dx * sa + dy * ca;
            if (w.angle != null) m2.angle = w.angle;
          };
          if (only == null) {
            v.x = o.x;
            v.y = o.y;
            v.angle = oa;
            v.models.forEach(put);
            delete v.routes;
            delete v.moveCost;
            delete v.moveCostAt;
          } else {
            const w = o.models[only], a = (v.angle ?? 0) * Math.PI / 180, dx = w.x - v.x, dy = w.y - v.y, m2 = v.models[only];
            m2.x = dx * Math.cos(a) + dy * Math.sin(a);
            m2.y = -dx * Math.sin(a) + dy * Math.cos(a);
            if (w.angle != null) m2.angle = ((w.angle + oa - (v.angle ?? 0)) % 360 + 360) % 360;
            const routes = routesOf(v).map((r) => r.map((p) => [...p]));
            routes[only] = [[w.x, w.y, oa]];
            v.routes = routes;
            const { lifted } = moveLifts(world.rules?.(v) ?? [], moveType(state2, v), v.moveTicks);
            tidyRoutes(state2, v, ctx, lifted);
          }
        };
        if (c.model != null) {
          const mi = Number(c.model);
          if (!Number.isInteger(mi) || mi < 0 || mi >= u.models.length) fail("model out of range");
          back(u, mi);
        } else {
          back(u);
          for (const v of mates(u)) if (v.origin?.models?.length === v.models.length) back(v);
        }
        applied.push({ op: "move_reset", unit: u.name, ...c.model != null ? { model: Number(c.model) } : {} });
        break;
      }
      case "fix_unit": {
        if (!u) fail("unit required");
        if (!Array.isArray(c.positions) || !c.positions.length) fail("positions required");
        const group = new Set(unitMembers(state2, u).map((v) => String(v.id)));
        if (c.positions.some((p) => !group.has(String(p?.unit)))) fail("positions name a unit outside " + u.name + "'s unit");
        let moved;
        try {
          moved = placeModels(state2, c.positions, ctx, { rulesOf: (v) => world.rules?.(v) ?? [] });
        } catch (e) {
          fail(e.message);
        }
        if (!moved.length) {
          state2.journal.pop();
          applied.push({ op, unit: u.name, models: 0, unchanged: true });
          break;
        }
        for (const v of moved) {
          for (const t of setUpWarnings.get(String(v.id)) ?? []) {
            const k = warnings.indexOf(t);
            if (k >= 0) warnings.splice(k, 1);
          }
          setUpWarnings.delete(String(v.id));
          checkPlaced(v, fail);
          touched.add(rootOf(state2, v));
        }
        applied.push({ op, unit: u.name, models: c.positions.length });
        break;
      }
      case "move_start": {
        if (!u) fail("unit required");
        if (!MOVE_MODES.includes(c.mode)) fail("mode must be one of " + MOVE_MODES.join(", "));
        if (u.locationState !== "deployed") fail("unit is off-board");
        if (c.allowance != null && !(Number(c.allowance) >= 0)) fail("allowance must be a number of inches");
        recordMoves(state2);
        for (const v of [u, ...mates(u)]) {
          resetOrigin(v, c.mode);
          v.extraMove = true;
          delete v.visitSpent;
          v.bonus = Number(c.allowance ?? v.move ?? 0) - Number(v.move || 0);
        }
        applied.push({ op: "move_start", unit: u.name, mode: c.mode, allowance: allowance(u) });
        break;
      }
      case "advance":
        if (!u) fail("unit required");
        if (!(c.roll >= 1 && c.roll <= 6)) fail("roll 1-6 required");
        rollAdvance(state2, u, c.roll, c.rolledBy);
        for (const v of mates(u)) {
          v.bonus = Number(c.roll);
          if (!hasEffect(v, "Advanced")) addEffect(state2, v, { label: "Advanced", expires: "end_of_turn" });
        }
        applied.push({ op: "advance", unit: u.name, roll: Number(c.roll), ...c.rolledBy ? { rolledBy: c.rolledBy } : {}, allowance: allowance(u) });
        break;
      case "advance_reroll": {
        if (!u) fail("unit required");
        if (!(c.roll >= 1 && c.roll <= 6)) fail("roll 1-6 required");
        if (!c.via) fail("via required: a rule's name, or stratagem");
        rerollAdvance(state2, u, c.roll, String(c.via), c.rolledBy);
        for (const v of mates(u)) {
          v.bonus = Number(c.roll);
          v.advanceRerolled = true;
        }
        applied.push({ op, unit: u.name, via: String(c.via), roll: Number(c.roll), ...c.rolledBy ? { rolledBy: c.rolledBy } : {}, allowance: allowance(u) });
        break;
      }
      case "advance_cancel": {
        if (!u) fail("unit required");
        cancelAdvance(state2, u);
        for (const v of mates(u)) {
          removeEffect(state2, v, "Advanced");
          v.bonus = 0;
          delete v.advanceRerolled;
        }
        applied.push({ op, unit: u.name, allowance: allowance(u) });
        break;
      }
      case "charge": {
        if (!u) fail("unit required");
        const dice = Array.isArray(c.dice) && c.dice.length === 2 ? c.dice.map(Number) : null, roll = dice ? dice[0] + dice[1] : Number(c.roll);
        if (!(roll >= 2 && roll <= 12) || dice && dice.some((d) => !(d >= 1 && d <= 6))) fail("roll 2-12 (or dice: two D6) required");
        if (c.target != null && !findUnit(state2, c.target)) fail("charge target not found: " + c.target);
        const e = rollCharge(state2, u, dice || [roll], { target: c.target });
        for (const v of mates(u)) {
          resetOrigin(v, "charge");
          v.bonus = roll - Number(v.move || 0);
          if (e.reachable !== false && !hasEffect(v, "Charged")) addEffect(state2, v, { label: "Charged", expires: "end_of_turn" });
        }
        applied.push({
          op: "charge",
          unit: u.name,
          roll: e.roll,
          allowance: allowance(u),
          target: e.target,
          distance: e.distance,
          reachable: e.reachable,
          ...e.reachable ? { path: "not checked: the roll beats the straight-line distance, but a legal move must still end within " + ENGAGEMENT_RANGE + "\u2033 of the target around terrain and models" } : {}
        });
        break;
      }
      case "location":
      case "deploy": {
        if (!u) fail("unit required");
        const action = canonicalArrival(c.action);
        const st = u.locationState;
        const settingUp2 = deploymentStatus(state2).active;
        if (op === "deploy" && st !== "undeployed" && !(settingUp2 && ["reserves", "deployed"].includes(st))) fail("unit is not undeployed");
        if (action === "embark") {
          const v = unitOf(c.transport_id, fail);
          if (u.vehicle || v.id === u.id || v.side !== u.side || !(v.transport || unitKeywords(v).includes("TRANSPORT"))) fail("invalid transport");
          const deploying = deploymentStatus(state2).active;
          if (deploying) {
            if (!["undeployed", "reserves", "deployed"].includes(st)) fail("unit must be on the table, still to place or in reserves");
            if (!["undeployed", "reserves", "deployed"].includes(v.locationState)) fail("transport must be on the table, still to place or in reserves");
          } else if (op === "location" && (st !== "deployed" || v.locationState !== "deployed")) fail("unit and transport must be on the table");
          for (const w of state2.units.filter((w2) => w2.id === u.id || w2.attachedTo === u.id && w2.side === u.side && w2.locationState === st)) {
            w.locationState = "embarked";
            w.transportId = v.id;
          }
        } else if (action === "reserves") {
          if (!["deployed", "undeployed"].includes(st)) fail("unit must be on the table or undeployed");
          for (const w of [u, ...attachedUnits(state2, u, st)]) {
            w.locationState = "reserves";
            delete w.transportId;
          }
        } else if (["deploy", "disembark", "drop in", "quick arrival", "deploy reserves"].includes(action)) {
          const need = action === "deploy" ? "undeployed" : action === "disembark" ? "embarked" : "reserves";
          if (st !== need && !(action === "deploy" && settingUp2 && ["reserves", "deployed"].includes(st))) fail("unit must be " + need);
          if (!Number.isFinite(c.x) || !Number.isFinite(c.y)) fail("x and y required");
          if (Array.isArray(c.models)) {
            if (c.models.length !== u.models.length) fail("models length mismatch");
            u.models = u.models.map((mm, k) => ({ ...mm, x: c.models[k].x, y: c.models[k].y }));
          }
          const p = { x: c.x, y: c.y, angle: c.rotation ?? u.angle ?? 0 };
          const riders = attachedPositions(state2, { ...u, models: u.models }, p, st);
          for (const [w, q] of [[u, p], ...riders.map((r) => [r.unit, r])]) {
            const from = warnings.length;
            if (action === "deploy") {
              const role = sideRole(state2.setup, w.side), zone = m && role ? deploymentZone(m.features, role) : null;
              const ww = whollyWithin(w, zone, q.x, q.y, q.angle);
              if (ww === false) warnings.push(w.name + " is not wholly within the " + role + " deployment zone");
              if (ww === null && w === u) warnings.push("Deployment zone unavailable; verify manually");
              const e = placementError(state2, w, q, { action: "deploy", enemy: -1 });
              if (e) warnings.push(w.name + ": " + e);
            } else {
              const e = placementError(state2, w, q, { action, disembark: c.disembark ?? RULESET.disembark, enemy: c.enemy ?? RULESET.reserves.enemyDistance, edge: c.edge ?? RULESET.reserves.edgeBand, engage: c.engage ?? ENGAGEMENT_RANGE });
              if (e) warnings.push(w.name + ": " + e);
            }
            for (const t of terrainMoveIssues(ctx, { ...w, keywords: ["INFANTRY"] }, q.x, q.y, q.angle)) if (t.includes("end")) warnings.push(w.name + ": " + t);
            if (action !== "deploy") setUpWarnings.set(String(w.id), warnings.slice(from));
            w.x = q.x;
            w.y = q.y;
            w.angle = q.angle;
            w.locationState = "deployed";
            markArrival(state2, w, action, action === "disembark" ? w.transportId : null);
            delete w.transportId;
            delete w.needsEmergencyDisembark;
            if (w !== u) {
              resetOrigin(w);
              applied.push({ op, unit: w.name, action, status: "deployed", attachedTo: u.name, x: round2(q.x), y: round2(q.y) });
            }
          }
        } else fail("unknown action " + action);
        resetOrigin(u);
        applied.push({ op, unit: u.name, action, status: u.locationState });
        break;
      }
      // Attacks resolve together: models brought to 0 wounds are marked slain and stay until removed (remove_slain,
      // or the player removes them; changing phase removes any left). remove_now: true removes them at once.
      case "damage": {
        if (!u) fail("unit required");
        const r = applyWounds(state2, u, c.wounds, { damage: c.damage, model: c.model, defer: !c.remove_now });
        applied.push({ op: "damage", unit: u.name, ...r });
        break;
      }
      case "remove_slain": {
        const list = u ? [u] : state2.units.filter((v) => v.models?.some((mm) => mm.slain) && (!c.side || v.side === c.side));
        for (const v of list) applied.push({ op: "remove_slain", unit: v.name, removed: removeSlain(state2, v).length, destroyed: v.locationState === "destroyed" });
        break;
      }
      case "remove_models": {
        if (!u) fail("unit required");
        const out = Array.isArray(c.model_ids) ? removeModelsById(state2, u, c.model_ids) : Array.isArray(c.indexes) ? removeModels(state2, u, c.indexes) : removeModelCount(state2, u, c.count ?? 1);
        applied.push({ op: "remove_models", unit: u.name, removed: out.length, remaining: u.models.length });
        break;
      }
      case "destroy":
        if (!u) fail("unit required");
        destroyUnit(state2, u, { by: c.reason });
        applied.push({ op: "destroy", unit: u.name });
        break;
      case "restore":
        if (!u) fail("unit required");
        restoreUnit(state2, u);
        applied.push({ op: "restore", unit: u.name });
        break;
      case "effect": {
        if (!u) fail("unit required");
        if (c.remove) {
          if (!c.id && !c.label) fail("id or label required");
          removeEffect(state2, u, c.id ?? c.label);
        } else {
          if (!c.label) fail("label required");
          addEffect(state2, u, { key: c.key, label: c.label, kind: c.kind, expires: c.expires, mods: c.mods, note: c.note ?? c.reason });
        }
        applied.push({ op: "effect", unit: u.name, label: c.label ?? c.id, removed: !!c.remove });
        break;
      }
      case "revive_model":
        if (!u) fail("unit required");
        reviveModel(state2, u);
        applied.push({ op, unit: u.name, models: u.models.length });
        break;
      case "unit_edit": {
        if (!u) fail("unit required");
        if ("wounds_override" in c) {
          const olds = u.models.map((mm) => maxWounds(u, mm)), nw = Number(c.wounds_override) || null;
          u.override = { ...u.override || {} };
          if (nw) u.override.W = nw;
          else delete u.override.W;
          if (!Object.keys(u.override).length) delete u.override;
          u.models.forEach((mm, k) => {
            const W2 = maxWounds(u, mm);
            if (W2) mm.wounds = mm.wounds == null || mm.wounds === olds[k] ? W2 : Math.min(mm.wounds, W2);
          });
        }
        if (c.footprint) {
          u.footprint = { kind: c.footprint.kind || "base", w: Number(c.footprint.w), l: Number(c.footprint.l), set: true };
          for (const mm of u.models) delete mm.footprint;
        }
        if (c.datasheet !== void 0) {
          u.datasheet = c.datasheet;
          u.wounds = null;
          u.oc = null;
          u.keywords = null;
        }
        if (c.gear) setModelGear(state2, u, c.gear.models, c.gear.gear);
        applied.push({ op, unit: u.name, fields: Object.keys(c).filter((k) => !["op", "type", "unit", "by"].includes(k)) });
        break;
      }
      case "datasheet_fix": {
        const { sheet, part, name, key } = c;
        if (!sheet || !name || !key || !["profiles", "ranged", "melee"].includes(part)) fail("sheet, part, name and key required");
        const fixes = state2.datasheetFixes ??= [];
        const at3 = fixes.findIndex((f) => f.sheet === sheet && f.part === part && f.name === name && f.key === key);
        const was = at3 >= 0 ? fixes[at3].value : catalog.find((x) => x.slug === sheet)?.[part]?.find((r) => r.name === name)?.[key] ?? null;
        const value = c.value == null ? null : String(c.value);
        if (value == null) {
          if (at3 >= 0) fixes.splice(at3, 1);
        } else if (at3 >= 0) fixes[at3] = { sheet, part, name, key, value };
        else fixes.push({ sheet, part, name, key, value });
        logEntry(state2, { kind: "datasheet_fix", sheet, part, name, key, value, was });
        applied.push({ op, sheet, part, name, key, value, was });
        break;
      }
      case "nerve_test": {
        if (!u) fail("unit required");
        const dice = Array.isArray(c.dice) && c.dice.length === 2 ? c.dice.map(Number) : null;
        if (!dice || dice.some((d) => !(d >= 1 && d <= 6))) fail("dice: two D6 required");
        const ld = c.ld == null ? null : Number(c.ld), roll = dice[0] + dice[1], passed = ld == null ? null : roll >= ld;
        logEntry(state2, { kind: "nerve", unit: u.id, name: u.name, dice, ld, passed });
        for (const v of unitMembers(state2, u)) {
          if (passed === true) for (const e of (v.effects || []).filter((x) => x.key === "shaken")) removeEffect(state2, v, e.id);
          if (passed === false && !hasEffect(v, "shaken")) addEffect(state2, v, quickEffects().find((x) => x.key === "shaken"));
        }
        applied.push({ op, unit: u.name, roll, ld, passed });
        break;
      }
      case "attack": {
        if (!u) fail("unit required");
        const chunks = (c.chunks || []).map(Number).filter((x) => x > 0);
        const order = (c.order || []).map((o) => o && typeof o === "object" ? { unit: String(o.unit), mid: Number(o.mid) } : { unit: String(u.id), mid: Number(o) });
        const members = unitMembers(state2, u), root = rootOf(state2, u);
        const alive2 = (v) => v.models.some((mm) => !mm.slain);
        const was = new Set(members.flatMap((v) => v.models.filter((mm) => mm.slain).map((mm) => v.id + ":" + mm.mid)));
        let slain = 0;
        let hits = Array.isArray(c.hits) ? c.hits.map((h) => ({ unit: String(h?.unit), mid: Number(h?.mid), damage: Number(h?.damage) })).filter((h) => h.damage > 0) : null;
        let saveRows = null;
        if (Array.isArray(c.saves)) {
          const groups = allocationGroups(members.filter((v) => isOnTable(v)), sheetOf);
          if (!groups?.length) fail("saves need a datasheet with Sv for every model of the target; send chunks instead");
          const dmg = String(c.damage ?? "1").toUpperCase();
          if (!parseDice(dmg)) fail("damage must be a number or dice like D3 or D6+1");
          const ignoreOn = ignoreWoundsOn(sheetOf(u), u) ?? null;
          const res = resolveSaves({
            groups,
            order: autoOrder(groups),
            precision: c.precision ? groups.find((g) => g.character)?.id ?? null : null,
            saves: c.saves.map(Number),
            pen: Math.abs(Number(c.ap) || 0),
            saveMod: Number(c.save_mod) || 0,
            set: null,
            adj: 0,
            damage: dmg,
            dChanges: [],
            dLimit: RULESET.limits.D,
            dev: Math.max(0, Number(c.mortal) || 0),
            damageDice: (c.damage_rolls || []).map(Number),
            ignoreOn,
            ignoreDice: (c.ignore_rolls || []).map(Number)
          });
          if (res.pending?.damage) fail("needs " + res.pending.damage + " more damage_rolls (" + dmg + " per failed save)");
          if (res.pending?.ignore) fail("needs " + res.pending.ignore + " more ignore_rolls (wounds are ignored on " + ignoreOn + "+)");
          hits = res.hits.map((h) => ({ unit: String(h.unit), mid: Number(h.mid), damage: h.damage }));
          saveRows = res.rows.map((x) => ({ die: x.die, group: groups.find((g) => g.id === x.group)?.label ?? null, saved: x.saved }));
        }
        for (const h of hits || []) {
          const v = members.find((x) => String(x.id) === h.unit);
          if (!v || !v.models.some((mm) => mm.mid === h.mid)) fail("hits: no model " + h.unit + ":" + h.mid + " in the unit");
          const k = v.models.findIndex((mm) => mm.mid === h.mid && !mm.slain);
          if (k >= 0) slain += applyWounds(state2, v, 1, { damage: h.damage, defer: true, model: k }).slain;
        }
        for (const dmg of hits ? [] : chunks) {
          const guard = members.filter((v) => String(v.id) === root && alive2(v));
          const open = (c.precision || !guard.length ? members : guard).filter(alive2);
          if (!open.length) break;
          const hurt = open.flatMap((v) => v.models.map((mm, k) => ({ v, k, mm }))).find(({ v, mm }) => !mm.slain && mm.wounds != null && mm.wounds < maxWounds(v, mm));
          const chosen = order.map((o) => {
            const v = open.find((x) => String(x.id) === o.unit), k = v ? v.models.findIndex((mm) => mm.mid === o.mid && !mm.slain) : -1;
            return k >= 0 ? { v, k } : null;
          }).find(Boolean);
          const pick = (c.precision ? chosen || hurt : hurt || chosen) || { v: open[0], k: -1 };
          slain += applyWounds(state2, pick.v, 1, { damage: dmg, defer: true, ...pick.k >= 0 ? { model: pick.k } : {} }).slain;
        }
        const slainModels = members.flatMap((v) => v.models.filter((mm) => mm.slain && !was.has(v.id + ":" + mm.mid)).map((mm) => ({ unit: v.id, mid: mm.mid })));
        const slainMids = slainModels.filter((x) => String(x.unit) === String(u.id)).map((x) => x.mid);
        const struck = hits ? hits.length > 0 : chunks.length > 0, wiped = struck && !members.some(alive2);
        const own = c.entry ? {} : {
          ...c.attacker != null ? { attacker: unitOf(c.attacker, fail).id } : {},
          ...c.weapon ? { weapon: String(c.weapon) } : {},
          target: u.id,
          melee: !!c.melee,
          ...saveRows ? { saves: saveRows.map((x) => x.die), failed: saveRows.filter((x) => !x.saved).length } : {},
          damage: hits ? hits.map((h) => h.damage) : chunks
        };
        logEntry(state2, { ...own, ...c.entry || {}, kind: "attack", slain, ...hits ? { allocation: hits } : {}, ...saveRows ? { saveGroups: saveRows } : {}, ...struck ? { wiped, slainMids, slainModels } : {} });
        applied.push({ op, unit: u.name, slain, wiped, slainMids, slainModels, ...saveRows ? { saves: saveRows } : {} });
        break;
      }
      case "dice": {
        if (!Array.isArray(c.dice) || !c.dice.length) fail("dice required");
        logEntry(state2, { kind: "dice", dice: c.dice.map(Number), ...c.need ? { need: Number(c.need) } : {}, ...c.d3 ? { d3: true } : {} });
        applied.push({ op, dice: c.dice });
        break;
      }
      case "declare": {
        if (!u) fail("unit required");
        const from = u.locationState;
        if (!["undeployed", "reserves", "embarked"].includes(c.status)) fail("status must be undeployed, reserves or embarked");
        const group = c.status === "reserves" && from !== "undeployed" ? attachedGroup(state2, u) : state2.units.filter((v) => v.id === u.id || v.attachedTo === u.id && v.side === u.side && v.locationState === from);
        const t = c.status === "embarked" ? unitOf(c.transport, fail) : null;
        for (const v of group) {
          v.locationState = c.status;
          if (t) v.transportId = t.id;
          else delete v.transportId;
        }
        applied.push({ op, unit: u.name, status: c.status, ...t ? { transport: t.name } : {} });
        break;
      }
      case "start_deployment": {
        if (musterActive(state2)) fail(MUSTER_FIRST);
        if (!SIDES.includes(c.attacker)) fail("attacker must be " + SIDES.join(" or "));
        startDeployment(state2, { attacker: c.attacker, rolloff: c.rolloff ?? null });
        applied.push({ op, attacker: c.attacker });
        break;
      }
      case "finish_deployment": {
        if (musterActive(state2)) fail(MUSTER_FIRST);
        if (!SIDES.includes(c.firstSide)) fail("firstSide must be " + SIDES.join(" or "));
        finishDeployment(state2, { firstSide: c.firstSide, rolloff: c.rolloff });
        applied.push({ op, firstSide: c.firstSide });
        break;
      }
      case "roster_import": {
        if (!SIDES.includes(c.side)) fail("side must be " + SIDES.join(" or "));
        if (musterOver(state2)) fail(MUSTER_OVER);
        const plan = (c.plan || []).map((p) => ({
          ...p,
          unit: p.unit == null ? null : findUnit(state2, typeof p.unit === "object" ? p.unit.id : p.unit) || null,
          sheet: p.sheet == null ? null : catalog.find((x) => x.slug === (typeof p.sheet === "object" ? p.sheet.slug : p.sheet)) || (typeof p.sheet === "object" ? structuredClone(p.sheet) : null)
        }));
        const res = applyRoster(state2, c.side, structuredClone(c.parsed), plan, { create: !!c.create });
        applied.push({ op, side: c.side, linked: res.linked.length, created: res.created.map((x) => x.id), skipped: res.skipped });
        break;
      }
      case "terrain": {
        state2.obstacles ??= [];
        if (c.add) {
          if (!Array.isArray(c.add.polygon) || c.add.polygon.length < 3) fail("polygon of 3+ points required");
          state2.obstacles.push({ id: c.add.id ?? "ob" + state2.obstacles.length.toString(36) + Date.now().toString(36), kind: c.add.kind || "solid", polygon: c.add.polygon });
        } else if (c.remove === "last") state2.obstacles.pop();
        else if (c.remove != null) state2.obstacles = state2.obstacles.filter((o) => o.id !== c.remove);
        else fail("add or remove required");
        applied.push({ op, obstacles: state2.obstacles.length });
        break;
      }
      case "layout": {
        if (musterOver(state2)) fail(MUSTER_OVER);
        if (c.map_id) state2.map_id = c.map_id;
        else delete state2.map_id;
        applied.push({ op, map_id: c.map_id || null });
        break;
      }
      // no map: a plain board
      case "player_setup": {
        if (!SIDES.includes(c.side)) fail("side must be " + SIDES.join(" or "));
        if (musterOver(state2) && ["detachment", "disposition", "name"].some((k) => k in c)) fail(MUSTER_OVER);
        const patch = {};
        for (const k of ["detachment", "role", "disposition"]) if (k in c) patch[k] = c[k];
        if (Object.keys(patch).length) setPlayerSetup(state2, c.side, patch);
        if ("name" in c) {
          state2.setup ??= {};
          state2.setup.names ??= {};
          if (c.name) state2.setup.names[c.side] = String(c.name);
          else delete state2.setup.names[c.side];
        }
        applied.push({ op, side: c.side, ...patch, ..."name" in c ? { name: c.name } : {} });
        break;
      }
      case "muster_map": {
        if (!musterActive(state2)) fail("the map is chosen during Muster");
        const cur = state2.setup.muster.map;
        if (cur?.how === "preset") fail("this game's map is preset");
        const id = c.map_id ?? null;
        if (!["rolled", "picked"].includes(c.how)) fail("how must be rolled or picked");
        let rec = { id, how: c.how };
        if (c.how === "rolled") {
          const options = Array.isArray(c.options) ? c.options.map(String) : [];
          if (![1, 2, 3].includes(Number(c.roll))) fail("roll must be 1, 2 or 3");
          if (options[Number(c.roll) - 1] !== id) fail("the roll doesn't give that map");
          rec = { id, how: "rolled", roll: Number(c.roll), options };
        }
        if (id) state2.map_id = id;
        else delete state2.map_id;
        state2.setup.muster.map = rec;
        applied.push({ op, map_id: id, how: c.how });
        break;
      }
      case "muster_clear_army": {
        if (!musterActive(state2)) fail("an army is changed during Muster");
        if (!SIDES.includes(c.side)) fail("side must be " + SIDES.join(" or "));
        const gone = (state2.units || []).filter((u2) => u2.side === c.side).map((u2) => u2.id);
        state2.units = (state2.units || []).filter((u2) => u2.side !== c.side);
        if (state2.rosters) delete state2.rosters[c.side];
        setPlayerSetup(state2, c.side, { detachment: null, disposition: null });
        applied.push({ op, side: c.side, removed: gone });
        break;
      }
      case "muster_done": {
        if (!musterActive(state2)) fail("Muster is not in progress");
        const st = musterStatus(state2, []);
        if (!st.armies.p1 || !st.armies.p2) fail("both sides need an army");
        if (!st.map) fail("the map is not chosen");
        logEntry(state2, { kind: "muster", map: st.map, armies: { p1: state2.rosters.p1.name, p2: state2.rosters.p2.name } });
        state2.setup.muster.done = true;
        applied.push({ op });
        break;
      }
      case "score": {
        if (c.mission) {
          const sc = setCondition(state2, c.side, c.round || state2.turn.round, { kind: c.kind === "secondary" ? "secondary" : "primary", mission: c.mission, index: c.index ?? 0, vp: c.vp, n: c.n ?? 1, label: c.reason });
          applied.push({ op: "score", side: c.side, mission: c.mission, primary: sc.primary, secondary: sc.secondary, total: vpTotal(sc) });
        } else applied.push({ op: "score", ...addVP(state2, c.side, c.kind || "primary", c.delta, c.reason) });
        break;
      }
      case "cp": {
        if (!SIDES.includes(c.side)) fail("side required");
        if (!Number.isFinite(Number(c.delta)) || !Number(c.delta)) fail("delta required");
        const sc = state2.score[c.side];
        const takeBack = Number(c.delta) < 0 && c.gain === true, key = c.key != null ? String(c.key) : null;
        if (key && !takeBack && (sc.cpRulesApplied || []).includes(key)) fail("already applied: " + key);
        const keyRound = /^(\d+)\//.exec(String(key || ""))?.[1];
        const earlier = takeBack && keyRound != null && Number(keyRound) !== Number(moment(state2).round);
        const r = cpChange(state2, c.side, Number(c.delta), { reason: c.reason || c.rule || "manual", source: c.source || (c.rule ? "rule" : "manual"), rule: c.rule, ...earlier ? { gain: false } : c.gain != null ? { gain: !!c.gain } : {} });
        if (key && takeBack) sc.cpRulesApplied = (sc.cpRulesApplied || []).filter((k) => k !== key);
        else if (key) (sc.cpRulesApplied ??= []).push(key);
        applied.push({ op: "cp", side: c.side, delta: Number(c.delta), ...r, ...c.key != null ? { key: String(c.key) } : {} });
        break;
      }
      case "phase": {
        if (musterActive(state2)) fail(MUSTER_FIRST);
        if (c.visit) {
          visitPhase(state2, { round: c.round, active: c.active, phase: c.to || c.phase });
          applied.push({ op: "phase", to: { ...state2.turn }, visit: true });
        } else if (c.return) {
          const was = !!state2.turn?.visit;
          returnFromVisit(state2);
          applied.push({ op: "phase", to: { ...state2.turn }, returned: was });
        } else if (isPhaseAdvance(c)) {
          if (!state2.turn?.started && !(state2.units || []).some(isOnTable)) fail("Nothing is on the table yet: deploy (or place) units before the battle starts");
          const r = advancePhase(state2);
          applied.push({ op: "phase", to: r.to, prompts: r.prompts, expired: r.expired, gameOver: r.gameOver, ...r.returned ? { returned: true } : {} });
        } else {
          if (c.reopen && state2.turn) delete state2.turn.over;
          setPhase(state2, { round: c.round, active: c.active, phase: c.to || c.phase });
          if (c.started) state2.turn.started = true;
          applied.push({ op: "phase", to: { ...state2.turn } });
        }
        break;
      }
      case "stratagem": {
        if (!c.side || !c.name || !(Number(c.cp) >= 0)) fail("side, name and cp required");
        const e = useStratagem(state2, c.side, { name: String(c.name), cp: Number(c.cp) }, u || void 0);
        applied.push({ op: "stratagem", side: c.side, name: e.name, unit: e.unitName, cp: e.cpTo });
        break;
      }
      case "secondary": {
        if (!c.side) fail("side required");
        if (!Array.isArray(world.secondaries)) fail("the secondary mission catalog is needed (world.secondaries)");
        const card = world.secondaries.find((x) => String(x.mission_name).toLowerCase() === String(c.name || "").trim().toLowerCase());
        if (!card) fail("unknown secondary mission: " + c.name + " (see list_secondary_missions)");
        if (!c.remove && c.mode === "fixed" && !card.fixed_available) fail(card.mission_name + " can't be held as a fixed mission");
        const e = setSecondary(state2, c.side, { name: card.mission_name, mode: c.mode, done: c.done, discard: c.discard, remove: c.remove });
        applied.push({
          op: "secondary",
          side: c.side,
          name: card.mission_name,
          action: e?.action || "unchanged",
          active: state2.score[c.side].secondaries.map((x) => x.name + (x.done ? " \u2713" : "")),
          ...e?.cp != null ? { cp: e.cp } : {},
          ...e?.capped ? { capped: true } : {},
          ...e?.notEndOfTurn ? { notEndOfTurn: true } : {}
        });
        break;
      }
      case "set": {
        if (!u) fail("unit required");
        const f = c.fields || {};
        for (const k of ["wounds", "oc", "move", "datasheet", "keywords", "loadout"]) if (f[k] !== void 0) u[k] = f[k];
        if (f.wounds) {
          u.override = { ...u.override || {}, W: Number(f.wounds) };
          u.models.forEach((mm) => {
            if (mm.wounds == null || mm.wounds > f.wounds) mm.wounds = Number(f.wounds);
          });
        }
        applied.push({ op: "set", unit: u.name, fields: Object.keys(f) });
        break;
      }
      default:
        fail("unknown op");
    }
    if (dispositions && state2.setup?.muster?.map?.how === "rolled" && musterDispositions(state2) !== dispositions) {
      delete state2.setup.muster.map;
      delete state2.map_id;
      applied.push({ op: "muster_map", map_id: null, dropped: true });
    }
  }
  for (const [a, b] of memberPairs.values()) {
    const u = findUnit(state2, a), v = findUnit(state2, b);
    if (u && v && isOnTable(u) && isOnTable(v) && overlap(u, v)) warnings.push(u.name + " overlaps " + v.name);
  }
  for (const r of touched) {
    const u = state2.units.find((v) => String(v.id) === r);
    if (u) {
      const c = coherency(state2, u);
      if (!c.ok) warnings.push(unitMembers(state2, u).map((v) => v.name).join(" + ") + " coherency: " + c.issues.join("; "));
    }
  }
  return { state: state2, events: (state2.log || []).slice(logBefore), warnings: [...new Set(warnings)], applied };
}

// js/engine/state.js
var APP_NAME = "Grim Dark Battles";
var ENGINE_VERSION = 2;
var ENGAGEMENT_RANGE = RULESET.engagementRange;
var PHASES = RULESET.phases;
var PHASE_LABEL = { command: "Command", movement: "Movement", shooting: "Shooting", charge: "Charge", fight: "Fight", end: "End of turn" };
var SIDES = ["p1", "p2"];
var STATE_VERSION = 2;
function checkState(state2) {
  if (!state2 || state2.version !== STATE_VERSION) throw Error("This game was saved by an older version of the app and can't be opened.");
  return state2;
}
var playerSetup = (state2, side) => ({ ...state2?.setup?.players?.[side] || {} });
function setPlayerSetup(state2, side, patch) {
  state2.setup ??= {};
  state2.setup.players ??= {};
  const cur = { ...state2.setup.players[side] || {}, ...patch };
  for (const k of Object.keys(cur)) if (cur[k] == null) delete cur[k];
  state2.setup.players[side] = cur;
  return cur;
}
var musterActive = (state2) => !!state2?.setup?.muster && !state2.setup.muster.done;
function musterOver(state2) {
  const setup = state2?.setup || {};
  return setup.muster ? !!setup.muster.done : !!(setup.deploying || setup.deployed || state2?.turn?.started);
}
function musterMaps(state2, maps = []) {
  const a = playerSetup(state2, "p1").disposition, b = playerSetup(state2, "p2").disposition;
  if (!a || !b) return { pair: null, options: [] };
  const hit = (m) => m.disposition_a === a && m.disposition_b === b || m.disposition_a === b && m.disposition_b === a;
  const options = (maps || []).filter(hit).sort((x, y) => String(x.variant ?? "").localeCompare(String(y.variant ?? ""))).map((m) => m.id);
  return { pair: [a, b], options };
}
function musterStatus(state2, maps = []) {
  const armies = { p1: !!state2?.rosters?.p1, p2: !!state2?.rosters?.p2 };
  const map = state2?.setup?.muster?.map ?? null;
  return { active: musterActive(state2), armies, map, ...musterMaps(state2, maps), ready: armies.p1 && armies.p2 && !!map };
}
var OBJECTIVE_RANGE = RULESET.objectiveRange;
var OBJECTIVE_MARKER_MM = RULESET.objectiveMarkerMm;
var PILE_IN = RULESET.pileIn;
var MOVE_MODES = ["move", "advance", "fall_back", "charge", "pile_in", "consolidate", "surge", "reactive", "other"];
var CROSS_SOLID = ["INFANTRY", "SWARM", "BEAST", "BEASTS", "MONSTER", "MOBILE"];
var CROSS_DENSE = ["INFANTRY", "BEAST", "BEASTS", "SWARM", "MOBILE"];
var other = (side) => side === "p1" ? "p2" : "p1";
var isOnTable = (u) => (u.locationState ?? "deployed") === "deployed";
var unitKeywords = (u) => (u.keywords || []).map((k) => String(k).toUpperCase());
function defaultTurn(setup = {}) {
  const first = setup.firstSide || (setup.players?.p2?.role === "attacker" ? "p2" : "p1");
  return { round: 1, active: first, first, phase: "command", started: false };
}
var DISPOSITIONS = ["Take and Hold", "Purge the Foe", "Disruption", "Reconnaissance", "Priority Assets"];
var dispositionName = (t) => DISPOSITIONS.find((d) => d.toLowerCase() === String(t || "").trim().toLowerCase()) || null;
function upgradeState(state2) {
  const s = state2 || {};
  s.units ??= [];
  for (const side of SIDES) {
    const d = dispositionName(s.rosters?.[side]?.mission);
    if (d && !s.setup?.players?.[side]?.disposition) setPlayerSetup(s, side, { disposition: d });
  }
  s.turn ??= defaultTurn(s.setup);
  s.score ??= {};
  for (const side of SIDES) {
    s.score[side] ??= {};
    const sc = s.score[side];
    sc.primary ??= 0;
    sc.secondary ??= 0;
    sc.cp ??= 0;
    sc.secondaries ??= [];
    sc.history ??= [];
    sc.cpByRound ??= {};
    sc.cpLog ??= [];
    sc.sheet ??= {};
  }
  s.log ??= [];
  s.obstacles ??= [];
  for (const u of s.units) upgradeUnit(u);
  s.engine = ENGINE_VERSION;
  return s;
}
var ROUTE_KEYS = ["routes", "moveCost", "moveCostAt", "moveKind", "moveTicks", "priorRoutes"];
function resetOrigin(u, mode) {
  if (mode) u.moveMode = mode;
  u.origin = { x: u.x, y: u.y, angle: u.angle ?? 0, models: (u.models || []).map((m) => ({ ...modelCenter(u, m), angle: m.angle ?? 0 })) };
  u.spent = 0;
  u.trail = [];
  for (const k of ROUTE_KEYS) delete u[k];
  (u.models || []).forEach((m) => {
    m.spent = 0;
  });
}
function measureOrigin(u) {
  if (!u.origin || !Array.isArray(u.origin.models) || u.origin.models.length !== (u.models || []).length) resetOrigin(u);
  u.models.forEach((m, i) => {
    const p = modelCenter(u, m), o = u.origin.models[i];
    m.spent = Math.hypot(p.x - o.x, p.y - o.y);
  });
  u.spent = Math.max(0, ...u.models.map((m) => m.spent));
  return u.spent;
}
var allowance = (u) => u?.move == null || !Number.isFinite(Number(u.move)) ? null : Math.max(0, Number(u.move) + Number(u.bonus || 0) - Number(u.visitSpent || 0));
var moment = (state2) => state2?.asOf || state2?.turn || {};
function logEntry(state2, entry) {
  state2.log ??= [];
  state2.logSeq = Math.max(Number(state2.logSeq) || 0, ...state2.log.map((e2) => Number(e2.seq) || 0)) + 1;
  const m = moment(state2), t = state2.turn || {};
  const late = state2.asOf ? { late: { round: t.round, side: t.active, phase: t.phase } } : {};
  const stage = !state2.asOf && !t.started ? { stage: musterActive(state2) ? "muster" : state2.setup?.deploying || state2.setup?.deployed ? "deployment" : "setup" } : {};
  const e = { round: m.round, side: m.active, phase: m.phase, at: entry.at || null, ...late, ...stage, ...entry, seq: state2.logSeq };
  state2.log.push(e);
  return e;
}
var log = logEntry;
function stratagemsUsedOn(state2, ids, catalog2 = []) {
  const t = state2?.turn || {}, want = new Set((ids || []).map(String));
  return (state2?.log || []).filter((e) => e.kind === "stratagem" && e.unit != null && want.has(String(e.unit)) && e.round === t.round && e.phase === t.phase && e.turnSide === t.active).map((e) => {
    const c = (catalog2 || []).find((x) => x.name === e.name);
    return { name: e.name, summary: c?.summary || c?.text || "" };
  });
}
var quickEffects = () => [
  { label: "Advanced", kind: "status", expires: "end_of_turn" },
  { label: "Fell back", kind: "status", expires: "end_of_turn" },
  { label: "Remained stationary", kind: "status", expires: "end_of_turn" },
  { key: "shaken", label: label("shaken"), kind: "debuff", mods: { oc: 0 }, expires: "start_of_your_command" },
  { label: "Charged", kind: "status", expires: "end_of_turn" },
  { label: "Fights first", kind: "buff", expires: "end_of_turn" },
  { label: "Shot", kind: "status", expires: "end_of_phase" },
  { label: "Fought", kind: "status", expires: "end_of_phase" },
  { key: "hardToHit", label: label("hardToHit") + " / -1 to hit", kind: "buff", mods: { hit: -1 }, expires: "end_of_phase" },
  { label: "Cover +1 save", kind: "buff", mods: { save: 1 }, expires: "end_of_phase" }
];
var effectSeq = 0;
function addEffect(state2, u, effect) {
  upgradeUnit(u);
  const e = {
    id: effect.id || "e" + Date.now().toString(36) + (effectSeq++).toString(36),
    ...effect.key ? { key: effect.key } : {},
    label: String(effect.label || "Effect").slice(0, 60),
    kind: effect.kind || "status",
    mods: effect.mods || void 0,
    expires: effect.expires || "end_of_turn",
    side: u.side,
    round: state2.turn?.round,
    phase: state2.turn?.phase,
    owner: state2.turn?.active,
    note: effect.note ? String(effect.note).slice(0, 200) : void 0
  };
  u.effects = u.effects.filter((x) => x.label !== e.label);
  u.effects.push(e);
  log(state2, { kind: "effect", unit: u.id, name: u.name, label: e.label });
  return e;
}
function removeEffect(state2, u, idOrLabel) {
  const before = u.effects?.length || 0;
  u.effects = (u.effects || []).filter((e) => e.id !== idOrLabel && e.label !== idOrLabel);
  return before - u.effects.length;
}
var hasEffect = (u, name) => {
  const names = [String(name).toLowerCase(), String(label(name)).toLowerCase()];
  return (u.effects || []).some((e) => e.key === name || names.includes(String(e.label).toLowerCase()));
};
function expireEffects(state2, moment2) {
  const expired = [];
  for (const u of state2.units) {
    u.effects = (u.effects || []).filter((e) => {
      const x = e.expires;
      let gone = false;
      if (x === "end_of_phase") gone = moment2.type === "phase_end" || moment2.type === "turn_end";
      else if (x === "end_of_turn") gone = moment2.type === "turn_end";
      else if (x === "end_of_round") gone = moment2.type === "round_end";
      else if (x === "start_of_your_command") gone = moment2.type === "command_start" && moment2.side === u.side;
      else if (x && typeof x === "object") gone = moment2.round > x.round || moment2.round === x.round && x.phase && PHASES.indexOf(moment2.phase) > PHASES.indexOf(x.phase) && (!x.side || x.side === moment2.side);
      if (gone) {
        expired.push({ unit: u.name, label: e.label });
        if (e.label === "Advanced") delete u.advanceRerolled;
      }
      return !gone;
    });
  }
  return expired;
}
function phasePrompts(state2) {
  if (musterActive(state2)) return [];
  const t = state2.turn, p = [];
  const mine = state2.units.filter((u) => u.side === t.active);
  if (t.phase === "command") {
    p.push("Gain CP (applied automatically).");
    if (mine.some((u) => hasEffect(u, "shaken") || belowHalf(u))) p.push(label("nerveTest") + "s for units below half strength.");
    p.push("Score command-phase primary/secondary conditions.");
  }
  if (t.phase === "movement") {
    if (t.round >= RULESET.reserves.fromRound && mine.some((u) => u.locationState === "reserves")) p.push("Reserves may arrive at the end of this phase.");
    if (mine.some((u) => u.needsEmergencyDisembark)) p.push("Emergency disembark pending.");
  }
  if (t.phase === "shooting") p.push("Select targets; check range and visibility.");
  if (t.phase === "charge") p.push("Declare charges and roll 2D6.");
  if (t.phase === "fight") p.push("Pile in 3\u2033, fight, consolidate 3\u2033.");
  if (t.phase === "end") {
    p.push("Score end-of-turn objectives (and, at the end of the battle round, end-of-round ones).");
    p.push("You may discard secondary missions: 1 CP each, within the 3-per-round cap.");
    p.push(t.active !== t.first && t.round >= RULESET.rounds ? "Then end the battle." : "Then pass the turn to " + sideName(state2, other(t.active)) + ".");
  }
  return p;
}
function belowHalf(u) {
  const start = (u.models?.length || 0) + (u.casualties?.length || 0);
  return start > 1 ? u.models.length * 2 < start : u.models.length === 1 && !!maxWounds(u, u.models[0]) && u.models[0].wounds * 2 < maxWounds(u, u.models[0]);
}
var PLAYER_NAME = { p1: "Player 1", p2: "Player 2" };
var armyName = (state2, side) => {
  const r = state2?.rosters?.[side];
  return state2?.setup?.names?.[side] || r?.subfaction || r?.faction || null;
};
function sideName(state2, side) {
  const n = armyName(state2, side), o = armyName(state2, side === "p1" ? "p2" : "p1");
  if (!n) return PLAYER_NAME[side] || String(side ?? "");
  return o && o.toLowerCase() === n.toLowerCase() ? PLAYER_NAME[side] + " (" + n + ")" : n;
}
var deployRoots = (state2, side) => (state2.units || []).filter((u) => u.side === side && !(u.attachedTo != null && (state2.units || []).some((v) => v.id === u.attachedTo && v.side === u.side)));
var placementCost = (u) => unitKeywords(u).includes("TITANIC") ? 2 : 1;
function deploymentStatus(state2) {
  const setup = state2?.setup || {};
  const roleOf = (s) => setup.players?.[s]?.role;
  const attacker = setup.attacker || SIDES.find((s) => roleOf(s) === "attacker") || null;
  const defender = attacker ? other(attacker) : null;
  const remaining = {}, placed = {}, reserves = {}, emptyTransports = {};
  for (const s of SIDES) {
    const roots = deployRoots(state2, s);
    remaining[s] = roots.filter((u) => (u.locationState ?? "deployed") === "undeployed").map((u) => u.id);
    emptyTransports[s] = (state2.units || []).filter((t) => t.side === s && unitKeywords(t).includes("DEDICATED TRANSPORT") && t.locationState !== "destroyed" && !(state2.units || []).some((v) => v.locationState === "embarked" && String(v.transportId) === String(t.id))).map((t) => t.id);
    for (const r of roots.filter((u) => (u.locationState ?? "deployed") !== "undeployed"))
      for (const v of attachedUnits(state2, r, "undeployed")) remaining[s].push(v.id);
    reserves[s] = roots.filter((u) => u.locationState === "reserves").map((u) => u.id);
    placed[s] = roots.filter((u) => (u.locationState ?? "deployed") === "deployed").reduce((n, u) => n + placementCost(u), 0);
  }
  const active = !!setup.deploying && !state2?.turn?.started;
  const pending = !active && !musterActive(state2) && !setup.deployed && !setup.deploying && (state2?.turn?.round ?? 1) === 1 && !attacker && SIDES.some((s) => remaining[s].length);
  let next = null;
  if (defender) {
    const left = SIDES.filter((s) => remaining[s].length);
    if (left.length === 1) next = left[0];
    else if (left.length === 2) next = placed[attacker] < placed[defender] ? attacker : defender;
  }
  return { active, pending, attacker, defender, next, remaining, placed, reserves, emptyTransports, done: !!defender && !remaining.p1.length && !remaining.p2.length, firstTurn: setup.firstSide || null };
}
function startDeployment(state2, { attacker, rolloff } = {}) {
  if (!SIDES.includes(attacker)) throw Error("attacker must be one of " + SIDES.join(", "));
  upgradeState(state2);
  const setup = state2.setup ??= {};
  setup.attacker = attacker;
  for (const sd of SIDES) setPlayerSetup(state2, sd, { role: sd === attacker ? "attacker" : "defender" });
  delete setup.firstSide;
  delete setup.deployed;
  if (rolloff) setup.rolloff = rolloff;
  setup.deploying = true;
  state2.turn = defaultTurn(setup);
  log(state2, { kind: "deployment_start", attacker, rolloff: rolloff || null });
  return deploymentStatus(state2);
}
function modelView(u, m, sheet = sheetOf(u)) {
  const p = modelProfile(sheet, m) || {}, ov = u.override || {};
  const stat = (k) => statNum(ov[k] ?? p[k]);
  const weapons = [...sheet?.ranged || [], ...sheet?.melee || []].filter((w) => modelCarries(m, w.name));
  return {
    unit: u.id,
    unitName: u.name,
    side: u.side,
    mid: m.mid,
    kind: m.kind || u.name,
    datasheet: sheet?.slug ?? u.datasheet ?? null,
    M: stat("M"),
    T: stat("T"),
    Sv: stat("Sv"),
    W: maxWounds(u, m, sheet),
    Ld: stat("Ld"),
    OC: stat("OC"),
    invuln: stat("invuln"),
    keywords: (ov.keywords || sheet?.keywords || u.keywords || []).map((k) => String(k).toUpperCase()),
    factionKeywords: sheet?.faction_keywords || [],
    weapons,
    gear: m.gear || null,
    wounds: m.wounds ?? maxWounds(u, m, sheet),
    effects: (u.effects || []).map((e) => e.label),
    shaken: hasEffect(u, "shaken"),
    status: u.locationState ?? "deployed",
    at: (u.locationState ?? "deployed") === "deployed" ? modelCenter(u, m) : null
  };
}
function setModelGear(state2, u, mids, gear) {
  upgradeUnit(u);
  const list = [...new Set((gear || []).map((g) => String(g).trim()).filter(Boolean))];
  const ms = [...new Set((mids || []).map(Number))].map((id) => u.models.find((m) => m.mid === id) || (() => {
    throw Error("No model #" + id + " in " + u.name);
  })());
  for (const m of ms) m.gear = [...list];
  log(state2, { kind: "gear", unit: u.id, name: u.name, models: ms.map((m) => m.mid), gear: list });
  return ms;
}
function applyRoster(state2, side, parsed, plan, opts = {}) {
  const res = { linked: [], created: [], skipped: [] };
  let nextId = Math.max(0, ...(state2.units || []).map((u) => Number(u.id) || 0)) + 1;
  const nameCount = {};
  const byIndex = {};
  for (const p of plan) {
    const ru = p.roster;
    let u = p.unit;
    if (p.skip) {
      res.skipped.push(ru.name);
      continue;
    }
    if (!u && opts.create && p.sheet) {
      const same = plan.filter((q) => q.roster.name === ru.name).length;
      const used = new Set(state2.units.map((x) => x.name));
      do
        nameCount[ru.name] = (nameCount[ru.name] || 0) + 1;
      while (same > 1 && used.has(ru.name + " " + nameCount[ru.name]));
      const prof = p.sheet.profiles?.[0] || {};
      let nm = same > 1 ? ru.name + " " + nameCount[ru.name] : ru.name;
      for (let k = 2; used.has(nm); k++) nm = ru.name + " " + k;
      u = {
        id: nextId++,
        name: nm,
        side,
        x: 22,
        y: 30,
        angle: 0,
        move: Number.isFinite(parseFloat(prof.M)) ? parseFloat(prof.M) : null,
        bonus: 0,
        spent: 0,
        vehicle: /VEHICLE|MONSTER/.test((p.sheet.keywords || []).join(" ")),
        locationState: "undeployed",
        datasheet: p.sheet.slug,
        models: p.loadout.map(() => ({ x: 0, y: 0, spent: 0 })),
        trail: []
      };
      state2.units.push(u);
      res.created.push(u);
    } else if (!u) {
      res.skipped.push(ru.name);
      continue;
    } else res.linked.push(u);
    if (p.sheet) u.datasheet = p.sheet.slug;
    const models = [...u.models || [], ...u.casualties || []];
    p.loadout.forEach((lo, i) => {
      if (models[i]) {
        models[i].gear = [...lo.gear];
        models[i].kind = lo.kind;
      }
    });
    if (p.sheet) applyFootprints(u, p.sheet);
    if (ru.enhancement) u.enhancement = ru.enhancement;
    else delete u.enhancement;
    if (ru.warlord) u.warlord = true;
    else delete u.warlord;
    u.rosterIndex = p.index;
    byIndex[p.index] = u;
  }
  for (const p of plan) {
    const ru = p.roster, u = byIndex[p.index];
    if (!u || ru.group == null || !["support", "leader"].includes(ru.role) || !res.created.includes(u)) continue;
    const bg = plan.find((q) => q.roster.group === ru.group && q.roster.role === "bodyguard");
    if (bg && byIndex[bg.index]) u.attachedTo = byIndex[bg.index].id;
  }
  state2.rosters ??= {};
  state2.rosters[side] = {
    raw: parsed.raw,
    name: parsed.name,
    points: parsed.points,
    faction: parsed.faction,
    subfaction: parsed.subfaction,
    detachments: parsed.detachments,
    mission: parsed.mission,
    size: parsed.size,
    meta: parsed.meta,
    importedAt: (/* @__PURE__ */ new Date()).toISOString(),
    units: parsed.units.map((ru, i) => ({ ...ru, unitId: byIndex[i]?.id ?? null }))
  };
  if (parsed.detachments.length) setPlayerSetup(state2, side, { detachment: parsed.detachments.join(", ") });
  const disposition = dispositionName(parsed.mission);
  if (disposition) setPlayerSetup(state2, side, { disposition });
  return res;
}

// js/engine/agent.js
var MOVE_TOOLS = ["plan_move", "plan_arrival", "propose_changes", "propose_move", "propose_location", "propose_deployment", "measure", "check_coherency"];
var NOTE_TOOL_GROUPS = { move: MOVE_TOOLS, shoot: ["find_targets", "check_visibility", "propose_changes"], plan: ["get_turn_brief"], rules: ["search_rules", "get_stratagems", "get_datasheet"] };
var PHASE_GUIDE = {
  deployment: { yours: "Deployment: get_map for zones; propose_deployment for the whole army; remember units that deploy forward or move before the battle, and units kept in reserves.", opponents: "Opponent deploying: note where their threats are." },
  command: { yours: "Command phase: CP gained; nerve tests for units below half strength; check command-phase abilities/stratagems (search_rules now=true) and what scores now (get_applicable_scoring).", opponents: "Opponent's Command phase: note their CP and any shaken units." },
  movement: { yours: "Movement: plan_move for every move (nearest the target; once it reaches, the least move, so a unit already there stays put: aim it at where you want it this turn; to hold an objective and still edge toward a further goal, aim at the goal with on_objective: true), plan_arrival for reserves and disembarking; then ONE propose_changes with their changes as given. Plans read the saved game, not your pending proposal, so two planned units can claim the same ground; propose_changes then warns '<A> overlaps <B>'. If it does, propose the units that are clear, wait for approval, then plan and propose the rest. A unit that won't shoot or charge: check min_advance (the lowest Advance roll that reaches; 0: no Advance needed). To Advance: propose the Advance alone (server rolls; re-roll if advance_rerolls lists a rule, or for 1 CP) and wait for approval (get_events_since); then plan_move with that advance_roll and propose the moves. Consider Fall Back, objectives and coherency; search_rules event=['normal_move','advance','ingress'] for unit tricks.", opponents: "Opponent's Movement: end-of-phase reactions (reaction fire, quick arrivals) \u2014 get_stratagems turn=opponents phase=movement." },
  shooting: { yours: "Shooting: for each unit find_targets (equipped weapons, per-model line of sight), then search_rules {unit, event:['select_to_shoot']} and get_stratagems now=true before proposing the damage you inflict. Propose it as attack with your save dice (saves, ap, damage): the engine allocates it by group.", opponents: "Opponent's Shooting: when your units are targeted consider defensive rules/stratagems (search_rules event=['targeted'] turn=opponents). The player applies damage to you." },
  charge: { yours: "Charge: charge roll 2D6 vs distance (enemies within 12\u2033); check modifiers (search_rules event=['charge']) and the risk of reaction fire.", opponents: "Opponent's Charge: counter-charge / reaction fire options \u2014 get_stratagems phase=charge turn=opponents." },
  fight: { yours: "Fight: chargers fight first, then alternate; pile in and consolidate 3\u2033; search_rules event=['select_to_fight'] and melee stratagems. Propose damage as attack with your save dice (saves, ap, damage).", opponents: "Opponent's Fight: you still fight with engaged units in alternation; check melee and defensive stratagems." },
  end: { yours: `End of turn: score your end-of-turn objectives (and end-of-round ones on the round's second turn) with score/secondary \u2014 get_applicable_scoring shows what scores now, and search_rules event=['end_of_turn'] finds end-of-turn rules (phase "end" returns only any-phase entries); you may discard secondary missions for 1 CP each, within the 3-per-round cap; then propose {op:"phase", to:"next"} to pass the turn.`, opponents: "Opponent's End of turn: they score and may discard secondaries; your turn starts when they pass it. Score any of your conditions that score at the end of either player's turn." }
};
var TOOL_GUIDE = {
  list_games: "Next: get_turn_brief(game_id, side). Record your plan with agent_notes so it is repeated in later results.",
  get_turn_brief: "Next: query only what you need (find_targets, search_rules, get_stratagems now=true), then stage everything in ONE propose_changes.",
  propose_changes: "Next: tell the player what you proposed and wait with get_events_since(since_revision). Never commit_move without explicit approval.",
  propose_move: "Next: tell the player and wait with get_events_since. Prefer one propose_changes per phase.",
  propose_location: "Next: tell the player and wait with get_events_since.",
  plan_move: "Pass placement.moves to propose_changes as they are. complete false with continue: call plan_move again with {game_id, continue} to carry the search on; without continue, take the best placement, or try a nearer target or fewer conditions.",
  plan_arrival: "Pass placement.changes to propose_changes as they are. complete false with continue: call plan_arrival again with {game_id, continue} to carry the search on; without continue, take the best placement.",
  propose_deployment: "Next: tell the player and wait with get_events_since.",
  commit_move: "Resolved as the player said. After an approval, continue with the next step of the phase, or get_turn_brief; after a rejection, ask what they want instead.",
  get_events_since: "If the player moved your units or applied damage, re-check (get_turn_brief) before acting.",
  find_targets: "Counts use equipped weapons and per-model line of sight. Check abilities (search_rules event=['select_to_shoot']) and stratagems before proposing damage.",
  check_visibility: "Visibility is per model; cover applies to a model's shots only if every target model it sees is in cover.",
  get_datasheet: "Abilities include full numbers; search_rules shows which apply in the current situation.",
  search_rules: "Rules come from the unit's abilities, its weapons, army and detachment rules and stratagems; check CP before using stratagems.",
  get_stratagems: "One use of each stratagem per phase; check CP in get_turn_brief.",
  objective_control: "Objectives are terrain-area footprints; any overlap counts. Plan moves to contest or hold them.",
  get_roster: "Per-model loadouts are on the game units (get_unit).",
  agent_notes: "Notes repeat in the readme of matching results. Scope with phases/tools/units/turns; empty scope = always."
};
function noteMatches(note, ctx) {
  const tools2 = (note.tools || []).flatMap((t) => NOTE_TOOL_GROUPS[t] || [t]);
  if (tools2.length && !tools2.includes(ctx.tool)) return false;
  if ((note.phases || []).length && !note.phases.includes(ctx.phase)) return false;
  if ((note.turns || []).length && ctx.turn && !note.turns.includes(ctx.turn)) return false;
  if ((note.units || []).length) {
    const names = (ctx.units || []).map((x) => normName(x));
    if (!note.units.some((u) => names.some((n) => n.includes(normName(u))))) return false;
  }
  return true;
}
function buildReadme(ctx) {
  const lines = [], st = ctx.state, t = st?.turn;
  const side = ctx.side || null;
  const turn = t && side ? t.active === side ? "yours" : "opponents" : null;
  const muster = !!st && musterActive(st);
  const dep = st && !muster && deploymentStatus(st);
  if (muster) return ["Muster \xB7 players are choosing armies and the map in the app; wait with get_events_since."];
  if (dep?.active && Array.isArray(st.units)) {
    const nm = (x) => sideName(st, x);
    lines.push(`Deployment \xB7 ${nm(dep.attacker)} attacker, ${nm(dep.defender)} defender${side ? " \xB7 you are " + nm(side) + " (" + side + ")" : ""}`);
    const empty = side ? (dep.emptyTransports?.[side] || []).map((id) => st.units.find((u) => u.id === id)?.name).filter(Boolean) : [];
    if (empty.length) lines.push("Dedicated transport(s) with no unit embarked: " + empty.join(", ") + ". Each must start with a unit embarked (location action 'embark', transport_id).");
    if (dep.done) lines.push("All units placed; players roll off in the app for the first turn (highest goes first).");
    else if (side && dep.next === side) lines.push(`Your turn to place ONE unit (${dep.remaining[side].length} left): propose_deployment {unit, action:'deploy', x, y} wholly inside your deployment zone (or action:'reserves'), then wait for approval. TITANIC units count as two placements.`);
    else lines.push(`${nm(dep.next)} places next (${dep.remaining[dep.next]?.length ?? 0} left)` + (side ? "; wait with get_events_since." : "."));
  } else if (t) lines.push(`Round ${t.round} \xB7 ${sideName(st, t.active)} turn \xB7 ${PHASE_LABEL[t.phase] || t.phase}${side ? " \xB7 you are " + sideName(st, side) + " (" + (turn === "yours" ? "your turn" : "opponent's turn") + ")" : ""}`);
  if (t?.visit) {
    const f = t.visit.from;
    lines.push(`Correction visit: the player went back to ${PHASE_LABEL[t.phase] || t.phase} to adjust the board; it returns to Round ${f.round} \xB7 ${sideName(st, f.active)} turn \xB7 ${PHASE_LABEL[f.phase] || f.phase} next. Moves logged as corrections are adjustments, not new moves.`);
  }
  const notes = (ctx.notes || []).filter((n) => noteMatches(n, { tool: ctx.tool, phase: t?.phase, turn, units: ctx.units }));
  for (const n of notes) lines.push("\u{1F4CC} " + n.text);
  const g = t && !muster && !dep?.active && PHASE_GUIDE[t.phase];
  if (g && (turn || t.active)) lines.push(g[turn || "yours"]);
  const cpo = side && t?.phase === "command" ? (ctx.cpOffers || []).filter((o) => !o.auto) : [];
  if (cpo.length) lines.push("CP rules to consider: " + cpo.map((o) => `${o.rule?.name || o.rule} +${o.cp} CP (${o.reason})`).join("; ") + " \u2014 propose {op:'cp', side, delta, reason, rule, key} if it applies");
  const mine = side ? (ctx.warnings || []).filter((w) => w.side === side) : [];
  if (mine.length) lines.push("Your units with warnings: " + mine.slice(0, 3).map((w) => `${w.unit} (${w.text})`).join("; ") + (mine.length > 3 ? ` and ${mine.length - 3} more` : ""));
  if (TOOL_GUIDE[ctx.tool]) lines.push(TOOL_GUIDE[ctx.tool]);
  if (st && !(ctx.notes || []).length && ["get_turn_brief", "list_games"].includes(ctx.tool)) lines.push("Tip: save your strategy with agent_notes (e.g. {text:'Push the top flank', tools:['move']}) and it will be repeated when relevant.");
  return lines;
}

// js/engine/attack.js
function parseDice(expr) {
  const s = String(expr ?? "").trim().toUpperCase().replace(/\s+/g, "");
  if (!s || s === "-") return null;
  const m = s.match(/^(\d*)D(\d+)(?:\+(\d+))?$/);
  if (m) return { n: Number(m[1] || 1), sides: Number(m[2]), plus: Number(m[3] || 0) };
  const k = s.match(/^\d+$/);
  return k ? { n: 0, sides: 0, plus: Number(s) } : null;
}
var diceFixed = (expr) => {
  const d = parseDice(expr);
  return d && !d.n ? d.plus : null;
};
function kwApplies(cond, targetKw) {
  if (!cond) return true;
  const neg = /^non-/i.test(cond), list = cond.replace(/^non-/i, "").split("/").map((x) => x.trim().toUpperCase());
  const has = list.some((k) => targetKw.includes(k));
  return neg ? !has : has;
}
function weaponRules(w, targetKeywords = []) {
  const tk = targetKeywords.map((k) => String(k).toUpperCase()), out = { critWoundsVs: [] };
  for (const raw of w?.kw || w?.keywords || []) {
    const [head, cond] = String(raw).split(/:\s*/);
    if (!kwApplies(cond, tk)) continue;
    const e = keywordEffect(head);
    if (!e) continue;
    if (e.effect === "critWoundsVs") {
      if (e.value.keyword.split("/").some((x) => tk.includes(x.trim()))) out.critWoundsVs.push(e.value);
    } else if (e.effect === "perFiveAttacks") out.perFiveAttacks = Number(e.value === true ? 1 : e.value) || 1;
    else out[e.effect] = e.value;
  }
  return out;
}
var CHAR_ORDER = ["mul", "add", "div", "sub"];
function modifyCharacteristic(base, changes = [], limit = {}) {
  if (base == null || !Number.isFinite(Number(base))) return base ?? null;
  const cs = (changes || []).filter((c) => c && Number.isFinite(Number(c.v)));
  let v = Number(base);
  for (const c of cs) if (c.op === "set") v = Number(c.v);
  if (v === 0 && cs.some((c) => c.op === "set")) return 0;
  for (const op of CHAR_ORDER) for (const c of cs) if (c.op === op) {
    const n = Number(c.v);
    v = op === "mul" ? v * n : op === "add" ? v + n : op === "div" ? n ? v / n : v : v - n;
  }
  v = Math.ceil(v - 1e-9);
  if (limit?.min != null) v = Math.max(limit.min, v);
  if (limit?.max != null) v = Math.min(limit.max, v);
  return v;
}
function ignoreWoundsOn(sheet, unit) {
  const names = KW.filter((x) => x.effect === "ignoreWounds").map((x) => x.name.replace(/[.*+?^${}()|[\]\\]/g, "\\$&"));
  if (!names.length) return null;
  const re = new RegExp("(?:" + names.join("|") + ")\\s*(\\d)\\+", "gi");
  const texts = [...(sheet?.abilities || []).map((a) => (a.name || "") + " " + (a.summary || a.text || "")), ...(unit?.effects || []).map((e) => e.label || "")];
  let best = null;
  for (const t of texts) for (const m of t.matchAll(re)) best = Math.min(best ?? 7, Number(m[1]));
  return best;
}

// js/engine/rules.js
function applyWounds(state2, u, amount, opts = {}) {
  upgradeUnit(u);
  let left = Math.max(0, Math.floor(Number(amount) || 0));
  const removed = [];
  let slain = 0;
  const W = (m) => Number(opts.wounds ?? maxWounds(u, m) ?? 1) || 1;
  u.models.forEach((m) => {
    if (m.wounds == null) m.wounds = W(m);
  });
  const perShot = opts.damage ? Math.max(1, Math.floor(opts.damage)) : null;
  const pick = () => {
    if (Number.isInteger(opts.model) && u.models[opts.model] && !u.models[opts.model].slain) return opts.model;
    const wounded = u.models.findIndex((m) => !m.slain && m.wounds < W(m));
    if (wounded >= 0) return wounded;
    for (let i = u.models.length - 1; i >= 0; i--) if (!u.models[i].slain) return i;
    return -1;
  };
  const kill = (i) => {
    if (opts.defer) {
      u.models[i].slain = true;
      u.models[i].wounds = 0;
      slain++;
    } else removed.push(...removeModels(state2, u, [i], { silent: true }));
  };
  if (perShot) {
    for (let k = 0; k < left; k++) {
      const i = pick();
      if (i < 0) break;
      const m = u.models[i];
      m.wounds -= perShot;
      if (m.wounds <= 0) kill(i);
    }
  } else {
    while (left > 0) {
      const i = pick();
      if (i < 0) break;
      const m = u.models[i], take = Math.min(left, m.wounds);
      m.wounds -= take;
      left -= take;
      if (m.wounds <= 0) kill(i);
    }
  }
  const destroyed = !u.models.length;
  if (destroyed) destroyUnit(state2, u, { silent: true });
  const remaining = u.models.filter((m) => !m.slain).length;
  log(state2, { kind: "damage", unit: u.id, name: u.name, amount: Number(amount), damage: perShot, removed: removed.length, slain: slain || void 0, destroyed });
  return { removed: removed.length, slain, remaining, destroyed, wiped: !destroyed && remaining === 0 };
}
function removeSlain(state2, u) {
  const idx = (u.models || []).map((m, i) => m.slain ? i : -1).filter((i) => i >= 0);
  return idx.length ? removeModels(state2, u, idx) : [];
}
function removeModels(state2, u, indexes, opts = {}) {
  upgradeUnit(u);
  const sorted = [...new Set(indexes.map(Number))].filter((i) => i >= 0 && i < u.models.length).sort((a, b) => b - a);
  const out = [];
  for (const i of sorted) {
    const [m] = u.models.splice(i, 1);
    if (u.origin?.models) u.origin.models.splice(i, 1);
    if (Array.isArray(u.routes) && u.routes.length === u.models.length + 1) u.routes.splice(i, 1);
    if (Array.isArray(u.moveCostAt) && u.moveCostAt.length === u.models.length + 1) u.moveCostAt.splice(i, 1);
    const c = { ...m, removedRound: state2.turn?.round, removedPhase: state2.turn?.phase };
    delete c.slain;
    u.casualties.push(c);
    out.push(m);
  }
  u.modelCount = u.models.length;
  if (!opts.silent) {
    log(state2, { kind: "casualties", unit: u.id, name: u.name, removed: out.length, models: [...out].sort((a, b) => a.mid - b.mid).map((m) => modelLabel(u, m)) });
    if (!u.models.length) destroyUnit(state2, u, { silent: true });
  }
  return out;
}
function removeModelsById(state2, u, mids) {
  upgradeUnit(u);
  const idx = [...new Set((mids || []).map(Number))].map((id) => {
    const i = u.models.findIndex((m) => m.mid === id);
    if (i < 0) throw Error("No model #" + id + " in " + u.name);
    return i;
  });
  return removeModels(state2, u, idx);
}
function removeModelCount(state2, u, count) {
  const n = Math.min(u.models.length, Math.max(0, Math.floor(count)));
  return removeModels(state2, u, Array.from({ length: n }, (_, k) => u.models.length - 1 - k));
}
function reviveModel(state2, u) {
  const m = u.casualties?.pop();
  if (!m) throw Error("No casualties to return");
  delete m.removedRound;
  delete m.removedPhase;
  m.wounds = maxWounds(u, m) || Number(m.wounds) || 1;
  u.models.push(m);
  u.modelCount = u.models.length;
  if (u.locationState === "destroyed") u.locationState = u.destroyedFrom || "deployed";
  if (u.origin?.models) u.origin.models.push(modelCenter(u, m));
  const c = modelCenter(u, m), here = [c.x, c.y, u.angle ?? 0];
  if (Array.isArray(u.routes) && u.routes.length === u.models.length - 1) u.routes.push([here, [...here]]);
  if (Array.isArray(u.moveCostAt) && u.moveCostAt.length === u.models.length - 1) u.moveCostAt.push([Math.round(c.x * 100) / 100, Math.round(c.y * 100) / 100]);
  log(state2, { kind: "revive", unit: u.id, name: u.name });
  return m;
}
function destroyUnit(state2, u, opts = {}) {
  if (u.locationState !== "destroyed") u.destroyedFrom = u.locationState;
  for (const v of state2.units) if (String(v.transportId) === String(u.id) && v.locationState === "embarked") v.needsEmergencyDisembark = true;
  u.casualties ??= [];
  u.casualties.push(...u.models.map((m) => ({ ...m, removedRound: state2.turn?.round, removedPhase: state2.turn?.phase })));
  u.models = [];
  u.modelCount = 0;
  u.locationState = "destroyed";
  u.destroyedRound = state2.turn?.round;
  u.destroyedBy = opts.by || null;
  if (!opts.silent) log(state2, { kind: "destroyed", unit: u.id, name: u.name });
  return u;
}
function restoreUnit(state2, u) {
  if (u.locationState !== "destroyed") return u;
  u.models = (u.casualties || []).map((m) => ({ ...m, wounds: maxWounds(u, m) || Number(m.wounds) || 1 }));
  u.models.forEach((m) => {
    delete m.removedRound;
    delete m.removedPhase;
  });
  u.casualties = [];
  u.modelCount = u.models.length;
  u.locationState = u.destroyedFrom || "deployed";
  delete u.destroyedRound;
  for (const v of state2.units) if (String(v.transportId) === String(u.id)) delete v.needsEmergencyDisembark;
  resetOrigin(u);
  log(state2, { kind: "restored", unit: u.id, name: u.name });
  return u;
}
var STRAT_PHASES = ["command", "movement", "shooting", "charge", "fight", "any"];
var upper = (x) => String(x || "").toUpperCase().replace(/[-_]+/g, " ").replace(/[’']/g, "'").trim();
var slug = (t) => String(t || "").trim().toLowerCase().replace(/\s+/g, "-");
function factionKey(name) {
  const n = slug(name);
  if (!n) return null;
  for (const [key, f] of Object.entries(VOCAB?.factions || {})) if (key === n || slug(f.name) === n || (f.aliases || []).map(slug).includes(n)) return key;
  return null;
}
var sideFaction = (state2, side) => {
  const r = state2?.rosters?.[side];
  return r ? factionKey(r.subfaction) || factionKey(r.faction) || slug(r.faction) || null : null;
};
function stratFaction(sheet) {
  const fk = (sheet?.faction_keywords || []).map(upper);
  for (const [key, f] of Object.entries(VOCAB?.factions || {})) if ((f.keywords || []).some((k) => fk.includes(upper(k)))) return key;
  return factionKey(sheet?.faction) || sheet?.faction || null;
}
function stratKeywords(sheet, unit) {
  const set = /* @__PURE__ */ new Set();
  for (const k of [...sheet?.keywords || [], ...sheet?.faction_keywords || [], ...unit?.keywords || []]) set.add(upper(k));
  if (sheet?.name) set.add(upper(sheet.name));
  if (sheet?.slug) set.add(upper(sheet.slug));
  return set;
}
function stratEligible(s, kw) {
  if ((s.target_none || []).some((k) => kw.has(upper(k)))) return false;
  const any = s.target_any || [];
  return !any.length || any.some((g) => String(g).split("+").every((k) => kw.has(upper(k))));
}
function filterStratagems(strats, opts = {}) {
  const list = (v) => {
    const a = v == null ? [] : (Array.isArray(v) ? v : String(v).split(",")).map((x) => String(x).trim().toLowerCase()).filter(Boolean);
    return a.length ? a : null;
  };
  const dets = list(opts.detachment), tags = list(opts.tags), phase = opts.phase ? String(opts.phase).toLowerCase() : null;
  const coreOnly = "faction" in opts && opts.faction == null && !opts.sheet;
  const fac = opts.faction || (opts.sheet ? stratFaction(opts.sheet) : null);
  const kw = opts.sheet || opts.unit ? stratKeywords(opts.sheet, opts.unit) : null;
  const words = String(opts.q || "").toLowerCase().split(/\s+/).filter(Boolean);
  return (strats || []).filter((s) => {
    const core = s.faction === "core";
    if (coreOnly && !core) return false;
    if (fac && !core && s.faction !== fac) return false;
    if (dets && !core && !dets.includes(String(s.detachment).toLowerCase())) return false;
    if (phase && !(s.phases || []).includes(phase) && !(s.phases || []).includes("any")) return false;
    if (opts.turn && s.turn !== "either" && s.turn !== opts.turn) return false;
    if (tags && !(s.tags || []).some((t) => tags.includes(t))) return false;
    if (kw && !stratEligible(s, kw)) return false;
    if (words.length) {
      const hay = [s.name, s.when_text, s.target_text, s.summary, s.detachment, ...s.tags || []].join(" ").toLowerCase();
      const esc = (w) => w.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
      if (!words.every((w) => w.length <= 3 ? new RegExp(`(^|[^a-z0-9])${esc(w)}([^a-z0-9]|$)`).test(hay) : hay.includes(w))) return false;
    }
    return true;
  }).sort((a, b) => STRAT_PHASES.indexOf(a.phases?.[0]) - STRAT_PHASES.indexOf(b.phases?.[0]) || (a.faction === "core") - (b.faction === "core") || a.name.localeCompare(b.name));
}
var stratTurnFor = (state2, side) => state2?.turn?.active ? state2.turn.active === side ? "yours" : "opponents" : null;
var stratLine = (s) => `${s.name} (${s.cp}CP, ${s.faction === "core" ? "Core" : s.detachment}; ${(s.phases || []).join("/")}, ${s.turn}; ${(s.tags || []).join("/")}) \u2014 WHEN ${s.when_text}. TARGET ${s.target_text}. ${s.summary}`;
var T = (re) => (txt) => re.test(txt);
var RULE_VOCAB = {
  events: {
    command_phase: T(/command phase|start of (the |each )?battle round/i),
    nerve_test: T(/nerve test|leadership test|\bLd\b/i),
    normal_move: T(/normal move|ends? (a|its) move|\bmove characteristic|\+\d+"? move|\bM\b characteristic/i),
    advance: T(/(?<!(did not|didn't|not|didn’t) )advanc/i),
    fall_back: T(/fall(s|ing)? back|fall-back|desperate escape/i),
    remain_stationary: T(/stationary|did not move|no model (in it )?moved/i),
    ingress: T(/ingress|reserves|arriv(e|es|ing)|set up (anywhere|more than)/i),
    deploy: T(/deploy|infiltrat|scout|pre-battle|muster/i),
    disembark: T(/disembark/i),
    embark: T(/\bembark(?!ed)|transport capacity/i),
    select_to_shoot: T(/shoot|shooting|ranged (attack|weapon)/i),
    targeted: T(/(attacks?|that) (that )?target(s)? (this|it\b|a friendly|the unit)|is targeted|when (an )?enemy (unit )?targets|benefit of cover against|stealth|-1 to (hit|wound) .*target(ing)? (this|it)|wound is not lost|invulnerable|can't be seen/i),
    charge: T(/charg/i),
    select_to_fight: T(/melee|fight phase|selected to fight|fights first|\[(LANCE|CLEAVE|EXTRA ATTACKS)/i),
    pile_in: T(/pile[- ]?in/i),
    consolidate: T(/consolidat/i),
    destroyed: T(/destroyed|slain/i),
    objective: T(/objective/i),
    action: T(/\baction\b/i),
    end_of_turn: T(/end of (the |your |your opponent's )?(turn|fight phase|shooting phase|movement phase)/i)
  },
  conditions: {
    shaken: T(/\bshaken\b/i),
    below_half: T(/below half/i),
    below_starting: T(/below (its )?starting strength/i),
    on_objective: T(/(within range of|controll?(ing|s)?|on) (an |that |the )?objective/i),
    engaged: T(/(?<!un)engaged/i),
    unengaged: T(/unengaged/i),
    charged: T(/made a charge move|charging|if this unit charged/i),
    advanced: T(/made an advance|advanced this turn|after advancing/i),
    fell_back: T(/fell back|after falling back/i),
    stationary: T(/stationary|no model (in it )?moved more than 3"/i),
    in_cover: T(/benefit of cover|in cover|in terrain|entrenched/i),
    aura: T(/within \d+(\.\d+)?"|aura/i),
    vs_monster_vehicle: T(/MONSTER|VEHICLE/),
    vs_character: T(/CHARACTER/),
    visible: T(/visible/i),
    hidden: T(/hidden/i),
    warlord: T(/WARLORD/i),
    doctrine: T(/doctrine/i),
    once_per_battle: T(/once per battle/i),
    once_per_turn: T(/once per (turn|phase|battle round)/i),
    leading: T(/attached|leader|led by|bodyguard|support/i),
    half_range: T(/half range/i),
    damaged: T(/\bdamaged\b|wounds? remaining/i)
  },
  affects: {
    hit: T(/hit roll|to hit|\bBS\b|\bWS\b|automatically hits/i),
    wound: T(/wound roll|to wound|critical wound|anti-/i),
    ap: T(/\bAP\b/),
    damage: T(/\bdamage\b|\+\d+ D\b|\bD characteristic/i),
    attacks: T(/\+\d+ attacks?|\battacks? characteristic|\bA characteristic|attack dice|extra hits?|additional hits?/i),
    strength: T(/\bstrength\b|\+\d+ S\b/i),
    save: T(/\bsave\b|invulnerable|\bSv\b|InSv/i),
    ignore_wounds: T(/wound is not lost|ignore (a|the|each) wound/i),
    mortal_wounds: T(/mortal wound/i),
    reroll: T(/re-?roll/i),
    cover: T(/cover/i),
    move: T(/\bmove\b|\bM\b|advance roll|normal move/i),
    charge_roll: T(/charge roll/i),
    advance_roll: T(/advance roll/i),
    oc: T(/\bOC\b|objective control|secured?/i),
    leadership: T(/\bLd\b|leadership|nerve test/i),
    cp: T(/\bCP\b|command point/i),
    heal: T(/\bheal/i),
    visibility: T(/visible|can't be seen|stealth|hidden|detection/i),
    reserves: T(/strategic reserves|reserves/i),
    precision: T(/precision/i),
    ignore_cover: T(/no benefit of cover|ignor\w* cover/i)
  }
};
var PHASE_OF_EVENT = { command_phase: "command", nerve_test: "command", normal_move: "movement", advance: "movement", fall_back: "movement", remain_stationary: "movement", ingress: "movement", disembark: "movement", embark: "movement", select_to_shoot: "shooting", charge: "charge", select_to_fight: "fight", pile_in: "fight", consolidate: "fight", deploy: "deployment" };
function turnFromText(txt) {
  if (/your opponent'?s (turn|command|movement|shooting|charge|fight)/i.test(txt)) return "opponents";
  if (/\byour (turn|command|movement|shooting|charge|fight) phase|\bin your (turn|command|movement|shooting|charge|fight)/i.test(txt)) return "yours";
  return "either";
}
var LIFT_CHECKS = [
  ["pass_models", /move(?:s|d)? (?:horizontally )?through (?:enemy )?models/i],
  ["cross_dense", /move(?:s|d)? (?:horizontally )?through (?:terrain|walls|ruins)|as if (?:they|it) were not there/i],
  ["cross_solid", /move(?:s|d)? (?:horizontally )?through (?:terrain|walls|ruins)|as if (?:they|it) were not there/i],
  ["end_engaged", /\bends? (?:an? |its |their )?(?:[\w-]+ ){0,3}?(?:move|advance|fall back|charge)\b[^.;!?]*?\bwithin engagement range/i]
];
var LIFT_TYPES = [["charge", /charge move/i], ["fall_back", /fall(?:s|ing)? back/i], ["advance", /advance/i], ["move", /normal move/i], ["pile_in", /pile[- ]?in/i], ["consolidate", /consolidat/i]];
var NEGATED = /\b(?:cannot|can['\u2019]t|can not|may not|must not|never|(?:does|do) not|doesn['\u2019]t|don['\u2019]t|(?:is|are) (?:not able|unable|not allowed) to|(?:is|are)n['\u2019]t (?:able|allowed) to|unable to)\s+(?:ever\s+)?$/i;
var liftMatch = (sentence, re) => {
  const m = re.exec(sentence);
  return !!m && !NEGATED.test(sentence.slice(0, m.index));
};
function liftsFromText(txt) {
  const out = [];
  let carried = [];
  for (const sentence of String(txt).split(/(?<=[.;!?])\s+/)) {
    const own = LIFT_TYPES.filter(([, re]) => re.test(sentence)).map(([k]) => k);
    if (own.length) carried = own;
    const types = own.length ? own : carried;
    for (const [check, re] of LIFT_CHECKS) if (liftMatch(sentence, re)) for (const t of types.length ? types : [null]) out.push(t ? check + ":" + t : check);
  }
  return out;
}
function tagRule(rule) {
  if (rule._tagged) return rule;
  const body = [rule.summary, rule.text, rule.when_text, rule.target_text].filter(Boolean).join(" ");
  const txt = [rule.name, body].filter(Boolean).join(". ");
  const pick = (group) => [.../* @__PURE__ */ new Set([
    ...Object.entries(RULE_VOCAB[group]).filter(([, f]) => f(txt)).map(([k]) => k),
    ...Object.entries(PHRASES[group]).filter(([, re]) => re.test(txt)).map(([k]) => k)
  ])];
  const merge = (a, b) => [.../* @__PURE__ */ new Set([...a || [], ...b])];
  rule.events = merge(rule.events, pick("events"));
  rule.conditions = merge(rule.conditions, pick("conditions"));
  rule.affects = merge(rule.affects, pick("affects"));
  rule.lifts = merge(rule.lifts, liftsFromText(body));
  const ph = rule.events.map((e) => PHASE_OF_EVENT[e]).filter(Boolean);
  rule.phases = merge(rule.phases?.length ? rule.phases : [], rule.phases?.length ? [] : ph.length ? ph : ["any"]);
  rule.turn ??= turnFromText(txt);
  rule._tagged = true;
  return rule;
}
function advanceRerollRules(rules) {
  const re = /re-?roll[^.]*advance roll|advance roll[^.]*re-?roll/i;
  return (rules || []).filter((r) => (r.tags || []).includes("advance_reroll") || re.test([r.summary, r.text, r.when_text, r.target_text].filter(Boolean).join(" ")));
}
function weaponAbilityNames(sheet, kind) {
  const out = /* @__PURE__ */ new Set();
  const lists = kind === "ranged" ? [sheet?.ranged] : kind === "melee" ? [sheet?.melee] : [sheet?.ranged, sheet?.melee];
  for (const w of lists.flatMap((l) => l || []))
    for (const k of w.kw || w.keywords || []) {
      const base = String(k).toUpperCase().replace(/[:(].*$/, "").replace(/\s+\d.*$/, "").replace(/\s+[A-Z+-]*\d\+?$/, "").trim();
      if (base.startsWith("ANTI")) out.add("Anti-");
      else if (base) out.add(base);
    }
  return [...out];
}
function rulesForUnit(lib, sheets, opts = {}) {
  const out = [], seen = /* @__PURE__ */ new Set();
  const add = (r, src) => {
    const k = src + "|" + r.name;
    if (seen.has(k)) return;
    seen.add(k);
    out.push(tagRule({ ...r, source: src }));
  };
  const glossary = lib.rules?.core || [];
  const findCore = (name) => glossary.find((g) => String(name).toLowerCase().startsWith(g.name.toLowerCase().replace(/-$/, "")));
  const main = sheets[0];
  const faction = main ? stratFaction(main) : opts.faction;
  for (const s of sheets) {
    if (!s) continue;
    const full = lib.abilities?.[s.slug] || null;
    const abil = full ? full.map(([name, kind, summary, extra]) => ({ name, kind, summary, ...extra?.lifts ? { lifts: extra.lifts } : {} })) : s.abilities || [];
    for (const a of abil) {
      if (a.kind === "faction") continue;
      const core = !a.summary && findCore(a.name);
      add({ name: a.name, kind: a.kind || "ability", summary: a.summary || core?.summary || "", unit: s.name, ...a.lifts ? { lifts: a.lifts } : {} }, sheets.length > 1 ? s.name : "Unit");
    }
    for (const [kind, event, phase] of [["ranged", "select_to_shoot", "shooting"], ["melee", "select_to_fight", "fight"]])
      for (const w of weaponAbilityNames(s, kind)) {
        const g = findCore(w);
        if (!g) continue;
        const prev = out.find((r) => r.source === "Weapon" && r.name === g.name);
        if (prev) {
          prev.events = [.../* @__PURE__ */ new Set([...prev.events, event])];
          prev.phases = [.../* @__PURE__ */ new Set([...prev.phases.filter((p) => p !== "any"), phase])];
          continue;
        }
        add({ ...g, kind: "weapon", events: [event], phases: [phase], turn: g.name === "Heavy" ? "yours" : void 0 }, "Weapon");
      }
  }
  for (const r of lib.rules?.factions?.[faction]?.army || []) add({ ...r, kind: "army" }, "Army");
  for (const d of detachmentList(opts.detachment)) {
    const det = lib.rules?.detachments?.[faction]?.[d];
    if (det) add({ ...det, kind: "detachment" }, d);
  }
  for (const s of filterStratagems(lib.strats || [], { sheet: main, faction, detachment: opts.detachment || null })) add({ ...s, kind: "stratagem" }, s.faction === "core" ? "Core" : s.detachment);
  return out;
}
var CP_NUM = { a: 1, an: 1, one: 1, two: 2, three: 3 };
var CP_GAIN = /\b(?:re)?gains?\s+(?:an?\s+(?:additional|extra)\s+)?(\d+|one|two|three|an|a)\s?(?:additional\s+|extra\s+)?(?:CP|command\s+points?)\b/i;
var ruleText = (rule) => String(rule?.summary || rule?.text || "");
var CP_WARLORD = /\bif (?:your warlord has this ability|(?:a|the) model with this ability is your warlord|this model is your warlord)\b/i;
var CP_TIMING = /\b(?:at|in|during)\s+(?:the\s+)?(?:start\s+of\s+)?(?:each\s+of\s+your|each|every|the|your)\s+(?:battle\s+rounds?|command\s+phases?)\b/gi;
var CP_CONDITIONAL = /\b(?:if|unless|while|whilst|when(?:ever)?|only|each time|for each|provided|roll(?:s|ed)?|D\d+|can(?:not)?|may|instead|opponents?|except)\b/i;
var CP_OTHER_SUBJECT = /\b(?:opponents?|opposing (?:player|army)|enemy)\s*$/i;
function cpRule(rule) {
  const text = ruleText(rule);
  if (rule?.cp && typeof rule.cp === "object" && Number(rule.cp.gain)) {
    const when2 = ["round_start", "your_command"].includes(rule.cp.when) ? rule.cp.when : "other";
    return { cp: Number(rule.cp.gain), when: when2, condition: rule.cp.condition ?? null, text };
  }
  const m = text.match(CP_GAIN);
  if (!m) return null;
  const cp = Number(m[1]) || CP_NUM[m[1].toLowerCase()] || 1;
  const dot = text.lastIndexOf(". ", m.index), from = dot < 0 ? 0 : dot + 2, stop = text.indexOf(". ", m.index);
  const sentence = text.slice(from, stop < 0 ? text.length : stop + 1), at2 = m.index - from;
  const timing = sentence.replace(/\buntil (?:the )?(?:end of )?(?:your |the |their )?(?:next |following )?[^.,;]*/gi, "");
  const when = /\bstart of (?:each|the|every) battle round\b/i.test(timing) ? "round_start" : /\b(?:your|each of your) command phases?\b/i.test(timing) ? "your_command" : "other";
  const before = sentence.slice(0, at2), lead = before.slice(before.lastIndexOf("; ") + 1), after = sentence.slice(at2 + m[0].length);
  if (CP_OTHER_SUBJECT.test(before)) return null;
  let condition = null;
  const judged = /\bD\d\b|\broll\b|\bon an? \d\+|\b(?:can|may)\b/i.test(sentence) || /\b(?:if|while|when(?:ever)?|for each|each time|provided|unless)\b/i.test(after);
  if (judged) condition = sentence;
  else if (CP_WARLORD.test(lead)) condition = "warlord_has";
  else {
    const c = lead.match(/\b(?:if|while|when(?:ever)?|each time|provided)\b[^,;]*/i);
    if (c) condition = c[0].trim().replace(/^./, (x) => x.toUpperCase());
  }
  if (!condition && /\bonce per (?:battle|game)\b(?!\s+round)/i.test(text)) condition = "Once per battle";
  if (condition === null || condition === "warlord_has") {
    let own = before + " " + after;
    if (condition === "warlord_has") own = own.replace(CP_WARLORD, " ");
    own = own.replace(CP_TIMING, " ");
    const rest = text.slice(0, from) + " " + text.slice(from + sentence.length);
    if (!/^[\s,.;:]*(?:you\b)?[\s,.;:]*$/i.test(own)) condition = sentence.trim();
    else if (CP_CONDITIONAL.test(rest) || CP_GAIN.test(rest) || /\bCP\b|command points?/i.test(rest)) condition = text.trim();
  }
  return { cp, when, condition, text };
}
function cpCostRule(rule) {
  const text = ruleText(rule);
  const hit = /\bcosts?\s+(?:\d+|one)\s?(?:CP\s+)?(?:less|more|fewer)\b|\bfor\s+(?:\d+|one)\s?CP\s+(?:less|more)\b/i.test(text) || /\b(?:reduc|increas|lower|rais)\w*\s+(?:the\s+|its\s+|their\s+|that\s+)?(?:\w+'s\s+)?CP\s+cost/i.test(text) || /\bCP\s+cost\b[^.;]*\b(?:reduced|increased)\b/i.test(text);
  return hit ? { text } : null;
}
function sideCpRules(state2, side, lib, sheetsOf) {
  const out = [], seen = /* @__PURE__ */ new Set();
  const add = (r, source, kind) => {
    const k = normName(r?.name);
    if (!r || !k || seen.has(k)) return;
    seen.add(k);
    out.push({ ...r, kind: r.kind || kind, source });
  };
  const units = (state2?.units || []).filter((u) => u.side === side && u.locationState !== "destroyed");
  const sheetList = (u) => [].concat(sheetsOf && sheetsOf(u) || []).filter(Boolean);
  const faction = sideFaction(state2, side) || stratFaction(units.map((u) => sheetList(u)[0]).find(Boolean)) || null;
  const dets = lib?.rules?.detachments?.[faction] || {};
  const mine = detachmentList(playerSetup(state2, side).detachment);
  for (const r of lib?.rules?.factions?.[faction]?.army || []) add(r, "Army", "army");
  for (const d of mine) if (dets[d]) add(dets[d], d, "detachment");
  const order = [...mine.filter((d) => dets[d]), ...Object.keys(dets).filter((d) => !mine.includes(d))];
  for (const u of units) {
    if (!u.enhancement) continue;
    for (const d of order) {
      const e = (dets[d].enhancements || []).find((x) => normName(x.name) === normName(u.enhancement));
      if (e) {
        add({ ...e, unit: u.name }, "Enhancement (" + u.name + ")", "enhancement");
        break;
      }
    }
  }
  for (const u of units) for (const a of unitAbilities(lib, sheetList(u))) if (a.kind !== "faction") add({ ...a, unit: u.name }, u.name, "ability");
  return out;
}
function unitAbilities(lib, sheets) {
  return sheets.flatMap((s) => {
    const full = lib?.abilities?.[s.slug];
    return full ? full.map(([name, kind, summary]) => ({ name, kind, summary })) : s.abilities || [];
  });
}
function warlordHas(state2, side, name, lib, sheetsOf) {
  const w = (state2?.units || []).find((u) => u.side === side && u.warlord && u.locationState !== "destroyed");
  if (!w) return false;
  return unitAbilities(lib, [].concat(sheetsOf && sheetsOf(w) || []).filter(Boolean)).some((a) => normName(a.name) === normName(name));
}
var WHOSE = "(?:the |your |your opponent's |each |either player's |a |that )?";
var TURN_END = new RegExp("end of " + WHOSE + "turn", "i");
var PHASE_END = new RegExp("end of (?:[^\\s.,;]+ ){0,2}(?:command|movement|shooting|charge|fight) phase", "i");
function queryRules(rules, q = {}) {
  const list = (v) => v == null ? null : [].concat(v).filter(Boolean);
  const list2 = (v) => list(v)?.map(canonicalTag) ?? null;
  const ev = list2(q.event), co = list2(q.condition), af = list2(q.affects);
  const words = String(q.text || "").toLowerCase().split(/\s+/).filter(Boolean);
  return rules.filter((r) => {
    tagRule(r);
    if (ev && !r.events.some((e) => ev.includes(e))) return false;
    if (co && !r.conditions.some((c) => co.includes(c))) return false;
    if (af && !r.affects.some((a) => af.includes(a))) return false;
    if (q.phase && !(r.phases.includes(q.phase) || !q.phaseOnly && r.phases.includes("any"))) return false;
    if (q.turn && r.turn !== "either" && r.turn !== q.turn) return false;
    if (words.length) {
      const hay = [r.name, r.summary, r.when_text, r.target_text, r.source].join(" ").toLowerCase();
      if (!words.every((w) => hay.includes(w))) return false;
    }
    return true;
  });
}
var UNCHECKED = /\b(if|while|unless|until|whilst|wholly within|within \d|within (?:[\w-]+ )?range|objective|shaken|below (?:its )?(?:starting|half)|destroyed|once per|selected|greater than|less than|more than|lower than|higher than|strength|toughness|characteristic|engagement range|visible)\b/i;
var UNCHECKED_SOURCE = UNCHECKED.source;
function ruleCondition(text, ctx = {}) {
  let t = " " + String(text || "").replace(/\s+/g, " ") + " ";
  const no = { ok: false, when: null }, cut = (m2) => {
    t = t.replace(m2, " ");
  }, open = [];
  const turn = ctx.turn, side = ctx.side, mine = turn?.active && side ? turn.active === side : null;
  let m;
  if (m = t.match(/\b(?:in|during) (your opponent's|your|either player's|each|the) (command|movement|shooting|charge|fight) phase\b/i)) {
    if (turn?.phase) {
      if (turn.phase !== m[2].toLowerCase()) return no;
      if (/^your$/i.test(m[1]) && mine === false) return no;
      if (/opponent/i.test(m[1]) && mine === true) return no;
      cut(m[0]);
    }
  }
  if (/\branged attacks?\b/i.test(t) && !/\bmelee\b/i.test(t) && ctx.melee) return no;
  if (/\bmelee attacks?\b/i.test(t) && !/\branged\b/i.test(t) && ctx.melee === false) return no;
  if (m = t.match(/\bwhile this model is leading a unit\b/i)) {
    if (!ctx.leading) return no;
    cut(m[0]);
  }
  if ((m = t.match(/\buntil the end of the (?:phase|turn)\b/i)) && ctx.used) cut(m[0]);
  if (m = t.match(/\b(?:made )?within half range\b/i)) {
    if (ctx.halfRange === false) return no;
    if (ctx.halfRange) cut(m[0]);
    else open.push("within half range");
  }
  if (m = t.match(/\b(?:targets?|targeting|against) (?:an? |one )?((?:[A-Z][A-Z-]+ )*[A-Z][A-Z-]+(?: (?:or|and) (?:[A-Z][A-Z-]+ )*[A-Z][A-Z-]+)*) units?\b/)) {
    const want = m[1].split(/ (?:or|and) /).map((x) => x.trim().toUpperCase()), have = (ctx.targetKeywords || []).map((x) => String(x).toUpperCase());
    if (have.length) {
      if (!want.some((k) => have.includes(k))) return no;
      cut(m[0]);
    } else open.push("the target is " + want.join(" or "));
  }
  if (ctx.attackerKeywords) for (const s of t.matchAll(/\b(?:([a-z]+(?:-[a-z]+)*) )?((?:[A-Z][A-Z-]+ )*[A-Z][A-Z-]+(?: (?:and|or) (?:[A-Z][A-Z-]+ )*[A-Z][A-Z-]+)*) (?:units? |models? )?(?:get|gets|have|has|can|add|adds)\b/g)) {
    const before = t.slice(0, s.index) + (s[1] ? s[1] + " " : "");
    if (/\b(?:targets?|targeting|against|attacking|by|from|of)\s+(?:(?:an?|one|the)\s+)?$/i.test(before)) continue;
    const want = s[2].split(/ (?:and|or) /).map(upper), have = (ctx.attackerKeywords || []).map((x) => String(x).toUpperCase());
    if (have.length) {
      if (!want.some((k) => have.includes(k) || k.split(" ").every((x) => have.includes(x)))) return no;
    } else open.push("the unit is " + want.join(" or "));
    if (s[1] && !/^(?:friendly|enemy|your|the|all|each|other|any|an?|one|and|or)$/i.test(s[1])) open.push("it is " + s[1] + " " + s[2]);
    break;
  }
  if (/\broll (?:one |a |two |either one or two )?D6\b[^.]*:/i.test(t)) open.push("the D6 roll gives it");
  const eff = (label2) => (ctx.attacker?.effects || []).some((e) => String(e.label).toLowerCase() === label2);
  for (const [re, label2] of [[/\b(?:if|while) this unit (?:remained stationary|did not move)[^,.]*/i, "remained stationary"], [/\b(?:if|while) this unit (?:advanced)[^,.]*/i, "advanced"], [/\b(?:if|while|on a turn in which) this unit (?:made a charge move|charged)[^,.]*/i, "charged"]])
    if ((m = t.match(re)) && eff(label2)) cut(m[0]);
  const clause = t.split(/[,.;]/).find((x) => UNCHECKED.test(x));
  return { ok: true, when: open[0] ?? (clause ? clause.trim().replace(/^(?:if|while|whilst)\s+/i, "") : null) };
}
var CHAR_KEY = { attacks: "A", attack: "A", a: "A", strength: "S", s: "S", ap: "AP", "armour penetration": "AP", damage: "D", d: "D", toughness: "T", t: "T" };
var CHAR_RE = /(?:^|[\s(])([+\-\u2212\u2013])\s?(\d+)\s+([Aa]ttacks?|[Ss]trength|[Tt]oughness|AP|[Dd]amage|A|S|T|D)\b/g;
var HALVE_RE = /\bhalve (?:the )?Damage\b/i;
var CHAR_NAME = "(Attacks|Strength|Toughness|Armour Penetration|AP|Damage)";
var ADD_RE = new RegExp("\\badd (\\d+) to the " + CHAR_NAME + " characteristic", "gi");
var SUB_RE = new RegExp("\\bsubtract (\\d+) from the " + CHAR_NAME + " characteristic", "gi");
var AP_BY_RE = /\b(improve|worsen) the (?:Armour Penetration|AP)\b[^.]*? by (\d+)/gi;
var TO_RE = new RegExp("(?:^|[\\s(])([+\\-\u2212\u2013])\\s?(\\d+) to (?:their|its|the|that|those|this) (?:weapons?'?s? )?" + CHAR_NAME + " characteristic", "gi");
function charChanges(t, keys = ["A", "S", "AP", "D"]) {
  const out = {};
  const push = (k, c) => {
    if (keys.includes(k)) (out[k] ||= []).push(c);
  };
  for (const m of String(t).matchAll(CHAR_RE)) push(CHAR_KEY[m[3].toLowerCase()], { op: m[1] === "+" ? "add" : "sub", v: Number(m[2]) });
  for (const m of String(t).matchAll(ADD_RE)) push(CHAR_KEY[m[2].toLowerCase()], { op: "add", v: Number(m[1]) });
  for (const m of String(t).matchAll(SUB_RE)) push(CHAR_KEY[m[2].toLowerCase()], { op: "sub", v: Number(m[1]) });
  for (const m of String(t).matchAll(TO_RE)) push(CHAR_KEY[m[3].toLowerCase()], { op: m[1] === "+" ? "add" : "sub", v: Number(m[2]) });
  for (const m of String(t).matchAll(AP_BY_RE)) push("AP", { op: /^improve$/i.test(m[1]) ? "add" : "sub", v: Number(m[2]) });
  if (HALVE_RE.test(t)) push("D", { op: "div", v: 2 });
  return Object.keys(out).length ? out : null;
}
var AGAINST_RE = /\b(?:against (?:it|this|that)|allocated to (?:it|this|that)|(?:that )?targets? (?:it|this unit|this model))\b/i;
var withoutChars = (t) => String(t).replace(CHAR_RE, " ").replace(ADD_RE, " ").replace(SUB_RE, " ").replace(TO_RE, " ").replace(AP_BY_RE, " ").replace(HALVE_RE, " ").replace(/\bcharacteristic\b/gi, " ");
function ruleAttackEffect(text, side) {
  const t = String(text || ""), e = {};
  if (side === "target") {
    if (/(-1|subtract 1)[^.]*\bwound/i.test(t)) e.wound = -1;
    if (/(-1|subtract 1)[^.]*\bhit/i.test(t)) e.hit = -1;
    const ch2 = { ...charChanges(t, ["T"]), ...AGAINST_RE.test(t) && charChanges(t, ["D"]) };
    if (Object.keys(ch2).length) e.chars = ch2;
    return e;
  }
  if (/(-1|subtract 1)[^.]*\bhit rolls?/i.test(t)) e.hit = -1;
  else if (/(\+1|add 1)[^.]*\bhit rolls?|\+1 to hit/i.test(t)) e.hit = 1;
  if (/(\+1|add 1)[^.]*\bwound rolls?|\+1 to wound/i.test(t)) e.wound = 1;
  if (/re-?roll[^.]*hit rolls? of 1/i.test(t)) e.rerollHit = "ones";
  else if (/re-?roll[^.]*\bhit roll/i.test(t)) e.rerollHit = "fails";
  if (/re-?roll[^.]*wound rolls? of 1/i.test(t)) e.rerollWound = "ones";
  else if (/re-?roll[^.]*\bwound roll/i.test(t)) e.rerollWound = "fails";
  let m;
  for (const b of t.matchAll(/\[([^\]]{2,40})\]/g)) {
    const k = keywordEffect(b[1]);
    if (k && ["critExtraHits", "critAutoWound", "critMortals"].includes(k.effect)) e[k.effect] = k.value;
    if (k?.effect === "snapShot") e.snapShot = true;
  }
  if (m = t.match(/critical hit on (?:an unmodified |a )?(?:hit roll of )?(\d)\+/i)) e.critHit = Number(m[1]);
  const ch = { ...!AGAINST_RE.test(t) && charChanges(t), .../\b(?:target|enemy (?:units?|models?))\b[^.]*\btoughness\b|\btoughness\b[^.]*\b(?:target|that unit|enemy)\b/i.test(t) && charChanges(t, ["T"]) };
  if (Object.keys(ch).length) e.chars = ch;
  return e;
}
var CHAR_OP = { add: (k, v) => "+" + v + " " + k, sub: (k, v) => "-" + v + " " + k, mul: (k, v) => "\xD7" + v + " " + k, set: (k, v) => k + " " + v, div: (k, v) => v === 2 ? "\xBD " + k : k + " \xF7" + v };
var charsText = (cs) => Object.entries(cs || {}).flatMap(([k, xs]) => xs.map((c) => CHAR_OP[c.op]?.(k, c.v) ?? "")).filter(Boolean).join(", ");
function d6Table(text) {
  const m = /\broll (?:one |a |two |either one or two )?D6\b([^.:]*):\s*/i.exec(text);
  if (!m) return null;
  const body = text.slice(m.index + m[0].length).split(/\.\s+(?=[A-Z])/)[0].replace(/\.\s*$/, "");
  const rows = body.split(/[;:]/).map((x) => /^\s*(\d)(?:\s*[-\u2013]\s*(\d)|(\+))?[:.]?\s+(.*)$/.exec(x)).filter(Boolean).map((r) => ({ range: r[1] + (r[2] ? "-" + r[2] : r[3] ? "-6" : ""), text: r[4].trim() }));
  return rows.length ? { lead: text.slice(0, m.index), rows } : null;
}
var EFFECT_TEXT = {
  hit: (v) => (v > 0 ? "+" : "") + v + " to hit",
  wound: (v) => (v > 0 ? "+" : "") + v + " to wound",
  save: (v) => (v > 0 ? "+" : "") + v + " to save",
  rerollHit: (v) => v === "ones" ? "re-roll hit rolls of 1" : "re-roll the hit roll",
  rerollWound: (v) => v === "ones" ? "re-roll wound rolls of 1" : "re-roll the wound roll",
  critExtraHits: (v) => effectName("critExtraHits", v),
  critAutoWound: () => effectName("critAutoWound"),
  critMortals: () => effectName("critMortals"),
  critHit: (v) => "critical hits on " + v + "+",
  hitOn: (v) => "\u2212" + v + " BS",
  snapShot: () => EFFECTS.snapShot(),
  chars: charsText
};
var effectText = (e) => Object.entries(e).filter(([k, v]) => v && EFFECT_TEXT[k]).map(([k, v]) => EFFECT_TEXT[k](v)).join(", ");
var conditionSteps = (e = {}) => [
  ["attacks", e.chars?.A || e.extraAttacks],
  ["hit", e.autoHit || e.hit || e.hitOn || e.snapShot || e.rerollHit || e.critExtraHits || e.critAutoWound || e.critHit],
  ["wound", e.wound || e.rerollWound || e.critMortals || e.chars?.S || e.chars?.T],
  ["save", e.save || e.chars?.AP],
  ["damage", e.chars?.D]
].filter(([, x]) => x).map(([k]) => k);
var conditionStep = (e = {}) => e.chars?.A || e.extraAttacks ? "attacks" : e.autoHit || e.hit || e.hitOn || e.snapShot || e.rerollHit || e.critExtraHits || e.critAutoWound || e.critHit ? "hit" : e.wound || e.rerollWound || e.critMortals || e.chars?.S || e.chars?.T ? "wound" : e.save || e.chars?.AP ? "save" : e.chars?.D ? "damage" : null;
var ABOUT_ATTACK = /\b(?:makes? an attack|attacks? (?:made|that targets?|against)|an attack is allocated|hit rolls?|wound rolls?|saving throws?|save rolls?|invulnerable save|damage characteristic|(?:would )?lose a wound|ballistic skill|weapon skill|critical (?:hit|wound)s?)\b/i;
var REMINDER_STEP = [[/hit rolls?|ballistic skill|weapon skill|critical hits?/i, "hit"], [/wound rolls?|critical wounds?/i, "wound"], [/saving throws?|save rolls?|invulnerable save/i, "save"], [/damage|lose a wound|allocated/i, "damage"]];
var reminderStep = (text) => REMINDER_STEP.find(([re]) => re.test(text))?.[1] ?? "hit";
var GIVES_COVER = /\b(?:has|have|gains?|gets?|receives?) (?:the )?benefit of cover\b/i;
function attackConditions(ctx = {}) {
  const { weapon: w, attacker = {}, target = {}, attackerSheet, targetSheet, melee } = ctx, out = [];
  const add = (id, label2, source, on, effect, x = {}) => {
    if (!out.some((y) => y.id === id)) out.push({ id, label: label2, source, on: !!on, effect, step: x.step ?? conditionStep(effect), steps: x.step ? [x.step] : conditionSteps(effect), summary: x.summary ?? null, kind: x.kind ?? null, when: x.when ?? null });
  };
  const tk = [...targetSheet?.keywords || target.keywords || [], ...targetSheet?.faction_keywords || []];
  const r = weaponRules(w || {}, tk), wn = w?.name || "weapon";
  const weaponAdd = (id, value, on, effect, x = {}) => add(id, effectName(id, value), wn, on, effect, { kind: "weapon", summary: EFFECTS[id](value), ...x });
  if (r.autoHit) weaponAdd("autoHit", true, true, { autoHit: true });
  if (ctx.cover && !melee && !r.ignoreCover) add("cover", label("cover"), target.name || "target", true, { hitOn: 1 }, { kind: "core", summary: "The target is in cover: one worse to hit." });
  if (r.critExtraHits) weaponAdd("critExtraHits", r.critExtraHits, true, { critExtraHits: r.critExtraHits });
  if (r.critAutoWound) weaponAdd("critAutoWound", true, true, { critAutoWound: true });
  if (r.critMortals) weaponAdd("critMortals", true, true, { critMortals: true });
  if (r.woundReroll) weaponAdd("woundReroll", true, true, { rerollWound: "fails" });
  if (r.stationaryHit && !melee) weaponAdd("stationaryHit", true, hasEffect(attacker, "Remained stationary"), { hit: 1 }, { when: hasEffect(attacker, "Remained stationary") ? null : "it remained stationary" });
  if (r.chargeWound) weaponAdd("chargeWound", true, hasEffect(attacker, "Charged"), { wound: 1 }, { when: hasEffect(attacker, "Charged") ? null : "it charged this turn" });
  for (const a of r.critWoundsVs || []) add("critWoundsVs:" + a.keyword, effectName("critWoundsVs", a), wn, true, {}, { kind: "weapon", step: "wound", summary: EFFECTS.critWoundsVs(a) + "." });
  if (r.ignoreCover) weaponAdd("ignoreCover", true, true, {}, { step: "hit" });
  for (const e of attacker.effects || []) if (e.mods && (e.mods.hit || e.mods.wound)) add("effect:" + e.label, e.label, attacker.name, true, { hit: e.mods.hit, wound: e.mods.wound }, { kind: "effect" });
  for (const e of target.effects || []) if (e.mods && (e.mods.hit || e.mods.wound || e.mods.save)) add("effect:" + e.label, e.label, target.name, true, { hit: e.mods.hit, wound: e.mods.wound, save: e.mods.save }, { kind: "effect" });
  const hardName = (a) => keywordEffect(String(a.name || "").replace(/\s*\(.*$/, ""))?.effect === "hardToHit";
  const hard = (targetSheet?.abilities || []).some(hardName) && !(target.effects || []).some((e) => e.key === "hardToHit" || e.mods?.hit < 0 && String(e.label).toLowerCase().startsWith(label("hardToHit").toLowerCase()));
  if (hard && !melee) add("hardToHit", effectName("hardToHit") + ": -1 to hit (ranged)", target.name, true, { hit: -1 }, { kind: "core" });
  for (const a of attackerSheet?.abilities || []) {
    const m = /^damaged\s+(\d+)/i.exec(a.name || "");
    if (!m) continue;
    const left = (attacker.models || []).filter((x) => !x.slain).map((x) => x.wounds).filter((x) => x != null);
    if (!left.length || Math.min(...left) > Number(m[1])) continue;
    const e = ruleAttackEffect(a.summary);
    if (conditionStep(e)) add("damaged", a.name + ": " + effectText(e), a.name, true, e, { kind: "damaged", summary: a.summary });
  }
  const side = ctx.side ?? attacker.side, tkw = tk.length ? tk : null;
  const fromText = (rules, who, kind, extra = {}) => {
    for (const a of rules || []) {
      if (/^damaged\b/i.test(a.name || "") || hardName(a)) continue;
      const text = String(a.summary || a.text || "");
      const effectOf = (t) => {
        const e2 = ruleAttackEffect(t, who);
        if (who === "attacker") {
          if (e2.critExtraHits && r.critExtraHits) delete e2.critExtraHits;
          if (e2.critAutoWound && r.critAutoWound) delete e2.critAutoWound;
        }
        return e2;
      };
      const check = (t) => ruleCondition(withoutChars(t), { turn: ctx.turn, side: who === "target" ? target.side ?? side : side, melee: !!melee, attacker, halfRange: ctx.halfRange, targetKeywords: tkw, ...extra });
      if (who === "target" && GIVES_COVER.test(text) && !/\b(?:no|not|cannot|can't|never)\b[^.]{0,20}benefit of cover|\blos(?:e|es) (?:the benefit of )?cover|\bignor/i.test(text)) {
        if (melee || r.ignoreCover) continue;
        const c2 = check(text);
        if (!c2.ok) continue;
        const have = out.find((y) => y.id === "cover");
        if (have && !have.on && !c2.when) Object.assign(have, { on: true, when: null, source: a.name, summary: text });
        if (!have) add("cover", label("cover") + (c2.when ? " \u2014 if " + c2.when : ""), a.name, !c2.when, { hitOn: 1 }, { kind: "target", summary: text, when: c2.when });
        continue;
      }
      const table = d6Table(text);
      if (table) {
        const c2 = check(table.lead);
        if (!c2.ok) continue;
        for (const row of table.rows) {
          const e2 = effectOf(row.text);
          if (!conditionStep(e2)) continue;
          const when = "the D6 roll gives " + row.range;
          add("text:" + a.name + ":row:" + row.range, a.name + " (" + row.range + "): " + effectText(e2), a.name, false, e2, { kind, summary: text || null, when });
        }
        continue;
      }
      const pick = /\b(?:select|choose) one(?: of the following)?\s*:\s*([^.]*)/i.exec(text);
      if (pick && check(text.slice(0, pick.index)).ok) {
        const opts = pick[1].split(/\s*(?:;|,|\bor\b)\s*/).map((o) => o.trim()).filter(Boolean).map((o) => [o, effectOf(o)]).filter(([, e2]) => conditionStep(e2));
        for (const [o, e2] of opts) add("text:" + a.name + ":pick:" + o, a.name + " (" + o + "): " + effectText(e2), a.name, false, e2, { kind, summary: text || null, when: "you select it" });
        if (opts.length) continue;
      }
      const e = effectOf(a.name + ": " + text);
      if (!conditionStep(e)) {
        if (!ABOUT_ATTACK.test(text) || who === "attacker" === AGAINST_RE.test(text)) continue;
        const c2 = check(text);
        const step = reminderStep(text);
        if (who === "attacker" && step === "save" && !/attacks? made by|by (?:this|that) (?:unit|model)/i.test(text)) continue;
        if (c2.ok) add("text:" + a.name + ":reminder", a.name + (c2.when ? " \u2014 if " + c2.when : ""), a.name, false, {}, { kind, step, summary: text || null, when: c2.when });
        continue;
      }
      const c = check(text);
      if (!c.ok) continue;
      add("text:" + a.name + ":" + Object.keys(e).join(","), a.name + ": " + effectText(e) + (c.when ? " \u2014 if " + c.when : ""), a.name, !c.when, e, { kind, summary: text || null, when: c.when });
    }
  };
  const attackerKeywords = [...attackerSheet?.keywords || attacker.keywords || [], ...attackerSheet?.faction_keywords || [], attackerSheet?.name].filter(Boolean).map((x) => upper(x));
  fromText(attackerSheet?.abilities, "attacker", "ability", { leading: ctx.attackerLeading ?? attacker.attachedTo != null, attackerKeywords });
  for (const g of ctx.groupSheets || []) fromText(g.sheet?.abilities, "attacker", "leader", { leading: !!g.leading, attackerKeywords });
  fromText(ctx.detachmentRules, "attacker", "detachment", { attackerKeywords });
  fromText(ctx.attackerRules, "attacker", "army", { attackerKeywords });
  fromText(ctx.stratagems, "attacker", "stratagem", { used: true, attackerKeywords });
  fromText(targetSheet?.abilities, "target", "target");
  fromText(ctx.targetStratagems, "target", "stratagem", { used: true });
  if (r.autoHit) return out.filter((c) => c.step !== "hit" || c.effect?.autoHit || c.effect?.chars?.A && !Object.keys(c.effect).some((k) => k !== "chars"));
  return out;
}
var charStep = (k, op) => ({ chars: { [k]: [{ op, v: 1 }] } });
var GENERIC = {
  attacks: [["gen:a+1", "+1 A", charStep("A", "add")], ["gen:a-1", "\u22121 A", charStep("A", "sub")], ["gen:atk+1", "+1 attack", { extraAttacks: 1 }], ["gen:atk-1", "\u22121 attack", { extraAttacks: -1 }]],
  hit: [["gen:bs+1", "+1 BS", { hitOn: -1 }], ["gen:bs-1", "\u22121 BS", { hitOn: 1 }], ["gen:hit+1", "+1 to hit", { hit: 1 }], ["gen:hit-1", "\u22121 to hit", { hit: -1 }]],
  wound: [
    ["gen:s+1", "+1 S", charStep("S", "add")],
    ["gen:s-1", "\u22121 S", charStep("S", "sub")],
    ["gen:t+1", "+1 T", charStep("T", "add")],
    ["gen:t-1", "\u22121 T", charStep("T", "sub")],
    ["gen:wound+1", "+1 to wound", { wound: 1 }],
    ["gen:wound-1", "\u22121 to wound", { wound: -1 }]
  ],
  damage: [["gen:d+1", "+1 D", charStep("D", "add")], ["gen:d-1", "\u22121 D", charStep("D", "sub")]]
};

// js/engine/routes.js
var SWEEP_INSET = 0.05;
var SWEEP_TURN_STEP = 5;
function localBase(u, m) {
  const { w, h } = modelDims(u, m), hw = w / 2, hh = h / 2;
  const kx = hw > SWEEP_INSET ? (hw - SWEEP_INSET) / hw : 0, ky = hh > SWEEP_INSET ? (hh - SWEEP_INSET) / hh : 0;
  return modelPolygon(u, { ...m, x: 0, y: 0, angle: 0 }, 0, 0, 0).map(([px, py]) => [px * kx, py * ky]);
}
function place(pts, m, x, y, angle) {
  const a = ((Number(m.angle) || 0) + Number(angle)) * Math.PI / 180, c = Math.cos(a), d = Math.sin(a);
  return pts.map(([px, py]) => [x + px * c - py * d, y + px * d + py * c]);
}
var boundsOf = (poly) => {
  let x0 = Infinity, y0 = Infinity, x1 = -Infinity, y1 = -Infinity;
  for (const [x, y] of poly) {
    x0 = Math.min(x0, x);
    y0 = Math.min(y0, y);
    x1 = Math.max(x1, x);
    y1 = Math.max(y1, y);
  }
  return { x0, y0, x1, y1 };
};
var near = (a, b) => !(a.x1 + EPS < b.x0 || b.x1 + EPS < a.x0 || a.y1 + EPS < b.y0 || b.y1 + EPS < a.y0);
function legSteps(a, b) {
  const turn = (((b[2] ?? 0) - (a[2] ?? 0)) % 360 + 540) % 360 - 180;
  const n = Math.max(1, Math.ceil(Math.abs(turn) / SWEEP_TURN_STEP - 1e-9));
  return Array.from({ length: n + 1 }, (_, i) => [a[0] + (b[0] - a[0]) * i / n, a[1] + (b[1] - a[1]) * i / n, (a[2] ?? 0) + turn * i / n]);
}
function nearestOn(poly, shape) {
  const cands = [], closest = (p, a, b) => {
    const dx = b[0] - a[0], dy = b[1] - a[1], t = Math.max(0, Math.min(1, ((p[0] - a[0]) * dx + (p[1] - a[1]) * dy) / (dx * dx + dy * dy || 1)));
    return [a[0] + t * dx, a[1] + t * dy];
  };
  for (const p of shape) for (let j2 = 0; j2 < poly.length; j2++) {
    const q = closest(p, poly[j2], poly[(j2 + 1) % poly.length]);
    cands.push([Math.hypot(q[0] - p[0], q[1] - p[1]), q]);
  }
  for (const v of poly) for (let j2 = 0; j2 < shape.length; j2++) {
    const q = closest(v, shape[j2], shape[(j2 + 1) % shape.length]);
    cands.push([Math.hypot(q[0] - v[0], q[1] - v[1]), v]);
  }
  return midpoint(cands);
}
function midpoint(cands) {
  const best = Math.min(...cands.map((c) => c[0])), pts = cands.filter((c) => c[0] <= best + 0.01).map((c) => c[1]);
  return [round2(pts.reduce((a, p) => a + p[0], 0) / pts.length), round2(pts.reduce((a, p) => a + p[1], 0) / pts.length)];
}
var CONTACT_SPLITS = 10;
function legIssues(state2, u, mi, a, b, ctx, lifted = /* @__PURE__ */ new Set(), { where = true } = {}) {
  const m = u.models?.[mi];
  if (!m) return [];
  const out = [], steps = legSteps(a, b), local = localBase(u, m);
  const polys = steps.map(([x, y, ang]) => place(local, m, x, y, ang));
  const hulls = polys.slice(1).map((p, i) => convexHull([...polys[i], ...p])), hb = hulls.map(boundsOf);
  const touches = (h, hbox, poly, pb) => near(hbox, pb) && polyDistance(h, poly) < EPS;
  const meets2 = (poly) => {
    const pb = boundsOf(poly);
    return hulls.some((h, i) => touches(h, hb[i], poly, pb));
  };
  const sweep = (i, s) => {
    const p = steps[i], q = steps[i + 1];
    return convexHull([...polys[i], ...place(local, m, p[0] + (q[0] - p[0]) * s, p[1] + (q[1] - p[1]) * s, p[2] + (q[2] - p[2]) * s)]);
  };
  const firstHit = (hit) => {
    const i = hulls.findIndex(hit);
    if (i < 0) return null;
    let lo = 0, hi = 1;
    for (let k = 0; k < CONTACT_SPLITS; k++) {
      const s = (lo + hi) / 2;
      if (hit(sweep(i, s))) hi = s;
      else lo = s;
    }
    return { order: i + hi, clear: lo ? sweep(i, lo) : polys[i], hit: sweep(i, hi) };
  };
  const reach = (poly) => {
    const pb = boundsOf(poly);
    return firstHit((h) => touches(h, boundsOf(h), poly, pb));
  };
  const contact = (poly, f = reach(poly)) => f ? nearestOn(poly, f.clear) : [round2(a[0]), round2(a[1])];
  if (!lifted.has("pass_models"))
    for (const e of state2.units || []) {
      if (e.side === u.side || !isOnTable(e)) continue;
      const all = (e.models || []).filter((em) => !em.slain).map((em) => modelPolygon(e, em));
      const bases = where ? all.filter(meets2) : all.some(meets2) ? all : [];
      if (!bases.length) continue;
      const is = { check: "pass_models", model: mi, text: `passes through ${e.name}`, against: e.name };
      if (where) {
        const [p, f] = bases.map((p2) => [p2, reach(p2)]).reduce((x, y) => (y[1]?.order ?? Infinity) < (x[1]?.order ?? Infinity) ? y : x);
        is.at = contact(p, f);
      }
      out.push(is);
    }
  if (!lifted.has("cross_dense") && !canCrossDense(u)) {
    const swept = hb.reduce((t, b2) => ({ x0: Math.min(t.x0, b2.x0), y0: Math.min(t.y0, b2.y0), x1: Math.max(t.x1, b2.x1), y1: Math.max(t.y1, b2.y1) }), boundsOf(polys[0]));
    const pcs = pieceList(ctx).filter((pc) => pc.type === "dense");
    const pts = [[0, 0], ...outlinePoints(local, 0.25)], pos = steps.map(([x, y, ang]) => place(pts, m, x, y, ang));
    pcs.forEach((pc, n) => {
      if (!near(swept, pc.b)) return;
      const is = { check: "cross_dense", model: mi, text: "crosses a dense wall", against: pc.id != null ? "dense " + pc.id : "dense #" + n };
      for (let i = 0; i + 1 < pos.length; i++) {
        if (!where) {
          if (pos[i].some((p, k) => bboxHit(pc.b, p, pos[i + 1][k]) && wallRuns(pc, p, pos[i + 1][k]).length)) {
            out.push(is);
            break;
          }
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
      if (!meets2(poly)) return;
      const is = { check: "cross_solid", model: mi, text: "crosses solid terrain", against: "solid " + n };
      if (where) is.at = contact(poly);
      out.push(is);
    });
  const W = Number(state2.board?.width), H = Number(state2.board?.height);
  if (!lifted.has("off_board") && W > 0 && H > 0) {
    const off = (h) => h.some(([x, y]) => x < -EPS || y < -EPS || x > W + EPS || y > H + EPS);
    if (hulls.some(off)) {
      const is = { check: "off_board", model: mi, text: "leaves the battlefield", against: "edge" };
      if (where) {
        const f = firstHit(off), over = ([x, y]) => Math.max(-x, -y, x - W, y - H);
        is.at = midpoint(f.hit.map((p) => [-over(p), [Math.max(0, Math.min(W, p[0])), Math.max(0, Math.min(H, p[1]))]]));
      }
      out.push(is);
    }
  }
  return out;
}
var legLegal = (state2, u, mi, a, b, ctx, lifted) => legIssues(state2, u, mi, a, b, ctx, lifted, { where: false }).length === 0;
var MIN_STEP = 0.25;
var MIN_TURN = 0.5;
var turnedFrom = (p, q) => Math.abs((((p[2] ?? 0) - (q[2] ?? 0)) % 360 + 540) % 360 - 180) > MIN_TURN;
var pt = (p, a) => [p.x, p.y, a];
var lengthOf = (r) => r.reduce((s, p, i) => i ? s + Math.hypot(p[0] - r[i - 1][0], p[1] - r[i - 1][1]) : 0, 0);
var originAngle = (u) => u.origin?.angle ?? 0;
function awayFromStart(u, mi = -1) {
  const o = u?.origin;
  if (!o || !Array.isArray(o.models) || o.models.length !== (u.models || []).length) return false;
  const wrap = (d) => Math.abs((d % 360 + 540) % 360 - 180);
  const far = (m, i) => {
    const c = modelCenter(u, m), w = o.models[i];
    return Math.hypot(c.x - w.x, c.y - w.y) > 0.05 || w.angle != null && wrap((m.angle ?? 0) + (u.angle ?? 0) - w.angle - (o.angle ?? 0)) > 0.5;
  };
  if (mi >= 0) return !!u.models[mi] && far(u.models[mi], mi);
  return wrap((u.angle ?? 0) - (o.angle ?? 0)) > 0.5 || u.models.some(far);
}
function routesOf(u) {
  const n = (u.models || []).length;
  if (Array.isArray(u.routes) && u.routes.length === n) return u.routes;
  const o = u.origin?.models, oa = originAngle(u);
  return (u.models || []).map((m, i) => {
    const now = pt(modelCenter(u, m), u.angle ?? 0);
    return [o?.length === n ? pt(o[i], oa) : now, now];
  });
}
function currentMoveCost(u) {
  if (!Number.isFinite(u.moveCost) || !Array.isArray(u.moveCostAt)) return null;
  const now = centresOf(u);
  return now.length === u.moveCostAt.length && now.every((p, i) => Math.abs(p[0] - u.moveCostAt[i][0]) < 0.011 && Math.abs(p[1] - u.moveCostAt[i][1]) < 0.011) ? u.moveCost : null;
}
function extendRoutes(u, paths) {
  const had = Array.isArray(u.routes) && u.routes.length === (u.models || []).length;
  const routes = routesOf(u).map((r, i) => [...had ? r : r.slice(0, 1), ...paths?.[i] || []]);
  routes.forEach((r, i) => {
    const now = pt(modelCenter(u, u.models[i]), u.angle ?? 0), l = r[r.length - 1];
    if (r.length > 1 && Math.hypot(l[0] - now[0], l[1] - now[1]) < MIN_STEP && !turnedFrom(l, now)) r[r.length - 1] = now;
    else r.push(now);
  });
  u.routes = routes;
}
function tidyPath(state2, u, mi, path, ctx, lifted = /* @__PURE__ */ new Set()) {
  if (path.length < 2) return path.map((p) => [...p]);
  const last = path[path.length - 1], pts = [path[0]];
  for (let i = 1; i < path.length - 1; i++) {
    const p = path[i], k = pts[pts.length - 1];
    if (Math.hypot(p[0] - k[0], p[1] - k[1]) >= MIN_STEP || turnedFrom(p, k)) pts.push(p);
  }
  pts.push(last);
  const problems = (a, b) => new Set(legIssues(state2, u, mi, a, b, ctx, lifted, { where: false }).map((i) => i.check + "|" + (i.against ?? "")));
  const out = [pts[0]];
  let anchor = 0;
  while (anchor < pts.length - 1) {
    if (legLegal(state2, u, mi, pts[anchor], last, ctx, lifted)) {
      out.push(last);
      break;
    }
    let j2 = anchor + 1, cur = problems(pts[anchor], pts[j2]);
    while (j2 + 1 < pts.length) {
      const merged = problems(pts[anchor], pts[j2 + 1]);
      if (merged.size) {
        const step = problems(pts[j2], pts[j2 + 1]);
        if (![...merged].every((k) => cur.has(k) || step.has(k))) break;
      }
      cur = merged;
      j2++;
    }
    out.push(pts[j2]);
    anchor = j2;
  }
  return out.map((p) => [...p]);
}
function moveCost(state2, u, ctx, lifted = /* @__PURE__ */ new Set()) {
  const routes = routesOf(u), o = u.origin?.models, n = (u.models || []).length;
  const models = (u.models || []).map((m, i) => {
    const route = routes[i], now = pt(modelCenter(u, m), u.angle ?? 0), from = o?.length === n ? pt(o[i], originAngle(u)) : route[0];
    if (legLegal(state2, u, i, from, now, ctx, lifted)) return { cost: Math.hypot(now[0] - from[0], now[1] - from[1]), used: "straight", legs: 1 };
    return { cost: lengthOf(route), used: "route", legs: Math.max(1, route.length - 1) };
  });
  return { cost: round2(Math.max(0, ...models.map((m) => m.cost))), models };
}
function tidyRoutes(state2, u, ctx, lifted = /* @__PURE__ */ new Set()) {
  u.routes = routesOf(u).map((r, i) => tidyPath(state2, u, i, r, ctx, lifted));
  u.moveCost = moveCost(state2, u, ctx, lifted).cost;
  u.moveCostAt = centresOf(u);
}
var MOVE_KINDS = ["move", "advance", "fall_back", "charge", "pile_in", "consolidate", "surge", "reactive", "other"];
var END_ENGAGED_KINDS = ["move", "advance", "fall_back", "reactive"];
var boxed = (poly) => ({ poly, ...boundsOf(poly) });
var boxGap = (a, b) => Math.hypot(Math.max(0, a.x0 - b.x1, b.x0 - a.x1), Math.max(0, a.y0 - b.y1, b.y0 - a.y1));
function enemyBoxes(state2, u) {
  return (state2.units || []).filter((e) => e.side !== u.side && isOnTable(e)).map((e) => {
    const models = (e.models || []).filter((em) => !em.slain).map((em) => boxed(modelPolygon(e, em)));
    const all = { x0: Math.min(...models.map((b) => b.x0)), y0: Math.min(...models.map((b) => b.y0)), x1: Math.max(...models.map((b) => b.x1)), y1: Math.max(...models.map((b) => b.y1)) };
    return { unit: e, models, ...all };
  }).filter((f) => f.models.length);
}
var inRangeOf = (own, foe) => boxGap(own, foe) <= ENGAGEMENT_RANGE + EPS && foe.models.some((b) => boxGap(own, b) <= ENGAGEMENT_RANGE + EPS && polyDistance(own.poly, b.poly) <= ENGAGEMENT_RANGE + EPS);
function startedEngaged(state2, u) {
  const o = u.origin;
  if (!o || !Array.isArray(o.models) || o.models.length !== (u.models || []).length) return false;
  const mine = u.models.map((m, i) => boxed(modelPolygon(u, { ...m, x: 0, y: 0 }, o.models[i].x, o.models[i].y, originAngle(u))));
  const foes = enemyBoxes(state2, u);
  return foes.some((f) => mine.some((p) => inRangeOf(p, f)));
}
function moveType(state2, u) {
  if (u.moveKind) return u.moveKind;
  if (u.moveMode && u.moveMode !== "move") return u.moveMode;
  const phase = state2.turn?.phase;
  if (phase === "movement") {
    if (hasEffect(u, "Advanced")) return "advance";
    if (startedEngaged(state2, u)) return "fall_back";
    return "move";
  }
  if (phase === "charge" && hasEffect(u, "Charged")) return "charge";
  return "move";
}
function moveLifts(rules, kind, ticks = []) {
  const lifted = /* @__PURE__ */ new Set(), applied = [], reminders = [];
  for (const r of rules || []) {
    const checks = [...new Set((r.lifts || []).map((tag) => String(tag).split(":")).filter(([, type]) => !type || type === kind).map(([check]) => check))];
    if (!checks.length) continue;
    const when = ruleCondition([r.name, r.summary, r.text].filter(Boolean).join(". ")).when;
    if (when && !ticks.includes(r.name)) {
      if (!reminders.some((x) => x.rule === r.name)) reminders.push({ rule: r.name, checks, when });
      continue;
    }
    for (const check of checks) {
      lifted.add(check);
      if (!applied.some((x) => x.rule === r.name && x.check === check)) applied.push({ rule: r.name, check });
    }
  }
  return { lifted, applied, reminders };
}
function moveCheck(state2, u, ctx, { rules = [], where = false } = {}) {
  const kind = moveType(state2, u), { lifted, applied, reminders } = moveLifts(rules, kind, u.moveTicks || []);
  const mc = moveCost(state2, u, ctx, lifted), routes = routesOf(u), issues = [];
  mc.models.forEach((m, i) => {
    if (m.used === "straight") return;
    const r = routes[i];
    for (let k = 0; k + 1 < r.length; k++)
      for (const is of legIssues(state2, u, i, r[k], r[k + 1], ctx, lifted, { where })) issues.push({ ...is, leg: k, text: `${is.text} (model ${i + 1}, leg ${k + 1})` });
  });
  if (!lifted.has("end_engaged") && END_ENGAGED_KINDS.includes(kind)) {
    const foes = enemyBoxes(state2, u);
    (u.models || []).forEach((m, i) => {
      const p = boxed(modelPolygon(u, m));
      for (const f of foes)
        if (inRangeOf(p, f)) issues.push({ check: "end_engaged", model: i, text: `ends within ${ENGAGEMENT_RANGE}\u2033 of ${f.unit.name} (model ${i + 1})`, against: f.unit.name });
    });
  }
  if (!lifted.has("end_terrain")) for (const text of endTerrainIssues(ctx, u, u.x, u.y, u.angle ?? 0)) issues.push({ check: "end_terrain", model: null, text });
  const al = allowance(u);
  if (al != null && mc.cost > al + EPS) issues.push({ check: "allowance", model: null, text: `${mc.cost}\u2033 is over the ${al}\u2033 allowance` });
  return {
    kind,
    allowance: al,
    cost: mc.cost,
    left: al == null ? null : round2(al - mc.cost),
    used: mc.models.some((m) => m.used === "route") ? "route" : "straight",
    legs: Math.max(1, ...mc.models.map((m) => m.legs)),
    models: mc.models,
    issues,
    applied,
    reminders
  };
}
function issueLines(chk) {
  const groups = /* @__PURE__ */ new Map();
  for (const i of chk?.issues || []) {
    const text = i.text.replace(/ \(model \d+(, leg \d+)?\)$/, ""), wall = i.check.startsWith("cross_");
    const key = i.check + "|" + (wall ? "" : i.against ?? "") + "|" + text;
    if (!groups.has(key)) groups.set(key, { check: i.check, text, against: /* @__PURE__ */ new Set(), legs: /* @__PURE__ */ new Map() });
    const g = groups.get(key);
    g.against.add(i.against);
    if (i.model == null) continue;
    const leg = i.leg == null ? "" : i.leg + 1;
    if (!g.legs.has(leg)) g.legs.set(leg, /* @__PURE__ */ new Set());
    g.legs.get(leg).add(i.model + 1);
  }
  const list = (word, set) => {
    const l = [...set].sort((a, b) => a - b), run = l.length > 2 && l[l.length - 1] - l[0] === l.length - 1;
    return l.length === 1 ? word + " " + l[0] : word + "s " + (run ? l[0] + "\u2013" + l[l.length - 1] : l.join(", "));
  };
  const WALLS = { cross_dense: (n) => `crosses ${n} dense walls`, cross_solid: (n) => `crosses ${n} pieces of solid terrain` };
  return [...groups.values()].map(({ check, text, against, legs }) => {
    const byModels = /* @__PURE__ */ new Map();
    for (const [leg, models] of legs) {
      const k = list("model", models);
      if (!byModels.has(k)) byModels.set(k, []);
      if (leg !== "") byModels.get(k).push(leg);
    }
    const where = [...byModels].map(([models, ls]) => models + (ls.length ? ", " + list("leg", ls) : "")).join("; ");
    return (against.size > 1 && WALLS[check] ? WALLS[check](against.size) : text) + (where ? " (" + where + ")" : "");
  });
}
function canCrossDense(u) {
  const k = unitKeywords(u);
  if (k.some((x) => CROSS_DENSE.includes(x))) return true;
  if (!k.length) return !u.vehicle;
  return false;
}
function canCrossSolid(u) {
  const k = unitKeywords(u);
  if (k.some((x) => CROSS_SOLID.includes(x))) return true;
  if (k.includes("FLY")) return true;
  if (!k.length) return !u.vehicle;
  return false;
}
function terrainMoveIssues(ctx, u, x, y, angle = u.angle ?? 0) {
  const issues = endTerrainIssues(ctx, u, x, y, angle);
  if (!canCrossDense(u)) {
    const from = (u.models || []).map((m) => modelCenter(u, m)), to = (u.models || []).map((m) => modelCenter(u, m, x, y, angle));
    outer: for (let i = 0; i < from.length; i++) {
      const p = [from[i].x, from[i].y], q = [to[i].x, to[i].y];
      for (const pc of pieceList(ctx)) if (pc.type === "dense" && bboxHit(pc.b, p, q) && wallRuns(pc, p, q).length) {
        issues.push("Path crosses a dense terrain piece");
        break outer;
      }
    }
  }
  if (!canCrossSolid(u)) {
    const from = (u.models || []).map((m) => modelCenter(u, m));
    const to = (u.models || []).map((m) => modelCenter(u, m, x, y, angle));
    for (let i = 0; i < from.length; i++)
      for (const s of ctx.solid)
        if (segmentPolyIntersects([from[i].x, from[i].y], [to[i].x, to[i].y], s)) {
          issues.push("Path crosses solid terrain (unit cannot move through)");
          i = from.length;
          break;
        }
  }
  return [...new Set(issues)];
}

// js/engine/firing.js
function unitVisibility(ctx, attacker, target, opts = {}) {
  const pa = modelPolygons(attacker), pt2 = modelPolygons(target);
  const eligible = (j2) => {
    const k = modelView(target, target.models[j2] || {}).keywords;
    return k.length ? k.includes("INFANTRY") || k.includes("SWARM") : !target.vehicle;
  };
  const tCover = pt2.map((q, j2) => eligible(j2) && modelInCover(ctx, q));
  const seenBy = pt2.map(() => 0);
  const models = pa.map((poly, i) => {
    const sees = [], lines = [];
    let near2 = Infinity;
    pt2.forEach((q, j2) => {
      near2 = Math.min(near2, polyDistance(poly, q));
      const s = modelSight(ctx, poly, q);
      if (s.visible) {
        sees.push(j2);
        lines.push(s.line);
        seenBy[j2]++;
      }
    });
    const clearShot = sees.some((j2) => !tCover[j2] && !modelObscured(ctx, poly, pt2[j2]));
    return { model: i, sees: sees.length, line: lines[0] || null, lines, distance: round2(near2), cover: sees.length > 0 && !clearShot };
  });
  const seeing = models.filter((m) => m.sees > 0);
  const range = opts.range;
  const carry = (i, w) => {
    const m = attacker.models[i];
    return Array.isArray(m?.gear) ? m.gear.filter((g) => modelCarries({ gear: [g] }, w.name)).length : 1;
  };
  const weapons = (opts.weapons || []).map((w) => {
    const able = seeing.filter((m) => m.distance <= w.range + EPS && carry(m.model, w) > 0);
    const half = able.filter((m) => m.distance <= w.range / 2 + EPS);
    return {
      name: w.name,
      range: w.range,
      models: able.length,
      shots: able.reduce((n, m) => n + carry(m.model, w), 0),
      halfShots: half.reduce((n, m) => n + carry(m.model, w), 0),
      coverShots: able.filter((m) => m.cover).reduce((n, m) => n + carry(m.model, w), 0)
    };
  });
  const canFire = opts.weapons?.length ? seeing.filter((m) => opts.weapons.some((w) => m.distance <= w.range + EPS && carry(m.model, w) > 0)) : null;
  return {
    attacker: attacker.name,
    target: target.name,
    range: range ?? null,
    distance: round2(unitDistance(attacker, target)),
    visible: seeing.length > 0,
    attackersEligible: canFire ? canFire.length : range == null ? seeing.length : seeing.filter((m) => m.distance <= range + EPS).length,
    attackersTotal: pa.length,
    attackersWithCover: seeing.filter((m) => m.cover).length,
    targetModelsVisible: seenBy.filter((n) => n > 0).length,
    targetModelsTotal: pt2.length,
    targetInCover: seeing.length > 0 && seeing.every((m) => m.cover),
    targetObscuredByDense: pt2.length > 0 && pt2.every((q) => ctx.dense.some((r) => polyDistance(q, r) < EPS)),
    weapons,
    models,
    note: "2D: sight runs base-to-base; terrain areas block lines passing through them and dense pieces' walls block lines crossing them (floors and low sections don't). Cover is per firing model (all models it sees are in cover): a target model is in cover if it touches a terrain area (INFANTRY/SWARM) or is obscured (no point on the firing model sees all of it past every terrain piece)."
  };
}
function meleeReach(attacker, target, weapons = [], range = ENGAGEMENT_RANGE) {
  const pa = modelPolygons(attacker), pt2 = modelPolygons(target);
  const dist = pa.map((q) => Math.min(Infinity, ...pt2.map((r) => polyDistance(q, r))));
  const models = dist.map((d, i) => [d, i]).filter(([d]) => d <= range + EPS).map(([, i]) => i);
  const carry = (i, w) => {
    const m = attacker.models[i];
    return Array.isArray(m?.gear) ? m.gear.filter((g) => modelCarries({ gear: [g] }, w.name)).length : 1;
  };
  return {
    models,
    engaged: models.length > 0,
    distance: round2(Math.min(Infinity, ...dist)),
    weapons: weapons.map((w) => {
      const able = models.filter((i) => carry(i, w) > 0);
      return { name: w.name, models: able.length, instances: able.reduce((n, i) => n + carry(i, w), 0) };
    })
  };
}

// js/engine/board.js
function objectivesFromFeatures(features = []) {
  const all = features.filter((f) => f.feature_type === "terrain_area");
  const logical = all.filter((f) => !f.geometry?.physical_component);
  const areas = (logical.length ? logical : all).map((f) => ({ id: f.feature_id, rings: rings(f.geometry) }));
  return features.filter((f) => /objective$/.test(f.feature_type) && f.geometry?.type === "Point").map((f, i) => {
    const p = f.geometry.coordinates;
    let area = areas.find((a) => a.rings.some((r) => insidePoly(p, r)));
    if (!area) {
      let best = null, bd = 1;
      for (const a of areas) for (const r of a.rings) {
        const d = pointPoly(p, r);
        if (d < bd) {
          bd = d;
          best = a;
        }
      }
      area = best;
    }
    return { id: f.feature_id || f.feature_type + "-" + i, kind: f.feature_type.replace("_objective", ""), side: f.geometry.side || null, x: p[0], y: p[1], area: area?.id || null, rings: area?.rings || null };
  });
}
var ringBoxes = /* @__PURE__ */ new WeakMap();
var boxOf = (pts) => {
  let x0 = Infinity, y0 = Infinity, x1 = -Infinity, y1 = -Infinity;
  for (const [x, y] of pts) {
    if (x < x0) x0 = x;
    if (x > x1) x1 = x;
    if (y < y0) y0 = y;
    if (y > y1) y1 = y;
  }
  return { x0, y0, x1, y1 };
};
var ringBox2 = (r) => {
  let b = ringBoxes.get(r);
  if (!b) ringBoxes.set(r, b = boxOf(r));
  return b;
};
var boxesMeet = (a, b) => a.x0 <= b.x1 + EPS && b.x0 <= a.x1 + EPS && a.y0 <= b.y1 + EPS && b.y0 <= a.y1 + EPS;
var overlapsAny = (poly, ringsList) => {
  if (!ringsList?.length) return false;
  const pb = boxOf(poly);
  return ringsList.some((r) => boxesMeet(pb, ringBox2(r)) && polyDistance(poly, r) < EPS);
};
function unitOC(u, opts = {}) {
  if (hasEffect(u, "shaken")) return 0;
  const mod = (u.effects || []).find((e) => e.mods && e.mods.oc != null);
  if (mod) return Number(mod.mods.oc);
  if (u.oc != null) return Number(u.oc);
  if (opts.datasheetOC != null) return Number(opts.datasheetOC);
  return u.vehicle ? 2 : 1;
}
function onObjective(poly, o, range = OBJECTIVE_RANGE) {
  return o.rings ? overlapsAny(poly, o.rings) : pointPoly([o.x, o.y], poly) <= range + OBJECTIVE_MARKER_MM / 25.4 / 2 + EPS;
}
function objectiveControl(state2, objectives, opts = {}) {
  const range = opts.range ?? OBJECTIVE_RANGE;
  const prev = state2.objectiveHolds || {};
  const result = objectives.map((o) => {
    const oc = { p1: 0, p2: 0 }, contributors = [];
    for (const u of state2.units) {
      if (!isOnTable(u)) continue;
      const per = unitOC(u, opts);
      const n = modelPolygons(u).filter((poly, i) => !u.models[i]?.slain && onObjective(poly, o, range)).length;
      if (n) {
        oc[u.side] += n * per;
        contributors.push({ unit: u.name, side: u.side, models: n, oc: n * per });
      }
    }
    let controller = oc.p1 > oc.p2 ? "p1" : oc.p2 > oc.p1 ? "p2" : null;
    if (!controller && prev[o.id]?.sticky && oc.p1 === 0 && oc.p2 === 0) controller = prev[o.id].side;
    return { id: o.id, kind: o.kind, x: round2(o.x), y: round2(o.y), area: o.area ?? null, method: o.rings ? "terrain area" : "3in radius (no area found)", oc, controller, contributors };
  });
  return { objectives: result, held: { p1: result.filter((r) => r.controller === "p1").length, p2: result.filter((r) => r.controller === "p2").length } };
}
function deploymentZone(features, role) {
  const f = features.find((x) => x.feature_type === role + "_deployment");
  return f ? rings(f.geometry)[0] : null;
}
function whollyWithin(u, zone, x = u.x, y = u.y, angle = u.angle ?? 0) {
  if (!zone) return null;
  return modelPolygons(u, x, y, angle).every((poly) => polyWithin(poly, zone));
}
var footprintWithin = (poly, zone) => poly.every((p) => insidePoly(p, zone) || pointPoly(p, zone) < 0.02);
var polyWithin = footprintWithin;
function deploymentIssues(state2, u, zone, { coherent = true } = {}) {
  return deploymentProblems(state2, u, zone, { coherent }).map((x) => x.text);
}
function deploymentProblems(state2, u, zone, { coherent = true } = {}) {
  const out = [], p = { x: u.x, y: u.y, angle: u.angle ?? 0 };
  if (zone && whollyWithin(u, zone, p.x, p.y, p.angle) === false) out.push({ kind: "zone", text: "not wholly within its deployment zone" });
  const e = placementError(state2, u, p, { action: "drop in", enemy: RULESET.reserves.enemyDistance });
  if (e) out.push({ kind: "placement", text: e });
  if (coherent) for (const i of coherency(state2, u).issues) out.push({ kind: "coherency", text: i });
  return out;
}
function sideRole(setup, side) {
  return setup?.players?.[side]?.role || null;
}
var boxed2 = (polys) => polys.map((poly) => {
  let x0 = Infinity, y0 = Infinity, x1 = -Infinity, y1 = -Infinity;
  for (const [x, y] of poly) {
    if (x < x0) x0 = x;
    if (x > x1) x1 = x;
    if (y < y0) y0 = y;
    if (y > y1) y1 = y;
  }
  return { poly, x0, y0, x1, y1 };
});
var anyWithin = (as, bs, d, cmp) => as.some((a) => bs.some((b) => {
  if (Math.hypot(Math.max(0, a.x0 - b.x1, b.x0 - a.x1), Math.max(0, a.y0 - b.y1, b.y0 - a.y1)) > d) return false;
  const dist = polyDistance(a.poly, b.poly);
  return cmp === "<" ? dist < d : dist <= d;
}));
function markArrival(state2, u, method, from) {
  const t = state2.turn || {}, carrier = from != null ? (state2.units || []).find((v) => String(v.id) === String(from) && isOnTable(v)) : null;
  u.arrivalMethod = method;
  u.arrival = {
    round: t.round ?? null,
    active: t.active ?? null,
    phase: t.phase ?? null,
    ...from != null ? { from: String(from) } : {},
    ...carrier ? { hull: modelPolygons(carrier).map((p) => p.map(([x, y]) => [round2(x), round2(y)])) } : {}
  };
}
var settingUp = (state2, u) => !!u?.placing || arrivedThisTurn(state2, u, true) && !awayFromStart(u);
function arrivedThisTurn(state2, u, samePhase = false) {
  const a = u?.arrival, t = state2.turn || {};
  return !!a && a.round === (t.round ?? null) && a.active === (t.active ?? null) && (!samePhase || a.phase === (t.phase ?? null));
}
var walkedOnThisTurn = (state2, v) => canonicalArrival(v?.arrivalMethod) === "deploy reserves" && arrivedThisTurn(state2, v);
var edgeDistances = (W, H) => [(q) => q[0], (q) => W - q[0], (q) => q[1], (q) => H - q[1]];
function placementError(state2, u, p, rule) {
  const W = Number(state2.board?.width || 44), H = Number(state2.board?.height || 60);
  const polys = modelPolygons(u, p.x, p.y, p.angle ?? u.angle ?? 0), points = polys.flat(), own = boxed2(polys);
  if (points.some(([x, y]) => x < -EPS || x > W + EPS || y < -EPS || y > H + EPS)) return "All models must be on the battlefield.";
  const units = state2.units;
  if (rule.action === "disembark") {
    const carrier = units.find((v) => String(v.id) === String(u.transportId) && v.locationState === "deployed");
    if (!carrier) return "Transport is not deployed.";
    const hull = modelPolygons(carrier);
    if (points.some((q) => Math.min(...hull.map((h) => pointPoly(q, h))) > rule.disembark + 1e-6)) return "Entire unit must be within " + rule.disembark + "\u2033 of transport.";
    const band = rule.edge ?? RULESET.reserves.edgeBand;
    if (walkedOnThisTurn(state2, carrier) && !edgeDistances(W, H).some((f) => points.every((q) => f(q) <= band + 1e-6)))
      return "Entire unit must be wholly within " + band + "\u2033 of one battlefield edge: its transport walked on this turn.";
    const er = rule.engage ?? ENGAGEMENT_RANGE;
    for (const v of units.filter((v2) => v2.side !== u.side && v2.locationState === "deployed"))
      if (anyWithin(own, boxed2(modelPolygons(v)), er - EPS, "<")) return "Within engagement range (" + er + "\u2033) of " + v.name + ".";
  } else {
    if (rule.action === "deploy reserves" && !edgeDistances(W, H).some((f) => points.every((q) => f(q) <= rule.edge + 1e-6)))
      return "Entire unit must be wholly within " + rule.edge + "\u2033 of one battlefield edge.";
    for (const v of units.filter((v2) => v2.side !== u.side && v2.locationState === "deployed"))
      if (anyWithin(own, boxed2(modelPolygons(v)), rule.enemy + EPS, "<=")) return "Too close to " + v.name + " (must be more than " + rule.enemy + "\u2033).";
  }
  for (const v of units.filter((v2) => v2.id !== u.id && v2.locationState === "deployed"))
    if (anyWithin(own, boxed2(modelPolygons(v)), EPS, "<")) return "Models overlap " + v.name + ".";
  return null;
}
function engagedUnits(state2, unit) {
  if (!isOnTable(unit)) return [];
  const box = (u) => {
    const p = modelPolygons(u).flat();
    return [Math.min(...p.map((q) => q[0])), Math.min(...p.map((q) => q[1])), Math.max(...p.map((q) => q[0])), Math.max(...p.map((q) => q[1]))];
  };
  const near2 = (a, b) => a[0] - b[2] <= ENGAGEMENT_RANGE + EPS && b[0] - a[2] <= ENGAGEMENT_RANGE + EPS && a[1] - b[3] <= ENGAGEMENT_RANGE + EPS && b[1] - a[3] <= ENGAGEMENT_RANGE + EPS;
  const group = attachedGroup(state2, unit).filter((m) => isOnTable(m)).map((m) => [m, box(m)]);
  return state2.units.filter((v) => {
    if (v.side === unit.side || !isOnTable(v)) return false;
    const bv = box(v);
    return group.some(([m, bm]) => near2(bm, bv) && meleeReach(m, v).engaged);
  }).map((v) => v.id);
}
function coherency(state2, u) {
  const group = attachedGroup(state2, u).filter(isOnTable);
  const polys = group.flatMap((v) => modelPolygons(v).map((poly, i) => {
    const m = v.models[i], mid = Number(m?.mid) > 0 ? Number(m.mid) : i + 1;
    return { poly, unit: v.id, mid, label: v.name + " model #" + mid, slain: m?.slain };
  }).filter((x) => !x.slain));
  const n = polys.length;
  if (n < 2) return { ok: true, issues: [], stray: [] };
  const near2 = Array(n).fill(0), nearest = Array(n).fill(Infinity);
  const issues = [];
  let worst = 0;
  for (let i = 0; i < n; i++)
    for (let j2 = i + 1; j2 < n; j2++) {
      const d = polyDistance(polys[i].poly, polys[j2].poly);
      if (d <= RULESET.coherency.range + EPS) {
        near2[i]++;
        near2[j2]++;
      }
      nearest[i] = Math.min(nearest[i], d);
      nearest[j2] = Math.min(nearest[j2], d);
      worst = Math.max(worst, d);
    }
  const stray = polys.flatMap((p, i) => near2[i] ? [] : [{ unit: p.unit, mid: p.mid, nearest: round2(nearest[i]) }]);
  const isolated = polys.map((p, i) => near2[i] ? null : p.label + " (nearest " + nearest[i].toFixed(2) + "\u2033)").filter(Boolean);
  if (isolated.length) issues.push("More than " + RULESET.coherency.range + "\u2033 from the rest of the unit: " + isolated.join(", "));
  if (worst > RULESET.coherency.maxSpread + EPS) issues.push("Models more than " + RULESET.coherency.maxSpread + "\u2033 apart (max " + worst.toFixed(2) + "\u2033)");
  return { ok: !issues.length, issues, stray, maxSeparation: round2(worst) };
}
function coherencyAll(state2, side) {
  const seen = /* @__PURE__ */ new Set(), out = [];
  for (const u of state2.units) {
    if (!isOnTable(u) || side && u.side !== side) continue;
    const r = rootOf(state2, u);
    if (seen.has(r)) continue;
    seen.add(r);
    const c = coherency(state2, u);
    if (!c.ok) out.push({ unit: unitMembers(state2, u).map((v) => v.name).join(" + "), ...c });
  }
  return out;
}
var BLOCKING_MOVE_CHECKS = /* @__PURE__ */ new Set(["pass_models", "cross_dense", "cross_solid", "off_board", "allowance", "end_engaged"]);
var ARRIVAL_LIMITS = ["drop in", "quick arrival", "deploy reserves"];
var midOf = (u, i) => Number(u.models?.[i]?.mid) > 0 ? Number(u.models[i].mid) : i + 1;
function unitWarnings(state2, { ctx = null, rulesOf = () => [], zoneOf = () => null } = {}) {
  const rows = /* @__PURE__ */ new Map();
  const row = (u, kind) => {
    const members = unitMembers(state2, u), key = String(members[0]?.id ?? u.id) + "|" + kind;
    if (!rows.has(key)) rows.set(key, { unit: members.map((v) => v.name).join(" + "), units: members.map((v) => v.id), side: u.side, mids: {}, kind, severity: "caution", lines: [], lineMids: [], lineSeverity: [] });
    return rows.get(key);
  };
  const add = (r, member, mids, line, severity) => {
    let i = r.lines.indexOf(line);
    if (i < 0) {
      i = r.lines.push(line) - 1;
      r.lineMids.push({});
      r.lineSeverity.push(severity);
    } else if (severity === "problem") r.lineSeverity[i] = "problem";
    if (mids)
      for (const into of [r.mids, r.lineMids[i]]) {
        const list = into[member.id] ??= [];
        for (const mid of mids) if (!list.includes(mid)) list.push(mid);
        list.sort((a, b) => a - b);
      }
    if (severity === "problem") r.severity = "problem";
  };
  const units = (state2.units || []).filter(isOnTable);
  const byId = (id) => units.find((v) => String(v.id) === String(id));
  const dep = deploymentStatus(state2);
  const seen = /* @__PURE__ */ new Set();
  for (const u of units) {
    const root = rootOf(state2, u);
    if (seen.has(root)) continue;
    seen.add(root);
    const c = coherency(state2, u);
    if (c.ok) continue;
    const r = row(u, "coherency");
    for (const line of c.issues) add(r, u, null, line, "problem");
    for (const s of c.stray) {
      const v = byId(s.unit);
      if (v) add(r, v, [s.mid], c.issues[0], "problem");
    }
    if (!c.stray.length) for (const v of unitMembers(state2, u)) add(r, v, [], c.issues[0], "problem");
  }
  if (ctx && !dep.active)
    for (const u of units) {
      if (!awayFromStart(u)) continue;
      const chk = moveCheck(state2, u, ctx, { rules: rulesOf(u) || [] });
      if (!chk.issues.length) continue;
      const r = row(u, "move");
      const groups = /* @__PURE__ */ new Map();
      for (const is of chk.issues) {
        const text = is.text.replace(/ \(model \d+(, leg \d+)?\)$/, ""), key = is.check + "|" + text;
        if (!groups.has(key)) groups.set(key, { check: is.check, text, mids: [] });
        const g = groups.get(key);
        if (is.model != null) {
          const mid = midOf(u, is.model);
          if (!g.mids.includes(mid)) g.mids.push(mid);
        }
      }
      for (const g of groups.values()) {
        g.mids.sort((a, b) => a - b);
        const who = g.mids.length ? u.name + " model " + g.mids.map((m) => "#" + m).join(", ") : u.name;
        add(r, u, g.mids, who + ": " + g.text, BLOCKING_MOVE_CHECKS.has(g.check) ? "problem" : "caution");
      }
    }
  if (!dep.active)
    for (const u of units) {
      const action = canonicalArrival(u.arrivalMethod);
      if (!ARRIVAL_LIMITS.includes(action) || u.placing || !settingUp(state2, u)) continue;
      const err = placementError(state2, u, { x: u.x, y: u.y, angle: u.angle ?? 0 }, { action, enemy: RULESET.reserves.enemyDistance, edge: RULESET.reserves.edgeBand });
      if (err) add(row(u, "arrival"), u, [], u.name + ": " + err, "problem");
    }
  if (dep.active) {
    for (const u of units) {
      const zone = zoneOf(u) || null, problems = deploymentProblems(state2, u, zone, { coherent: false });
      if (!problems.length) continue;
      const r = row(u, "deployment");
      const outside = () => modelPolygons(u).flatMap((poly, i) => polyWithin(poly, zone) ? [] : [midOf(u, i)]);
      for (const x of problems) add(r, u, x.kind === "zone" ? outside() : [], u.name + ": " + x.text, "problem");
    }
    const empty = new Set(Object.values(dep.emptyTransports || {}).flat().map(String));
    for (const u of units) if (empty.has(String(u.id))) add(row(u, "deployment"), u, [], u.name + ": a dedicated transport with no unit embarked", "caution");
  }
  return [...rows.values()].map(({ lines, ...r }) => ({ ...r, lines, text: lines.join("; ") }));
}

// js/engine/corrections.js
var PARTS = ["profiles", "ranged", "melee"];
function correctSheets(sheets, fixes) {
  const by = /* @__PURE__ */ new Map();
  for (const f of fixes || []) {
    if (f && PARTS.includes(f.part) && f.value != null) (by.get(f.sheet) ?? by.set(f.sheet, []).get(f.sheet)).push(f);
  }
  return (sheets || []).map((s) => {
    const mine = by.get(s?.slug);
    if (!mine) return s;
    const out = { ...s };
    for (const part of PARTS) {
      const fs = mine.filter((f) => f.part === part);
      if (!fs.length || !Array.isArray(s[part])) continue;
      out[part] = s[part].map((row) => {
        const rf = fs.filter((f) => f.name === row.name);
        return rf.length ? { ...row, ...Object.fromEntries(rf.map((f) => [f.key, f.value])) } : row;
      });
    }
    return out;
  });
}

// js/engine/fix.js
var midOf2 = (u, i) => Number(u.models?.[i]?.mid) > 0 ? Number(u.models[i].mid) : i + 1;
var sameId = (a, b) => String(a) === String(b);
function placeModels(state2, positions, ctx, { rulesOf = () => [] } = {}) {
  const byUnit = /* @__PURE__ */ new Map();
  for (const p of positions || []) {
    const u = (state2.units || []).find((v) => sameId(v.id, p?.unit));
    if (!u || !isOnTable(u)) throw Error("unit " + p?.unit + " is not on the table");
    const i = (u.models || []).findIndex((m, k) => midOf2(u, k) === Number(p.mid));
    if (i < 0) throw Error(u.name + " has no model #" + p.mid);
    if (!Number.isFinite(Number(p.x)) || !Number.isFinite(Number(p.y))) throw Error("x and y required");
    if (!byUnit.has(u)) byUnit.set(u, []);
    byUnit.get(u).push([i, Number(p.x), Number(p.y)]);
  }
  const deploying = deploymentStatus(state2).active;
  const setUp = new Set([...byUnit.keys()].filter((u) => deploying || settingUp(state2, u)));
  for (const [u, list] of [...byUnit]) if (list.every(([i, x, y]) => {
    const c = modelCenter(u, u.models[i]);
    return Math.hypot(c.x - x, c.y - y) < 1e-9;
  })) byUnit.delete(u);
  for (const [u, list] of byUnit) {
    if (!u.origin || u.origin.models?.length !== u.models.length) resetOrigin(u);
    const a = -((u.angle ?? 0) * Math.PI) / 180, c = Math.cos(a), d = Math.sin(a);
    for (const [i, x, y] of list) {
      const dx = x - u.x, dy = y - u.y;
      u.models[i].x = dx * c - dy * d;
      u.models[i].y = dx * d + dy * c;
    }
    if (setUp.has(u)) {
      resetOrigin(u);
      continue;
    }
    const { lifted } = moveLifts(rulesOf(u) ?? [], moveType(state2, u), u.moveTicks || []);
    if (!(Array.isArray(u.routes) && u.routes.length === u.models.length)) delete u.routes;
    extendRoutes(u, []);
    u.routes = u.routes.map((r, i) => tidyPath(state2, u, i, r, ctx, lifted));
    u.moveCost = moveCost(state2, u, ctx, lifted).cost;
    u.moveCostAt = centresOf(u);
  }
  return [...byUnit.keys()];
}
var GAP = 0.02;
var HULL_STEPS = [0, 0.25, 0.5, 0.75, 1, 1.5, 2, 2.5, 3];
var MAX_ITER = 60;
var STALL = 12;
var DIRS = Array.from({ length: 24 }, (_, k) => [Math.cos(k * Math.PI / 12), Math.sin(k * Math.PI / 12)]);
var OUT_OF_TIME = /* @__PURE__ */ Symbol("out of time");
var RADII = [...Array.from({ length: 20 }, (_, k) => (k + 1) * 0.05), ...Array.from({ length: 20 }, (_, k) => 1.25 + k * 0.25), ...Array.from({ length: 12 }, (_, k) => 6.5 + k * 0.5)];
var boundsOf2 = (poly) => {
  let x0 = Infinity, y0 = Infinity, x1 = -Infinity, y1 = -Infinity;
  for (const [x, y] of poly) {
    x0 = Math.min(x0, x);
    y0 = Math.min(y0, y);
    x1 = Math.max(x1, x);
    y1 = Math.max(y1, y);
  }
  return { x0, y0, x1, y1 };
};
function inRadius(conv, cx = 0, cy = 0) {
  if (conv.length < 3) return 0;
  const area = conv.reduce((t, p, i) => {
    const q = conv[(i + 1) % conv.length];
    return t + p[0] * q[1] - q[0] * p[1];
  }, 0), sign = area < 0 ? -1 : 1;
  let r = Infinity;
  conv.forEach((p, i) => {
    const q = conv[(i + 1) % conv.length], dx = q[0] - p[0], dy = q[1] - p[1], l = Math.hypot(dx, dy);
    if (l > 1e-12) r = Math.min(r, sign * (dx * (cy - p[1]) - dy * (cx - p[0])) / l);
  });
  return Math.max(0, r);
}
var within = (a, b, limit) => {
  const cd = Math.hypot(a.c.x - b.c.x, a.c.y - b.c.y);
  if (cd - a.r - b.r > limit) return false;
  if (cd - a.rin - b.rin <= limit) return true;
  return polyDistance(typeof a.poly === "function" ? a.poly() : a.poly, typeof b.poly === "function" ? b.poly() : b.poly) <= limit;
};
var boxGap2 = (a, b) => Math.hypot(Math.max(0, a.x0 - b.x1, b.x0 - a.x1), Math.max(0, a.y0 - b.y1, b.y0 - a.y1));
function separation(a, b, m = 0) {
  let best = null;
  for (const p of [a, b])
    for (let i = 0; i < p.length; i++) {
      const q = p[(i + 1) % p.length], dx = q[0] - p[i][0], dy = q[1] - p[i][1], l = Math.hypot(dx, dy);
      if (l < 1e-9) continue;
      const x = -dy / l, y = dx / l;
      let al = Infinity, ah = -Infinity, bl = Infinity, bh = -Infinity;
      for (const v of a) {
        const t = v[0] * x + v[1] * y;
        al = Math.min(al, t);
        ah = Math.max(ah, t);
      }
      for (const v of b) {
        const t = v[0] * x + v[1] * y;
        bl = Math.min(bl, t);
        bh = Math.max(bh, t);
      }
      const left = ah - bl, right = bh - al;
      if (left <= -m || right <= -m) return null;
      const d = Math.min(left, right), sign = left < right ? -1 : 1;
      if (!best || d < best.d) best = { x: x * sign, y: y * sign, d };
    }
  return best;
}
function fixUnit(state2, unitId, ctx, { rules = [], rulesOf = null, zoneOf = () => null, keep = null, deadline = null, fromStep = 0 } = {}) {
  const ruleFor = rulesOf || (() => rules);
  const late = () => deadline != null && Date.now() >= deadline;
  const u0 = (state2.units || []).find((v) => sameId(v.id, unitId));
  if (!u0 || !isOnTable(u0)) return { ok: false, positions: [], issues: [{ text: "The unit is not on the table", unit: unitId, mid: null }] };
  const group = unitMembers(state2, u0).filter(isOnTable), ids = new Set(group.map((v) => String(v.id)));
  const W = Number(state2.board?.width) || 44, H = Number(state2.board?.height) || 60;
  const ER = ENGAGEMENT_RANGE, RANGE = RULESET.coherency.range, SPREAD = RULESET.coherency.maxSpread;
  const deploying = deploymentStatus(state2).active;
  const EDGE_NAME = ["left", "right", "top", "bottom"];
  const placeRule = (v) => {
    if (deploying || !settingUp(state2, v)) return null;
    const how = canonicalArrival(v.arrivalMethod), band = RULESET.reserves.edgeBand;
    if (how === "disembark") {
      const from = v.arrival?.from ?? v.transportId, carrier = (state2.units || []).find((w) => sameId(w.id, from) && isOnTable(w));
      if (!carrier) return {};
      return { hull: v.arrival?.hull ?? modelPolygons(carrier), carrier: carrier.name, near: RULESET.disembark, band: walkedOnThisTurn(state2, carrier) ? band : null };
    }
    if (how === "deploy reserves") return { band, enemy: RULESET.reserves.enemyDistance };
    if (how === "drop in" || how === "quick arrival") return { enemy: RULESET.reserves.enemyDistance };
    return null;
  };
  const members = group.map((v) => {
    const kind = moveType(state2, v), { lifted } = moveLifts(ruleFor(v) ?? [], kind, v.moveTicks || []);
    const place2 = placeRule(v), hasOrigin = !!v.origin && v.origin.models?.length === v.models.length, al = place2 ? null : allowance(v);
    const mc = hasOrigin && al != null ? moveCost(state2, v, ctx, lifted) : null;
    const leaves = kind === "fall_back" && (v.moveKind === "fall_back" || awayFromStart(v)) || !!place2;
    return {
      v,
      kind,
      routes: routesOf(v),
      zone: deploying ? zoneOf(v) || null : null,
      lifted,
      terrain: !lifted.has("end_terrain"),
      engage: !lifted.has("end_engaged") && (END_ENGAGED_KINDS.includes(kind) || !!place2),
      leaves,
      place: place2,
      hasOrigin,
      al,
      mc
    };
  });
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
      items.push({
        mem,
        v: mem.v,
        i,
        kept: !!keep?.has(String(mem.v.id) + ":" + midOf2(mem.v, i)),
        origin: { x: origin.x, y: origin.y },
        mid: midOf2(mem.v, i),
        shape,
        conv: convexHull(shape),
        r: Math.max(...shape.map(([x, y]) => Math.hypot(x, y))),
        rin: inRadius(convexHull(shape)),
        minX: Math.min(...xs),
        maxX: Math.max(...xs),
        minY: Math.min(...ys),
        maxY: Math.max(...ys),
        p0: c,
        anchor,
        limit
      });
    });
  const positionsOf = (ps) => items.map((it, k) => ({ unit: it.v.id, mid: it.mid, x: ps[k].x, y: ps[k].y }));
  if (!items.length) return { ok: true, moved: false, positions: [], issues: [] };
  const edges = edgeDistances(W, H);
  for (const mem of members) {
    if (mem.place?.band == null) continue;
    const pts = items.filter((it) => it.mem === mem).flatMap((it) => it.shape.map(([x, y]) => [x + it.p0.x, y + it.p0.y]));
    const worst = edges.map((f) => Math.max(...pts.map(f)));
    mem.edge = worst.indexOf(Math.min(...worst));
  }
  const placeOff = (mem, poly, margin = 1e-3) => {
    const pl = mem.place;
    if (!pl) return null;
    if (pl.hull && poly.some((q) => Math.min(...pl.hull.map((h) => pointPoly(q, h))) > pl.near - margin)) return "not wholly within " + pl.near + "\u2033 of " + pl.carrier;
    if (pl.band != null && poly.some((q) => edges[mem.edge](q) > pl.band - margin)) return "not wholly within " + pl.band + "\u2033 of the " + EDGE_NAME[mem.edge] + " battlefield edge";
    return null;
  };
  const maxR = Math.max(...items.map((it) => it.r)), reach = 12 + ER + maxR;
  const area = { x0: Math.min(...items.map((it) => it.p0.x)) - reach, y0: Math.min(...items.map((it) => it.p0.y)) - reach, x1: Math.max(...items.map((it) => it.p0.x)) + reach, y1: Math.max(...items.map((it) => it.p0.y)) + reach };
  const others = [];
  for (const v of state2.units || []) {
    if (ids.has(String(v.id)) || !isOnTable(v)) continue;
    for (const m of v.models || []) {
      if (m.slain) continue;
      const poly = modelPolygon(v, m), b = boundsOf2(poly);
      if (boxGap2(b, area) > 0) continue;
      const conv = convexHull(poly), c = { x: poly.reduce((t, p) => t + p[0], 0) / poly.length, y: poly.reduce((t, p) => t + p[1], 0) / poly.length };
      others.push({ poly, conv, b, c, r: Math.max(...poly.map(([x, y]) => Math.hypot(x - c.x, y - c.y))), rin: inRadius(conv, c.x, c.y), enemy: v.side !== u0.side, unit: String(v.id), name: v.name });
    }
  }
  const engagedAt = (it, p) => others.filter((o) => o.enemy && within({ c: p, r: it.r, rin: it.rin, poly: it.shape.map(([x, y]) => [x + p.x, y + p.y]) }, o, ER + EPS)).map((o) => o.unit);
  const inCombatAlready = state2.turn?.phase !== "movement";
  for (const it of items) {
    const now = engagedAt(it, it.p0);
    it.engagedWith = it.mem.leaves ? /* @__PURE__ */ new Set() : /* @__PURE__ */ new Set([...engagedAt(it, it.origin), ...inCombatAlready ? now : []]);
    it.stay = [...new Set(now.filter((id) => it.engagedWith.has(id)))].map((id) => others.filter((o) => o.unit === id));
  }
  const outline = convexHull(items.flatMap((it) => [it.p0, it.origin].flatMap((p) => it.shape.map(([x, y]) => [x + p.x, y + p.y]))));
  const mid0 = outline.reduce((s, p) => ({ x: s.x + p[0] / outline.length, y: s.y + p[1] / outline.length }), { x: 0, y: 0 });
  const planes = outline.length < 3 ? [] : outline.map((p, i) => {
    const q = outline[(i + 1) % outline.length], dx = q[0] - p[0], dy = q[1] - p[1], l = Math.hypot(dx, dy) || 1;
    let x = dy / l, y = -dx / l, c = x * p[0] + y * p[1];
    if (x * mid0.x + y * mid0.y > c) {
      x = -x;
      y = -y;
      c = -c;
    }
    return { x, y, c };
  });
  const sup = items.map((it) => planes.map((h) => Math.max(...it.shape.map((v) => v[0] * h.x + v[1] * h.y))));
  const polyAt = (k, p) => items[k].shape.map(([x, y]) => [x + p.x, y + p.y]);
  const convAt = (k, p) => items[k].conv.map(([x, y]) => [x + p.x, y + p.y]);
  const disc = (k, p) => ({ c: p, r: items[k].r, rin: items[k].rin, poly: () => polyAt(k, p) });
  const boxAt = (k, p) => ({ x0: p.x + items[k].minX, y0: p.y + items[k].minY, x1: p.x + items[k].maxX, y1: p.y + items[k].maxY });
  const admissible = (k, p, grow) => {
    const it = items[k];
    if (p.x + it.minX < -1e-9 || p.y + it.minY < -1e-9 || p.x + it.maxX > W + 1e-9 || p.y + it.maxY > H + 1e-9) return false;
    if (Math.hypot(p.x - it.anchor.x, p.y - it.anchor.y) > it.limit + 1e-7) return false;
    return planes.every((h, n) => p.x * h.x + p.y * h.y + sup[k][n] <= h.c + grow + 1e-6);
  };
  const project = (k, p, grow) => {
    const it = items[k];
    for (let round = 0; round < 5; round++) {
      planes.forEach((h, n) => {
        const d2 = p.x * h.x + p.y * h.y + sup[k][n] - h.c - grow;
        if (d2 > 0) {
          p.x -= d2 * h.x;
          p.y -= d2 * h.y;
        }
      });
      p.x = Math.max(-it.minX, Math.min(W - it.maxX, p.x));
      p.y = Math.max(-it.minY, Math.min(H - it.maxY, p.y));
      const dx = p.x - it.anchor.x, dy = p.y - it.anchor.y, d = Math.hypot(dx, dy);
      if (d > it.limit) {
        const s = d > 0 ? it.limit / d : 0;
        p.x = it.anchor.x + dx * s;
        p.y = it.anchor.y + dy * s;
      }
    }
  };
  const blocked = (k, p) => {
    const it = items[k], d = disc(k, p), b = boxAt(k, p);
    for (const o of others) {
      const g = boxGap2(b, o.b);
      if (g <= GAP && within(d, o, GAP / 2)) return true;
      if (o.enemy && it.mem.engage && !it.engagedWith.has(o.unit) && g <= ER + GAP && within(d, o, ER + GAP)) return true;
      const keep2 = it.mem.place?.enemy;
      if (o.enemy && keep2 != null && g <= keep2 + GAP && within(d, o, keep2 + GAP)) return true;
    }
    if (it.mem.place && placeOff(it.mem, polyAt(k, p))) return true;
    if (it.stay.some((foe) => !foe.some((o) => boxGap2(b, o.b) <= ER && within(d, o, ER)))) return true;
    if (it.mem.zone && !footprintWithin(polyAt(k, p), it.mem.zone)) return true;
    return it.mem.terrain && footprintTerrain(ctx, polyAt(k, p)).length > 0;
  };
  const touching = (j2, k, ps) => within(disc(j2, ps[j2]), disc(k, ps[k]), EPS);
  const escape = (k, ps, grow) => {
    const it = items[k], p = ps[k], cap = it.limit + Math.hypot(p.x - it.anchor.x, p.y - it.anchor.y);
    for (const r of RADII) {
      if (r > cap + 1e-9) break;
      if (late()) throw OUT_OF_TIME;
      let best2 = null;
      for (const [dx, dy] of DIRS) {
        const q = { x: p.x + dx * r, y: p.y + dy * r };
        if (!admissible(k, q, grow) || blocked(k, q)) continue;
        const save = ps[k];
        ps[k] = q;
        let over = 0;
        for (let j2 = 0; j2 < items.length; j2++) if (j2 !== k && touching(j2, k, ps)) over++;
        ps[k] = save;
        const score = over * 1e6 + Math.hypot(q.x - it.anchor.x, q.y - it.anchor.y);
        if (!best2 || score < best2.score) best2 = { q, score };
      }
      if (best2) return best2.q;
    }
    return null;
  };
  const nearestMate = (k, ps) => {
    let best2 = [-1, Infinity];
    const dk = disc(k, ps[k]);
    for (let j2 = 0; j2 < items.length; j2++) {
      if (j2 === k) continue;
      const cd = Math.hypot(ps[j2].x - ps[k].x, ps[j2].y - ps[k].y), lo = cd - items[j2].r - items[k].r;
      if (lo >= best2[1]) continue;
      if (within(dk, disc(j2, ps[j2]), RANGE + EPS)) return [j2, Math.max(0, lo)];
      best2 = [j2, lo];
    }
    return best2;
  };
  const problems = (ps, grow) => {
    let n = 0;
    for (let k = 0; k < items.length; k++) {
      if (!admissible(k, ps[k], grow) || blocked(k, ps[k])) n++;
      for (let j2 = k + 1; j2 < items.length; j2++) if (touching(j2, k, ps)) n++;
      if (items.length > 1 && nearestMate(k, ps)[1] > RANGE + EPS) n++;
    }
    for (let k = 0; k < items.length; k++)
      for (let j2 = k + 1; j2 < items.length; j2++)
        if (Math.hypot(ps[j2].x - ps[k].x, ps[j2].y - ps[k].y) - items[j2].r - items[k].r > SPREAD) {
          n++;
          k = items.length;
          break;
        }
    return n;
  };
  const moved = (ps) => ps.reduce((s, p, k) => s + Math.hypot(p.x - items[k].p0.x, p.y - items[k].p0.y) * (items[k].kept ? 10 : 1), 0);
  const solve = (grow) => {
    const ps = items.map((it) => ({ ...it.p0 }));
    let fewest = Infinity, since = 0;
    for (let iter = 0; iter < MAX_ITER; iter++) {
      if (late()) throw OUT_OF_TIME;
      const before = ps.map((p) => ({ ...p }));
      for (let k = 0; k < items.length; k++)
        for (let j2 = k + 1; j2 < items.length; j2++) {
          if (Math.hypot(ps[j2].x - ps[k].x, ps[j2].y - ps[k].y) >= items[j2].r + items[k].r + GAP) continue;
          const s = separation(convAt(k, ps[k]), convAt(j2, ps[j2]), GAP / 2);
          if (!s) continue;
          const d = s.d + GAP;
          if (items[k].kept !== items[j2].kept) {
            const [a, sign] = items[k].kept ? [j2, -1] : [k, 1], q = { x: ps[a].x + sign * s.x * d, y: ps[a].y + sign * s.y * d };
            if (!blocked(a, q)) {
              ps[a] = q;
              project(a, ps[a], grow);
              continue;
            }
          }
          const kq = { x: ps[k].x + s.x * d / 2, y: ps[k].y + s.y * d / 2 }, jq = { x: ps[j2].x - s.x * d / 2, y: ps[j2].y - s.y * d / 2 };
          const kb = blocked(k, kq), jb = blocked(j2, jq);
          if (kb && !jb) ps[j2] = { x: ps[j2].x - s.x * d, y: ps[j2].y - s.y * d };
          else if (jb && !kb) ps[k] = { x: ps[k].x + s.x * d, y: ps[k].y + s.y * d };
          else {
            ps[k] = kq;
            ps[j2] = jq;
          }
          project(k, ps[k], grow);
          project(j2, ps[j2], grow);
        }
      for (let k = 0; k < items.length; k++) {
        const b = boxAt(k, ps[k]);
        for (const o of others) {
          if (boxGap2(b, o.b) > GAP) continue;
          const s = separation(convAt(k, ps[k]), o.conv, GAP / 2);
          if (s) {
            ps[k].x += s.x * (s.d + GAP);
            ps[k].y += s.y * (s.d + GAP);
          }
        }
        project(k, ps[k], grow);
        if (blocked(k, ps[k])) {
          const q = escape(k, ps, grow);
          if (q) ps[k] = q;
        }
        if (items.length > 1) {
          const [j2, gap] = nearestMate(k, ps);
          if (j2 >= 0 && gap > RANGE + EPS) {
            const step = gap - RANGE + 0.1;
            const toward = (a, b2) => {
              const dx = ps[b2].x - ps[a].x, dy = ps[b2].y - ps[a].y, l = Math.hypot(dx, dy) || 1, q = { x: ps[a].x + dx / l * step, y: ps[a].y + dy / l * step };
              project(a, q, grow);
              if (blocked(a, q)) return false;
              ps[a] = q;
              return true;
            };
            if (!(items[k].kept && !items[j2].kept && toward(j2, k))) toward(k, j2);
          }
        }
      }
      if (items.length > 1) {
        let w = null;
        for (let k = 0; k < items.length; k++) for (let j2 = k + 1; j2 < items.length; j2++) {
          const sp = Math.hypot(ps[j2].x - ps[k].x, ps[j2].y - ps[k].y) - items[j2].r - items[k].r;
          if (sp > SPREAD + EPS && (!w || sp > w.sp)) w = { k, j: j2, sp };
        }
        const toward = (a, b, step) => {
          const dx = ps[b].x - ps[a].x, dy = ps[b].y - ps[a].y, l = Math.hypot(dx, dy) || 1, q = { x: ps[a].x + dx / l * step, y: ps[a].y + dy / l * step };
          project(a, q, grow);
          if (blocked(a, q)) return false;
          ps[a] = q;
          return true;
        };
        if (w && items[w.k].kept !== items[w.j].kept) {
          const [a, b] = items[w.k].kept ? [w.j, w.k] : [w.k, w.j];
          if (toward(a, b, w.sp - SPREAD + 0.1)) w = null;
        }
        if (w) for (const [a, b] of [[w.k, w.j], [w.j, w.k]]) toward(a, b, (w.sp - SPREAD) / 2 + 0.05);
      }
      const left = problems(ps, grow);
      if (!left) break;
      if (ps.every((p, k) => Math.hypot(p.x - before[k].x, p.y - before[k].y) < 1e-4)) break;
      if (left < fewest) {
        fewest = left;
        since = 0;
      } else if (++since >= STALL) break;
    }
    return ps;
  };
  const legKey = (is) => is.check + "|" + (is.against ?? "") + "|" + is.model;
  const legBefore = new Map(group.map((v) => [String(v.id), new Set(moveCheck(state2, v, ctx, { rules: ruleFor(v) ?? [] }).issues.map(legKey))]));
  const LEGS = /* @__PURE__ */ new Set(["pass_models", "cross_dense", "cross_solid", "off_board"]);
  const TERRAIN_WORD2 = { solid: "solid terrain", low: "low terrain", piece: "a terrain piece" };
  const validate = (ps) => {
    const copy = { ...state2, units: (state2.units || []).map((v) => ids.has(String(v.id)) ? structuredClone(v) : v) };
    const orig = new Map(group.map((v) => [String(v.id), v]));
    placeModels(copy, positionsOf(ps), ctx, { rulesOf: (v) => ruleFor(orig.get(String(v.id)) || v) ?? [] });
    const issues = [], mine = copy.units.filter((v) => ids.has(String(v.id))), label2 = (v, i) => v.name + " model #" + midOf2(v, i);
    for (const v of mine) {
      const mem = members.find((x) => sameId(x.v.id, v.id)), chk = moveCheck(copy, v, ctx, { rules: ruleFor(mem.v) ?? [] });
      for (const is of chk.issues) {
        const text = is.text.replace(/ \(model \d+(, leg \d+)?\)$/, "");
        if (is.check === "end_engaged") continue;
        if (LEGS.has(is.check) && !legBefore.get(String(v.id)).has(legKey(is)) && !issues.some((x) => x.unit === v.id && x.mid === midOf2(v, is.model) && x.text.endsWith(text)))
          issues.push({ text: label2(v, is.model) + ": " + text, unit: v.id, mid: midOf2(v, is.model) });
        else if (is.check === "allowance") {
          const over = chk.models.map((m, i) => [m, i]).filter(([m, i]) => !v.models[i].slain && m.cost > chk.allowance + EPS);
          if (!over.length) issues.push({ text: v.name + ": " + text, unit: v.id, mid: null });
          for (const [m, i] of over) issues.push({ text: label2(v, i) + ": " + round2(m.cost) + "\u2033 is over the " + chk.allowance + "\u2033 allowance", unit: v.id, mid: midOf2(v, i) });
        }
      }
      v.models.forEach((m, i) => {
        if (m.slain) return;
        const poly = modelPolygon(v, m);
        if (poly.some(([x, y]) => x < -EPS || y < -EPS || x > W + EPS || y > H + EPS)) issues.push({ text: label2(v, i) + ": off the battlefield", unit: v.id, mid: midOf2(v, i) });
        const it = items.find((x) => sameId(x.v.id, v.id) && x.i === i), here = { c: modelCenter(v, m), r: it.r, rin: it.rin, poly };
        if (mem.engage)
          for (const id of new Set(others.filter((o) => o.enemy && !it.engagedWith.has(o.unit) && within(here, o, ER + EPS)).map((o) => o.unit)))
            issues.push({ text: label2(v, i) + ": ends within " + ER + "\u2033 of " + others.find((o) => o.unit === id).name, unit: v.id, mid: midOf2(v, i) });
        for (const foe of it.stay)
          if (!foe.some((o) => within(here, o, ER + EPS))) issues.push({ text: label2(v, i) + ": no longer within " + ER + "\u2033 of " + foe[0].name, unit: v.id, mid: midOf2(v, i) });
        const off = placeOff(mem, poly, -EPS);
        if (off) issues.push({ text: label2(v, i) + ": " + off, unit: v.id, mid: midOf2(v, i) });
        const keep2 = mem.place?.enemy;
        if (keep2 != null)
          for (const id of new Set(others.filter((o) => o.enemy && within(here, o, keep2 + EPS)).map((o) => o.unit)))
            issues.push({ text: label2(v, i) + ": within " + keep2 + "\u2033 of " + others.find((o) => o.unit === id).name + " (an arriving unit must be more than " + keep2 + "\u2033 away)", unit: v.id, mid: midOf2(v, i) });
        if (mem.zone && !footprintWithin(poly, mem.zone)) issues.push({ text: label2(v, i) + ": not wholly within its deployment zone", unit: v.id, mid: midOf2(v, i) });
        if (mem.terrain) for (const t of footprintTerrain(ctx, poly)) issues.push({ text: label2(v, i) + ": would end on " + TERRAIN_WORD2[t], unit: v.id, mid: midOf2(v, i) });
      });
    }
    const all = copy.units.filter(isOnTable).flatMap((v) => v.models.map((m, i) => m.slain ? null : { v, i, poly: modelPolygon(v, m), mine: ids.has(String(v.id)) }).filter(Boolean));
    const boxes = all.map((a) => boundsOf2(a.poly));
    all.forEach((a, x) => {
      if (!a.mine) return;
      all.forEach((b, y) => {
        if (x === y || b.mine && y < x || boxGap2(boxes[x], boxes[y]) > EPS || polyDistance(a.poly, b.poly) >= EPS) return;
        issues.push({ text: label2(a.v, a.i) + ": overlaps " + (b.mine ? label2(b.v, b.i) : b.v.name), unit: a.v.id, mid: midOf2(a.v, a.i) });
      });
    });
    const c = coherency(copy, mine[0]);
    for (const s of c.stray) {
      const v = mine.find((x) => sameId(x.id, s.unit));
      issues.push({ text: v.name + " model #" + s.mid + ": more than " + RANGE + "\u2033 from the rest of the unit (nearest " + s.nearest + "\u2033)", unit: v.id, mid: s.mid });
    }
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
    try {
      ps = solve(grow);
    } catch (e) {
      if (e !== OUT_OF_TIME) throw e;
      return { ok: false, timedOut: true, step: n, moved: false, positions: positionsOf(start), issues: [{ text: "Fix Unit ran out of time", unit: unitId, mid: null }] };
    }
    const quick = problems(ps, grow), t = { ps, quick, moved: moved(ps) };
    tries.push(t);
    if (quick) continue;
    t.issues = validate(ps);
    if (!t.issues.length) return { ok: true, moved: t.moved > 1e-9, positions: positionsOf(ps), issues: [] };
  }
  const byQuick = [...tries].sort((a, b) => a.quick - b.quick || a.moved - b.moved).slice(0, 3);
  if (!byQuick.includes(tries[0])) byQuick.push(tries[0]);
  for (const t of byQuick) t.issues ??= validate(t.ps);
  const best = byQuick.sort((a, b) => a.issues.length - b.issues.length || a.moved - b.moved)[0];
  return { ok: false, moved: best.moved > 1e-9, positions: positionsOf(best.ps), issues: best.issues };
}
function tidyUnit(state2, unitId, ctx, { rulesOf = null, zoneOf, keep = null } = {}) {
  const r = fixUnit(state2, unitId, ctx, { rulesOf, zoneOf, keep });
  if (!r.ok || !r.moved) return null;
  const shifts = r.positions.map((p) => {
    const u = state2.units.find((v) => sameId(v.id, p.unit)), i = u.models.findIndex((m, k) => midOf2(u, k) === p.mid), c = modelCenter(u, u.models[i]);
    return Math.hypot(p.x - c.x, p.y - c.y);
  });
  if (shifts.some((d) => d > RULESET.tidyMax + 1e-9)) return null;
  return { nudged: shifts.filter((d) => d > 0.01).length, positions: r.positions };
}

// js/engine/history.js
var json = (x) => x === void 0 ? void 0 : JSON.parse(JSON.stringify(x));
var isObj = (x) => x !== null && typeof x === "object" && !Array.isArray(x);
var size = (x) => JSON.stringify(x).length;
function sameJson(a, b) {
  if (a === b) return true;
  if (Array.isArray(a)) return Array.isArray(b) && a.length === b.length && a.every((x, i) => sameJson(x, b[i]));
  if (!isObj(a) || !isObj(b)) return false;
  const ka = Object.keys(a), kb = Object.keys(b);
  return ka.length === kb.length && ka.every((k) => Object.hasOwn(b, k) && sameJson(a[k], b[k]));
}
var TOP_KEYS = { units: "id", log: "seq" };
function listKey(top, k, a, b) {
  if (!Array.isArray(a) || !Array.isArray(b)) return null;
  if (top && TOP_KEYS[k]) return TOP_KEYS[k];
  return [...a, ...b].length && [...a, ...b].every((x) => isObj(x) && x.mid != null) ? "mid" : null;
}
var keyed = (list, k) => list.every((x) => isObj(x) && x[k] != null) && new Set(list.map((x) => String(x[k]))).size === list.length;
var prune = (p) => {
  for (const [k, v] of Object.entries(p)) if (k !== "k" && (Array.isArray(v) ? !v.length : !Object.keys(v).length)) delete p[k];
  return p;
};
function diffObject(a, b, top) {
  const p = { s: {}, d: [], p: {} };
  for (const k of /* @__PURE__ */ new Set([...Object.keys(a), ...Object.keys(b)])) {
    if (!Object.hasOwn(b, k)) {
      p.d.push(k);
      continue;
    }
    if (!Object.hasOwn(a, k)) {
      p.s[k] = b[k];
      continue;
    }
    if (sameJson(a[k], b[k])) continue;
    const lk = listKey(top, k, a[k], b[k]);
    const sub = isObj(a[k]) && isObj(b[k]) ? diffObject(a[k], b[k], false) : lk ? diffList(a[k], b[k], lk) : null;
    if (sub && (top && TOP_KEYS[k] || size(sub) < size(b[k]))) p.p[k] = sub;
    else p.s[k] = b[k];
  }
  return prune(p);
}
function diffList(a, b, k) {
  if (!keyed(a, k) || !keyed(b, k)) return null;
  const was = new Map(a.map((x) => [String(x[k]), x])), now = new Set(b.map((x) => String(x[k])));
  const p = { k, s: [], d: a.filter((x) => !now.has(String(x[k]))).map((x) => x[k]), p: {} };
  for (const x of b) {
    const o = was.get(String(x[k]));
    if (!o || k === "seq") {
      if (!sameJson(o, x)) p.s.push(x);
      continue;
    }
    if (sameJson(o, x)) continue;
    const sub = diffObject(o, x, false);
    if (k === "id" || size(sub) < size(x)) p.p[String(x[k])] = sub;
    else p.s.push(x);
  }
  prune(p);
  return sameJson(applyList(json(a), p), b) ? p : null;
}
function applyObject(o, p) {
  for (const k of p.d || []) delete o[k];
  for (const [k, v] of Object.entries(p.s || {})) o[k] = json(v);
  for (const [k, sub] of Object.entries(p.p || {})) {
    if (sub.k) o[k] = applyList(Array.isArray(o[k]) ? o[k] : [], sub);
    else {
      if (!isObj(o[k])) o[k] = {};
      applyObject(o[k], sub);
    }
  }
  return o;
}
function applyList(list, p) {
  const k = p.k, gone = new Set((p.d || []).map(String)), set = new Map((p.s || []).map((x) => [String(x[k]), x]));
  const out = list.filter((x) => !gone.has(String(x?.[k]))).map((x) => {
    const id = String(x[k]);
    if (set.has(id)) {
      const v = set.get(id);
      set.delete(id);
      return json(v);
    }
    return p.p?.[id] ? applyObject(x, p.p[id]) : x;
  });
  return [...out, ...[...set.values()].map(json)];
}
function stateChange(prior, next) {
  const a = json(prior), b = json(next);
  if (!isObj(a) || !isObj(b)) return null;
  const c = diffObject(a, b, true);
  return sameJson(applyObject(json(a), c), b) ? c : null;
}
function changeEntries(change, since = 0) {
  if (change?.p?.log) return change.p.log.s || [];
  if (Array.isArray(change?.s?.log)) return change.s.log.filter((e) => !(Number(e?.seq) <= Number(since)));
  return [];
}

// js/engine/scoring.js
var CAPS = { primary: 45, secondary: 45, painted: 10 };
function conditionKey(kind, mission, index) {
  return (kind === "primary" ? "P|" : "S|") + mission + "|" + index;
}
function setCondition(state2, side, round, { kind, mission, index, vp, label: label2, n, eob }) {
  upgradeState(state2);
  const sc = state2.score[side], r = String(round || state2.turn.round);
  sc.sheet[r] ??= {};
  const key = conditionKey(kind, mission, index);
  const v = Math.max(0, Math.floor(Number(n) || 0));
  if (!v) delete sc.sheet[r][key];
  else sc.sheet[r][key] = { n: v, vp: Number(vp) || 0, kind, mission, label: label2 ? String(label2).slice(0, 140) : void 0, eob: eob || void 0 };
  recomputeScore(state2, side);
  log(state2, { kind: "score", side, score: kind, mission, n: v, round: Number(r) });
  return sc;
}
function recomputeScore(state2, side) {
  const sc = state2.score[side];
  let p = 0, s2 = 0;
  for (const r of Object.keys(sc.sheet || {})) for (const e of Object.values(sc.sheet[r])) {
    const v = e.n * e.vp;
    if (e.kind === "primary") p += v;
    else s2 += v;
  }
  sc.primary = Math.max(0, Math.min(CAPS.primary, p));
  sc.secondary = Math.max(0, Math.min(CAPS.secondary, s2));
  return sc;
}
var CP_SOURCES = ["command", "rule", "discard", "stratagem", "manual"];
function cpGained(state2, side, round) {
  upgradeState(state2);
  const r = Number(round ?? moment(state2).round);
  return (state2.score[side].cpLog || []).reduce((n, e) => e.gain && Number(e.round) === r ? n + e.delta : n, 0);
}
function cpStillDue(state2, round) {
  const t = state2?.turn || {}, at2 = t.visit?.from || t;
  const started = t.started || state2?.setup?.deployed;
  return started && !at2.over && at2.active === at2.first && Number(at2.round) === Number(round ?? moment(state2).round) ? RULESET.cpPerCommandPhase : 0;
}
function cpStatus(state2, side) {
  const cap = RULESET.cpPerRoundCap, gained = cpGained(state2, side), held = cpStillDue(state2);
  return { cp: Number(state2.score[side].cp || 0), gained, cap, held, room: Math.max(0, cap - gained - held) };
}
function cpChange(state2, side, delta, { reason, source = "manual", rule, gain } = {}) {
  upgradeState(state2);
  if (!SIDES.includes(side)) throw Error("Unknown side");
  if (!CP_SOURCES.includes(source)) throw Error("Unknown CP source " + source);
  const sc = state2.score[side], d = Number(delta) || 0, m = moment(state2);
  if (!d) {
    const st = cpStatus(state2, side);
    return { ...st, over: st.gained + st.held > st.cap };
  }
  sc.cp = Math.max(0, Number(sc.cp || 0) + d);
  sc.cpByRound[state2.turn.round] = sc.cp;
  const row = { round: m.round, phase: m.phase, delta: d, reason: reason ? String(reason).slice(0, 120) : void 0, source, ...rule ? { rule: String(rule).slice(0, 120) } : {}, gain: gain ?? d > 0 };
  sc.cpLog.push(row);
  if (sc.cpLog.length > 200) sc.cpLog.splice(0, sc.cpLog.length - 200);
  if (source !== "command" && source !== "stratagem") log(state2, { kind: "score", side, score: "cp", delta: d, reason });
  const { cp, gained, cap, held } = cpStatus(state2, side);
  const over = gained + held > cap;
  if (over && row.gain && d > 0 && source !== "command") row.over = true;
  return { cp, gained, cap, held, over };
}
function addVP(state2, side, kind, delta, reason) {
  upgradeState(state2);
  if (!SIDES.includes(side)) throw Error("Unknown side");
  if (!["primary", "secondary", "cp"].includes(kind)) throw Error("kind must be primary, secondary or cp");
  const sc = state2.score[side];
  let cpResult = {};
  if (kind === "cp") {
    cpResult = cpChange(state2, side, Number(delta || 0), { reason, source: "manual" });
  } else {
    const r = String(moment(state2).round);
    sc.sheet[r] ??= {};
    const key = (kind === "primary" ? "P|" : "S|") + "Adjustment|0";
    const cur = sc.sheet[r][key]?.n || 0;
    const n = cur + Number(delta || 0);
    if (!n) delete sc.sheet[r][key];
    else sc.sheet[r][key] = { n, vp: 1, kind, mission: "Adjustment" };
    recomputeScore(state2, side);
    log(state2, { kind: "score", side, score: kind, delta: Number(delta), reason });
  }
  sc.history.push({ round: moment(state2).round, phase: moment(state2).phase, kind, delta: Number(delta), reason: reason ? String(reason).slice(0, 120) : void 0 });
  if (sc.history.length > 200) sc.history.shift();
  return { side, primary: sc.primary, secondary: sc.secondary, cp: sc.cp, total: vpTotal(sc), ...kind === "cp" ? { gained: cpResult.gained, cap: cpResult.cap, over: cpResult.over } : {} };
}
function discardCpNow(state2, side) {
  upgradeState(state2);
  const m = moment(state2);
  if (m.phase !== "end" || m.active !== side) return { cp: 0, why: "notEndOfTurn" };
  return cpStatus(state2, side).room >= 1 ? { cp: 1, why: null } : { cp: 0, why: "capped" };
}
function returnDiscardCp(state2, side, card) {
  if (card.cpGained) {
    const same = card.cpRound == null || Number(card.cpRound) === Number(moment(state2).round);
    cpChange(state2, side, -card.cpGained, { reason: card.name, source: "discard", gain: same });
  }
  delete card.cpGained;
  delete card.cpRound;
}
function setSecondary(state2, side, c) {
  upgradeState(state2);
  if (!SIDES.includes(side)) throw Error("Unknown side");
  const list = state2.score[side].secondaries, name = String(c?.name || "").trim();
  if (!name) throw Error("Secondary name required");
  const i = list.findIndex((x) => x.name.toLowerCase() === name.toLowerCase());
  const entry = (action, card2) => log(state2, { kind: "secondary", side, name: card2.name, mode: card2.mode, action });
  if (c.remove) {
    if (i < 0) throw Error(name + " isn't an active secondary for " + sideName(state2, side));
    const [gone] = list.splice(i, 1);
    returnDiscardCp(state2, side, gone);
    return entry("remove", gone);
  }
  if (c.discard != null) {
    if (i < 0) throw Error(name + " isn't an active secondary for " + sideName(state2, side));
    if (!!c.discard === !!list[i].discarded) return null;
    const card2 = list[i], now = discardCpNow(state2, side);
    if (c.discard) {
      card2.discarded = true;
      if (now.cp) {
        cpChange(state2, side, now.cp, { reason: card2.name, source: "discard" });
        card2.cpRound = Number(moment(state2).round);
      }
      card2.cpGained = now.cp;
    } else {
      delete card2.discarded;
      returnDiscardCp(state2, side, card2);
    }
    const e = entry(c.discard ? "discard" : "undiscard", card2);
    if (c.discard) {
      e.cp = now.cp;
      if (now.why === "capped") e.capped = true;
      if (now.why === "notEndOfTurn") e.notEndOfTurn = true;
    }
    return e;
  }
  if (i >= 0) {
    if (c.done == null || !!c.done === !!list[i].done) return null;
    list[i].done = !!c.done;
    if (c.done) {
      const t = moment(state2);
      list[i].doneRound = Number(c.round ?? t.round) || null;
      list[i].doneSide = c.round != null ? side : t.active ?? side;
    } else {
      delete list[i].doneRound;
      delete list[i].doneSide;
    }
    return entry(c.done ? "complete" : "reopen", list[i]);
  }
  const card = { name, mode: c.mode === "fixed" ? "fixed" : "tactical", vp: Number(c.vp || 0), done: !!c.done };
  list.push(card);
  return entry(card.mode === "fixed" ? "choose" : "draw", card);
}

// js/engine/log.js
var MOVE_VERB = { move: "moves", advance: "advances", fall_back: "falls back", charge: "charges", pile_in: "piles in", consolidate: "consolidates", surge: "surges", reactive: "makes a reactive move", other: "moves" };
var at = (u) => ({ x: round2(u.x), y: round2(u.y), angle: round2(u.angle ?? 0) });
var sameTurn = (e, t) => e.round === t.round && e.side === t.active && e.phase === t.phase;
function recordMoves(state2) {
  const t = state2.turn;
  if (!t?.started || !Array.isArray(state2.units)) return;
  state2.log ??= [];
  for (const u of state2.units) {
    if (u.locationState !== "deployed" || !u.origin) continue;
    const models = u.models || [];
    if (models.some((m) => !(Number(m.mid) > 0))) upgradeUnit(u);
    const mode = u.moveMode || "move", fix = !!t.visit;
    const i = state2.log.findIndex((e2) => e2.kind === "move" && String(e2.unit) === String(u.id) && e2.mode === mode && !!e2.correction === fix && sameTurn(e2, t));
    const e = i >= 0 ? state2.log[i] : null;
    const from = e?.from || at(u.origin), had = new Map((e ? e.paths : []).map((p) => [p.mid, p.pts]));
    const ms = models.map((m) => modelCenter(u, m)), o = u.origin.models, aligned = o?.length === ms.length;
    const start = models.map((m, k) => had.get(m.mid)?.[0] ?? (aligned ? [o[k].x, o[k].y] : null));
    const straight = round2(ms.length && start.every(Boolean) ? Math.max(...ms.map((p, k) => Math.hypot(p.x - start[k][0], p.y - start[k][1]))) : Math.hypot(u.x - from.x, u.y - from.y));
    const cost = routeDistance(u, straight), routed = cost != null;
    const distance = routed ? cost : straight;
    const to = at(u), still = distance < 0.05 && Math.abs(to.angle - from.angle) < 0.5;
    const moveKind = moveType(state2, u);
    if (e && still) {
      state2.log.splice(i, 1);
      delete u.origin.nudged;
      continue;
    }
    if (still) continue;
    const now = models.map((m, k) => [ms[k].x, ms[k].y, heading(u.angle, m.angle)]);
    const legs = models.map((m, k) => (routed ? u.routes[k].map((p, j2) => [p[0], p[1], heading(p[2], j2 === 0 && aligned ? o[k].angle : m.angle)]) : [aligned ? [o[k].x, o[k].y, heading(u.origin.angle, o[k].angle)] : now[k], now[k]]).map((p) => p.map(round2)));
    const nudged = !!u.origin.nudged;
    const mine = new Map(models.map((m, k) => [m.mid, joinPath(had.get(m.mid), legs[k], nudged)]));
    const paths = [.../* @__PURE__ */ new Set([...had.keys(), ...mine.keys()])].sort((a, b) => a - b).map((mid) => ({ mid, pts: mine.get(mid) ?? had.get(mid) }));
    if (e) {
      Object.assign(e, { name: u.name, to, distance, moveKind, paths });
      if (routed) e.routed = true;
      else delete e.routed;
      if (nudged) e.nudged = true;
    } else log(state2, { kind: "move", unit: u.id, name: u.name, mode, moveKind, ...routed ? { routed: true } : {}, ...fix ? { correction: true } : {}, from, to, distance, paths });
  }
}
function routeDistance(u, straight) {
  const cost = currentMoveCost(u);
  return cost != null && straight >= 0.05 && Array.isArray(u.routes) && u.routes.length === (u.models || []).length ? round2(cost) : null;
}
function fromOrigin(u) {
  const o = u.origin?.models, ms = (u.models || []).map((m) => modelCenter(u, m));
  if (o?.length === ms.length && ms.length) return round2(Math.max(...ms.map((p, k) => Math.hypot(p.x - o[k].x, p.y - o[k].y))));
  return u.origin ? round2(Math.hypot(u.x - u.origin.x, u.y - u.origin.y)) : 0;
}
var heading = (unit, own) => (((Number(unit) || 0) + (Number(own) || 0)) % 360 + 360) % 360;
var samePoint = (a, b) => Math.hypot(a[0] - b[0], a[1] - b[1]) < 0.05;
function joinPath(path, leg, nudged) {
  let pts;
  if (!path?.length) pts = leg;
  else {
    const k = nudged ? 0 : path.findLastIndex((p) => samePoint(p, leg[0]));
    pts = k === 0 ? [path[0], ...leg.slice(1)] : k > 0 ? [...path.slice(0, k), ...leg] : [...path, ...leg];
  }
  pts = pts.filter((p, k) => k === 0 || !(samePoint(p, pts[k - 1]) && p[2] === pts[k - 1][2]));
  return pts.length > 1 ? pts : [pts[0], [...pts[0]]];
}
function rollAdvance(state2, u, roll, rolledBy) {
  u.bonus = Number(roll);
  addEffect(state2, u, { label: "Advanced", expires: "end_of_turn" });
  return log(state2, { kind: "advance", unit: u.id, name: u.name, dice: [Number(roll)], allowance: allowance(u), ...rolledByField(rolledBy) });
}
var rolledByField = (by) => by === "server" || by === "ai" ? { rolledBy: by } : {};
var ROLLED_BY = { server: " (server roll)", ai: " (AI's dice)" };
function rerollAdvance(state2, u, roll, via, rolledBy) {
  if (!hasEffect(u, "Advanced")) throw Error("unit has not advanced");
  if (u.advanceRerolled) throw Error("an Advance roll can be re-rolled only once");
  const from = Number(u.bonus || 0);
  if (via === "stratagem") {
    const side = u.side, have = Number(state2.score?.[side]?.cp || 0);
    if (have < RULESET.rerollCp) throw Error("Not enough CP: " + label("rerollStratagem") + " costs " + RULESET.rerollCp + ", " + sideName(state2, side) + " has " + have);
    cpChange(state2, side, -RULESET.rerollCp, { reason: label("rerollStratagem"), source: "stratagem" });
  }
  u.bonus = Number(roll);
  u.advanceRerolled = true;
  return log(state2, { kind: "advance_reroll", unit: u.id, name: u.name, from, to: Number(roll), via: String(via ?? ""), allowance: allowance(u), ...rolledByField(rolledBy) });
}
function cancelAdvance(state2, u) {
  if (!hasEffect(u, "Advanced")) throw Error("unit has not advanced");
  removeEffect(state2, u, "Advanced");
  u.bonus = 0;
  delete u.advanceRerolled;
  return log(state2, { kind: "advance_cancel", unit: u.id, name: u.name });
}
function rollCharge(state2, u, dice, opts = {}) {
  recordMoves(state2);
  const roll = Math.min(RULESET.limits.charge.max, dice.reduce((a, b) => a + Number(b), 0) + (Number(opts.mod) || 0));
  resetOrigin(u, "charge");
  u.bonus = roll - Number(u.move || 0);
  const foes = (state2.units || []).filter((v) => v.side !== u.side && isOnTable(v));
  const tgt = opts.target != null ? findUnit(state2, opts.target) : foes.map((v) => ({ v, d: unitDistance(u, v) })).sort((a, b) => a.d - b.d)[0]?.v;
  const distance = tgt ? round2(unitDistance(u, tgt)) : null, reachable = distance == null ? null : roll > distance + EPS;
  if (reachable !== false) addEffect(state2, u, { label: "Charged", expires: "end_of_turn" });
  return log(state2, { kind: "charge", unit: u.id, name: u.name, dice: dice.map(Number), roll, allowance: allowance(u), target: tgt?.name ?? null, targetId: tgt?.id ?? null, distance, reachable });
}
function startPileIn(state2, u, mode = "pile_in") {
  recordMoves(state2);
  resetOrigin(u, mode);
  u.bonus = PILE_IN - Number(u.move || 0);
}
function useStratagem(state2, side, strat, u) {
  upgradeState(state2);
  const sc = state2.score[side], cpFrom = Number(sc.cp || 0);
  const cp = Math.max(0, Number(strat.cp || 0) + Math.min(RULESET.limits.cpRise, Number(strat.cpChange) || 0));
  if (cp > cpFrom) throw Error("Not enough CP: " + strat.name + " costs " + cp + ", " + sideName(state2, side) + " has " + cpFrom);
  cpChange(state2, side, -cp, { reason: strat.name, source: "stratagem" });
  return log(state2, { kind: "stratagem", side, turnSide: state2.turn?.active ?? side, name: strat.name, cp, unit: u?.id ?? null, unitName: u?.name ?? null, cpFrom, cpTo: sc.cp });
}
var PLACE_ACTION = (from, to, u) => to === "reserves" ? "reserves" : to === "embarked" ? "embark" : to === "undeployed" ? "undeploy" : from === "embarked" ? "disembark" : from === "undeployed" ? "deploy" : ["drop in", "quick arrival", "deploy reserves"].includes(canonicalArrival(u.arrivalMethod)) ? canonicalArrival(u.arrivalMethod) : "deploy reserves";
function recordSave(prior, next, opts = {}) {
  next.log ??= [];
  const since = Math.max(Number(prior?.logSeq) || 0, ...(prior?.log || []).map((e) => Number(e.seq) || 0));
  recordMoves(next);
  const before = new Map((prior?.units || []).map((u) => [String(u.id), u.locationState ?? "deployed"]));
  for (const u of next.units || []) {
    if (u.placing) continue;
    const from = before.get(String(u.id)), to = u.locationState ?? "deployed";
    const mine = (e) => e.kind === "placement" && String(e.unit) === String(u.id);
    if (from != null && from !== to && from !== "destroyed" && to !== "destroyed") {
      const action = PLACE_ACTION(from, to, u);
      const fields = { name: u.name, from, to, action, ...to === "deployed" ? at(u) : {}, ...to === "embarked" ? { transport: findUnit(next, u.transportId)?.name ?? null } : {} };
      const done = next.log.find((e) => mine(e) && Number(e.seq) > since && e.from === from && e.to === to);
      if (done) Object.assign(done, fields);
      else log(next, { kind: "placement", unit: u.id, side: u.side, ...fields });
    } else if (to === "deployed" && !next.turn?.started) {
      const e = next.log.findLast?.(mine) ?? [...next.log].reverse().find(mine);
      if (e && e.to === "deployed" && (e.x !== round2(u.x) || e.y !== round2(u.y) || e.angle !== round2(u.angle ?? 0))) Object.assign(e, at(u));
    }
  }
  if (Array.isArray(opts.warnings)) noteWarnings(next, opts.warnings);
  if (opts.by) {
    for (const e of next.log) if (Number(e.seq) > since) e.by = opts.by;
    if (opts.note != null && !next.log.some((e) => e.kind === "proposal" && Number(e.seq) > since)) log(next, { kind: "proposal", by: opts.by, note: String(opts.note).slice(0, 500) });
  }
  return next;
}
var thisPhase = (e, t) => e.round === t.round && e.phase === t.phase && e.side === t.active && !e.stage;
function noteWarnings(state2, rows) {
  const t = state2.turn || {};
  if (!t.started) return;
  const linesFor = /* @__PURE__ */ new Map();
  for (const r of rows)
    r.lines.forEach((line, i) => {
      const named = Object.keys(r.lineMids?.[i] || {});
      for (const id of named.length ? named : r.units.map(String)) {
        const list = linesFor.get(String(id)) ?? [];
        if (!list.includes(line)) list.push(line);
        linesFor.set(String(id), list);
      }
    });
  const done = /* @__PURE__ */ new Set();
  for (const e of [...state2.log].reverse()) {
    if (!(e.kind === "move" || e.kind === "placement" && e.to === "deployed") || !thisPhase(e, t) || done.has(String(e.unit))) continue;
    done.add(String(e.unit));
    const lines = linesFor.get(String(e.unit));
    if (lines?.length) e.warnings = lines;
    else delete e.warnings;
  }
}
function revisionEntries(prior, next) {
  const seen = new Map((prior?.log || []).map((e) => [e.seq != null ? "#" + e.seq : JSON.stringify(e), JSON.stringify(e)]));
  return (next?.log || []).filter((e) => {
    const k = e.seq != null ? "#" + e.seq : JSON.stringify(e);
    return !seen.has(k) || seen.get(k) !== JSON.stringify(e);
  });
}
var inch = (n) => round2(Number(n) || 0) + "\u2033";
var PLACE_TEXT = { deploy: "deploys", reserves: "goes into reserves", embark: "embarks", disembark: "disembarks", undeploy: "is taken off the table", "deploy reserves": "arrives from reserves" };
var placeText = (action) => {
  const a = canonicalArrival(action), id = Object.keys(ARRIVAL).find((k) => ARRIVAL[k] === a);
  return id ? "arrives by " + label(id) : PLACE_TEXT[a];
};
var rolled = (dice, re, drop) => {
  const was = new Map((re || []).map(([i, v]) => [i, v])), gone = new Set(drop || []);
  return "[" + (dice || []).map((d, i) => {
    const t = was.has(i) ? was.get(i) + "\u2192" + d : d;
    return gone.has(i) ? "(" + t + " dropped)" : t;
  }).join(", ") + "]";
};
function attackText(e, nm) {
  const parts = [], need = (n, on) => (n ?? on) == null ? "" : (n ?? on) + "+ ";
  if (e.autoHit) parts.push("automatic, " + (e.hitCount ?? e.attacks ?? 0) + " hits");
  else if (e.hits?.length) {
    const extra = [e.hitExtra ? e.hitExtra + " extra" : null, e.autoWounds ? e.autoWounds + " auto-wounding" : null].filter(Boolean);
    parts.push("hit " + need(e.hitNeed, e.hitOn) + rolled(e.hits, e.hitRe, e.hitDrop) + " = " + (e.hitCount ?? 0) + " hits" + (extra.length ? " (" + extra.join(", ") + ")" : ""));
  } else if (e.attacks != null) parts.push(e.attacks + " attacks");
  if (e.wounds?.length) parts.push("wound " + need(e.woundNeed, e.woundOn) + rolled(e.wounds, e.woundRe, e.woundDrop) + " = " + (e.woundCount ?? 0) + " wounds" + (e.dev ? ", " + e.dev + " as mortal wounds" : ""));
  if (e.saves?.length) parts.push("save " + need(e.saveNeed, e.saveOn) + rolled(e.saves, e.saveRe, e.saveDrop) + " = " + (e.failed ?? 0) + " failed");
  else if (e.failed) parts.push("no save, " + e.failed + " failed");
  if (e.dmgDice?.length) parts.push("damage " + rolled(e.dmgDice));
  if (e.ignoreDice?.length) parts.push(label("ignoreWounds") + " " + e.ignoreOn + "+ " + rolled(e.ignoreDice));
  const dmg = (e.damage || []).reduce((a, b) => a + b, 0);
  if (dmg) parts.push(dmg + " damage");
  if (e.mortal) parts.push(e.mortal + " mortal");
  if (!dmg && !e.mortal) parts.push("no damage");
  else if (e.slain != null) parts.push(e.slain + " slain" + (e.wiped ? ", unit wiped out" : ""));
  return (e.attacker != null ? nm(e.attacker) + " \xB7 " : "") + (e.weapon || "Attack") + " \u2192 " + nm(e.target) + ": " + parts.join("; ");
}
function diceText(e) {
  const d = e.dice || [];
  if (e.d3) return "D3 = " + Math.ceil(d[0] / 2);
  if (e.need) return d.length + " rolled, " + e.need + "+ " + rolled(d) + " = " + d.filter((x) => x >= e.need).length + " successes";
  return d.length === 1 ? "D6 = " + d[0] : d.join(" + ") + " = " + d.reduce((a, b) => a + b, 0);
}
function entryText(e, state2) {
  const nm = (id, fallback) => findUnit(state2 || {}, id)?.name ?? fallback ?? "a unit";
  const side = (s) => sideName(state2, s);
  const pre = e.by === "ai" && e.kind !== "proposal" ? "AI: " : "";
  const t = (() => {
    switch (e.kind) {
      case "move":
        return e.correction ? e.name + " adjusted " + inch(e.distance) + " (" + [e.moveKind && e.moveKind !== "move" ? e.moveKind.replace(/_/g, " ") : null, e.routed ? "route" : null, "correction"].filter(Boolean).join(", ") + ")" : e.name + " " + (MOVE_VERB[e.moveKind] || MOVE_VERB[e.mode] || "moves") + " " + inch(e.distance) + (e.routed ? " (route)" : "");
      case "visit":
        return "Back to " + (PHASE_LABEL[e.to?.phase] || e.to?.phase) + " to correct the board";
      case "visit_end":
        return "Returned to Round " + e.to?.round + " \xB7 " + side(e.to?.active) + " \xB7 " + (PHASE_LABEL[e.to?.phase] || e.to?.phase);
      case "advance":
        return e.name + " advances +" + inch(e.dice?.[0]) + " (allowance " + inch(e.allowance) + ")" + (ROLLED_BY[e.rolledBy] ?? "");
      case "advance_reroll":
        return e.name + " re-rolls its Advance (" + e.via + "): " + e.from + " \u2192 " + e.to + "\u2033" + (ROLLED_BY[e.rolledBy] ?? "");
      case "advance_cancel":
        return e.name + " cancels its Advance";
      case "charge":
        return e.name + " charge roll " + e.roll + " (" + (e.dice || []).join("+") + ")" + (e.target ? " at " + e.target + " " + inch(e.distance) + (e.reachable ? ", roll beats the distance (path not checked)" : ", short") : "");
      case "placement":
        return e.name + " " + (placeText(e.action) || e.action) + (e.action === "embark" && e.transport ? " in " + e.transport : "");
      case "stratagem":
        return side(e.side) + " use " + e.name + " (" + e.cp + "CP)" + (e.unitName ? " on " + e.unitName : "") + " \xB7 CP " + e.cpFrom + "\u2192" + e.cpTo;
      case "attack":
        return attackText(e, nm);
      case "dice":
        return "Dice: " + diceText(e);
      case "nerve":
        return e.name + " " + label("nerveTest").toLowerCase() + " " + (e.dice || []).join(" + ") + " = " + (e.dice || []).reduce((a, b) => a + b, 0) + (e.ld != null ? " vs Ld " + e.ld + "+: " + (e.passed ? "passed" : label("shaken").toLowerCase()) : " (no Leadership on file)");
      case "damage":
        return e.name + " takes " + e.amount + " damage" + (e.removed ? ", " + e.removed + " model(s) removed" : "") + (e.destroyed ? ", destroyed" : "");
      case "casualties":
        return e.name + ": " + e.removed + " model(s) removed" + (e.models?.length ? ": " + e.models.join(", ") : "");
      case "destroyed":
        return e.name + " destroyed";
      case "revive":
        return e.name + ": a model is back";
      case "restored":
        return e.name + " back on the table";
      case "effect":
        return e.name + ": " + e.label;
      case "phase":
      case "phase_set":
        return "Round " + e.to?.round + " \xB7 " + side(e.to?.active) + " \xB7 " + (PHASE_LABEL[e.to?.phase] || e.to?.phase);
      case "score":
        return side(e.side) + " " + (e.mission ? "score " + e.mission : (e.score === "cp" ? "CP" : e.score) + " " + (e.delta > 0 ? "+" : "") + e.delta) + (e.reason ? " (" + e.reason + ")" : "");
      case "muster":
        return "Muster: " + (e.armies?.p1 ?? side("p1")) + " vs " + (e.armies?.p2 ?? side("p2")) + " \xB7 map " + (e.map?.id ?? "plain board") + " (" + (e.map?.how === "rolled" ? "rolled " + e.map.roll : e.map?.how || "picked") + ")";
      case "deployment_start":
        return "Deployment starts \xB7 attacker " + side(e.attacker);
      case "deployment_end":
        return "Deployment done \xB7 " + side(e.first) + " go first";
      case "datasheet_fix": {
        const sh = catalog.find((x) => x.slug === e.sheet)?.name || e.sheet;
        return sh + " " + e.name + ": " + e.key + (e.value == null ? " correction removed" : " " + (e.was ?? "\u2013") + " \u2192 " + e.value);
      }
      case "gear":
        return e.name + ": " + (e.models || []).map((n) => "#" + n).join(", ") + " now carry " + ((e.gear || []).join(", ") || "nothing");
      case "secondary":
        return side(e.side) + " " + ({ remove: "put back", undiscard: "take back the discard of" }[e.action] || e.action) + " " + e.name + (e.action === "draw" || e.action === "choose" ? " (" + e.mode + ")" : "");
      case "proposal":
        return "AI proposal approved" + (e.modified ? " with the player's changes" : "") + (e.via === "chat" ? " in chat" : "") + (e.note ? ": " + e.note : "");
      default:
        return e.kind + (e.name ? " " + e.name : "");
    }
  })();
  return pre + t + (e.late ? " (added later)" : "");
}
function unitSummary(u, opts = {}) {
  const slain = (u.models || []).filter((m) => m.slain).length, alive2 = (u.models?.length || 0) - slain, lost = u.casualties?.length || 0;
  const s = {
    id: u.id,
    name: u.name,
    side: u.side,
    status: u.locationState,
    models: alive2 + "/" + (alive2 + slain + lost)
  };
  if (slain) {
    s.slain = slain;
    if (!alive2) s.allSlain = true;
  }
  if (u.locationState === "deployed") {
    s.x = round2(u.x);
    s.y = round2(u.y);
    if (u.vehicle && u.angle) s.angle = round2(u.angle);
  }
  if (u.wounds) {
    const hurt = (u.models || []).filter((m) => !m.slain && m.wounds < maxWounds(u, m)).map((m) => m.wounds);
    s.W = u.wounds;
    if (hurt.length) s.wounded = hurt;
  }
  s.move = allowance(u) == null ? "no limit" : round2(allowance(u));
  if (u.spent && u.locationState === "deployed") s.moved = round2(u.spent);
  if (u.attachedTo != null) s.attachedTo = u.attachedTo;
  if (u.transportId != null && u.locationState === "embarked") s.in = u.transportId;
  if (u.effects?.length) s.effects = u.effects.map((e) => e.label);
  if (u.datasheet) s.datasheet = u.datasheet;
  if (opts.loadout && u.loadout?.length) s.loadout = u.loadout;
  if (u.needsEmergencyDisembark) s.emergencyDisembark = true;
  return s;
}
function threatMap(state2, side, limit = 3) {
  const mine = state2.units.filter((u) => u.side === side && isOnTable(u));
  const theirs = state2.units.filter((u) => u.side !== side && isOnTable(u));
  return mine.map((u) => ({
    id: u.id,
    name: u.name,
    nearest: theirs.map((v) => ({ id: v.id, name: v.name, d: round2(unitDistance(u, v)) })).sort((a, b) => a.d - b.d).slice(0, limit)
  }));
}
function recordChange(prior, next) {
  const c = stateChange(prior, next);
  if (!c) return null;
  const e = describeChanges(prior, next);
  if (e.length) c.e = e;
  return c;
}
function describeChanges(prev, next) {
  const out = [];
  if (!prev || !next) return out;
  const pt2 = prev.turn || {}, nt = next.turn || {};
  if (pt2.round !== nt.round || pt2.active !== nt.active || pt2.phase !== nt.phase)
    out.push({ type: "phase", text: "Round " + nt.round + " \xB7 " + sideName(next, nt.active) + " \xB7 " + (PHASE_LABEL[nt.phase] || nt.phase) });
  for (const s of SIDES) {
    const a = prev.score?.[s] || {}, b = next.score?.[s] || {};
    for (const k of ["primary", "secondary", "cp"]) if (Number(a[k] || 0) !== Number(b[k] || 0)) out.push({ type: "score", side: s, kind: k, from: Number(a[k] || 0), to: Number(b[k] || 0) });
    const cards = (x) => (x.secondaries || []).map((c) => ({ name: c.name, mode: c.mode, done: !!c.done }));
    if (JSON.stringify(cards(a)) !== JSON.stringify(cards(b))) out.push({ type: "secondaries", side: s, cards: cards(b) });
  }
  const pu = new Map((prev.units || []).map((u) => [String(u.id), u]));
  for (const u of next.units || []) {
    const o = pu.get(String(u.id));
    if (!o) {
      out.push({ type: "added", unit: u.name });
      continue;
    }
    if (o.locationState !== u.locationState) out.push({ type: "location", unit: u.name, id: u.id, from: o.locationState, to: u.locationState });
    else if (u.locationState === "deployed" && (Math.abs(o.x - u.x) > 0.01 || Math.abs(o.y - u.y) > 0.01 || (o.angle || 0) !== (u.angle || 0)))
      out.push({ type: "moved", unit: u.name, id: u.id, from: [round2(o.x), round2(o.y)], to: [round2(u.x), round2(u.y)], distance: routeDistance(u, fromOrigin(u)) ?? round2(Math.hypot(o.x - u.x, o.y - u.y)) });
    const om = o.models?.length || 0, nm = u.models?.length || 0;
    if (om !== nm) out.push({ type: "models", unit: u.name, id: u.id, from: om, to: nm });
    const ow = (o.models || []).reduce((s, m) => s + (m.wounds || 0), 0), nw = (u.models || []).reduce((s, m) => s + (m.wounds || 0), 0);
    if (om === nm && ow !== nw) out.push({ type: "wounds", unit: u.name, id: u.id, from: ow, to: nw });
    const oe = (o.effects || []).map((e) => e.label).sort().join("|"), ne = (u.effects || []).map((e) => e.label).sort().join("|");
    if (oe !== ne) out.push({ type: "effects", unit: u.name, id: u.id, effects: (u.effects || []).map((e) => e.label) });
  }
  const kept = new Set((next.units || []).map((u) => String(u.id)));
  for (const u of prev.units || []) if (!kept.has(String(u.id))) out.push({ type: "removed", unit: u.name, id: u.id });
  return out;
}

// js/engine/allocation.js
var num = (v) => {
  const n = parseInt(String(v ?? "").replace(/[^\d-]/g, ""), 10);
  return Number.isFinite(n) ? n : null;
};
var isCharacter = (sheet) => (sheet?.keywords || []).some((k) => String(k).toUpperCase() === "CHARACTER");
function allocationGroups(members, sheetOf2) {
  const groups = [];
  for (const u of members || []) {
    const sheet = sheetOf2(u);
    if (!sheet) return null;
    const character = isCharacter(sheet);
    for (const m of u.models || []) {
      if (m.slain) continue;
      const p = modelProfile(sheet, m), Sv = num(p?.Sv);
      if (Sv == null) return null;
      const W = maxWounds(u, m, sheet) ?? 1, invuln = num(p?.invuln), wounds = m.wounds ?? W;
      const id = character ? "c:" + u.id + ":" + m.mid : "g:" + W + "|" + Sv + "|" + (invuln ?? "-");
      let g = groups.find((x) => x.id === id);
      if (!g) groups.push(g = { id, label: "", units: [], character, W, Sv, invuln, models: [], wounded: false });
      if (!g.units.includes(u.name)) g.units.push(u.name);
      g.models.push({ unit: u.id, mid: m.mid, wounds, max: W });
      if (wounds < W) g.wounded = true;
    }
  }
  return groups.map(({ units, ...g }) => ({ ...g, label: units.join(" + ") }));
}
function autoOrder(groups) {
  const rank = (g) => (g.character ? 2 : 0) + (g.wounded ? 0 : 1);
  const unitOf = (g) => String(g.models?.[0]?.unit), units = [...new Set(groups.map(unitOf))];
  return groups.map((g, i) => [g, i]).sort(([a, i], [b, j2]) => rank(a) - rank(b) || (a.character ? 0 : units.indexOf(unitOf(a)) - units.indexOf(unitOf(b)) || (b.models?.length || 0) - (a.models?.length || 0)) || i - j2).map(([g]) => g.id);
}
function resolveSaves(r) {
  const groups = (r.groups || []).map((g) => ({ ...g, models: g.models.map((m) => ({ ...m })) }));
  const order = [...(r.order || []).map((id) => groups.find((g) => g.id === id)).filter(Boolean), ...groups.filter((g) => !(r.order || []).includes(g.id))];
  const alive2 = (g) => g.models.some((m) => m.wounds > 0);
  const current = () => {
    const p = r.precision && groups.find((g) => g.id === r.precision);
    return p && alive2(p) ? p : order.find(alive2) || null;
  };
  const needOf = (g) => Math.min(7, Math.max(2, r.set != null ? r.set : g.Sv == null || g.Sv >= 7 ? 7 : g.Sv + (r.pen || 0) - (r.saveMod || 0) + (r.adj || 0)));
  const savedBy = (g, die) => die !== 1 && (die >= needOf(g) || g.invuln != null && die >= g.invuln);
  const fixed = diceFixed(r.damage), dmgQ = r.damageDice || [], igQ = r.ignoreDice || [];
  const prefer = r.prefer || [];
  let usedDamage = 0, usedIgnore = 0, pending = null, stalled = null, stuckPoints = 0;
  const rows = [], mortal = [], hits = [], slain = [];
  const inflict = (g) => {
    let raw = fixed;
    if (raw == null) {
      if (usedDamage >= dmgQ.length) {
        stalled = "damage";
        return null;
      }
      raw = Number(dmgQ[usedDamage++]?.total ?? dmgQ[usedDamage - 1]) || 0;
    }
    const damage = modifyCharacteristic(raw, r.dChanges || [], r.dLimit || { min: 1 });
    let ignored = 0;
    if (r.ignoreOn != null) for (let k = 0; k < damage; k++) {
      if (usedIgnore >= igQ.length) {
        stalled = "ignore";
        stuckPoints = damage - k;
        return null;
      }
      if (Number(igQ[usedIgnore++]) >= r.ignoreOn) ignored++;
    }
    const rank = (x) => {
      const k = prefer.findIndex((p) => String(p.unit) === String(x.unit) && Number(p.mid) === x.mid);
      return k < 0 ? Infinity : k;
    };
    const living = g.models.filter((x) => x.wounds > 0);
    const m = living.find((x) => x.wounds < x.max) || [...living].sort((a, b) => rank(a) - rank(b))[0];
    const lost = Math.min(m.wounds, damage - ignored);
    m.wounds -= lost;
    if (lost > 0) hits.push({ unit: m.unit, mid: m.mid, damage: lost });
    if (m.wounds <= 0) slain.push({ unit: m.unit, mid: m.mid });
    return { group: g.id, unit: m.unit, mid: m.mid, damage, ignored, lost };
  };
  const sorted = (r.saves || []).map((die, index) => ({ die, index })).sort((a, b) => a.die - b.die || a.index - b.index);
  let failed = 0;
  for (let i = 0; i < sorted.length; i++) {
    const { die, index } = sorted[i], g = current();
    if (!g) {
      rows.push({ index, die, group: null, unit: null, mid: null, need: null, invuln: null, saved: null, damage: 0, ignored: 0, lost: 0 });
      continue;
    }
    const row = { index, die, group: g.id, need: needOf(g), invuln: g.invuln, saved: savedBy(g, die), unit: null, mid: null, damage: 0, ignored: 0, lost: 0 };
    if (!row.saved) {
      const a = stalled ? null : inflict(g);
      if (a) Object.assign(row, a, { group: g.id });
      else row.waiting = true;
      failed++;
    }
    rows.push(row);
  }
  let devLeft = r.dev || 0;
  for (let k = 0; k < (r.dev || 0) && !stalled; k++) {
    const g = current();
    if (!g) break;
    const a = inflict(g);
    if (a) {
      mortal.push(a);
      devLeft--;
    }
  }
  if (stalled) {
    const waiting = rows.filter((x) => x.waiting).length;
    if (stalled === "damage") pending = { damage: Math.max(1, waiting + devLeft), ignore: 0 };
    else pending = { damage: 0, ignore: Math.max(1, stuckPoints + (waiting - 1 + devLeft) * (fixed ?? 1)) };
  }
  return {
    rows,
    mortal,
    hits,
    slain,
    unsaved: failed + (r.dev || 0),
    pending,
    usedDamage,
    usedIgnore,
    order: order.map((g) => g.id),
    needs: Object.fromEntries(groups.map((g) => [g.id, needOf(g)]))
  };
}

// js/engine/turns.js
function finishDeployment(state2, { firstSide, rolloff } = {}) {
  if (!SIDES.includes(firstSide)) throw Error("firstSide must be one of " + SIDES.join(", "));
  upgradeState(state2);
  const setup = state2.setup ??= {};
  setup.deploying = false;
  setup.deployed = true;
  setup.firstSide = firstSide;
  for (const u of state2.units || []) if (isOnTable(u)) resetOrigin(u);
  if (rolloff) setup.firstTurnRolloff = rolloff;
  state2.turn = defaultTurn(setup);
  for (const s of SIDES) if (!(state2.score[s].cpLog || []).some((r) => r.source === "command" && Number(r.round) === 1))
    cpChange(state2, s, RULESET.cpPerCommandPhase, { reason: "command phase", source: "command" });
  log(state2, { kind: "deployment_end", first: firstSide, rolloff: rolloff || null });
  return state2.turn;
}
function advancePhase(state2, opts = {}) {
  upgradeState(state2);
  if (state2.turn?.visit) {
    const t0 = state2.turn, from2 = { round: t0.round, active: t0.active, phase: t0.phase };
    returnFromVisit(state2);
    return { from: from2, to: { ...state2.turn }, turnEnded: false, roundEnded: false, gameOver: false, expired: [], prompts: [], returned: true };
  }
  recordMoves(state2);
  for (const u of state2.units) if (u.models?.some((m) => m.slain)) removeSlain(state2, u);
  const t = state2.turn;
  const from = { round: t.round, active: t.active, phase: t.phase };
  const expired = [];
  const i = PHASES.indexOf(t.phase);
  expired.push(...expireEffects(state2, { type: "phase_end", side: t.active, round: t.round, phase: t.phase }));
  let turnEnded = false, roundEnded = false, gameOver = false;
  if (i < PHASES.length - 1) {
    t.phase = PHASES[i + 1];
  } else {
    turnEnded = true;
    expired.push(...expireEffects(state2, { type: "turn_end", side: t.active, round: t.round, phase: t.phase }));
    if (t.active === t.first) {
      t.active = other(t.active);
    } else {
      roundEnded = true;
      expired.push(...expireEffects(state2, { type: "round_end", side: t.active, round: t.round }));
      if (t.round >= (opts.maxRounds || RULESET.rounds)) gameOver = true;
      else {
        t.round += 1;
        t.active = t.first;
      }
    }
    t.phase = "command";
  }
  if (gameOver) {
    t.over = true;
    t.phase = PHASES.at(-1);
  }
  if (t.phase === "command" && !gameOver) {
    expired.push(...expireEffects(state2, { type: "command_start", side: t.active, round: t.round }));
    if (opts.autoCP !== false) for (const s of SIDES) cpChange(state2, s, RULESET.cpPerCommandPhase, { reason: "command phase", source: "command" });
  }
  for (const s of SIDES) state2.score[s].cpByRound[t.round] = state2.score[s].cp;
  for (const u of state2.units) {
    u.bonus = 0;
    delete u.moveMode;
    delete u.extraMove;
    if (u.locationState === "deployed") resetOrigin(u);
  }
  t.started = true;
  delete t.set;
  log(state2, { kind: "phase", from, to: { round: t.round, active: t.active, phase: t.phase }, expired: expired.length });
  return { from, to: { ...t }, turnEnded, roundEnded, gameOver, expired, prompts: phasePrompts(state2) };
}
function commandCpOffers(state2, side, lib, sheetsOf) {
  const t = state2?.turn;
  if (!t || !(t.started || state2.setup?.deployed) || t.phase !== "command" || t.visit || t.set || t.over) return [];
  const done = new Set(state2.score?.[side]?.cpRulesApplied || []), out = [];
  let room = state2.score?.[side] ? cpStatus(state2, side).room : Infinity;
  for (const r of sideCpRules(state2, side, lib, sheetsOf)) {
    const c = cpRule(r);
    if (!c) continue;
    if (c.when === "round_start" && t.active !== t.first) continue;
    if (c.when === "your_command" && t.active !== side) continue;
    const key = t.round + "/" + t.active + "/" + r.name;
    if (done.has(key)) continue;
    let auto = false, reason;
    if (c.when === "other") reason = "Its timing isn't a command phase or the start of the battle round: check when it applies";
    else if (c.condition === null) {
      auto = true;
      reason = c.when === "round_start" ? "Start of the battle round" : "Your Command phase";
    } else if (c.condition === "warlord_has") {
      auto = warlordHas(state2, side, r.name, lib, sheetsOf);
      reason = auto ? "Your Warlord has " + r.name : "Only if your Warlord has " + r.name + ", and it doesn't seem to";
    } else reason = "Only if: " + c.condition;
    if (auto && c.cp > room) {
      auto = false;
      reason = "Over the " + RULESET.cpPerRoundCap + "-per-round cap: take it only if a rule allows it (" + reason + ")";
    } else if (auto) room -= c.cp;
    out.push({ rule: { name: r.name, source: r.source, kind: r.kind, summary: c.text }, cp: c.cp, when: c.when, condition: c.condition, key, auto, reason });
  }
  return out;
}
function setPhase(state2, { round, active, phase }) {
  upgradeState(state2);
  recordMoves(state2);
  if (round != null) state2.turn.round = clamp(Math.floor(round), 1, 5);
  if (active && SIDES.includes(active)) state2.turn.active = active;
  if (phase && PHASES.includes(phase)) state2.turn.phase = phase;
  delete state2.turn.visit;
  state2.turn.set = true;
  for (const u of state2.units) {
    u.bonus = 0;
    delete u.moveMode;
    delete u.extraMove;
    delete u.visitSpent;
    if (u.locationState === "deployed") resetOrigin(u);
  }
  log(state2, { kind: "phase_set", to: { ...state2.turn } });
  return state2.turn;
}
var centres = (u) => (u.models || []).map((m) => {
  const p = modelCenter(u, m);
  return [p.x, p.y];
});
function visitPhase(state2, { round, active, phase }) {
  upgradeState(state2);
  recordMoves(state2);
  const t = state2.turn;
  if (!t.visit) {
    const saved = {};
    for (const u of state2.units) if (u.locationState === "deployed") {
      saved[u.id] = { origin: u.origin ? structuredClone(u.origin) : null, moveMode: u.moveMode ?? null, routes: u.routes ? structuredClone(u.routes) : null, moveCost: u.moveCost ?? null, moveCostAt: u.moveCostAt ?? null, moveKind: u.moveKind ?? null, moveTicks: u.moveTicks ? [...u.moveTicks] : null, bonus: u.bonus ?? 0, extraMove: !!u.extraMove, at: centres(u), x: u.x, y: u.y };
    }
    t.visit = { from: { round: t.round, active: t.active, phase: t.phase, ...t.over ? { over: true } : {} }, saved };
  }
  delete t.over;
  if (round != null) t.round = clamp(Math.floor(round), 1, 5);
  if (active && SIDES.includes(active)) t.active = active;
  if (phase && PHASES.includes(phase)) t.phase = phase;
  const here = (e) => e.round === t.round && e.side === t.active && e.phase === t.phase;
  for (const u of state2.units) {
    delete u.extraMove;
    delete u.visitSpent;
    u.bonus = 0;
    delete u.moveMode;
    if (u.locationState !== "deployed") continue;
    const mine = (e2) => String(e2.unit) === String(u.id) && here(e2);
    const e = (state2.log || []).findLast((x) => x.kind === "move" && !x.correction && mine(x));
    resetOrigin(u, e?.mode);
    if (e?.moveKind) u.moveKind = e.moveKind;
    if (e?.routed && Number.isFinite(e.distance)) {
      const now = centresOf(u), by = new Map(e.paths.map((p) => [p.mid, p.pts])), routes = u.models.map((m) => by.get(m.mid));
      if (routes.every((r, k) => r?.length && Math.hypot(r[r.length - 1][0] - now[k][0], r[r.length - 1][1] - now[k][1]) < 0.05)) {
        u.priorRoutes = structuredClone(routes);
      }
    }
    u.visitSpent = Number(e?.distance) || 0;
    if (t.phase === "movement") {
      const a = (state2.log || []).findLast((x) => x.kind === "advance" && mine(x));
      if (a) u.bonus = Number(a.dice?.[0]) || 0;
    } else if (t.phase === "charge") {
      const c = (state2.log || []).findLast((x) => x.kind === "charge" && mine(x));
      if (c) u.bonus = Number(c.roll) - Number(u.move || 0);
    } else if (t.phase === "fight") u.bonus = PILE_IN - Number(u.move || 0);
  }
  log(state2, { kind: "visit", to: { round: t.round, active: t.active, phase: t.phase } });
  return t;
}
function returnFromVisit(state2) {
  const t = state2.turn, v = t?.visit;
  if (!v) return t;
  recordMoves(state2);
  t.round = v.from.round;
  t.active = v.from.active;
  t.phase = v.from.phase;
  if (v.from.over) t.over = true;
  for (const u of state2.units) {
    delete u.visitSpent;
    delete u.extraMove;
    u.bonus = 0;
    delete u.moveMode;
    if (u.locationState !== "deployed") continue;
    const sv = v.saved?.[u.id];
    if (!sv?.origin) {
      resetOrigin(u);
      continue;
    }
    const o = structuredClone(sv.origin), now = centres(u);
    if (now.length === sv.at.length && o.models?.length === now.length) {
      o.models = o.models.map((p, k) => {
        const dx = now[k][0] - sv.at[k][0], dy = now[k][1] - sv.at[k][1];
        return dx || dy ? { ...p, x: p.x + dx, y: p.y + dy } : p;
      });
      if (u.x !== sv.x || u.y !== sv.y) {
        o.x += u.x - sv.x;
        o.y += u.y - sv.y;
      }
      const open = (state2.log || []).some((e) => e.kind === "move" && !e.correction && String(e.unit) === String(u.id) && e.mode === (sv.moveMode || "move") && e.round === t.round && e.side === t.active && e.phase === t.phase);
      if (open && now.some((p, k) => p[0] !== sv.at[k][0] || p[1] !== sv.at[k][1])) o.nudged = true;
    }
    u.origin = o;
    for (const k of ROUTE_KEYS) delete u[k];
    if (sv.routes?.length === now.length && sv.at.length === now.length) {
      u.routes = sv.routes.map((r, k) => {
        const dx = now[k][0] - sv.at[k][0], dy = now[k][1] - sv.at[k][1];
        return r.map((p) => [p[0] + dx, p[1] + dy, ...p.slice(2)]);
      });
      if (sv.moveCost != null) u.moveCost = sv.moveCost;
      if (sv.moveCost != null && sv.moveCostAt) u.moveCostAt = sv.moveCostAt.map((p, k) => [p[0] + now[k][0] - sv.at[k][0], p[1] + now[k][1] - sv.at[k][1]]);
    }
    if (sv.moveKind) u.moveKind = sv.moveKind;
    if (sv.moveTicks) u.moveTicks = [...sv.moveTicks];
    if (sv.moveMode) u.moveMode = sv.moveMode;
    u.bonus = sv.bonus;
    if (sv.extraMove) u.extraMove = true;
    measureOrigin(u);
  }
  delete t.visit;
  log(state2, { kind: "visit_end", to: { round: t.round, active: t.active, phase: t.phase } });
  return t;
}

// js/engine/terrain.js
var MAX_FIT_ERROR = 0.5;
var close = (ring) => {
  const a = ring[0], b = ring[ring.length - 1];
  return a && b && (a[0] !== b[0] || a[1] !== b[1]) ? [...ring, a] : ring;
};
function placeShape(ring, { x = 0, y = 0, angle = 0, mirrored = false } = {}) {
  const a = Number(angle) * Math.PI / 180, c = Math.cos(a), s = Math.sin(a), m = mirrored ? -1 : 1;
  return ring.map(([px, py]) => {
    const qx = px * m;
    return [x + qx * c - py * s, y + qx * s + py * c];
  });
}
function placeTerrain(catalogue, placements, traced) {
  if (!placements?.length) return traced;
  const byId = new Map((catalogue || []).map((c) => [c.id, c]));
  const used = placements.filter((p) => byId.has(p.catalogue_id) && !(p.fit_error > MAX_FIT_ERROR));
  if (!used.length) return traced;
  const replaced = new Set(used.map((p) => p.source_feature_id).filter(Boolean));
  const tracedBy = new Map(traced.map((f) => [f.feature_id, f]));
  const placesPieces = used.some((p) => byId.get(p.catalogue_id).kind === "piece");
  const out = traced.filter((f) => !replaced.has(f.feature_id) && !(placesPieces && (f.feature_type === "dense" || f.feature_type === "light")));
  const groups = /* @__PURE__ */ new Set();
  for (const p of used) {
    const c = byId.get(p.catalogue_id), src = tracedBy.get(p.source_feature_id);
    const ring = close(placeShape(c.outline, p));
    if (c.kind === "area") {
      const group = p.group_id ?? src?.geometry?.logical_group_id ?? null;
      if (group) groups.add(group);
      out.push({
        ...src,
        feature_id: p.source_feature_id ?? p.placement_id,
        feature_type: "terrain_area",
        catalogue_id: c.id,
        geometry: { ...src?.geometry || {}, type: "Polygon", coordinates: [ring], physical_component: true, logical_group_id: group }
      });
      continue;
    }
    const id = p.placement_id;
    out.push({
      feature_id: id,
      feature_type: c.feature_type,
      catalogue_id: c.id,
      source_feature_id: p.source_feature_id ?? null,
      geometry: { type: "Polygon", coordinates: [ring] }
    });
    for (const [kind, type] of [["floor", "piece_floor"], ["low", "piece_low"]])
      (c.parts?.[kind] || []).forEach((r, i) => out.push({
        feature_id: `${id}/${kind}-${i}`,
        feature_type: type,
        parent_feature_id: id,
        geometry: { type: "Polygon", coordinates: [close(placeShape(r, p))] }
      }));
  }
  for (const g of groups) {
    const members = out.filter((f) => f.feature_type === "terrain_area" && f.geometry?.physical_component && f.geometry.logical_group_id === g);
    const polys = members.map((f) => [f.geometry.coordinates[0]]);
    const i = out.findIndex((f) => f.feature_id === g);
    const row = { ...i >= 0 ? out[i] : { feature_id: g, feature_type: "terrain_area" } };
    row.geometry = {
      ...row.geometry || {},
      physical_component: false,
      ...polys.length === 1 ? { type: "Polygon", coordinates: polys[0] } : { type: "MultiPolygon", coordinates: polys }
    };
    if (i >= 0) out[i] = row;
    else out.push(row);
  }
  return out;
}
function terrainLabels(features) {
  const out = [];
  for (const f of features || []) {
    const area = f.feature_type === "terrain_area" && !f.geometry?.physical_component;
    const piece = f.feature_type === "dense" || f.feature_type === "light";
    if (!area && !piece) continue;
    const pts = rings(f.geometry).flat();
    if (!pts.length) continue;
    const xs = pts.map((p) => p[0]), ys = pts.map((p) => p[1]);
    const [x0, x1, y0, y1] = [Math.min(...xs), Math.max(...xs), Math.min(...ys), Math.max(...ys)];
    const id = String(f.feature_id), m = /^(logical|layer)-(\d+)$/.exec(id);
    const label2 = m ? (m[1] === "logical" ? "A" : "F") + m[2] : id;
    const top = pts.reduce((b, p) => p[1] < b[1] - 1e-9 || Math.abs(p[1] - b[1]) <= 1e-9 && p[0] < b[0] ? p : b);
    out.push(area ? { id, label: label2, kind: "area", x: top[0], y: top[1] } : { id, label: label2, kind: "piece", x: (x0 + x1) / 2, y: (y0 + y1) / 2 });
  }
  return out;
}

// js/engine/pathgrid.js
var PATH_STEP = 0.5;
var PATH_FACINGS = 24;
var CELL = PATH_STEP / 2;
var TINY = 1e-9;
var GRID_SLACK = Math.sqrt(4 - 2 * Math.SQRT2);
var reachLimit = (allowance2) => Number.isFinite(allowance2) ? allowance2 * GRID_SLACK + PATH_STEP : Infinity;
var withinReach = (cost, allowance2) => cost <= reachLimit(allowance2) + TINY;
var DIRS2 = [[1, 0], [-1, 0], [0, 1], [0, -1], [1, 1], [1, -1], [-1, 1], [-1, -1]];
var TURN_TIE = 1e-4;
var DEADLINE_EVERY = 1024;
var norm = (a) => (a % 360 + 360) % 360;
var turnOf = (a, b) => Math.abs(((a - b) % 360 + 540) % 360 - 180);
function queue() {
  let keys = new Float64Array(1024), ids = new Int32Array(1024), n = 0;
  return {
    get size() {
      return n;
    },
    push(key, id) {
      if (n === keys.length) {
        const k = new Float64Array(n * 2), d = new Int32Array(n * 2);
        k.set(keys);
        d.set(ids);
        keys = k;
        ids = d;
      }
      let i = n++;
      while (i > 0) {
        const p = i - 1 >> 1;
        if (keys[p] <= key) break;
        keys[i] = keys[p];
        ids[i] = ids[p];
        i = p;
      }
      keys[i] = key;
      ids[i] = id;
    },
    pop() {
      const top = ids[0], key = keys[--n], id = ids[n];
      let i = 0;
      for (; ; ) {
        let c = 2 * i + 1;
        if (c >= n) break;
        if (c + 1 < n && keys[c + 1] < keys[c]) c++;
        if (keys[c] >= key) break;
        keys[i] = keys[c];
        ids[i] = ids[c];
        i = c;
      }
      keys[i] = key;
      ids[i] = id;
      return top;
    },
    /** The heap as it stands, and the same heap again: a search carried on pops in the same order. */
    dump() {
      return { keys: keys.slice(0, n), ids: ids.slice(0, n) };
    },
    load(k, d) {
      n = k.length;
      keys = new Float64Array(Math.max(1024, n * 2));
      ids = new Int32Array(keys.length);
      keys.set(k);
      ids.set(d);
    }
  };
}
function cover(R, poly) {
  let x0 = Infinity, y0 = Infinity, x1 = -Infinity, y1 = -Infinity;
  for (const [x, y] of poly) {
    x0 = Math.min(x0, x);
    y0 = Math.min(y0, y);
    x1 = Math.max(x1, x);
    y1 = Math.max(y1, y);
  }
  const c0 = Math.max(0, Math.floor((x0 - R.x0) / CELL)), c1 = Math.min(R.cols - 1, Math.floor((x1 - R.x0) / CELL));
  const r0 = Math.max(0, Math.floor((y0 - R.y0) / CELL)), r1 = Math.min(R.rows - 1, Math.floor((y1 - R.y0) / CELL));
  if (c0 > c1 || r0 > r1) return null;
  const w = c1 - c0 + 1, h = r1 - r0 + 1, edge = new Uint8Array(w * h), inside = new Uint8Array(w * h), n = poly.length;
  for (let i = 0; i < n; i++) {
    const a = poly[i], b = poly[(i + 1) % n], dx = b[0] - a[0], dy = b[1] - a[1];
    const lo = Math.max(r0, Math.floor((Math.min(a[1], b[1]) - R.y0) / CELL + TINY)), hi = Math.min(r1, Math.ceil((Math.max(a[1], b[1]) - R.y0) / CELL - TINY) - 1);
    for (let r = lo; r <= hi; r++) {
      let t0 = 0, t1 = 1;
      if (dy !== 0) {
        const ta = (R.y0 + r * CELL - a[1]) / dy, tb = (R.y0 + (r + 1) * CELL - a[1]) / dy;
        t0 = Math.max(0, Math.min(ta, tb));
        t1 = Math.min(1, Math.max(ta, tb));
      }
      const xa = a[0] + dx * t0, xb = a[0] + dx * t1;
      const ca = Math.max(c0, Math.floor((Math.min(xa, xb) - R.x0) / CELL + TINY)), cb = Math.min(c1, Math.ceil((Math.max(xa, xb) - R.x0) / CELL - TINY) - 1);
      for (let c = ca; c <= cb; c++) edge[(r - r0) * w + c - c0] = 1;
    }
  }
  const xs = [];
  for (let r = r0; r <= r1; r++) {
    const yc = R.y0 + (r + 0.5) * CELL;
    xs.length = 0;
    for (let i = 0; i < n; i++) {
      const a = poly[i], b = poly[(i + 1) % n];
      if (a[1] > yc !== b[1] > yc) xs.push(a[0] + (yc - a[1]) * (b[0] - a[0]) / (b[1] - a[1]));
    }
    xs.sort((p, q) => p - q);
    for (let k = 0; k + 1 < xs.length; k += 2) {
      const ca = Math.max(c0, Math.ceil((xs[k] - R.x0) / CELL - 0.5)), cb = Math.min(c1, Math.floor((xs[k + 1] - R.x0) / CELL - 0.5));
      for (let c = ca; c <= cb; c++) inside[(r - r0) * w + c - c0] = 1;
    }
  }
  return { c0, r0, w, h, edge, inside };
}
function paint(R, poly, open = []) {
  const k = cover(R, poly);
  if (!k) return false;
  const any = new Uint8Array(k.w * k.h), full = new Uint8Array(k.w * k.h);
  for (let i = 0; i < any.length; i++) {
    any[i] = k.edge[i] | k.inside[i];
    full[i] = k.inside[i] & (k.edge[i] ^ 1);
  }
  for (const ring of open) {
    const o = cover(R, ring);
    if (!o) continue;
    for (let r = Math.max(k.r0, o.r0); r < Math.min(k.r0 + k.h, o.r0 + o.h); r++)
      for (let c = Math.max(k.c0, o.c0); c < Math.min(k.c0 + k.w, o.c0 + o.w); c++) {
        const i = (r - k.r0) * k.w + c - k.c0, j2 = (r - o.r0) * o.w + c - o.c0;
        if (o.inside[j2] && !o.edge[j2]) any[i] = 0;
        if (o.inside[j2] || o.edge[j2]) full[i] = 0;
      }
  }
  for (let r = 0; r < k.h; r++)
    for (let c = 0; c < k.w; c++) {
      const i = r * k.w + c, g = (k.r0 + r) * R.cols + k.c0 + c;
      R.any[g] |= any[i];
      R.full[g] |= full[i];
    }
  return true;
}
function prefix(a, cols, rows) {
  const p = new Int32Array((cols + 1) * rows);
  for (let r = 0; r < rows; r++) {
    let s = 0;
    for (let c = 0; c < cols; c++) {
      s += a[r * cols + c];
      p[r * (cols + 1) + c + 1] = s;
    }
  }
  return p;
}
function meets(P, R, rc, rr, runs, off) {
  const w = R.cols + 1;
  for (let k = 0; k < runs.length; k += 3) {
    const r = rr + runs[k], a = rc + runs[k + 1], b = rc + runs[k + 2];
    if (r < 0 || r >= R.rows || a < 0 || b >= R.cols) {
      if (off) return true;
      continue;
    }
    if (P[r * w + b + 1] - P[r * w + a] > 0) return true;
  }
  return false;
}
function slab(poly, y0, y1) {
  let lo = Infinity, hi = -Infinity;
  const n = poly.length;
  for (let i = 0; i < n; i++) {
    const a = poly[i], b = poly[(i + 1) % n];
    if (a[1] >= y0 && a[1] <= y1) {
      lo = Math.min(lo, a[0]);
      hi = Math.max(hi, a[0]);
    }
    for (const y of [y0, y1])
      if ((a[1] - y) * (b[1] - y) < 0) {
        const x = a[0] + (y - a[1]) * (b[0] - a[0]) / (b[1] - a[1]);
        lo = Math.min(lo, x);
        hi = Math.max(hi, x);
      }
  }
  return lo <= hi ? [lo, hi] : null;
}
function stampOf(shapes) {
  let x0 = Infinity, y0 = Infinity, x1 = -Infinity, y1 = -Infinity;
  for (const s of shapes) for (const [x, y] of s) {
    x0 = Math.min(x0, x);
    y0 = Math.min(y0, y);
    x1 = Math.max(x1, x);
    y1 = Math.max(y1, y);
  }
  const i0 = Math.floor(x0 / CELL) - 1, j0 = Math.floor(y0 / CELL) - 1, w = Math.ceil(x1 / CELL) + 1 - i0, h = Math.ceil(y1 / CELL) + 1 - j0;
  const any = new Uint8Array(w * h), inner = new Uint8Array(w * h);
  for (const s of shapes) {
    let lo = Infinity, hi = -Infinity;
    for (const [, y] of s) {
      lo = Math.min(lo, y);
      hi = Math.max(hi, y);
    }
    for (let j2 = Math.floor(lo / CELL + TINY); j2 <= Math.ceil(hi / CELL - TINY) - 1; j2++) {
      const ya = j2 * CELL, yb = ya + CELL, band = slab(s, ya, yb);
      if (!band) continue;
      for (let i = Math.floor(band[0] / CELL + TINY); i <= Math.ceil(band[1] / CELL - TINY) - 1; i++) any[(j2 - j0) * w + i - i0] = 1;
      const top = slab(s, ya, ya), bottom = slab(s, yb, yb);
      if (!top || !bottom) continue;
      const a = Math.max(top[0], bottom[0]), b = Math.min(top[1], bottom[1]);
      for (let i = Math.ceil(a / CELL - TINY); i <= Math.floor(b / CELL + TINY) - 1; i++) inner[(j2 - j0) * w + i - i0] = 1;
    }
  }
  const runs = (bits) => {
    const out = [];
    for (let j2 = 0; j2 < h; j2++)
      for (let i = 0; i < w; i++) {
        if (!bits[j2 * w + i]) continue;
        let e = i;
        while (e + 1 < w && bits[j2 * w + e + 1]) e++;
        out.push(j2 + j0, i + i0, e + i0);
        i = e;
      }
    return Int32Array.from(out);
  };
  return { any: runs(any), inner: runs(inner), shapes };
}
var boxOf2 = (poly) => {
  let x0 = Infinity, y0 = Infinity, x1 = -Infinity, y1 = -Infinity;
  for (const [x, y] of poly) {
    x0 = Math.min(x0, x);
    y0 = Math.min(y0, y);
    x1 = Math.max(x1, x);
    y1 = Math.max(y1, y);
  }
  return { x0, y0, x1, y1 };
};
var boardSize = (state2) => [Number(state2.board?.width) || 44, Number(state2.board?.height) || 60];
function search(state2, u, mi, ctx, { lifted = /* @__PURE__ */ new Set(), maxCost = Infinity, bounds = null, deadline = Infinity, resume = null } = {}) {
  const m = u.models[mi], { w: bw, h: bh, shape } = modelDims(u, m), diag = Math.hypot(bw, bh);
  const F = shape === "circle" || shape === "hexagon" ? 1 : PATH_FACINGS, turn = 360 / F;
  const c = modelCenter(u, m), sx = c.x, sy = c.y, a0 = norm(u.angle ?? 0);
  const [W, H] = boardSize(state2);
  const limit = reachLimit(maxCost);
  const reach = Number.isFinite(limit) ? limit + diag : Infinity;
  const box = bounds || { x0: sx - reach, y0: sy - reach, x1: sx + reach, y1: sy + reach };
  const bx0 = Math.min(sx, Math.max(0, box.x0)), bx1 = Math.max(sx, Math.min(W, box.x1));
  const by0 = Math.min(sy, Math.max(0, box.y0)), by1 = Math.max(sy, Math.min(H, box.y1));
  const cLo = Math.floor((sx - bx0) / PATH_STEP + TINY), rLo = Math.floor((sy - by0) / PATH_STEP + TINY);
  const cols = cLo + Math.floor((bx1 - sx) / PATH_STEP + TINY) + 1, rows = rLo + Math.floor((by1 - sy) / PATH_STEP + TINY) + 1;
  const x0 = sx - cLo * PATH_STEP, y0 = sy - rLo * PATH_STEP;
  const k = Math.ceil((diag / 2 + 2 * PATH_STEP) / CELL) + 1;
  const R = { x0: x0 - k * CELL, y0: y0 - k * CELL, cols: 2 * (cols - 1) + 2 * k, rows: 2 * (rows - 1) + 2 * k };
  R.any = new Uint8Array(R.cols * R.rows);
  R.full = new Uint8Array(R.cols * R.rows);
  const obstacles = [], hard = [], walls = [];
  if (!lifted.has("pass_models"))
    for (const e of state2.units || []) {
      if (e.side === u.side || !isOnTable(e)) continue;
      for (const em of e.models || []) {
        if (em.slain) continue;
        const poly = modelPolygon(e, em);
        if (paint(R, poly)) {
          obstacles.push({ name: e.name, kind: "unit", poly });
          hard.push({ poly, b: boxOf2(poly) });
        }
      }
    }
  if (!lifted.has("cross_dense") && !canCrossDense(u)) {
    for (const pc of pieceList(ctx)) if (pc.type === "dense" && paint(R, pc.poly, pc.open)) {
      obstacles.push({ name: "the terrain", kind: "terrain", poly: pc.poly });
      walls.push(pc.b);
    }
  }
  if (!lifted.has("cross_solid") && !canCrossSolid(u)) {
    for (const poly of ctx.solid || []) if (paint(R, poly)) {
      obstacles.push({ name: "the terrain", kind: "terrain", poly });
      hard.push({ poly, b: boxOf2(poly) });
    }
  }
  const edges = !lifted.has("off_board");
  if (edges)
    for (let r = 0; r < R.rows; r++)
      for (let q = 0; q < R.cols; q++) {
        const ax = R.x0 + q * CELL, ay = R.y0 + r * CELL, bx = ax + CELL, by = ay + CELL;
        if (ax < -TINY || ay < -TINY || bx > W + TINY || by > H + TINY) R.any[r * R.cols + q] = 1;
        if (bx <= TINY || by <= TINY || ax >= W - TINY || ay >= H - TINY) R.full[r * R.cols + q] = 1;
      }
  const anyP = prefix(R.any, R.cols, R.rows), fullP = prefix(R.full, R.cols, R.rows);
  const local = localBase(u, m), angleOf = (f) => norm(a0 + f * turn);
  const bases = Array.from({ length: F }, (_, f) => place(local, m, 0, 0, angleOf(f)));
  const still = bases.map((p) => stampOf([p]));
  const steps = bases.map((p) => DIRS2.map(([dx, dy]) => stampOf([convexHull([...p, ...p.map(([x, y]) => [x + dx * PATH_STEP, y + dy * PATH_STEP])])])));
  const turns = F === 1 ? [] : bases.map((_, f) => {
    const ps = legSteps([0, 0, angleOf(f)], [0, 0, angleOf(f) + turn]).map(([, , a]) => place(local, m, 0, 0, a));
    return stampOf(ps.slice(1).map((p, i) => convexHull([...ps[i], ...p])));
  });
  const pose = (id) => {
    const f = id % F, q = (id - f) / F, col = q % cols, row = (q - col) / cols;
    return [x0 + col * PATH_STEP, y0 + row * PATH_STEP, angleOf(f)];
  };
  const alone = { ...state2, units: [u] }, overlap = (p, q) => p.x0 <= q.x1 + EPS && q.x0 <= p.x1 + EPS && p.y0 <= q.y1 + EPS && q.y0 <= p.y1 + EPS;
  const clear = (rc, rr, s, from, to) => {
    if (!meets(anyP, R, rc, rr, s.any, true)) return true;
    if (meets(fullP, R, rc, rr, s.inner, false)) return false;
    const [ax, ay] = pose(from);
    let near2 = false;
    for (const shape2 of s.shapes) {
      const h = shape2.map(([x, y]) => [x + ax, y + ay]), b = boxOf2(h);
      if (edges && (b.x0 < -EPS || b.y0 < -EPS || b.x1 > W + EPS || b.y1 > H + EPS)) return false;
      for (const o of hard) if (overlap(b, o.b) && polyDistance(h, o.poly) < EPS) return false;
      near2 ||= walls.some((w) => overlap(b, w));
    }
    return !near2 || legLegal(alone, u, mi, pose(from), pose(to), ctx, lifted);
  };
  const N = cols * rows * F, g = new Float64Array(N).fill(Infinity), pri = new Float64Array(N).fill(Infinity), prev = new Int32Array(N).fill(-1), done = new Uint8Array(N);
  const start = (rLo * cols + cLo) * F, Q = queue();
  if (resume?.partial && resume.cols === cols && resume.rows === rows && resume.facings === F && resume.x0 === x0 && resume.y0 === y0) {
    const P = resume.partial;
    P.ids.forEach((id, n) => {
      g[id] = P.g[n];
      pri[id] = P.pri[n];
      prev[id] = P.prev[n];
      done[id] = P.done[n];
    });
    Q.load(P.qkeys, P.qids);
  } else {
    g[start] = 0;
    pri[start] = 0;
    Q.push(0, start);
  }
  let complete = true, pops = 0;
  const relax = (from, to, cost, tie) => {
    const ng = g[from] + cost, np = pri[from] + cost + tie;
    if (ng > limit + TINY || np >= pri[to] - TINY) return;
    g[to] = ng;
    pri[to] = np;
    prev[to] = from;
    Q.push(np, to);
  };
  while (Q.size) {
    if (++pops % DEADLINE_EVERY === 0 && Date.now() > deadline) {
      complete = false;
      break;
    }
    const id = Q.pop();
    if (done[id]) continue;
    done[id] = 1;
    const f = id % F, q = (id - f) / F, col = q % cols, row = (q - col) / cols, [rc, rr] = [k + 2 * col, k + 2 * row];
    for (let d = 0; d < 8; d++) {
      const nc = col + DIRS2[d][0], nr = row + DIRS2[d][1];
      if (nc < 0 || nr < 0 || nc >= cols || nr >= rows) continue;
      const to = (nr * cols + nc) * F + f;
      if (done[to] || g[id] + (d < 4 ? PATH_STEP : PATH_STEP * Math.SQRT2) > limit + TINY) continue;
      if (clear(rc, rr, steps[f][d], id, to)) relax(id, to, d < 4 ? PATH_STEP : PATH_STEP * Math.SQRT2, 0);
    }
    if (F > 1) {
      const up = q * F + (f + 1) % F, down = q * F + (f + F - 1) % F;
      if (!done[up] && clear(rc, rr, turns[f], id, up)) relax(id, up, 0, TURN_TIE);
      if (!done[down] && clear(rc, rr, turns[(f + F - 1) % F], id, down)) relax(id, down, 0, TURN_TIE);
    }
  }
  const partial = complete ? null : () => {
    const ids = [];
    for (let id = 0; id < N; id++) if (pri[id] < Infinity) ids.push(id);
    const q = Q.dump();
    return { ids: Int32Array.from(ids), g: Float64Array.from(ids, (id) => g[id]), pri: Float64Array.from(ids, (id) => pri[id]), prev: Int32Array.from(ids, (id) => prev[id]), done: Uint8Array.from(ids, (id) => done[id]), qkeys: q.keys, qids: q.ids };
  };
  const map = gridQueries(state2, u, mi, ctx, lifted, { x0, y0, cols, rows, F, a0, g, prev, complete, partial });
  const { facing, node } = map;
  return { map, R, anyP, fullP, still, k, obstacles, edges, W, H, start, F, facing, node, dims: { w: bw, h: bh, shape } };
}
function gridQueries(state2, u, mi, ctx, lifted, { x0, y0, cols, rows, F, a0, g, prev, complete, partial = null }) {
  const turn = 360 / F, angleOf = (f) => norm(a0 + f * turn);
  const pose = (id) => {
    const f = id % F, q = (id - f) / F, col = q % cols, row = (q - col) / cols;
    return [x0 + col * PATH_STEP, y0 + row * PATH_STEP, angleOf(f)];
  };
  const cost = Float32Array.from(g);
  const node = (x, y, f) => {
    const col = Math.round((x - x0) / PATH_STEP), row = Math.round((y - y0) / PATH_STEP);
    return col < 0 || row < 0 || col >= cols || row >= rows ? -1 : (row * cols + col) * F + f;
  };
  const facing = (a) => F === 1 ? 0 : Math.round(norm(a - a0) / turn) % F;
  const costAt = (x, y, a = a0) => {
    const id = node(x, y, facing(a));
    return id < 0 ? Infinity : cost[id];
  };
  const trace = (id) => {
    const out = [];
    for (let i = id; i >= 0; i = prev[i]) out.push(pose(i));
    return out.reverse();
  };
  const straighten = (raw) => {
    const tidy = tidyPath(state2, u, mi, raw, ctx, lifted), at2 = [];
    let j2 = 0;
    for (const p of tidy) {
      while (j2 < raw.length && !(raw[j2][0] === p[0] && raw[j2][1] === p[1] && raw[j2][2] === p[2])) j2++;
      at2.push(j2);
    }
    const out = [tidy[0]];
    for (let i = 1; i < tidy.length; i++) {
      if (at2[i] < raw.length && legLegal(state2, u, mi, tidy[i - 1], tidy[i], ctx, lifted)) {
        out.push(tidy[i]);
        continue;
      }
      for (let n = at2[i - 1] + 1; n <= Math.min(at2[i], raw.length - 1); n++) {
        if (!legLegal(state2, u, mi, raw[n - 1], raw[n], ctx, lifted)) return null;
        out.push([...raw[n]]);
      }
    }
    return out;
  };
  const routeTo = (x, y, a = a0) => {
    const fx = (x - x0) / PATH_STEP, fy = (y - y0) / PATH_STEP, ff = F === 1 ? 0 : norm(a - a0) / turn;
    const ids = /* @__PURE__ */ new Set();
    for (const col of [Math.floor(fx), Math.ceil(fx)]) for (const row of [Math.floor(fy), Math.ceil(fy)]) for (const f of /* @__PURE__ */ new Set([Math.floor(ff) % F, Math.ceil(ff) % F])) {
      if (col >= 0 && row >= 0 && col < cols && row < rows && Number.isFinite(g[(row * cols + col) * F + f])) ids.add((row * cols + col) * F + f);
    }
    const goal = [x, y, a];
    const order = [...ids].map((id) => {
      const p = pose(id);
      return [id, p, g[id] + Math.hypot(p[0] - x, p[1] - y)];
    }).sort((p, q) => p[2] - q[2]);
    for (const [id, p] of order) {
      const there = Math.hypot(p[0] - x, p[1] - y) < TINY && turnOf(p[2], a) < TINY;
      if (!there && !legLegal(state2, u, mi, p, goal, ctx, lifted)) continue;
      const raw = trace(id);
      if (there) raw[raw.length - 1] = goal;
      else raw.push(goal);
      const r = straighten(raw);
      if (r) return r;
    }
    return null;
  };
  const snapshot = () => {
    const ids = [];
    for (let id = 0; id < g.length; id++) if (Number.isFinite(g[id])) ids.push(id);
    return { x0, y0, cols, rows, facings: F, angle0: a0, complete, ids: Int32Array.from(ids), g: Float64Array.from(ids, (id) => g[id]), prev: Int32Array.from(ids, (id) => prev[id]), ...partial ? { partial: partial() } : {} };
  };
  return { step: PATH_STEP, facings: F, x0, y0, cols, rows, angle0: a0, cost, complete, costAt, routeTo, snapshot, facing, node };
}
function restoreReachMap(state2, u, mi, ctx, { lifted = /* @__PURE__ */ new Set() } = {}, snap) {
  const n = snap.cols * snap.rows * snap.facings, g = new Float64Array(n).fill(Infinity), prev = new Int32Array(n).fill(-1);
  snap.ids.forEach((id, k) => {
    g[id] = snap.g[k];
    prev[id] = snap.prev[k];
  });
  return gridQueries(state2, u, mi, ctx, lifted, { x0: snap.x0, y0: snap.y0, cols: snap.cols, rows: snap.rows, F: snap.facings, a0: snap.angle0, g, prev, complete: snap.complete });
}
function reachMap(state2, u, mi, ctx, opts = {}) {
  return search(state2, u, mi, ctx, opts).map;
}

// js/engine/plan.js
var FRIEND_REACH = 1;
var OBJECTIVE_REACH = OBJECTIVE_RANGE + OBJECTIVE_MARKER_MM / 25.4 / 2;
var boxOf3 = (poly) => {
  let x0 = Infinity, y0 = Infinity, x1 = -Infinity, y1 = -Infinity;
  for (const [x, y] of poly) {
    if (x < x0) x0 = x;
    if (x > x1) x1 = x;
    if (y < y0) y0 = y;
    if (y > y1) y1 = y;
  }
  return { x0, y0, x1, y1 };
};
var boxGap3 = (a, b) => Math.hypot(Math.max(a.x0 - b.x1, b.x0 - a.x1, 0), Math.max(a.y0 - b.y1, b.y0 - a.y1, 0));
var objectiveCache = /* @__PURE__ */ new WeakMap();
var objectivesOf = (features) => {
  if (!features || !features.length) return [];
  let list = objectiveCache.get(features);
  if (!list) objectiveCache.set(features, list = objectivesFromFeatures(features));
  return list;
};
var livePolys = (u) => modelPolygons(u).filter((_, i) => !u.models[i]?.slain);
var alive = (u) => u.models.some((m) => m.slain) ? { ...u, models: u.models.filter((m) => !m.slain) } : u;
var knownUnit = (state2, ref) => {
  const u = findUnit(state2, ref);
  if (!u) throw new Error("Unknown unit " + ref);
  return u;
};
var tableUnit = (state2, ref) => {
  const u = knownUnit(state2, ref);
  if (!isOnTable(u)) throw new Error(u.name + " is not on the table");
  return u;
};
var checkConditionUnits = (state2, conds) => {
  if (conds.must_see) tableUnit(state2, conds.must_see.unit);
  if (conds.cover_from != null) tableUnit(state2, conds.cover_from);
};
var shaped = (polys) => ({ polys, boxes: polys.map(boxOf3) });
function planTarget(state2, ref, features = [], side = state2.turn?.active) {
  if (ref && typeof ref === "object") {
    if (ref.objective != null) {
      const list = objectivesOf(features);
      const o = list.find((x) => String(x.id) === String(ref.objective)) || (Number.isInteger(ref.objective) ? list[ref.objective - 1] : null);
      if (!o) throw new Error("Unknown target: objective " + ref.objective);
      return { kind: "objective", name: "objective " + o.id, id: o.id, objective: o, x: o.x, y: o.y, rings: o.rings, boxes: (o.rings || []).map(boxOf3) };
    }
    if (ref.terrain != null) {
      const want = String(ref.terrain).toLowerCase();
      const l = terrainLabels(features).find((t) => t.label.toLowerCase() === want || String(t.id).toLowerCase() === want);
      if (!l) throw new Error("Unknown target: terrain " + ref.terrain);
      const own = features.filter((f) => String(f.feature_id) === l.id && (l.kind === "piece" || !f.geometry?.physical_component));
      const rs = own.flatMap((f) => rings(f.geometry));
      return { kind: "terrain", name: l.label, id: l.id, rings: rs, boxes: rs.map(boxOf3) };
    }
    if (Number.isFinite(ref.x) && Number.isFinite(ref.y)) return { kind: "point", name: `(${ref.x}, ${ref.y})`, x: ref.x, y: ref.y };
    throw new Error("Unknown target: " + JSON.stringify(ref));
  }
  const u = findUnit(state2, ref);
  if (!u) throw new Error("Unknown target: " + ref);
  return { kind: u.side === side ? "friend" : "enemy", name: u.name, unit: u, ...shaped(livePolys(u)) };
}
function targetDistance(placed, target) {
  return polysDistance(livePolys(placed), target);
}
function polysDistance(mine, target) {
  if (target.kind === "point") {
    let best2 = Infinity;
    for (const poly of mine) best2 = Math.min(best2, pointPoly([target.x, target.y], poly));
    return { distance: best2, reached: best2 < EPS };
  }
  if (target.kind === "objective" && !target.rings?.length) {
    let best2 = Infinity;
    for (const poly of mine) best2 = Math.min(best2, pointPoly([target.x, target.y], poly));
    best2 = Math.max(0, best2 - OBJECTIVE_REACH);
    return { distance: best2, reached: best2 < EPS };
  }
  const theirs = target.unit ? target.polys : target.rings, tboxes = target.boxes;
  let best = Infinity;
  for (const a of mine) {
    const ab = boxOf3(a);
    for (let j2 = 0; j2 < theirs.length; j2++) {
      if (boxGap3(ab, tboxes[j2]) >= best) continue;
      best = Math.min(best, polyDistance(a, theirs[j2]));
      if (best < EPS) break;
    }
    if (best < EPS) break;
  }
  if (target.kind === "friend") return best <= FRIEND_REACH + EPS ? { distance: 0, reached: true } : { distance: best, reached: false };
  if (target.kind === "enemy") return { distance: best, reached: false };
  return { distance: best, reached: best < EPS };
}
function minCharge(distance) {
  const roll = Math.max(2, Math.floor(distance + EPS) + 1);
  return roll > 12 ? null : roll;
}
var unitsNamed = (state2, refs, placed) => {
  if (refs === "enemies") return state2.units.filter((u) => u.side !== placed.side && isOnTable(u));
  return (Array.isArray(refs) ? refs : [refs]).map((r) => knownUnit(state2, r)).filter((u) => u !== placed && u.id !== placed.id && isOnTable(u));
};
function seesEnough(state2, ctx, mine, must) {
  const theirs = livePolys(tableUnit(state2, must.unit)), need = must.at_least ?? 1;
  let n = 0;
  for (let i = 0; i < mine.length && n < need; i++) {
    if (mine.length - i + n < need) break;
    if (theirs.some((q) => (must.range == null || polyDistance(mine[i], q) <= must.range + EPS) && modelSight(ctx, mine[i], q).visible)) n++;
  }
  return n >= need;
}
function anySees(ctx, seers, seen) {
  for (const a of seers) for (const b of seen) if (modelSight(ctx, a, b).visible) return true;
  return false;
}
function conditionFailures(state2, ctx, placed, conds = {}, features = [], opts = {}) {
  const out = [];
  const fail = (name) => {
    out.push(name);
    return opts.stop === true;
  };
  let mine = null;
  const polys = () => mine || (mine = livePolys(placed));
  if (conds.on_objective === true || conds.on_objective === false) {
    const list = objectivesOf(features);
    const on = polys().some((poly) => list.some((o) => onObjective(poly, o)));
    if (on !== conds.on_objective && fail("on_objective")) return out;
  }
  if (conds.must_see && !seesEnough(state2, ctx, polys(), conds.must_see) && fail("must_see")) return out;
  if (conds.hide_from != null) {
    const seen = unitsNamed(state2, conds.hide_from, placed);
    if (seen.some((u) => anySees(ctx, livePolys(u), polys())) && fail("hide_from")) return out;
  }
  if (conds.cover_from != null) {
    const shooter = tableUnit(state2, conds.cover_from);
    if (!unitVisibility(ctx, alive(shooter), alive(placed)).models.every((m) => m.sees === 0 || m.cover) && fail("cover_from")) return out;
  }
  return out;
}
var turnOf2 = (a, from) => Math.abs(((a - from) % 360 + 540) % 360 - 180);
var midOf3 = (u, i) => Number(u.models?.[i]?.mid) > 0 ? Number(u.models[i].mid) : i + 1;
function formationOf(state2, u) {
  const a0 = u.angle ?? 0, onTable = isOnTable(u) && Number.isFinite(u.x) && Number.isFinite(u.y);
  if (!onTable) return (x, y, angle) => [{ unit: u, x, y, angle }, ...attachedPositions(state2, u, { x, y, angle }, u.locationState)];
  const mates = unitMembers(state2, u).filter((v) => String(v.id) !== String(u.id) && isOnTable(v));
  return (x, y, angle) => {
    const t = (angle - a0) * Math.PI / 180, c = Math.cos(t), s = Math.sin(t);
    return [{ unit: u, x, y, angle }, ...mates.map((v) => {
      const dx = v.x - u.x, dy = v.y - u.y;
      return { unit: v, x: x + dx * c - dy * s, y: y + dx * s + dy * c, angle: (v.angle ?? 0) + angle - a0 };
    })];
  };
}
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
var reported = (target, d) => target.kind === "friend" && d <= FRIEND_REACH + EPS ? 0 : Math.max(0, d);
function heap(less) {
  const a = [];
  const up = (i) => {
    while (i > 0) {
      const p = i - 1 >> 1;
      if (!less(a[i], a[p])) break;
      [a[i], a[p]] = [a[p], a[i]];
      i = p;
    }
  };
  const down = (i) => {
    for (; ; ) {
      const l = 2 * i + 1, r = l + 1;
      let m = i;
      if (l < a.length && less(a[l], a[m])) m = l;
      if (r < a.length && less(a[r], a[m])) m = r;
      if (m === i) return;
      [a[i], a[m]] = [a[m], a[i]];
      i = m;
    }
  };
  return {
    get size() {
      return a.length;
    },
    push(x) {
      a.push(x);
      up(a.length - 1);
    },
    pop() {
      const top = a[0], last = a.pop();
      if (a.length) {
        a[0] = last;
        down(0);
      }
      return top;
    }
  };
}
function* unitCandidates(state2, u, target, { boxes = [], facings, admit = null, known = null } = {}) {
  const a0 = u.angle ?? 0;
  const angles = [...new Set((facings ?? Array.from({ length: PATH_FACINGS }, (_, k) => ((a0 + k * 360 / PATH_FACINGS) % 360 + 360) % 360)).map(Number))];
  if (!angles.length) return;
  const place2 = formationOf(state2, u);
  const models = place2(0, 0, a0).flatMap((p) => {
    const v = { ...p.unit, x: p.x, y: p.y, angle: p.angle };
    return v.models.flatMap((m) => {
      if (m.slain) return [];
      const c = modelCenter(v, m), poly = modelPolygons({ ...v, models: [m] })[0];
      return [{ x: c.x, y: c.y, r: Math.max(...poly.map(([px, py]) => Math.hypot(px - c.x, py - c.y))) }];
    });
  });
  if (!models.length) return;
  const reach = Math.max(...models.map((m) => Math.hypot(m.x, m.y) + m.r));
  const turns = angles.map((a) => turnOf2(a, a0)), minTurn = Math.min(...turns);
  const rotated = angles.map((a) => {
    const t = (a - a0) * Math.PI / 180, c = Math.cos(t), s = Math.sin(t);
    return models.map((m) => ({ x: m.x * c - m.y * s, y: m.x * s + m.y * c, r: m.r }));
  });
  const onTable = isOnTable(u);
  const shift = rotated.map((ms) => ms.map((m, i) => ({ x: m.x - models[i].x, y: m.y - models[i].y })));
  const slack = Math.max(...shift.map((ss) => Math.min(...ss.map((v) => Math.hypot(v.x, v.y)))));
  const movedMost = (x, y, f) => {
    if (!onTable) return 0;
    let most = 0;
    for (const v of shift[f]) most = Math.max(most, Math.hypot(x - u.x + v.x, y - u.y + v.y));
    return level(most);
  };
  const leastMove = (x, y) => onTable ? level(Math.max(0, Math.hypot(x - u.x, y - u.y) - slack)) : 0;
  const level = (d) => Math.round(d * 1e6) / 1e6;
  const q = heap((p, r) => p.d < r.d || p.d === r.d && (p.m < r.m || p.m === r.m && (p.t < r.t || p.t === r.t && p.k > r.k)));
  const seen = /* @__PURE__ */ new Set();
  const square = (x, y) => {
    const d = level(reported(target, pointBound(target, x, y, reach)));
    q.push({ k: 0, x, y, d, m: d === 0 ? leastMove(x, y) : 0, t: minTurn });
  };
  for (const b of boxes) {
    for (let i = Math.ceil(b.x0 / PATH_STEP - 1e-9); i * PATH_STEP <= b.x1 + 1e-9; i++)
      for (let j2 = Math.ceil(b.y0 / PATH_STEP - 1e-9); j2 * PATH_STEP <= b.y1 + 1e-9; j2++) {
        const key = i + "," + j2;
        if (seen.has(key)) continue;
        seen.add(key);
        square(i * PATH_STEP, j2 * PATH_STEP);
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
        const at2 = Math.max(e.d, level(reported(target, d)));
        q.push({ k: 1, x: e.x, y: e.y, f, d: at2, m: at2 === 0 ? movedMost(e.x, e.y, f) : 0, t: turns[f] });
      });
    } else if (e.k === 1) {
      if (admit && !admit(e.x, e.y, angles[e.f])) continue;
      const key = known && e.x + "|" + e.y + "|" + angles[e.f];
      let d = known?.get(key);
      if (d === void 0) {
        d = membersDistance(place2(e.x, e.y, angles[e.f]).map((p) => ({ ...p.unit, x: p.x, y: p.y, angle: p.angle })), target);
        known?.set(key, d);
      }
      q.push({ k: 2, x: e.x, y: e.y, f: e.f, d: level(d), distance: d, m: level(d) === 0 ? e.m : 0, t: e.t });
    } else yield { x: e.x, y: e.y, angle: angles[e.f], distance: e.distance };
  }
}
var membersDistance = (units, target) => Math.min(...units.map((v) => targetDistance(v, target).distance));
function placeCandidate(state2, u, cand, target, ctx, rulesOf = () => [], deadline = null, fixFrom = null) {
  const placed = formationOf(state2, u)(cand.x, cand.y, cand.angle);
  const copies = new Map(placed.map((p) => {
    const v = structuredClone(p.unit);
    v.x = p.x;
    v.y = p.y;
    v.angle = p.angle;
    delete v.routes;
    delete v.moveCost;
    delete v.moveCostAt;
    return [String(p.unit.id), v];
  }));
  const moved = { ...state2, units: state2.units.map((v) => copies.get(String(v.id)) ?? v) };
  const members = [...copies.values()];
  const keep = new Set(members.flatMap((v) => v.models.map((m, i) => String(v.id) + ":" + midOf3(v, i))));
  const at2 = new Map(members.flatMap((v) => v.models.map((m, i) => [String(v.id) + ":" + midOf3(v, i), modelCenter(v, m)])));
  const shift = (p) => {
    const c = at2.get(String(p.unit) + ":" + p.mid);
    return c ? Math.hypot(p.x - c.x, p.y - c.y) : 0;
  };
  const d0 = cand.distance ?? membersDistance(members, target);
  const near2 = (d) => d0 < EPS ? d < EPS : d <= d0 + PATH_STEP + 1e-9;
  let r = fixFrom?.free ? null : fixUnit(moved, u.id, ctx, { rulesOf, keep, deadline, fromStep: fixFrom?.step ?? 0 });
  if (r?.timedOut) return { timedOut: true, fix: { free: false, step: r.step ?? 0 } };
  if (r?.ok && !r.moved) return near2(membersDistance(members, target)) ? { state: moved, positions: r.positions } : null;
  if (!(r?.ok && r.positions.every((p) => shift(p) <= RULESET.tidyMax + 1e-9))) {
    r = fixUnit(moved, u.id, ctx, { rulesOf, deadline, fromStep: fixFrom?.free ? fixFrom.step : 0 });
    if (r.timedOut) return { timedOut: true, fix: { free: true, step: r.step ?? 0 } };
    if (!r.ok) return null;
  }
  for (const p of r.positions) {
    const v = members.find((w) => String(w.id) === String(p.unit)), i = v.models.findIndex((m, k) => midOf3(v, k) === Number(p.mid));
    const t = -((v.angle ?? 0) * Math.PI) / 180, c = Math.cos(t), s = Math.sin(t), dx = p.x - v.x, dy = p.y - v.y;
    v.models[i] = { ...v.models[i], x: dx * c - dy * s, y: dx * s + dy * c };
  }
  return near2(membersDistance(members, target)) ? { state: moved, positions: r.positions } : null;
}
var GAIN_MIN = 0.1;
var CONDITIONS = ["on_objective", "hide_from", "must_see", "cover_from"];
var BLOCK_PROBES = 24;
var FIX_TRIES = 6;
var lengthOf2 = (r) => r.reduce((t, p, i) => i ? t + Math.hypot(p[0] - r[i - 1][0], p[1] - r[i - 1][1]) : 0, 0);
var stoppedBy = (is, target) => is.check === "allowance" ? "allowance" : is.check === "pass_models" || is.check === "end_engaged" && !(target.kind === "enemy" && is.against === target.name) ? "models" : is.check.startsWith("cross_") || is.check === "end_terrain" ? "terrain" : null;
function groupFailures(state2, ctx, placed, conds, features) {
  const { must_see, ...rest } = conds;
  const each = placed.map((v) => new Set(conditionFailures(state2, ctx, v, rest, features)));
  const anyMember = (n) => n === "on_objective" && conds.on_objective === true;
  const out = CONDITIONS.filter((n) => n !== "must_see" && (anyMember(n) ? each.every((f) => f.has(n)) : each.some((f) => f.has(n))));
  if (must_see && !seesEnough(state2, ctx, placed.flatMap((v) => livePolys(v)), must_see)) out.push("must_see");
  return out;
}
function planMove(state2, unitId, toward, ctx, { features = [], rulesOf = () => [], advanceRoll = null, advanceBonus = 0, conditions = {}, budgetMs = 2e3, inspect = null, resume = null } = {}) {
  const deadline = Date.now() + budgetMs, late = () => Date.now() >= deadline;
  const u = knownUnit(state2, unitId);
  if (!isOnTable(u)) throw new Error(u.name + " is not on the table");
  if (state2.turn?.phase === "movement" && hasEffect(u, "Advanced")) {
    const made2 = Number(u.bonus || 0);
    if (advanceRoll != null && Number(advanceRoll) !== made2) throw new Error(`${u.name} has Advanced with a roll of ${made2}, not ${advanceRoll}`);
    advanceRoll = made2;
  }
  const target = planTarget(state2, toward, features, u.side);
  const members = formationOf(state2, u)(u.x, u.y, u.angle ?? 0).map((p) => p.unit);
  const ids = new Set(members.map((v) => String(v.id)));
  if (target.unit && ids.has(String(target.unit.id))) throw new Error(u.name + " can't move toward itself");
  if (target.unit && !isOnTable(target.unit)) throw new Error(target.unit.name + " is not on the table");
  const engaged = engagedUnits(state2, u).map((id) => findUnit(state2, id)?.name ?? id);
  if (engaged.length) return { fits: false, complete: true, reason: `${u.name} starts within engagement range of ${engaged.join(", ")}: it can Fall Back, not make a Normal Move or Advance` };
  const allowFor = (v, roll) => roll == null ? allowance(v) : allowance({ ...v, bonus: roll });
  const still = members.find((v) => allowFor(v, advanceRoll) == null);
  if (still) return { fits: false, complete: true, reason: `${still.name} has no Move characteristic to plan a move with` };
  const rolls = advanceRoll == null ? Array.from({ length: 6 + Math.max(0, Number(advanceBonus) || 0) }, (_, k) => k + 1) : [];
  const conds = Object.fromEntries(CONDITIONS.filter((n) => n === "on_objective" ? typeof conditions.on_objective === "boolean" : conditions[n] != null).map((n) => [n, conditions[n]]));
  checkConditionUnits(state2, conds);
  const condNames = Object.keys(conds);
  const timedOut = () => ({ fits: null, complete: false, reason: "no placement was found in time" });
  const slots = members.flatMap((v, j2) => v.models.map((m, i) => ({ v, j: j2, i, m })).filter((s) => !s.m.slain));
  if (!slots.length) return { fits: false, complete: true, reason: `${u.name} has no models left` };
  const innerOf = (v, m) => {
    const c = modelCenter(v, m), poly = modelPolygons({ ...v, models: [m] })[0];
    return Math.min(...poly.map((p, i) => pointSegment([c.x, c.y], p, poly[(i + 1) % poly.length])));
  };
  for (const s of slots) {
    const c = modelCenter(s.v, s.m);
    s.start = [c.x, c.y, s.v.angle ?? 0];
    s.inner = innerOf(s.v, s.m);
  }
  for (const s of slots) {
    const r = routesOf(s.v)[s.i], d = lengthOf2(r);
    s.spent = d > 1e-9 ? d : 0;
    s.prior = s.spent ? r : null;
  }
  const spentMost = Math.max(...slots.map((s) => s.spent));
  const kindOf = (v, roll) => roll != null ? "advance" : moveType(state2, v);
  const modeFor = (roll) => {
    const lifted = new Map(members.map((v) => [v, moveLifts(rulesOf(v) ?? [], kindOf(v, roll), v.moveTicks || []).lifted]));
    const endEngaged = END_ENGAGED_KINDS.includes(kindOf(u, roll)) && !lifted.get(u).has("end_engaged");
    const foes = target.kind === "enemy" && endEngaged ? target.unit.models.filter((m) => !m.slain).map((m) => ({ ...modelCenter(target.unit, m), inner: innerOf(target.unit, m) })) : null;
    return { key: roll != null ? "advance" : "plain", lifted, endEngaged, foes, maps: [] };
  };
  const sameMode = (a, b) => a.endEngaged === b.endEngaged && members.every((v) => a.lifted.get(v).size === b.lifted.get(v).size && [...a.lifted.get(v)].every((c) => b.lifted.get(v).has(c)));
  const mainMode = modeFor(advanceRoll);
  const advMode = advanceRoll != null || !rolls.length ? mainMode : ((m) => sameMode(m, mainMode) ? mainMode : m)(modeFor(1));
  const modeOf = (roll) => roll == null ? mainMode : advMode;
  const a0 = u.angle ?? 0, round = slots.length === 1 && ["circle", "hexagon"].includes(modelDims(slots[0].v, slots[0].m).shape);
  const facings = round ? [a0] : Array.from({ length: PATH_FACINGS }, (_, k) => ((a0 + k * 360 / PATH_FACINGS) % 360 + 360) % 360);
  const W = Number(state2.board?.width) || 44, H = Number(state2.board?.height) || 60;
  const reachArea = (allow, foes) => {
    const boxes = [], turns = [];
    for (const a of facings) {
      const t = (a - a0) * Math.PI / 180, cs = Math.cos(t), sn = Math.sin(t);
      let x0 = 0, y0 = 0, x1 = W, y1 = H;
      for (const s of slots) {
        const ox = s.start[0] - u.x, oy = s.start[1] - u.y, qx = s.start[0] - (ox * cs - oy * sn), qy = s.start[1] - (ox * sn + oy * cs), r = allow[s.j] - s.spent + EPS;
        x0 = Math.max(x0, qx - r);
        x1 = Math.min(x1, qx + r);
        y0 = Math.max(y0, qy - r);
        y1 = Math.min(y1, qy + r);
      }
      if (x0 <= x1 && y0 <= y1) {
        boxes.push({ x0, y0, x1, y1 });
        turns.push(a);
      }
    }
    const turned = new Map(turns.map((a) => {
      const t = (a - a0) * Math.PI / 180, cs = Math.cos(t), sn = Math.sin(t);
      return [a, slots.map((s) => {
        const ox = s.start[0] - u.x, oy = s.start[1] - u.y;
        return [ox * cs - oy * sn, ox * sn + oy * cs, s.start[0], s.start[1], allow[s.j] - s.spent + EPS, s.inner];
      })];
    }));
    const admit = (x, y, a) => {
      const list = turned.get(a);
      for (const [ox, oy, sx, sy, r] of list) if (Math.hypot(x + ox - sx, y + oy - sy) > r) return false;
      if (foes) {
        for (const [ox, oy, , , , inner] of list) for (const f of foes) if (Math.hypot(x + ox - f.x, y + oy - f.y) - inner - f.inner <= ENGAGEMENT_RANGE) return false;
      }
      return true;
    };
    return { boxes, facings: turns, admit, turned };
  };
  const noEnd = [...ctx.solid || [], ...ctx.low || []].map((r) => ({ r, b: boxOf3(r) }));
  const onTerrain = (M, turned, x, y, a) => noEnd.length > 0 && turned.get(a).some(([ox, oy], k) => {
    if (M.lifted.get(slots[k].v).has("end_terrain")) return false;
    const px = x + ox, py = y + oy;
    return noEnd.some(({ r, b }) => px >= b.x0 && px <= b.x1 && py >= b.y0 && py <= b.y1 && insidePoly([px, py], r));
  });
  const madeBefore = resume?.grids ?? [], made = [];
  const keptWhole = madeBefore.findIndex((sn) => !sn.complete), gridsFrom = keptWhole < 0 ? madeBefore.length : keptWhole;
  const cutShort = () => ({ ...timedOut(), progress: { log: [], at: { step: 0, from: null }, unchecked: 0, grids: made, gridsFrom } });
  let gridNo = 0;
  for (const M of /* @__PURE__ */ new Set([mainMode, advMode])) {
    const asked = [...modeOf(advanceRoll) === M ? [advanceRoll] : [], ...rolls.filter((r) => modeOf(r) === M)];
    for (const s of slots) {
      const n = gridNo++;
      if (n < gridsFrom) {
        M.maps.push(restoreReachMap(state2, s.v, s.i, ctx, { lifted: M.lifted.get(s.v) }, madeBefore[n]));
        continue;
      }
      if (late()) return cutShort();
      const maxCost = Math.max(0, Math.max(...asked.map((r) => allowFor(s.v, r))) - s.spent);
      const map = reachMap(state2, s.v, s.i, ctx, { lifted: M.lifted.get(s.v), maxCost, deadline, resume: n === gridsFrom ? madeBefore[n] ?? null : null });
      made.push(map.snapshot());
      if (!map.complete) return cutShort();
      M.maps.push(map);
    }
  }
  const prepared = /* @__PURE__ */ new Map();
  const prep = (roll) => {
    if (!prepared.has(roll)) {
      const ps = roll == null ? state2 : { ...state2, units: state2.units.map((v) => ids.has(String(v.id)) ? { ...v, bonus: roll, moveKind: "advance" } : v) };
      prepared.set(roll, { state: ps, u: ps.units.find((v) => String(v.id) === String(u.id)), allow: members.map((v) => allowFor(v, roll)), mode: modeOf(roll) });
    }
    return prepared.get(roll);
  };
  const place2 = formationOf(state2, u);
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
  const blockedBy = (M, k, pose) => {
    const s = slots[k], checks = legIssues(state2, s.v, s.i, s.start, pose, ctx, M.lifted.get(s.v), { where: false }).map((is) => is.check);
    return checks.includes("pass_models") ? "models" : checks.some((c) => c.startsWith("cross_")) ? "terrain" : null;
  };
  const needsFix = (M, rigid) => {
    const mine = rigid.flatMap((w) => livePolys(w)), mb = mine.map(boxOf3);
    if (mb.some((b) => b.x0 < -EPS || b.y0 < -EPS || b.x1 > W + EPS || b.y1 > H + EPS)) return { kind: null };
    for (const v of state2.units) {
      if (ids.has(String(v.id)) || !isOnTable(v)) continue;
      for (const q of livePolys(v)) {
        const qb = boxOf3(q);
        if (mine.some((p, n) => boxGap3(mb[n], qb) < EPS && polyDistance(p, q) < EPS)) return { kind: "models" };
      }
    }
    return rigid.some((w, j2) => !M.lifted.get(members[j2]).has("end_terrain") && endTerrainIssues(ctx, w, w.x, w.y, w.angle ?? 0).length) ? { kind: "terrain" } : null;
  };
  const shapes = /* @__PURE__ */ new Map(), memo = /* @__PURE__ */ new Map(), distances = /* @__PURE__ */ new Map();
  function evaluate(c, roll, ignore, fixes, thorough, fixFrom = null) {
    const P = prep(roll), spot = P.mode.key + "|" + c.x + "|" + c.y + "|" + c.angle;
    if (target.kind === "enemy" && P.mode.endEngaged && c.distance <= ENGAGEMENT_RANGE + EPS) return { kind: null };
    let g = shapes.get(spot), e = memo.get(roll + "|" + spot);
    if (!g) {
      const pl = place2(c.x, c.y, c.angle), rigid = members.map((v, j2) => ({ ...v, x: pl[j2].x, y: pl[j2].y, angle: pl[j2].angle }));
      shapes.set(spot, g = { rigid, poses: slots.map((s) => {
        const w = rigid[s.j], cc = modelCenter(w, s.m);
        return [cc.x, cc.y, w.angle ?? 0];
      }) });
    }
    if (!e) memo.set(roll + "|" + spot, e = {});
    if (e.reach === void 0) e.reach = firstOut(g.poses, P);
    if (e.reach) return e.reach;
    if (g.fix === void 0) g.fix = needsFix(P.mode, g.rigid);
    if (e.placed === void 0 && g.fix && fixes.left <= 0) return { ...g.fix, skipped: true };
    const failing = (list) => list.some((n) => n !== ignore);
    if (condNames.length) {
      g.conds ??= groupFailures(state2, ctx, g.rigid, conds, features);
      if (failing(g.conds) && !(thorough && g.fix)) return { kind: null, skipped: !!g.fix };
    }
    if (e.placed === void 0) {
      const placed = settle(c, P, g, fixFrom);
      if (placed.timedOut) return placed;
      if (g.fix) fixes.left--;
      e.placed = placed;
    }
    if (!e.placed.ok) return e.placed;
    if (condNames.length) {
      e.conds ??= e.placed.ok.moved ? groupFailures(state2, ctx, e.placed.ok.copies, conds, features) : g.conds;
      if (failing(e.conds)) return { kind: null };
    }
    return e.placed;
  }
  function settle(c, P, g, fixFrom) {
    const r = placeCandidate(P.state, P.u, c, target, ctx, rulesOf, deadline, fixFrom);
    if (r?.timedOut) return { kind: null, timedOut: true, fix: r.fix };
    if (!r) return { kind: g.fix?.kind ?? null };
    const copies = members.map((v) => r.state.units.find((w) => String(w.id) === String(v.id)));
    copies.forEach(recentreUnit);
    const poses = slots.map((s) => {
      const w = copies[s.j], cc = modelCenter(w, w.models[s.i]);
      return [cc.x, cc.y, w.angle ?? 0];
    });
    const moved = poses.some((p, k) => Math.hypot(p[0] - g.poses[k][0], p[1] - g.poses[k][1]) > 1e-6 || p[2] !== g.poses[k][2]);
    const out = moved ? firstOut(poses, P, (k) => poses[k][0] !== g.poses[k][0] || poses[k][1] !== g.poses[k][1] || poses[k][2] !== g.poses[k][2]) : null;
    if (out) return out;
    const routes = [];
    for (let k = 0; k < slots.length; k++) {
      const route = P.mode.maps[k].routeTo(...poses[k]);
      if (!route) return { kind: "blocked", k, pose: poses[k] };
      if (lengthOf2(route) > P.allow[slots[k].j] - slots[k].spent + EPS) return { kind: "allowance", k, pose: poses[k] };
      routes.push(route);
    }
    copies.forEach((w, j2) => {
      const before = routesOf(members[j2]);
      w.routes = w.models.map((m, i) => {
        const k = slots.findIndex((s) => s.j === j2 && s.i === i);
        let route;
        if (k >= 0) route = routes[k];
        else {
          const a = modelCenter(members[j2], members[j2].models[i]), b = modelCenter(w, m);
          route = [[a.x, a.y, members[j2].angle ?? 0], [b.x, b.y, w.angle ?? 0]];
        }
        return lengthOf2(before[i]) > 1e-9 ? [...before[i].slice(0, -1), ...route] : route;
      });
    });
    for (const w of copies) {
      const issues = moveCheck(r.state, w, ctx, { rules: rulesOf(w) ?? [] }).issues;
      if (issues.length) return { kind: issues.map((is) => stoppedBy(is, target)).find(Boolean) ?? null };
    }
    return { ok: { copies, routes, moved } };
  }
  const log2 = resume?.log ?? [], at2 = resume?.at ?? null;
  let steps = 0, stopped = null, unchecked = resume?.unchecked ?? 0;
  function search2(roll, opts = {}) {
    if (opts.each) return searchFrom(roll, opts, {});
    const n = steps++;
    if (n < log2.length) return replay(roll, log2[n], opts);
    if (stopped || late()) {
      stopped ??= { step: n, from: null };
      return { complete: false, skipped: false };
    }
    const go = at2 && at2.step === n && at2.from != null ? at2 : null;
    if (go?.firsts && opts.firsts) for (const [k, d] of go.firsts) opts.firsts.set(k, d);
    const stuck = (go?.tries ?? 0) >= 1;
    if (stuck) unchecked++;
    const r = searchFrom(roll, opts, !go ? {} : stuck ? { ...go, done: go.done + 1, fix: null } : go);
    if (r.complete) log2.push({ cand: r.cand ? spotOf(r.cand) : null, skipped: r.skipped, firsts: opts.firsts ? [...opts.firsts] : null });
    else {
      const same = !stuck && go && r.at === go.from && r.done === go.done && JSON.stringify(r.fix ?? null) === JSON.stringify(go.fix ?? null);
      stopped = { step: n, from: r.at, done: r.done, fix: r.fix ?? null, fixesLeft: r.fixesLeft, probes: r.probes, skipped: r.skipped, tries: same ? (go.tries ?? 0) + 1 : 0, firsts: opts.firsts ? [...opts.firsts] : null };
    }
    return r;
  }
  function replay(roll, e, opts) {
    if (opts.firsts && e.firsts) for (const [k, d] of e.firsts) opts.firsts.set(k, d);
    if (e.cand) {
      const r = evaluate(e.cand, roll, opts.ignore ?? null, { left: Infinity }, true);
      if (r.ok) return { complete: true, found: r.ok, cand: e.cand, skipped: e.skipped, shape: shapes.get(prep(roll).mode.key + "|" + e.cand.x + "|" + e.cand.y + "|" + e.cand.angle) };
    }
    return { complete: true, skipped: e.skipped };
  }
  function searchFrom(roll, { ignore = null, before = Infinity, firsts: firsts2 = null, thorough = false, each = null } = {}, { from = -Infinity, done = 0, fix = null, fixesLeft = null, probes: probes0 = 0, skipped: skipped0 = false } = {}) {
    const P = prep(roll), area = reachArea(P.allow, P.mode.foes);
    let probes = probes0, skipped = skipped0, atD = -Infinity, atN = 0, passed = 0, fixFrom = fix;
    const fixes = { left: fixesLeft ?? (thorough ? Infinity : FIX_TRIES) };
    const admit = (x, y, a) => {
      if (!area.admit(x, y, a)) return false;
      if (fixes.left > 0 || !onTerrain(P.mode, area.turned, x, y, a)) return true;
      skipped = true;
      return false;
    };
    const cut = (f) => ({ complete: false, skipped, at: atD, done: atN, fix: f, fixesLeft: Number.isFinite(fixes.left) ? fixes.left : null, probes });
    for (const c of unitCandidates(state2, u, target, { boxes: area.boxes, facings: area.facings, admit, known: distances })) {
      if (c.distance < from - 1e-9) continue;
      if (Math.abs(c.distance - from) <= 1e-9 && passed < done) {
        passed++;
        continue;
      }
      if (Math.abs(c.distance - atD) > 1e-9) {
        atD = c.distance;
        atN = Math.abs(atD - from) <= 1e-9 ? passed : 0;
      }
      if (late()) return cut(fixFrom);
      if (c.distance >= before - 1e-9) break;
      const r = evaluate(c, roll, ignore, fixes, thorough, fixFrom);
      fixFrom = null;
      if (r.timedOut) return cut(r.fix);
      atN++;
      if (r.ok && each) {
        each(distanceOf(r.ok));
        continue;
      }
      if (r.ok) return { complete: true, found: r.ok, cand: c, skipped, shape: shapes.get(P.mode.key + "|" + c.x + "|" + c.y + "|" + c.angle) };
      if (r.skipped) skipped = true;
      if (!firsts2 || !r.kind) continue;
      let kind = r.kind;
      if (kind === "blocked") kind = firsts2.has("terrain") && firsts2.has("models") || probes++ >= BLOCK_PROBES ? null : blockedBy(P.mode, r.k, r.pose);
      if (kind && !firsts2.has(kind)) firsts2.set(kind, c.distance);
    }
    return { complete: true, skipped };
  }
  const planAt = (roll, opts = {}) => {
    const r = search2(roll, opts);
    if (!r.complete || !r.skipped) return r;
    const d = r.found ? distanceOf(r.found) : Infinity;
    const before = r.found ? d > 0 ? Math.max(d - PATH_STEP, 1e-6) : 0 : opts.before ?? Infinity;
    if (before <= 0) return r;
    if (r.found && nearestStand(roll) >= before - 1e-9) return r;
    const t = search2(roll, { ...opts, firsts: null, thorough: true, before });
    if (t.found) return t;
    return t.complete ? r : { ...r, complete: false };
  };
  const furtherReach = (roll) => {
    const P = prep(roll);
    for (const c of unitCandidates(state2, u, target, reachArea(P.allow.map((a) => a + 2 * PATH_STEP), P.mode.foes))) return c.distance;
    return Infinity;
  };
  const distanceOf = (found) => membersDistance(found.copies, target);
  const standMemo = /* @__PURE__ */ new Map();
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
        const q = Math.floor(id / F), x = map.x0 + q % map.cols * map.step, y = map.y0 + Math.floor(q / map.cols) * map.step;
        if (Math.hypot(x - s.start[0], y - s.start[1]) > A + Math.SQRT1_2 * PATH_STEP + EPS) continue;
        best = Math.min(best, reported(target, pointBound(target, x, y, reach) - slack));
      }
    });
    standMemo.set(roll, best);
    return best;
  };
  if (inspect) inspect({ nearestStand, accepted: (roll, before) => {
    const out = [];
    return search2(roll, { thorough: true, before, each: (d) => out.push(d) }).complete ? out : null;
  } });
  let complete = true;
  const answer = {};
  const firsts = /* @__PURE__ */ new Map();
  const spentAll = slots.every((s) => allowFor(s.v, advanceRoll) - s.spent <= EPS);
  const main = spentAll ? { complete: true } : planAt(advanceRoll, { firsts });
  complete &&= main.complete;
  if (main.found) {
    const { copies, routes } = main.found, d = distanceOf(main.found);
    const routeOf = (j2, i) => {
      const k = slots.findIndex((s) => s.j === j2 && s.i === i);
      return k < 0 ? [] : routes[k].slice(1).map((p) => [p[0], p[1], p[2]]);
    };
    const moves = copies.map((w, j2) => ({ type: "move", unit: w.id, x: w.x, y: w.y, rotation: w.angle ?? 0, models: w.models.map((m) => ({ x: m.x, y: m.y })), model_routes: w.models.map((_, i) => routeOf(j2, i)), alone: true }));
    Object.assign(answer, {
      fits: true,
      placement: { unit: u.id, x: copies[0].x, y: copies[0].y, rotation: copies[0].angle ?? 0, model_routes: moves.flatMap((m) => m.model_routes), moves },
      distance_left: round2(d),
      reached: copies.some((w) => targetDistance(w, target).reached),
      limited_by: []
    });
    if (!answer.reached && !firsts.has("allowance")) firsts.set("allowance", furtherReach(advanceRoll));
    let pushed = null;
    if (d >= main.cand.distance + GAIN_MIN) {
      const rigid = main.shape.rigid.flatMap((w) => livePolys(w));
      const foe = state2.units.some((v) => v.side !== u.side && isOnTable(v) && v !== target.unit && livePolys(v).some((q) => rigid.some((p) => polyDistance(p, q) <= ENGAGEMENT_RANGE + EPS)));
      pushed = main.shape.fix?.kind ?? (foe ? "models" : null);
    }
    answer.limited_by = ["allowance", "terrain", "models"].filter((k) => k === pushed || firsts.has(k) && firsts.get(k) <= main.cand.distance - GAIN_MIN).map((by) => ({ by }));
    for (const n of condNames) {
      if (late()) {
        complete = false;
        break;
      }
      const r = search2(advanceRoll, { ignore: n, before: main.cand.distance - GAIN_MIN });
      complete &&= r.complete;
      const gain = r.found ? round2(d - distanceOf(r.found)) : 0;
      if (gain >= GAIN_MIN) answer.limited_by.push({ by: n, gain });
    }
    if (target.kind === "enemy") answer.min_charge = minCharge(d);
  } else if (!main.complete) Object.assign(answer, timedOut());
  else if (spentAll) {
    Object.assign(answer, { fits: false, reason: `${u.name} has already moved ${round2(spentMost)}\u2033 of its ${round2(allowFor(u, advanceRoll))}\u2033 allowance this phase: it has none left`, limited_by: [{ by: "allowance" }] });
  } else {
    const limited = [];
    for (const n of condNames) {
      if (late()) {
        complete = false;
        break;
      }
      const r = planAt(advanceRoll, { ignore: n });
      complete &&= r.complete;
      if (r.found) limited.push({ by: n });
    }
    const kinds = ["allowance", "terrain", "models"].filter((k) => firsts.has(k));
    Object.assign(answer, {
      fits: false,
      reason: limited.length ? `no placement within reach meets ${limited.map((l) => l.by).join(" and ")}` : `no placement within the ${spentMost ? round2(allowFor(u, advanceRoll) - spentMost) + "\u2033 left of the " : ""}${round2(allowFor(u, advanceRoll))}\u2033 allowance passes every check${kinds.length ? " (stopped by " + kinds.join(", ") + ")" : ""}`,
      limited_by: [...kinds.map((by) => ({ by })), ...limited]
    });
  }
  if (advanceRoll == null && answer.reached) answer.min_advance = 0;
  else if (advanceRoll == null) {
    answer.advance = [];
    for (const roll of rolls) {
      if (late()) {
        complete = false;
        answer.advance.push({ roll, distance_left: null });
        continue;
      }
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
  if (!(complete && !stopped)) answer.progress = { log: log2, at: stopped ?? { step: steps, from: null }, unchecked, grids: made, gridsFrom };
  if (!answer.complete && answer.fits === false) Object.assign(answer, { fits: null, reason: answer.reason + "; the search ran out of time before it finished" });
  return answer;
}
var spotOf = (c) => ({ x: c.x, y: c.y, angle: c.angle, distance: c.distance });
var toLogEntry = (e) => ({ ...e, skippedAt: Number.isFinite(e.skippedAt) ? e.skippedAt : null });
var fromLogEntry = (e) => ({ ...e, skippedAt: e.skippedAt ?? Infinity });
var ARRIVALS = { "drop in": "reserves", "deploy reserves": "reserves", "disembark": "embarked" };
var AREA_KINDS = ["terrain", "models", "edge_band", "transport"];
function planArrival(state2, unitId, method, ctx, { features = [], rulesOf = () => [], near: near2 = null, sees = null, conditions = {}, budgetMs = 2e3, resume = null, inspect = null } = {}) {
  if (near2 == null && sees == null) throw new Error("plan_arrival needs near or sees");
  const how = canonicalArrival(method), from = ARRIVALS[how];
  if (!from) throw new Error("Unknown arrival method " + method);
  const deadline = Date.now() + budgetMs, late = () => Date.now() >= deadline;
  const u = knownUnit(state2, unitId);
  if (u.locationState !== from) throw new Error(u.name + (from === "embarked" ? " is not embarked" : " is not in reserves"));
  const W = Number(state2.board?.width) || 44, H = Number(state2.board?.height) || 60;
  const carrier = how === "disembark" ? state2.units.find((v) => String(v.id) === String(u.transportId) && v.locationState === "deployed") : null;
  if (how === "disembark" && !carrier) throw new Error(u.name + "'s transport is not on the table");
  const target = planTarget(state2, near2 ?? sees, features, u.side);
  if (target.unit && !isOnTable(target.unit)) throw new Error(target.unit.name + " is not on the table");
  const conds = Object.fromEntries(CONDITIONS.filter((n) => n === "on_objective" ? typeof conditions.on_objective === "boolean" : conditions[n] != null).map((n) => [n, conditions[n]]));
  if (sees != null) conds.must_see = { unit: sees };
  checkConditionUnits(state2, conds);
  const condNames = Object.keys(conds);
  const timedOut = () => ({ fits: null, complete: false, reason: "no placement was found in time" });
  const p0 = { x: W / 2, y: H / 2, angle: u.angle ?? 0 };
  const laid = new Map([[String(u.id), p0], ...attachedPositions(state2, u, p0, from).map((r) => [String(r.unit.id), r])]);
  if (target.unit && laid.has(String(target.unit.id))) throw new Error(u.name + " can't arrive toward itself");
  const arriving = { ...state2, units: state2.units.map((v) => {
    const q = laid.get(String(v.id));
    if (!q) return v;
    const w = structuredClone(v);
    Object.assign(w, { x: q.x, y: q.y, angle: q.angle, locationState: "deployed" });
    for (const k of ["origin", "routes", "moveCost", "moveCostAt", "trail", "spent"]) delete w[k];
    return w;
  }) };
  for (const w of arriving.units) if (laid.has(String(w.id))) markArrival(arriving, w, how, how === "disembark" ? w.transportId : null);
  const uA = arriving.units.find((v) => String(v.id) === String(u.id));
  const place2 = formationOf(arriving, uA);
  const members = place2(p0.x, p0.y, p0.angle).map((p) => p.unit);
  const rule = { action: how, disembark: RULESET.disembark, enemy: RULESET.reserves.enemyDistance, edge: RULESET.reserves.edgeBand, engage: ENGAGEMENT_RANGE };
  const band = how === "deploy reserves" || how === "disembark" && walkedOnThisTurn(state2, carrier) ? rule.edge : null;
  const enemyGap = how === "disembark" ? rule.engage : rule.enemy;
  const floor = target.kind === "enemy" ? enemyGap - EPS : -Infinity;
  const innerOf = (poly, c) => Math.min(...poly.map((p, i) => pointSegment([c.x, c.y], p, poly[(i + 1) % poly.length])));
  const base = place2(0, 0, p0.angle).flatMap((p, j2) => {
    const v = { ...p.unit, x: p.x, y: p.y, angle: p.angle };
    return v.models.filter((m) => !m.slain).map((m) => {
      const c = modelCenter(v, m), poly = modelPolygons({ ...v, models: [m] })[0];
      return { x: c.x, y: c.y, inner: innerOf(poly, c), outer: Math.max(...poly.map(([px, py]) => Math.hypot(px - c.x, py - c.y))), lead: j2 === 0 };
    });
  });
  if (!base.length) return { fits: false, complete: true, reason: u.name + " has no models left" };
  const a0 = p0.angle;
  const round = base.length === 1 && modelDims(uA, uA.models.find((m) => !m.slain)).shape === "circle";
  const facings = round ? [a0] : Array.from({ length: PATH_FACINGS }, (_, k) => ((a0 + k * 360 / PATH_FACINGS) % 360 + 360) % 360);
  const turned = new Map(facings.map((a) => {
    const t = (a - a0) * Math.PI / 180, cs = Math.cos(t), sn = Math.sin(t);
    return [a, base.map((m) => ({ x: m.x * cs - m.y * sn, y: m.x * sn + m.y * cs, inner: m.inner, outer: m.outer }))];
  }));
  const lead = base.filter((m) => m.lead), off = Math.hypot(lead.reduce((t, m) => t + m.x, 0) / lead.length, lead.reduce((t, m) => t + m.y, 0) / lead.length);
  const grow = (b, r) => ({ x0: b.x0 - r, y0: b.y0 - r, x1: b.x1 + r, y1: b.y1 + r });
  const cut = (a, b) => ({ x0: Math.max(a.x0, b.x0), y0: Math.max(a.y0, b.y0), x1: Math.min(a.x1, b.x1), y1: Math.min(a.y1, b.y1) });
  const board = { x0: 0, y0: 0, x1: W, y1: H };
  let boxes = [grow(board, off)];
  if (band != null) boxes = [{ ...board, x1: band }, { ...board, x0: W - band }, { ...board, y1: band }, { ...board, y0: H - band }].map((b) => grow(b, off));
  const hull = carrier ? modelPolygons(carrier) : null;
  if (hull) {
    const hb = grow(boxOf3(hull.flat()), rule.disembark + off);
    boxes = boxes.map((b) => cut(b, hb));
  }
  boxes = boxes.filter((b) => b.x0 <= b.x1 && b.y0 <= b.y1);
  const foes = state2.units.filter((v) => v.side !== u.side && v.locationState === "deployed").flatMap((v) => v.models.map((m) => {
    const c = modelCenter(v, m);
    return { x: c.x, y: c.y, inner: innerOf(modelPolygons({ ...v, models: [m] })[0], c), target: v === target.unit };
  }));
  const tooNear = (gap) => how === "disembark" ? gap < enemyGap - EPS : gap <= enemyGap;
  const spotBound = (x, y, a) => reported(target, Math.min(...turned.get(a).map((m) => pointBound(target, x + m.x, y + m.y, m.outer))));
  const known = /* @__PURE__ */ new Map();
  const kindOf = (err) => /on the battlefield/.test(err) ? null : /overlap/.test(err) ? "models" : /Too close|engagement range/.test(err) ? target.unit && err.includes(" " + target.unit.name + (how === "disembark" ? "." : " (")) ? null : "models" : /battlefield edge/.test(err) ? "edge_band" : /transport/i.test(err) ? "transport" : null;
  const errorOf = (ws) => {
    for (const w of ws) {
      const e = placementError(state2, w, { x: w.x, y: w.y, angle: w.angle ?? 0 }, rule);
      if (e) return { kind: kindOf(e) };
    }
    return null;
  };
  const endsFree = new Map(members.map((v) => [v, moveLifts(rulesOf(v) ?? [], moveType(arriving, v), v.moveTicks || []).lifted.has("end_terrain")]));
  const asReported = (gap) => reported(target, target.kind === "objective" && !target.rings?.length ? gap - OBJECTIVE_REACH : gap);
  const targetShapes = target.kind === "point" || target.kind === "objective" && !target.rings?.length ? [[[target.x, target.y]]] : target.unit ? target.polys : target.rings;
  const areaGap = {
    edge_band: band == null ? 0 : asReported(Math.min(...targetShapes.map((poly) => Math.max(0, Math.min(...poly.map(([x, y]) => Math.min(x - band, W - band - x, y - band, H - band - y))))))),
    transport: !hull ? 0 : asReported(Math.min(...targetShapes.flatMap((poly) => hull.map((h) => poly.length > 1 ? polyDistance(poly, h) : pointPoly(poly[0], h)))) - rule.disembark)
  };
  let clearBound = -Infinity;
  {
    const S = PATH_STEP / 2, slack = S * Math.SQRT1_2, innerMin = Math.min(...base.map((m) => m.inner)), outerMax = Math.max(...base.map((m) => m.outer));
    const hullBoxes = hull?.map(boxOf3);
    const foeShapes = state2.units.filter((v) => v.side !== u.side && v.locationState === "deployed").flatMap((v) => livePolys(v)).map((poly) => ({ poly, b: boxOf3(poly) }));
    const allowed = (x, y) => (band == null || Math.min(x, W - x, y, H - y) <= band - innerMin + slack + EPS) && (!hull || hull.some((h, n) => boxGap3({ x0: x, y0: y, x1: x, y1: y }, hullBoxes[n]) <= rule.disembark - innerMin + slack + EPS && pointPoly([x, y], h) <= rule.disembark - innerMin + slack + EPS));
    let best = Infinity;
    if (foes.length || band != null || hull) for (let x = 0; x <= W + 1e-9; x += S) for (let y = 0; y <= H + 1e-9; y += S) {
      if (!allowed(x, y)) continue;
      const reachIn = enemyGap - EPS + innerMin - slack;
      if (foeShapes.some((f) => boxGap3({ x0: x, y0: y, x1: x, y1: y }, f.b) <= reachIn && pointPoly([x, y], f.poly) <= reachIn)) continue;
      best = Math.min(best, pointBound(target, x, y, outerMax + slack));
    }
    if (foes.length || band != null || hull) clearBound = reported(target, best);
  }
  let bound = Math.max(floor, clearBound, areaGap.edge_band, areaGap.transport);
  let tight = resume?.bound ?? null, tightAt = resume?.tightAt ?? { next: 0, best: null };
  const tightBound = () => {
    if (tight != null) return tight;
    const S = PATH_STEP / 2, slack = S * Math.SQRT1_2;
    const memberIds = new Set(members.map((v) => String(v.id)));
    const shape = (v) => livePolys(v).map((poly) => ({ poly, b: boxOf3(poly) }));
    const foeShapes = state2.units.filter((v) => v.side !== u.side && v.locationState === "deployed").flatMap(shape);
    const others = state2.units.filter((v) => !memberIds.has(String(v.id)) && v.locationState === "deployed").flatMap(shape);
    const near3 = (gap) => how === "disembark" ? gap < enemyGap - slack - EPS : gap <= enemyGap - slack;
    const kinds = /* @__PURE__ */ new Map();
    for (const p of place2(0, 0, p0.angle)) for (const m of p.unit.models) if (!m.slain) {
      const key = JSON.stringify(modelDims(p.unit, m));
      if (kinds.has(key)) continue;
      const at3 = (a) => modelPolygon({ ...p.unit, x: 0, y: 0, angle: a, models: [{ ...m, x: 0, y: 0 }] }, { ...m, x: 0, y: 0 });
      const local = facings.map((a) => at3(a)), ring = local[0];
      kinds.set(key, { local, inner: Math.min(...ring.map((q, n) => pointSegment([0, 0], q, ring[(n + 1) % ring.length]))), outer: Math.max(...ring.map(([x, y]) => Math.hypot(x, y))) });
    }
    const innerMin = Math.min(...[...kinds.values()].map((k) => k.inner)), outerMax = Math.max(...[...kinds.values()].map((k) => k.outer));
    const edgeGaps = (x, y) => [x, W - x, y, H - y];
    const taken = (x, y) => others.some((o) => {
      if (boxGap3({ x0: x, y0: y, x1: x, y1: y }, o.b) >= innerMin - slack) return false;
      const edge = Math.min(...o.poly.map((q, n) => pointSegment([x, y], q, o.poly[(n + 1) % o.poly.length])));
      return insidePoly([x, y], o.poly) ? edge > slack : edge < innerMin - slack - EPS;
    });
    const points = [];
    for (let x = 0; x <= W + 1e-9; x += S) for (let y = 0; y <= H + 1e-9; y += S) points.push({ x, y, lb: reported(target, pointBound(target, x, y, outerMax + slack)) });
    points.sort((a, b) => a.lb - b.lb);
    let best = tightAt.best ?? Infinity;
    for (let n = tightAt.next; n < points.length; n++) {
      const pt2 = points[n], { x, y } = pt2;
      if (pt2.lb >= best) break;
      if (n % 64 === 0 && late()) {
        tightAt = { next: n, best: Number.isFinite(best) ? best : null };
        return null;
      }
      if (taken(x, y)) continue;
      for (const k of kinds.values()) {
        const lo = k.inner - slack, hi = k.outer + slack;
        const foes2 = foeShapes.filter((f) => boxGap3({ x0: x, y0: y, x1: x, y1: y }, f.b) <= enemyGap + hi).map((f) => ({ ...f, d: pointPoly([x, y], f.poly) }));
        if (foes2.some((f) => how === "disembark" ? f.d - lo < enemyGap - EPS : f.d - lo <= enemyGap)) continue;
        const foesOpen = foes2.filter((f) => near3(f.d - hi));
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
          if (foesOpen.length) {
            const pb = boxOf3(poly);
            if (foesOpen.some((f) => boxGap3(pb, f.b) <= enemyGap && near3(polyDistance(poly, f.poly)))) continue;
          }
          best = Math.min(best, reported(target, polysDistance([poly], target).distance - slack));
        }
      }
    }
    return tight = Math.max(bound, best);
  };
  if (inspect) inspect({ tightBound });
  const admitFor = (thorough, skip, firsts2) => !foes.length ? null : (x, y, a) => {
    let gapT = Infinity, near3 = false, other2 = false;
    for (const m of turned.get(a)) for (const f of foes) {
      const gap = Math.hypot(x + m.x - f.x, y + m.y - f.y) - m.inner - f.inner;
      if (f.target && gap < gapT) gapT = gap;
      if (tooNear(gap)) {
        near3 = true;
        other2 ||= !f.target;
      }
    }
    if (gapT + PATH_STEP + 1e-9 < bound) return false;
    if (thorough || !near3) return true;
    const lb = spotBound(x, y, a);
    skip(lb);
    if (firsts2 && other2 && !(firsts2.get("models") <= lb)) {
      const key = x + "|" + y + "|" + a;
      if (!known.has(key)) known.set(key, membersDistance(place2(x, y, a).map((p) => ({ ...p.unit, x: p.x, y: p.y, angle: p.angle })), target));
      if (!(firsts2.get("models") <= known.get(key))) firsts2.set("models", known.get(key));
    }
    return false;
  };
  const shapes = /* @__PURE__ */ new Map();
  function evaluate(c, ignore, fixes, thorough, fixFrom = null) {
    if (c.distance + PATH_STEP + 1e-9 < bound) return { kind: null };
    const spot = c.x + "|" + c.y + "|" + c.angle;
    let g = shapes.get(spot);
    if (!g) {
      const pl = place2(c.x, c.y, c.angle), rigid = members.map((v, j2) => ({ ...v, x: pl[j2].x, y: pl[j2].y, angle: pl[j2].angle }));
      const fix = errorOf(rigid) ?? (rigid.some((w, j2) => !endsFree.get(members[j2]) && endTerrainIssues(ctx, w, w.x, w.y, w.angle ?? 0).length) ? { kind: "terrain" } : null);
      shapes.set(spot, g = { rigid, fix });
    }
    if (g.placed === void 0 && g.fix && (fixes.left <= 0 || !thorough && c.distance <= bound)) return { ...g.fix, skipped: true };
    const failing = (list) => list.some((n) => n !== ignore);
    if (condNames.length) {
      g.conds ??= groupFailures(state2, ctx, g.rigid, conds, features);
      if (failing(g.conds) && !(thorough && g.fix)) return { kind: null, skipped: !!g.fix };
    }
    if (g.placed === void 0) {
      const placed = settle(c, g, fixFrom);
      if (placed.timedOut) return placed;
      if (g.fix) fixes.left--;
      g.placed = placed;
    }
    if (!g.placed.ok) return g.placed;
    if (condNames.length) {
      g.pconds ??= g.placed.ok.moved ? groupFailures(state2, ctx, g.placed.ok.copies, conds, features) : g.conds;
      if (failing(g.pconds)) return { kind: null };
    }
    return g.placed;
  }
  function settle(c, g, fixFrom) {
    const r = placeCandidate(arriving, uA, c, target, ctx, rulesOf, deadline, fixFrom);
    if (r?.timedOut) return { kind: null, timedOut: true, fix: r.fix };
    if (!r) return { kind: g.fix?.kind ?? null };
    const copies = members.map((v) => r.state.units.find((w) => String(w.id) === String(v.id)));
    const err = errorOf(copies);
    if (err) return err;
    const moved = copies.some((w, j2) => w.models.some((m, i) => {
      const a = modelCenter(w, m), b = modelCenter(g.rigid[j2], g.rigid[j2].models[i]);
      return Math.hypot(a.x - b.x, a.y - b.y) > 1e-6;
    }));
    return { ok: { copies, positions: r.positions, moved } };
  }
  const log2 = (resume?.log ?? []).map(fromLogEntry), at2 = resume?.at ?? null;
  let steps = 0, stopped = null, unchecked = resume?.unchecked ?? 0;
  function search2(opts = {}) {
    const n = steps++;
    if (n < log2.length) return replay(log2[n], opts);
    if (stopped || late()) {
      stopped ??= { step: n, from: null, skippedAt: Infinity, firsts: null };
      return { complete: false, skippedAt: Infinity };
    }
    const go = at2 && at2.step === n && at2.from != null ? fromLogEntry(at2) : null;
    if (go?.firsts && opts.firsts) for (const [k, d] of go.firsts) opts.firsts.set(k, d);
    const stuck = (go?.tries ?? 0) >= 1;
    if (stuck) unchecked++;
    const r = searchFrom(opts, go && !stuck ? go : { from: go?.from ?? -Infinity, done: (go?.done ?? 0) + (stuck ? 1 : 0), skippedAt: go?.skippedAt ?? Infinity, fixesLeft: go?.fixesLeft });
    if (r.complete) log2.push({ cand: r.cand ? spotOf(r.cand) : null, skippedAt: r.skippedAt, firsts: opts.firsts ? [...opts.firsts] : null });
    else {
      const same = !stuck && go && r.at === go.from && r.done === go.done && JSON.stringify(r.fix ?? null) === JSON.stringify(go.fix ?? null);
      stopped = { step: n, from: r.at, done: r.done, fix: r.fix ?? null, fixesLeft: r.fixesLeft, tries: same ? (go.tries ?? 0) + 1 : 0, skippedAt: r.skippedAt, firsts: opts.firsts ? [...opts.firsts] : null };
    }
    return r;
  }
  function replay(e, opts) {
    if (opts.firsts && e.firsts) for (const [k, d] of e.firsts) opts.firsts.set(k, d);
    if (e.cand) {
      const r = evaluate(e.cand, opts.ignore ?? null, { left: Infinity }, true);
      if (r.ok) return { complete: true, found: r.ok, cand: e.cand, skippedAt: e.skippedAt, shape: shapes.get(e.cand.x + "|" + e.cand.y + "|" + e.cand.angle) };
    }
    return { complete: true, skippedAt: e.skippedAt };
  }
  function searchFrom({ ignore = null, before = Infinity, firsts: firsts2 = null, thorough = false } = {}, { from: from2 = -Infinity, done = 0, skippedAt: skipped = Infinity, fixesLeft = null, fix = null } = {}) {
    const fixes = { left: fixesLeft ?? (thorough ? Infinity : FIX_TRIES) };
    let skippedAt = skipped, atD = -Infinity, atN = 0, passed = 0, fixFrom = fix;
    const admit = admitFor(thorough, (d) => {
      skippedAt = Math.min(skippedAt, d);
    }, firsts2);
    for (const c of unitCandidates(arriving, uA, target, { boxes, facings, admit, known })) {
      if (c.distance < from2 - 1e-9) continue;
      if (Math.abs(c.distance - from2) <= 1e-9 && passed < done) {
        passed++;
        continue;
      }
      if (Math.abs(c.distance - atD) > 1e-9) {
        atD = c.distance;
        atN = Math.abs(atD - from2) <= 1e-9 ? passed : 0;
      }
      if (late()) return { complete: false, skippedAt, at: atD, done: atN, fix: fixFrom, fixesLeft: fixes.left };
      if (c.distance >= before - 1e-9) break;
      const r = evaluate(c, ignore, fixes, thorough, fixFrom);
      fixFrom = null;
      if (r.timedOut) return { complete: false, skippedAt, at: atD, done: atN, fix: r.fix, fixesLeft: fixes.left };
      atN++;
      if (r.ok) return { complete: true, found: r.ok, cand: c, skippedAt, shape: shapes.get(c.x + "|" + c.y + "|" + c.angle) };
      if (r.skipped) skippedAt = Math.min(skippedAt, c.distance);
      if (firsts2 && r.kind && !(firsts2.get(r.kind) <= c.distance)) firsts2.set(r.kind, c.distance);
    }
    return { complete: true, skippedAt };
  }
  const distanceOf = (found) => membersDistance(found.copies, target);
  const planAt = (opts = {}) => {
    const r = search2(opts);
    if (!r.complete || !(r.skippedAt < Infinity)) return r;
    let before = opts.before ?? Infinity;
    if (r.found) {
      const d = distanceOf(r.found);
      before = d > 0 ? Math.max(d - PATH_STEP, 1e-6) : 0;
      if (before <= 0 || r.skippedAt >= before - 1e-9 || bound >= before - 1e-9) return r;
      const tb = tightBound();
      if (tb == null) {
        stopped ??= { step: steps, from: null, skippedAt: Infinity, firsts: null };
        return { ...r, complete: false };
      }
      if (tb >= before - 1e-9) return r;
    }
    const t = search2({ ...opts, firsts: null, thorough: true, before });
    if (t.found) return t;
    return t.complete ? r : { ...r, complete: false };
  };
  let complete = true;
  const answer = {};
  const firsts = /* @__PURE__ */ new Map();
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
      placement.changes = [{ type: "location", ...placement }, ...moved ? [{ type: "fix_unit", unit: u.id, positions }] : []];
    }
    Object.assign(answer, { fits: true, placement, distance_left: round2(d), reached: copies.some((w) => targetDistance(w, target).reached), limited_by: [] });
    const fenced = (k) => areaGap[k] >= (target.kind === "enemy" ? enemyGap : 0) + GAIN_MIN;
    const pushed = d >= c.distance + GAIN_MIN ? main.shape.fix?.kind ?? null : null;
    answer.limited_by = AREA_KINDS.filter((k) => k === pushed || fenced(k) || firsts.has(k) && firsts.get(k) <= c.distance - GAIN_MIN).map((by) => ({ by }));
    for (const n of condNames) {
      if (late()) {
        complete = false;
        break;
      }
      const r = search2({ ignore: n, before: c.distance - GAIN_MIN });
      complete &&= r.complete;
      const gain = r.found ? round2(d - distanceOf(r.found)) : 0;
      if (gain >= GAIN_MIN) answer.limited_by.push({ by: n, gain });
    }
    if (near2 != null && target.kind === "enemy") answer.min_charge = minCharge(d);
  } else if (!main.complete) Object.assign(answer, timedOut());
  else {
    const limited = [];
    for (const n of condNames) {
      if (late()) {
        complete = false;
        break;
      }
      const r = planAt({ ignore: n });
      complete &&= r.complete;
      if (r.found) limited.push({ by: n });
    }
    const kinds = AREA_KINDS.filter((k) => firsts.has(k));
    const where = how === "drop in" ? "on the battlefield" : how === "deploy reserves" ? `wholly within ${band}\u2033 of a battlefield edge` : `wholly within ${rule.disembark}\u2033 of ${carrier.name}${band != null ? ` and ${band}\u2033 of a battlefield edge` : ""}`;
    Object.assign(answer, {
      fits: false,
      reason: limited.length ? `no ${how} placement ${where} meets ${limited.map((l) => l.by).join(" and ")}` : `no ${how} placement ${where} passes every check${kinds.length ? " (stopped by " + kinds.join(", ") + ")" : ""}`,
      limited_by: [...kinds.map((by) => ({ by })), ...limited]
    });
  }
  answer.complete = complete && !stopped && !unchecked;
  if (unchecked) answer.unchecked = unchecked;
  if (!answer.complete && answer.fits === false) Object.assign(answer, { fits: null, reason: answer.reason + "; the search ran out of time before it finished" });
  if (!(complete && !stopped)) answer.progress = { log: log2.map(toLogEntry), at: toLogEntry(stopped ?? { step: steps, from: null, skippedAt: Infinity, firsts: null }), unchecked, ...tight != null ? { bound: tight } : { tightAt } };
  return answer;
}

// supabase/functions/battlefield-mcp/server.ts
var URL_BASE = Deno.env.get("SUPABASE_URL");
var PUBLIC_KEY = Deno.env.get("SUPABASE_ANON_KEY");
var DISPOSITIONS2 = ["Take and Hold", "Purge the Foe", "Disruption", "Reconnaissance", "Priority Assets"];
var SIDE = { type: "string", enum: ["p1", "p2"] };
var GAME = { type: "string", description: "Game UUID from list_games" };
var KEEP = { type: "boolean", description: "Keep your other pending proposals (default: this one replaces them)" };
var UNIT = { type: "string", description: "Unit id or exact name" };
var CORNER = { type: "array", items: { type: "number" }, minItems: 2, maxItems: 3 };
var TARGET = { type: ["string", "number", "object"], description: "A unit (id or exact name), {objective: id or 1-based number}, {terrain: label such as A13 or F10}, or {x, y}" };
var HIDE_FROM = { type: ["array", "string"], items: UNIT, description: 'Units none of whose models may see any of yours there, or "enemies" for every enemy unit' };
var ON_OBJECTIVE = { type: ["boolean", "string"], enum: [true, false, "either"], description: "true: some model on an objective; false: none on one; either (default): no condition" };
var INSTRUCTIONS = `${APP_NAME}: a tabletop emulator, not a rules engine. Coordinates are inches from the top-left of a 44x60 board.
Efficient opponent loop: (1) get_turn_brief(game_id, side) once per phase; (2) query rules only as needed (get_datasheet, get_stratagems with now=true, search_rules (e.g. {game_id, unit, event:['advance']} or {now:true}), measure, check_visibility, objective_control, get_applicable_scoring);
(3) stage ALL of your changes for the phase in ONE propose_changes call; (4) wait with get_events_since(game_id, since_revision, wait_seconds=25) until the player approves and acts.
Every result carries a short 'readme' with guidance for the current phase and your own notes; keep your plan with agent_notes (scoped notes are repeated when relevant).
The player usually approves or rejects in the app. They may instead say so to you, by voice or chat, while looking at the preview: then resolve that proposal with commit_move(proposal_id, approved, expected_revision). Call it only after the player has explicitly said approve (or yes, do it) or reject (or no) for that proposal in this conversation; never from silence, an assumption, or your own judgement that the move is good. Damage you suffer from the player's attacks is applied by the player in the app; you may propose damage you inflict.`;
var changeSchema = {
  type: "object",
  required: ["op"],
  properties: {
    op: { type: "string", enum: ["move", "location", "deploy", "fix_unit", "advance", "advance_reroll", "charge", "pile_in", "consolidate", "damage", "attack", "remove_models", "destroy", "restore", "effect", "score", "phase", "set", "stratagem", "secondary", "remove_slain", "cp"] },
    alone: { type: "boolean", description: "move/pile_in/consolidate: move only this member of a unit with attached leaders (by default the whole unit moves by the same amount)" },
    saves: { type: "array", items: { type: "integer" }, description: "attack (preferred): one save die per attack that wounded. The engine splits the target into allocation groups (one per CHARACTER model; others by W, Sv and InSv), takes them in the defender's usual order and resolves the dice lowest first against the current group (core rules 05.03-05.04). Needs ap and damage; mortal, damage_rolls, ignore_rolls, save_mod and precision as they apply. If dice are missing the change is refused with how many more it needs" },
    ap: { type: "integer", description: "attack with saves: the weapon's AP after modifiers (e.g. -1)" },
    mortal: { type: "integer", description: "attack with saves: mortal wounds from critical wounds (each of the weapon's Damage, one model each), after the saves" },
    damage_rolls: { type: "array", items: { type: "integer" }, description: "attack with saves: rolled Damage totals for a dice Damage (D3, D6+1), used in order per failed save, then per mortal wound" },
    ignore_rolls: { type: "array", items: { type: "integer" }, description: "attack with saves: D6s for the target's ignore-wounds ability, one per point of damage, used in order" },
    save_mod: { type: "integer", description: "attack with saves: modifier to the armour save rolls (+1 cover); an invulnerable save is never modified" },
    chunks: { type: "array", items: { type: "number" }, description: "attack (when the target has no datasheet saves): the damage of each failed save, then each mortal wound" },
    order: { type: "array", items: { type: "object" }, description: "attack: [{unit, mid}] models in the order they take the damage (a wounded model goes first; the bodyguard before its characters)" },
    attacker: { ...UNIT, description: "attack: the unit making the attack, so the log and the Attacks layer show who shot or fought whom" },
    weapon: { type: "string", description: "attack: the weapon's name, for the log" },
    melee: { type: "boolean", description: "attack: true for a melee attack (default false)" },
    precision: { type: "boolean", description: "attack: the weapon can pick out characters: with saves, the first character's group takes the attacks first; with chunks, a chosen character may take the damage first" },
    unit: UNIT,
    x: { type: "number" },
    y: { type: "number" },
    rotation: { type: "number" },
    route: { type: "array", items: CORNER, description: "move/pile_in/consolidate: the corners the unit's centre takes between its start and x/y, as [x, y] pairs ([x, y, angle] to face angle there, each model swinging round the unit's centre); each model follows them at its offset. The move is checked and costed along them (without, straight from the start; legs through enemy models or terrain a model may not cross are warnings)" },
    model_routes: { type: "array", items: { type: "array", items: CORNER }, description: "move/pile_in/consolidate: each model's own corners (in model order, as [x, y] or [x, y, angle] for the model's facing at that corner; without an angle it faces as the unit did at the start; an empty or missing list is a straight line), instead of route" },
    positions: { type: "array", items: { type: "object", properties: { unit: UNIT, mid: { type: "integer" }, x: { type: "number" }, y: { type: "number" } }, required: ["unit", "mid", "x", "y"] }, description: "fix_unit: where each model of the unit and its attached units stands, [{unit (id), mid (the model's number), x, y (its centre)}]: as a move (checked against the allowance and terrain), or, for a unit set up this phase, as setting it up again" },
    models: { type: "array", items: { type: "object" }, description: "deploy/move/pile_in/consolidate: per-model offsets [{x,y}] relative to unit centre" },
    action: { type: "string", description: "location: embark|disembark|reserves|drop in|quick arrival|deploy reserves (or the game's own names for them); deploy: deploy|reserves|embark" },
    transport_id: { type: "string" },
    roll: { type: "number", description: "advance/advance_reroll: the D6 (leave it out and the server rolls it; a roll you give is shown as the AI's dice); charge: 2D6 result" },
    reroll: { type: "boolean", description: "advance: true re-rolls the Advance roll once, through via" },
    via: { type: "string", description: "advance_reroll, or advance with reroll: one of the unit's own rules that re-roll Advance rolls (advance_rerolls in get_turn_brief), or stratagem (1 CP); left out, the unit's rule when it has exactly one. A roll is re-rolled once" },
    tidy: { type: "boolean", description: "move/pile_in/consolidate/location, default true: nudge the models off overlaps, terrain and illegal engagement, keeping your positions where legal" },
    dice: { type: "array", items: { type: "integer" }, description: "charge: the two dice (logged); roll is their sum" },
    target: { ...UNIT, description: "charge: the declared target (default: nearest enemy)" },
    name: { type: "string", description: "stratagem: its name; secondary: the mission card's name (as list_secondary_missions gives it)" },
    mode: { type: "string", enum: ["tactical", "fixed"], description: "secondary: how the card is held (fixed only for cards that allow it)" },
    done: { type: "boolean", description: "secondary: mark an active card achieved (true) or not (false)" },
    discard: { type: "boolean", description: "secondary: discard the card (true; it stays listed and can't be drawn again) or take the discard back (false)" },
    cp: { type: "integer", description: "stratagem: CP cost" },
    wounds: { type: "integer", description: "damage: total wounds, or number of failed saves when damage is given" },
    remove_now: { type: "boolean", description: "damage: remove models brought to 0 wounds at once instead of marking them slain" },
    damage: { type: ["integer", "string"], description: "damage: D characteristic per failed save (no spill-over); attack with saves: the weapon's Damage, a number or dice like D3" },
    model: { type: "integer" },
    count: { type: "integer" },
    indexes: { type: "array", items: { type: "integer" } },
    model_ids: { type: "array", items: { type: "integer" }, description: "remove_models: the models' numbers (#n, from get_unit) to remove" },
    label: { type: "string" },
    expires: { type: "string", enum: ["manual", "end_of_phase", "end_of_turn", "end_of_round", "start_of_your_command"] },
    remove: { type: "boolean" },
    mods: { type: "object" },
    side: SIDE,
    kind: { type: "string", enum: ["primary", "secondary", "cp"] },
    delta: { type: "number" },
    reason: { type: "string", description: "cp: why the CP changed" },
    rule: { type: "string", description: "cp: the rule that grants it" },
    key: { type: "string", description: "cp: the offer's key from get_turn_brief (cp.offers); a key applies once" },
    gain: { type: "boolean", description: "cp: true marks the change as CP gained (counts against the per-round cap); a negative change with gain and the key takes that gain back" },
    mission: { type: "string", description: "score: mission card name to mark a condition on the round score sheet" },
    index: { type: "integer", description: "score: condition index on that card" },
    vp: { type: "number", description: "score: VP per count for that condition" },
    n: { type: "integer", description: "score: count (1 for yes/no conditions, 0 clears)" },
    to: { type: "string", description: "phase: 'next' or a phase name" },
    round: { type: "integer" },
    active: SIDE,
    fields: { type: "object", description: "set: {wounds, oc, keywords, datasheet, loadout, move}" },
    disembark: { type: "number", description: "disembark: max distance from transport (default 3)" },
    enemy: { type: "number", description: "ingress (drop in/quick arrival/deploy reserves): must be MORE than this from enemies (default 8)" },
    edge: { type: "number", description: "deploy reserves (walk on), and disembarking from a transport that walked on this turn: wholly within this of one battlefield edge (default 6)" },
    engage: { type: "number", description: "disembark: must not be within this of enemies (engagement range, default 2)" }
  }
};
var tools = [
  { name: "list_games", description: "List your battlefield games", inputSchema: { type: "object", properties: {}, additionalProperties: false } },
  { name: "get_turn_brief", description: "ONE compact call per phase: turn, score, CP, both armies (positions, models, wounds, effects), CP against the per-round cap with the CP your rules offer now and cost rules to remember (cp), objective control, nearest enemies, deployment/reserve status and phase prompts. Use instead of get_battlefield.", inputSchema: { type: "object", properties: { game_id: GAME, side: { ...SIDE, description: "Your side (perspective for threats)" } }, required: ["game_id"] } },
  { name: "get_events_since", description: "What changed since a revision (moves, casualties, phase, score, chat, proposal results). wait_seconds (max 25) long-polls until something changes, so you don't need to be told the player acted.", inputSchema: { type: "object", properties: { game_id: GAME, since_revision: { type: "integer" }, wait_seconds: { type: "integer", minimum: 0, maximum: 25 } }, required: ["game_id", "since_revision"] } },
  { name: "propose_changes", description: "Stage a batch of changes as ONE atomic proposal for player approval; it replaces your earlier pending proposals, so to revise one just propose again. Each change is validated against the state after the previous ones (movement allowance, overlaps, terrain, coherency, placement distances); warnings are returned, hard errors reject the batch. Moves, pile-ins, consolidations and arrivals are then tidied (models nudged off overlaps, terrain and illegal engagement, your positions kept where legal; tidied lists the units) unless the change says tidy: false. Ops: fix_unit (unit, positions: rearrange the models of a unit and its attached units, checked as a move, or as a set-up for a unit that arrived this phase; plan_arrival gives one), cp (side, delta, reason; optional rule and key from get_turn_brief cp.offers, gain: true for a gain: a change to CP, e.g. a rule that grants CP), move (a unit with attached leaders moves as one: move any member and the rest follow; alone: true moves one member), location, deploy, advance (roll; left out, the server rolls; reroll: true re-rolls it once), advance_reroll (unit, via; re-rolls an Advance already made), charge(roll, or dice; optional target), pile_in and consolidate (3\u2033 allowance; optional x/y/rotation/models apply the move in the same change), damage, attack (unit, chunks, optional order/precision: damage a unit by the rules, the bodyguard before its characters), remove_models, destroy, restore, effect, score, phase, set, stratagem (side, name, cp, optional unit: spends the CP and logs it), secondary (side, name, mode tactical|fixed to draw/choose a card; done true|false; discard true|false; remove to put a card back that was picked by mistake), remove_slain (unit, or side: removes models your damage marked slain; do it at the end of the attacking unit's activation unless they fight on death). damage marks models brought to 0 wounds as slain rather than removing them (remove_now: true removes at once).", inputSchema: { type: "object", properties: { game_id: GAME, keep_pending: KEEP, changes: { type: "array", minItems: 1, maxItems: 40, items: changeSchema }, note: { type: "string" }, allow_overrun: { type: "boolean", description: "Allow moves beyond allowance (warn instead of reject)" } }, required: ["game_id", "changes"] } },
  { name: "plan_move", description: "Read-only: the move that takes a unit (with its attached units) nearest a target with the whole of its allowance, meeting optional conditions; nothing is proposed and no dice are rolled. Answer: fits (true; false only when the whole search proved nothing fits, with the reason; null when nothing was found in time), complete (false: out of time, the answer is the best found), distance_left (inches, exact to within 0.5\u2033), reached, limited_by ([{by, gain?}]: allowance, terrain, models, or a condition with the inches dropping it would gain), placement, min_charge (toward an enemy unit: the lowest charge roll from there), and without advance_roll advance ([{roll, distance_left}], rising rolls up to the first that reaches) and min_advance (that lowest roll; 0 when the move reaches without one, with no table). placement.moves are move changes, one per member: pass them to propose_changes unchanged. advance_roll plans the move after an Advance of that roll: propose the Advance alone first and wait until the player approves it (get_events_since), then plan_move with its roll and propose the moves. A unit that has Advanced is planned with the roll it made (another advance_roll is refused); one that has already moved this phase goes on from where it stands with what is left of its allowance. Plans read the saved game, not pending proposals. complete false with continue: call again with {game_id, continue} to carry the search on (up to 3 times; the game must not have changed), or take the placement as it is. unchecked: spots too slow to check, passed over. The reach grids a plan made are kept for its next call for an hour.", inputSchema: { type: "object", properties: { game_id: GAME, continue: { type: "string", description: "The continue token of an answer cut short: carries that plan on (the other arguments are the plan's own and are left out)" }, unit: UNIT, toward: TARGET, advance_roll: { type: "integer", minimum: 1, maximum: 6 }, hide_from: HIDE_FROM, must_see: { type: "object", properties: { unit: UNIT, at_least: { type: "integer", minimum: 1 }, range: { type: "number" } }, required: ["unit"], description: "At least at_least (default 1) of your models see a model of that unit (within range when given)" }, on_objective: ON_OBJECTIVE, cover_from: { ...UNIT, description: "Every model of that unit that sees yours there sees them in cover" } }, required: ["game_id"] } },
  { name: "plan_arrival", description: "Read-only: where a unit (with its attached units) can be set up by an arrival nearest a target (near), or nearest a unit it must see (sees), meeting optional conditions (give near, sees or both); nothing is proposed and no dice are rolled. method: drop in (more than 8\u2033 from enemies), deploy reserves (walking on, wholly within 6\u2033 of a battlefield edge) or disembark (within 3\u2033 of its transport). Answer: fits, complete, distance_left, reached, limited_by (terrain, models, edge_band, transport, or a condition with its gain), min_charge, as plan_move. placement.changes are the location change (and a fix_unit for a unit whose models had to be rearranged): pass them to propose_changes unchanged. complete false with continue: call again with {game_id, continue}, as plan_move.", inputSchema: { type: "object", properties: { game_id: GAME, continue: { type: "string", description: "The continue token of an answer cut short: carries that plan on (the other arguments are the plan's own and are left out)" }, unit: UNIT, method: { type: "string", enum: ["drop in", "deploy reserves", "disembark"] }, near: TARGET, sees: { ...UNIT, description: "A unit at least one of yours must see from there" }, hide_from: HIDE_FROM, on_objective: ON_OBJECTIVE }, required: ["game_id"] } },
  { name: "measure", description: "Edge-to-edge distance between two units, and per-model counts within an optional range", inputSchema: { type: "object", properties: { game_id: GAME, from: UNIT, to: UNIT, range: { type: "number" } }, required: ["game_id", "from", "to"] } },
  { name: "check_visibility", description: "2D line-of-sight aid: which attacker models can see target models (ruin footprints and solid terrain block), cover, distance. Optionally restrict to weapon range.", inputSchema: { type: "object", properties: { game_id: GAME, attacker: UNIT, target: UNIT, range: { type: "number" } }, required: ["game_id", "attacker", "target"] } },
  { name: "find_targets", description: "For one of your units: every enemy unit with distance, how many of your models can fire at it (per-model line of sight), how many models can fire each EQUIPPED weapon (per imported loadout; in range + visible), and how many shoot into cover. Fast shooting/charge planning.", inputSchema: { type: "object", properties: { game_id: GAME, unit: UNIT, max_distance: { type: "number" } }, required: ["game_id", "unit"] } },
  { name: "objective_control", description: "Objective control (11th): OC of every model whose footprint overlaps the objective terrain area (shaken = 0)", inputSchema: { type: "object", properties: { game_id: GAME }, required: ["game_id"] } },
  { name: "check_coherency", description: "Unit coherency issues (a model more than 2\u2033 from the rest of its unit, models more than 8\u2033 apart), optionally for one side", inputSchema: { type: "object", properties: { game_id: GAME, side: SIDE }, required: ["game_id"] } },
  { name: "get_datasheet", description: "Compact datasheet (profiles, weapons, ability names+summaries, keywords). Look up by name or by a unit in a game.", inputSchema: { type: "object", properties: { name: { type: "string" }, game_id: GAME, unit: UNIT, faction: { type: "string" } } } },
  { name: "search_datasheets", description: "Find datasheets by partial name or keyword", inputSchema: { type: "object", properties: { query: { type: "string" }, faction: { type: "string" } }, required: ["query"] } },
  { name: "search_rules", description: "Find rules that apply to a unit or side, filtered by tags. Sources: the unit's (and attached units') abilities, weapon abilities from its weapons, army rules, the detachment rule (from game setup or 'detachment') and stratagems. Tags: event (" + Object.keys(RULE_VOCAB.events).join("|") + "), condition (" + Object.keys(RULE_VOCAB.conditions).join("|") + "), affects (" + Object.keys(RULE_VOCAB.affects).join("|") + "), plus any tags the game's content defines; a tag can also be given by the game's own name for it (results show that name); phase, turn (yours|opponents from that unit's side). now=true uses the current phase/turn. query matches words in name/text. Returns one line per rule with its full summary and tags.", inputSchema: { type: "object", properties: { game_id: GAME, unit: UNIT, side: SIDE, detachment: { type: "string" }, event: { type: "array", items: { type: "string" } }, condition: { type: "array", items: { type: "string" } }, affects: { type: "array", items: { type: "string" } }, phase: { type: "string", enum: ["command", "movement", "shooting", "charge", "fight", "end"] }, turn: { type: "string", enum: ["yours", "opponents"] }, now: { type: "boolean" }, query: { type: "string" }, kinds: { type: "array", items: { type: "string", enum: ["ability", "datasheet", "core", "weapon", "army", "detachment", "stratagem", "damaged", "transport", "leader", "wargear"] } }, limit: { type: "integer", minimum: 1, maximum: 80 } } } },
  { name: "get_roster", description: "The army list imported for a side: the official app export text verbatim (raw) plus the parsed units (points, models, wargear counts, enhancement, warlord, attached groups) and the game unit each is linked to. Per-model loadouts are on the game units (get_unit shows them grouped). raw=false omits the text.", inputSchema: { type: "object", properties: { game_id: GAME, side: SIDE, raw: { type: "boolean" } }, required: ["game_id", "side"] } },
  { name: "agent_notes", description: "Your own persistent notes for a game (plan, strategy, reminders). Matching notes are repeated in the `readme` of every relevant tool result, so you keep your plan in view. action: list (default) | add | update | remove | clear. Scope a note with phases (command|movement|shooting|charge|fight|end|deployment), tools (tool names or groups: move, shoot, plan, rules), units (names) and turns (yours|opponents); an empty scope means always. Notes don't change the game and need no approval.", inputSchema: { type: "object", properties: { game_id: GAME, action: { type: "string", enum: ["list", "add", "update", "remove", "clear"] }, id: { type: "string" }, side: SIDE, text: { type: "string" }, phases: { type: "array", items: { type: "string" } }, tools: { type: "array", items: { type: "string" } }, units: { type: "array", items: { type: "string" } }, turns: { type: "array", items: { type: "string", enum: ["yours", "opponents"] } } }, required: ["game_id"] } },
  { name: "get_stratagems", description: "Stratagems usable by a unit or side, filtered. Defaults to the side's detachment from game setup (each player's detachment) plus Core; detachment='all' lists every detachment. Filters: phase (command|movement|shooting|charge|fight|end), turn (yours|opponents \u2014 'either' strats always included), now=true (current phase and turn for that side), tags (offensive|defensive|utility, any-of), query (words matched in name/when/target/effect, e.g. 'AP', 'mortal', 'reserves'). One line each: name, CP, detachment, phases, turn, tags, WHEN, TARGET, effect.", inputSchema: { type: "object", properties: { game_id: GAME, unit: UNIT, side: SIDE, faction: { type: "string", description: "the content's faction key, e.g. from get_datasheet" }, detachment: { type: "string" }, phase: { type: "string", enum: ["command", "movement", "shooting", "charge", "fight", "end"] }, turn: { type: "string", enum: ["yours", "opponents"] }, now: { type: "boolean" }, tags: { type: "array", items: { type: "string", enum: ["offensive", "defensive", "utility"] } }, query: { type: "string" }, limit: { type: "integer", minimum: 1, maximum: 100 } } } },
  { name: "send_message", description: "Post a chat message to the game table (shown to the player)", inputSchema: { type: "object", properties: { game_id: GAME, text: { type: "string" }, side: SIDE }, required: ["game_id", "text"] } },
  { name: "get_battlefield", description: "Saved game state (large), with only the last 20 log entries. Prefer get_turn_brief. include_map adds terrain/objective geometry.", inputSchema: { type: "object", properties: { game_id: GAME, include_map: { type: "boolean" } }, required: ["game_id"] } },
  { name: "get_unit", description: "Full record for one unit", inputSchema: { type: "object", properties: { game_id: GAME, unit: UNIT }, required: ["game_id", "unit"] } },
  { name: "propose_move", description: "Stage one unit move (prefer propose_changes for several).", inputSchema: { type: "object", properties: { game_id: GAME, keep_pending: KEEP, unit: UNIT, x: { type: "number" }, y: { type: "number" }, rotation: { type: "number" }, route: { type: "array", items: CORNER, description: "corners the unit's centre takes between its start and x/y, as [x, y] pairs ([x, y, angle] to face angle there)" }, model_routes: { type: "array", items: { type: "array", items: CORNER }, description: "each model's own corners ([x, y], or [x, y, angle] for its facing there), instead of route" }, tidy: { type: "boolean", description: "default true: nudge the models off overlaps, terrain and illegal engagement, keeping your positions where legal" }, note: { type: "string" } }, required: ["game_id", "unit", "x", "y"] } },
  { name: "propose_location", description: "Stage embark, disembark, reserves, drop in, quick arrival or deploy reserves.", inputSchema: { type: "object", properties: { game_id: GAME, keep_pending: KEEP, unit: UNIT, action: { type: "string", enum: ["embark", "disembark", "reserves", "drop in", "quick arrival", "deploy reserves"] }, transport_id: { type: "string" }, x: { type: "number" }, y: { type: "number" }, disembark: { type: "number" }, enemy: { type: "number" }, edge: { type: "number" } }, required: ["game_id", "unit", "action"] } },
  { name: "propose_deployment", description: "Stage initial deployment (deploy/reserves/embark) for an undeployed unit.", inputSchema: { type: "object", properties: { game_id: GAME, keep_pending: KEEP, unit: UNIT, action: { type: "string", enum: ["deploy", "reserves", "embark"] }, x: { type: "number" }, y: { type: "number" }, rotation: { type: "number" }, models: { type: "array", items: { type: "object" } }, transport_id: { type: "string" } }, required: ["game_id", "unit", "action"] } },
  { name: "withdraw_proposal", description: "Take back your pending proposal(s) so the player no longer sees them: one by proposal_id, or all of yours in the game. A new proposal already replaces your earlier pending ones (unless keep_pending), so use this only to cancel without proposing again.", inputSchema: { type: "object", properties: { game_id: GAME, proposal_id: { type: "string" } }, required: ["game_id"] } },
  { name: "commit_move", description: "Resolve your pending proposal the way the player said in this conversation: approved=true commits it to the game, approved=false rejects it. Call it ONLY after the player explicitly says approve or reject for this proposal; never from silence or your own judgement. expected_revision is the game revision you last saw (based_on_revision from the proposal, or revision from get_events_since / get_turn_brief): if the game has moved on, or an approval is for a proposal made before the latest revision, nothing changes and the error says what to do. Resolving a proposal again the same way returns the earlier outcome (already_resolved); the other way is refused.", inputSchema: { type: "object", properties: { proposal_id: { type: "string" }, approved: { type: "boolean", description: "true: the player said approve; false: the player said reject" }, expected_revision: { type: "integer", description: "The game revision you believe is current" } }, required: ["proposal_id", "approved", "expected_revision"] } },
  { name: "create_game", description: "Create a new game on a verified map with undeployed units; it starts at deployment, with no Muster", inputSchema: { type: "object", properties: { name: { type: "string" }, map_id: { type: "string" }, units: { type: "array", items: { type: "object", required: ["id", "name", "side", "move", "models"] } }, setup: { type: "object" } }, required: ["name", "map_id", "units", "setup"] } },
  { name: "list_maps", description: "List verified battlefield layouts", inputSchema: { type: "object", properties: {} } },
  { name: "get_map", description: "Map geometry: terrain, objectives, deployment zones (inches from top-left)", inputSchema: { type: "object", properties: { map_id: { type: "string" } }, required: ["map_id"] } },
  { name: "get_mission_reference", description: "Edition 11 primary mission matrix and secondary index; optional dispositions filter", inputSchema: { type: "object", properties: { disposition: { type: "string", enum: DISPOSITIONS2 }, opponent_disposition: { type: "string", enum: DISPOSITIONS2 } } } },
  { name: "get_mission_matchup", description: "Both players' primary mission names from dispositions", inputSchema: { type: "object", properties: { disposition: { type: "string", enum: DISPOSITIONS2 }, opponent_disposition: { type: "string", enum: DISPOSITIONS2 } }, required: ["disposition", "opponent_disposition"] } },
  { name: "get_mission_rules", description: "Scoring and source for a named mission", inputSchema: { type: "object", properties: { name: { type: "string" }, type: { type: "string", enum: ["primary", "secondary"] } }, required: ["name", "type"] } },
  { name: "list_secondary_missions", description: "Secondary names and scoring availability", inputSchema: { type: "object", properties: { mode: { type: "string", enum: ["fixed", "tactical"] } } } },
  { name: "get_applicable_scoring", description: "Scoring conditions relevant now. With game_id, dispositions/round/turn/phase/secondaries are read from the game.", inputSchema: { type: "object", properties: { game_id: GAME, side: SIDE, disposition: { type: "string", enum: DISPOSITIONS2 }, opponent_disposition: { type: "string", enum: DISPOSITIONS2 }, active_secondaries: { type: "array", items: { type: "object", properties: { name: { type: "string" }, mode: { type: "string", enum: ["fixed", "tactical"] } } } }, battle_round: { type: "integer" }, active_turn: { type: "string", enum: ["self", "opponent"] }, phase: { type: "string" }, scope: { type: "string", enum: ["current_phase", "remaining_turn", "current_turn", "all_phases"] } } } }
];
var headers = { "Content-Type": "application/json", "MCP-Protocol-Version": "2025-03-26", "Access-Control-Allow-Origin": "*", "Access-Control-Allow-Headers": "authorization,content-type,mcp-protocol-version,accept", "Access-Control-Allow-Methods": "POST,GET,OPTIONS" };
var j = (v, status = 200) => new Response(JSON.stringify(v), { status, headers });
var sleep = (ms) => new Promise((r) => setTimeout(r, ms));
var CPU_LIMIT_MS = 2e3;
var PLAN_MARGIN_MS = 300;
var PLAN_MIN_MS = 200;
var PLAN_MAX_MS = 1e3;
var PLAN_CONTINUATIONS = 3;
var planToken = (t) => btoa(String.fromCharCode(...new TextEncoder().encode(JSON.stringify(t)))).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
var b64 = (bytes) => {
  let out = "";
  for (let i = 0; i < bytes.length; i += 32768) out += String.fromCharCode(...bytes.subarray(i, i + 32768));
  return btoa(out);
};
var unb64 = (text) => Uint8Array.from(atob(text), (c) => c.charCodeAt(0));
var pipe = async (bytes, stream) => new Uint8Array(await new Response(new Blob([bytes]).stream().pipeThrough(stream)).arrayBuffer());
var TYPED = { Float64Array, Int32Array, Uint8Array };
var gridToText = async (grid) => {
  const arrays = [], meta = {};
  const walk = (o, path) => {
    for (const [k, v] of Object.entries(o)) {
      if (ArrayBuffer.isView(v)) arrays.push([path + k, v]);
      else if (v && typeof v === "object") walk(v, path + k + ".");
      else if (!path) meta[k] = v;
    }
  };
  walk(grid, "");
  arrays.sort((a, b) => b[1].BYTES_PER_ELEMENT - a[1].BYTES_PER_ELEMENT);
  const bytes = new Uint8Array(arrays.reduce((t, [, v]) => t + v.byteLength, 0));
  let at2 = 0;
  meta.arrays = arrays.map(([name, v]) => {
    bytes.set(new Uint8Array(v.buffer, v.byteOffset, v.byteLength), at2);
    at2 += v.byteLength;
    return [name, v.constructor.name, v.length];
  });
  return JSON.stringify(meta) + "\n" + b64(await pipe(bytes, new CompressionStream("gzip")));
};
var gridFromText = async (text) => {
  const cut = text.indexOf("\n"), { arrays, ...grid } = JSON.parse(text.slice(0, cut));
  const bytes = await pipe(unb64(text.slice(cut + 1)), new DecompressionStream("gzip")), buf = bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength);
  let at2 = 0;
  for (const [name, type, n] of arrays) {
    const T2 = TYPED[type], v = new T2(buf, at2, n), keys = name.split(".");
    at2 += n * T2.BYTES_PER_ELEMENT;
    let o = grid;
    for (const k of keys.slice(0, -1)) o = o[k] ??= {};
    o[keys.at(-1)] = v;
  }
  return grid;
};
var readPlanToken = (token, tool, game) => {
  let t;
  try {
    t = JSON.parse(new TextDecoder().decode(Uint8Array.from(atob(String(token).replace(/-/g, "+").replace(/_/g, "/")), (c) => c.charCodeAt(0))));
  } catch {
    t = null;
  }
  if (!t || t.v !== 1 || t.tool !== tool || t.game !== game || !t.p) throw Error("This continue token is not from " + tool + " in this game");
  return t;
};
Deno.serve(async (req) => {
  if (req.method === "OPTIONS") return j({});
  if (req.method === "GET") return j({ name: "grim-dark-battles-mcp", status: "ready", version: "0.2.0" });
  if (req.method !== "POST") return j({ error: "Method not allowed" }, 405);
  const auth = req.headers.get("authorization") || "";
  if (!auth.startsWith("Bearer ")) return j({ error: "Bearer user access token required" }, 401);
  const started = performance.now();
  let waited = 0, waiting = 0, waitFrom = 0;
  const wait = async (p) => {
    if (waiting++ === 0) waitFrom = performance.now();
    try {
      return await p;
    } finally {
      if (--waiting === 0) waited += performance.now() - waitFrom;
    }
  };
  const cpuSoFar = () => performance.now() - started - waited - (waiting ? performance.now() - waitFrom : 0);
  const api = async (path, init = {}) => {
    const r = await wait(fetch(URL_BASE + "/rest/v1/" + path, { ...init, headers: { apikey: PUBLIC_KEY, authorization: auth, "content-type": "application/json", prefer: "return=representation", ...init.headers || {} } }));
    const raw = await wait(r.text());
    let data;
    try {
      data = JSON.parse(raw);
    } catch {
      data = raw;
    }
    if (!r.ok) throw Error("Database " + r.status + ": " + (typeof data === "object" ? data.message || JSON.stringify(data) : data));
    return data;
  };
  const msg = await req.json().catch(() => null);
  if (!msg || msg.jsonrpc !== "2.0") return j({ jsonrpc: "2.0", id: msg?.id ?? null, error: { code: -32600, message: "Invalid JSON-RPC" } }, 400);
  const reply = (r) => r && r.__payload !== void 0 ? finish(r.__payload) : j({ jsonrpc: "2.0", id: msg.id, result: r });
  const err = (e) => j({ jsonrpc: "2.0", id: msg.id, error: { code: -32e3, message: String(e instanceof Error ? e.message : e) } });
  if (msg.method?.startsWith("notifications/")) return new Response(null, { status: 202 });
  if (msg.method === "initialize") return reply({ protocolVersion: "2025-03-26", capabilities: { tools: { listChanged: false } }, serverInfo: { name: "grim-dark-battles", version: "0.2.0" }, instructions: INSTRUCTIONS });
  if (msg.method === "ping") return reply({});
  if (msg.method === "tools/list") return reply({ tools });
  if (msg.method !== "tools/call") return err("Unsupported method");
  const name = msg.params?.name, a = msg.params?.arguments || {};
  const result = (v) => ({ __payload: v });
  let ctxGame = null;
  const mapCache = /* @__PURE__ */ new Map();
  const getMap = async (mapId) => {
    if (!mapId) return null;
    if (mapCache.has(mapId)) return mapCache.get(mapId);
    const key = encodeURIComponent(mapId);
    const maps = await api("battlefield_maps?id=eq." + key + "&select=*");
    if (maps.length !== 1) throw Error("Map not found");
    const traced = await api("battlefield_map_features?map_id=eq." + key + "&select=feature_id,feature_type,geometry&limit=2000");
    let features = traced;
    try {
      const [catalogue, placements] = await Promise.all([api("terrain_catalogue?select=*"), api("battlefield_map_placements?map_id=eq." + key + "&select=*&limit=2000")]);
      features = placeTerrain(catalogue, placements, traced);
    } catch (e) {
      console.warn("terrain placements unavailable for " + mapId + "; using traced terrain:", e.message);
      features = traced;
    }
    const m = { map: maps[0], features, terrain_ids: terrainLabels(features).map((t) => ({ ...t, x: Math.round(t.x * 10) / 10, y: Math.round(t.y * 10) / 10 })) };
    mapCache.set(mapId, m);
    return m;
  };
  const loadGame = async (id) => {
    if (!id) throw Error("game_id required");
    const rows = await api("tabletop_games?id=eq." + encodeURIComponent(id) + "&select=id,name,revision,state");
    if (rows.length !== 1) throw Error("Game not found or access denied");
    const g = rows[0];
    checkState(g.state);
    upgradeState(g.state);
    ctxGame = g;
    if (g.state.units.length) {
      const sheets = correctSheets(await allSheets(), g.state.datasheetFixes);
      useDatasheets(sheets);
      for (const u of g.state.units) applyDatasheet(u, matchDatasheet(u, sheets));
      for (const u of g.state.units) if (isOnTable(u) && u.models?.length === 1) recentreUnit(u);
    }
    return g;
  };
  const loadNotes = async (gid) => api("tabletop_agent_notes?game_id=eq." + encodeURIComponent(gid) + "&select=id,side,text,phases,tools,units,turns,updated_at&order=created_at.asc").catch(() => []);
  let briefWarnings = [];
  let proposedState = null;
  const finish = async (v) => {
    let readme = [];
    try {
      const gid = a.game_id || v?.game_id;
      let state2 = proposedState || ctxGame?.state || null;
      if (!state2 && gid) {
        const rows = await api("tabletop_games?id=eq." + encodeURIComponent(gid) + "&select=state");
        if (rows[0]?.state) state2 = upgradeState(rows[0].state);
      }
      const notes = gid ? name === "agent_notes" ? v.notes || [] : await loadNotes(gid) : [];
      const find = (ref) => ctxGame && ref != null ? ctxGame.state.units.find((u) => String(u.id) === String(ref) || u.name === ref) : null;
      const refs = [a.unit, a.attacker, a.target, a.unit_id, ...Array.isArray(a.changes) ? a.changes.map((c) => c.unit) : []].filter((x) => x != null);
      const touched = refs.map(find).filter(Boolean);
      const side = a.side || (a.attacker != null ? find(a.attacker)?.side : null) || touched[0]?.side || notes.find((n) => n.side)?.side || null;
      let cpOffers = [];
      if (state2 && side && ["get_turn_brief", "propose_changes"].includes(name)) cpOffers = (await cpOffersFor(state2, side).catch(() => [])).filter((o) => !o.auto);
      readme = buildReadme({ tool: name, state: state2, side, notes, cpOffers, warnings: name === "get_turn_brief" ? briefWarnings : [], units: [...touched.map((u) => u.name), ...refs.filter((r) => typeof r === "string")] });
    } catch {
    }
    const body = Array.isArray(v) ? { items: v, readme } : v && typeof v === "object" ? { ...v, readme } : { value: v, readme };
    return j({ jsonrpc: "2.0", id: msg.id, result: { content: [{ type: "text", text: JSON.stringify(body) }] } });
  };
  let sheetRows = null;
  const allSheets = async () => sheetRows ??= await api("datasheets?edition=eq.11&select=faction,slug,name,base,profiles,ranged,melee,keywords,faction_keywords&limit=1000").catch(() => []);
  const RULES_FREE = /* @__PURE__ */ new Set(["list_games", "list_maps", "get_map", "create_game", "send_message", "agent_notes", "withdraw_proposal", "list_secondary_missions"]);
  const EMPTY_DOC = { rules: { factions: {}, detachments: {}, core: [] }, abilities: { units: {} } };
  const docs = /* @__PURE__ */ new Map();
  const contentDoc = async (key) => {
    if (!docs.has(key)) {
      let rows;
      try {
        rows = await api("content_documents?key=eq." + key + "&select=body&limit=1");
      } catch {
        throw Error("Rules didn't load; try again");
      }
      docs.set(key, rows?.[0]?.body || EMPTY_DOC[key]);
    }
    return docs.get(key);
  };
  let stratRows = null;
  const allStrats = async () => stratRows ??= await api("stratagems?edition=eq.11&select=faction,detachment,name,cp,phases,turn,target_any,target_none,tags,when_text,target_text,summary&limit=2000").catch(() => []);
  const unitOf = (state2, ref) => {
    const u = findUnit(state2, ref);
    if (!u) throw Error("Unit not found: " + ref);
    return u;
  };
  const sheetCache = /* @__PURE__ */ new Map();
  const datasheetFor = async (u) => {
    const key = u.datasheet || String(u.name || "").replace(/\s*(\d+|×\s*\d+|x\s*\d+|—.*)$/i, "").trim();
    const fixed = (d) => d ? correctSheets([d], ctxGame?.state?.datasheetFixes)[0] : d;
    if (sheetCache.has(key)) return fixed(sheetCache.get(key));
    let rows = await api("datasheets?edition=eq.11&slug=eq." + encodeURIComponent(key) + "&limit=1").catch(() => []);
    if (!rows.length) rows = await api("datasheets?edition=eq.11&name=ilike." + encodeURIComponent(key) + "&limit=1").catch(() => []);
    if (!rows.length) rows = await api("datasheets?edition=eq.11&name=ilike." + encodeURIComponent("*" + key.split(" ").slice(0, 2).join(" ") + "*") + "&limit=1").catch(() => []);
    const ds = rows[0] || null;
    sheetCache.set(key, ds);
    return fixed(ds);
  };
  const rulesForUnit2 = async (state2, u) => {
    const group = (() => {
      try {
        return attachedGroup(state2, u);
      } catch {
        return [u];
      }
    })();
    const sheets = (await Promise.all(group.map((x) => datasheetFor(x)))).filter(Boolean);
    const faction = sheets[0] ? stratFaction(sheets[0]) : sideFaction(state2, u.side);
    const detachment = playerSetup(state2, u.side).detachment || null;
    return rulesForUnit({ rules: await contentDoc("rules"), strats: [], abilities: (await contentDoc("abilities")).units || {} }, sheets, { detachment, faction });
  };
  const cpLibs = /* @__PURE__ */ new Map();
  const cpLibFor = (state2, side) => {
    if (!cpLibs.has(side)) cpLibs.set(side, (async () => {
      const units = state2.units.filter((u) => u.side === side);
      const sheets = new Map(await Promise.all(units.map(async (u) => [u.id, [await datasheetFor(u)].filter(Boolean)])));
      return { lib: { rules: await contentDoc("rules"), abilities: (await contentDoc("abilities")).units || {} }, sheetsOf: (u) => sheets.get(u.id) || [] };
    })());
    return cpLibs.get(side);
  };
  const cpOffersFor = async (state2, side) => {
    if (state2?.turn?.phase !== "command") return [];
    const { lib, sheetsOf } = await cpLibFor(state2, side);
    return commandCpOffers(state2, side, lib, sheetsOf);
  };
  const withCommandCp = async (state2, changes, opts) => {
    const out = [...changes];
    if (!out.some((c) => isPhaseAdvance(c))) return out;
    const probe = structuredClone(state2);
    let done = 0;
    for (let i = 0; i < out.length; i++) {
      if (!isPhaseAdvance(out[i])) continue;
      await applyChanges(probe, out.slice(done, i + 1), opts);
      done = i + 1;
      if (probe.turn?.phase !== "command") continue;
      const extra = [];
      for (const side of SIDES) for (const o of await cpOffersFor(probe, side)) if (o.auto) extra.push({ op: "cp", side, delta: o.cp, reason: o.rule.name, source: "rule", rule: o.rule.name, key: o.key });
      if (extra.length) {
        await applyChanges(probe, extra, opts);
        out.splice(i + 1, 0, ...extra);
        i += extra.length;
        done = i + 1;
      }
    }
    return out;
  };
  const compactSheet = (d) => d && {
    name: d.name,
    faction: d.faction,
    base: d.base,
    source: d.source_url,
    profiles: d.profiles,
    ranged: d.ranged,
    melee: d.melee,
    abilities: (d.abilities || []).map((x) => x.summary ? x.name + ": " + x.summary : x.name),
    keywords: d.keywords,
    leader_of: d.leader_of?.length ? d.leader_of : void 0,
    points: d.points
  };
  const parseRange = (r) => {
    const n = parseFloat(String(r ?? "").replace(/[^0-9.]/g, ""));
    return Number.isFinite(n) ? n : null;
  };
  const terrainFor = async (state2) => {
    const m = state2.map_id ? await getMap(state2.map_id) : null;
    return { m, ctx: terrainContext(m?.features || [], state2.obstacles) };
  };
  const withdraw = async (gameId, id) => api("tabletop_proposals?game_id=eq." + encodeURIComponent(gameId) + "&status=eq.pending" + (id ? "&id=eq." + encodeURIComponent(id) : "") + "&select=id", { method: "PATCH", body: JSON.stringify({ status: "withdrawn" }) }).catch(() => []);
  const notInMuster = (game) => {
    if (musterActive(game.state)) throw Error("Muster happens at the table: the players pick armies and the map in the app before deployment");
    return game;
  };
  const propose = async (game, next, note) => {
    notInMuster(game);
    if (!a.keep_pending) await withdraw(game.id);
    let rows;
    try {
      const { m, ctx } = await terrainFor(next);
      rows = await tableWarnings(next, m, ctx);
    } catch (e) {
      console.warn("warnings", e);
    }
    recordSave(game.state, next, { by: "ai", note: String(note || "AI proposal").split(" \xB7 \u26A0")[0], warnings: rows });
    proposedState = next;
    const p = await api("tabletop_proposals", { method: "POST", body: JSON.stringify({ game_id: game.id, based_on_revision: game.revision, proposed_state: next, note: String(note || "AI proposal").slice(0, 500) }) });
    return p[0];
  };
  let secondaryCards = null;
  const secondaryCatalog = async () => secondaryCards ??= await api("mission_secondary_catalog?edition=eq.11&select=mission_name,fixed_available");
  const tidiedNote = (t) => t.length ? " \xB7 tidied " + t.map((x) => x.unit + " (" + x.nudged + " nudged)").join(", ") : "";
  const opOf = (c) => c?.type ?? c?.op;
  const serverD6 = (key) => {
    let h = 2166136261;
    for (let i = 0; i < key.length; i++) {
      h ^= key.charCodeAt(i);
      h = Math.imul(h, 16777619);
    }
    return 1 + (h >>> 0) % 6;
  };
  const resolveRolls = async (state2, input, seed) => {
    const seen = /* @__PURE__ */ new Map(), advanced = /* @__PURE__ */ new Set();
    const out = [];
    for (const [i, c0] of input.entries()) {
      const op = opOf(c0);
      if (op !== "advance" && op !== "advance_reroll") {
        out.push(c0);
        continue;
      }
      const where = "#" + (i + 1) + " " + op + (c0?.unit != null ? " " + c0.unit : "") + ": ";
      const u = findUnit(state2, c0?.unit);
      const uid = String(u?.id ?? c0?.unit);
      const die = (kind) => {
        const n = seen.get(uid + kind) ?? 0;
        seen.set(uid + kind, n + 1);
        return serverD6([seed, uid, kind, n].join("|"));
      };
      const via = async (given) => {
        const own = u ? advanceRerollRules(await rulesForUnit2(state2, u)).map((r) => String(r.name)) : [];
        const names = [...new Set(own)], unitName = u?.name ?? String(c0?.unit);
        if (given != null && given !== "") {
          if (String(given) === "stratagem" || names.includes(String(given))) return String(given);
          throw Error(where + String(given) + " is not a rule of " + unitName + " that re-rolls Advance rolls" + (names.length ? " (its rules: " + names.join(", ") + ")" : "") + "; use via: stratagem (1 CP)");
        }
        if (names.length === 1) return names[0];
        if (!names.length) throw Error(where + unitName + " has no rule that re-rolls Advance rolls; use via: stratagem (1 CP)");
        throw Error(where + unitName + " has several rules that re-roll Advance rolls: name one in via (" + names.join(", ") + "), or stratagem (1 CP)");
      };
      const { rolledBy: _ignored, ...c } = c0;
      if (c.roll == null) {
        c.roll = die(op);
        c.rolledBy = "server";
      } else c.rolledBy = "ai";
      if (op === "advance_reroll") {
        c.via = await via(c.via);
        out.push(c);
        continue;
      }
      if (u && hasEffect(u, "Advanced")) throw Error(where + u.name + " has already advanced this turn; use advance_reroll (once) to re-roll");
      if (advanced.has(uid)) throw Error(where + "a unit advances once in a proposal");
      advanced.add(uid);
      const { reroll, via: rv, ...adv } = c;
      out.push(adv);
      if (reroll === true) out.push({ op: "advance_reroll", unit: c.unit, roll: die("advance_reroll"), rolledBy: "server", via: await via(rv) });
    }
    return out;
  };
  const applyChanges = async (state2, input, opts = {}) => {
    const { m, ctx } = await terrainFor(state2);
    for (const [i, c] of input.entries()) {
      const t = opOf(c);
      if (!AGENT_ACTIONS.includes(t)) throw Error("#" + (i + 1) + " " + t + (c?.unit != null ? " " + c.unit : "") + ": unknown op");
    }
    const changes = input;
    const needsCatalog = changes.some((c) => opOf(c) === "secondary");
    const TIDIED = ["move", "pile_in", "consolidate", "location"];
    const moving = /* @__PURE__ */ new Set();
    for (const c of changes) if ((TIDIED.includes(opOf(c)) || opOf(c) === "fix_unit") && c.unit != null) {
      const u = findUnit(state2, c.unit);
      if (u) for (const v of unitMembers(state2, u)) moving.add(v.id);
    }
    const ruleMap = /* @__PURE__ */ new Map();
    for (const id of moving) ruleMap.set(id, await rulesForUnit2(state2, findUnit(state2, id)));
    const world = { map: m, terrain: ctx, secondaries: needsCatalog ? await secondaryCatalog() : void 0, rules: (u) => ruleMap.get(u.id) ?? [] };
    let next = startJournal(state2), warnings = [];
    const applied = [], tidied = [];
    const zoneOf = (u) => {
      const role = sideRole(next.setup, u.side);
      return role && m?.features ? deploymentZone(m.features, role) : null;
    };
    const applyFrom = (at2, list) => {
      try {
        return applyAll(next, list, world, { by: "ai", ...opts });
      } catch (e) {
        const msg2 = String(e?.message ?? e);
        throw Error(msg2.replace(/^#(\d+) /, (_, n) => "#" + (Number(n) + at2) + " "));
      }
    };
    for (let i = 0; i < changes.length; ) {
      let j2 = i;
      while (j2 < changes.length && opOf(changes[j2]) !== "phase") j2++;
      const seg = changes.slice(i, j2);
      const r = applyFrom(i, seg);
      next = r.state;
      warnings.push(...r.warnings);
      applied.push(...r.applied);
      const last = /* @__PURE__ */ new Map();
      for (const c of seg) {
        if (!TIDIED.includes(opOf(c)) || c.unit == null) continue;
        const u = findUnit(next, c.unit);
        if (!u || u.locationState !== "deployed") continue;
        const root = unitMembers(next, u)[0];
        last.delete(String(root.id));
        last.set(String(root.id), { c, root });
      }
      for (const { c, root } of last.values()) {
        if (c.tidy === false) continue;
        const members = unitMembers(next, root);
        if (members.some((v) => {
          const al = allowance(v);
          return al != null && Number(v.moveCost) > al + 1e-6;
        })) continue;
        const keep = new Set(members.flatMap((v) => (v.models || []).map((mm, k) => v.id + ":" + (mm?.mid ?? k + 1))));
        const t = tidyUnit(next, root.id, ctx, { rulesOf: (v) => ruleMap.get(v.id) ?? [], zoneOf, keep });
        if (!t) continue;
        let f;
        try {
          f = applyAll(next, [{ type: "fix_unit", unit: root.id, positions: t.positions }], world, { by: "ai" });
        } catch (e) {
          warnings.push(members.map((v) => v.name).join(" + ") + ": not tidied (" + String(e?.message ?? e) + "); positions as given");
          continue;
        }
        next = f.state;
        tidied.push({ unit: members.map((v) => v.name).join(" + "), nudged: t.nudged });
        const named = (n) => next.units.filter((v) => v.name === n && isOnTable(v)).length === 1;
        const names = members.map((v) => String(v.name)).filter(named);
        warnings = warnings.filter((w) => !names.some((n) => w.startsWith(n + " overlaps ") || w.startsWith(n + " coherency") || w.endsWith(" overlaps " + n)));
      }
      if (j2 < changes.length) {
        const r2 = applyFrom(j2, [changes[j2]]);
        next = r2.state;
        warnings.push(...r2.warnings);
        applied.push(...r2.applied);
      }
      i = j2 + 1;
    }
    for (const k of Object.keys(state2)) delete state2[k];
    Object.assign(state2, next);
    return { warnings, applied, tidied };
  };
  const warningsFor = async (s, m, ctx) => {
    try {
      return await tableWarnings(s, m, ctx);
    } catch (e) {
      console.warn("warnings", e);
      return [];
    }
  };
  const tableWarnings = async (s, m, ctx) => {
    const zoneOf = (u) => {
      const role = sideRole(s.setup, u.side);
      return role && m?.features ? deploymentZone(m.features, role) : null;
    };
    const ruleMap = /* @__PURE__ */ new Map(), failed = /* @__PURE__ */ new Set();
    if (m) await Promise.all(s.units.filter((u) => u.locationState !== "destroyed" && awayFromStart(u)).map(async (u) => {
      try {
        ruleMap.set(u.id, await rulesForUnit2(s, u));
      } catch {
        failed.add(u.id);
      }
    }));
    const rows = unitWarnings(s, { ctx: m ? ctx : null, rulesOf: (u) => ruleMap.get(u.id) ?? [], zoneOf });
    return rows.filter((r) => r.kind !== "move" || !r.units.some((id) => failed.has(id)));
  };
  const brief = async (game, side) => {
    const s = game.state, { m, ctx } = await terrainFor(s);
    const warnings = briefWarnings = await warningsFor(s, m, ctx);
    const objectives = objectivesFromFeatures(m?.features || []);
    const oc = objectives.length ? objectiveControl(s, objectives) : null;
    const pending = await api("tabletop_proposals?game_id=eq." + game.id + "&status=eq.pending&select=id,note,based_on_revision&order=created_at.asc").catch(() => []);
    const me = side || s.turn.active;
    const army = (sd) => s.units.filter((u) => u.side === sd && u.locationState !== "destroyed" && unitMembers(s, u)[0]?.id === u.id).map((u) => {
      const sum = unitSummary(u), rest = unitMembers(s, u).filter((v) => v.id !== u.id);
      if (rest.length) {
        sum.unit = [u, ...rest].map((v) => v.name).join(" + ");
        sum.attached = rest.map((v) => unitSummary(v));
      }
      return sum;
    });
    const withAdvanceRerolls = async (list) => {
      if (s.turn?.phase !== "movement" || s.turn?.active !== me) return list;
      await Promise.all(list.map(async (sum) => {
        try {
          const names = advanceRerollRules(await rulesForUnit2(s, findUnit(s, sum.id))).map((r) => r.name);
          if (names.length) sum.advance_rerolls = [...new Set(names)];
        } catch {
        }
      }));
      return list;
    };
    return {
      game: game.name,
      revision: game.revision,
      map: s.map_id || null,
      setup: s.setup,
      turn: { ...s.turn, yourTurn: s.turn.active === me },
      you: me,
      armies: Object.fromEntries(SIDES.map((x) => [x, sideName(s, x)])),
      muster: (() => {
        if (!musterActive(s)) return void 0;
        const m2 = musterStatus(s, []);
        return { armies: m2.armies, map: m2.map, ready: m2.ready };
      })(),
      deployment: (() => {
        const d = deploymentStatus(s);
        if (!d.active) return void 0;
        const nm = (id) => s.units.find((u) => u.id === id)?.name;
        return { attacker: d.attacker, defender: d.defender, next: d.next, yourTurnToPlace: d.next === me, done: d.done, placements: d.placed, remaining: Object.fromEntries(SIDES.map((x) => [x, d.remaining[x].map(nm)])), inReserves: Object.fromEntries(SIDES.map((x) => [x, d.reserves[x].map(nm)])) };
      })(),
      score: Object.fromEntries(SIDES.map((x) => [x, { vp: vpTotal(s.score[x]), primary: s.score[x].primary, secondary: s.score[x].secondary, cp: s.score[x].cp, secondaries: s.score[x].secondaries }])),
      cp: await (async () => {
        const numbers = Object.fromEntries(SIDES.map((x) => {
          const c = cpStatus(s, x);
          return [x, { cp: c.cp, gained: c.gained, cap: c.cap, held: c.held, room: c.room }];
        }));
        try {
          const { lib, sheetsOf } = await cpLibFor(s, me);
          const offers = await cpOffersFor(s, me);
          return {
            ...numbers,
            offers: offers.map((o) => ({ rule: o.rule.name, source: o.rule.source, cp: o.cp, key: o.key, auto: o.auto, reason: o.reason, ...o.when ? { when: o.when } : {} })),
            // Rules that change stratagem costs, this army's and the opponent's (marked): reminders, nothing is enforced.
            costReminders: (await Promise.all(SIDES.map(async (x) => {
              const l = x === me ? { lib, sheetsOf } : await cpLibFor(s, x);
              return sideCpRules(s, x, l.lib, l.sheetsOf).map((r) => ({ r, c: cpCostRule(r) })).filter((y) => y.c).map((y) => ({ rule: y.r.name, source: y.r.source, text: y.c.text, ...x === me ? {} : { side: x, opponent: true } }));
            }))).flat()
          };
        } catch {
          return { ...numbers, offers: [], costReminders: [] };
        }
      })(),
      warnings,
      prompts: phasePrompts(s),
      yours: await withAdvanceRerolls(army(me)),
      enemy: army(other(me)),
      destroyed: s.units.filter((u) => u.locationState === "destroyed").map((u) => u.side + ":" + u.name),
      objectives: oc?.objectives.map((o) => ({ id: o.id, kind: o.kind, x: o.x, y: o.y, controller: o.controller, oc: o.oc })),
      threats: threatMap(s, me, 2),
      pendingProposals: pending.map((p) => ({ id: p.id, note: p.note, stale: Number(p.based_on_revision) !== Number(game.revision) })),
      recent: (s.log || []).slice(-8).map((l) => [l.kind, l.name || "", l.label || l.amount || l.delta || ""].filter((x) => x !== "").join(" "))
    };
  };
  try {
    if (name === "get_turn_brief") {
      try {
        setVocabulary((await contentDoc("rules")).vocabulary);
      } catch {
      }
    } else if (!RULES_FREE.has(name)) setVocabulary((await contentDoc("rules")).vocabulary);
    if (a.side != null && !SIDES.includes(a.side)) throw Error("side must be " + SIDES.join(" or ") + ", not " + a.side);
    for (const c of Array.isArray(a.changes) ? a.changes : []) if (c && c.side != null && !SIDES.includes(c.side)) throw Error("side must be " + SIDES.join(" or ") + ", not " + c.side);
    switch (name) {
      case "list_games":
        return reply(result(await api("tabletop_games?select=id,name,revision,turn_number,active_side,phase,updated_at&order=updated_at.desc&limit=100")));
      case "get_turn_brief":
        return reply(result(await brief(await loadGame(a.game_id), a.side)));
      case "get_events_since": {
        const since = Math.floor(Number(a.since_revision) || 0), deadline = Date.now() + Math.min(25, Math.max(0, Number(a.wait_seconds) || 0)) * 1e3;
        const gid = encodeURIComponent(String(a.game_id));
        let events = [], messages = [], resolved = [], head;
        const sinceRow = await api("tabletop_events?game_id=eq." + gid + "&revision=eq." + since + "&select=created_at,log_seq,turn").then((r) => r[0]).catch(() => null);
        const since_ts = sinceRow?.created_at;
        while (true) {
          head = (await api("tabletop_games?id=eq." + gid + "&select=revision,updated_at"))[0];
          if (!head) throw Error("Game not found or access denied");
          const msgQ = "tabletop_messages?game_id=eq." + gid + "&select=id,author,side,body,created_at&order=id.asc&limit=30" + (since_ts ? "&created_at=gt." + encodeURIComponent(since_ts) : "");
          messages = await api(msgQ).catch(() => []);
          if (Number(head.revision) > since || messages.some((x) => x.author !== "ai") || Date.now() >= deadline) break;
          await sleep(2e3);
        }
        if (Number(head.revision) > since) {
          const rows = await api("tabletop_events?game_id=eq." + gid + "&revision=gt." + since + "&select=revision,action,created_at,change,prior_state,next_state,log_seq,turn,setup&order=revision.asc&limit=20");
          const now = rows.some((r) => !r.next_state) ? (await api("tabletop_games?id=eq." + gid + "&select=state"))[0]?.state : null;
          let seq = Number(sinceRow?.log_seq) || 0, turn = sinceRow?.turn ?? null;
          const phaseOnly = (r) => describeChanges({ turn: turn || {} }, { turn: r.turn ?? {}, setup: r.setup });
          const took = (r) => r.action === "undo" ? "The player took back the last change (undo); the changes below reverse it, and log lines marked restored are entries put back as they were." : r.action === "redo" ? "The player re-applied a change they had undone (redo)." : void 0;
          events = rows.map((r) => {
            let entries, changes, names;
            if (r.prior_state && r.next_state && !musterActive(r.prior_state)) {
              entries = revisionEntries(r.prior_state, r.next_state);
              changes = describeChanges(r.prior_state, r.next_state);
              names = r.next_state;
            } else if (r.next_state) {
              entries = (r.next_state.log || []).filter((e) => !(Number(e.seq) <= seq));
              changes = phaseOnly(r);
              names = r.next_state;
            } else {
              entries = changeEntries(r.change, seq);
              changes = Array.isArray(r.change?.e) ? r.change.e : phaseOnly(r);
              names = now;
            }
            seq = Number(r.log_seq) || seq;
            turn = r.turn;
            return { revision: r.revision, action: r.action, at: r.created_at, note: took(r), log: entries.slice(-20).map((e) => (r.action === "undo" ? "restored: " : "") + entryText(e, names)), changes: changes.slice(0, 40) };
          });
          resolved = await api("tabletop_proposals?game_id=eq." + gid + "&status=neq.pending&based_on_revision=gte." + since + "&select=id,status,note,resolved_via&order=created_at.desc&limit=10").catch(() => []);
        }
        return reply(result({ revision: Number(head.revision), changed: Number(head.revision) > since, events, proposals: resolved, messages: messages.map((x) => ({ from: x.author + (x.side ? ":" + x.side : ""), text: x.body, at: x.created_at })) }));
      }
      case "propose_changes": {
        const game = notInMuster(await loadGame(a.game_id));
        if (!Array.isArray(a.changes) || !a.changes.length) throw Error("changes required");
        const next = structuredClone(game.state);
        const opts = { allow_overrun: !!a.allow_overrun };
        const changes = await resolveRolls(game.state, a.changes, game.id + "|" + game.revision);
        const r = await applyChanges(next, await withCommandCp(game.state, changes, opts), opts);
        const rolled2 = (x) => x.roll != null && x.rolledBy ? ": " + x.roll + (x.rolledBy === "server" ? " (server roll)" : " (AI's dice)") : "";
        const note = (a.note ? a.note + " \xB7 " : "") + r.applied.map((x) => x.op + (x.unit ? " " + x.unit : "") + rolled2(x)).join(", ") + tidiedNote(r.tidied) + (r.warnings.length ? " \xB7 \u26A0 " + r.warnings.join("; ") : "");
        const p = await propose(game, next, note);
        return reply(result({ proposal_id: p.id, status: "pending", based_on_revision: game.revision, applied: r.applied, tidied: r.tidied, warnings: r.warnings, next: "The player approves or rejects in the app, or tells you (then commit_move with expected_revision=" + game.revision + "). Otherwise call get_events_since(since_revision=" + game.revision + ", wait_seconds=25)." }));
      }
      case "withdraw_proposal": {
        if (!a.game_id) throw Error("game_id required");
        const rows = await withdraw(String(a.game_id), a.proposal_id ? String(a.proposal_id) : void 0);
        return reply(result({ withdrawn: (rows || []).map((r) => r.id) }));
      }
      case "propose_move":
      case "propose_location":
      case "propose_deployment": {
        const game = notInMuster(await loadGame(a.game_id));
        const change = name === "propose_move" ? { op: "move", unit: a.unit, x: a.x, y: a.y, rotation: a.rotation, route: a.route, model_routes: a.model_routes, tidy: a.tidy } : { op: name === "propose_location" ? "location" : "deploy", ...a };
        const next = structuredClone(game.state);
        const r = await applyChanges(next, [change], { allow_overrun: false });
        if (name === "propose_deployment") {
          const d = deploymentStatus(game.state), u = unitOf(game.state, a.unit);
          if (d.active && d.next && u && u.side !== d.next) r.warnings.push("Not " + sideName(game.state, u.side) + "'s turn to place: " + sideName(game.state, d.next) + " places next");
        }
        const p = await propose(game, next, (a.note || name.replace("propose_", "")) + tidiedNote(r.tidied) + (r.warnings.length ? " \xB7 \u26A0 " + r.warnings.join("; ") : ""));
        return reply(result({ proposal_id: p.id, status: "pending", based_on_revision: game.revision, applied: r.applied, tidied: r.tidied, warning: r.warnings.join("; ") || void 0 }));
      }
      case "plan_move":
      case "plan_arrival": {
        const t = a.continue != null ? readPlanToken(a.continue, name, a.game_id) : null;
        const args = t ? { ...t.args, game_id: a.game_id } : a;
        if (!t && (args.unit == null || (name === "plan_move" ? args.toward == null : args.method == null))) throw Error(name === "plan_move" ? "plan_move needs unit and toward, or continue" : "plan_arrival needs unit and method, or continue");
        const g = await loadGame(args.game_id);
        if (t && g.revision !== t.rev) throw Error("The game has changed since this plan began: plan again without continue");
        const s = g.state, u = unitOf(s, args.unit), { m, ctx } = await terrainFor(s);
        const idOf = (r) => unitOf(s, r).id;
        const target = (t2) => t2 == null || typeof t2 === "object" ? t2 : idOf(t2);
        const conditions = {};
        if (args.hide_from != null) conditions.hide_from = args.hide_from === "enemies" ? "enemies" : (Array.isArray(args.hide_from) ? args.hide_from : [args.hide_from]).map(idOf);
        if (args.must_see != null) conditions.must_see = { ...args.must_see, unit: idOf(args.must_see.unit) };
        if (args.on_objective === true || args.on_objective === false) conditions.on_objective = args.on_objective;
        if (args.cover_from != null) conditions.cover_from = idOf(args.cover_from);
        const group = attachedGroup(s, u);
        const ruleMap = /* @__PURE__ */ new Map();
        for (const v of group) ruleMap.set(String(v.id), await rulesForUnit2(s, v));
        let resume = t ? t.p : null;
        if (t?.grids) {
          const rows = await api("tabletop_plan_grids?plan_id=eq." + encodeURIComponent(t.plan) + "&select=idx,data&order=idx");
          if (rows.length !== t.grids) throw Error("This plan's saved grids are gone (kept for an hour): plan again without continue");
          resume = { ...resume, grids: await Promise.all(rows.map((r) => gridFromText(r.data))) };
        }
        const most = globalThis.__PLAN_MAX_MS ?? PLAN_MAX_MS;
        const before = cpuSoFar(), budgetMs = Math.round(Math.min(most, Math.max(Math.min(PLAN_MIN_MS, most), CPU_LIMIT_MS - PLAN_MARGIN_MS - before)));
        const opts = { features: m?.features || [], rulesOf: (v) => ruleMap.get(String(v.id)) ?? [], conditions, budgetMs };
        const plan = name === "plan_move" ? planMove(s, u.id, target(args.toward), ctx, { ...opts, advanceRoll: args.advance_roll ?? null, resume }) : planArrival(s, u.id, args.method, ctx, { ...opts, resume, near: target(args.near), sees: args.sees == null ? null : idOf(args.sees) });
        console.log(`${name}: ${Math.round(before)} ms CPU before planning, ${budgetMs} ms to plan, ${Math.round(cpuSoFar())} ms after`);
        const asOp = (list) => list.map(({ type, ...c }) => ({ op: type, ...c }));
        if (plan.placement?.moves) plan.placement.moves = asOp(plan.placement.moves);
        if (plan.placement?.changes) plan.placement.changes = asOp(plan.placement.changes);
        const n = t?.n ?? 0, more = plan.progress && n < PLAN_CONTINUATIONS, planId = t?.plan ?? crypto.randomUUID();
        const made = more && plan.progress.grids || [], kept = more ? plan.progress.gridsFrom ?? 0 : 0;
        if (made.length && t?.grids > kept) await api("tabletop_plan_grids?plan_id=eq." + encodeURIComponent(planId) + "&idx=gte." + kept, { method: "DELETE", headers: { prefer: "return=minimal" } });
        if (made.length) await api("tabletop_plan_grids", { method: "POST", headers: { prefer: "return=minimal" }, body: JSON.stringify(await Promise.all(made.map(async (gr, k) => ({ plan_id: planId, idx: kept + k, data: await gridToText(gr) })))) });
        if (!more && t?.plan) await api("tabletop_plan_grids?plan_id=eq." + encodeURIComponent(t.plan), { method: "DELETE", headers: { prefer: "return=minimal" } }).catch((e) => console.warn("plan grids not deleted (they expire):", e.message));
        if (made.length) await api("tabletop_plan_grids?created_at=lt." + encodeURIComponent(new Date(Date.now() - 36e5).toISOString()), { method: "DELETE", headers: { prefer: "return=minimal" } }).catch((e) => console.warn("plan grids not deleted (they expire):", e.message));
        if (more) {
          const { game_id: _g, continue: _c, ...rest } = args, { grids: _gr, gridsFrom: _f, ...p } = plan.progress;
          plan.continue = planToken({ v: 1, tool: name, game: args.game_id, rev: g.revision, args: rest, n: n + 1, p, plan: planId, grids: made.length ? kept + made.length : t?.grids ?? 0 });
        }
        delete plan.progress;
        return reply(result({ unit: u.name, ...plan }));
      }
      case "measure": {
        const g = await loadGame(a.game_id), f = unitOf(g.state, a.from), t = unitOf(g.state, a.to);
        if (!isOnTable(f) || !isOnTable(t)) throw Error("Both units must be on the table");
        const r = modelsInRange(f, t, a.range);
        return reply(result({ from: f.name, to: t.name, distance: round2(unitDistance(f, t)), range: a.range ?? null, modelsInRange: r.count, models: r.total <= 12 ? r.models.map((x) => x.distance) : void 0 }));
      }
      case "check_visibility": {
        const g = await loadGame(a.game_id), { ctx } = await terrainFor(g.state);
        const atk = unitOf(g.state, a.attacker), ds = await datasheetFor(atk);
        const weapons = equippedProfiles(ds, atk, "ranged").map((w) => ({ name: w.name, range: parseRange(w.range) })).filter((w) => w.range);
        const v = unitVisibility(ctx, atk, unitOf(g.state, a.target), { range: a.range, weapons });
        v.models = v.models.map((m) => ({ model: m.model, sees: m.sees, distance: m.distance, cover: m.cover || void 0 }));
        return reply(result(v));
      }
      case "find_targets": {
        const g = await loadGame(a.game_id), u = unitOf(g.state, a.unit), { ctx } = await terrainFor(g.state);
        if (!isOnTable(u)) throw Error("Unit is not on the table");
        const ds = await datasheetFor(u);
        const weapons = equippedProfiles(ds, u, "ranged").map((w) => ({ name: w.name, range: parseRange(w.range) })).filter((w) => w.range);
        const enemies = g.state.units.filter((v) => v.side !== u.side && isOnTable(v));
        const out = enemies.map((v) => {
          const d = unitDistance(u, v);
          if (a.max_distance && d > a.max_distance) return null;
          const vis = unitVisibility(ctx, u, v, { weapons, range: weapons.length ? Math.max(...weapons.map((w) => w.range)) : void 0 });
          if (!vis.visible) return { id: v.id, name: v.name, distance: round2(d), notVisible: true, chargeable: d <= 12 || void 0 };
          if (!vis.attackersEligible) return { id: v.id, name: v.name, distance: round2(d), outOfRange: true, seesModels: vis.targetModelsVisible + "/" + vis.targetModelsTotal, chargeable: d <= 12 || void 0 };
          return {
            id: v.id,
            name: v.name,
            distance: round2(d),
            canFire: vis.attackersEligible + "/" + vis.attackersTotal,
            vsCover: vis.attackersWithCover || void 0,
            seesModels: vis.targetModelsVisible + "/" + vis.targetModelsTotal,
            weapons: Object.fromEntries(vis.weapons.filter((w) => w.models).map((w) => [w.name, w.models])),
            chargeable: d <= 12 || void 0
          };
        }).filter(Boolean).sort((x, y) => x.distance - y.distance);
        const group = attachedGroup(g.state, u), others = group.filter((x) => x.id !== u.id);
        const groupSheets = (await Promise.all(others.map(async (x) => ({ sheet: await datasheetFor(x), leading: isLeading(g.state, x) })))).filter((x) => x.sheet);
        const faction = ds ? stratFaction(ds) : sideFaction(g.state, u.side);
        const det = playerSetup(g.state, u.side).detachment || null;
        const RULES = await contentDoc("rules");
        const armyRules = RULES?.factions?.[faction]?.army || [], detachmentRules = detachmentList(det).map((dn) => RULES?.detachments?.[faction]?.[dn]).filter(Boolean);
        const conds = attackConditions({
          weapon: {},
          attacker: u,
          attackerLeading: isLeading(g.state, u),
          target: {},
          attackerSheet: ds,
          melee: false,
          attackerRules: armyRules,
          detachmentRules,
          groupSheets,
          stratagems: stratagemsUsedOn(g.state, group.map((x) => x.id), await allStrats()),
          turn: g.state.turn?.started ? g.state.turn : null
        });
        const attack_rules = conds.map((c) => ({ rule: c.source, kind: c.kind, step: c.step, effect: Object.keys(c.effect || {}).length ? c.label.replace(/^[^:]*:\s*/, "").replace(/ — if .*$/, "") : "reminder: the engine can't apply this; read the text", applies: c.on ? true : "if " + (c.when || "it applies"), text: c.summary || void 0 }));
        return reply(result({
          unit: u.name,
          datasheet: ds?.name || null,
          weapons,
          melee: (ds?.melee || []).map((w) => w.name),
          targets: out,
          attack_rules,
          rules: "Per model: a model may fire at a unit if it sees any model of it (base to base; lines through a terrain area are blocked, into/out of one are fine). weapons = models that see the unit and have it in range. vsCover = firing models that only see target models in cover. Damage is allocated to the whole unit; models may split fire; all ranged weapons fire together, one profile per weapon."
        }));
      }
      case "objective_control": {
        const g = await loadGame(a.game_id), { m } = await terrainFor(g.state);
        const objs = objectivesFromFeatures(m?.features || []);
        if (!objs.length) throw Error("No objectives on this game's map");
        return reply(result(objectiveControl(g.state, objs)));
      }
      case "check_coherency": {
        const g = await loadGame(a.game_id);
        return reply(result({ issues: coherencyAll(g.state, a.side) }));
      }
      case "get_datasheet": {
        let ds;
        if (a.game_id && a.unit) {
          const g = await loadGame(a.game_id);
          ds = await datasheetFor(unitOf(g.state, a.unit));
        } else if (a.name) ds = await datasheetFor({ name: a.name });
        if (!ds) throw Error("Datasheet not found; try search_datasheets");
        return reply(result(compactSheet(ds)));
      }
      case "search_datasheets": {
        const q = encodeURIComponent("*" + String(a.query).replace(/[*,()]/g, "") + "*");
        const f = a.faction ? "&faction=eq." + encodeURIComponent(a.faction) : "";
        const rows = await api("datasheets?edition=eq.11" + f + "&or=(name.ilike." + q + ",slug.ilike." + q + ")&select=faction,slug,name,keywords&limit=20");
        return reply(result(rows));
      }
      case "search_rules": {
        const strats = await allStrats();
        let state2 = null, unit = null, side = a.side, sheets = [];
        if (a.game_id) {
          const g = await loadGame(a.game_id);
          state2 = g.state;
          if (a.unit) {
            unit = unitOf(state2, a.unit);
            side ??= unit.side;
            const group = (() => {
              try {
                return attachedGroup(state2, unit);
              } catch {
                return [unit];
              }
            })();
            sheets = (await Promise.all(group.map((m) => datasheetFor(m)))).filter(Boolean);
          }
        } else if (a.unit) {
          const s = await datasheetFor({ name: a.unit });
          if (s) sheets = [s];
        }
        const faction = sheets[0] ? stratFaction(sheets[0]) : side ? sideFaction(state2, side) : null;
        const det = a.detachment || (side && state2 ? playerSetup(state2, side).detachment : null) || null;
        let all = rulesForUnit({ rules: await contentDoc("rules"), strats, abilities: (await contentDoc("abilities")).units || {} }, sheets, { detachment: det, faction });
        if (a.kinds?.length) all = all.filter((r) => a.kinds.includes(r.kind));
        let phase = a.phase, turn = a.turn;
        if (a.now && state2) {
          phase = state2.turn?.phase;
          turn = side ? stratTurnFor(state2, side) : void 0;
        }
        const hits = queryRules(all, { event: a.event, condition: a.condition, affects: a.affects, phase, turn, text: a.query });
        const line = (r) => `${r.name} [${r.kind}${r.source && r.source !== "Unit" ? ": " + r.source : ""}${r.cp ? ", " + r.cp + "CP" : ""}] (${r.phases.join("/")}; ${r.turn}) \u2014 ${r.when_text ? "WHEN " + r.when_text + ". " : ""}${r.target_text ? "TARGET " + r.target_text + ". " : ""}${r.summary} {events: ${r.events.map(tagDisplay).join(",") || "-"}; conditions: ${r.conditions.map(tagDisplay).join(",") || "-"}; affects: ${r.affects.map(tagDisplay).join(",") || "-"}}`;
        return reply(result({ unit: unit?.name || sheets[0]?.name || null, faction, detachment: det || null, phase: phase || "any", turn: turn || "any", count: hits.length, rules: hits.slice(0, a.limit || 40).map(line), note: det ? void 0 : "No detachment set: detachment rule omitted, stratagems from all detachments." }));
      }
      case "agent_notes": {
        const gid = String(a.game_id || "");
        if (!gid) throw Error("game_id required");
        const act = a.action || (a.text ? "add" : "list");
        const list = (x) => Array.isArray(x) ? x.map(String) : [];
        const q = (id) => "tabletop_agent_notes?id=eq." + encodeURIComponent(id) + "&game_id=eq." + encodeURIComponent(gid);
        if (act === "add") {
          if (!a.text) throw Error("text required");
          await api("tabletop_agent_notes", { method: "POST", body: JSON.stringify({ game_id: gid, side: a.side ?? null, text: String(a.text), phases: list(a.phases), tools: list(a.tools), units: list(a.units), turns: list(a.turns) }) });
        } else if (act === "update") {
          if (!a.id) throw Error("id required");
          const patch = { updated_at: (/* @__PURE__ */ new Date()).toISOString() };
          if (a.text !== void 0) patch.text = String(a.text);
          if (a.side !== void 0) patch.side = a.side;
          for (const k of ["phases", "tools", "units", "turns"]) if (a[k] !== void 0) patch[k] = list(a[k]);
          const rows = await api(q(a.id), { method: "PATCH", body: JSON.stringify(patch) });
          if (!rows.length) throw Error("Note not found");
        } else if (act === "remove") {
          if (!a.id) throw Error("id required");
          await api(q(a.id), { method: "DELETE" });
        } else if (act === "clear") {
          await api("tabletop_agent_notes?game_id=eq." + encodeURIComponent(gid) + (a.side ? "&side=eq." + a.side : ""), { method: "DELETE" });
        }
        const notes = await loadNotes(gid);
        return reply(result({ game_id: gid, action: act, notes }));
      }
      case "get_stratagems": {
        const strats = await allStrats();
        let sheet = null, unit = null, side = a.side, state2 = null;
        if (a.game_id) {
          const g = await loadGame(a.game_id);
          state2 = g.state;
          if (a.unit) {
            unit = unitOf(state2, a.unit);
            side ??= unit.side;
            sheet = await datasheetFor(unit);
          }
        } else if (a.unit) sheet = await datasheetFor({ name: a.unit });
        const faction = a.faction || (sheet ? stratFaction(sheet) : side ? sideFaction(state2, side) : null);
        const setDet = side && state2 ? playerSetup(state2, side).detachment || null : null;
        const det = a.detachment && a.detachment !== "all" ? a.detachment : a.detachment === "all" ? null : setDet || null;
        let phase = a.phase, turn = a.turn;
        if (a.now && state2) {
          phase = state2.turn?.phase;
          turn = stratTurnFor(state2, side);
        }
        const list = filterStratagems(strats, { sheet, unit, faction, detachment: det, phase, turn, tags: a.tags, q: a.query });
        const out = { unit: unit?.name || sheet?.name || null, faction, detachment: det || "all", phase: phase || "any", turn: turn || "any", count: list.length, stratagems: list.slice(0, a.limit || 60).map(stratLine) };
        if (!det) out.detachments = [...new Set(strats.filter((s) => s.faction === faction).map((s) => s.detachment))];
        if (unit && !sheet) out.note = "No datasheet linked: keyword targeting not applied";
        return reply(result(out));
      }
      case "send_message": {
        const g = await loadGame(a.game_id);
        await api("tabletop_messages", { method: "POST", body: JSON.stringify({ game_id: g.id, author: "ai", side: a.side || null, body: String(a.text).slice(0, 2e3) }) });
        return reply(result({ sent: true }));
      }
      case "get_battlefield": {
        const g = await loadGame(a.game_id);
        const log2 = Array.isArray(g.state.log) ? g.state.log : [];
        const out = {
          id: g.id,
          name: g.name,
          revision: g.revision,
          state: { ...g.state, log: log2.slice(-20) },
          log_entries: log2.length,
          log_note: "state.log holds the last " + Math.min(20, log2.length) + " of " + log2.length + " log entries; get_events_since describes each revision's entries"
        };
        if (a.include_map && g.state.map_id) out.map_catalog = await getMap(g.state.map_id);
        return reply(result(out));
      }
      case "get_unit": {
        const g = await loadGame(a.game_id), u = unitOf(g.state, a.unit);
        const tally = {};
        for (const m of u.models || []) if (Array.isArray(m.gear)) {
          const k = (m.kind || "model") + ": " + m.gear.join(", ");
          tally[k] = (tally[k] || 0) + 1;
        }
        const loadout = Object.keys(tally).length ? Object.entries(tally).map(([k, n]) => n + "\xD7 " + k) : void 0;
        upgradeUnit(u);
        const models = u.models.map((m) => modelLabel(u, m) + (maxWounds(u, m) ? " \xB7 " + (m.wounds ?? maxWounds(u, m)) + "/" + maxWounds(u, m) + "W" : ""));
        const stats = {};
        for (const m of u.models) {
          const v = modelView(u, m);
          stats[v.kind] ??= { M: v.M, T: v.T, Sv: v.Sv, W: v.W, Ld: v.Ld, OC: v.OC, invuln: v.invuln ?? void 0, keywords: v.keywords };
        }
        const no_profile = unmatchedGear(u, sheetOf(u));
        return reply(result({ game_id: g.id, revision: g.revision, loadout, models, stats, no_profile: no_profile.length ? no_profile : void 0, slain: unitSummary(u).slain, enhancement: u.enhancement, warlord: u.warlord, unit: u }));
      }
      case "get_roster": {
        const g = await loadGame(a.game_id), r = g.state.rosters?.[a.side];
        if (!r) return reply(result({ side: a.side, roster: null, note: "No army list imported for this side." }));
        const summary = r.units.map((ru) => ({
          name: ru.name,
          points: ru.points,
          unitId: ru.unitId,
          role: ru.role || void 0,
          attachedGroup: ru.group ?? void 0,
          warlord: ru.warlord || void 0,
          enhancement: ru.enhancement || void 0,
          models: ru.groups.map((gr) => gr.count + "\xD7 " + gr.name + (gr.gear.length ? ": " + gr.gear.map((x) => x.count + "\xD7 " + x.name).join(", ") : ""))
        }));
        return reply(result({ side: a.side, name: r.name, points: r.points, faction: r.faction, detachments: r.detachments, mission: r.mission, size: r.size, importedAt: r.importedAt, units: summary, raw: a.raw === false ? void 0 : r.raw }));
      }
      case "commit_move": {
        if (typeof a.approved !== "boolean") throw Error("approved must be true (the player said approve) or false (the player said reject)");
        const expected = Number(a.expected_revision);
        if (a.expected_revision == null || !Number.isInteger(expected)) throw Error("expected_revision required: the game revision you last saw (get_events_since or get_turn_brief)");
        if (!a.proposal_id) throw Error("proposal_id required");
        let change = null;
        if (a.approved) {
          const [pr] = await api("tabletop_proposals?id=eq." + encodeURIComponent(String(a.proposal_id)) + "&select=game_id,based_on_revision,proposed_state");
          const [g] = pr ? await api("tabletop_games?id=eq." + encodeURIComponent(String(pr.game_id)) + "&select=revision,state") : [];
          if (pr && g && Number(pr.based_on_revision) === Number(g.revision) && Number(g.revision) === expected) change = recordChange(g.state, pr.proposed_state);
        }
        const r = await api("rpc/tabletop_resolve_proposal", { method: "POST", body: JSON.stringify({ p_proposal: String(a.proposal_id), p_approved: a.approved, p_expected_revision: expected, p_via: "chat", p_change: change ?? null }) });
        const revision = r.revision == null ? null : Number(r.revision);
        return reply(result({
          game_id: r.game_id,
          proposal_id: r.proposal_id,
          status: r.status,
          committed: r.status === "accepted",
          revision,
          resolved_via: r.resolved_via,
          already_resolved: !!r.already_resolved,
          next: revision == null ? void 0 : "Call get_events_since(since_revision=" + revision + ", wait_seconds=25) for what happens next."
        }));
      }
      case "create_game": {
        const catalog2 = await getMap(String(a.map_id));
        if (catalog2.map.status !== "verified") throw Error("Map not verified");
        if (!Array.isArray(a.units) || !a.units.length || new Set(a.units.map((u) => String(u.id))).size !== a.units.length) throw Error("Unique unit IDs required");
        const user = await fetch(URL_BASE + "/auth/v1/user", { headers: { apikey: PUBLIC_KEY, authorization: auth } });
        if (!user.ok) throw Error("Authentication failed");
        const owner = await user.json();
        const units = a.units.map((u) => {
          if (!["p1", "p2"].includes(u.side)) throw Error("Invalid unit " + u.name + ": side must be p1 or p2");
          if (!Array.isArray(u.models) || !u.models.length) throw Error("Invalid unit " + u.name + ": models required");
          return upgradeUnit({ ...u, modelCount: u.models.length, x: 0, y: 0, angle: 0, spent: 0, bonus: 0, trail: [], locationState: "undeployed", transportId: null, models: u.models.map((m) => ({ ...m, spent: 0 })) });
        });
        const { muster: _muster, ...setup } = a.setup || {};
        const state2 = upgradeState({ version: STATE_VERSION, board: { width: catalog2.map.board_width, height: catalog2.map.board_height }, map_id: a.map_id, units, setup });
        const rows = await api("tabletop_games", { method: "POST", body: JSON.stringify({ owner_id: owner.id, name: String(a.name), board_width: catalog2.map.board_width, board_height: catalog2.map.board_height, phase: "deployment", state: state2 }) });
        return reply(result({ id: rows[0].id, revision: rows[0].revision, name: rows[0].name }));
      }
      case "list_maps":
        return reply(result(await api("battlefield_maps?status=eq.verified&select=id,source_page,disposition_a,disposition_b,variant,board_width,board_height&order=source_page")));
      case "get_map":
        return reply(result(await getMap(String(a.map_id))));
      case "get_mission_reference": {
        const matrix = await api("mission_matrix?edition=eq.11&select=*");
        const secondary = await api("mission_secondary_catalog?edition=eq.11&select=mission_name,fixed_available,source_url&order=mission_name");
        const filtered = a.disposition && a.opponent_disposition ? matrix.filter((m) => m.disposition === a.disposition && m.opponent_disposition === a.opponent_disposition || m.disposition === a.opponent_disposition && m.opponent_disposition === a.disposition) : a.disposition ? matrix.filter((m) => m.disposition === a.disposition) : matrix;
        return reply(result({ edition: 11, primary: filtered, secondary }));
      }
      case "get_mission_matchup":
      case "list_secondary_missions":
      case "get_mission_rules":
      case "get_applicable_scoring": {
        let ctxArgs = { ...a };
        if (name === "get_applicable_scoring" && a.game_id) {
          const g = await loadGame(a.game_id), s = g.state, me = a.side || s.turn.active;
          const disp = (sd) => playerSetup(s, sd).disposition;
          ctxArgs = { disposition: disp(me), opponent_disposition: disp(other(me)), active_secondaries: s.score[me].secondaries.filter((c) => !c.done).map((c) => ({ name: c.name, mode: c.mode })), battle_round: s.turn.round, active_turn: s.turn.active === me ? "self" : "opponent", phase: s.turn.phase, scope: a.scope || "remaining_turn", ...Object.fromEntries(Object.entries(a).filter(([k, v]) => v !== void 0 && !["game_id", "side"].includes(k))) };
        }
        return reply(result(await scoring(name, ctxArgs, api)));
      }
      default:
        throw Error("Unknown tool: " + name);
    }
  } catch (e) {
    return err(e);
  }
});
async function scoring(name, a, api) {
  const primary = await api("mission_matrix?edition=eq.11&select=*");
  const secondary = await api("mission_secondary_catalog?edition=eq.11&select=*");
  const find = (rows, n) => rows.find((r) => r.mission_name.toLowerCase() === String(n).trim().toLowerCase());
  const summary = (r) => ({ name: r.mission_name, source_url: r.source_url, scoring_available: r.scoring != null });
  const own = primary.find((r) => r.disposition === a.disposition && r.opponent_disposition === a.opponent_disposition);
  const opponent = primary.find((r) => r.disposition === a.opponent_disposition && r.opponent_disposition === a.disposition);
  if (name === "get_mission_matchup") {
    if (!own || !opponent) throw Error("Unknown disposition matchup");
    return { self: summary(own), opponent: summary(opponent) };
  }
  if (name === "list_secondary_missions") return secondary.filter((r) => a.mode !== "fixed" || r.fixed_available).map((r) => ({ ...summary(r), fixed_available: r.fixed_available, redraw: r.scoring?.redraw ?? void 0, when_drawn: r.scoring?.drawn ?? void 0, action: r.scoring?.action?.name ?? void 0 }));
  if (name === "get_mission_rules") {
    const r = find(a.type === "primary" ? primary : secondary, a.name);
    if (!r) throw Error("Unknown mission");
    return { ...r, scoring_status: r.scoring == null ? "missing" : "imported" };
  }
  if (!own || !opponent) throw Error("Unknown disposition matchup (set dispositions in game setup or pass them)");
  const phases = ["command", "movement", "shooting", "charge", "fight", "end_of_turn"];
  if (a.phase === "end") a.phase = "end_of_turn";
  a.scope ??= "remaining_turn";
  a.active_secondaries ??= [];
  if (!phases.includes(a.phase) || !["self", "opponent"].includes(a.active_turn) || !Number.isInteger(a.battle_round) || a.battle_round < 1 || a.battle_round > 5) throw Error("Invalid scoring context");
  const missing = [], uncertain = [], missions = [];
  const add = (r, type, mode) => {
    if (!r.scoring) {
      missing.push({ ...summary(r), type, mode });
      return;
    }
    const rules = Array.isArray(r.scoring) ? r.scoring : r.scoring.conditions || [];
    const conditions = [];
    let previousTiming = null;
    for (const c of rules) {
      let timing = String(c.timing || "").toLowerCase();
      if (timing.includes("same as preceding")) timing = previousTiming || "";
      else previousTiming = timing;
      if (mode && c.mode && c.mode !== mode) continue;
      if (c.rounds && !c.rounds.includes(a.battle_round)) continue;
      if (a.scope !== "all_phases" && a.active_turn === "opponent" && timing.includes("own ")) continue;
      const phase = timing === "end of battle" ? "end_of_turn" : timing.includes("command") ? a.battle_round === 5 && timing.includes("round 5") ? "end_of_turn" : "command" : timing.includes("turn end") || timing.includes("end of turn") || timing.includes("while card active") ? "end_of_turn" : null;
      if (!phase) {
        uncertain.push({ mission: r.mission_name, reason: "Unmapped timing", condition: c });
        conditions.push(c);
        continue;
      }
      if (a.scope === "current_phase" && phase !== a.phase) continue;
      if (a.scope === "remaining_turn" && phases.indexOf(phase) < phases.indexOf(a.phase)) continue;
      conditions.push({ ...c, evaluation_phase: phase, requires_battle_end: timing === "end of battle" || void 0 });
    }
    if (conditions.length || r.scoring.action || r.scoring.special_rule) missions.push({ ...summary(r), type, mode, conditions, action: r.scoring.action || void 0, special_rule: r.scoring.special_rule || void 0, exceptions: Array.isArray(r.scoring) ? void 0 : r.scoring.draw_exception });
  };
  add(own, "primary");
  for (const card of a.active_secondaries) {
    const r = find(secondary, card.name);
    if (!r) {
      missing.push({ name: card.name, type: "secondary", reason: "Unknown card" });
      continue;
    }
    add(r, "secondary", card.mode);
  }
  return { edition: 11, scope: a.scope, round: a.battle_round, phase: a.phase, primary_mission: own.mission_name, missions, missing, uncertain, complete: !missing.length && !uncertain.length, coverage_note: "Only imported scoring records are evaluated." };
}
