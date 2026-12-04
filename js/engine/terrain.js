// Engine module: terrain placement. Part of the shared engine (no DOM, no network); js/engine.js is the public entry.
// Terrain pieces and area shapes are defined once (the catalogue) and placed on a map (placements). Placing builds the
// same feature rows a traced map carries, so sight, cover, movement and drawing read one list either way.

import { rings } from "./geometry.js";
/** Placements fitted worse than this (mean inches between outlines) are not used: the traced outline stays. */
export const MAX_FIT_ERROR = 0.5;

const close = (ring) => {
  const a = ring[0], b = ring[ring.length - 1];
  return a && b && (a[0] !== b[0] || a[1] !== b[1]) ? [...ring, a] : ring;
};

/** A catalogue ring placed on the board: mirrored across its local y axis (areas only), turned clockwise by angle
    degrees as the board draws, then moved so its local origin sits at (x, y). */
export function placeShape(ring, { x = 0, y = 0, angle = 0, mirrored = false } = {}) {
  const a = (Number(angle) * Math.PI) / 180, c = Math.cos(a), s = Math.sin(a), m = mirrored ? -1 : 1;
  return ring.map(([px, py]) => { const qx = px * m; return [x + qx * c - py * s, y + qx * s + py * c]; });
}

/**
 * The map's features with its placements applied. A placed piece or area replaces the traced row it was fitted to
 * (source_feature_id) and a piece adds one `piece_floor` or `piece_low` row per part, parented to the placed piece.
 * Area groups (one objective area of several joined areas) are rebuilt from their placed areas. A map with piece
 * placements has only its placed pieces. Without placements, or for an area whose catalogue entry is missing or whose
 * fit is poor, the traced rows stand.
 */
export function placeTerrain(catalogue, placements, traced) {
  if (!placements?.length) return traced;
  const byId = new Map((catalogue || []).map((c) => [c.id, c]));
  const used = placements.filter((p) => byId.has(p.catalogue_id) && !(p.fit_error > MAX_FIT_ERROR));
  if (!used.length) return traced;
  const replaced = new Set(used.map((p) => p.source_feature_id).filter(Boolean));
  const tracedBy = new Map(traced.map((f) => [f.feature_id, f]));
  // Every real piece is an instance of a catalogue piece: once a map has piece placements, traced pieces that weren't
  // placed (tracing leftovers) are dropped.
  const placesPieces = used.some((p) => byId.get(p.catalogue_id).kind === "piece");
  const out = traced.filter((f) => !replaced.has(f.feature_id) && !(placesPieces && (f.feature_type === "dense" || f.feature_type === "light")));
  const groups = new Set();
  for (const p of used) {
    const c = byId.get(p.catalogue_id), src = tracedBy.get(p.source_feature_id);
    const ring = close(placeShape(c.outline, p));
    if (c.kind === "area") {
      const group = p.group_id ?? src?.geometry?.logical_group_id ?? null;
      if (group) groups.add(group);
      out.push({ ...src, feature_id: p.source_feature_id ?? p.placement_id, feature_type: "terrain_area", catalogue_id: c.id,
        geometry: { ...(src?.geometry || {}), type: "Polygon", coordinates: [ring], physical_component: true, logical_group_id: group } });
      continue;
    }
    const id = p.placement_id;
    out.push({ feature_id: id, feature_type: c.feature_type, catalogue_id: c.id, source_feature_id: p.source_feature_id ?? null,
      geometry: { type: "Polygon", coordinates: [ring] } });
    for (const [kind, type] of [["floor", "piece_floor"], ["low", "piece_low"]])
      (c.parts?.[kind] || []).forEach((r, i) => out.push({ feature_id: `${id}/${kind}-${i}`, feature_type: type, parent_feature_id: id,
        geometry: { type: "Polygon", coordinates: [close(placeShape(r, p))] } }));
  }
  for (const g of groups) {
    const members = out.filter((f) => f.feature_type === "terrain_area" && f.geometry?.physical_component && f.geometry.logical_group_id === g);
    const polys = members.map((f) => [f.geometry.coordinates[0]]);
    const i = out.findIndex((f) => f.feature_id === g);
    const row = { ...(i >= 0 ? out[i] : { feature_id: g, feature_type: "terrain_area" }) };
    row.geometry = { ...(row.geometry || {}), physical_component: false,
      ...(polys.length === 1 ? { type: "Polygon", coordinates: polys[0] } : { type: "MultiPolygon", coordinates: polys }) };
    if (i >= 0) out[i] = row; else out.push(row);
  }
  return out;
}

/** A short name for every terrain area and piece on the table, from its map id (logical-13 → A13, layer-10 → F10;
    any other id as it is), so players and the AI can name one unambiguously. Areas are the merged areas players see,
    labelled at their topmost corner; pieces at their centre. Returns [{ id, label, kind: "area"|"piece", x, y }]. */
export function terrainLabels(features) {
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
    const label = m ? (m[1] === "logical" ? "A" : "F") + m[2] : id;
    // An area's label hangs from its topmost corner (the leftmost of a flat top), which is on the area however it is turned.
    const top = pts.reduce((b, p) => (p[1] < b[1] - 1e-9 || (Math.abs(p[1] - b[1]) <= 1e-9 && p[0] < b[0]) ? p : b));
    out.push(area ? { id, label, kind: "area", x: top[0], y: top[1] } : { id, label, kind: "piece", x: (x0 + x1) / 2, y: (y0 + y1) / 2 });
  }
  return out;
}
