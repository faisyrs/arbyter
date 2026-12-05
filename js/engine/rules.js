// Engine module: rules. Part of the shared engine (no DOM, no network); js/engine.js is the public entry.
import { EFFECTS } from "../ruleset.js";
import { rollDice, weaponRules } from "./attack.js";
import { detachmentList, maxWounds, modelLabel, normName, upgradeUnit } from "./datasheets.js";
import { modelCenter } from "./geometry.js";
import { PHASE_LABEL, hasEffect, log, playerSetup, resetOrigin, sideName, stratagemsUsedOn } from "./state.js";
import { PHRASES, VOCAB, canonicalTag, effectName, keywordEffect, label } from "./vocabulary.js";

/* ---------- rule look-up for any keyword or ability name ----------
   lib is the rules content document (core glossary, army and detachment rules); opts.sheet adds that unit's datasheet abilities.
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
  const at2 = t.started ? "R" + t.round + " " + sideName(state, t.active) + " " + (PHASE_LABEL[t.phase] || t.phase) : state?.setup?.muster && !state.setup.muster.done ? "muster" : state?.setup?.deploying ? "deployment" : "setup";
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
    // The unit's per-model move records lose the model too, so the survivors keep their routes and the stored cost still
    // fits them. The log's move entry keeps the model's path: its paths are keyed by model number.
    if (Array.isArray(u.routes) && u.routes.length === u.models.length + 1) u.routes.splice(i, 1);
    if (Array.isArray(u.moveCostAt) && u.moveCostAt.length === u.models.length + 1) u.moveCostAt.splice(i, 1);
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
  // The revived model stands where it is: a route of no travel, so the unit's other routes still fit.
  const c = modelCenter(u, m), here = [c.x, c.y, u.angle ?? 0];
  if (Array.isArray(u.routes) && u.routes.length === u.models.length - 1) u.routes.push([here, [...here]]);
  if (Array.isArray(u.moveCostAt) && u.moveCostAt.length === u.models.length - 1) u.moveCostAt.push([Math.round(c.x * 100) / 100, Math.round(c.y * 100) / 100]);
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
  // Leaders attached to a destroyed bodyguard keep their link, so the survivors stay one unit (unitMembers leaves the
  // destroyed bodyguard out).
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

// ───────────────────────── stratagems ─────────────────────────
export const STRAT_PHASES = ["command", "movement", "shooting", "charge", "fight", "any"];
export const STRAT_TAGS = ["offensive", "defensive", "utility"];
const upper = (x) => String(x || "").toUpperCase().replace(/[-_]+/g, " ").replace(/[’']/g, "'").trim();

/** Strat catalog faction for a datasheet: the vocabulary faction whose keywords it carries. */
export const slug = (t) => String(t || "").trim().toLowerCase().replace(/\s+/g, "-");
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
export const T = (re) => (txt) => re.test(txt);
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
/* The move checks a rule's text lets a unit ignore: "<check>" or "<check>:<move type>", the type read from the same sentence. */
const LIFT_CHECKS = [
  ["pass_models", /move(?:s|d)? (?:horizontally )?through (?:enemy )?models/i],
  ["cross_dense", /move(?:s|d)? (?:horizontally )?through (?:terrain|walls|ruins)|as if (?:they|it) were not there/i],
  ["cross_solid", /move(?:s|d)? (?:horizontally )?through (?:terrain|walls|ruins)|as if (?:they|it) were not there/i],
  ["end_engaged", /\bends? (?:an? |its |their )?(?:[\w-]+ ){0,3}?(?:move|advance|fall back|charge)\b[^.;!?]*?\bwithin engagement range/i],
];
const LIFT_TYPES = [["charge", /charge move/i], ["fall_back", /fall(?:s|ing)? back/i], ["advance", /advance/i], ["move", /normal move/i], ["pile_in", /pile[- ]?in/i], ["consolidate", /consolidat/i]];
const NEGATED = /\b(?:cannot|can['\u2019]t|can not|may not|must not|never|(?:does|do) not|doesn['\u2019]t|don['\u2019]t|(?:is|are) (?:not able|unable|not allowed) to|(?:is|are)n['\u2019]t (?:able|allowed) to|unable to)\s+(?:ever\s+)?$/i;
/** Does the sentence say a unit can move that way, and not that it cannot? */
const liftMatch = (sentence, re) => { const m = re.exec(sentence); return !!m && !NEGATED.test(sentence.slice(0, m.index)); };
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
export function tagRule(rule) {
  if (rule._tagged) return rule;
  const body = [rule.summary, rule.text, rule.when_text, rule.target_text].filter(Boolean).join(" ");
  const txt = [rule.name, body].filter(Boolean).join(". ");
  const pick = (group) => [...new Set([...Object.entries(RULE_VOCAB[group]).filter(([, f]) => f(txt)).map(([k]) => k),
    ...Object.entries(PHRASES[group]).filter(([, re]) => re.test(txt)).map(([k]) => k)])];
  const merge = (a, b) => [...new Set([...(a || []), ...b])];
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

/** The rules that let their unit re-roll an Advance roll: text that re-rolls Advance rolls (not one that only names both),
    or an explicit advance_reroll tag in the data. */
export function advanceRerollRules(rules) {
  const re = /re-?roll[^.]*advance roll|advance roll[^.]*re-?roll/i;
  return (rules || []).filter((r) => (r.tags || []).includes("advance_reroll") || re.test([r.summary, r.text, r.when_text, r.target_text].filter(Boolean).join(" ")));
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
 * lib: { rules (the rules document), strats, abilities (the abilities document's units map) }, opts: { group:[sheets], detachment }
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
    const abil = full ? full.map(([name, kind, summary, extra]) => ({ name, kind, summary, ...(extra?.lifts ? { lifts: extra.lifts } : {}) })) : s.abilities || [];
    for (const a of abil) {
      if (a.kind === "faction") continue; // army rules come from the faction list below
      const core = !a.summary && findCore(a.name);
      add({ name: a.name, kind: a.kind || "ability", summary: a.summary || core?.summary || "", unit: s.name, ...(a.lifts ? { lifts: a.lifts } : {}) }, sheets.length > 1 ? s.name : "Unit");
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

/** Rules on one unit (rulesForUnit's list) that share a name but read differently, from different sources. A same-named
    rule is one rule and applies once, so these are data to fix: [{ name, sources: [source, ...] }]. */
export function ruleConflicts(rules) {
  const norm = (t) => String(t || "").toLowerCase().replace(/[^a-z0-9+]+/g, " ").trim();
  const byName = new Map();
  for (const r of rules || []) {
    // Weapon rules come from the glossary, stratagems are used rather than held, and "Leader" only says who leads whom.
    if (r.kind === "weapon" || r.kind === "stratagem" || r.kind === "leader" || norm(r.name) === "leader" || !norm(r.summary)) continue;
    const k = norm(r.name);
    byName.set(k, [...(byName.get(k) || []), r]);
  }
  const out = [];
  for (const list of byName.values()) if (new Set(list.map((r) => norm(r.summary))).size > 1) out.push({ name: list[0].name, sources: [...new Set(list.map((r) => r.source))] });
  return out;
}

/** Import-time check of an army list's plan (rosterPlan rows): for each unit as it will be fielded (an attached unit's
    leaders and bodyguard together), a warning per same-named rule that reads differently. lib as rulesForUnit takes. */
export function rosterRuleWarnings(plan, lib, opts = {}) {
  const groups = new Map();
  plan.forEach((p, i) => { if (!p.sheet || p.skip) return; const k = p.roster?.group != null ? "g" + p.roster.group : "u" + i; groups.set(k, [...(groups.get(k) || []), p]); });
  const out = new Set(); // two identical attached units give one warning
  for (const rows of groups.values()) {
    const rules = rulesForUnit({ rules: lib?.rules, strats: [], abilities: lib?.abilities }, rows.map((p) => p.sheet), { detachment: opts.detachment || null, faction: opts.faction });
    for (const c of ruleConflicts(rules))
      out.add(rows.map((p) => p.roster.name).join(" + ") + ": “" + c.name + "” reads differently in " + c.sources.join(" and ") + "; only one applies, so check the data");
  }
  return [...out];
}

/* ---------- command-point rules ---------- */
const CP_NUM = { a: 1, an: 1, one: 1, two: 2, three: 3 };
const CP_GAIN = /\b(?:re)?gains?\s+(?:an?\s+(?:additional|extra)\s+)?(\d+|one|two|three|an|a)\s?(?:additional\s+|extra\s+)?(?:CP|command\s+points?)\b/i;
const ruleText = (rule) => String(rule?.summary || rule?.text || "");
const CP_WARLORD = /\bif (?:your warlord has this ability|(?:a|the) model with this ability is your warlord|this model is your warlord)\b/i;
const CP_TIMING = /\b(?:at|in|during)\s+(?:the\s+)?(?:start\s+of\s+)?(?:each\s+of\s+your|each|every|the|your)\s+(?:battle\s+rounds?|command\s+phases?)\b/gi;
const CP_CONDITIONAL = /\b(?:if|unless|while|whilst|when(?:ever)?|only|each time|for each|provided|roll(?:s|ed)?|D\d+|can(?:not)?|may|instead|opponents?|except)\b/i;
const CP_OTHER_SUBJECT = /\b(?:opponents?|opposing (?:player|army)|enemy)\s*$/i;
/** What a rule says about gaining command points, or null: { cp, when, condition, text }. when is "round_start" (the
    start of each battle round), "your_command" (that army's own command phase) or "other"; condition is "warlord_has"
    ("if your Warlord has this ability"), the text of any other if/while/when clause before the gain, or null. Only a
    known-safe wording has a null or Warlord condition: otherwise the condition is the gain's sentence or the whole text.
    A gain by the opponent is not this army's, so null. An explicit data tag rule.cp = { gain, when, condition } wins
    over the text. */
export function cpRule(rule) {
  const text = ruleText(rule);
  if (rule?.cp && typeof rule.cp === "object" && Number(rule.cp.gain)) {
    const when = ["round_start", "your_command"].includes(rule.cp.when) ? rule.cp.when : "other";
    return { cp: Number(rule.cp.gain), when, condition: rule.cp.condition ?? null, text };
  }
  const m = text.match(CP_GAIN);
  if (!m) return null;
  const cp = Number(m[1]) || CP_NUM[m[1].toLowerCase()] || 1;
  // Timing and condition are read from the gain's own sentence; "until your next Command phase" is how long something
  // lasts, not when the gain happens.
  const dot = text.lastIndexOf(". ", m.index), from = dot < 0 ? 0 : dot + 2, stop = text.indexOf(". ", m.index);
  const sentence = text.slice(from, stop < 0 ? text.length : stop + 1), at = m.index - from;
  const timing = sentence.replace(/\buntil (?:the )?(?:end of )?(?:your |the |their )?(?:next |following )?[^.,;]*/gi, "");
  const when = /\bstart of (?:each|the|every) battle round\b/i.test(timing) ? "round_start"
    : /\b(?:your|each of your) command phases?\b/i.test(timing) ? "your_command" : "other";
  const before = sentence.slice(0, at), lead = before.slice(before.lastIndexOf("; ") + 1), after = sentence.slice(at + m[0].length);
  if (CP_OTHER_SUBJECT.test(before)) return null; // the opponent gains it: not this army's CP
  let condition = null;
  // A roll, a choice ("can", "may") or a clause after the gain ("if ...", "for each ...") is the player's to judge,
  // with or without a Warlord condition: the whole sentence is then the condition.
  const judged = /\bD\d\b|\broll\b|\bon an? \d\+|\b(?:can|may)\b/i.test(sentence) || /\b(?:if|while|when(?:ever)?|for each|each time|provided|unless)\b/i.test(after);
  if (judged) condition = sentence;
  else if (CP_WARLORD.test(lead)) condition = "warlord_has";
  else {
    const c = lead.match(/\b(?:if|while|when(?:ever)?|each time|provided)\b[^,;]*/i);
    if (c) condition = c[0].trim().replace(/^./, (x) => x.toUpperCase());
  }
  // A once-per-battle gain is not due every round: it is a condition the player keeps track of.
  if (!condition && /\bonce per (?:battle|game)\b(?!\s+round)/i.test(text)) condition = "Once per battle";
  // Fail closed: a gain is certain (no condition, or only the Warlord one) only when the whole text is a known-safe shape.
  // The gain's sentence holds nothing but the gain, its timing, "you" and that Warlord clause, and no other sentence
  // has a conditional word or mentions CP. Anything else is the player's to judge: the text is the condition.
  if (condition === null || condition === "warlord_has") {
    let own = before + " " + after;
    if (condition === "warlord_has") own = own.replace(CP_WARLORD, " ");
    own = own.replace(CP_TIMING, " ");
    const rest = text.slice(0, from) + " " + text.slice(from + sentence.length);
    if (!/^[\s,.;:]*(?:you\b)?[\s,.;:]*$/i.test(own)) condition = sentence.trim();
    else if (CP_CONDITIONAL.test(rest) || CP_GAIN.test(rest) || /\bCP\b|command points?/i.test(rest)) condition = text.trim(); // a condition, or more CP, elsewhere
  }
  return { cp, when, condition, text };
}
/** A rule whose text makes stratagems cost more or less CP, or null: { text }. A reminder only; nothing is enforced. */
export function cpCostRule(rule) {
  const text = ruleText(rule);
  const hit = /\bcosts?\s+(?:\d+|one)\s?(?:CP\s+)?(?:less|more|fewer)\b|\bfor\s+(?:\d+|one)\s?CP\s+(?:less|more)\b/i.test(text)
    || /\b(?:reduc|increas|lower|rais)\w*\s+(?:the\s+|its\s+|their\s+|that\s+)?(?:\w+'s\s+)?CP\s+cost/i.test(text)
    || /\bCP\s+cost\b[^.;]*\b(?:reduced|increased)\b/i.test(text);
  return hit ? { text } : null;
}
/** The rules a side's army carries that could change its CP: army rules, the detachment rule(s), the enhancements its
    units carry, and the abilities of its units on the table or in reserve, each tagged with its source; once by name,
    so a CP ability several units carry is one rule and one offer (it applies once, not once per unit).
    lib as rulesForUnit takes ({ rules, abilities }); sheetsOf(unit) gives the unit's datasheet(s). */
export function sideCpRules(state, side, lib, sheetsOf) {
  const out = [], seen = new Set();
  const add = (r, source, kind) => { const k = normName(r?.name); if (!r || !k || seen.has(k)) return; seen.add(k); out.push({ ...r, kind: r.kind || kind, source }); };
  const units = (state?.units || []).filter((u) => u.side === side && u.locationState !== "destroyed");
  const sheetList = (u) => [].concat((sheetsOf && sheetsOf(u)) || []).filter(Boolean);
  const faction = sideFaction(state, side) || stratFaction(units.map((u) => sheetList(u)[0]).find(Boolean)) || null;
  const dets = lib?.rules?.detachments?.[faction] || {};
  const mine = detachmentList(playerSetup(state, side).detachment);
  for (const r of lib?.rules?.factions?.[faction]?.army || []) add(r, "Army", "army");
  for (const d of mine) if (dets[d]) add(dets[d], d, "detachment");
  // An enhancement is looked for in the army's detachments first, then in any of its faction's.
  const order = [...mine.filter((d) => dets[d]), ...Object.keys(dets).filter((d) => !mine.includes(d))];
  for (const u of units) {
    if (!u.enhancement) continue;
    for (const d of order) {
      const e = (dets[d].enhancements || []).find((x) => normName(x.name) === normName(u.enhancement));
      if (e) { add({ ...e, unit: u.name }, "Enhancement (" + u.name + ")", "enhancement"); break; }
    }
  }
  for (const u of units) for (const a of unitAbilities(lib, sheetList(u))) if (a.kind !== "faction") add({ ...a, unit: u.name }, u.name, "ability");
  return out;
}
/** A unit's abilities from its datasheets: the abilities document's rows when it has them, else the sheet's own list. */
function unitAbilities(lib, sheets) {
  return sheets.flatMap((s) => {
    const full = lib?.abilities?.[s.slug];
    return full ? full.map(([name, kind, summary]) => ({ name, kind, summary })) : s.abilities || [];
  });
}
/** Whether a side's Warlord has an ability by this name on its datasheet(s). */
export function warlordHas(state, side, name, lib, sheetsOf) {
  const w = (state?.units || []).find((u) => u.side === side && u.warlord && u.locationState !== "destroyed");
  if (!w) return false;
  return unitAbilities(lib, [].concat((sheetsOf && sheetsOf(w)) || []).filter(Boolean)).some((a) => normName(a.name) === normName(name));
}

/** Filter tagged rules. q: { event, phase (phaseOnly: leave out rules for any phase), turn ('yours'|'opponents'), condition, affects, text } (all optional, any-of within lists). */
/** Whether a rule tagged with the end_of_turn event belongs to the End of turn phase: its text names the end of the turn,
    or at least not the end of one particular phase ("at the end of your Shooting phase" has passed by End of turn). */
const WHOSE = "(?:the |your |your opponent's |each |either player's |a |that )?";
const TURN_END = new RegExp("end of " + WHOSE + "turn", "i");
const PHASE_END = new RegExp("end of (?:[^\\s.,;]+ ){0,2}(?:command|movement|shooting|charge|fight) phase", "i");
export function endOfTurnRule(rule) {
  // "until the end of the turn" is how long an effect lasts, not when the rule happens.
  const txt = [rule.name, rule.summary, rule.text, rule.when_text, rule.target_text].filter(Boolean).join(" ").replace(/until (?:the )?end of [^.,;]*/gi, "");
  return TURN_END.test(txt) || !PHASE_END.test(txt);
}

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
    if (q.phase && !(r.phases.includes(q.phase) || (!q.phaseOnly && r.phases.includes("any")))) return false;
    if (q.turn && r.turn !== "either" && r.turn !== q.turn) return false;
    if (words.length) { const hay = [r.name, r.summary, r.when_text, r.target_text, r.source].join(" ").toLowerCase(); if (!words.every((w) => hay.includes(w))) return false; }
    return true;
  });
}

/* ---------- rules that change an attack ----------
   ruleCondition reads what a rule's own wording asks for and checks what it can against the attack: the phase and whose
   turn, ranged or melee, a leader leading its unit, half range, target keywords, a unit that remained stationary,
   advanced or charged (from its effects). ok is false when a checked clause fails; otherwise `when` is the first clause
   the engine can't check (null when there is none). */
const UNCHECKED = /\b(if|while|unless|until|whilst|wholly within|within \d|within (?:[\w-]+ )?range|objective|shaken|below (?:its )?(?:starting|half)|destroyed|once per|selected|greater than|less than|more than|lower than|higher than|strength|toughness|characteristic|engagement range|visible)\b/i;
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
  // The units the rule is for, when it names them by keyword ("FLYER and SKIFFS units get ..."): the attacker must have
  // one of them. A word before the keywords ("enraged FLYER") is a state the engine can't check, left to the player.
  if (ctx.attackerKeywords) for (const s of t.matchAll(/\b(?:([a-z]+(?:-[a-z]+)*) )?((?:[A-Z][A-Z-]+ )*[A-Z][A-Z-]+(?: (?:and|or) (?:[A-Z][A-Z-]+ )*[A-Z][A-Z-]+)*) (?:units? |models? )?(?:get|gets|have|has|can|add|adds)\b/g)) {
    const before = t.slice(0, s.index) + (s[1] ? s[1] + " " : "");
    if (/\b(?:targets?|targeting|against|attacking|by|from|of)\s+(?:(?:an?|one|the)\s+)?$/i.test(before)) continue;
    const want = s[2].split(/ (?:and|or) /).map(upper), have = (ctx.attackerKeywords || []).map((x) => String(x).toUpperCase());
    if (have.length) { if (!want.some((k) => have.includes(k) || k.split(" ").every((x) => have.includes(x)))) return no; }
    else open.push("the unit is " + want.join(" or "));
    if (s[1] && !/^(?:friendly|enemy|your|the|all|each|other|any|an?|one|and|or)$/i.test(s[1])) open.push("it is " + s[1] + " " + s[2]);
    break;
  }
  // An effect that comes from a dice table ("roll one D6: ... 4 +1 to hit ...") applies only when the roll gives it.
  if (/\broll (?:one |a |two |either one or two )?D6\b[^.]*:/i.test(t)) open.push("the D6 roll gives it");
  const eff = (label) => (ctx.attacker?.effects || []).some((e) => String(e.label).toLowerCase() === label);
  for (const [re, label] of [[/\b(?:if|while) this unit (?:remained stationary|did not move)[^,.]*/i, "remained stationary"], [/\b(?:if|while) this unit (?:advanced)[^,.]*/i, "advanced"], [/\b(?:if|while|on a turn in which) this unit (?:made a charge move|charged)[^,.]*/i, "charged"]])
    if ((m = t.match(re)) && eff(label)) cut(m[0]);
  const clause = t.split(/[,.;]/).find((x) => UNCHECKED.test(x));
  return { ok: true, when: open[0] ?? (clause ? clause.trim().replace(/^(?:if|while|whilst)\s+/i, "") : null) };
}
/* Changes to a weapon's characteristics in rule text: "+1 Attacks", "+2 S", "+1 AP", "-1 Damage", "halve the Damage".
   A bare A, S or D counts only right after a signed number. AP is held as penetration, so "+1 AP" adds 1. */
const CHAR_KEY = { attacks: "A", attack: "A", a: "A", strength: "S", s: "S", ap: "AP", "armour penetration": "AP", damage: "D", d: "D", toughness: "T", t: "T" };
const CHAR_RE = /(?:^|[\s(])([+\-\u2212\u2013])\s?(\d+)\s+([Aa]ttacks?|[Ss]trength|[Tt]oughness|AP|[Dd]amage|A|S|T|D)\b/g;
const HALVE_RE = /\bhalve (?:the )?Damage\b/i;
// The official wordings: "add 1 to the Strength characteristic", "subtract 1 from the Damage characteristic",
// "improve (worsen) the Armour Penetration characteristic of those weapons by 1".
const CHAR_NAME = "(Attacks|Strength|Toughness|Armour Penetration|AP|Damage)";
const ADD_RE = new RegExp("\\badd (\\d+) to the " + CHAR_NAME + " characteristic", "gi");
const SUB_RE = new RegExp("\\bsubtract (\\d+) from the " + CHAR_NAME + " characteristic", "gi");
const AP_BY_RE = /\b(improve|worsen) the (?:Armour Penetration|AP)\b[^.]*? by (\d+)/gi;
// "get -1 to their Damage characteristic", "+1 to its Strength characteristic".
const TO_RE = new RegExp("(?:^|[\\s(])([+\\-\u2212\u2013])\\s?(\\d+) to (?:their|its|the|that|those|this) (?:weapons?'?s? )?" + CHAR_NAME + " characteristic", "gi");
/** The characteristic changes a text gives: { A?, S?, AP?, D?: [{op, v}] }, or null for none. */
function charChanges(t, keys = ["A", "S", "AP", "D"]) {
  const out = {};
  const push = (k, c) => { if (keys.includes(k)) (out[k] ||= []).push(c); };
  for (const m of String(t).matchAll(CHAR_RE)) push(CHAR_KEY[m[3].toLowerCase()], { op: m[1] === "+" ? "add" : "sub", v: Number(m[2]) });
  for (const m of String(t).matchAll(ADD_RE)) push(CHAR_KEY[m[2].toLowerCase()], { op: "add", v: Number(m[1]) });
  for (const m of String(t).matchAll(SUB_RE)) push(CHAR_KEY[m[2].toLowerCase()], { op: "sub", v: Number(m[1]) });
  for (const m of String(t).matchAll(TO_RE)) push(CHAR_KEY[m[3].toLowerCase()], { op: m[1] === "+" ? "add" : "sub", v: Number(m[2]) });
  for (const m of String(t).matchAll(AP_BY_RE)) push("AP", { op: /^improve$/i.test(m[1]) ? "add" : "sub", v: Number(m[2]) });
  if (HALVE_RE.test(t)) push("D", { op: "div", v: 2 });
  return Object.keys(out).length ? out : null;
}
/** Text about attacks made against the unit ("-1 Damage to attacks against it", "allocated to this model"): its
 * Damage changes are for the attacker's weapon, not the unit's own. */
const AGAINST_RE = /\b(?:against (?:it|this|that)|allocated to (?:it|this|that)|(?:that )?targets? (?:it|this unit|this model))\b/i;
/** Rule text with its characteristic changes taken out, so "+1 Strength" isn't read as a Strength condition. */
const withoutChars = (t) => String(t).replace(CHAR_RE, " ").replace(ADD_RE, " ").replace(SUB_RE, " ").replace(TO_RE, " ").replace(AP_BY_RE, " ").replace(HALVE_RE, " ").replace(/\bcharacteristic\b/gi, " ");
/** What a rule does to an attack, read from its text: {hit, wound, rerollHit, rerollWound, critExtraHits, critAutoWound, critMortals, critHit, chars}. */
export function ruleAttackEffect(text, side) {
  const t = String(text || ""), e = {};
  if (side === "target") {
    if (/(-1|subtract 1)[^.]*\bwound/i.test(t)) e.wound = -1;
    if (/(-1|subtract 1)[^.]*\bhit/i.test(t)) e.hit = -1;
    // A target's rule can change its own Toughness, and the Damage of attacks against it.
    const ch = { ...charChanges(t, ["T"]), ...(AGAINST_RE.test(t) && charChanges(t, ["D"])) };
    if (Object.keys(ch).length) e.chars = ch;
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
    if (k?.effect === "snapShot") e.snapShot = true;
  }
  if ((m = t.match(/critical hit on (?:an unmodified |a )?(?:hit roll of )?(\d)\+/i))) e.critHit = Number(m[1]);
  // Changes for attacks against the unit are not its own; a Toughness change counts only when it is the target's.
  const ch = { ...(!AGAINST_RE.test(t) && charChanges(t)), ...(/\b(?:target|enemy (?:units?|models?))\b[^.]*\btoughness\b|\btoughness\b[^.]*\b(?:target|that unit|enemy)\b/i.test(t) && charChanges(t, ["T"])) };
  if (Object.keys(ch).length) e.chars = ch;
  return e;
}
const CHAR_OP = { add: (k, v) => "+" + v + " " + k, sub: (k, v) => "-" + v + " " + k, mul: (k, v) => "×" + v + " " + k, set: (k, v) => k + " " + v, div: (k, v) => (v === 2 ? "½ " + k : k + " ÷" + v) };
const charsText = (cs) => Object.entries(cs || {}).flatMap(([k, xs]) => xs.map((c) => CHAR_OP[c.op]?.(k, c.v) ?? "")).filter(Boolean).join(", ");
/* A D6 table in a rule's text ("roll one D6: 1-2 ...; 3-4 ...; 5-6 ..."): the lead-in before it and its rows,
   [{range: "1-2", text}]. A row ends at its ";", the table at the first ". " before a capital letter. null for none. */
function d6Table(text) {
  const m = /\broll (?:one |a |two |either one or two )?D6\b([^.:]*):\s*/i.exec(text);
  if (!m) return null;
  const body = text.slice(m.index + m[0].length).split(/\.\s+(?=[A-Z])/)[0].replace(/\.\s*$/, "");
  const rows = body.split(/[;:]/).map((x) => /^\s*(\d)(?:\s*[-\u2013]\s*(\d)|(\+))?[:.]?\s+(.*)$/.exec(x)).filter(Boolean)
    .map((r) => ({ range: r[1] + (r[2] ? "-" + r[2] : r[3] ? "-6" : ""), text: r[4].trim() }));
  return rows.length ? { lead: text.slice(0, m.index), rows } : null;
}
const EFFECT_TEXT = { hit: (v) => (v > 0 ? "+" : "") + v + " to hit", wound: (v) => (v > 0 ? "+" : "") + v + " to wound", save: (v) => (v > 0 ? "+" : "") + v + " to save",
  rerollHit: (v) => (v === "ones" ? "re-roll hit rolls of 1" : "re-roll the hit roll"), rerollWound: (v) => (v === "ones" ? "re-roll wound rolls of 1" : "re-roll the wound roll"),
  critExtraHits: (v) => effectName("critExtraHits", v), critAutoWound: () => effectName("critAutoWound"), critMortals: () => effectName("critMortals"), critHit: (v) => "critical hits on " + v + "+",
  hitOn: (v) => "−" + v + " BS", snapShot: () => EFFECTS.snapShot(), chars: charsText };
const effectText = (e) => Object.entries(e).filter(([k, v]) => v && EFFECT_TEXT[k]).map(([k, v]) => EFFECT_TEXT[k](v)).join(", ");
/** The step a condition changes: hit, wound, save or damage. */
/** Every step a condition changes, in attack order (a rule may change two characteristics). */
export const conditionSteps = (e = {}) => [["attacks", e.chars?.A || e.extraAttacks], ["hit", e.autoHit || e.hit || e.hitOn || e.snapShot || e.rerollHit || e.critExtraHits || e.critAutoWound || e.critHit],
  ["wound", e.wound || e.rerollWound || e.critMortals || e.chars?.S || e.chars?.T], ["save", e.save || e.chars?.AP], ["damage", e.chars?.D]].filter(([, x]) => x).map(([k]) => k);
export const conditionStep = (e = {}) => (e.chars?.A || e.extraAttacks ? "attacks" : e.autoHit || e.hit || e.hitOn || e.snapShot || e.rerollHit || e.critExtraHits || e.critAutoWound || e.critHit ? "hit"
  : e.wound || e.rerollWound || e.critMortals || e.chars?.S || e.chars?.T ? "wound" : e.save || e.chars?.AP ? "save" : e.chars?.D ? "damage" : null);

/* Conditions on one attack: every rule that changes it, each {id, label, source, summary, kind, step, on, when, effect}.
   Weapon abilities, effects with modifiers and core Stealth are switched on. Rules read from text (the attacker's,
   its attached units', army, detachment and stratagems used on it this phase; the target's) are switched on when the
   engine can check everything their wording asks for, left out when a checked clause fails, and otherwise listed off
   with `when`, the clause to check ("if ..."). Damaged N applies its penalty at N or fewer wounds remaining.
   ctx: {weapon, attacker, target, attackerSheet, targetSheet, melee, attackerRules (army rules), detachmentRules, groupSheets: [{sheet, leading}],
   stratagems: [{name, summary}], targetStratagems (used on the target this phase), turn: {phase, active}, halfRange}. */
// Wording that ties a rule to an attack, and the step each phrase belongs to (the first match wins; the hit step otherwise).
const ABOUT_ATTACK = /\b(?:makes? an attack|attacks? (?:made|that targets?|against)|an attack is allocated|hit rolls?|wound rolls?|saving throws?|save rolls?|invulnerable save|damage characteristic|(?:would )?lose a wound|ballistic skill|weapon skill|critical (?:hit|wound)s?)\b/i;
const REMINDER_STEP = [[/hit rolls?|ballistic skill|weapon skill|critical hits?/i, "hit"], [/wound rolls?|critical wounds?/i, "wound"], [/saving throws?|save rolls?|invulnerable save/i, "save"], [/damage|lose a wound|allocated/i, "damage"]];
const reminderStep = (text) => REMINDER_STEP.find(([re]) => re.test(text))?.[1] ?? "hit";
const GIVES_COVER = /\b(?:has|have|gains?|gets?|receives?) (?:the )?benefit of cover\b/i;
export function attackConditions(ctx = {}) {
  const { weapon: w, attacker = {}, target = {}, attackerSheet, targetSheet, melee } = ctx, out = [];
  const add = (id, label, source, on, effect, x = {}) => { if (!out.some((y) => y.id === id)) out.push({ id, label, source, on: !!on, effect, step: x.step ?? conditionStep(effect), steps: x.step ? [x.step] : conditionSteps(effect), summary: x.summary ?? null, kind: x.kind ?? null, when: x.when ?? null }); };
  const tk = [...(targetSheet?.keywords || target.keywords || []), ...(targetSheet?.faction_keywords || [])];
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
    const text = String(a.summary || a.text || "");
    const effectOf = (t) => {
      const e = ruleAttackEffect(t, who);
      if (who === "attacker") { if (e.critExtraHits && r.critExtraHits) delete e.critExtraHits; if (e.critAutoWound && r.critAutoWound) delete e.critAutoWound; }
      return e;
    };
    const check = (t) => ruleCondition(withoutChars(t), { turn: ctx.turn, side: who === "target" ? target.side ?? side : side, melee: !!melee, attacker, halfRange: ctx.halfRange, targetKeywords: tkw, ...extra });
    // A target rule giving the Benefit of Cover feeds the one Cover condition, so cover counts once however many
    // sources give it: on when its condition is met, else listed off with the condition to check.
    if (who === "target" && GIVES_COVER.test(text) && !/\b(?:no|not|cannot|can't|never)\b[^.]{0,20}benefit of cover|\blos(?:e|es) (?:the benefit of )?cover|\bignor/i.test(text)) {
      if (melee || r.ignoreCover) continue;
      const c = check(text);
      if (!c.ok) continue;
      const have = out.find((y) => y.id === "cover");
      if (have && !have.on && !c.when) Object.assign(have, { on: true, when: null, source: a.name, summary: text });
      if (!have) add("cover", label("cover") + (c.when ? " — if " + c.when : ""), a.name, !c.when, { hitOn: 1 }, { kind: "target", summary: text, when: c.when });
      continue;
    }
    // A D6 table: one condition per row the engine can apply, each off until the roll gives it.
    const table = d6Table(text);
    if (table) {
      const c = check(table.lead);
      if (!c.ok) continue;
      for (const row of table.rows) {
        const e = effectOf(row.text);
        if (!conditionStep(e)) continue;
        const when = "the D6 roll gives " + row.range;
        add("text:" + a.name + ":row:" + row.range, a.name + " (" + row.range + "): " + effectText(e), a.name, false, e, { kind, summary: text || null, when });
      }
      continue;
    }
    // "Select one: +1 Attacks or +1 Strength": one condition per option, each off until the player selects it.
    const pick = /\b(?:select|choose) one(?: of the following)?\s*:\s*([^.]*)/i.exec(text);
    if (pick && check(text.slice(0, pick.index)).ok) {
      const opts = pick[1].split(/\s*(?:;|,|\bor\b)\s*/).map((o) => o.trim()).filter(Boolean).map((o) => [o, effectOf(o)]).filter(([, e]) => conditionStep(e));
      for (const [o, e] of opts) add("text:" + a.name + ":pick:" + o, a.name + " (" + o + "): " + effectText(e), a.name, false, e, { kind, summary: text || null, when: "you select it" });
      if (opts.length) continue;
    }
    const e = effectOf(a.name + ": " + text);
    if (!conditionStep(e)) {
      // A rule about this attack whose effect the engine can't read: a reminder, on the step its wording names.
      if (!ABOUT_ATTACK.test(text) || (who === "attacker") === AGAINST_RE.test(text)) continue;
      const c = check(text);
      const step = reminderStep(text);
      if (who === "attacker" && step === "save" && !/attacks? made by|by (?:this|that) (?:unit|model)/i.test(text)) continue; // its own saves
      if (c.ok) add("text:" + a.name + ":reminder", a.name + (c.when ? " — if " + c.when : ""), a.name, false, {}, { kind, step, summary: text || null, when: c.when });
      continue;
    }
    const c = check(text);
    if (!c.ok) continue;
    add("text:" + a.name + ":" + Object.keys(e).join(","), a.name + ": " + effectText(e) + (c.when ? " — if " + c.when : ""), a.name, !c.when, e, { kind, summary: text || null, when: c.when });
  } };
  const attackerKeywords = [...(attackerSheet?.keywords || attacker.keywords || []), ...(attackerSheet?.faction_keywords || []), attackerSheet?.name].filter(Boolean).map((x) => upper(x));
  fromText(attackerSheet?.abilities, "attacker", "ability", { leading: ctx.attackerLeading ?? attacker.attachedTo != null, attackerKeywords });
  for (const g of ctx.groupSheets || []) fromText(g.sheet?.abilities, "attacker", "leader", { leading: !!g.leading, attackerKeywords });
  fromText(ctx.detachmentRules, "attacker", "detachment", { attackerKeywords });
  fromText(ctx.attackerRules, "attacker", "army", { attackerKeywords });
  fromText(ctx.stratagems, "attacker", "stratagem", { used: true, attackerKeywords });
  fromText(targetSheet?.abilities, "target", "target");
  fromText(ctx.targetStratagems, "target", "stratagem", { used: true });
  // A weapon that hits automatically makes no hit roll: only its own rule and changes to the attack count stay on the hit step.
  if (r.autoHit) return out.filter((c) => c.step !== "hit" || c.effect?.autoHit || (c.effect?.chars?.A && !Object.keys(c.effect).some((k) => k !== "chars")));
  return out;
}
/** Where a rule on an attack comes from, as one of five sources the card draws apart: the core rules (weapon
    keywords and effects among them), the army rule, the detachment, a unit's own abilities (its leader's, its Damaged
    profile, the target's) and stratagems. */
const SOURCE_OF_KIND = { army: "army", detachment: "detachment", ability: "ability", leader: "ability", damaged: "ability", target: "ability", stratagem: "stratagem" };
export const ruleSource = (kind) => SOURCE_OF_KIND[kind] || "core";
/** What snap shooting forbids that this attack does (core rules 15.09, paraphrased: one visible enemy unit within 24"),
 * as warnings: the app shows them and lets the player go on. distance: inches to the target; targets: how many units
 * the shooting unit has picked. */
export function snapShotWarnings({ distance, targets = 1 } = {}) {
  const out = [];
  if (distance != null && distance > 24) out.push("Snap shooting: the target must be within 24″ (it is " + Math.round(distance * 10) / 10 + "″ away).");
  if (targets > 1) out.push("Snap shooting: only one target (this unit has " + targets + ").");
  return out;
}
/** Is a unit snap shooting now? True when a stratagem used on it (or its attached units, `ids`) this phase grants
 * snap shooting, read from the stratagem's text through the vocabulary. */
export const snapShotting = (state, ids, catalog) => stratagemsUsedOn(state, ids, catalog).some((s) => ruleAttackEffect(s.summary).snapShot);
/* Weapon rules the player can switch on for one attack (a stratagem or an ability may grant them): `likely` are the
   common ones for this kind of attack, `others` the rest the engine can apply, including a critical-wounds rule for each
   of the target's keywords. Each is a condition, off, like those from attackConditions; rules in `have` are left out. */
const OPTION_EFFECT = { critAutoWound: () => ({ critAutoWound: true }), critExtraHits: (v) => ({ critExtraHits: v }), critMortals: () => ({ critMortals: true }),
  woundReroll: () => ({ rerollWound: "fails" }), stationaryHit: () => ({ hit: 1 }), chargeWound: () => ({ wound: 1 }), ignoreCover: () => ({ ignoreCover: true }), snapShot: () => ({ snapShot: true }),
  critWoundsVs: (v) => ({ critWound: v.on }) };
const OPTION_STEP = { ignoreCover: "hit", critWoundsVs: "wound" };
export function weaponOptions({ melee, autoHit = false, targetKeywords = [], have = [] } = {}) {
  const had = new Set(have.map((c) => String(c.id).split(":")[0]));
  const opt = (id, value, key) => ({ id: "opt:" + id + (key ? ":" + key : ""), label: effectName(id, value), source: "added", on: false, effect: OPTION_EFFECT[id](value),
    step: OPTION_STEP[id] ?? conditionStep(OPTION_EFFECT[id](value)), summary: EFFECTS[id](value), kind: "weapon", when: null });
  const likely = [["critAutoWound", true], ["critExtraHits", "1"], ["critMortals", true], ["woundReroll", true], ...(melee ? [["chargeWound", true]] : [["stationaryHit", true], ["ignoreCover", true]])]
    .filter(([id]) => !had.has(id)).map(([id, v]) => opt(id, v));
  const others = [opt("critExtraHits", "2", "2"), ...(melee ? [] : [opt("chargeWound", true), opt("snapShot", true)]),
    ...[...new Set(targetKeywords.map((k) => String(k).toUpperCase()))].map((k) => opt("critWoundsVs", { keyword: k, on: 4 }, k))];
  // No hit roll, no hit-roll rules to offer.
  const rolled = (x) => !autoHit || x.step !== "hit";
  return { likely: likely.filter(rolled), others: others.filter(rolled) };
}
/* The generic modifiers a player can add to an attack's hit or wound step when no listed rule covers a change: one
   better or worse BS (a characteristic, not capped), one to the hit roll (capped at ±1 with the others), one more or
   less Strength or Toughness (through the wound table), one to the wound roll (capped at ±1). The card adds each as a
   switched-on condition and may add the same one more than once. */
const charStep = (k, op) => ({ chars: { [k]: [{ op, v: 1 }] } });
const GENERIC = {
  attacks: [["gen:a+1", "+1 A", charStep("A", "add")], ["gen:a-1", "−1 A", charStep("A", "sub")], ["gen:atk+1", "+1 attack", { extraAttacks: 1 }], ["gen:atk-1", "−1 attack", { extraAttacks: -1 }]],
  hit: [["gen:bs+1", "+1 BS", { hitOn: -1 }], ["gen:bs-1", "−1 BS", { hitOn: 1 }], ["gen:hit+1", "+1 to hit", { hit: 1 }], ["gen:hit-1", "−1 to hit", { hit: -1 }]],
  wound: [["gen:s+1", "+1 S", charStep("S", "add")], ["gen:s-1", "−1 S", charStep("S", "sub")], ["gen:t+1", "+1 T", charStep("T", "add")], ["gen:t-1", "−1 T", charStep("T", "sub")],
    ["gen:wound+1", "+1 to wound", { wound: 1 }], ["gen:wound-1", "−1 to wound", { wound: -1 }]],
  damage: [["gen:d+1", "+1 D", charStep("D", "add")], ["gen:d-1", "−1 D", charStep("D", "sub")]] };
// In melee the hit roll uses WS, so the skill modifiers say WS.
export const genericModifiers = (step, { melee = false } = {}) => (GENERIC[step] || []).map(([id, label, effect]) => ({ id, label: melee ? label.replace(/\bBS\b/, "WS") : label, effect: structuredClone(effect) }));
/** The combined effect of the conditions switched on (modifiers summed; the caps apply when rolling). */
export function conditionEffects(conds) {
  const e = { extraAttacks: 0, hit: 0, hitOn: 0, snapShot: false, wound: 0, save: 0, critExtraHits: null, critAutoWound: false, critMortals: false, rerollHit: null, rerollWound: null, critHit: null, critWound: null,
    chars: { A: [], S: [], T: [], AP: [], D: [] } };
  const better = (a, b) => (a === "fails" || b === "fails" ? "fails" : a || b);
  for (const c of conds || []) if (c.on) {
    const x = c.effect || {};
    e.extraAttacks += Number(x.extraAttacks) || 0; e.hit += Number(x.hit) || 0; e.hitOn += Number(x.hitOn) || 0; if (x.snapShot) e.snapShot = true; e.wound += Number(x.wound) || 0; e.save += Number(x.save) || 0;
    if (x.critExtraHits) e.critExtraHits = String(Math.max(Number(e.critExtraHits) || 0, Number(x.critExtraHits) || 1));
    if (x.critAutoWound) e.critAutoWound = true; if (x.critMortals) e.critMortals = true;
    if (x.rerollHit) e.rerollHit = better(e.rerollHit, x.rerollHit); if (x.rerollWound) e.rerollWound = better(e.rerollWound, x.rerollWound);
    if (x.critHit) e.critHit = Math.min(e.critHit ?? 6, Number(x.critHit));
    if (x.critWound) e.critWound = Math.min(e.critWound ?? 6, Number(x.critWound));
    for (const k of Object.keys(e.chars)) for (const ch of x.chars?.[k] || []) e.chars[k].push({ ...ch, label: c.label });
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

