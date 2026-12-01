// Engine module: steps. Part of the shared engine (no DOM, no network); js/engine.js is the public entry.
import { clampPm1 } from "../ruleset.js";
import { attackDamages, diceFixed, hitStep, saveStep, woundStep } from "./attack.js";
import { conditionEffects } from "./rules.js";

/* ---------- one attack, every step: hit → wound → save → damage ----------
 * attackSteps works each step out again from the whole record (the base numbers, the rules switched on, the
 * player's typed numbers and corrections, the dice rolled and dropped), so any step can be reopened and changed.
 * A change upstream never throws dice away: a step that needs more dice than it has is short, one that has more
 * drops the surplus (the dice most in the roller's favour unless the player picked others).
 *
 * a: { attacks, autoHit, bs, woundOn, critWoundOn, saveOn (7 = none), damage, ignoreOn, conds,
 *      set: {hit, wound, save, critHit, critWound}, adj: {hit, wound, save}, over: {attacks, autoWounds, woundRolls,
 *      dev, saveRolls, unsaved}, dice: {hit, wound, save, damage, ignore}, drop: {hit, wound, save} }
 * Each step: { count, need, fixed, parts, capped, critOn, rerollAllowed, rolled, short, dropped, suggested, rows,
 *              extra, critRules, decided: {key, n}, toRoll: {key, n} }. */
const clamp = (lo, hi, v) => Math.min(hi, Math.max(lo, v));
const sum = (xs) => xs.reduce((a, b) => a + b, 0);

/** The dice a step keeps: all it has, less those dropped. */
function keep(dice, count, drop) {
  const all = Array.isArray(dice) ? dice : [];
  let dropped = [], suggested = false;
  if (Array.isArray(drop)) dropped = drop.filter((i) => i >= 0 && i < all.length);
  const left = all.length - dropped.length;
  if (left > count) { // the surplus, most in the roller's favour first, from the dice not already dropped
    suggested = true;
    const picked = new Set(dropped);
    dropped = [...dropped, ...all.map((d, i) => [d, i]).filter(([, i]) => !picked.has(i)).sort((x, y) => y[0] - x[0] || y[1] - x[1]).slice(0, left - count).map((x) => x[1])].sort((x, y) => x - y);
  }
  const gone = new Set(dropped), idx = all.map((_, i) => i).filter((i) => !gone.has(i));
  return { all, idx, kept: idx.map((i) => all[i]), dropped, suggested, short: Math.max(0, count - idx.length) };
}
/** Sorts kept dice into miss / hit / crit by their original index. */
function sortRows(k, ok, critOn) {
  const rows = { miss: [], hit: [], crit: [] };
  k.idx.forEach((i, j) => (!ok[j] ? rows.miss : critOn != null && k.kept[j] >= critOn ? rows.crit : rows.hit).push(i));
  return rows;
}
const partsFor = (conds, key, sign = 1, capped = true) => conds.filter((c) => c.on && Number(c.effect?.[key]))
  .map((c) => ({ id: c.id, label: c.label, delta: sign * Number(c.effect[key]), capped }));
const labelsWith = (conds, keys) => conds.filter((c) => c.on && keys.some((k) => c.effect?.[k])).map((c) => c.label);
const blank = (k) => ({ rows: { miss: [], hit: [], crit: [] }, dropped: k?.dropped || [], suggested: !!k?.suggested, short: k?.short || 0 });

