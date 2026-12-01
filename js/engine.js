// Grim Dark Battles shared engine. Pure functions, no DOM, no network.

/** The app's name as players see it, and its short form. */
export const APP_NAME = "Grim Dark Battles";
export const APP_SHORT = "GDB";
// Used by the browser (index.html, js/hud.js) and the MCP edge function (Deno).
// Coordinates are inches from the board's top-left corner. Angles in degrees.

export const ENGINE_VERSION = 2;
import { RULESET, clampPm1, LABELS, EFFECTS } from "./ruleset.js";
export { RULESET, clampPm1, LABELS, EFFECTS };

/* ---------- vocabulary: every keyword, mechanic and faction name comes from the content ----------
   The rules document's `vocabulary` section: keywords { "<NAME>": { effect, value? } }, labels { id: name },
   factions { key: { name, keywords, aliases } }, aliases { "<datasheet alias>": "<datasheet name>" },
   phrases { events|conditions|affects: { tag: "<regex source>" } }. Without one, keywords are inert and names are the
   neutral defaults in ruleset.js. */
let VOCAB = null, KW = [], PHRASES = { events: {}, conditions: {}, affects: {} };
export function setVocabulary(v) {
  VOCAB = v && typeof v === "object" ? v : null;
  KW = Object.entries(VOCAB?.keywords || {}).map(([name, x]) => ({ name: name.toUpperCase(), effect: x.effect, value: x.value || null }))
    .filter((x) => EFFECTS[x.effect]).sort((a, b) => b.name.length - a.name.length);
  PHRASES = { events: {}, conditions: {}, affects: {} };
  for (const g of Object.keys(PHRASES)) for (const [tag, src] of Object.entries(VOCAB?.phrases?.[g] || {})) {
    try { PHRASES[g][tag] = new RegExp(src, "i"); } catch { /* a bad phrase is ignored */ }
  }
}
export const vocabulary = () => VOCAB;
/** A mechanic's display name: the content's, or the neutral default. */
export const label = (id) => VOCAB?.labels?.[id] || LABELS[id] || id;
const titleCase = (s) => s.toLowerCase().replace(/(^|[\s-])([a-z])/g, (_m, a, b) => a + b.toUpperCase());
/* Canonical terms are the engine's own; a name the content gives a mechanic is an alias, shown in preference and
   accepted as input wherever the canonical term is. */
const squash = (t) => String(t ?? "").toLowerCase().replace(/[^a-z0-9]+/g, "");
const ARRIVAL = { dropIn: "drop in", quickArrival: "quick arrival" };
/** An arrival action named either way ("Drop In", "fast drop") → its canonical action; anything else unchanged. */
export function canonicalArrival(action) {
  const k = squash(action);
  for (const [id, canon] of Object.entries(ARRIVAL)) if ([canon, LABELS[id], VOCAB?.labels?.[id]].some((x) => x && squash(x) === k)) return canon;
  return action;
}
/** Rule tags that name a mechanic: the label or effect that gives the content's name for them. */
const TAG_NAME = { nerve_test: ["label", "nerveTest"], shaken: ["label", "shaken"], ignore_wounds: ["label", "ignoreWounds"],
  crit_extra_hits: ["effect", "critExtraHits"], crit_auto_wound: ["effect", "critAutoWound"], crit_mortals: ["effect", "critMortals"], ignore_cover: ["effect", "ignoreCover"] };
const tagSlug = (t) => String(t).toLowerCase().replace(/[^a-z0-9]+/g, "_").replace(/^_|_$/g, "");
/** A tag as interfaces show it: the content's name for the mechanic where it has one, else the canonical tag. */
export function tagDisplay(tag) {
  const n = TAG_NAME[tag];
  if (!n) return tag;
  const name = n[0] === "label" ? VOCAB?.labels?.[n[1]] : KW.find((x) => x.effect === n[1])?.name;
  return name ? tagSlug(name) : tag;
}
/** A tag given either way (canonical, the content's name, any case or spacing) → the canonical tag. */
export function canonicalTag(tag) {
  const k = squash(tag);
  for (const t of Object.keys(TAG_NAME)) if (squash(t) === k || squash(tagDisplay(t)) === k) return t;
  return tag;
}
/** An effect's display name: the content keyword that gives it ("Extra Hits 2"), or a neutral description. */
export function effectName(effect, value) {
  const k = KW.find((x) => x.effect === effect);
  if (!k) return EFFECTS[effect] ? EFFECTS[effect](value) : effect;
  if (k.value === "kw x+") return titleCase(k.name) + titleCase(String(value?.keyword ?? "")) + " " + (value?.on ?? "?") + "+";
  return titleCase(k.name) + (k.value && value != null && value !== true ? " " + value + (k.value === "x+" ? "+" : "") : "");
}
/** The effect a keyword ("EXTRA HITS 2", "BANE-BEAST 4+") gives: { effect, value } or null. */
export function keywordEffect(text) {
  const k = String(text || "").trim().toUpperCase();
  for (const x of KW) {
    if (x.value === "kw x+") {
      if (!k.startsWith(x.name)) continue;
      const m = k.slice(x.name.length).match(/^(.+?)\s+(\d)\+$/);
      if (m) return { effect: x.effect, value: { keyword: m[1].trim(), on: Number(m[2]) } };
      continue;
    }
    if (k === x.name) return { effect: x.effect, value: x.value ? (x.value === "x+" ? null : "1") : true };
    if (x.value && k.startsWith(x.name + " ")) {
      const v = k.slice(x.name.length).trim();
      return { effect: x.effect, value: x.value === "x+" ? Number(v.replace(/\+$/, "")) || null : v };
    }
  }
  return null;
}
/** Engagement range (inches, horizontal). */
export const ENGAGEMENT_RANGE = RULESET.engagementRange;
export const PHASES = RULESET.phases;
export const PHASE_LABEL = { command: "Command", movement: "Movement", shooting: "Shooting", charge: "Charge", fight: "Fight" };
export const SIDES = ["p1", "p2"];
export const STATE_VERSION = 2;

/** A saved game this app can open: version 2. Anything else was saved by an older version and is refused. */
export function checkState(state) {
  if (!state || state.version !== STATE_VERSION) throw Error("This game was saved by an older version of the app and can't be opened.");
  return state;
}
/** One player's setup: { role: "attacker"|"defender", detachment, disposition }. */
export const playerSetup = (state, side) => ({ ...(state?.setup?.players?.[side] || {}) });
export function setPlayerSetup(state, side, patch) {
  state.setup ??= {}; state.setup.players ??= {};
  const cur = { ...(state.setup.players[side] || {}), ...patch };
  for (const k of Object.keys(cur)) if (cur[k] == null) delete cur[k];
  state.setup.players[side] = cur;
  return cur;
}
export const OBJECTIVE_RANGE = RULESET.objectiveRange; // fallback only: inches from the marker edge when no terrain area holds the marker
export const OBJECTIVE_MARKER_MM = RULESET.objectiveMarkerMm;
export const PILE_IN = RULESET.pileIn;
export const EPS = 0.005;
// Keywords that may move through solid terrain geometry.
export const CROSS_SOLID = ["INFANTRY", "SWARM", "BEAST", "BEASTS", "MONSTER", "MOBILE"];

const clamp = (n, a, b) => Math.max(a, Math.min(b, n));
const other = (side) => (side === "p1" ? "p2" : "p1");
export { other as otherSide };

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

/* ---------- state model v2 ---------- */

export const isOnTable = (u) => (u.locationState ?? "deployed") === "deployed";
export const isDestroyed = (u) => u.locationState === "destroyed";
export const unitKeywords = (u) => (u.keywords || []).map((k) => String(k).toUpperCase());

export function defaultTurn(setup = {}) {
  // Attacker goes first unless setup says otherwise.
  const first = setup.firstSide || (setup.players?.p2?.role === "attacker" ? "p2" : "p1");
  return { round: 1, active: first, first, phase: "command", started: false };
}

/** The 11th-edition dispositions an army list names (its primary-mission choice). */
export const DISPOSITIONS = ["Take and Hold", "Purge the Foe", "Disruption", "Reconnaissance", "Priority Assets"];
export const dispositionName = (t) => DISPOSITIONS.find((d) => d.toLowerCase() === String(t || "").trim().toLowerCase()) || null;

export function upgradeState(state) {
  const s = state || {};
  s.units ??= [];
  // Each side's disposition comes from its imported army list unless one was set in the game.
  for (const side of SIDES) {
    const d = dispositionName(s.rosters?.[side]?.mission);
    if (d && !s.setup?.players?.[side]?.disposition) setPlayerSetup(s, side, { disposition: d });
  }
  s.turn ??= defaultTurn(s.setup);
  if (!PHASES.includes(s.turn.phase)) s.turn.phase = "command";
  s.score ??= {};
  for (const side of SIDES) {
    s.score[side] ??= {};
    const sc = s.score[side];
    sc.primary ??= 0;
    sc.secondary ??= 0;
    sc.cp ??= 0;
    sc.secondaries ??= []; // [{name, mode:'fixed'|'tactical', vp, done}]
    sc.history ??= []; // [{round, phase, kind, delta, reason}]
    sc.cpByRound ??= {};
    if (!sc.sheet) {
      sc.sheet = {};
      // carry any pre-sheet totals forward as round-1 adjustments
      if (sc.primary) sc.sheet["1"] = { ...(sc.sheet["1"] || {}), "P|Adjustment|0": { n: Number(sc.primary), vp: 1, kind: "primary", mission: "Adjustment" } };
      if (sc.secondary) sc.sheet["1"] = { ...(sc.sheet["1"] || {}), "S|Adjustment|0": { n: Number(sc.secondary), vp: 1, kind: "secondary", mission: "Adjustment" } };
    }
  }
  s.log ??= [];
  s.obstacles ??= []; // [{id, kind:'solid'|'low', polygon:[[x,y]...], label}]
  for (const u of s.units) upgradeUnit(u);
  s.engine = ENGINE_VERSION;
  return s;
}

/* ---------- datasheets: reference data the engine looks things up in ----------
   The app and the MCP server hand the engine the datasheet catalog once (useDatasheets). A model's stats, keywords and
   weapons are then looked up through its unit's datasheet link and its kind (the profile line for "Boss" in Grunts),
   never copied into the game. The game keeps only current state (wounds, gear, position, effects) and values a
   player set by hand (u.override). */
let catalog = [];
export function useDatasheets(list) { catalog = Array.isArray(list) ? list : []; }
export const sheetOf = (u) => matchDatasheet(u, catalog);
const statNum = (v) => { const n = parseFloat(String(v ?? "").replace(/[^0-9.\-]/g, "")); return Number.isFinite(n) ? n : null; };
/** The datasheet profile line for a model: the one named like its kind, else the sheet's first. */
export function modelProfile(sheet, m) {
  const ps = sheet?.profiles || [];
  if (!ps.length) return null;
  const k = m?.kind;
  return (k && (ps.find((p) => normName(p.name) === normName(k)) || ps.find((p) => looseName(p.name) === looseName(k)))) || ps[0];
}
/** A model's maximum wounds: set by hand, else its datasheet line, else the unit's recorded W (no datasheet). */
export const maxWounds = (u, m, sheet = sheetOf(u)) => statNum(u?.override?.W) ?? statNum(modelProfile(sheet, m)?.W) ?? statNum(u?.wounds);
/** Everything about one model: datasheet line, keywords and equipped weapons, plus its current state. */
export function modelView(u, m, sheet = sheetOf(u)) {
  const p = modelProfile(sheet, m) || {}, ov = u.override || {};
  const stat = (k) => statNum(ov[k] ?? p[k]);
  const weapons = [...(sheet?.ranged || []), ...(sheet?.melee || [])].filter((w) => modelCarries(m, w.name));
  return {
    unit: u.id, unitName: u.name, side: u.side, mid: m.mid, kind: m.kind || u.name, datasheet: sheet?.slug ?? u.datasheet ?? null,
    M: stat("M"), T: stat("T"), Sv: stat("Sv"), W: maxWounds(u, m, sheet), Ld: stat("Ld"), OC: stat("OC"), invuln: stat("invuln"),
    keywords: (ov.keywords || sheet?.keywords || u.keywords || []).map((k) => String(k).toUpperCase()),
    factionKeywords: sheet?.faction_keywords || [],
    weapons, gear: m.gear || null,
    wounds: m.wounds ?? maxWounds(u, m, sheet), effects: (u.effects || []).map((e) => e.label),
    shaken: hasEffect(u, "shaken"), status: u.locationState ?? "deployed",
    at: (u.locationState ?? "deployed") === "deployed" ? modelCenter(u, m) : null,
  };
}
/** The models of a unit with the units attached to it (a leader with its bodyguard), each with its own datasheet. */
export function groupModels(state, u) {
  return attachedGroup(state, u).flatMap((v) => (v.models || []).map((m) => modelView(v, m)));
}
export function upgradeUnit(u) {
  u.locationState ??= "deployed";
  u.models ??= [];
  u.casualties ??= [];
  u.effects ??= [];
  if (u.wounds === undefined) u.wounds = null; // characteristic W per model, null = unknown
  for (const m of u.models) {
    delete m.W; // an earlier copy of the maximum; it is looked up now
    if (m.wounds == null && maxWounds(u, m)) m.wounds = maxWounds(u, m);
  }
  // Each model keeps a number (mid) for good, so players and the AI can name the exact models to remove.
  // Numbers are never reused, not even a removed model's.
  u.nextMid = Math.max(Number(u.nextMid) || 0, ...[...u.models, ...u.casualties].map((m) => Number(m.mid) || 0));
  for (const m of u.models) if (!(Number(m.mid) > 0)) m.mid = ++u.nextMid;
  return u;
}

/** "#3 Gunner Grunt (Heavy gun, Cleaver)": a model's number, kind and gear. */
export function modelLabel(u, m) {
  const gear = (m.gear || []).map((g) => (typeof g === "string" ? g : (g.count > 1 ? g.count + "× " : "") + g.name)).filter(Boolean);
  return "#" + m.mid + " " + (m.kind || u.name + " model") + (gear.length ? " (" + gear.join(", ") + ")" : "");
}

export const vpTotal = (sc) => Number(sc.primary || 0) + Number(sc.secondary || 0) + (sc.painted ? 10 : 0);

export function findUnit(state, ref) {
  const units = state.units || [];
  return units.find((u) => String(u.id) === String(ref)) || units.find((u) => String(u.name || "").toLowerCase() === String(ref ?? "").toLowerCase());
}

/** All units in the same attached group as u (leader + bodyguard). */
export function attachedGroup(state, u) {
  const root = rootOf(state, u);
  return state.units.filter((v) => rootOf(state, v) === root && v.locationState === u.locationState);
}
export function rootOf(state, u) {
  let cur = u;
  const seen = new Set();
  while (cur.attachedTo != null && !seen.has(String(cur.id))) {
    seen.add(String(cur.id));
    const p = state.units.find((v) => String(v.id) === String(cur.attachedTo));
    if (!p) break;
    cur = p;
  }
  return String(cur.id);
}

/* ---------- movement origins ---------- */

// mode names the kind of move measured from here (move, charge, pile_in, consolidate); it keys the unit's log entry.
export function resetOrigin(u, mode) {
  if (mode) u.moveMode = mode;
  u.origin = { x: u.x, y: u.y, angle: u.angle ?? 0, models: (u.models || []).map((m) => modelCenter(u, m)) };
  u.spent = 0;
  u.trail = [];
  delete u.lastMove;
  (u.models || []).forEach((m) => { m.spent = 0; delete m.lastMove; });
}

export function measureOrigin(u) {
  if (!u.origin || !Array.isArray(u.origin.models) || u.origin.models.length !== (u.models || []).length) resetOrigin(u);
  u.models.forEach((m, i) => {
    const p = modelCenter(u, m), o = u.origin.models[i];
    m.spent = Math.hypot(p.x - o.x, p.y - o.y);
  });
  u.spent = Math.max(0, ...u.models.map((m) => m.spent));
  return u.spent;
}

/** Movement allowance; null when the unit has no Move characteristic to measure against (Move "-", e.g. AIRCRAFT). */
export const allowance = (u) => (u?.move == null || !Number.isFinite(Number(u.move)) ? null : Math.max(0, Number(u.move) + Number(u.bonus || 0)));

/* ---------- casualties and wounds ---------- */

/* The moment actions are recorded at: the current turn, or state.asOf ({round, active, phase}) while the player records
   something that belonged earlier (VP scored at the end of the opponent's turn, say). asOf is the app's editing mode,
   never saved; entries recorded under it carry `late` (the turn they were actually added in), and history is not
   rewritten. */
export const moment = (state) => state?.asOf || state?.turn || {};
// Every entry gets a sequence number (state.logSeq), so the entries one save added can be told from earlier ones.
export function logEntry(state, entry) {
  state.log ??= [];
  state.logSeq = Math.max(Number(state.logSeq) || 0, ...state.log.map((e) => Number(e.seq) || 0)) + 1;
  const m = moment(state), t = state.turn || {};
  const late = state.asOf ? { late: { round: t.round, side: t.active, phase: t.phase } } : {};
  // Before the battle starts the turn still reads round 1, command phase: say setup or deployment instead.
  const stage = !state.asOf && !t.started ? { stage: state.setup?.deploying || state.setup?.deployed ? "deployment" : "setup" } : {};
  const e = { round: m.round, side: m.active, phase: m.phase, at: entry.at || null, ...late, ...stage, ...entry, seq: state.logSeq };
  state.log.push(e);
  if (state.log.length > 300) state.log.splice(0, state.log.length - 300);
  return e;
}
const log = logEntry;

/* ---------- the action log: moves, rolls, placements, stratagems ---------- */

const MOVE_VERB = { move: "moves", charge: "charges", pile_in: "piles in", consolidate: "consolidates" };
const at = (u) => ({ x: round2(u.x), y: round2(u.y), angle: round2(u.angle ?? 0) });
const sameTurn = (e, t) => e.round === t.round && e.side === t.active && e.phase === t.phase;

/* One move entry per unit per phase and kind of move: written the first time the unit is seen away from its origin,
   then only its end point and distance change, so however many saves and adjustments a move takes, the phase ends
   with one entry per moved unit, in the order they first moved. Its start is fixed when written: an origin reset
   mid-phase (a lost model, a cleared measurement) does not move it. Back at its start, the entry goes. Nothing is
   logged before the game starts; deployment is logged as placements. */
