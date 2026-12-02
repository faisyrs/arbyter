// Engine module: steps. Part of the shared engine (no DOM, no network); js/engine.js is the public entry.
import { RULESET, clampPm1 } from "../ruleset.js";
import { attackDamages, diceFixed, hitStep, modifyCharacteristic, saveStep, woundStep, woundTarget } from "./attack.js";
import { conditionEffects } from "./rules.js";
import { resolveSaves } from "./allocation.js";

/* ---------- one attack, every step: hit → wound → save → damage ----------
 * attackSteps works each step out again from the whole record (the base numbers, the rules switched on, the
 * player's typed numbers and corrections, the dice rolled and dropped), so any step can be reopened and changed.
 * A change upstream never throws dice away: a step that needs more dice than it has is short, one that has more
 * drops the surplus (the dice most in the roller's favour unless the player picked others).
 *
 * a: { attacks, autoHit, bs, woundOn, critWoundOn, saveOn (7 = none), damage, ignoreOn, conds,
 *      set: {hit, wound, save, critHit, critWound}, adj: {hit, wound, save}, over: {attacks, autoWounds, woundRolls,
 *      dev, saveRolls, unsaved}, dice: {hit, wound, save, damage, ignore}, drop: {hit, wound, save},
 *      (a null in the hit, wound or save dice is a die not rolled yet: it takes a place in the count, is never surplus,
 *      and the step waits for it)
 *      weapon?: {A, S, AP, D, instances, bonus, rolledA?: number[]}, target?: {T, Sv, invuln} }
 * With `weapon`, the attack count, wound target, save target and damage come from the weapon's characteristics as
 * the rules switched on change them (each step's `char` shows the sum); without it, attacks, woundOn, saveOn and
 * damage are taken as given.
 * Each step: { count, need, fixed, parts, capped, critOn, rerollAllowed, rolled, short, unrolled, dropped, suggested, rows,
 *              extra, critRules, decided: {key, n}, toRoll: {key, n} }. */
const clamp = (lo, hi, v) => Math.min(hi, Math.max(lo, v));
const sum = (xs) => xs.reduce((a, b) => a + b, 0);

/** The dice a step keeps: all it has, less those dropped. A null is a die not rolled yet: it takes its place in the
    count (`unrolled`, by index) but is never dropped and has no result. */
function keep(dice, count, drop) {
  const all = Array.isArray(dice) ? dice : [], rolledAt = (i) => all[i] != null;
  let dropped = [], suggested = false;
  if (Array.isArray(drop)) dropped = drop.filter((i) => i >= 0 && i < all.length && rolledAt(i));
  const left = all.length - dropped.length;
  if (left > count) { // the surplus, most in the roller's favour first, from the rolled dice not already dropped
    suggested = true;
    const picked = new Set(dropped);
    dropped = [...dropped, ...all.map((d, i) => [d, i]).filter(([, i]) => rolledAt(i) && !picked.has(i)).sort((x, y) => y[0] - x[0] || y[1] - x[1]).slice(0, left - count).map((x) => x[1])].sort((x, y) => x - y);
  }
  const gone = new Set(dropped), unrolled = all.map((_, i) => i).filter((i) => !rolledAt(i));
  const idx = all.map((_, i) => i).filter((i) => rolledAt(i) && !gone.has(i));
  return { all, idx, kept: idx.map((i) => all[i]), dropped, suggested, unrolled, short: Math.max(0, count - idx.length - unrolled.length) };
}
/** Every place in the count has a rolled die. */
const complete = (k) => k.short === 0 && k.unrolled.length === 0;
/** Sorts kept dice into miss / hit / crit by their original index. */
function sortRows(k, ok, critOn) {
  const rows = { miss: [], hit: [], crit: [] };
  k.idx.forEach((i, j) => (!ok[j] ? rows.miss : critOn != null && k.kept[j] >= critOn ? rows.crit : rows.hit).push(i));
  return rows;
}
const partsFor = (conds, key, sign = 1, capped = true) => conds.filter((c) => c.on && Number(c.effect?.[key]))
  .map((c) => ({ id: c.id, label: c.label, delta: sign * Number(c.effect[key]), capped }));
