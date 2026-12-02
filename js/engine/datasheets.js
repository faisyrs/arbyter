// Engine module: datasheets. Part of the shared engine (no DOM, no network); js/engine.js is the public entry.
import { RULESET } from "../ruleset.js";
import { applyFootprints, modelCenter } from "./geometry.js";
import { slug } from "./rules.js";
import { dispositionName, hasEffect, log, setPlayerSetup } from "./state.js";
import { VOCAB } from "./vocabulary.js";

/* ---------- datasheets: reference data the engine looks things up in ----------
   The app and the MCP server hand the engine the datasheet catalog once (useDatasheets). A model's stats, keywords and
   weapons are then looked up through its unit's datasheet link and its kind (the profile line for "Boss" in Grunts),
   never copied into the game. The game keeps only current state (wounds, gear, position, effects) and values a
   player set by hand (u.override). */
export let catalog = [];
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
/** The members of u's unit: u, the unit it is attached to and the units attached with it, in the same place (a member
 *  destroyed or not yet arrived is left out). The bodyguard comes first. */
export function unitMembers(state, u) {
  const all = attachedGroup(state, u), root = rootOf(state, u);
  return [...all.filter((v) => String(v.id) === root), ...all.filter((v) => String(v.id) !== root)];
}
/** The best (lowest) Leadership among the members' values ("6+", 7, ...); null when none is known. */
export function bestLeadership(values) {
  const n = (values || []).map((v) => parseInt(String(v ?? "").replace("+", ""), 10)).filter((v) => v > 0);
  if (!n.length) return null;
  const { min, max } = RULESET.limits.Ld; // Leadership stays between 5+ and 8+ after every modifier
  return Math.min(max, Math.max(min, Math.min(...n)));
}
/** Whether u is leading a unit: attached to a bodyguard that is still in the battle. */
export function isLeading(state, u) {
  if (u?.attachedTo == null) return false;
  const b = state.units.find((v) => String(v.id) === String(u.attachedTo));
  return !!b && b.locationState !== "destroyed" && b.locationState === u.locationState;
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
/** A weapon profile's name without its profile part ("gun - short" and "gun (long)" are both "gun"). */
export const profileBase = (p) => p.replace(/\s+(-|–|\().*$/, "");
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