export function recordMoves(state) {
  const t = state.turn;
  if (!t?.started || !Array.isArray(state.units)) return;
  state.log ??= [];
  for (const u of state.units) {
    if (u.locationState !== "deployed" || !u.origin) continue;
    const mode = u.moveMode || "move";
    const i = state.log.findIndex((e) => e.kind === "move" && String(e.unit) === String(u.id) && e.mode === mode && sameTurn(e, t));
    const e = i >= 0 ? state.log[i] : null;
    const from = e?.from || at(u.origin), start = e?.fromModels || (u.origin.models || []).map((p) => [round2(p.x), round2(p.y)]);
    const ms = (u.models || []).map((m) => modelCenter(u, m));
    const distance = round2(ms.length && ms.length === start.length ? Math.max(...ms.map((p, k) => Math.hypot(p.x - start[k][0], p.y - start[k][1]))) : Math.hypot(u.x - from.x, u.y - from.y));
    const to = at(u), still = distance < 0.05 && Math.abs(to.angle - from.angle) < 0.5;
    if (e) { if (still) state.log.splice(i, 1); else Object.assign(e, { name: u.name, to, distance }); }
    else if (!still) log(state, { kind: "move", unit: u.id, name: u.name, mode, from, fromModels: start, to, distance });
  }
}

/** Advance roll: the bonus inches, the Advanced effect, and a log entry with the die. */
export function rollAdvance(state, u, roll) {
  u.bonus = Number(roll);
  addEffect(state, u, { label: "Advanced", expires: "end_of_turn" });
  return log(state, { kind: "advance", unit: u.id, name: u.name, dice: [Number(roll)], allowance: allowance(u) });
}

/** Charge roll: moves so far are logged, the charge is measured from here, and the roll, target and reach are logged.
    The target is the declared one, else the nearest enemy on the table. A charge succeeds when the roll exceeds the
    straight-line distance between the closest models, ignoring terrain, and at least one model can make a legal move
    that ends within engagement range of the target. `reachable` checks the first condition; the path is the player's. */
export function rollCharge(state, u, dice, opts = {}) {
  recordMoves(state);
  const roll = dice.reduce((a, b) => a + Number(b), 0);
  resetOrigin(u, "charge"); u.bonus = roll - Number(u.move || 0);
  addEffect(state, u, { label: "Charged", expires: "end_of_turn" });
  const foes = (state.units || []).filter((v) => v.side !== u.side && isOnTable(v));
  const tgt = opts.target != null ? findUnit(state, opts.target) : foes.map((v) => ({ v, d: unitDistance(u, v) })).sort((a, b) => a.d - b.d)[0]?.v;
  const distance = tgt ? round2(unitDistance(u, tgt)) : null;
  return log(state, { kind: "charge", unit: u.id, name: u.name, dice: dice.map(Number), roll, allowance: allowance(u), target: tgt?.name ?? null, targetId: tgt?.id ?? null, distance, reachable: distance == null ? null : roll > distance + EPS });
}

/** Pile in or consolidate (mode "pile_in" / "consolidate"): a fresh 3-inch move with its own log entry. */
export function startPileIn(state, u, mode = "pile_in") {
  recordMoves(state);
  resetOrigin(u, mode); u.bonus = PILE_IN - Number(u.move || 0);
}

/** Spend CP on a stratagem and log what was used, on which unit. */
export function useStratagem(state, side, strat, u) {
  upgradeState(state);
  const sc = state.score[side], cp = Number(strat.cp || 0), cpFrom = Number(sc.cp || 0);
  if (cp > cpFrom) throw Error("Not enough CP: " + strat.name + " costs " + cp + ", " + sideName(state, side) + " has " + cpFrom);
  sc.cp = cpFrom - cp; sc.cpByRound[state.turn.round] = sc.cp;
  return log(state, { kind: "stratagem", side, name: strat.name, cp, unit: u?.id ?? null, unitName: u?.name ?? null, cpFrom, cpTo: sc.cp });
}

/** Stratagems used on any of the units `ids` in the current phase, with their text from `catalog` (by name). */
export function stratagemsUsedOn(state, ids, catalog = []) {
  const t = state?.turn || {}, want = new Set((ids || []).map(String));
  return (state?.log || []).filter((e) => e.kind === "stratagem" && e.unit != null && want.has(String(e.unit)) && e.round === t.round && e.side === t.active && e.phase === t.phase)
    .map((e) => { const c = (catalog || []).find((x) => x.name === e.name); return { name: e.name, summary: c?.summary || c?.text || "" }; });
}

const PLACE_ACTION = (from, to, u) =>
  to === "reserves" ? "reserves" : to === "embarked" ? "embark" : to === "undeployed" ? "undeploy"
  : from === "embarked" ? "disembark" : from === "undeployed" ? "deploy"
  : ["drop in", "quick arrival", "deploy reserves"].includes(canonicalArrival(u.arrivalMethod)) ? canonicalArrival(u.arrivalMethod) : "deploy reserves";

/* Called on the state about to be saved (or proposed), with the last saved state as prior. Logs moves, a placement
   for each unit whose location changed since prior, and, with opts.by, marks every entry added since prior as that
   actor's (an approved AI proposal: by "ai", with its note). Safe to call again with the same prior. */
export function recordSave(prior, next, opts = {}) {
  next.log ??= [];
  const since = Math.max(Number(prior?.logSeq) || 0, ...(prior?.log || []).map((e) => Number(e.seq) || 0));
  recordMoves(next);
  const before = new Map((prior?.units || []).map((u) => [String(u.id), u.locationState ?? "deployed"]));
  for (const u of next.units || []) {
    if (u.placing) continue; // mid-placement in the app: the saved state still has the unit where it was
    const from = before.get(String(u.id)), to = u.locationState ?? "deployed";
    const mine = (e) => e.kind === "placement" && String(e.unit) === String(u.id);
    if (from != null && from !== to && from !== "destroyed" && to !== "destroyed") {
      const action = PLACE_ACTION(from, to, u);
      const fields = { name: u.name, from, to, action, ...(to === "deployed" ? at(u) : {}), ...(to === "embarked" ? { transport: findUnit(next, u.transportId)?.name ?? null } : {}) };
      const done = next.log.find((e) => mine(e) && Number(e.seq) > since && e.from === from && e.to === to);
      if (done) Object.assign(done, fields); else log(next, { kind: "placement", unit: u.id, side: u.side, ...fields });
    } else if (to === "deployed" && !next.turn?.started) {
      const e = next.log.findLast?.(mine) ?? [...next.log].reverse().find(mine);
      if (e && e.to === "deployed" && (e.x !== round2(u.x) || e.y !== round2(u.y) || e.angle !== round2(u.angle ?? 0))) Object.assign(e, at(u));
    }
  }
  if (opts.by) {
    for (const e of next.log) if (Number(e.seq) > since) e.by = opts.by;
    if (opts.note != null && !next.log.some((e) => e.kind === "proposal" && Number(e.seq) > since)) log(next, { kind: "proposal", by: opts.by, note: String(opts.note).slice(0, 500) });
  }
  return next;
}

/** Log entries in next that prior lacks or that changed since (a move entry updated in place). */
export function revisionEntries(prior, next) {
  const seen = new Map((prior?.log || []).map((e) => [e.seq != null ? "#" + e.seq : JSON.stringify(e), JSON.stringify(e)]));
  return (next?.log || []).filter((e) => { const k = e.seq != null ? "#" + e.seq : JSON.stringify(e); return !seen.has(k) || seen.get(k) !== JSON.stringify(e); });
}

const inch = (n) => round2(Number(n) || 0) + "″";
const secondariesText = (c, state) => sideName(state, c.side) + " secondaries: " + (c.cards.length ? c.cards.map((x) => x.name + " (" + x.mode + ")" + (x.done ? " ✓" : "")).join(", ") : "none");
const PLACE_TEXT = { deploy: "deploys", reserves: "goes into reserves", embark: "embarks", disembark: "disembarks", undeploy: "is taken off the table", "deploy reserves": "arrives from reserves" };
const placeText = (action) => { const a = canonicalArrival(action), id = Object.keys(ARRIVAL).find((k) => ARRIVAL[k] === a); return id ? "arrives by " + label(id) : PLACE_TEXT[a]; };
/** When a log entry happened, for the game log: "Deployment", "Setup" or "R2 Grunts Shooting". */
export function entryMoment(e, state) {
  if (e.stage === "deployment") return "Deployment";
  if (e.stage === "setup") return "Setup";
  return "R" + (e.round ?? "?") + " " + sideName(state, e.side) + " " + (PHASE_LABEL[e.phase] || e.phase || "");
}
/** entryMoment for a whole log. Entries written before stages were recorded are placed by position: everything up to
    the end of deployment (or, without one, before the first phase change) happened before the battle. */
export function logMoments(log, state) {
  const list = log || [];
  let end = list.findIndex((e) => e.kind === "deployment_end");
  if (end < 0) { const ph = list.findIndex((e) => e.kind === "phase"); end = ph >= 0 ? ph - 1 : state?.turn?.started ? -1 : list.length - 1; }
  const start = list.findIndex((e) => e.kind === "deployment_start");
  return list.map((e, i) => (e.stage || i > end ? entryMoment(e, state) : start >= 0 && i < start ? "Setup" : "Deployment"));
}

/* An attack as one line: each step's target number, dice (a re-rolled die as "1→5") and result. */
const rolled = (dice, re) => { const was = new Map((re || []).map(([i, v]) => [i, v])); return "[" + (dice || []).map((d, i) => (was.has(i) ? was.get(i) + "→" + d : d)).join(", ") + "]"; };
function attackText(e, nm) {
  const parts = [], need = (n, on) => (n ?? on ?? "?") + "+";
  if (e.autoHit) parts.push("automatic, " + (e.hitCount ?? e.attacks ?? 0) + " hits");
  else if (e.hits?.length) {
    const extra = [e.hitExtra ? e.hitExtra + " extra" : null, e.autoWounds ? e.autoWounds + " auto-wounding" : null].filter(Boolean);
    parts.push("hit " + need(e.hitNeed, e.hitOn) + " " + rolled(e.hits, e.hitRe) + " = " + (e.hitCount ?? 0) + " hits" + (extra.length ? " (" + extra.join(", ") + ")" : ""));
  } else if (e.attacks != null) parts.push(e.attacks + " attacks");
  if (e.wounds?.length) parts.push("wound " + need(e.woundNeed, e.woundOn) + " " + rolled(e.wounds, e.woundRe) + " = " + (e.woundCount ?? 0) + " wounds" + (e.dev ? ", " + e.dev + " as mortal wounds" : ""));
  if (e.saves?.length) parts.push("save " + need(e.saveNeed, e.saveOn) + " " + rolled(e.saves) + " = " + (e.failed ?? 0) + " failed");
  else if (e.failed) parts.push("no save, " + e.failed + " failed");
  if (e.dmgDice?.length) parts.push("damage " + rolled(e.dmgDice));
  if (e.ignoreDice?.length) parts.push(label("ignoreWounds") + " " + e.ignoreOn + "+ " + rolled(e.ignoreDice));
  const dmg = (e.damage || []).reduce((a, b) => a + b, 0);
  if (dmg) parts.push(dmg + " damage");
  if (e.mortal) parts.push(e.mortal + " mortal");
  if (!dmg && !e.mortal) parts.push("no damage");
  else if (e.slain != null || e.removed != null) parts.push((e.slain ?? e.removed) + " slain" + (e.wiped || e.destroyed ? ", unit wiped out" : ""));
  return nm(e.attacker) + " · " + e.weapon + " → " + nm(e.target) + ": " + parts.join("; ");
}
/* Dice rolled with no purpose the app knows: plain D6/2D6/D3, or a batch against a target number. */
function diceText(e) {
  const d = e.dice || [];
  if (e.d3) return "D3 = " + Math.ceil(d[0] / 2);
  if (e.need) return d.length + " rolled, " + e.need + "+ " + rolled(d) + " = " + d.filter((x) => x >= e.need).length + " successes";
  return d.length === 1 ? "D6 = " + d[0] : d.join(" + ") + " = " + d.reduce((a, b) => a + b, 0);
}

/** One line describing a log entry, for captions and the game log. */
export function entryText(e, state) {
  const nm = (id, fallback) => findUnit(state || {}, id)?.name ?? fallback ?? "a unit";
  const side = (s) => sideName(state, s);
  const pre = e.by === "ai" && e.kind !== "proposal" ? "AI: " : "";
  const t = (() => {
    switch (e.kind) {
      case "move": return e.name + " " + (MOVE_VERB[e.mode] || "moves") + " " + inch(e.distance);
      case "advance": return e.name + " advances +" + inch(e.dice?.[0]) + " (allowance " + inch(e.allowance) + ")";
      case "charge": return e.name + " charge roll " + e.roll + " (" + (e.dice || []).join("+") + ")" + (e.target ? " at " + e.target + " " + inch(e.distance) + (e.reachable ? ", reachable" : ", short") : "");
      case "placement": return e.name + " " + (placeText(e.action) || e.action) + (e.action === "embark" && e.transport ? " in " + e.transport : "");
      case "stratagem": return side(e.side) + " use " + e.name + " (" + e.cp + "CP)" + (e.unitName ? " on " + e.unitName : "") + " · CP " + e.cpFrom + "→" + e.cpTo;
      case "attack": return attackText(e, nm);
      case "dice": return "Dice: " + diceText(e);
      case "nerve": return e.name + " " + label("nerveTest").toLowerCase() + " " + (e.dice || []).join(" + ") + " = " + (e.dice || []).reduce((a, b) => a + b, 0) + (e.ld != null ? " vs Ld " + e.ld + "+: " + (e.passed ? "passed" : label("shaken").toLowerCase()) : " (no Leadership on file)");
      case "damage": return e.name + " takes " + e.amount + " damage" + (e.removed ? ", " + e.removed + " model(s) removed" : "") + (e.destroyed ? ", destroyed" : "");
      case "casualties": return e.name + ": " + e.removed + " model(s) removed" + (e.models?.length ? ": " + e.models.join(", ") : "");
      case "destroyed": return e.name + " destroyed";
      case "revive": return e.name + ": a model is back";
      case "restored": return e.name + " back on the table";
      case "effect": return e.name + ": " + e.label;
      case "phase": case "phase_set": return "Round " + e.to?.round + " · " + side(e.to?.active) + " · " + (PHASE_LABEL[e.to?.phase] || e.to?.phase);
      case "score": return side(e.side) + " " + (e.mission ? "score " + e.mission : (e.score === "cp" ? "CP" : e.score) + " " + (e.delta > 0 ? "+" : "") + e.delta) + (e.reason ? " (" + e.reason + ")" : "");
      case "deployment_start": return "Deployment starts · attacker " + side(e.attacker);
      case "deployment_end": return "Deployment done · " + side(e.first) + " go first";
      case "gear": return e.name + ": " + (e.models || []).map((n) => "#" + n).join(", ") + " now carry " + ((e.gear || []).join(", ") || "nothing");
      case "secondary": return side(e.side) + " " + ({ remove: "put back", undiscard: "take back the discard of" }[e.action] || e.action) + " " + e.name + (e.action === "draw" || e.action === "choose" ? " (" + e.mode + ")" : "");
      case "proposal": return "AI proposal approved" + (e.modified ? " with the player's changes" : "") + (e.via === "chat" ? " in chat" : "") + (e.note ? ": " + e.note : "");
      default: return e.kind + (e.name ? " " + e.name : "");
    }
  })();
  return pre + t + (e.late ? " (added later)" : "");
}

/** Caption lines for one step of a replay: the entries the revision added, else what changed between the states. */
export function stepCaption(prior, next) {
  const lines = revisionEntries(prior, next).map((e) => entryText(e, next));
  if (lines.length) return lines;
  return describeChanges(prior, next).map((c) =>
    c.type === "moved" ? c.unit + " moved " + inch(c.distance)
    : c.type === "location" ? c.unit + ": " + c.from + " → " + c.to
    : c.type === "models" ? c.unit + ": " + c.from + " → " + c.to + " models"
    : c.type === "wounds" ? c.unit + ": wounds " + c.from + " → " + c.to
    : c.type === "effects" ? c.unit + ": " + (c.effects.join(", ") || "no effects")
    : c.type === "score" ? sideName(next, c.side) + " " + c.kind + " " + c.from + " → " + c.to
    : c.type === "added" ? c.unit + " added"
    : c.type === "secondaries" ? secondariesText(c, state)
    : c.text || c.type);
}

/* Rolling back to a point in the game. points: the game's effective revisions in order, each
   { revision, logSeq, turn, setup } (logSeq is the highest log entry number in that revision's state). */
/** The game as of log entry seq: the last save before a later entry was added (null if it isn't saved yet). */
export function revisionForEntry(points, seq) {
  seq = Number(seq);
  if (!(seq > 0)) return null;
  const n = (p) => Number(p.logSeq) || 0;
  const same = points.filter((p) => n(p) === seq);
  if (same.length) return same.at(-1).revision;
  return points.find((p) => n(p) > seq)?.revision ?? null;
}
/** The first save at a turn and phase ({round, active, phase}), or at the start of deployment ("deployment"). */
export function revisionForTurn(points, t) {
  const hit = t === "deployment" ? (p) => !!p.setup?.deploying
    : (p) => p.turn?.started && Number(p.turn.round) === Number(t.round) && p.turn.active === t.active && p.turn.phase === t.phase;
  return points.find(hit)?.revision ?? null;
}

/* ---------- rule look-up for any keyword or ability name ----------
   lib is data/rules.json (core glossary, army and detachment rules); opts.sheet adds that unit's datasheet abilities.
   Values are ignored ("Final Blast D3" is Final Blast, "Bane-Infantry 4+" is Bane-). A plain unit keyword
   (INFANTRY) has no rule of its own: it returns the rules that mention it. Texts are short paraphrases; source is the
   page with the full wording. */