export function attackSteps(a = {}) {
  const conds = a.conds || [], set = a.set || {}, adj = a.adj || {}, over = a.over || {}, dice = a.dice || {}, drop = a.drop || {};
  const eff = conditionEffects(conds), snap = !!eff.snapShot;
  // Snap shooting switches hit crits and hit re-rolls off by default; a rule the player forces back on (force) applies.
  const forced = snap ? conditionEffects(conds.filter((c) => c.force && !c.effect?.snapShot)) : eff;
  const hitCrit = snap ? forced.critAutoWound || forced.critExtraHits || forced.critHit : true;

  /* hit */
  const hitMods = partsFor(conds, "hit"), rawHit = sum(hitMods.map((p) => p.delta));
  const hit = { count: 0, need: null, fixed: false, parts: [], capped: false, critOn: null, rerollAllowed: !snap || !!forced.rerollHit, rolled: false, extra: 0, critRules: [], ...blank() };
  const known = over.attacks ?? a.attacks, attacks = known ?? 0;
  let autoWounds = 0, woundRolls = 0;
  if (a.autoHit) {
    Object.assign(hit, { rolled: known != null, rerollAllowed: false });
    woundRolls = attacks;
  } else {
    hit.count = attacks;
    hit.critOn = !hitCrit ? null : set.critHit ?? Math.min(6, forced.critHit ?? 6);
    if (set.hit != null) Object.assign(hit, { need: set.hit, fixed: true });
    else if (snap) Object.assign(hit, { need: 6, fixed: true });
    else if (a.bs != null) {
      hit.parts = [...partsFor(conds, "hitOn", -1, false), ...hitMods];
      hit.capped = clampPm1(rawHit) !== rawHit;
      // BS is a characteristic: rules that worsen or improve it apply first, and it stays within 2+ to 6+; the hit
      // roll's own modifier (capped at ±1) then applies to the roll.
      hit.need = clamp(2, 6, clamp(2, 6, a.bs + (eff.hitOn || 0)) - clampPm1(eff.hit) + (adj.hit ?? 0));
    }
    const k = keep(dice.hit, hit.count, drop.hit);
    Object.assign(hit, blank(k));
    if (hit.count > 0 && k.kept.length && hit.need == null) hit.rows = { ...hit.rows, unsorted: k.idx };
    if (hit.count > 0 && k.kept.length && hit.need != null) {
      const r = hitStep(k.kept, { hitOn: hit.need, mod: 0, critOn: hit.critOn ?? 7, critExtraHits: forced.critExtraHits, critAutoWound: !!forced.critAutoWound });
      hit.rows = sortRows(k, r.ok, hit.critOn);
      if (k.short === 0) { Object.assign(hit, { rolled: true, extra: r.extra }); autoWounds = r.autoWounds; woundRolls = r.toWound; }
    }
    hit.critRules = labelsWith(snap ? conds.filter((c) => c.force) : conds, ["critExtraHits", "critAutoWound", "critHit"]);
  }
  hit.decided = { key: "wounds", n: over.autoWounds ?? autoWounds };
  hit.toRoll = { key: "woundRolls", n: over.woundRolls ?? woundRolls };

  /* wound */
  const wMods = partsFor(conds, "wound"), rawW = sum(wMods.map((p) => p.delta));
  const wound = { count: hit.toRoll.n, need: null, fixed: set.wound != null, parts: wMods, capped: clampPm1(rawW) !== rawW, critOn: set.critWound ?? Math.min(6, a.critWoundOn ?? 6, eff.critWound ?? 6),
    rerollAllowed: true, rolled: false, extra: 0, critRules: labelsWith(conds, ["critMortals", "critWound"]) };
  wound.need = set.wound ?? (a.woundOn == null ? null : clamp(2, 6, a.woundOn - clampPm1(eff.wound) + (adj.wound ?? 0)));
  const kw = keep(dice.wound, wound.count, drop.wound);
  Object.assign(wound, blank(kw));
  let dev = 0, wounds = 0;
  if (wound.count === 0) wound.rolled = hit.rolled || over.woundRolls != null;
  else if (kw.kept.length && wound.need == null) wound.rows = { ...wound.rows, unsorted: kw.idx };
  else if (kw.kept.length && wound.need != null) {
    const r = woundStep(kw.kept, { woundOn: wound.need, mod: 0, critOn: wound.critOn, critMortals: eff.critMortals });
    wound.rows = sortRows(kw, r.ok, wound.critOn);
    if (kw.short === 0) { wound.rolled = true; dev = r.critMortals; wounds = r.wounds; }
  }
  wound.decided = { key: "unsaved", n: over.dev ?? dev };
  wound.toRoll = { key: "saveRolls", n: over.saveRolls ?? (wound.rolled ? wounds + hit.decided.n : 0) };

  /* save */
  const sMods = partsFor(conds, "save"), rawS = sum(sMods.map((p) => p.delta));
  // Save rolls take every modifier: only hit and wound rolls are capped at ±1.
  const save = { count: wound.toRoll.n, need: null, fixed: set.save != null, parts: sMods.map((p) => ({ ...p, capped: false })), capped: false, critOn: null, rerollAllowed: true, rolled: false, extra: 0, critRules: [] };
  save.need = set.save ?? clamp(2, 7, (a.saveOn ?? 7) - (Number(eff.save) || 0) + (adj.save ?? 0));
  const ks = keep(dice.save, save.count, drop.save);
  Object.assign(save, blank(ks));
  let failed = 0;
  if (save.need >= 7 || save.count === 0) { save.rolled = wound.rolled || over.saveRolls != null; failed = save.count; if (save.need >= 7) save.count = 0; }
  else if (ks.kept.length) {
    const r = saveStep(ks.kept, { saveOn: save.need, mod: 0 });
    save.rows = sortRows(ks, r.ok, null);
    if (ks.short === 0) { save.rolled = true; failed = r.failed; }
  }
  save.decided = { key: "unsaved", n: over.unsaved ?? (save.rolled ? failed + wound.decided.n : 0) };
  save.toRoll = { key: "damageRolls", n: diceFixed(a.damage) != null ? 0 : save.decided.n };

  /* damage */
  const devN = Math.min(wound.decided.n, save.decided.n), failedN = save.decided.n - devN;
  const split = save.rolled ? attackDamages(failedN, devN, a.damage ?? "1", dice.damage) : null;
  const perWound = split ? [...split.saves, ...split.dev] : null;
  // An ignore-wounds roll made for a different set of wounds no longer applies.
  const ig0 = dice.ignore, ig = ig0 && split && (ig0.saves?.left || []).length === split.saves.length && (ig0.dev?.left || []).length === split.dev.length ? ig0 : null;
  const left = ig ? [...ig.saves.left, ...ig.dev.left] : perWound;
  const dealt = left ? sum(left) : 0, ignored = perWound && left ? sum(perWound) - sum(left) : 0;
  const damage = { count: save.decided.n, perWound, dealt, ignored, mortal: split ? sum(ig ? ig.dev?.left || [] : split.dev) : 0,
    decided: { key: "dealt", n: dealt }, toRoll: { key: "ignored", n: ignored } };

  return { eff, order: ["hit", "wound", "save", "damage"], hit, wound, save, damage };
}