const labelsWith = (conds, keys) => conds.filter((c) => c.on && keys.some((k) => c.effect?.[k])).map((c) => c.label);
const numOf = (v) => { const n = parseInt(String(v ?? "").replace(/[^\d-]/g, ""), 10); return Number.isFinite(n) ? n : null; };
/** AP as penetration: AP -1, "1" or "−1" is 1; null when the weapon has none. */
const penOf = (v) => (numOf(v) == null ? null : Math.abs(numOf(v)));
/** A characteristic's number: null for -, * or N/A (never changed) and for dice (changed per roll). */
const charNum = (v) => (/^\s*(?:-|\*|N\/A)?\s*$/i.test(String(v ?? "")) ? null : diceFixed(v));
/** One characteristic as the card shows it: {key, base, parts, value}, or null when nothing changes it. */
function charSum(key, base, changes, limit) {
  if (!changes.length || /^\s*(?:-|\*|N\/A)?\s*$/i.test(String(base ?? ""))) return null;
  const n = key === "AP" ? penOf(base) : charNum(base);
  return { key, base: n ?? String(base), parts: changes.map((c) => ({ label: c.label, op: c.op, v: c.v })), value: n == null ? null : modifyCharacteristic(n, changes, limit) };
}
const blank = (k) => ({ rows: { miss: [], hit: [], crit: [] }, dropped: k?.dropped || [], suggested: !!k?.suggested, short: k?.short || 0, unrolled: k?.unrolled?.length || 0 });