export function findRule(lib, name, opts = {}) {
  const clean = String(name || "").replace(/^\[|\]$/g, "").trim();
  let base = /^anti-/i.test(clean) ? "Anti-" : clean;
  for (let k = 0; k < 2; k++) base = base.replace(/\s+(D\d+(\+\d+)?|\d+(\.\d+)?["″]?|\d+\+)$/i, "").trim();
  const is = (x) => normName(x) === normName(clean) || normName(x) === normName(base);
  const hit = (r, kind, source) => r && { name: r.name, kind: r.kind || kind, summary: r.summary || null, source: source || null };
  const core = (lib?.core || []).find((r) => is(r.name));
  if (core) return hit(core, "core", lib.sources?.core);
  for (const a of opts.sheet?.abilities || []) if (is(a.name) && a.summary) return hit(a, "datasheet", opts.sheet.source_url);
  for (const [f, v] of Object.entries(lib?.factions || {})) { const r = (v.army || []).find((x) => is(x.name)); if (r) return hit(r, "army", lib.sources?.[f]); }
  for (const [f, dets] of Object.entries(lib?.detachments || {})) for (const [det, r] of Object.entries(dets)) if (r && is(r.name)) return { ...hit(r, "detachment", lib.sources?.[f]), detachment: det };
  const word = new RegExp("\\b" + clean.replace(/[.*+?^${}()|[\]\\]/g, "\\$&") + "\\b", "i");
  const all = [...(lib?.core || []), ...Object.values(lib?.factions || {}).flatMap((v) => v.army || []), ...Object.values(lib?.detachments || {}).flatMap((d) => Object.values(d)), ...(opts.sheet?.abilities || [])];
  const mentions = [...new Set(all.filter((r) => r?.summary && word.test(r.summary)).map((r) => r.name))];
  return { name: clean, kind: "keyword", summary: null, mentions, source: lib?.sources?.core || null };
}

/** Split rule text into [{text}] and [{text, link}] parts: bracketed abilities ("[RUSH]", "[EXTRA HITS 1]"), core
    rule names with any value ("Shrug Off 5+"), and ALL-CAPS keywords ("GRUNT", "INFANTRY"). opts.self (the rule
    being shown) is not linked. */
export function ruleTokens(text, lib, opts = {}) {
  const s = String(text ?? ""), self = opts.self ? normName(String(opts.self).replace(/^\[|\]$/g, "")) : null;
  const names = (lib?.core || []).map((r) => r.name).filter((n) => n && !/-$/.test(n)).sort((a, b) => b.length - a.length);
  const esc = (x) => x.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  const re = new RegExp("\\[([^\\]]{2,40})\\]" + (names.length ? "|\\b(" + names.map(esc).join("|") + ")(\\s+(?:D\\d+(?:\\+\\d+)?|\\d+\\+|\\d+[\"″]|\\d+))?(?![\\w])" : "") + "|\\b([A-Z][A-Z'’]{2,}(?:-[A-Z]+)?)\\b", "gi");
  const out = []; let last = 0, m;
  while ((m = re.exec(s))) {
    let link = m[1] ?? (m[2] ? m[2] + (m[3] || "") : m[4]);
    if (m[4] && m[4] !== m[4].toUpperCase()) continue; // the keyword branch is case-sensitive: only ALL-CAPS words
    if (!link || (self && (normName(link) === self || normName(findRule(lib, link).name) === self))) continue;
    if (m.index > last) out.push({ text: s.slice(last, m.index) });
    out.push({ text: m[0], link: link.trim() });
    last = m.index + m[0].length;
  }
  if (last < s.length) out.push({ text: s.slice(last) });
  return out;
}

/** Default name for a branch made at this state: "<game> - from R2 Wardens Shooting". */
export function branchName(name, state) {
  const t = state?.turn || {}, base = String(name || "Game").replace(/ - from .*$/, "");
  const at2 = t.started ? "R" + t.round + " " + sideName(state, t.active) + " " + (PHASE_LABEL[t.phase] || t.phase) : state?.setup?.deploying ? "deployment" : "setup";
  return base + " - from " + at2;
}

/** Bookmarks for a replay's steps ([{state}]): armies entered (the step before deployment starts), deployment done,
    and the start of each player turn. */
export function replayBookmarks(steps) {
  const out = [], st = (i) => steps[i]?.state || {};
  const dep = steps.findIndex((s) => s.state?.setup?.deploying || s.state?.setup?.deployed || s.state?.turn?.started);
  if (dep > 0) out.push({ label: "Armies entered", index: dep - 1 });
  const done = steps.findIndex((s) => s.state?.setup?.deployed);
  if (done >= 0) out.push({ label: "Deployment done", index: done });
  let key = null;
  steps.forEach((s, i) => {
    const t = st(i).turn;
    if (!t?.started) return;
    const k = t.round + "|" + t.active;
    if (k !== key) { key = k; out.push({ label: "R" + t.round + " " + sideName(st(i), t.active), index: i }); }
  });
  return out;
}

/**
 * Apply wounds to a unit. Damage is allocated to already-wounded models first,
 * then to the lowest-index model (players can override with explicit indexes).
 * Returns {removed, remaining, destroyed}.
 */
export function applyWounds(state, u, amount, opts = {}) {
  upgradeUnit(u);
  let left = Math.max(0, Math.floor(Number(amount) || 0));
  const removed = [];
  let slain = 0;
  const W = (m) => Number(opts.wounds ?? maxWounds(u, m) ?? 1) || 1;
  u.models.forEach((m) => { if (m.wounds == null) m.wounds = W(m); });
  const perShot = opts.damage ? Math.max(1, Math.floor(opts.damage)) : null;
  // Slain models (marked, not yet removed) take no more damage; a wounded model takes it first.
  const pick = () => {
    if (Number.isInteger(opts.model) && u.models[opts.model] && !u.models[opts.model].slain) return opts.model;
    const wounded = u.models.findIndex((m) => !m.slain && m.wounds < W(m));
    if (wounded >= 0) return wounded;
    for (let i = u.models.length - 1; i >= 0; i--) if (!u.models[i].slain) return i;
    return -1;
  };
  // opts.defer: attacks resolve together, so a model reduced to 0 wounds is marked slain and stays until removed
  // (E.removeSlain, at the end of the attacking unit's activation or when the phase changes).
  const kill = (i) => { if (opts.defer) { u.models[i].slain = true; u.models[i].wounds = 0; slain++; } else removed.push(...removeModels(state, u, [i], { silent: true })); };
  if (perShot) {
    // amount = number of failed saves, each dealing perShot damage; excess is lost.
    for (let k = 0; k < left; k++) {
      const i = pick(); if (i < 0) break;
      const m = u.models[i];
      m.wounds -= perShot;
      if (m.wounds <= 0) kill(i);
    }
  } else {
    while (left > 0) {
      const i = pick(); if (i < 0) break;
      const m = u.models[i], take = Math.min(left, m.wounds);
      m.wounds -= take;
      left -= take;
      if (m.wounds <= 0) kill(i);
    }
  }
  const destroyed = !u.models.length;
  if (destroyed) destroyUnit(state, u, { silent: true });
  const remaining = u.models.filter((m) => !m.slain).length;
  log(state, { kind: "damage", unit: u.id, name: u.name, amount: Number(amount), damage: perShot, removed: removed.length, slain: slain || undefined, destroyed });
  return { removed: removed.length, slain, remaining, destroyed, wiped: !destroyed && remaining === 0 };
}
/** Remove a unit's slain models (logged as casualties; the unit is destroyed if none are left). */
export function removeSlain(state, u) {
  const idx = (u.models || []).map((m, i) => (m.slain ? i : -1)).filter((i) => i >= 0);
  return idx.length ? removeModels(state, u, idx) : [];
}
/** Units with models marked slain and not yet removed: [{unit, name, side, slain}]. */
export function pendingCasualties(state) {
  return (state.units || []).filter((u) => (u.models || []).some((m) => m.slain)).map((u) => ({ unit: u.id, name: u.name, side: u.side, slain: u.models.filter((m) => m.slain).length }));
}

export function healModel(u, index, amount = 1) {
  const m = u.models[index];
  if (!m) throw Error("Model not found");
  const W = maxWounds(u, m) || 1;
  m.wounds = Math.min(W, (m.wounds ?? W) + amount);
  return m.wounds;
}

/** Remove models by index (casualties). Keeps the removed models for revive/undo. */
export function removeModels(state, u, indexes, opts = {}) {
  upgradeUnit(u);
  const sorted = [...new Set(indexes.map(Number))].filter((i) => i >= 0 && i < u.models.length).sort((a, b) => b - a);
  const out = [];
  for (const i of sorted) {
    const [m] = u.models.splice(i, 1);
    if (u.origin?.models) u.origin.models.splice(i, 1);
    const c = { ...m, removedRound: state.turn?.round, removedPhase: state.turn?.phase }; delete c.slain;
    u.casualties.push(c);
    out.push(m);
  }
  u.modelCount = u.models.length;
  if (!opts.silent) {
    log(state, { kind: "casualties", unit: u.id, name: u.name, removed: out.length, models: [...out].sort((a, b) => a.mid - b.mid).map((m) => modelLabel(u, m)) });
    if (!u.models.length) destroyUnit(state, u, { silent: true });
  }
  return out;
}

/** Remove the models with these numbers (mid), chosen by the player or the AI. */
export function removeModelsById(state, u, mids) {
  upgradeUnit(u);
  const idx = [...new Set((mids || []).map(Number))].map((id) => {
    const i = u.models.findIndex((m) => m.mid === id);
    if (i < 0) throw Error("No model #" + id + " in " + u.name);
    return i;
  });
  return removeModels(state, u, idx);
}
export function removeModelCount(state, u, count) {
  // Remove from the back of the unit (furthest from the leader), the usual player choice.
  const n = Math.min(u.models.length, Math.max(0, Math.floor(count)));
  return removeModels(state, u, Array.from({ length: n }, (_, k) => u.models.length - 1 - k));
}

export function reviveModel(state, u) {
  const m = u.casualties?.pop();
  if (!m) throw Error("No casualties to return");
  delete m.removedRound; delete m.removedPhase;
  m.wounds = maxWounds(u, m) || Number(m.wounds) || 1;
  u.models.push(m);
  u.modelCount = u.models.length;
  if (u.locationState === "destroyed") u.locationState = u.destroyedFrom || "deployed";
  if (u.origin?.models) u.origin.models.push(modelCenter(u, m));
  log(state, { kind: "revive", unit: u.id, name: u.name });
  return m;
}

export function destroyUnit(state, u, opts = {}) {
  if (u.locationState !== "destroyed") u.destroyedFrom = u.locationState;
  // Destroying a transport destroys nothing else automatically; embarked units are flagged for emergency disembark.
  for (const v of state.units) if (String(v.transportId) === String(u.id) && v.locationState === "embarked") v.needsEmergencyDisembark = true;
  u.casualties ??= [];
  u.casualties.push(...u.models.map((m) => ({ ...m, removedRound: state.turn?.round, removedPhase: state.turn?.phase })));
  u.models = [];
  u.modelCount = 0;
  u.locationState = "destroyed";
  u.destroyedRound = state.turn?.round;
  u.destroyedBy = opts.by || null;
  // Leaders attached to a destroyed bodyguard become their own unit.
  for (const v of state.units) if (String(v.attachedTo) === String(u.id)) delete v.attachedTo;
  if (!opts.silent) log(state, { kind: "destroyed", unit: u.id, name: u.name });
  return u;
}

export function restoreUnit(state, u) {
  if (u.locationState !== "destroyed") return u;
  u.models = (u.casualties || []).map((m) => ({ ...m, wounds: maxWounds(u, m) || Number(m.wounds) || 1 }));
  u.models.forEach((m) => { delete m.removedRound; delete m.removedPhase; });
  u.casualties = [];
  u.modelCount = u.models.length;
  u.locationState = u.destroyedFrom || "deployed";
  delete u.destroyedRound;
  for (const v of state.units) if (String(v.transportId) === String(u.id)) delete v.needsEmergencyDisembark;
  resetOrigin(u);
  log(state, { kind: "restored", unit: u.id, name: u.name });
  return u;
}

/* ---------- effects ---------- */
// Effect: {id, label, kind:'buff'|'debuff'|'status', mods:{oc?, move?, hit?, wound?, save?, ...},
//          expires:'manual'|'end_of_phase'|'end_of_turn'|'end_of_round'|'start_of_your_command'|{round, phase, side}, from}

/** Common effects; `key` names a mechanic the engine checks, and its label comes from the vocabulary. */
export const quickEffects = () => [
  { label: "Advanced", kind: "status", expires: "end_of_turn" },
  { label: "Fell back", kind: "status", expires: "end_of_turn" },
  { label: "Remained stationary", kind: "status", expires: "end_of_turn" },
  { key: "shaken", label: label("shaken"), kind: "debuff", mods: { oc: 0 }, expires: "start_of_your_command" },
  { label: "Charged", kind: "status", expires: "end_of_turn" },
  { label: "Fights first", kind: "buff", expires: "end_of_turn" },
  { label: "Shot", kind: "status", expires: "end_of_phase" },
  { label: "Fought", kind: "status", expires: "end_of_phase" },
  { key: "hardToHit", label: label("hardToHit") + " / -1 to hit", kind: "buff", mods: { hit: -1 }, expires: "end_of_phase" },
  { label: "Cover +1 save", kind: "buff", mods: { save: 1 }, expires: "end_of_phase" },
];

let effectSeq = 0;
export function addEffect(state, u, effect) {
  upgradeUnit(u);
  const e = {
    id: effect.id || "e" + Date.now().toString(36) + (effectSeq++).toString(36),
    ...(effect.key ? { key: effect.key } : {}),
    label: String(effect.label || "Effect").slice(0, 60),
    kind: effect.kind || "status",
    mods: effect.mods || undefined,
    expires: effect.expires || "end_of_turn",
    side: u.side,
    round: state.turn?.round,
    phase: state.turn?.phase,
    owner: state.turn?.active,
    note: effect.note ? String(effect.note).slice(0, 200) : undefined,
  };
  u.effects = u.effects.filter((x) => x.label !== e.label);
  u.effects.push(e);
  log(state, { kind: "effect", unit: u.id, name: u.name, label: e.label });
  return e;
}

export function removeEffect(state, u, idOrLabel) {
  const before = u.effects?.length || 0;
  u.effects = (u.effects || []).filter((e) => e.id !== idOrLabel && e.label !== idOrLabel);
  return before - u.effects.length;
}

/** Whether a unit has an effect, by its mechanic key ("shaken") or its label. */
export const hasEffect = (u, name) => {
  const names = [String(name).toLowerCase(), String(label(name)).toLowerCase()];
  return (u.effects || []).some((e) => e.key === name || names.includes(String(e.label).toLowerCase()));
};

function expireEffects(state, moment) {
  // moment: {type:'phase_end'|'turn_end'|'round_end'|'command_start', side, round, phase}
  const expired = [];
  for (const u of state.units) {
    u.effects = (u.effects || []).filter((e) => {
      const x = e.expires;
      let gone = false;
      if (x === "end_of_phase") gone = moment.type === "phase_end" || moment.type === "turn_end";
      else if (x === "end_of_turn") gone = moment.type === "turn_end";
      else if (x === "end_of_round") gone = moment.type === "round_end";
      else if (x === "start_of_your_command") gone = moment.type === "command_start" && moment.side === u.side;
      else if (x && typeof x === "object") gone = (moment.round > x.round) || (moment.round === x.round && x.phase && PHASES.indexOf(moment.phase) > PHASES.indexOf(x.phase) && (!x.side || x.side === moment.side));
      if (gone) expired.push({ unit: u.name, label: e.label });
      return !gone;
    });
  }
  return expired;
}

/* ---------- turn structure ---------- */

/** Advance to the next phase. Ends turns and rounds automatically. Returns a summary. */
export function advancePhase(state, opts = {}) {
  upgradeState(state);
  recordMoves(state); // moves not yet saved are logged before this phase's origins go
  for (const u of state.units) if (u.models?.some((m) => m.slain)) removeSlain(state, u); // casualties still marked go now
  const t = state.turn;
  const from = { round: t.round, active: t.active, phase: t.phase };
  const expired = [];
  const i = PHASES.indexOf(t.phase);
  expired.push(...expireEffects(state, { type: "phase_end", side: t.active, round: t.round, phase: t.phase }));
  let turnEnded = false, roundEnded = false, gameOver = false;
  if (i < PHASES.length - 1) {
    t.phase = PHASES[i + 1];
  } else {
    turnEnded = true;
    expired.push(...expireEffects(state, { type: "turn_end", side: t.active, round: t.round, phase: t.phase }));
    if (t.active === t.first) {
      t.active = other(t.active);
    } else {
      roundEnded = true;
      expired.push(...expireEffects(state, { type: "round_end", side: t.active, round: t.round }));
      if (t.round >= (opts.maxRounds || RULESET.rounds)) gameOver = true;
      else { t.round += 1; t.active = t.first; }
    }
    t.phase = "command";
  }
  if (gameOver) { t.over = true; t.phase = "fight"; }
  if (t.phase === "command" && !gameOver) {
    expired.push(...expireEffects(state, { type: "command_start", side: t.active, round: t.round }));
    if (opts.autoCP !== false) for (const s of SIDES) state.score[s].cp = Number(state.score[s].cp || 0) + 1;
  }
  for (const s of SIDES) state.score[s].cpByRound[t.round] = state.score[s].cp;
  // Each phase starts with fresh movement origins; modifiers (advance, charge) clear.
  for (const u of state.units) { u.bonus = 0; delete u.moveMode; if (u.locationState === "deployed") resetOrigin(u); }
  t.started = true;
  log(state, { kind: "phase", from, to: { round: t.round, active: t.active, phase: t.phase }, expired: expired.length });
  return { from, to: { ...t }, turnEnded, roundEnded, gameOver, expired, prompts: phasePrompts(state) };
}

export function setPhase(state, { round, active, phase }) {
  upgradeState(state);
  recordMoves(state);
  if (round != null) state.turn.round = clamp(Math.floor(round), 1, 5);
  if (active && SIDES.includes(active)) state.turn.active = active;
  if (phase && PHASES.includes(phase)) state.turn.phase = phase;
  for (const u of state.units) { u.bonus = 0; delete u.moveMode; if (u.locationState === "deployed") resetOrigin(u); }
  log(state, { kind: "phase_set", to: { ...state.turn } });
  return state.turn;
}

/** Contextual reminders for the current phase (used by UI and MCP). */
export function phasePrompts(state) {
  const t = state.turn, p = [];
  const mine = state.units.filter((u) => u.side === t.active);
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
  if (t.phase === "fight") p.push("Pile in 3″, fight, consolidate 3″. End of turn scoring next.");
  if (t.phase === "fight") p.push("End-of-turn scoring happens when you end this phase.");
  return p;
}

export function belowHalf(u) {
  const start = (u.models?.length || 0) + (u.casualties?.length || 0);
  return start > 1 ? u.models.length * 2 < start : u.models.length === 1 && !!maxWounds(u, u.models[0]) && u.models[0].wounds * 2 < maxWounds(u, u.models[0]);
}

/* ---------- scoring ---------- */
// Per-round score sheet: score[side].sheet[round][key] = {n, vp, kind:'primary'|'secondary', mission, label, eob}
// Totals are always recomputed from the sheet (primary cap 45, secondary cap 45, battle-ready 10).
export const CAPS = { primary: 45, secondary: 45, painted: 10 };

export function conditionKey(kind, mission, index) { return (kind === "primary" ? "P|" : "S|") + mission + "|" + index; }
export const isCounter = (c) => !!(c.per_each || c.per);

export function setCondition(state, side, round, { kind, mission, index, vp, label, n, eob }) {
  upgradeState(state);
  const sc = state.score[side], r = String(round || state.turn.round);
  sc.sheet[r] ??= {};
  const key = conditionKey(kind, mission, index);
  const v = Math.max(0, Math.floor(Number(n) || 0));
  if (!v) delete sc.sheet[r][key];
  else sc.sheet[r][key] = { n: v, vp: Number(vp) || 0, kind, mission, label: label ? String(label).slice(0, 140) : undefined, eob: eob || undefined };
  recomputeScore(state, side);
  log(state, { kind: "score", side, score: kind, mission, n: v, round: Number(r) });
  return sc;
}

export function recomputeScore(state, side) {
  const sc = state.score[side];
  let p = 0, s2 = 0;
  for (const r of Object.keys(sc.sheet || {})) for (const e of Object.values(sc.sheet[r])) {
    const v = e.n * e.vp;
    if (e.kind === "primary") p += v; else s2 += v;
  }
  sc.primary = Math.max(0, Math.min(CAPS.primary, p));
  sc.secondary = Math.max(0, Math.min(CAPS.secondary, s2));
  return sc;
}

/** Manual adjustment (also used by the MCP 'score' op without a mission). */
export function addVP(state, side, kind, delta, reason) {
  upgradeState(state);
  if (!SIDES.includes(side)) throw Error("Unknown side");
  if (!["primary", "secondary", "cp"].includes(kind)) throw Error("kind must be primary, secondary or cp");
  const sc = state.score[side];
  if (kind === "cp") {
    sc.cp = Math.max(0, Number(sc.cp || 0) + Number(delta || 0));
    sc.cpByRound[state.turn.round] = sc.cp;
  } else {
    const r = String(moment(state).round);
    sc.sheet[r] ??= {};
    const key = (kind === "primary" ? "P|" : "S|") + "Adjustment|0";
    const cur = sc.sheet[r][key]?.n || 0;
    // adjustments are stored as n × 1 VP and may be negative in total
    const n = cur + Number(delta || 0);
    if (!n) delete sc.sheet[r][key]; else sc.sheet[r][key] = { n, vp: 1, kind, mission: "Adjustment" };
    recomputeScore(state, side);
  }
  sc.history.push({ round: moment(state).round, phase: moment(state).phase, kind, delta: Number(delta), reason: reason ? String(reason).slice(0, 120) : undefined });
  if (sc.history.length > 200) sc.history.shift();
  log(state, { kind: "score", side, score: kind, delta: Number(delta), reason });
  return { side, primary: sc.primary, secondary: sc.secondary, cp: sc.cp, total: vpTotal(sc) };
}

export function setPainted(state, side, on) { upgradeState(state); state.score[side].painted = !!on; return state.score[side]; }

/* One secondary mission card: draw or choose it (new name), mark it done or not (done), or discard it (remove).
   Logged, so the AI and replay see which cards a player had. */
export function setSecondary(state, side, c) {
  upgradeState(state);
  if (!SIDES.includes(side)) throw Error("Unknown side");
  const list = state.score[side].secondaries, name = String(c?.name || "").trim();
  if (!name) throw Error("Secondary name required");
  const i = list.findIndex((x) => x.name.toLowerCase() === name.toLowerCase());
  const entry = (action, card) => log(state, { kind: "secondary", side, name: card.name, mode: card.mode, action });
  if (c.remove) { // put back: chosen by mistake, as if never drawn
    if (i < 0) throw Error(name + " isn't an active secondary for " + sideName(state, side));
    const [gone] = list.splice(i, 1);
    return entry("remove", gone);
  }
  if (c.discard != null) { // discarded cards stay listed (they can't be drawn again)
    if (i < 0) throw Error(name + " isn't an active secondary for " + sideName(state, side));
    if (!!c.discard === !!list[i].discarded) return null;
    if (c.discard) list[i].discarded = true; else delete list[i].discarded;
    return entry(c.discard ? "discard" : "undiscard", list[i]);
  }
  if (i >= 0) {
    if (c.done == null || !!c.done === !!list[i].done) return null;
    list[i].done = !!c.done;
    return entry(c.done ? "complete" : "reopen", list[i]);
  }
  const card = { name, mode: c.mode === "fixed" ? "fixed" : "tactical", vp: Number(c.vp || 0), done: !!c.done };
  list.push(card);
  return entry(card.mode === "fixed" ? "choose" : "draw", card);
}
/** Draw a tactical secondary at random from the cards this side doesn't hold (held, scored or discarded). In the
    first battle round a card that must be redrawn then (catalog scoring.redraw "must_round1") goes back and another is
    drawn; one that can be redrawn ("can_round1") is drawn with canRedraw. Returns {name, canRedraw, redrawn} or null. */
export function drawSecondary(state, side, catalog, rng = Math.random) {
  upgradeState(state);
  const held = new Set(state.score[side].secondaries.map((c) => normName(c.name)));
  let pool = (catalog || []).filter((c) => !held.has(normName(c.mission_name)));
  const round1 = Number(moment(state).round) === 1, redrawn = [];
  for (;;) {
    if (!pool.length) return null;
    const card = pool[Math.min(pool.length - 1, Math.floor(rng() * pool.length))];
    if (round1 && card.scoring?.redraw === "must_round1" && pool.length > 1) { redrawn.push(card.mission_name); pool = pool.filter((c) => c !== card); continue; }
    setSecondary(state, side, { name: card.mission_name, mode: "tactical" });
    return { name: card.mission_name, canRedraw: round1 && card.scoring?.redraw === "can_round1", redrawn };
  }
}
export function setSecondaries(state, side, cards) {
  upgradeState(state);
  state.score[side].secondaries = (cards || []).slice(0, 6).map((c) => ({ name: String(c.name), mode: c.mode === "fixed" ? "fixed" : "tactical", vp: Number(c.vp || 0), done: !!c.done }));
  return state.score[side].secondaries;
}

/** Round-by-round summary rows for one side (like a mission scoresheet). */
export function scoreSummary(state, side, rounds = 5) {
  upgradeState(state);
  const sc = state.score[side];
  const rows = new Map();
  const row = (kind, label) => { const k = kind + "|" + label; if (!rows.has(k)) rows.set(k, { kind, label, cells: Array(rounds).fill(null), total: 0 }); return rows.get(k); };
  for (let r = 1; r <= rounds; r++) for (const e of Object.values(sc.sheet?.[r] || {})) {
    const rw = row(e.kind, e.eob ? "End of Battle" : e.mission);
    rw.cells[r - 1] = (rw.cells[r - 1] || 0) + e.n * e.vp;
    rw.total += e.n * e.vp;
  }
  const order = (x) => (x.kind === "primary" ? 0 : 1) * 1000 + (x.label === "End of Battle" ? 500 : 0) + (x.label === "Adjustment" ? 900 : 0);
  const list = [...rows.values()].sort((a, b) => order(a) - order(b) || a.label.localeCompare(b.label));
  for (const c of sc.secondaries || []) if (!list.some((x) => x.kind === "secondary" && x.label === c.name)) list.push({ kind: "secondary", label: c.name, cells: Array(rounds).fill(null), total: 0 });
  const cp = Array.from({ length: rounds }, (_, i) => (sc.cpByRound?.[i + 1] ?? null));
  return { side, primary: sc.primary, secondary: sc.secondary, painted: sc.painted ? CAPS.painted : 0, total: vpTotal(sc), caps: CAPS, rows: list, cp };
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
  return { ruins: uniq(ruins), areas, dense: uniq(dense), light: uniq(light), solid, low };
}

function polyBounds(poly) {
  let x0 = Infinity, y0 = Infinity, x1 = -Infinity, y1 = -Infinity;
  for (const [x, y] of poly) { x0 = Math.min(x0, x); y0 = Math.min(y0, y); x1 = Math.max(x1, x); y1 = Math.max(y1, y); }
  return { x0, y0, x1, y1 };
}
const center = (poly) => { const b = polyBounds(poly); return [(b.x0 + b.x1) / 2, (b.y0 + b.y1) / 2]; };

/* Line of sight (11th, 2D): sight lines run from any part of one footprint to any part of another.
 * A line is blocked by a terrain area only if it passes THROUGH it: enters from outside and leaves again.
 * Lines may start inside an area (shooting out) or end inside one (shooting in). Solid obstacles block any line touching them. */

const bboxHit = (b, p, q) => !(Math.max(p[0], q[0]) < b.x0 || Math.min(p[0], q[0]) > b.x1 || Math.max(p[1], q[1]) < b.y0 || Math.min(p[1], q[1]) > b.y1);
const areaList = (ctx) => (ctx._areas ??= (ctx.areas || ctx.ruins.map((r) => [r])).map((pieces) => {
  const bs = pieces.map(polyBounds);
  return { pieces, bs, b: { x0: Math.min(...bs.map((b) => b.x0)), y0: Math.min(...bs.map((b) => b.y0)), x1: Math.max(...bs.map((b) => b.x1)), y1: Math.max(...bs.map((b) => b.y1)) } };
}));
/** Inside-runs of p→q across every piece of one terrain area. */
const areaRuns = (a, p, q) => a.pieces.flatMap((poly, i) => (bboxHit(a.bs[i], p, q) ? insideRuns(p, q, poly) : []));
const solidList = (ctx) => (ctx._solids ??= ctx.solid.map((poly) => ({ poly, b: polyBounds(poly) })));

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

/** Why a sight line p→q is blocked ('terrain' | 'solid'), or null if it is clear. */
export function sightBlocked(ctx, p, q) {
  for (const s of solidList(ctx)) if (bboxHit(s.b, p, q) && segmentPolyIntersects(p, q, s.poly)) return "solid";
  for (const a of areaList(ctx)) {
    if (!bboxHit(a.b, p, q)) continue;
    const runs = areaRuns(a, p, q);
    // Blocked only when the line passes through the area: starts outside all its pieces and ends outside all of them.
    if (runs.length && !runs.some(([t0]) => t0 <= 1e-4) && !runs.some(([, t1]) => t1 >= 1 - 1e-4)) return "terrain";
  }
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
  for (const a of areaList(ctx)) {
    if (!bboxHit(a.b, p, q)) continue;
    const runs = areaRuns(a, p, q);
    if (!runs.length || runs.some(([t0]) => t0 <= 1e-6)) continue; // never entered, or we start inside it
    groups.push(runs);
    for (const [t0, t1] of runs) { cuts.add(t0); cuts.add(t1); }
  }
  const ts = [...cuts].filter((t) => t <= solidStop).concat(solidStop).sort((x, y) => x - y), out = [];
  for (let i = 0; i < ts.length - 1; i++) {
    const t0 = ts[i], t1 = ts[i + 1];
    if (t1 - t0 < 1e-6) continue;
    const m = (t0 + t1) / 2;
    // A point is hidden by an area if the ray entered that area earlier and the point is not inside one of its pieces.
    const hidden = groups.some((runs) => runs[0][0] < m && !runs.some(([a, b]) => a <= m && m <= b));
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
    const clearShot = sees.some((j) => !tCover[j]);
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
    note: "2D: sight runs base-to-base; terrain areas block lines passing through them. Cover is per firing model (all models it sees are in cover).",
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

/* ---------- objectives ---------- */

/**
 * 11th edition: an objective is the terrain area whose footprint holds the marker.
 * Each objective gets the rings of that area (MultiPolygon members); if no area
 * contains the marker, it falls back to a 3″ radius around the marker.
 */
export function objectivesFromFeatures(features = []) {
  const areas = features.filter((f) => f.feature_type === "terrain_area").map((f) => ({ id: f.feature_id, rings: rings(f.geometry) }));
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
export const overlapsAny = (poly, ringsList) => (ringsList || []).some((r) => polyDistance(poly, r) < EPS);

export function unitOC(u, opts = {}) {
  if (hasEffect(u, "shaken")) return 0;
  const mod = (u.effects || []).find((e) => e.mods && e.mods.oc != null);
  if (mod) return Number(mod.mods.oc);
  if (u.oc != null) return Number(u.oc);
  if (opts.datasheetOC != null) return Number(opts.datasheetOC);
  return u.vehicle ? 2 : 1;
}

/** Objective control: sums OC of models whose footprint overlaps the objective's terrain area (any overlap counts). */
export function objectiveControl(state, objectives, opts = {}) {
  const reach = (opts.range ?? OBJECTIVE_RANGE) + OBJECTIVE_MARKER_MM / 25.4 / 2;
  const prev = state.objectiveHolds || {};
  const result = objectives.map((o) => {
    const oc = { p1: 0, p2: 0 }, contributors = [];
    for (const u of state.units) {
      if (!isOnTable(u)) continue;
      const per = unitOC(u, opts);
      // Slain models waiting to be removed control nothing.
      const n = modelPolygons(u).filter((poly, i) => !u.models[i]?.slain && (o.rings ? overlapsAny(poly, o.rings) : pointPoly([o.x, o.y], poly) <= reach + EPS)).length;
      if (n) { oc[u.side] += n * per; contributors.push({ unit: u.name, side: u.side, models: n, oc: n * per }); }
    }
    let controller = oc.p1 > oc.p2 ? "p1" : oc.p2 > oc.p1 ? "p2" : null;
    // Sticky control (e.g. "remains under your control") can be set by marking the objective.
    if (!controller && prev[o.id]?.sticky && oc.p1 === 0 && oc.p2 === 0) controller = prev[o.id].side;
    return { id: o.id, kind: o.kind, x: round2(o.x), y: round2(o.y), area: o.area ?? null, method: o.rings ? "terrain area" : "3in radius (no area found)", oc, controller, contributors };
  });
  return { objectives: result, held: { p1: result.filter((r) => r.controller === "p1").length, p2: result.filter((r) => r.controller === "p2").length } };
}

/* ---------- coherency ---------- */

export function coherency(state, u) {
  const group = attachedGroup(state, u).filter(isOnTable);
  const polys = group.flatMap((v) => modelPolygons(v).map((poly, i) => ({ poly, label: v.name + " #" + (i + 1), slain: v.models[i]?.slain })).filter((x) => !x.slain));
  const n = polys.length;
  if (n < 2) return { ok: true, issues: [] };
  const need = n >= RULESET.coherency.bigUnit ? RULESET.coherency.bigUnitNeighbours : 1;
  const near = Array(n).fill(0);
  const issues = [];
  let worst = 0;
  for (let i = 0; i < n; i++)
    for (let j = i + 1; j < n; j++) {
      const d = polyDistance(polys[i].poly, polys[j].poly);
      if (d <= RULESET.coherency.range + EPS) { near[i]++; near[j]++; }
      worst = Math.max(worst, d);
    }
  const isolated = polys.filter((_, i) => near[i] < need).map((p) => p.label);
  if (isolated.length) issues.push("Needs " + need + " neighbour(s) within " + RULESET.coherency.range + "″: " + isolated.join(", "));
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
  const issues = [];
  const after = modelPolygons(u, x, y, angle);
  for (const poly of after) {
    for (const s of ctx.solid) if (polyDistance(poly, s) < EPS) { issues.push("Model would end on solid terrain"); break; }
    for (const s of ctx.low) if (polyDistance(poly, s) < EPS) { issues.push("Model would end on low terrain"); break; }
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

/* ---------- deployment zones ---------- */

export function deploymentZone(features, role) {
  const f = features.find((x) => x.feature_type === role + "_deployment");
  return f ? rings(f.geometry)[0] : null;
}

/** Unit wholly within its deployment zone? role = 'attacker'|'defender'. */
export function whollyWithin(u, zone, x = u.x, y = u.y, angle = u.angle ?? 0) {
  if (!zone) return null;
  return modelPolygons(u, x, y, angle).every((poly) => poly.every((p) => insidePoly(p, zone) || pointPoly(p, zone) < 0.02));
}

/** What is wrong with a unit's spot during deployment (it has no movement budget then): outside its deployment zone
 *  (when the zone is known), within 8" of an enemy model, overlapping another model, or out of coherency. */
export function deploymentIssues(state, u, zone, { coherent = true } = {}) {
  const out = [], p = { x: u.x, y: u.y, angle: u.angle ?? 0 };
  if (zone && whollyWithin(u, zone, p.x, p.y, p.angle) === false) out.push("not wholly within its deployment zone");
  const e = placementError(state, u, p, { action: "drop in", enemy: RULESET.reserves.enemyDistance });
  if (e) out.push(e);
  if (coherent) for (const i of coherency(state, u).issues) out.push(i);
  return out;
}
export function sideRole(setup, side) {
  return setup?.players?.[side]?.role || null;
}

/* ---------- placement checks (moved from the MCP) ---------- */

export function placementError(state, u, p, rule) {
  const W = Number(state.board?.width || 44), H = Number(state.board?.height || 60);
  const polys = modelPolygons(u, p.x, p.y, p.angle ?? u.angle ?? 0), points = polys.flat();
  if (points.some(([x, y]) => x < -EPS || x > W + EPS || y < -EPS || y > H + EPS)) return "All models must be on the battlefield.";
  const units = state.units;
  if (rule.action === "disembark") {
    const carrier = units.find((v) => String(v.id) === String(u.transportId) && v.locationState === "deployed");
    if (!carrier) return "Transport is not deployed.";
    const hull = modelPolygons(carrier);
    if (points.some((q) => Math.min(...hull.map((h) => pointPoly(q, h))) > rule.disembark + 1e-6)) return "Entire unit must be within " + rule.disembark + "″ of transport.";
    const er = rule.engage ?? ENGAGEMENT_RANGE;
    for (const v of units.filter((v) => v.side !== u.side && v.locationState === "deployed"))
      for (const a of polys) for (const b of modelPolygons(v)) if (polyDistance(a, b) < er - EPS) return "Within engagement range (" + er + "″) of " + v.name + ".";
  } else {
    if (rule.action === "deploy reserves" && ![(q) => q[0], (q) => W - q[0], (q) => q[1], (q) => H - q[1]].some((f) => points.every((q) => f(q) <= rule.edge + 1e-6)))
      return "Entire unit must be wholly within " + rule.edge + "″ of one battlefield edge.";
    for (const v of units.filter((v) => v.side !== u.side && v.locationState === "deployed"))
      for (const a of polys) for (const b of modelPolygons(v)) if (polyDistance(a, b) <= rule.enemy + EPS) return "Too close to " + v.name + " (must be more than " + rule.enemy + "″).";
  }
  for (const v of units.filter((v) => v.id !== u.id && v.locationState === "deployed"))
    for (const a of polys) for (const b of modelPolygons(v)) if (polyDistance(a, b) < EPS) return "Models overlap " + v.name + ".";
  return null;
}

/* ---------- datasheet matching ---------- */

/** Datasheet name aliases from the vocabulary ("truck" → "Test Gun Truck"), keyed like datasheetKey. */
const datasheetAlias = (n) => { for (const [k, v] of Object.entries(VOCAB?.aliases || {})) if (datasheetKey(k) === n) return datasheetKey(v); return n; };
export const datasheetKey = (n) => String(n || "").replace(/^(left|right|center|centre)\s+/i, "").replace(/\s*(—.*|×\s*\d+|x\s*\d+|\d+)$/i, "").replace(/^\d+\s+/, "").trim().toLowerCase();

/** Find the datasheet row for a unit by explicit link, name or alias. */
export function matchDatasheet(u, sheets) {
  if (!sheets?.length || !u) return null;
  if (u.datasheet) { const s = sheets.find((x) => x.slug === u.datasheet || x.name === u.datasheet); if (s) return s; }
  let n = datasheetAlias(datasheetKey(u.name));
  const plain = (x) => x.toLowerCase().replace(/[’']/g, "");
  return sheets.find((s) => s.name.toLowerCase() === n) || sheets.find((s) => plain(s.name) === plain(n)) || sheets.find((s) => n.length > 3 && s.name.toLowerCase().startsWith(n)) || null;
}

/** Fill unknown W, OC and keywords from a datasheet. Returns true if anything changed. */
export function applyDatasheet(u, s) {
  if (!s) return false;
  let changed = false;
  if (!u.datasheet) { u.datasheet = s.slug; changed = true; }
  const p = s.profiles?.[0];
  if (p && u.wounds == null && Number(p.W)) { u.wounds = Number(p.W); (u.models || []).forEach((m) => { if (m.wounds == null) m.wounds = u.wounds; }); changed = true; }
  // A Move of "-" (AIRCRAFT) has no allowance; older imports defaulted it to 6.
  if (p && statNum(p.M) == null && String(p.M ?? "").trim() !== "" && Number(u.move) === 6) { u.move = null; changed = true; }
  if (p && u.oc == null && p.OC != null && p.OC !== "-" && !isNaN(Number(p.OC))) { u.oc = Number(p.OC); changed = true; }
  if (!u.keywords?.length && s.keywords?.length) { u.keywords = s.keywords; changed = true; }
  // Older saves copied one W for the whole unit into every model. Once, models at that W become full under their
  // own datasheet line (a boss among grunts), so the lookup and the current wounds agree; damage taken is kept.
  if (!u.woundsFromSheet && (s.profiles || []).some((p) => statNum(p.W))) {
    for (const m of u.models || []) { const W = maxWounds(u, m, s); if (W && (m.wounds == null || Number(m.wounds) === Number(u.wounds))) m.wounds = W; delete m.W; }
    u.woundsFromSheet = true; changed = true;
  }
  if (applyFootprints(u, s)) changed = true;
  return changed;
}

/* ---------- compact summaries (for MCP / AI opponents) ---------- */

export function unitSummary(u, opts = {}) {
  const slain = (u.models || []).filter((m) => m.slain).length, alive = (u.models?.length || 0) - slain, lost = u.casualties?.length || 0;
  const s = {
    id: u.id, name: u.name, side: u.side, status: u.locationState,
    models: alive + "/" + (alive + slain + lost),
  };
  // Slain models wait on the table to be removed; they don't fight back, score or hold anything.
  if (slain) { s.slain = slain; if (!alive) s.allSlain = true; }
  if (u.locationState === "deployed") { s.x = round2(u.x); s.y = round2(u.y); if (u.vehicle && u.angle) s.angle = round2(u.angle); }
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

/** Nearest enemy units for each friendly unit (edge-to-edge). */
export function threatMap(state, side, limit = 3) {
  const mine = state.units.filter((u) => u.side === side && isOnTable(u));
  const theirs = state.units.filter((u) => u.side !== side && isOnTable(u));
  return mine.map((u) => ({
    id: u.id, name: u.name,
    nearest: theirs.map((v) => ({ id: v.id, name: v.name, d: round2(unitDistance(u, v)) })).sort((a, b) => a.d - b.d).slice(0, limit),
  }));
}

/* ---------- diffs between states (events feed) ---------- */

/* A game's saved history once undos and redos are applied. Each `undo` revision reverts the latest effective
   revision (it saved that revision's prior state again); each `redo` re-applies the latest undone one. Any other
   save ends the chance to redo. Undo next reverts effective.at(-1); redo next re-applies redoable.at(-1). */
export function savedHistory(events) {
  const effective = [], redoable = [];
  for (const e of events || []) {
    if (e.action === "undo") { if (effective.length) redoable.push(effective.pop()); }
    else if (e.action === "redo") { if (redoable.length) effective.push(redoable.pop()); }
    else { effective.push(Number(e.revision)); redoable.length = 0; }
  }
  return { effective, redoable };
}

/* Which revision a saved undo ("undo") or redo ("redo") applies to, given the game's events and the revision the
   table shows. The list must end at that revision: if it doesn't, the game moved on (or the list was cut short), and
   acting on it would write over a newer change. */
export function savedStepTarget(events, kind, baseRevision) {
  const last = events?.length ? Number(events.at(-1).revision) : 0;
  if (last !== Number(baseRevision)) return { error: "stale" };
  const h = savedHistory(events), revision = kind === "undo" ? h.effective.at(-1) : h.redoable.at(-1);
  return revision == null ? { error: "nothing" } : { revision };
}

export function describeChanges(prev, next) {
  const out = [];
  if (!prev || !next) return out;
  const pt = prev.turn || {}, nt = next.turn || {};
  if (pt.round !== nt.round || pt.active !== nt.active || pt.phase !== nt.phase)
    out.push({ type: "phase", text: "Round " + nt.round + " · " + sideName(next, nt.active) + " · " + (PHASE_LABEL[nt.phase] || nt.phase) });
  for (const s of SIDES) {
    const a = prev.score?.[s] || {}, b = next.score?.[s] || {};
    for (const k of ["primary", "secondary", "cp"]) if (Number(a[k] || 0) !== Number(b[k] || 0)) out.push({ type: "score", side: s, kind: k, from: Number(a[k] || 0), to: Number(b[k] || 0) });
    const cards = (x) => (x.secondaries || []).map((c) => ({ name: c.name, mode: c.mode, done: !!c.done }));
    if (JSON.stringify(cards(a)) !== JSON.stringify(cards(b))) out.push({ type: "secondaries", side: s, cards: cards(b) });
  }
  const pu = new Map((prev.units || []).map((u) => [String(u.id), u]));
  for (const u of next.units || []) {
    const o = pu.get(String(u.id));
    if (!o) { out.push({ type: "added", unit: u.name }); continue; }
    if (o.locationState !== u.locationState) out.push({ type: "location", unit: u.name, id: u.id, from: o.locationState, to: u.locationState });
    else if (u.locationState === "deployed" && (Math.abs(o.x - u.x) > 0.01 || Math.abs(o.y - u.y) > 0.01 || (o.angle || 0) !== (u.angle || 0)))
      out.push({ type: "moved", unit: u.name, id: u.id, from: [round2(o.x), round2(o.y)], to: [round2(u.x), round2(u.y)], distance: round2(Math.hypot(o.x - u.x, o.y - u.y)) });
    const om = o.models?.length || 0, nm = u.models?.length || 0;
    if (om !== nm) out.push({ type: "models", unit: u.name, id: u.id, from: om, to: nm });
    const ow = (o.models || []).reduce((s, m) => s + (m.wounds || 0), 0), nw = (u.models || []).reduce((s, m) => s + (m.wounds || 0), 0);
    if (om === nm && ow !== nw) out.push({ type: "wounds", unit: u.name, id: u.id, from: ow, to: nw });
    const oe = (o.effects || []).map((e) => e.label).sort().join("|"), ne = (u.effects || []).map((e) => e.label).sort().join("|");
    if (oe !== ne) out.push({ type: "effects", unit: u.name, id: u.id, effects: (u.effects || []).map((e) => e.label) });
  }
  return out;
}

/** Re-apply a proposal made against `base` onto `current` (the game moved on since). Takes from the proposal every unit
 *  and every other game field it changed, and appends the log entries it added. Returns { state } or, when the game
 *  changed something the proposal also changes, { conflicts: [names] }. Sizes filled in from datasheets don't count. */
export function rebaseProposal(base, proposed, current) {
  const plain = (u) => { if (!u) return "null"; const v = structuredClone(u); delete v.footprint; for (const m of v.models || []) delete m.footprint; return JSON.stringify(v); };
  const byId = (st) => new Map((st?.units || []).map((u) => [String(u.id), u]));
  const b = byId(base), c = byId(current), out = structuredClone(current), conflicts = [];
  for (const pu of proposed.units || []) {
    const id = String(pu.id), bu = b.get(id);
    if (plain(bu) === plain(pu)) continue;               // the proposal didn't touch this unit
    if (plain(bu) !== plain(c.get(id))) { conflicts.push(pu.name); continue; }
    const k = out.units.findIndex((u) => String(u.id) === id);
    if (k < 0) out.units.push(structuredClone(pu)); else out.units[k] = structuredClone(pu);
  }
  for (const key of Object.keys(proposed)) {
    if (["units", "log", "logSeq"].includes(key)) continue;
    const pb = JSON.stringify(base?.[key]), pp = JSON.stringify(proposed[key]);
    if (pb === pp) continue;
    if (pb !== JSON.stringify(current?.[key])) { conflicts.push(key); continue; }
    out[key] = structuredClone(proposed[key]);
  }
  if (conflicts.length) return { conflicts };
  const since = Math.max(Number(base?.logSeq) || 0, ...(base?.log || []).map((e) => Number(e.seq) || 0));
  for (const e of (proposed.log || []).filter((e) => Number(e.seq) > since)) logEntry(out, { ...e, seq: undefined });
  return { state: out };
}

/** Plain-language lines for the parts of a proposal the board can't show: going into reserves or a transport,
 *  score, phase and effects. Moves and arrivals on the table are left out (the board draws them). */
export function offTableChanges(prev, next) {
  const name = (id) => (next?.units || []).find((u) => String(u.id) === String(id))?.name;
  const where = (u, st) => (st === "embarked" ? "embarked in " + (name(u?.transportId) || "a transport") : st === "undeployed" ? "still to place" : st);
  const byName = new Map((next?.units || []).map((u) => [u.name, u]));
  const out = [];
  for (const c of describeChanges(prev, next)) {
    if (c.type === "moved" || (c.type === "location" && c.to === "deployed")) continue;
    if (c.type === "location") out.push(c.unit + ": " + where(null, c.from) + " → " + where(byName.get(c.unit), c.to));
    else if (c.type === "score") out.push(sideName(next, c.side) + " " + c.kind + " " + c.from + " → " + c.to);
    else if (c.type === "effects") out.push(c.unit + ": effects " + (c.effects.length ? c.effects.join(", ") : "cleared"));
    else if (c.type === "secondaries") out.push(secondariesText(c, next));
    else if (c.type === "models") out.push(c.unit + ": models " + c.from + " → " + c.to);
    else if (c.type === "wounds") out.push(c.unit + ": wounds " + c.from + " → " + c.to);
    else if (c.type === "phase" || c.type === "added") out.push(c.text || c.unit + " added");
  }
  return out;
}

// ───────────────────────── stratagems ─────────────────────────
export const STRAT_PHASES = ["command", "movement", "shooting", "charge", "fight", "any"];
export const STRAT_TAGS = ["offensive", "defensive", "utility"];
const upper = (x) => String(x || "").toUpperCase().replace(/[-_]+/g, " ").replace(/[’']/g, "'").trim();

/** Strat catalog faction for a datasheet: the vocabulary faction whose keywords it carries. */
const slug = (t) => String(t || "").trim().toLowerCase().replace(/\s+/g, "-");
/** The content's faction key for a faction name, key or alias; null if the vocabulary doesn't know it. */
function factionKey(name) {
  const n = slug(name);
  if (!n) return null;
  for (const [key, f] of Object.entries(VOCAB?.factions || {})) if (key === n || slug(f.name) === n || (f.aliases || []).map(slug).includes(n)) return key;
  return null;
}
/** The stratagem-catalog faction a player's army belongs to, from its imported list (null without one). */
export const sideFaction = (state, side) => { const r = state?.rosters?.[side]; return r ? factionKey(r.subfaction) || factionKey(r.faction) || slug(r.faction) || null : null; };
/** Strat catalog faction for a datasheet: the vocabulary faction whose keywords it has, else its own faction. */
export function stratFaction(sheet) {
  const fk = (sheet?.faction_keywords || []).map(upper);
  for (const [key, f] of Object.entries(VOCAB?.factions || {})) if ((f.keywords || []).some((k) => fk.includes(upper(k)))) return key;
  return factionKey(sheet?.faction) || sheet?.faction || null;
}

/** Keyword set used for stratagem targeting: keywords, faction keywords, and the datasheet name. */
export function stratKeywords(sheet, unit) {
  const set = new Set();
  for (const k of [...(sheet?.keywords || []), ...(sheet?.faction_keywords || []), ...(unit?.keywords || [])]) set.add(upper(k));
  if (sheet?.name) set.add(upper(sheet.name));
  if (sheet?.slug) set.add(upper(sheet.slug));
  return set;
}

/** True if a unit with keyword set `kw` may be targeted by stratagem `s`. */
export function stratEligible(s, kw) {
  if ((s.target_none || []).some((k) => kw.has(upper(k)))) return false;
  const any = s.target_any || [];
  return !any.length || any.some((g) => String(g).split("+").every((k) => kw.has(upper(k))));
}

/**
 * Filter a stratagem catalog.
 * opts: { sheet, unit, faction, detachment (string|array; core always kept), phase, turn ('yours'|'opponents'|'either'
 *   — 'yours' also matches 'either'), tags (string|array, any-of), q (free text over name/when/target/summary) }
 */
export function filterStratagems(strats, opts = {}) {
  const list = (v) => { const a = v == null ? [] : (Array.isArray(v) ? v : String(v).split(",")).map((x) => String(x).trim().toLowerCase()).filter(Boolean); return a.length ? a : null; };
  const dets = list(opts.detachment), tags = list(opts.tags), phase = opts.phase ? String(opts.phase).toLowerCase() : null;
  // A faction of null (no army list, no datasheet) means core stratagems only; leaving it out means every faction.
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
      const hay = [s.name, s.when_text, s.target_text, s.summary, s.detachment, ...(s.tags || [])].join(" ").toLowerCase();
      const esc = (w) => w.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
      if (!words.every((w) => (w.length <= 3 ? new RegExp(`(^|[^a-z0-9])${esc(w)}([^a-z0-9]|$)`).test(hay) : hay.includes(w)))) return false;
    }
    return true;
  }).sort((a, b) => STRAT_PHASES.indexOf(a.phases?.[0]) - STRAT_PHASES.indexOf(b.phases?.[0]) || (a.faction === "core") - (b.faction === "core") || a.name.localeCompare(b.name));
}

/** Turn relative to the viewing side: the side whose turn it is uses 'yours'. */
export const stratTurnFor = (state, side) => (state?.turn?.active ? (state.turn.active === side ? "yours" : "opponents") : null);

/** Compact one-line form for MCP output. */
export const stratLine = (s) => `${s.name} (${s.cp}CP, ${s.faction === "core" ? "Core" : s.detachment}; ${(s.phases || []).join("/")}, ${s.turn}; ${(s.tags || []).join("/")}) — WHEN ${s.when_text}. TARGET ${s.target_text}. ${s.summary}`;

// ───────────────────────── rule index: tags derived from rule text ─────────────────────────
/* Every rule (army, detachment, unit ability, core/weapon ability, stratagem) gets searchable tags:
 *  events     — game moments that should surface it (advance, fall_back, ingress, select_to_shoot, charge, …)
 *  conditions — states it depends on (shaken, below_half, on_objective, engaged, charged, …)
 *  affects    — what it changes (hit, wound, ap, damage, attacks, save, reroll, move, oc, …)
 *  phases / turn — when it applies.
 * Explicit tags in data are merged with ones derived from the text, so new rules need no special cases. */
const T = (re) => (txt) => re.test(txt);
export const RULE_VOCAB = {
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
    end_of_turn: T(/end of (the |your |your opponent's )?(turn|fight phase|shooting phase|movement phase)/i),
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
    damaged: T(/\bdamaged\b|wounds? remaining/i),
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
    precision: T(/precision/i), ignore_cover: T(/no benefit of cover|ignor\w* cover/i),
  },
};
const PHASE_OF_EVENT = { command_phase: "command", nerve_test: "command", normal_move: "movement", advance: "movement", fall_back: "movement", remain_stationary: "movement", ingress: "movement", disembark: "movement", embark: "movement", select_to_shoot: "shooting", charge: "charge", select_to_fight: "fight", pile_in: "fight", consolidate: "fight", deploy: "deployment" };

/** Turn from the rule's own wording: "your opponent's" → opponents, "your <phase>" → yours, otherwise either. */
export function turnFromText(txt) {
  if (/your opponent'?s (turn|command|movement|shooting|charge|fight)/i.test(txt)) return "opponents";
  if (/\byour (turn|command|movement|shooting|charge|fight) phase|\bin your (turn|command|movement|shooting|charge|fight)/i.test(txt)) return "yours";
  return "either";
}

/** Add derived tags to a rule {name, summary|text|when_text…}. Explicit arrays on the rule are kept and merged. */
export function tagRule(rule) {
  if (rule._tagged) return rule;
  const txt = [rule.name, rule.summary, rule.text, rule.when_text, rule.target_text].filter(Boolean).join(" ");
  const pick = (group) => [...new Set([...Object.entries(RULE_VOCAB[group]).filter(([, f]) => f(txt)).map(([k]) => k),
    ...Object.entries(PHRASES[group]).filter(([, re]) => re.test(txt)).map(([k]) => k)])];
  const merge = (a, b) => [...new Set([...(a || []), ...b])];
  rule.events = merge(rule.events, pick("events"));
  rule.conditions = merge(rule.conditions, pick("conditions"));
  rule.affects = merge(rule.affects, pick("affects"));
  const ph = rule.events.map((e) => PHASE_OF_EVENT[e]).filter(Boolean);
  rule.phases = merge(rule.phases?.length ? rule.phases : [], rule.phases?.length ? [] : ph.length ? ph : ["any"]);
  rule.turn ??= turnFromText(txt);
  rule._tagged = true;
  return rule;
}

/** Weapon-ability glossary entries for the keywords on a unit's weapons (e.g. VOLLEY 2 → Volley). */
export function weaponAbilityNames(sheet, kind) {
  const out = new Set();
  const lists = kind === "ranged" ? [sheet?.ranged] : kind === "melee" ? [sheet?.melee] : [sheet?.ranged, sheet?.melee];
  for (const w of lists.flatMap((l) => l || []))
    for (const k of w.kw || w.keywords || []) {
      const base = String(k).toUpperCase().replace(/[:(].*$/, "").replace(/\s+\d.*$/, "").replace(/\s+[A-Z+-]*\d\+?$/, "").trim();
      if (base.startsWith("ANTI")) out.add("Anti-"); else if (base) out.add(base);
    }
  return [...out];
}

/**
 * All rules that apply to a unit, tagged: its (and its attached units') abilities, matching core/weapon glossary
 * entries, army rules, the detachment rule and stratagems it can use.
 * lib: { rules (data/rules.json), strats, abilities (data/abilities.json units map) }, opts: { group:[sheets], detachment }
 */
export function rulesForUnit(lib, sheets, opts = {}) {
  const out = [], seen = new Set();
  const add = (r, src) => { const k = src + "|" + r.name; if (seen.has(k)) return; seen.add(k); out.push(tagRule({ ...r, source: src })); };
  const glossary = lib.rules?.core || [];
  const findCore = (name) => glossary.find((g) => String(name).toLowerCase().startsWith(g.name.toLowerCase().replace(/-$/, "")));
  const main = sheets[0];
  const faction = main ? stratFaction(main) : opts.faction;
  for (const s of sheets) {
    if (!s) continue;
    const full = lib.abilities?.[s.slug] || null;
    const abil = full ? full.map(([name, kind, summary]) => ({ name, kind, summary })) : s.abilities || [];
    for (const a of abil) {
      if (a.kind === "faction") continue; // army rules come from the faction list below
      const core = !a.summary && findCore(a.name);
      add({ name: a.name, kind: a.kind || "ability", summary: a.summary || core?.summary || "" , unit: s.name }, sheets.length > 1 ? s.name : "Unit");
    }
    for (const [kind, event, phase] of [["ranged", "select_to_shoot", "shooting"], ["melee", "select_to_fight", "fight"]])
      for (const w of weaponAbilityNames(s, kind)) {
        const g = findCore(w);
        if (!g) continue;
        const prev = out.find((r) => r.source === "Weapon" && r.name === g.name);
        if (prev) { prev.events = [...new Set([...prev.events, event])]; prev.phases = [...new Set([...prev.phases.filter((p) => p !== "any"), phase])]; continue; }
        add({ ...g, kind: "weapon", events: [event], phases: [phase], turn: g.name === "Heavy" ? "yours" : undefined }, "Weapon");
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

/** Filter tagged rules. q: { event, phase, turn ('yours'|'opponents'), condition, affects, text } (all optional, any-of within lists). */
export function queryRules(rules, q = {}) {
  const list = (v) => (v == null ? null : [].concat(v).filter(Boolean));
  const list2 = (v) => list(v)?.map(canonicalTag) ?? null;
  const ev = list2(q.event), co = list2(q.condition), af = list2(q.affects);
  const words = String(q.text || "").toLowerCase().split(/\s+/).filter(Boolean);
  return rules.filter((r) => {
    tagRule(r);
    if (ev && !r.events.some((e) => ev.includes(e))) return false;
    if (co && !r.conditions.some((c) => co.includes(c))) return false;
    if (af && !r.affects.some((a) => af.includes(a))) return false;
    if (q.phase && !(r.phases.includes(q.phase) || r.phases.includes("any"))) return false;
    if (q.turn && r.turn !== "either" && r.turn !== q.turn) return false;
    if (words.length) { const hay = [r.name, r.summary, r.when_text, r.target_text, r.source].join(" ").toLowerCase(); if (!words.every((w) => hay.includes(w))) return false; }
    return true;
  });
}

// ───────────────────────── army list import (the official army-builder app's text export) ─────────────────────────
export const normName = (s) => String(s || "").toLowerCase().replace(/[’‘`´]/g, "'").replace(/[–—]/g, "-").replace(/\s+/g, " ").trim();

/**
 * Parse the official app's text export. Keeps the raw text verbatim. Returns
 * { raw, name, points, faction, detachments[], mission, size, units[], meta, warnings[] }, where each unit is
 * { name, points, section, group (attached unit number|null), role, warlord, enhancement, groups:[{name,count,gear:[{name,count}]}] }.
 */
export function parseArmyList(raw) {
  const text = String(raw ?? "");
  const lines = text.replace(/\r\n?/g, "\n").split("\n").map((l) => {
    const norm = l.replace(/\t/g, "  ").replace(/ /g, " ");
    const body = norm.trim(), mark = body.match(/^([•·*◦▪‣○-])\s*/);
    // Nesting comes from indentation (app export) or from the bullet style (• then ◦ then ▪, e.g. third-party list builders).
    const depth = mark ? { "◦": 2, "○": 2, "▪": 4, "‣": 4 }[mark[1]] || 0 : 0;
    const indent = norm.length - norm.trimStart().length + depth;
    return { indent, bullet: !!mark, body: mark ? body.slice(mark[0].length).trim() : body };
  });
  const out = { raw: text, name: null, points: null, faction: null, subfaction: null, detachments: [], mission: null, size: null, units: [], meta: null, warnings: [] };
  const header = [];
  let section = null, group = null, unit = null, cur = null;
  // "Grunts (85 points)", "Captain120 Points", "Scrappers [40pts]", "Strike Force (2,000 Points)"
  const unitRe = /^(.+?)\s*(?:\((\d[\d,]*)\s*(?:points?|pts)\)|\[(\d[\d,]*)\s*(?:points?|pts)\]|(\d[\d,]*)\s*(?:points?|pts))$/i;
  const unitMatch = (b) => { const m = b.match(unitRe); return m && [m[0], m[1].trim(), String(m[2] || m[3] || m[4]).replace(/,/g, "")]; };
  const itemRe = /^(\d+)\s*x\s+(.+)$/i;
  const nextReal = (i) => { for (let j = i + 1; j < lines.length; j++) if (lines[j].body) return lines[j]; return null; };
  for (let i = 0; i < lines.length; i++) {
    const L = lines[i];
    if (!L.body) continue;
    if (/^exported with/i.test(L.body)) { out.meta = L.body; continue; }
    if (L.indent === 0 && !L.bullet) {
      const m = unitMatch(L.body);
      if (!out.name && m) { out.name = m[1]; out.points = +m[2]; continue; }
      if (/^attached units?$/i.test(L.body)) { section = "Attached Units"; group = null; unit = null; continue; }
      const ag = L.body.match(/^attached unit\s+(\d+)$/i);
      if (ag) { section = "Attached Units"; group = +ag[1]; unit = null; continue; }
      if (/^[A-Z][A-Z &/-]+$/.test(L.body) && L.body.length > 3) { section = L.body; group = null; unit = null; continue; }
      if (m && (section || out.units.length)) {
        unit = { name: m[1], points: +m[2], section, group, role: null, warlord: false, enhancement: null, groups: [], loose: [] };
        out.units.push(unit); cur = null; continue;
      }
      if (!section) { header.push(L.body); continue; }
      out.warnings.push("Unrecognised line: " + L.body);
      continue;
    }
    if (!unit) { out.warnings.push("Line outside a unit: " + L.body); continue; }
    let m;
    if ((m = L.body.match(/^attached as:\s*(.+)$/i))) { unit.role = m[1].replace(/\s*\(.*\)$/, "").trim().toLowerCase(); continue; }
    if (/^warlord$/i.test(L.body)) { unit.warlord = true; continue; }
    if ((m = L.body.match(/^enhancements?:\s*(.+?)(\s*\((upgrade|[^)]*)\))?$/i))) { unit.enhancement = m[1].trim(); continue; }
    if ((m = L.body.match(itemRe))) {
      const n = nextReal(i);
      if (L.bullet && n && n.bullet && n.indent > L.indent && itemRe.test(n.body)) {
        cur = { name: m[2].trim(), count: +m[1], indent: L.indent, gear: [] };
        unit.groups.push(cur);
      } else if (cur && L.indent > cur.indent) cur.gear.push({ name: m[2].trim(), count: +m[1] });
      else { cur = null; unit.loose.push({ name: m[2].trim(), count: +m[1] }); }
      continue;
    }
    out.warnings.push(unit.name + ": unrecognised line: " + L.body);
  }
  // header: faction, detachments "(N Detachment Points)", mission, size "(N points)"
  // Lines before the detachment line name the faction (and sub-faction, e.g. Wardens / Dark Wardens); after it, the mission.
  let afterDet = false;
  for (const h of header) {
    if (/detachment points?\)/i.test(h)) { afterDet = true; out.detachments = h.replace(/\s*\(\d+\s*detachment points?\)\s*$/i, "").split(/\s*,\s*(?:and\s+)?|\s+and\s+/i).map((s) => s.trim()).filter(Boolean); }
    else if (unitMatch(h)) out.size = unitMatch(h)[1];
    else if (!afterDet && !out.faction) out.faction = h;
    else if (!afterDet && !out.subfaction) out.subfaction = h;
    else if (!out.mission) out.mission = h;
  }
  for (const u of out.units) {
    if (!u.groups.length) u.groups.push({ name: u.name, count: 1, gear: u.loose });
    else if (u.loose.length) u.groups[0].gear.push(...u.loose);
    delete u.loose;
    for (const g of u.groups) delete g.indent;
  }
  if (!out.units.length) out.warnings.push("No units found — is this an official app text export?");
  return out;
}

/**
 * Per-model loadouts for one model group: gear whose count equals the model count goes to every model; the rest are
 * dealt one per model, rarest first, to different models (wrapping if there are more specials than models).
 */
export function inferLoadout(group) {
  const n = Math.max(1, group.count | 0);
  const models = Array.from({ length: n }, () => ({ kind: group.name, gear: [] }));
  const all = group.gear.filter((g) => g.count === n), some = group.gear.filter((g) => g.count !== n).sort((a, b) => a.count - b.count);
  let k = 0;
  for (const g of some) for (let c = 0; c < g.count; c++) models[k++ % n].gear.push(g.name);
  for (const m of models) m.gear.push(...all.map((g) => g.name));
  return models;
}
export const unitLoadout = (unit) => unit.groups.flatMap(inferLoadout);
export const rosterModelCount = (unit) => unit.groups.reduce((n, g) => n + g.count, 0);

/** Weapon profiles on a datasheet for an equipped item ("Combi-gun" → "Combi-gun - Rifle" and "- Flamer"). */
/* Does a carried item name this weapon profile? Exact, or the profile is the item plus a mode ("Smash Hammer -
   Hunter", "Kannon (frag)"). Failing that, a loose match ignoring spaces, punctuation and a plural "s", which list
   exports get wrong ("Frag storm Grenade launcher" for "Fragstorm Grenade Launchers"). */
const looseName = (s) => normName(s).replace(/[^a-z0-9]/g, "").replace(/s$/, "");
const profileBase = (p) => p.replace(/\s+(-|\().*$/, "");
function itemNames(item, profileName) {
  const n = normName(item), p = normName(profileName);
  return p === n || p.startsWith(n + " -") || p.startsWith(n + " (") || looseName(item) === looseName(profileBase(p));
}
export function profilesFor(sheet, item) {
  return [...(sheet?.ranged || []), ...(sheet?.melee || [])].filter((w) => itemNames(item, w.name));
}
/** Does model m carry weapon profile `profileName`? Models without a recorded loadout carry everything. */
export function modelCarries(m, profileName) {
  if (!Array.isArray(m?.gear)) return true;
  return m.gear.some((g) => itemNames(g, profileName));
}
/** Ranged/melee profiles carried by at least one model of the unit (all of them when no loadout is recorded). */
/** For each item a model carries, the datasheet weapon profiles it matches (none: wargear, or a name to fix). */
export function gearMatches(sheet, m) {
  return (m?.gear || []).map((item) => ({ item, profiles: profilesFor(sheet, item).map((w) => w.name) }));
}
/** Give the models with these numbers this gear (replacing what they had); logged. Fixes an import by hand. */
export function setModelGear(state, u, mids, gear) {
  upgradeUnit(u);
  const list = [...new Set((gear || []).map((g) => String(g).trim()).filter(Boolean))];
  const ms = [...new Set((mids || []).map(Number))].map((id) => u.models.find((m) => m.mid === id) || (() => { throw Error("No model #" + id + " in " + u.name); })());
  for (const m of ms) m.gear = [...list];
  log(state, { kind: "gear", unit: u.id, name: u.name, models: ms.map((m) => m.mid), gear: list });
  return ms;
}
/** Items in a unit's loadout that match no weapon profile on its datasheet (a wrong datasheet link, or wargear). */
export function unmatchedGear(u, sheet) {
  if (!sheet) return [];
  const items = [...new Set((u?.models || []).flatMap((m) => m.gear || []))];
  return items.filter((g) => !profilesFor(sheet, g).length);
}
export function equippedProfiles(sheet, u, kind = "ranged") {
  const list = sheet?.[kind] || [];
  if (!(u?.models || []).some((m) => Array.isArray(m.gear))) return list;
  return list.filter((w) => u.models.some((m) => modelCarries(m, w.name)));
}

/**
 * Plan how a parsed list maps onto a game: each roster unit gets its datasheet and, where one exists, the matching
 * unlinked game unit on that side (same datasheet, closest model count). Nothing is changed.
 */
export function rosterPlan(state, side, parsed, sheets) {
  // Prefer the list's own (sub-)faction when the same datasheet exists in several (e.g. Wardens and Dark Wardens).
  const slug = (x) => normName(x).replace(/[^a-z0-9]+/g, "-");
  const prefer = [parsed.subfaction, parsed.faction].filter(Boolean).map(slug);
  const rank = (s) => { const k = prefer.indexOf(s.faction); return k < 0 ? prefer.length : k; };
  const pool = sheets.slice().sort((a, b) => rank(a) - rank(b));
  const findSheet = (name) => {
    const key = (x) => normName(x).replace(/'/g, "");
    const n = key(name), base = n.replace(/\s+with\s+.*$/, "");   // "Assault Squad with heavy guns"
    for (const t of [n, base]) {
      const hit = pool.find((s) => key(s.name) === t) || pool.find((s) => key(s.slug.replace(/-/g, " ")) === t);
      if (hit) return hit;
    }
    return null;
  };
  const size = (u) => (u.models?.length || 0) + (u.casualties?.length || 0);
  const plan = parsed.units.map((ru, index) => {
    const sheet = findSheet(ru.name), count = rosterModelCount(ru), loadout = unitLoadout(ru), warnings = [];
    if (!sheet) warnings.push("No datasheet found for " + ru.name);
    const gear = [...new Set(loadout.flatMap((m) => m.gear))];
    const unknown = sheet ? gear.filter((g) => !profilesFor(sheet, g).length) : [];
    return { index, roster: ru, sheet, unit: null, count, loadout, otherGear: unknown, warnings };
  });
  // Link to existing game units: same datasheet, closest model count first (globally, so a 20-strong unit isn't
  // claimed by the wrong list entry), ties in list/game order.
  const pairs = [];
  for (const p of plan) if (p.sheet)
    (state.units || []).forEach((u, k) => { if (u.side === side && matchDatasheet(u, sheets)?.slug === p.sheet.slug) pairs.push({ p, u, d: Math.abs(size(u) - p.count), k }); });
  pairs.sort((a, b) => a.d - b.d || a.p.index - b.p.index || a.k - b.k);
  const used = new Set();
  for (const { p, u } of pairs) {
    if (p.unit || used.has(String(u.id))) continue;
    p.unit = u; used.add(String(u.id));
    if (size(u) !== p.count) p.warnings.push(u.name + " has " + size(u) + " models; list has " + p.count);
  }
  return plan;
}

/**
 * Apply a plan: write loadouts onto linked units (and optionally create the unmatched ones, undeployed), set attachments
 * for new units, record enhancement/warlord, store the list (raw text verbatim + parsed) in state.rosters[side] and the
 * detachments in setup. Returns { linked, created, skipped }.
 */
export function applyRoster(state, side, parsed, plan, opts = {}) {
  const res = { linked: [], created: [], skipped: [] };
  let nextId = Math.max(0, ...(state.units || []).map((u) => Number(u.id) || 0)) + 1;
  const nameCount = {};
  const byIndex = {};
  for (const p of plan) {
    const ru = p.roster;
    let u = p.unit;
    if (p.skip) { res.skipped.push(ru.name); continue; }
    if (!u && opts.create && p.sheet) {
      const same = plan.filter((q) => q.roster.name === ru.name).length;
      const used = new Set(state.units.map((x) => x.name));
      do nameCount[ru.name] = (nameCount[ru.name] || 0) + 1; while (same > 1 && used.has(ru.name + " " + nameCount[ru.name]));
      const prof = p.sheet.profiles?.[0] || {};
      let nm = same > 1 ? ru.name + " " + nameCount[ru.name] : ru.name;
      for (let k = 2; used.has(nm); k++) nm = ru.name + " " + k;
      u = { id: nextId++, name: nm, side, x: 22, y: 30, angle: 0, move: Number.isFinite(parseFloat(prof.M)) ? parseFloat(prof.M) : null, bonus: 0, spent: 0,
        vehicle: /VEHICLE|MONSTER/.test((p.sheet.keywords || []).join(" ")), locationState: "undeployed", datasheet: p.sheet.slug,
        models: p.loadout.map(() => ({ x: 0, y: 0, spent: 0 })), trail: [] };
      state.units.push(u); res.created.push(u);
    } else if (!u) { res.skipped.push(ru.name); continue; }
    else res.linked.push(u);
    if (p.sheet) u.datasheet = p.sheet.slug;
    const models = [...(u.models || []), ...(u.casualties || [])];
    p.loadout.forEach((lo, i) => { if (models[i]) { models[i].gear = [...lo.gear]; models[i].kind = lo.kind; } });
    if (p.sheet) applyFootprints(u, p.sheet);
    if (ru.enhancement) u.enhancement = ru.enhancement; else delete u.enhancement;
    if (ru.warlord) u.warlord = true; else delete u.warlord;
    u.rosterIndex = p.index;
    byIndex[p.index] = u;
  }
  // Attached units: leader/support → bodyguard, for units created here (existing attachments are left alone).
  for (const p of plan) {
    const ru = p.roster, u = byIndex[p.index];
    if (!u || ru.group == null || !["support", "leader"].includes(ru.role) || !res.created.includes(u)) continue;
    const bg = plan.find((q) => q.roster.group === ru.group && q.roster.role === "bodyguard");
    if (bg && byIndex[bg.index]) u.attachedTo = byIndex[bg.index].id;
  }
  state.rosters ??= {};
  state.rosters[side] = {
    raw: parsed.raw, name: parsed.name, points: parsed.points, faction: parsed.faction, subfaction: parsed.subfaction, detachments: parsed.detachments, mission: parsed.mission,
    size: parsed.size, meta: parsed.meta, importedAt: new Date().toISOString(),
    units: parsed.units.map((ru, i) => ({ ...ru, unitId: byIndex[i]?.id ?? null })),
  };
  if (parsed.detachments.length) setPlayerSetup(state, side, { detachment: parsed.detachments.join(", ") });
  const disposition = dispositionName(parsed.mission);
  if (disposition) setPlayerSetup(state, side, { disposition });
  return res;
}

/** "Test Horde, Test Gunline" → ["Test Horde","Test Gunline"] (11th allows several detachments). */
export const detachmentList = (d) => (Array.isArray(d) ? d : String(d || "").split(/\s*,\s*/)).map((x) => x.trim()).filter(Boolean);

// ───────────────────────── MCP readme: guidance attached to every tool result ─────────────────────────
const MOVE_TOOLS = ["propose_changes", "propose_move", "propose_location", "propose_deployment", "measure", "check_coherency"];
/** Tool groups a note can name instead of tool names. */
export const NOTE_TOOL_GROUPS = { move: MOVE_TOOLS, shoot: ["find_targets", "check_visibility", "propose_changes"], plan: ["get_turn_brief"], rules: ["search_rules", "get_stratagems", "get_datasheet"] };

export const PHASE_GUIDE = {
  deployment: { yours: "Deployment: get_map for zones; propose_deployment for the whole army; remember units that deploy forward or move before the battle, and units kept in reserves.", opponents: "Opponent deploying: note where their threats are." },
  command: { yours: "Command phase: CP gained; nerve tests for units below half strength; check command-phase abilities/stratagems (search_rules now=true) and what scores now (get_applicable_scoring).", opponents: "Opponent's Command phase: note their CP and any shaken units." },
  movement: { yours: "Movement: plan every move, then ONE propose_changes. Consider Advance, Fall Back, reserves arriving (more than 8″ from enemies), objectives (objective_control) and coherency; search_rules event=['normal_move','advance','ingress'] for unit tricks.", opponents: "Opponent's Movement: end-of-phase reactions (reaction fire, quick arrivals) — get_stratagems turn=opponents phase=movement." },
  shooting: { yours: "Shooting: for each unit find_targets (equipped weapons, per-model line of sight), then search_rules {unit, event:['select_to_shoot']} and get_stratagems now=true before proposing the damage you inflict.", opponents: "Opponent's Shooting: when your units are targeted consider defensive rules/stratagems (search_rules event=['targeted'] turn=opponents). The player applies damage to you." },
  charge: { yours: "Charge: charge roll 2D6 vs distance (enemies within 12″); check modifiers (search_rules event=['charge']) and the risk of reaction fire.", opponents: "Opponent's Charge: counter-charge / reaction fire options — get_stratagems phase=charge turn=opponents." },
  fight: { yours: "Fight: chargers fight first, then alternate; pile in and consolidate 3″; search_rules event=['select_to_fight'] and melee stratagems.", opponents: "Opponent's Fight: you still fight with engaged units in alternation; check melee and defensive stratagems." },
};
export const TOOL_GUIDE = {
  list_games: "Next: get_turn_brief(game_id, side). Record your plan with agent_notes so it is repeated in later results.",
  get_turn_brief: "Next: query only what you need (find_targets, search_rules, get_stratagems now=true), then stage everything in ONE propose_changes.",
  propose_changes: "Next: tell the player what you proposed and wait with get_events_since(since_revision). Never commit_move without explicit approval.",
  propose_move: "Next: tell the player and wait with get_events_since. Prefer one propose_changes per phase.",
  propose_location: "Next: tell the player and wait with get_events_since.",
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
  agent_notes: "Notes repeat in the readme of matching results. Scope with phases/tools/units/turns; empty scope = always.",
};

/** Does a saved note apply to this call? */
export function noteMatches(note, ctx) {
  const tools = (note.tools || []).flatMap((t) => NOTE_TOOL_GROUPS[t] || [t]);
  if (tools.length && !tools.includes(ctx.tool)) return false;
  if ((note.phases || []).length && !note.phases.includes(ctx.phase)) return false;
  if ((note.turns || []).length && ctx.turn && !note.turns.includes(ctx.turn)) return false;
  if ((note.units || []).length) {
    const names = (ctx.units || []).map((x) => normName(x));
    if (!note.units.some((u) => names.some((n) => n.includes(normName(u))))) return false;
  }
  return true;
}

/**
 * Short guidance lines for an MCP result: game status from the agent's side, its own matching notes (plan), phase
 * guidance and the usual next step after this tool. ctx: { tool, state?, side?, notes?, units? }.
 */
export function buildReadme(ctx) {
  const lines = [], st = ctx.state, t = st?.turn;
  const side = ctx.side || null;
  const turn = t && side ? (t.active === side ? "yours" : "opponents") : null;
  const dep = st && deploymentStatus(st);
  if (dep?.active && Array.isArray(st.units)) {
    const nm = (x) => sideName(st, x);
    lines.push(`Deployment · ${nm(dep.attacker)} attacker, ${nm(dep.defender)} defender${side ? " · you are " + nm(side) + " (" + side + ")" : ""}`);
    const empty = side ? (dep.emptyTransports?.[side] || []).map((id) => st.units.find((u) => u.id === id)?.name).filter(Boolean) : [];
    if (empty.length) lines.push("Dedicated transport(s) with no unit embarked: " + empty.join(", ") + ". Each must start with a unit embarked (location action 'embark', transport_id).");
    if (dep.done) lines.push("All units placed; players roll off in the app for the first turn (highest goes first).");
    else if (side && dep.next === side) lines.push(`Your turn to place ONE unit (${dep.remaining[side].length} left): propose_deployment {unit, action:'deploy', x, y} wholly inside your deployment zone (or action:'reserves'), then wait for approval. TITANIC units count as two placements.`);
    else lines.push(`${nm(dep.next)} places next (${dep.remaining[dep.next]?.length ?? 0} left)` + (side ? "; wait with get_events_since." : "."));
  } else if (t) lines.push(`Round ${t.round} · ${sideName(st, t.active)} turn · ${PHASE_LABEL[t.phase] || t.phase}${side ? " · you are " + sideName(st, side) + " (" + (turn === "yours" ? "your turn" : "opponent's turn") + ")" : ""}`);
  const notes = (ctx.notes || []).filter((n) => noteMatches(n, { tool: ctx.tool, phase: t?.phase, turn, units: ctx.units }));
  for (const n of notes) lines.push("📌 " + n.text);
  const g = t && !dep?.active && PHASE_GUIDE[t.phase];
  if (g && (turn || t.active)) lines.push(g[turn || "yours"]);
  if (TOOL_GUIDE[ctx.tool]) lines.push(TOOL_GUIDE[ctx.tool]);
  if (st && !(ctx.notes || []).length && ["get_turn_brief", "list_games"].includes(ctx.tool)) lines.push("Tip: save your strategy with agent_notes (e.g. {text:'Push the top flank', tools:['move']}) and it will be repeated when relevant.");
  return lines;
}

/* ---------- attack sequence: hit → wound → save → damage → ignored wounds ----------
 * Pure helpers used by the app's Fire dialog. They suggest numbers from the weapon and target profiles; the player
 * can override every count and target value, so anything a rule changes that isn't modelled here is a quick edit. */
export function parseDice(expr) {
  const s = String(expr ?? "").trim().toUpperCase().replace(/\s+/g, "");
  if (!s || s === "-") return null;
  const m = s.match(/^(\d*)D(\d+)(?:\+(\d+))?$/);
  if (m) return { n: Number(m[1] || 1), sides: Number(m[2]), plus: Number(m[3] || 0) };
  const k = s.match(/^\d+$/);
  return k ? { n: 0, sides: 0, plus: Number(s) } : null;
}
export const diceFixed = (expr) => { const d = parseDice(expr); return d && !d.n ? d.plus : null; };
export function rollDice(n, sides = 6, rng = Math.random) { return Array.from({ length: Math.max(0, n | 0) }, () => 1 + Math.floor(rng() * sides)); }
export function rollExpr(expr, rng = Math.random) {
  const d = parseDice(expr);
  if (!d) return { dice: [], total: 0 };
  const dice = rollDice(d.n, d.sides, rng);
  return { dice, sides: d.sides, total: dice.reduce((a, b) => a + b, 0) + d.plus };
}
const num = (v) => { const n = parseInt(String(v ?? "").replace(/[^\d-]/g, ""), 10); return Number.isFinite(n) ? n : null; };
// Keyword conditions like "SURE KILL: non-MONSTER/VEHICLE" apply only when the target matches.
function kwApplies(cond, targetKw) {
  if (!cond) return true;
  const neg = /^non-/i.test(cond), list = cond.replace(/^non-/i, "").split("/").map((x) => x.trim().toUpperCase());
  const has = list.some((k) => targetKw.includes(k));
  return neg ? !has : has;
}
/** Parse a weapon's keywords against a target's keywords: { <effect id>: true | value, critWoundsVs: [{keyword, on}] }. */
export function weaponRules(w, targetKeywords = []) {
  const tk = targetKeywords.map((k) => String(k).toUpperCase()), out = { critWoundsVs: [] };
  for (const raw of w?.kw || w?.keywords || []) {
    const [head, cond] = String(raw).split(/:\s*/);
    if (!kwApplies(cond, tk)) continue;
    const e = keywordEffect(head);
    if (!e) continue;
    if (e.effect === "critWoundsVs") { if (e.value.keyword.split("/").some((x) => tk.includes(x.trim()))) out.critWoundsVs.push(e.value); }
    else if (e.effect === "perFiveAttacks") out.perFiveAttacks = Number(e.value === true ? 1 : e.value) || 1;
    else out[e.effect] = e.value;
  }
  return out;
}
export function woundTarget(S, T) {
  S = num(S); T = num(T);
  if (S == null || T == null) return 4;
  return S >= 2 * T ? 2 : S > T ? 3 : S === T ? 4 : S * 2 <= T ? 6 : 5;
}
/** The best ignore-wounds roll a unit has, from its abilities and effects, read through the vocabulary's name for it. */
export function ignoreWoundsOn(sheet, unit) {
  const names = KW.filter((x) => x.effect === "ignoreWounds").map((x) => x.name.replace(/[.*+?^${}()|[\]\\]/g, "\\$&"));
  if (!names.length) return null;
  const re = new RegExp("(?:" + names.join("|") + ")\\s*(\\d)\\+", "gi");
  const texts = [...(sheet?.abilities || []).map((a) => (a.name || "") + " " + (a.summary || a.text || "")), ...(unit?.effects || []).map((e) => e.label || "")];
  let best = null;
  for (const t of texts) for (const m of t.matchAll(re)) best = Math.min(best ?? 7, Number(m[1]));
  return best;
}
/**
 * Suggested numbers for one weapon firing at one target.
 * opts: { instances, halfInstances, cover, heavyBonus, halfRange }
 */
export function attackSetup(w, targetSheet, target, opts = {}) {
  const tKw = [...(targetSheet?.keywords || []), ...(targetSheet?.faction_keywords || [])];
  const r = weaponRules(w, tKw), p = targetSheet?.profiles?.[0] || {};
  const inst = Math.max(0, opts.instances ?? 1), half = Math.min(inst, opts.halfInstances ?? 0);
  const models = target?.models?.length ?? 0;
  const perInst = diceFixed(w.A), rapid = r.halfRangeAttacks ? diceFixed(r.halfRangeAttacks) ?? 1 : 0;
  const bonus = (r.perFiveAttacks ? r.perFiveAttacks * Math.floor(models / 5) * inst : 0) + rapid * half;
  const attacksExpr = perInst == null ? String(w.A) : null;           // variable attacks (e.g. D6) are rolled per weapon
  const attacks = perInst == null ? null : perInst * inst + bonus;
  const cover = !!opts.cover && !r.ignoreCover;
  let hitOn = r.autoHit ? null : num(w.BS ?? w.WS);
  if (hitOn != null) hitOn = Math.min(6, Math.max(2, hitOn + (cover ? 1 : 0) - (opts.heavyBonus && r.stationaryHit ? 1 : 0)));
  const T = num(p.T), Sv = num(p.Sv), inv = num(p.invuln), AP = Math.abs(num(w.AP) || 0);
  const armour = Sv == null ? null : Sv + AP;
  const saveOn = [armour, inv].filter((x) => x != null).reduce((a, b) => Math.min(a, b), 7);
  const halfRangeDamageOn = r.halfRangeDamage && (opts.halfRange ?? half > 0);
  return {
    rules: r, instances: inst, bonus, attacks, attacksExpr,
    hitOn, cover, critHitOn: 6,
    woundOn: woundTarget(w.S, T), critWoundOn: Math.min(6, ...r.critWoundsVs.map((a) => a.on)),
    saveOn, saveKind: inv != null && inv <= (armour ?? 7) ? "invulnerable" : "armour", T, Sv, invuln: inv,
    damage: String(w.D ?? "1") + (halfRangeDamageOn ? "+" + r.halfRangeDamage : ""), ignoreOn: ignoreWoundsOn(targetSheet, target),
  };
}
/** Hit rolls → hits to roll wounds for, auto-wounds, critical hits. */
export function hitOutcome(rolls, hitOn, rules = {}) {
  let hits = 0, crits = 0;
  for (const d of rolls) { if (d === 6) crits++; if (d !== 1 && (d >= hitOn || d === 6)) hits++; }
  const extra = rules.critExtraHits ? crits * (diceFixed(rules.critExtraHits) ?? 1) : 0;
  const auto = rules.critAutoWound ? crits : 0;
  return { hits: hits + extra, crits, extra, autoWounds: auto, toWound: hits + extra - auto };
}
export function woundOutcome(rolls, woundOn, critOn = 6, rules = {}) {
  let wounds = 0, crits = 0;
  for (const d of rolls) { const crit = d >= critOn; if (crit) crits++; if (d !== 1 && (d >= woundOn || crit)) wounds++; }
  const dev = rules.critMortals ? crits : 0;
  return { wounds: wounds - dev, crits, critMortals: dev };
}
/**
 * Damage per allocation for one attack: `saves` for failed saves, `dev` for critical wounds that became mortal wounds (each its weapon's D as
 * mortal wounds, applied one allocation per wound). A fixed D needs no rolls; a dice D takes one rolled total per
 * allocation from `rolled` (failed saves first, then those mortal wounds), or returns null until they are rolled.
 */
export function attackDamages(failed, dev, expr, rolled) {
  const fixed = diceFixed(expr);
  if (fixed != null) return { saves: Array(failed).fill(fixed), dev: Array(dev).fill(fixed) };
  if (!Array.isArray(rolled) || rolled.length !== failed + dev) return null;
  const totals = rolled.map((r) => (typeof r === "number" ? r : r.total));
  return { saves: totals.slice(0, failed), dev: totals.slice(failed) };
}
/* ---------- attack steps from dice: each takes the rolled dice and the modifiers in force; modifiers to a roll are
   capped at +1/-1, an unmodified 1 always fails, and a critical (6, or less with an ability) always succeeds ---------- */
export function hitStep(rolls, o = {}) {
  if (o.autoHit) { const n = Number(o.attacks ?? rolls.length) || 0; return { ok: [], crits: 0, extra: 0, autoWounds: 0, hits: n, toWound: n }; }
  const crit = o.critOn ?? RULESET.critOn, mod = clampPm1(o.mod);
  const ok = rolls.map((d) => d !== 1 && (d >= crit || d + mod >= o.hitOn));
  const crits = rolls.filter((d) => d >= crit).length, hits = ok.filter(Boolean).length;
  const extra = o.critExtraHits ? crits * (diceFixed(o.critExtraHits) ?? 1) : 0, autoWounds = o.critAutoWound ? crits : 0;
  return { ok, crits, extra, autoWounds, hits: hits + extra, toWound: hits + extra - autoWounds };
}
export function woundStep(rolls, o = {}) {
  const crit = o.critOn ?? RULESET.critOn, mod = clampPm1(o.mod);
  const ok = rolls.map((d) => d !== 1 && (d >= crit || d + mod >= o.woundOn));
  const crits = rolls.filter((d) => d >= crit).length, critMortals = o.critMortals ? crits : 0;
  return { ok, crits, critMortals, wounds: ok.filter(Boolean).length - critMortals };
}
export function saveStep(rolls, o = {}) {
  const mod = clampPm1(o.mod), ok = rolls.map((d) => d !== 1 && d + mod >= (o.saveOn ?? 7));
  return { ok, failed: ok.filter((x) => !x).length };
}
/** Which dice a re-roll applies to: "ones", or "fails" (those that miss target after the modifier; a 6 never). */
export function rerollIndexes(rolls, o = {}) {
  const mod = clampPm1(o.mod);
  return rolls.map((d, i) => [d, i]).filter(([d]) => (o.mode === "ones" ? d === 1 : o.mode === "fails" ? d === 1 || (d < 6 && d + mod < o.target) : false)).map(([, i]) => i);
}

/* ---------- rules that change an attack ----------
   ruleCondition reads what a rule's own wording asks for and checks what it can against the attack: the phase and whose
   turn, ranged or melee, a leader leading its unit, half range, target keywords, a unit that remained stationary,
   advanced or charged (from its effects). ok is false when a checked clause fails; otherwise `when` is the first clause
   the engine can't check (null when there is none). */
const UNCHECKED = /\b(if|while|unless|until|whilst|wholly within|within \d|within range|objective|shaken|below (?:its )?(?:starting|half)|destroyed|once per|selected|greater than|less than|more than|lower than|higher than|strength|toughness|characteristic|engagement range|visible)\b/i;
export const UNCHECKED_SOURCE = UNCHECKED.source;
export function ruleCondition(text, ctx = {}) {
  let t = " " + String(text || "").replace(/\s+/g, " ") + " ";
  const no = { ok: false, when: null }, cut = (m) => { t = t.replace(m, " "); }, open = [];
  const turn = ctx.turn, side = ctx.side, mine = turn?.active && side ? turn.active === side : null;
  let m;
  if ((m = t.match(/\b(?:in|during) (your opponent's|your|either player's|each|the) (command|movement|shooting|charge|fight) phase\b/i))) {
    if (turn?.phase) {
      if (turn.phase !== m[2].toLowerCase()) return no;
      if (/^your$/i.test(m[1]) && mine === false) return no;
      if (/opponent/i.test(m[1]) && mine === true) return no;
      cut(m[0]);
    }
  }
  if (/\branged attacks?\b/i.test(t) && !/\bmelee\b/i.test(t) && ctx.melee) return no;
  if (/\bmelee attacks?\b/i.test(t) && !/\branged\b/i.test(t) && ctx.melee === false) return no;
  if ((m = t.match(/\bwhile this model is leading a unit\b/i))) { if (!ctx.leading) return no; cut(m[0]); }
  if ((m = t.match(/\buntil the end of the (?:phase|turn)\b/i)) && ctx.used) cut(m[0]);
  if ((m = t.match(/\b(?:made )?within half range\b/i))) { if (ctx.halfRange === false) return no; if (ctx.halfRange) cut(m[0]); else open.push("within half range"); }
  if ((m = t.match(/\b(?:targets?|targeting|against) (?:an? |one )?((?:[A-Z][A-Z-]+ )*[A-Z][A-Z-]+(?: (?:or|and) (?:[A-Z][A-Z-]+ )*[A-Z][A-Z-]+)*) units?\b/))) {
    const want = m[1].split(/ (?:or|and) /).map((x) => x.trim().toUpperCase()), have = (ctx.targetKeywords || []).map((x) => String(x).toUpperCase());
    if (have.length) { if (!want.some((k) => have.includes(k))) return no; cut(m[0]); } else open.push("the target is " + want.join(" or "));
  }
  const eff = (label) => (ctx.attacker?.effects || []).some((e) => String(e.label).toLowerCase() === label);
  for (const [re, label] of [[/\b(?:if|while) this unit (?:remained stationary|did not move)[^,.]*/i, "remained stationary"], [/\b(?:if|while) this unit (?:advanced)[^,.]*/i, "advanced"], [/\b(?:if|while|on a turn in which) this unit (?:made a charge move|charged)[^,.]*/i, "charged"]])
    if ((m = t.match(re)) && eff(label)) cut(m[0]);
  const clause = t.split(/[,.;]/).find((x) => UNCHECKED.test(x));
  return { ok: true, when: open[0] ?? (clause ? clause.trim().replace(/^(?:if|while|whilst)\s+/i, "") : null) };
}
/** What a rule does to an attack, read from its text: {hit, wound, rerollHit, rerollWound, critExtraHits, critAutoWound, critMortals, critHit}. */
export function ruleAttackEffect(text, side) {
  const t = String(text || ""), e = {};
  if (side === "target") {
    if (/(-1|subtract 1)[^.]*\bwound/i.test(t)) e.wound = -1;
    if (/(-1|subtract 1)[^.]*\bhit/i.test(t)) e.hit = -1;
    return e;
  }
  if (/(-1|subtract 1)[^.]*\bhit rolls?/i.test(t)) e.hit = -1;
  else if (/(\+1|add 1)[^.]*\bhit rolls?|\+1 to hit/i.test(t)) e.hit = 1;
  if (/(\+1|add 1)[^.]*\bwound rolls?|\+1 to wound/i.test(t)) e.wound = 1;
  if (/re-?roll[^.]*hit rolls? of 1/i.test(t)) e.rerollHit = "ones"; else if (/re-?roll[^.]*\bhit roll/i.test(t)) e.rerollHit = "fails";
  if (/re-?roll[^.]*wound rolls? of 1/i.test(t)) e.rerollWound = "ones"; else if (/re-?roll[^.]*\bwound roll/i.test(t)) e.rerollWound = "fails";
  let m;
  // Bracketed weapon keywords the text grants ("[EXTRA HITS 1]"), read through the vocabulary.
  for (const b of t.matchAll(/\[([^\]]{2,40})\]/g)) {
    const k = keywordEffect(b[1]);
    if (k && ["critExtraHits", "critAutoWound", "critMortals"].includes(k.effect)) e[k.effect] = k.value;
  }
  if ((m = t.match(/critical hit on (?:an unmodified |a )?(?:hit roll of )?(\d)\+/i))) e.critHit = Number(m[1]);
  return e;
}
const EFFECT_TEXT = { hit: (v) => (v > 0 ? "+" : "") + v + " to hit", wound: (v) => (v > 0 ? "+" : "") + v + " to wound", save: (v) => (v > 0 ? "+" : "") + v + " to save",
  rerollHit: (v) => (v === "ones" ? "re-roll hit rolls of 1" : "re-roll the hit roll"), rerollWound: (v) => (v === "ones" ? "re-roll wound rolls of 1" : "re-roll the wound roll"),
  critExtraHits: (v) => effectName("critExtraHits", v), critAutoWound: () => effectName("critAutoWound"), critMortals: () => effectName("critMortals"), critHit: (v) => "critical hits on " + v + "+" };
const effectText = (e) => Object.entries(e).filter(([k, v]) => v && EFFECT_TEXT[k]).map(([k, v]) => EFFECT_TEXT[k](v)).join(", ");
/** The roll a condition changes: hit, wound or save. */
export const conditionStep = (e = {}) => (e.hit || e.rerollHit || e.critExtraHits || e.critAutoWound || e.critHit ? "hit" : e.wound || e.rerollWound || e.critMortals ? "wound" : e.save ? "save" : null);

/* Conditions on one attack: every rule that changes it, each {id, label, source, summary, kind, step, on, when, effect}.
   Weapon abilities, effects with modifiers and core Stealth are switched on. Rules read from text (the attacker's,
   its attached units', army, detachment and stratagems used on it this phase; the target's) are switched on when the
   engine can check everything their wording asks for, left out when a checked clause fails, and otherwise listed off
   with `when`, the clause to check ("if ..."). Damaged N applies its penalty at N or fewer wounds remaining.
   ctx: {weapon, attacker, target, attackerSheet, targetSheet, melee, attackerRules, groupSheets: [{sheet, leading}],
   stratagems: [{name, summary}], turn: {phase, active}, halfRange}. */
export function attackConditions(ctx = {}) {
  const { weapon: w, attacker = {}, target = {}, attackerSheet, targetSheet, melee } = ctx, out = [];
  const add = (id, label, source, on, effect, x = {}) => { if (!out.some((y) => y.id === id)) out.push({ id, label, source, on: !!on, effect, step: x.step ?? conditionStep(effect), summary: x.summary ?? null, kind: x.kind ?? null, when: x.when ?? null }); };
  const tk = [...(targetSheet?.keywords || target.keywords || []), ...(targetSheet?.faction_keywords || [])];
  const r = weaponRules(w || {}, tk), wn = w?.name || "weapon";
  const weaponAdd = (id, value, on, effect, x = {}) => add(id, effectName(id, value), wn, on, effect, { kind: "weapon", summary: EFFECTS[id](value), ...x });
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
  // The target's hard-to-hit ability (by its vocabulary name), unless an effect on it already gives the penalty.
  const hardName = (a) => keywordEffect(String(a.name || "").replace(/\s*\(.*$/, ""))?.effect === "hardToHit";
  const hard = (targetSheet?.abilities || []).some(hardName) && !(target.effects || []).some((e) => e.key === "hardToHit" || (e.mods?.hit < 0 && String(e.label).toLowerCase().startsWith(label("hardToHit").toLowerCase())));
  if (hard && !melee) add("hardToHit", effectName("hardToHit") + ": -1 to hit (ranged)", target.name, true, { hit: -1 }, { kind: "core" });
  // Damaged N: the penalty while the attacking model has N or fewer wounds left.
  for (const a of attackerSheet?.abilities || []) {
    const m = /^damaged\s+(\d+)/i.exec(a.name || "");
    if (!m) continue;
    const left = (attacker.models || []).filter((x) => !x.slain).map((x) => x.wounds).filter((x) => x != null);
    if (!left.length || Math.min(...left) > Number(m[1])) continue;
    const e = ruleAttackEffect(a.summary);
    if (conditionStep(e)) add("damaged", a.name + ": " + effectText(e), a.name, true, e, { kind: "damaged", summary: a.summary });
  }
  const side = ctx.side ?? attacker.side, tkw = tk.length ? tk : null;
  const fromText = (rules, who, kind, extra = {}) => { for (const a of rules || []) {
    if (/^damaged\b/i.test(a.name || "") || hardName(a)) continue;
    const text = String(a.summary || a.text || ""), e = ruleAttackEffect(a.name + ": " + text, who);
    if (who === "attacker") { if (e.critExtraHits && r.critExtraHits) delete e.critExtraHits; if (e.critAutoWound && r.critAutoWound) delete e.critAutoWound; }
    if (!conditionStep(e)) continue;
    const c = ruleCondition(text, { turn: ctx.turn, side: who === "target" ? target.side ?? side : side, melee: !!melee, attacker, halfRange: ctx.halfRange, targetKeywords: tkw, ...extra });
    if (!c.ok) continue;
    add("text:" + a.name + ":" + Object.keys(e).join(","), a.name + ": " + effectText(e) + (c.when ? " — if " + c.when : ""), a.name, !c.when, e, { kind, summary: text || null, when: c.when });
  } };
  fromText(attackerSheet?.abilities, "attacker", "ability", { leading: attacker.attachedTo != null });
  for (const g of ctx.groupSheets || []) fromText(g.sheet?.abilities, "attacker", "leader", { leading: !!g.leading });
  fromText(ctx.attackerRules, "attacker", "army");
  fromText(ctx.stratagems, "attacker", "stratagem", { used: true });
  fromText(targetSheet?.abilities, "target", "target");
  return out;
}
/** The combined effect of the conditions switched on (modifiers summed; the caps apply when rolling). */
export function conditionEffects(conds) {
  const e = { hit: 0, wound: 0, save: 0, critExtraHits: null, critAutoWound: false, critMortals: false, rerollHit: null, rerollWound: null, critHit: null };
  const better = (a, b) => (a === "fails" || b === "fails" ? "fails" : a || b);
  for (const c of conds || []) if (c.on) {
    const x = c.effect || {};
    e.hit += Number(x.hit) || 0; e.wound += Number(x.wound) || 0; e.save += Number(x.save) || 0;
    if (x.critExtraHits) e.critExtraHits = String(Math.max(Number(e.critExtraHits) || 0, Number(x.critExtraHits) || 1));
    if (x.critAutoWound) e.critAutoWound = true; if (x.critMortals) e.critMortals = true;
    if (x.rerollHit) e.rerollHit = better(e.rerollHit, x.rerollHit); if (x.rerollWound) e.rerollWound = better(e.rerollWound, x.rerollWound);
    if (x.critHit) e.critHit = Math.min(e.critHit ?? 6, Number(x.critHit));
  }
  return e;
}
export const failedSaves = (rolls, saveOn) => rolls.filter((d) => d === 1 || d < saveOn).length;
/** Rolls one ignore-wounds die per damage point; returns damage left per failed save. */
export function applyIgnoreWounds(damages, ignoreOn, rng = Math.random) {
  if (!ignoreOn) return { left: damages.slice(), dice: [] };
  const dice = [], left = damages.map((d) => { let n = 0; for (let i = 0; i < d; i++) { const r = rollDice(1, 6, rng)[0]; dice.push(r); if (r < ignoreOn) n++; } return n; });
  return { left, dice };
}

/* ---------- army names (from imported lists or set by hand; nothing faction-specific in the UI) ---------- */
const PLAYER_NAME = { p1: "Player 1", p2: "Player 2" };
const armyName = (state, side) => { const r = state?.rosters?.[side]; return state?.setup?.names?.[side] || r?.subfaction || r?.faction || null; };
/** The army's name, "Player N" without one, and "Player N (name)" when both armies have the same name. */
export function sideName(state, side) {
  const n = armyName(state, side), o = armyName(state, side === "p1" ? "p2" : "p1");
  if (!n) return PLAYER_NAME[side] || String(side ?? "");
  return o && o.toLowerCase() === n.toLowerCase() ? PLAYER_NAME[side] + " (" + n + ")" : n;
}
export function sideShort(state, side) {
  // No army name, or both armies share it: the player slot ("P1"), never part of "Player 1 (name)".
  const mine = armyName(state, side), theirs = armyName(state, side === "p1" ? "p2" : "p1");
  if (!mine || (theirs && theirs.toLowerCase() === mine.toLowerCase())) return side.toUpperCase();
  const n = String(sideName(state, side)).trim(), words = n.split(/\s+/).filter(Boolean);
  const s = words.length > 1 ? words.map((w) => w[0]).join("") : n.slice(0, 4);
  const other = SIDES.find((x) => x !== side);
  const o = other && String(sideName(state, other)).trim();
  // Same initials for both armies (e.g. two lists of the same faction): fall back to the first word.
  return (o && (o.split(/\s+/).length > 1 ? o.split(/\s+/).map((w) => w[0]).join("") : o.slice(0, 4)).toUpperCase() === s.toUpperCase() ? (words[0] || side).slice(0, 6) : s).toUpperCase();
}

/* ---------- deployment: roll-off, attacker/defender, alternating placements ----------
 * The roll-off winner chooses attacker or defender; the defender places first, then players alternate one unit at a
 * time (a unit with its attached leaders/support counts once; embarked units go with their transport). A TITANIC unit
 * counts as two placements, so its player skips their next turn. When one player has nothing left, the other places
 * the rest. The next deployer is derived from the table itself, so it stays right however units get placed (by hand,
 * by an agent proposal, undo, or a reload). */
const deployRoots = (state, side) => (state.units || []).filter((u) => u.side === side && !(u.attachedTo != null && (state.units || []).some((v) => v.id === u.attachedTo && v.side === u.side)));
/** Transports a side could declare units embarked in during deployment: on the table, still to place, or in reserves. */
export const deployTransports = (state, side) => (state.units || []).filter((u) => u.side === side
  && ["deployed", "undeployed", "reserves"].includes(u.locationState ?? "deployed")
  && (u.transport || unitKeywords(u).includes("TRANSPORT")));
export const placementCost = (u) => (unitKeywords(u).includes("TITANIC") ? 2 : 1);
export function deploymentStatus(state) {
  const setup = state?.setup || {};
  const roleOf = (s) => setup.players?.[s]?.role;
  const attacker = setup.attacker || SIDES.find((s) => roleOf(s) === "attacker") || null;
  const defender = attacker ? other(attacker) : null;
  const remaining = {}, placed = {}, reserves = {}, emptyTransports = {};
  for (const s of SIDES) {
    const roots = deployRoots(state, s);
    remaining[s] = roots.filter((u) => (u.locationState ?? "deployed") === "undeployed").map((u) => u.id);
    // A DEDICATED TRANSPORT must start the battle with a unit embarked in it.
    emptyTransports[s] = (state.units || []).filter((t) => t.side === s && unitKeywords(t).includes("DEDICATED TRANSPORT") && t.locationState !== "destroyed"
      && !(state.units || []).some((v) => v.locationState === "embarked" && String(v.transportId) === String(t.id))).map((t) => t.id);
    // A leader or support character left behind when its unit was placed still has to be placed.
    for (const r of roots.filter((u) => (u.locationState ?? "deployed") !== "undeployed"))
      for (const v of attachedUnits(state, r, "undeployed")) remaining[s].push(v.id);
    reserves[s] = roots.filter((u) => u.locationState === "reserves").map((u) => u.id);
    placed[s] = roots.filter((u) => (u.locationState ?? "deployed") === "deployed").reduce((n, u) => n + placementCost(u), 0);
  }
  const active = !!setup.deploying && !state?.turn?.started;
  // A new game with units still to place and no roles yet: deployment hasn't been set up.
  // (Also catches games that were advanced into round 1 without deploying.)
  const pending = !active && !setup.deployed && !setup.deploying && (state?.turn?.round ?? 1) === 1 && !attacker && SIDES.some((s) => remaining[s].length);
  let next = null;
  if (defender) {
    const left = SIDES.filter((s) => remaining[s].length);
    if (left.length === 1) next = left[0];
    else if (left.length === 2) next = placed[attacker] < placed[defender] ? attacker : defender; // ties: defender (who started)
  }
  return { active, pending, attacker, defender, next, remaining, placed, reserves, emptyTransports, done: !!defender && !remaining.p1.length && !remaining.p2.length, firstTurn: setup.firstSide || null };
}
/** The side whose deployment zone or territory a map feature is ("attacker_deployment" -> the attacker), or null before roles are set. */
export function zoneSide(state, featureType) {
  const role = /^(attacker|defender)_/.exec(featureType || "")?.[1];
  if (!role) return null;
  const { attacker, defender } = deploymentStatus(state);
  return role === "attacker" ? attacker : defender;
}
export function rollOff(rng = Math.random) {
  for (;;) { const a = 1 + Math.floor(rng() * 6), b = 1 + Math.floor(rng() * 6); if (a !== b) return { p1: a, p2: b, winner: a > b ? "p1" : "p2" }; }
}
/** Start deployment after the roll-off: the winner chose who is the attacker. Who goes first is rolled after deployment. */
export function startDeployment(state, { attacker, rolloff } = {}) {
  if (!SIDES.includes(attacker)) throw Error("attacker must be one of " + SIDES.join(", "));
  upgradeState(state);
  const setup = (state.setup ??= {});
  setup.attacker = attacker;
  for (const sd of SIDES) setPlayerSetup(state, sd, { role: sd === attacker ? "attacker" : "defender" });
  delete setup.firstSide; delete setup.deployed;
  if (rolloff) setup.rolloff = rolloff;
  setup.deploying = true;
  state.turn = defaultTurn(setup);
  log(state, { kind: "deployment_start", attacker, rolloff: rolloff || null });
  return deploymentStatus(state);
}
/** End deployment; the winner of the first-turn roll-off (highest D6) takes the first turn. */
export function finishDeployment(state, { firstSide, rolloff } = {}) {
  if (!SIDES.includes(firstSide)) throw Error("firstSide must be one of " + SIDES.join(", "));
  upgradeState(state);
  const setup = (state.setup ??= {});
  setup.deploying = false; setup.deployed = true; setup.firstSide = firstSide;
  // Setting up isn't moving: every unit starts the battle with its full movement.
  for (const u of state.units || []) if (isOnTable(u)) resetOrigin(u);
  if (rolloff) setup.firstTurnRolloff = rolloff;
  state.turn = defaultTurn(setup);
  log(state, { kind: "deployment_end", first: firstSide, rolloff: rolloff || null });
  return state.turn;
}
