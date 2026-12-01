// Engine module: attack. Part of the shared engine (no DOM, no network); js/engine.js is the public entry.
import { RULESET, clampPm1 } from "../ruleset.js";
import { rolled } from "./log.js";
import { T } from "./rules.js";
import { KW, keywordEffect } from "./vocabulary.js";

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
const CHAR_ORDER = ["mul", "add", "div", "sub"];
/** A characteristic after its changes, in the core order: set first (a value set to 0 takes nothing more), then
 * multiply, add, divide and subtract, then round up, then the limit. null (a characteristic of -, * or N/A) stays null. */
export function modifyCharacteristic(base, changes = [], limit = {}) {
  if (base == null || !Number.isFinite(Number(base))) return base ?? null;
  const cs = (changes || []).filter((c) => c && Number.isFinite(Number(c.v)));
  let v = Number(base);
  for (const c of cs) if (c.op === "set") v = Number(c.v);
  if (v === 0 && cs.some((c) => c.op === "set")) return 0;
  for (const op of CHAR_ORDER) for (const c of cs) if (c.op === op) {
    const n = Number(c.v);
    v = op === "mul" ? v * n : op === "add" ? v + n : op === "div" ? (n ? v / n : v) : v - n;
  }
  v = Math.ceil(v - 1e-9);
  if (limit?.min != null) v = Math.max(limit.min, v);
  if (limit?.max != null) v = Math.min(limit.max, v);
  return v;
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
    bs: r.autoHit ? null : num(w.BS ?? w.WS), hitOn, cover, critHitOn: 6,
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
/* ---------- attack steps from dice: each takes the rolled dice and the modifiers in force; hit and wound roll
   modifiers are capped at +1/-1 (save rolls are not), an unmodified 1 always fails, and a critical (6, or less with
   an ability) always succeeds ---------- */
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
  const mod = Number(o.mod) || 0, ok = rolls.map((d) => d !== 1 && d + mod >= (o.saveOn ?? 7)); // save modifiers are not capped
  return { ok, failed: ok.filter((x) => !x).length };
}
/** Which dice a re-roll applies to: "ones", or "fails" (those that miss target after the modifier; a 6 never). */
export function rerollIndexes(rolls, o = {}) {
  const mod = clampPm1(o.mod);
  return rolls.map((d, i) => [d, i]).filter(([d]) => (o.mode === "ones" ? d === 1 : o.mode === "fails" ? d === 1 || (d < 6 && d + mod < o.target) : false)).map(([, i]) => i);
}

/** Re-roll one chosen die (a re-roll the player chooses): {dice, first, re} → the same with die i set to value. `first` keeps
 *  the dice as first rolled; `re` lists the re-rolled indexes. A die is re-rolled at most once: null when i already was. */
export function rerollDie({ dice, first, re }, i, value) {
  if ((re || []).includes(i)) return null;
  const d = dice.slice(); d[i] = value;
  return { dice: d, first: first ? first.slice() : dice.slice(), re: [...(re || []), i] };
}