export function attackSteps(a = {}) {
  // A switched-on rule that denies cover cancels the cover condition.
  const conds0 = a.conds || [], noCover = conds0.some((c) => c.on && c.effect?.ignoreCover);
  const conds = noCover ? conds0.map((c) => (c.id === "cover" ? { ...c, on: false } : c)) : conds0, set = a.set || {}, adj = a.adj || {}, over = a.over || {}, dice = a.dice || {}, drop = a.drop || {};
  const eff = conditionEffects(conds), snap = !!eff.snapShot;
  // Snap shooting switches hit crits and hit re-rolls off by default; a rule the player forces back on (force) applies.
  const forced = snap ? conditionEffects(conds.filter((c) => c.force && !c.effect?.snapShot)) : eff;
  const hitCrit = snap ? forced.critAutoWound || forced.critExtraHits || forced.critHit : true;
  const lim = RULESET.limits, w = a.weapon, tg = a.target || {}, chars = eff.chars || { A: [], S: [], T: [], AP: [], D: [] };
  const chr = w ? { A: charSum("A", w.A, chars.A, lim.A), S: charSum("S", w.S, chars.S, lim.S), T: charSum("T", tg.T, chars.T, lim.T), AP: charSum("AP", w.AP, chars.AP, lim.AP), D: charSum("D", w.D, chars.D, lim.D) } : {};
  // The attack count: each model's A (fixed, or its rolled total) changed per model, plus any bonus attacks.
  let fromWeapon;
  if (w) {
    const per = charNum(w.A), n = Number(w.instances) || 0;
    const each = per != null ? Array(n).fill(per) : Array.isArray(w.rolledA) && w.rolledA.length === n ? w.rolledA : null;
    if (each) fromWeapon = sum(each.map((x) => modifyCharacteristic(x, chars.A, lim.A))) + (Number(w.bonus) || 0);
  }

  /* hit */
  const hitMods = partsFor(conds, "hit"), rawHit = sum(hitMods.map((p) => p.delta));
  const hit = { count: 0, need: null, fixed: false, parts: [], capped: false, critOn: null, rerollAllowed: !snap || !!forced.rerollHit, rolled: false, extra: 0, critRules: [], ...blank() };
  // The Attacks step: the weapons' attacks (each model's A changed per model, plus Blast and half-range bonus), then
  // the attacks rules add to the total (extraAttacks). Unknown (null) until a random A is rolled.
  const extra = Number(eff.extraAttacks) || 0, base = fromWeapon ?? a.attacks;
  const known = over.attacks ?? (base == null ? null : Math.max(0, base + extra)), attacks = known ?? 0;
  const attacksStep = { count: known, char: chr.A ?? null, bonus: Number(w?.bonus) || 0, extra, rolled: known != null };
  hit.char = chr.A ?? null;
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
      if (complete(k)) { Object.assign(hit, { rolled: true, extra: r.extra }); autoWounds = r.autoWounds; woundRolls = r.toWound; }
    }
    hit.critRules = labelsWith(snap ? conds.filter((c) => c.force) : conds, ["critExtraHits", "critAutoWound", "critHit"]);
  }
  hit.decided = { key: "wounds", n: over.autoWounds ?? autoWounds };
  hit.toRoll = { key: "woundRolls", n: over.woundRolls ?? woundRolls };

  /* wound */
  const wMods = partsFor(conds, "wound"), rawW = sum(wMods.map((p) => p.delta));
  const wound = { count: hit.toRoll.n, need: null, fixed: set.wound != null, parts: wMods, capped: clampPm1(rawW) !== rawW, critOn: set.critWound ?? Math.min(6, a.critWoundOn ?? 6, eff.critWound ?? 6),
    rerollAllowed: true, rolled: false, extra: 0, critRules: labelsWith(conds, ["critMortals", "critWound"]) };
  wound.char = chr.S ?? null;
  const S = w && charNum(w.S) != null ? modifyCharacteristic(charNum(w.S), chars.S, lim.S) : null;
  const T = charNum(tg.T) != null ? modifyCharacteristic(charNum(tg.T), chars.T, lim.T) : null;
  Object.assign(wound, { T, charT: chr.T ?? null }); // the target's Toughness, changed by the rules switched on
  const woundOn = S != null && T != null ? woundTarget(S, T) : a.woundOn;
  Object.assign(wound, { S, base: woundOn ?? null }); // the changed Strength and the target before modifiers
  wound.need = set.wound ?? (woundOn == null ? null : clamp(2, 6, woundOn - clampPm1(eff.wound) + (adj.wound ?? 0)));
  const kw = keep(dice.wound, wound.count, drop.wound);
  Object.assign(wound, blank(kw));
  let dev = 0, wounds = 0;
  if (wound.count === 0) wound.rolled = hit.rolled || over.woundRolls != null;
  else if (kw.kept.length && wound.need == null) wound.rows = { ...wound.rows, unsorted: kw.idx };
  else if (kw.kept.length && wound.need != null) {
    const r = woundStep(kw.kept, { woundOn: wound.need, mod: 0, critOn: wound.critOn, critMortals: eff.critMortals });
    wound.rows = sortRows(kw, r.ok, wound.critOn);
    if (complete(kw)) { wound.rolled = true; dev = r.critMortals; wounds = r.wounds; }
  }
  wound.decided = { key: "unsaved", n: over.dev ?? dev };
  wound.toRoll = { key: "saveRolls", n: over.saveRolls ?? (wound.rolled ? wounds + hit.decided.n : 0) };

  /* save */
  const sMods = partsFor(conds, "save"), rawS = sum(sMods.map((p) => p.delta));
  // Save rolls take every modifier: only hit and wound rolls are capped at ±1.
  const save = { count: wound.toRoll.n, need: null, fixed: set.save != null, parts: sMods.map((p) => ({ ...p, capped: false })), capped: false, critOn: null, rerollAllowed: true, rolled: false, extra: 0, critRules: [] };
  save.char = chr.AP ?? null;
  // AP worsens the armour save only; an invulnerable save ignores it.
  // Save modifiers (rules' bonuses, the player's one easier / harder) change the armour save; an invulnerable save is
  // never modified.
  const sMod = (adj.save ?? 0) - (Number(eff.save) || 0);
  let saveOn = a.saveOn;
  if (w && tg.Sv != null) {
    const pen = penOf(w.AP) == null ? 0 : modifyCharacteristic(penOf(w.AP), chars.AP, lim.AP), sv = numOf(tg.Sv), inv = numOf(tg.invuln);
    const armour = sv == null || sv >= 7 ? 7 : Math.min(7, sv + pen), armourNeed = sv == null || sv >= 7 ? 7 : clamp(2, 7, sv + pen + sMod);
    saveOn = Math.min(armour, inv ?? 7);
    save.invuln = inv != null && inv < armourNeed; // the invulnerable save set the number
    save.need = set.save ?? Math.min(armourNeed, inv ?? 7);
  } else save.need = set.save ?? clamp(2, 7, (saveOn ?? 7) + sMod);
  save.invuln ??= false;
  save.base = saveOn ?? 7;
  const ks = keep(dice.save, save.count, drop.save);
  Object.assign(save, blank(ks));
  let failed = 0;
  // Saves per allocation group (05.04): once every save die is rolled, each is resolved against the group it reaches.
  const al = a.alloc;
  const grouped = !!(al?.groups?.length && w);
  const rArgs = grouped && { groups: al.groups, order: al.order || [], precision: al.precision ?? null, prefer: al.prefer || [], saves: ks.kept, pen: penOf(w.AP) == null ? 0 : modifyCharacteristic(penOf(w.AP), chars.AP, lim.AP),
    saveMod: Number(eff.save) || 0, set: set.save ?? null, adj: adj.save ?? 0, damage: w.D ?? "1", dChanges: chars.D, dLimit: lim.D, dev: wound.decided.n,
    damageDice: (dice.damage || []).map((d) => (typeof d === "number" ? d : d?.total)), ignoreOn: a.ignoreOn ?? null, ignoreDice: dice.ignoreDice || [] };
  let res = grouped && over.unsaved == null && (save.count === 0 ? wound.rolled || over.saveRolls != null : complete(ks)) ? resolveSaves(rArgs) : null;
  let noSave = false;
  if (grouped) { // each group's save target, known before any die is rolled
    const probe = res || resolveSaves({ ...rArgs, saves: [], dev: 0 });
    // No group can save (AP beyond every Sv, no invulnerable save): every wound fails, still allocated group by group.
    noSave = probe.order.every((id) => probe.needs[id] >= 7 && (al.groups.find((g) => g.id === id)?.invuln ?? 7) >= 7);
    if (noSave && !res && over.unsaved == null && (wound.rolled || over.saveRolls != null)) res = resolveSaves({ ...rArgs, saves: Array(save.count).fill(1) });
    save.groups = probe.order.map((id) => al.groups.find((g) => g.id === id)).map((g) => ({ ...g, need: probe.needs[g.id] }));
    // The step's number is the best target any group has, so a group that can save (a character's invulnerable
    // save behind a bodyguard with none) still gets its dice; each die is then judged against its own group.
    save.need = Math.min(...save.groups.map((g) => Math.min(g.need, g.invuln ?? 7)));
  }
  if (res) {
    save.resolution = res;
    const at = (rw) => ks.idx[rw.index];
    if (noSave) save.count = 0; // nothing to roll: the wounds went through unsaved
    save.sorted = noSave ? null : res.rows.map((x) => ({ ...x, at: at(x) })); // lowest first, each with its place in the roll
    save.rows = noSave ? { miss: [], hit: [], crit: [], spare: [] } : { miss: res.rows.filter((x) => x.saved === false).map(at), hit: res.rows.filter((x) => x.saved).map(at), crit: [], spare: res.rows.filter((x) => x.group == null).map(at) };
    save.rolled = true;
  }
  if (res) failed = res.unsaved - wound.decided.n;
  else if (save.need >= 7 || save.count === 0) { save.rolled = wound.rolled || over.saveRolls != null; failed = save.count; if (save.need >= 7) save.count = 0; }
  else if (ks.kept.length) {
    const r = saveStep(ks.kept, { saveOn: save.need, mod: 0 });
    save.rows = sortRows(ks, r.ok, null);
    if (complete(ks)) { save.rolled = true; failed = r.failed; }
  }
  save.decided = { key: "unsaved", n: over.unsaved ?? (save.rolled ? failed + wound.decided.n : 0) };
  save.toRoll = { key: "damageRolls", n: diceFixed(w ? w.D : a.damage) != null ? 0 : save.decided.n };

  /* damage */
  const devN = Math.min(wound.decided.n, save.decided.n), failedN = save.decided.n - devN;
  // Known once the saves are rolled or the unsaved count is typed.
  const split0 = save.rolled || over.unsaved != null ? attackDamages(failedN, devN, (w ? w.D : a.damage) ?? "1", dice.damage) : null;
  // Each damage roll, or the fixed D, is changed per wound and is never below 1.
  const dmod = (xs) => (w && chars.D.length ? xs.map((x) => modifyCharacteristic(x, chars.D, lim.D)) : xs);
  const split = split0 && { saves: dmod(split0.saves), dev: dmod(split0.dev) };
  const perWound = split ? [...split.saves, ...split.dev] : null;
  // An ignore-wounds roll made for a different set of wounds no longer applies.
  const ig0 = dice.ignore, ig = ig0 && split && (ig0.saves?.left || []).length === split.saves.length && (ig0.dev?.left || []).length === split.dev.length ? ig0 : null;
  const left = ig ? [...ig.saves.left, ...ig.dev.left] : perWound;
  const dealt = left ? sum(left) : 0, ignored = perWound && left ? sum(perWound) - sum(left) : 0;
  const damage = { count: save.decided.n, dev: devN, failed: failedN, char: chr.D ?? null, split, perWound, dealt, ignored, mortal: split ? sum(ig ? ig.dev?.left || [] : split.dev) : 0,
    decided: { key: "dealt", n: dealt }, toRoll: { key: "ignored", n: ignored } };
  if (res) { // the resolution decides which models take what
    const fails = res.rows.filter((x) => x.saved === false && !x.waiting), sumOf = (xs, k) => sum(xs.map((x) => x[k]));
    Object.assign(damage, { hits: res.hits, pending: res.pending, split: { saves: fails.map((x) => x.damage), dev: res.mortal.map((x) => x.damage) },
      perWound: [...fails, ...res.mortal].map((x) => x.damage), dealt: sumOf(fails, "lost") + sumOf(res.mortal, "lost"),
      ignored: sumOf(fails, "ignored") + sumOf(res.mortal, "ignored"), mortal: sumOf(res.mortal, "lost") });
    damage.decided = { key: "dealt", n: damage.dealt }; damage.toRoll = { key: "ignored", n: damage.ignored };
    // For the log: what each model lost, and only the dice the resolution used.
    damage.logged = { damage: fails.map((x) => x.lost), mortal: sumOf(res.mortal, "lost"), dmgDice: (dice.damage || []).slice(0, res.usedDamage).map((d) => (typeof d === "number" ? d : d?.total)),
      ignoreDice: (dice.ignoreDice || []).slice(0, res.usedIgnore) };
  }

  return { eff, order: ["hit", "wound", "save", "damage"], attacks: attacksStep, hit, wound, save, damage };
}

/** The main button under a step of the attack card. A step with dice still to roll (none rolled yet, a die sent back,
 * or more dice than it has) rolls them ("roll"); once every die is rolled it names what it carries to the next step,
 * automatic results included ("3 wound rolls + 1 auto-wound", "2 saves + 1 mortal", "2 unsaved"), and moves there
 * without rolling ("next"), so the button always acts on the step in view. A weapon that hits automatically has no hit
 * roll: its hit step carries its wound rolls on. `has`: dice are already rolled for this step. */
const ROLL_WORD = { hit: " to hit", wound: " to wound", save: " saves" };
const CARRY = { hit: [["wound roll", "wound rolls"], ["auto-wound", "auto-wounds"]], wound: [["save", "saves"], ["mortal", "mortals"]] };
export function stepButton(S, key, { has = false, autoHit = false } = {}) {
  const st = S[key];
  const rollable = !!st.count && !(key === "save" && st.need >= 7);
  const toRoll = has ? (st.short || 0) + (st.unrolled || 0) : st.count;
  if (key === "hit" && autoHit && !st.rolled) return { label: "Wound rolls ▸", act: "next", disabled: true };
  if (!(key === "hit" && autoHit) && rollable && toRoll > 0) return { label: "Roll " + toRoll + ROLL_WORD[key] + " ▸", act: "roll", disabled: false };
  if (key === "save") return { label: (st.decided.n === 1 ? "1 injury" : st.decided.n + " injuries") + " ▸", act: "next", disabled: !st.rolled }; // an injury: a hit that got through
  const word = (n, [one, many]) => n + " " + (n === 1 ? one : many);
  const [rolls, auto] = CARRY[key], parts = [st.toRoll.n ? word(st.toRoll.n, rolls) : null, st.decided.n ? word(st.decided.n, auto) : null].filter(Boolean);
  return { label: (parts.join(" + ") || word(0, rolls)) + " ▸", act: "next", disabled: !st.rolled };
}

/** Whether a rolled die may go back to be rolled again: each die once (a rule's re-roll counts), and never where the
 * step allows no re-rolls (snap shooting). `rerolled`: the indexes already re-rolled. */
export function canSendBack({ rerolled, index, rerollAllowed }) {
  if (!rerollAllowed) return { ok: false, reason: "No re-rolls here: snap shooting allows none." };
  if (rerolled?.has(index)) return { ok: false, reason: "That die has already been re-rolled." };
  return { ok: true, reason: null };
}
