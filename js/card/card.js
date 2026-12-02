// The attack card: one attack's state (newAttack), its numbers from the engine (attackCalc), the card over the board
// (openAttackCard), and applying the result (applyHits, allocateAttack, applyAllocation) with its log entry (attackLog).
import * as E from "../engine.js";
import { el, btn, toast, holdable } from "../ui/dom.js";
import { units, render, snap, gs, act, commit, sheetFor, membersOf, unitById, visTo, factionOf, rules, strats, loadStrats, shooter, logDice, cinemaFinale, openShootCard, openFightCard, openSheet, SIDE_COLOR } from "../ui/bridge.js";
import { openRule, openCorrection, openWeapon } from "./popups.js";
import { headCounts } from "./counts.js";
import { picking, setPicking, pickBar, endPick, startModelPick, startOrderPick } from "./pickers.js";
import { backToWeapons } from "./weapons.js";
import { recordUndo, undoAttack, canUndo, rebaseUndo } from "./undo.js";
import { diceArea, animated } from "./dice.js";

/* ---------- attack sequence: Fire → hit → wound → save → damage → ignored wounds; every number can be edited ---------- */
export function diceRow(rolls, okFn, { critFn, onEdit, fresh } = {}) {
  const row = el("div", { class: "dice" });
  const order = rolls.map((v, i) => [v, i]).sort((a, b) => b[0] - a[0]);
  order.forEach(([v, i], k) => {
    const ok = okFn(v);
    const d = el("span", { class: "die" + (ok ? "" : " fail") + (critFn?.(v) ? " crit" : "") + (fresh ? " roll" : ""), title: "Tap to change this die", style: fresh ? "animation-delay:" + k * 35 + "ms" : "" }, String(v));
    if (fresh) { d.classList.remove("fail"); setTimeout(() => ok || d.classList.add("fail"), 700 + k * 35); }
    d.onclick = () => onEdit?.(i, (v % 6) + 1);
    row.append(d);
  });
  return row;
}
/* ---------- one attack: shared by the page view and the splash overlay ----------
   The attack object holds the dice and the player's choices; attackCalc works out every step from them with the
   engine (E.hitStep, E.woundStep, E.saveStep), applying the conditions that are switched on (E.attackConditions:
   weapon abilities and effects automatically, ability text as suggestions) plus the player's own modifiers and
   re-rolls. Any die can be changed by tapping it, and any count can be typed over. */
const setupFor = (w, vs, v, q) => E.attackSetup(w, vs, v, { instances: q.shots || q.models || 1, halfInstances: q.halfShots || 0, cover: (q.coverShots || 0) > 0 && q.coverShots >= (q.shots || 0) });
export function newAttack(attacker, m, w, v, q, opts = {}) {
  const vs = sheetFor(v), ms = sheetFor(m), st = gs();
  const near = opts.melee ? E.meleeReach(m, v) : visTo(m, v);
  const setup = setupFor(w, vs, v, q);
  const faction = factionOf(m, ms), det = E.playerSetup(st, m.side).detachment || null;
  const attackerRules = rules()?.factions?.[faction]?.army || [], detachmentRules = E.detachmentList(det).map((dn) => rules()?.detachments?.[faction]?.[dn]).filter(Boolean);
  // Units attached to the attacker (a leader and its bodyguard) bring their abilities; a leader's apply while it leads.
  const group = E.attachedGroup(st, m).filter((x) => x.id !== m.id).map((x) => ({ sheet: sheetFor(x), leading: E.isLeading(st, x) })).filter((g) => g.sheet);
  if (!strats()) loadStrats();
  const used = E.stratagemsUsedOn(st, E.attachedGroup(st, m).map((x) => x.id), strats() || []);
  const halfRange = opts.melee ? undefined : (q.halfShots || 0) >= (q.shots || 1) ? true : !q.halfShots ? false : undefined;
  const conds = E.attackConditions({ weapon: w, attacker: m, attackerLeading: E.isLeading(st, m), target: v, attackerSheet: ms, targetSheet: vs, melee: !!opts.melee, attackerRules, detachmentRules, groupSheets: group, stratagems: used, turn: st.turn?.started ? st.turn : null, halfRange, cover: setup.cover });
  // Weapon rules the player can switch on: the common ones listed (off) on their steps, the rest under "Other rules".
  const tk = [...(vs?.keywords || v.keywords || []), ...(vs?.faction_keywords || [])];
  const options = E.weaponOptions({ melee: !!opts.melee, autoHit: !!setup.rules?.autoHit, targetKeywords: tk, have: conds });
  conds.push(...options.likely);
  return { attacker, m, w, v, q, opts, setup, near, conds, vs, others: options.others,
    set: {}, adj: {}, drop: {},
    attacks: setup.attacks, atkRoll: null, hitOn: setup.bs, critHitOn: 6, woundOn: setup.woundOn, critWoundOn: setup.critWoundOn,
    saveOn: setup.saveOn, damage: setup.damage, ignoreOn: setup.ignoreOn,
    hit: null, hitFirst: null, hitRe: [], wound: null, woundFirst: null, woundRe: [], save: null, saveFirst: null, saveRe: [], dmg: null, ignoreRoll: null, pickRe: null,
    over: {}, fresh: null, genN: 0, alloc: { order: null, auto: true, precision: null } };
}
/** Re-read the weapon (by name) and the target's profile from the corrected datasheets and work the base numbers out
    again; the dice, conditions and the player's choices stay. */
export function refreshAttack(A) {
  const ms = sheetFor(A.m), vs = sheetFor(A.v);
  const w = (A.opts.melee ? ms?.melee : ms?.ranged)?.find((x) => x.name === A.w.name);
  if (w) A.w = w;
  A.vs = vs;
  const setup = setupFor(A.w, vs, A.v, A.q), typedDamage = A.damage !== A.setup.damage, typedIgnore = A.ignoreOn !== A.setup.ignoreOn;
  A.setup = setup;
  A.hitOn = setup.bs; A.woundOn = setup.woundOn; A.critWoundOn = setup.critWoundOn; A.saveOn = setup.saveOn; if (!typedDamage) A.damage = setup.damage; if (!typedIgnore) A.ignoreOn = setup.ignoreOn; // typed by the player: kept; the other numbers are recomputed (the rules switched on change them, and the Save tab's typed target and − / + are in A.set and A.adj)
  if (!A.atkRoll) A.attacks = setup.attacks;
  rebaseUndo(A, ["damage", "ignoreOn", "attacks"]); // a correction, not a change undo takes back
  return A;
}
// The engine's input for this attack: the base numbers, the rules, typed numbers, corrections, and every die rolled
// or dropped.
export function attackInput(A) {
  const o = A.over;
  return { attacks: o.attacks ?? A.attacks, autoHit: !!A.setup.rules?.autoHit, bs: A.hitOn, woundOn: A.woundOn, critWoundOn: A.critWoundOn,
    saveOn: A.saveOn ?? 7, damage: A.damage, ignoreOn: A.ignoreOn, conds: A.conds,
    set: { ...A.set, ...(A.critHitOn !== 6 ? { critHit: A.critHitOn } : {}) }, adj: A.adj,
    over: { attacks: o.attacks, autoWounds: o.autoWounds, woundRolls: o.woundRolls, dev: o.dev, saveRolls: o.saveRolls, unsaved: o.unsaved },
    dice: { hit: A.hit, wound: A.wound, save: A.save, damage: A.dmg, ignore: A.ignoreRoll, ignoreDice: A.ignoreDice }, drop: A.drop, alloc: allocFor(A),
    // The characteristics the rules change: A per model (rolled totals for dice A), S against T, AP against the armour
    // save (not the invulnerable one), and D (with any half-range bonus already in it).
    weapon: { A: A.w.A, S: A.w.S, AP: A.w.AP, D: A.damage, instances: A.setup.instances, bonus: A.setup.bonus, rolledA: A.atkTotals?.every((t) => t != null) ? A.atkTotals : undefined },
    target: { T: A.setup.T, Sv: A.setup.Sv, invuln: A.setup.invuln } };
}
// The target's allocation groups (core rules 05.03) from the table as it is now, and their order: Auto unless the
// player set one. undefined when a member has no datasheet or Sv: the card then keeps one save target.
export function allocFor(A) {
  const tv = units().find((x) => x.id === A.v.id) || A.v, ms = membersOf(tv).filter((v) => E.isOnTable(v));
  const groups = E.allocationGroups(ms.length ? ms : [tv], sheetFor);
  if (!groups?.length) return undefined;
  A.alloc ??= { order: null, auto: true, precision: null };
  const auto = E.autoOrder(groups), chosen = A.alloc.auto ? [] : (A.alloc.order || []).filter((id) => groups.some((g) => g.id === id));
  const precision = A.setup.rules?.precision && groups.some((g) => g.id === A.alloc.precision) ? A.alloc.precision : null;
  return { groups, order: [...chosen, ...auto.filter((id) => !chosen.includes(id))], precision, prefer: A.alloc.prefer || [] };
}
// Every step of the attack, from the engine, in the shape the views and the log read.
export function attackCalc(A) {
  const steps = E.attackSteps(attackInput(A)), sh = steps.hit, sw = steps.wound, ss = steps.save, R = A.setup.rules;
  const nAtk = R.autoHit ? sh.toRoll.n : sh.count, toWound = sh.toRoll.n, auto = sh.decided.n;
  const hit = sh.rolled && (R.autoHit || sh.count > 0) ? { hits: R.autoHit ? toWound : sh.rows.hit.length + sh.rows.crit.length + sh.extra, extra: sh.extra, autoWounds: auto, toWound, crits: sh.rows.crit.length } : null;
  const dev = sw.decided.n, wounds = sw.toRoll.n, saveable = ss.need < 7;
  const failed = steps.damage.failed, devN = steps.damage.dev; // mortal wounds never exceed the unsaved count
  const split = steps.damage.split ?? E.attackDamages(failed, devN, A.damage, A.dmg);
  // An ignore-wounds roll made for a different set of wounds no longer applies.
  const ignoreFits = !!(A.ignoreRoll && split && A.ignoreRoll.saves.left.length === split.saves.length && A.ignoreRoll.dev.left.length === split.dev.length);
  const left = ignoreFits ? A.ignoreRoll.saves.left : split?.saves || [], devLeft = ignoreFits ? A.ignoreRoll.dev.left : split?.dev || [];
  const sum = (xs) => xs.reduce((x, y) => x + y, 0);
  return { steps, eff: steps.eff, nAtk, hit, critHit: sh.critOn ?? 7, critWound: sw.critOn, toWound, auto, wound: sw.rolled && sw.count > 0 ? { wounds: wounds - auto, critMortals: dev } : null,
    wounds, dev, devN, save: ss.rolled && ss.count > 0 ? { failed } : null, saveable, failed, split, left, devLeft, total: sum(left), mortal: sum(devLeft),
    hitNeed: sh.need, woundNeed: sw.need ?? 4, saveNeed: ss.need };
}
const d6s = (n) => E.rollDice(n);
/* Roll a step; re-rolls in force are made straight away (the first roll is kept to show what changed). A step that
   already has dice and has dice still to roll (a die sent back, now null, or fewer dice than its count) keeps the
   rolled ones and rolls only the rest: a die sent back is rolled in its own place as a re-roll (its first value stays,
   for the log), and is not re-rolled again by a rule. Otherwise every die is rolled afresh. */
export function rollStep(A, key, st, mode) {
  const old = Array.isArray(A[key]) ? A[key] : [], fill = old.length > 0 && (st.short > 0 || old.includes(null));
  const d = fill ? old.slice() : [], first = fill ? (A[key + "First"] || old).slice() : [];
  const back = (fill && A.reroll?.[key]) || new Set(), fresh = [], again = [];
  d.forEach((x, i) => { if (x == null) { d[i] = d6s(1)[0]; if (back.has(i)) again.push(i); else { first[i] = d[i]; fresh.push(i); } } });
  for (const x of d6s(fill ? st.short : st.count)) { fresh.push(d.length); d.push(x); first.push(x); }
  const good = (x) => x !== 1 && ((st.critOn != null && x >= st.critOn) || (st.need != null && x >= st.need));
  const re = mode && st.rerollAllowed ? fresh.filter((i) => (mode === "ones" ? d[i] === 1 : !good(d[i]))) : [];
  for (const i of re) d[i] = d6s(1)[0];
  A[key] = d; A[key + "First"] = first; A[key + "Re"] = [...(fill ? A[key + "Re"] || [] : []), ...again, ...re];
  if (!fill) { delete A.drop[key]; if (A.reroll) delete A.reroll[key]; }
}
/** The attack dice, one roll per weapon ({dice, total}). Going back to the Shoot tab keeps them per weapon label
    (backToWeapons), so a pending attack fired again keeps them. */
export function setAttackRolls(A, rs) {
  A.atkDice = rs.map((r) => r.dice); A.atkRoll = rs.flatMap((r) => r.dice); A.atkTotals = rs.map((r) => r.total);
  A.attacks = rs.reduce((n, r) => n + r.total, 0) + (A.setup.bonus || 0);
}
export function attackRoll(A, step) {
  const c = attackCalc(A), S = c.steps;
  if (step === "attacks" && A.setup.attacksExpr) {
    const old = A.atkDice || [], rs = Array.from({ length: A.setup.instances }, (_, i) => (old[i] && !A.atkBack?.includes(i) ? { dice: old[i], total: A.atkTotals[i] } : E.rollExpr(A.setup.attacksExpr)));
    if (A.atkBack?.length) A.atkRe = [...new Set([...(A.atkRe || []), ...A.atkBack])];
    A.atkBack = [];
    setAttackRolls(A, rs); delete A.over.attacks;
  }
  if (step === "hit") { rollStep(A, "hit", S.hit, c.eff.rerollHit); delete A.over.woundRolls; delete A.over.autoWounds; }
  if (step === "wound") { rollStep(A, "wound", S.wound, c.eff.rerollWound); delete A.over.saveRolls; delete A.over.dev; }
  if (step === "save") { rollStep(A, "save", S.save, null); delete A.over.unsaved; }
  if (step === "damage") { A.dmg = Array.from({ length: c.failed + c.devN }, () => E.rollExpr(A.damage)); A.ignoreRoll = null; }
  if (step === "ignoreOn" && c.split) A.ignoreRoll = { saves: E.applyIgnoreWounds(c.split.saves, A.ignoreOn), dev: E.applyIgnoreWounds(c.split.dev, A.ignoreOn) };
  A.fresh = step; A.pickRe = null;
}
// Tap a die: in re-roll mode it is re-rolled (each die once); otherwise its value steps up by one.
export function tapDie(A, key, i, nv, redraw) {
  if (A.pickRe === key) {
    const r = E.rerollDie({ dice: A[key], first: A[key + "First"], re: A[key + "Re"] }, i, d6s(1)[0]);
    if (!r) return toast("That die has already been re-rolled.");
    A[key] = r.dice; A[key + "First"] = r.first; A[key + "Re"] = r.re;
  } else A[key][i] = nv;
  redraw();
}
const rerollBtn = (A, key, redraw) => btn(A.pickRe === key ? "✓ Done re-rolling" : "Re-roll dice…", () => { A.pickRe = A.pickRe === key ? null : key; redraw(); },
  { cls: A.pickRe === key ? "primary" : "", title: "Then tap each die to re-roll it" });
const rerollHint = (A, key) => (A.pickRe === key ? el("span", { class: "muted", style: "font-size:11px" }, "Tap the dice to re-roll; each die once.") : null);
/* "+ others": a menu of the weapon rules for this step not already listed, then the generic modifiers (+1 / −1). A
   weapon rule joins the list switched on; a generic modifier is added as its own row (id "<id>#<n>", so the same one
   can be added again) that can be switched off or removed. A weapon that hits automatically has no hit-roll modifiers. */
export function plusOthers(A, key, redraw) {
  const stepOf = (o) => (o.steps?.length ? o.steps : [o.step]).includes(key);
  const left = (A.others || []).filter((o) => stepOf(o) && !A.conds.some((c) => c.id === o.id));
  const gens = key === "hit" && A.setup.rules?.autoHit ? [] : E.genericModifiers(key, { melee: !!A.opts.melee });
  if (!left.length && !gens.length) return null;
  const sel = el("select", { title: "Add a weapon rule or a modifier to this roll" }, el("option", { value: "" }, "+ others"),
    left.length ? el("optgroup", { label: "Weapon rules" }, left.map((o) => el("option", { value: o.id, title: o.summary }, o.label))) : null,
    gens.length ? el("optgroup", { label: "Modifiers" }, gens.map((g) => el("option", { value: g.id }, g.label))) : null);
  sel.onchange = () => {
    const o = left.find((x) => x.id === sel.value), g = gens.find((x) => x.id === sel.value);
    if (o) A.conds.push({ ...o, on: true });
    // "+1 attack" chosen again raises the row already there ("+6 attacks") rather than adding another.
    const same = g?.effect.extraAttacks && A.conds.find((c) => c.generic && c.id.startsWith(g.id + "#"));
    if (same) { const k = (same.effect.extraAttacks += g.effect.extraAttacks); same.on = true; same.label = (k < 0 ? "−" : "+") + Math.abs(k) + (Math.abs(k) === 1 ? " attack" : " attacks"); same.summary = same.label + " (added by the player)"; }
    else if (g) { A.genN = (A.genN || 0) + 1; A.conds.push({ ...g, id: g.id + "#" + A.genN, generic: true, source: "added", kind: "generic", step: key, on: true, when: null, summary: g.label + " (added by the player)" }); }
    if (o || g) { A.ui.more = true; redraw(); } // shown even past the first five rows
  };
  return sel;
}
export function openAttack(shooterUnit, m, w, v, q, opts = {}) {
  const A = newAttack(shooterUnit, m, w, v, q, opts);
  return openAttackCard(A);
}
// Back from an attack: to the Targets or Shoot tab it was fired from (A.from; the Shoot tab unless `tab` says), or else to the unit's shooting or fight sheet.
export const attackBack = (A, tab) => (A.from ? backToWeapons(A, tab) : A.opts.melee ? openFightCard(A.attacker) : openShootCard(A.attacker));
/* ---------- the attack card: one fixed-height card over the bottom of the board ----------
   One step at a time (hit, wound, save, damage, as the engine lists them). Before a step's roll: the rules for that
   step, each with a switch and a description that opens in place; the target as a sum; the dice count; Roll. After
   it: the rules fold to one line, the dice sort into miss / hit / crit, and two counters carry the result forward.
   Every number can be corrected, every die changed, re-rolled or dropped; the card's height never changes. */
document.head.append(el("style", {}, `#attackCard{position:absolute;left:50%;transform:translateX(-50%);bottom:8px;z-index:9;width:min(96%,560px);height:min(560px,calc(100% - 16px));
display:flex;flex-direction:column;gap:6px;box-sizing:border-box;padding:10px 12px;border-radius:14px;background:#12202af7;border:2px solid #3a4c57;color:#e8f1f6;font:14px system-ui;box-shadow:0 10px 40px #000a}
#attackCard .ac-head{display:flex;align-items:center;gap:6px}#attackCard .ac-title{font:800 15px system-ui;flex:1;min-width:0}#attackCard .ac-l1{display:flex;align-items:baseline;gap:8px;flex-wrap:wrap}#attackCard .ac-l1 .arr{color:#9fb6c3;font-weight:400;font-size:13px}#attackCard .ac-title .unit{font-size:22px}#attackCard .ac-title .tgt{font-size:18px}#attackCard .ac-l2{margin-top:2px}#attackCard .ac-l3{display:flex;gap:18px;margin-top:2px;font:800 16px system-ui}#attackCard .ac-l3 .val{color:#ffd45c}#attackCard .ac-title .wpn{font-size:16px;color:#ffd45c}#attackCard .ac-title .unit,#attackCard .ac-title .tgt,#attackCard .ac-title .wpn{cursor:pointer;text-decoration:underline dotted #9fd3ff;text-underline-offset:4px}
#attackCard .ac-box.big,#attackCard input.big{font-size:20px;min-width:1.6em;text-align:center}#attackCard input.big{width:3em}#attackCard .ac-title small{display:block;font-weight:400;color:#9fb6c3;font-size:12px}
#attackCard .ac-d6{display:flex;align-items:center;gap:4px;border:1px solid #9fd3ff;border-radius:9px;padding:2px 3px;background:#1b2c36}#attackCard .ac-d6 button{border:none;background:none;color:#fff;font-weight:800;padding:2px 6px}
#attackCard .ac-d6 .r{min-width:24px;height:24px;border-radius:5px;background:#ffd45c;color:#111;font:800 14px system-ui;display:grid;place-items:center}#attackCard .ac-d6 .r:empty{background:#2b3d48}
#attackCard .ac-steps{display:flex;gap:4px}#attackCard .ac-steps button{flex:1;font:700 11px system-ui;padding:3px;border-radius:6px;background:#1b2c36;color:#8fb0c2;border:none}#attackCard .ac-steps button.cur{background:#226c89;color:#fff}#attackCard .ac-steps button:disabled{opacity:.4}
#attackCard .ac-lbl{font:700 10.5px system-ui;letter-spacing:.08em;text-transform:uppercase;color:#8fb0c2}
#attackCard .ac-rules{height:170px;flex:none;overflow-y:auto;border:1px solid #ffffff1a;border-radius:8px;padding:3px}
#attackCard .ac-warn{color:#ffd45c;font-size:12px;padding:2px 6px;border:1px solid #ffd45c55;border-radius:6px;margin:2px 0}#attackCard .ac-groups{border:1px solid #ffffff1a;border-radius:8px;padding:3px 6px;margin:2px 0}#attackCard .ac-gh{display:flex;gap:6px;align-items:center;font:700 11px system-ui;color:#8fb0c2}#attackCard .ac-gh span{flex:1}
#attackCard .ac-grp{display:flex;gap:6px;align-items:center;flex-wrap:wrap;padding:2px 0;font-size:12px}#attackCard .ac-gd{display:inline-flex;flex-direction:column;align-items:center;margin:0 2px}#attackCard .ac-gd small{font:700 10px system-ui}#attackCard .ac-gd.miss small{color:#ff8080}#attackCard .ac-gd.hit small{color:#5cff8a}#attackCard .ac-gd.spare{opacity:.5}
#attackCard .ac-rule{display:flex;align-items:center;gap:8px;padding:4px 6px;border-radius:7px;margin:2px 0;border:1px solid var(--src);border-left-width:4px}#attackCard .ac-rule.src-core{--src:#8a99a6aa}#attackCard .ac-rule.src-army{--src:#e3b341}#attackCard .ac-rule.src-detachment{--src:#b48cff;border-style:dashed;border-left-style:solid}#attackCard .ac-rule.src-ability{--src:#4fb6e0}#attackCard .ac-rule.src-stratagem{--src:#ff7a59}#attackCard .ac-rule.on{background:#1f3a2c}#attackCard .ac-rule.hint{opacity:.6}
#attackCard .ac-sw{width:28px;height:15px;border-radius:9px;background:#4a5a64;position:relative;flex:none;border:none;padding:0}#attackCard .ac-sw::after{content:"";position:absolute;left:2px;top:2px;width:11px;height:11px;border-radius:50%;background:#12202a}
#attackCard .ac-sw.on{background:#5cff8a}#attackCard .ac-sw.on::after{left:auto;right:2px}
#attackCard .ac-rn{flex:1;text-decoration:underline dotted;cursor:pointer;min-width:0}#attackCard .ac-fx{font:700 12px ui-monospace,monospace;color:#ffd45c;white-space:nowrap}#attackCard .ac-src{font-size:11px;color:#8fb0c2}
#attackCard .ac-inl{margin:0 0 4px 36px;padding:6px 8px;background:#1b2c36;border-left:3px solid #ffd45c;border-radius:6px;font-size:12px}
#attackCard .ac-more{display:flex;gap:6px;align-items:center;padding:4px 6px}#attackCard .ac-more select{max-width:60%}
#attackCard .ac-strip{font-size:12px;color:#cfe3ee;padding:5px 8px;border:1px solid #ffffff1a;border-radius:8px;cursor:pointer;white-space:nowrap;overflow:hidden;text-overflow:ellipsis;flex:none}
#attackCard .ac-line{display:flex;align-items:center;gap:6px;padding:5px 8px;border:1px solid #ffffff22;border-radius:8px;font:600 14px ui-monospace,monospace;flex-wrap:wrap;flex:none}
#attackCard .ac-box{font:800 17px system-ui;background:#ffd45c;color:#111;border-radius:6px;padding:0 8px;cursor:pointer}#attackCard .ac-box.crit{background:#fff}#attackCard .ac-line input{width:52px}
#attackCard .ac-line button{padding:2px 8px}#attackCard .ac-roll{margin-left:auto;background:#226c89;border:1px solid #9fd3ff;color:#fff;border-radius:8px;padding:5px 12px;font:800 14px system-ui}
#attackCard .ac-zone{flex:1;min-height:0;border:1px solid #ffffff1a;border-radius:8px;padding:6px;overflow:auto;display:flex;flex-direction:column;gap:6px}
#attackCard .ac-bk{display:flex;align-items:center;gap:6px;padding:4px;border-radius:8px}#attackCard .ac-bk .n{width:62px;font:800 13px system-ui;flex:none}#attackCard .ac-bk .dice{display:flex;gap:4px;flex-wrap:wrap;flex:1}
#attackCard .die{width:26px;height:26px;border-radius:6px;display:grid;place-items:center;font:800 14px system-ui;cursor:pointer;user-select:none;background:#2b3d48;color:#cfe3ee}
#attackCard .miss{background:#2a1e22}#attackCard .miss .die{background:#3a2b30;color:#c99}#attackCard .hit{background:#163323}#attackCard .hit .die{background:#1f5a3a;color:#fff}
#attackCard .crit{background:#3a3214;border:1px solid #ffd45c}#attackCard .crit .die{background:#ffd45c;color:#111}#attackCard .die.extra{background:#1f5a3a;color:#fff;box-shadow:inset 0 0 0 2px #ffd45c;cursor:default}
#attackCard .drop .die{opacity:.5;text-decoration:line-through}#attackCard .die.re{outline:2px solid #9fd3ff}#attackCard .die.pick{outline:2px dashed #ffd45c}
#attackCard .ac-crits{font:700 12px system-ui;color:#ffd45c}#attackCard .ac-crits u{text-decoration:underline dotted;cursor:pointer}
#attackCard .ac-tally{display:flex;gap:8px;border-top:1px solid #ffffff1a;padding-top:6px}#attackCard .ac-t{flex:1;display:flex;flex-direction:column;align-items:center;background:#1b2c36;border-radius:8px;padding:4px}
#attackCard .ac-t .adj{display:flex;align-items:center;gap:6px}#attackCard .ac-t b{font:800 22px system-ui;color:#5cff8a}#attackCard .ac-t span{font:700 12px system-ui}#attackCard .ac-t button{padding:0 8px}
#attackCard .ac-next{flex:none;background:#1f5a3a;border:1px solid #5cff8a;color:#fff;border-radius:8px;padding:6px;font:800 14px system-ui}#attackCard .ac-next:disabled{opacity:.5}
#attackCard.ro .ac-body .die,#attackCard.ro .ac-body .ac-bk,#attackCard.ro .ac-body .ac-sw,#attackCard.ro .ac-body .val{pointer-events:none}#attackCard .ac-ro{font:700 12px system-ui;color:#ffd45c;padding:3px 8px;border:1px solid #ffd45c55;border-radius:6px}
#attackCard .ac-undo{border:1px solid #9fd3ff;background:#1b2c36;color:#fff;border-radius:9px;font:800 18px system-ui;padding:0 9px;height:32px}#attackCard .ac-undo:disabled{opacity:.35}
#attackCard .ac-x{border:none;background:none;color:#cfe3ee;font-size:18px;padding:0 4px}`));

const onStep = (x, key) => (x.steps?.length ? x.steps : [x.step]).includes(key); // a rule changing two characteristics shows on both steps
const SOURCE_NAME = { core: "Core rule", army: "Army rule", detachment: "Detachment rule", ability: "Unit ability", stratagem: "Stratagem" };
const STEP_LABEL = { attacks: "Attacks", hit: "Hit", wound: "Wound", save: "Save", damage: "Damage" };
const COUNTER_LABEL = { wounds: "Wounds", woundRolls: "Wound rolls", unsaved: "Injuries", saveRolls: "Save rolls", damageRolls: "Damage rolls", dealt: "Damage dealt", ignored: "Ignored" };
// The A.over key each counter corrects (none: the counter follows from the others).
const COUNTER_OVER = { hit: { decided: "autoWounds", toRoll: "woundRolls" }, wound: { decided: "dev", toRoll: "saveRolls" }, save: { decided: "unsaved" } };
// What a rule does, in short; `skill` is the hit roll's characteristic (WS in melee).
const ruleFx = (c, skill = "BS") => {
  const e = c.effect || {}, sg = (v) => (v > 0 ? "+" : "") + v, out = [];
  if (e.extraAttacks) out.push((e.extraAttacks > 0 ? "+" : "−") + Math.abs(e.extraAttacks) + (Math.abs(e.extraAttacks) === 1 ? " attack" : " attacks"));
  if (e.autoHit) out.push("auto hits");
  if (e.snapShot) out.push("6s only");
  if (e.ignoreCover) out.push("no cover");
  if (e.hitOn) out.push((e.hitOn > 0 ? "−" : "+") + Math.abs(e.hitOn) + " " + skill); // hitOn worsens the skill: cover is +1, "−1 BS"
  if (e.hit) out.push(sg(e.hit) + " hit"); if (e.wound) out.push(sg(e.wound) + " wound"); if (e.save) out.push(sg(e.save) + " save");
  if (e.rerollHit) out.push("re-roll " + (e.rerollHit === "ones" ? "1s" : "fails")); if (e.rerollWound) out.push("re-roll " + (e.rerollWound === "ones" ? "1s" : "fails"));
  if (e.critExtraHits) out.push("crit +" + e.critExtraHits + " hit"); if (e.critAutoWound) out.push("crit wounds"); if (e.critMortals) out.push("crit → mortal");
  if (e.critHit) out.push("crit " + e.critHit + "+"); if (e.critWound) out.push("crit " + e.critWound + "+");
  for (const [k, xs] of Object.entries(e.chars || {})) for (const x of xs) out.push(charOp(k, x));
  return out.join(", ");
};
// A characteristic change as the rules say it: "+1 A", "-1 D", "½ D". AP changes read as the rule words them ("+1 AP").
const charOp = (k, x) => (x.op === "add" ? "+" + x.v + " " + k : x.op === "sub" ? "−" + x.v + " " + k : x.op === "mul" ? "×" + x.v + " " + k : x.op === "div" ? (x.v === 2 ? "½ " + k : k + " ÷" + x.v) : k + " " + x.v);
/* A characteristic as a sum, from a step's char ({key, base, parts, value}): "A 2 +1 = 3", "S 4 +2 = 6",
   "AP -1 −1 = -2" (the engine holds AP as penetration: 1 for AP -1), "D D3 −1" (dice: changed per roll). */
export function charSum(ch, baseEl) {
  if (!ch) return null;
  const ap = ch.key === "AP", show = (n) => (typeof n !== "number" ? n : ap ? String(n ? -n : 0) : String(n));
  const part = (p) => {
    const sign = ap ? (p.op === "add" ? "−" : p.op === "sub" ? "+" : "") : p.op === "add" ? "+" : p.op === "sub" ? "−" : "";
    return el("span", { title: p.label }, " " + (sign ? sign + p.v : p.op === "mul" ? "×" + p.v : p.op === "div" ? "÷" + p.v : "set " + show(p.v)));
  };
  return el("span", { class: "ac-char", title: ch.parts.map((p) => p.label).join(" · ") }, ch.key + " ", baseEl ?? show(ch.base), ch.parts.map(part), ch.value != null ? " = " + show(ch.value) : "");
}
export function openAttackCard(A) {
  document.querySelector("dialog.hud")?.close();
  document.getElementById("attackCard")?.remove();
  const box = el("div", { id: "attackCard" });
  document.getElementById("boardArea")?.append(box);
  A.ui = A.ui || { step: "attacks", open: new Set(), more: false, folded: true, pickDrop: null, d6: null };
  const close = () => box.remove();
  // Where a characteristic shown on the card lives in the datasheets: the weapon's BS or WS, S and AP on the firing
  // unit's datasheet, the target's T, Sv and invulnerable save on the profile E.attackSetup reads (the sheet's first).
  const datasheetValue = (key) => {
    const weapon = ["A", "BS", "WS", "S", "AP"].includes(key), sh = sheetFor(weapon ? A.m : A.v), part = weapon ? (A.opts.melee ? "melee" : "ranged") : "profiles";
    const row = weapon ? A.w : sh?.profiles?.[0];
    if (!sh?.slug || !row?.name) return null;
    const dk = key === "Inv" ? "invuln" : key;
    return { sheet: sh.slug, sheetName: sh.name, part, name: row.name, key: dk, value: row[dk] == null ? "" : String(row[dk]) };
  };
  // A datasheet value as plain text; a long press corrects it for the game.
  const shown = (key, own) => {
    const cur = own(), text = cur == null || cur === "" ? "–" : ["Sv", "Inv", "BS", "WS"].includes(key) && /^\d+$/.test(String(cur)) ? cur + "+" : String(cur);
    const b = el("span", { class: "val" }, text), fix = datasheetValue(key);
    if (fix) holdable(b, () => openCorrection(fix.sheet, fix.part, fix.name, fix.key, fix.value, { sheetName: fix.sheetName, onDone: () => { refreshAttack(A); draw(); } }));
    return b;
  };
  // The hit roll's skill: WS in melee when the weapon has it, BS otherwise (E.attackSetup reads BS, then WS).
  const skill = () => (A.opts.melee && A.w.WS != null) || A.w.BS == null ? "WS" : "BS";
  const OWN = { A: () => A.w.A, BS: () => A.hitOn, WS: () => A.hitOn, S: () => A.w.S, T: () => A.setup.T, Sv: () => A.setup.Sv, Inv: () => A.setup.invuln, AP: () => A.w.AP };
  const plain = (key, ch) => (ch ? charSum(ch, shown(key, OWN[key])) : [key + " ", shown(key, OWN[key])]);
  // The second line of the title on the Damage tab: S and T (Hit, Wound and Save show theirs in their own lines).
  const statLine = (step, S) => {
    if (step === "damage") return el("div", { class: "ac-l3" }, el("span", {}, plain("S", S.wound.char)), el("span", {}, plain("T", S.wound.charT)));
    return null;
  };
  const draw = () => {
    const c = A.applied && A.shown ? A.shown : attackCalc(A), S = c.steps, ui = A.ui, step = ui.step; // applied: as it was applied
    if (!A.applied) recordUndo(A); // after attackCalc, which fills in the allocation the first time
    const order = ["attacks", ...S.order], firstOpen = order.findIndex((k) => k !== "damage" && !S[k].rolled);
    const { models, weapon } = headCounts(A.from ? A.from.labels.filter((l) => A.fired?.includes(l.id)) : null, A.q);
    const times = (n) => (n > 1 ? " ×" + n : "");
    const head = el("div", { class: "ac-head" },
      el("div", { class: "ac-title" },
        el("div", { class: "ac-l1" }, el("span", { class: "unit", role: "button", tabindex: "0", onclick: () => openSheet(A.m, sheetFor(A.m)) }, A.m.name + times(models)),
          el("span", { class: "arr" }, "vs."),
          el("span", { class: "tgt", role: "button", tabindex: "0", style: "color:" + SIDE_COLOR[A.v.side], onclick: () => openSheet(A.v, sheetFor(A.v)) }, A.v.name)),
        el("div", { class: "ac-l2" }, el("span", { class: "wpn", role: "button", tabindex: "0", onclick: () => openWeapon(A.w, sheetFor(A.m), { onDone: () => { refreshAttack(A); draw(); }, fresh: () => [A.w, sheetFor(A.m)] }) }, A.w.name + times(weapon))), statLine(step, S)),
      !A.applied ? el("button", { class: "ac-undo", title: "Undo the last change to this attack", disabled: !canUndo(A), onclick: () => { if (undoAttack(A)) draw(); } }, "↶") : null,
      el("div", { class: "ac-d6", title: "A die of its own, not part of the attack (logged)" },
        btn("🎲 D6", () => { ui.d6 = E.rollDice(1)[0]; logDice([ui.d6]); draw(); }), el("span", { class: "r" }, ui.d6 ?? "")),
      el("button", { class: "ac-x", title: "Close", onclick: () => { close(); attackBack(A); } }, "✕"));
    const strip = el("div", { class: "ac-steps" }, A.from ? [el("button", { onclick: () => { close(); attackBack(A, "targets"); } }, "Targets"),
      el("button", { onclick: () => { close(); attackBack(A, "attack"); } }, A.opts.melee ? "Fight" : "Shoot")] : null, order.map((k, i) => el("button", { class: k === step ? "cur" : "", disabled: !A.applied && firstOpen >= 0 && i > firstOpen,
      onclick: () => { ui.step = k; ui.folded = true; draw(); } }, STEP_LABEL[k] || k)));
        // An applied attack is shown read-only: every step can be looked at, nothing in it changes.
    box.classList.toggle("ro", !!A.applied);
    const body = step === "damage" ? damageParts(c) : step === "attacks" ? attacksParts(c) : stepParts(c, step);
    const bodyEl = el("div", { class: "ac-body", style: "display:contents" }, body);
    if (A.applied) for (const n of bodyEl.querySelectorAll("button, select, input")) n.disabled = true;
    box.replaceChildren(...[head, strip, A.applied ? el("div", { class: "ac-ro" }, "Applied: use Undo to change it.") : null, bodyEl].filter(Boolean));
  };
  // The rules for one step: a switch, the name (tap for its text, in place), what it does.
  // Under snap shooting, hit crits and hit re-rolls are off unless the player forces a rule back on.
  const snapOn = () => A.conds.some((x) => x.on && x.effect?.snapShot);
  const snapped = (x) => x.step === "hit" && !x.effect?.snapShot && ["critExtraHits", "critAutoWound", "critHit", "rerollHit"].some((k) => x.effect?.[k]) && snapOn();
  const coverIgnored = (x) => x.id === "cover" && A.conds.some((c) => c.on && c.effect?.ignoreCover);
  const isOn = (x) => x.on && (!snapped(x) || !!x.force) && !coverIgnored(x);
  const flip = (x) => { if (x.effect?.autoHit) return; // the weapon's own keyword: always applies
    if (snapped(x)) { if (isOn(x)) x.force = false; else { x.on = true; x.force = true; } } else x.on = !x.on; draw(); };
  const rulesBox = (key) => {
    const cs = A.conds.filter((x) => onStep(x, key)), ui = A.ui;
    const shown = ui.more ? cs : cs.slice(0, 5), rest = cs.length - shown.length;
    const rows = [];
    for (const x of shown) {
      const fx = ruleFx(x, skill()), reminder = !fx;
      const lit = isOn(x), why = coverIgnored(x) && x.on ? "off: cover ignored" : snapped(x) && !lit ? "off: snap shooting" : null;
      rows.push(el("div", { class: "ac-rule src-" + E.ruleSource(x.kind) + (lit ? " on" : "") + (reminder ? " hint" : ""), title: x.generic ? "Added modifier" : SOURCE_NAME[E.ruleSource(x.kind)] },
        el("button", { class: "ac-sw" + (lit ? " on" : ""), title: lit ? "Applied: tap to switch off" : why ? "Off under snap shooting: tap to apply it anyway" : "Tap to switch on", onclick: () => flip(x) }),
        el("span", { class: "ac-rn", onclick: () => { ui.open.has(x.id) ? ui.open.delete(x.id) : ui.open.add(x.id); draw(); } }, x.label.split(" — ")[0] + (ui.open.has(x.id) ? " ▾" : "")),
        why ? el("span", { class: "ac-src" }, why) : reminder ? el("span", { class: "ac-src" }, "reminder") : el("span", { class: "ac-fx" }, fx),
        x.generic ? el("button", { class: "ac-x", title: "Remove this modifier", onclick: () => { A.conds = A.conds.filter((c) => c !== x); ui.open.delete(x.id); draw(); } }, "✕") : null));
      if (ui.open.has(x.id)) rows.push(el("div", { class: "ac-inl" }, x.summary || x.label, x.when ? el("div", { class: "ac-src" }, "Check: " + x.when) : null,
        x.generic ? null : el("div", { class: "ac-src" }, "From " + x.source + (x.kind ? " (" + x.kind + ")" : "") + " · ", el("a", { href: "#", onclick: (ev) => { ev.preventDefault(); openRule(x.source); } }, "full rule"))));
    }
    if (!cs.length) rows.push(el("div", { class: "ac-src", style: "padding:6px" }, "No rules found for this step."));
    rows.push(el("div", { class: "ac-more" }, rest > 0 ? btn("More… (" + rest + ")", () => { ui.more = true; draw(); }) : ui.more && cs.length > 5 ? btn("Fewer", () => { ui.more = false; draw(); }) : null,
      key === "attacks" || key === "hit" || key === "wound" ? plusOthers(A, key, draw) : null));
    return el("div", { class: "ac-rules" }, rows);
  };
  const foldedLine = (key) => {
    const cs = A.conds.filter((x) => onStep(x, key)), on = cs.filter((x) => isOn(x) && ruleFx(x, skill())), rem = cs.filter((x) => !ruleFx(x, skill())).length;
    return el("div", { class: "ac-strip", onclick: () => { A.ui.folded = false; draw(); } }, "▸ " + (on.map((x) => x.label.split(":")[0].split(" — ")[0] + " " + ruleFx(x, skill())).join(" · ") || "No rules applied") + (rem ? " · " + rem + " reminder" + (rem > 1 ? "s" : "") : ""));
  };
  // A number in a box: tap to type it.
  const typed = (value, cls, title, onSet) => {
    const b = el("span", { class: "ac-box" + (cls ? " " + cls : ""), title }, value);
    b.onclick = () => { const i = el("input", { type: "number", min: 2, max: 7, value: String(value).replace(/\D/g, "") }); i.onchange = () => { onSet(i.value === "" ? null : Number(i.value)); draw(); }; b.replaceWith(i); i.focus(); };
    return b;
  };
  // The weapon's Damage, typed over: a number or dice ("D3", "D6+1"); empty restores the weapon's own.
  const typedDamage = () => {
    const b = el("span", { class: "ac-box", title: "Tap to type the Damage (a number, or dice like D3 or D6+1)" }, A.damage);
    b.onclick = () => {
      const i = el("input", { type: "text", value: A.damage, size: 5 });
      i.onchange = () => {
        const v = i.value.trim().toUpperCase();
        if (!v) A.damage = A.setup.damage; else if (E.parseDice(v)) A.damage = v; else toast("Damage must be a number or dice like D3 or D6+1.");
        A.dmg = null; A.ignoreDice = null; A.ignoreRoll = null; draw();
      };
      b.replaceWith(i); i.focus();
    };
    return b;
  };
  // The re-roll and drop buttons on a step's target line once its dice are rolled.
  const diceTools = (key, st) => el("span", { style: "margin-left:auto;display:flex;gap:4px" }, st.rerollAllowed ? rerollBtn(A, key, draw) : btn("No re-rolls", null, { disabled: true, title: "Re-rolls are not allowed here (snap shooting)" }),
    btn(A.ui.pickDrop === key ? "✓ Done" : "Drop dice…", () => { A.ui.pickDrop = A.ui.pickDrop === key ? null : key; A.pickRe = null; draw(); }, { title: "Tap dice to drop them or bring them back" }));
  // The Save tab's target: the sum of its modifiers, a number that can be typed over, and − / + for one easier or harder.
  const targetLine = (c, key, st, after) => {
    // One group (or no groups): its Sv (and Inv) against the weapon's AP. Several: each group's comparison is in the list
    // below; − / + and a typed number here change every group's armour save.
    saveChar = st.char;
    const g1 = st.groups?.length === 1 ? st.groups[0] : null;
    const base = g1 ? ["Sv " + g1.Sv + "+", g1.invuln != null ? " / Inv " + g1.invuln + "+" : "", " vs ", ...[].concat(plain("AP", st.char)), " →"]
      : st.groups ? "Every group's save"
      : ["Sv ", shown("Sv", OWN.Sv), " / Inv ", shown("Inv", OWN.Inv), " vs ", ...[].concat(plain("AP", st.char)), " →"];
    const need = st.need == null ? "?" : st.need >= 7 ? "no save" : st.need + "+";
    return el("div", { class: "ac-line" }, after ? "Need" : base,
      after ? null : st.parts.map((p) => el("span", { title: p.label }, (p.delta > 0 ? "+" : "−") + Math.abs(p.delta))),
      after || !Array.isArray(base) ? "=" : null, typed(need, "", "Tap to type the number", (v) => { if (v == null) delete A.set[key]; else A.set[key] = v; }),
      st.fixed ? el("span", { class: "ac-src" }, "(fixed)") : null,
      btn("−", () => { A.adj[key] = (A.adj[key] ?? 0) - 1; draw(); }, { title: "One easier armour save (an invulnerable save is never modified)" }),
      btn("+", () => { A.adj[key] = (A.adj[key] ?? 0) + 1; draw(); }, { title: "One harder armour save (an invulnerable save is never modified)" }),
      after ? diceTools(key, st) : null);
  };
  /* The Hit and Wound tabs' start line: the datasheet's BS (or WS), or S against T and the wound table's target, each
     value a long press corrects; rules that change S or T show as a sum. A weapon that hits automatically says so
     instead. Nothing here is typed: the target changes only through the rule rows and "+ others". */
  const startLine = (c, key, st) => {
    if (key === "hit" && A.setup.rules?.autoHit) return el("div", { class: "ac-line" }, "Hits automatically" + (st.rolled ? " · " + st.toRoll.n + " hits" : ""));
    if (key === "hit") return el("div", { class: "ac-line" }, skill() + " ", shown(skill(), OWN[skill()]));
    return el("div", { class: "ac-line" }, plain("S", st.char), el("span", { class: "ac-src" }, "vs"), plain("T", st.charT), "→ " + (st.base == null ? "?" : st.base + "+"));
  };
  // The final target after the rules switched on, with the caps the rules set; the crit number only when it isn't 6.
  const resultLine = (c, key, st) => {
    if (key === "hit" && A.setup.rules?.autoHit) return null;
    return el("div", { class: "ac-line" }, "= " + (st.need == null ? "?" : st.need + "+"),
      st.fixed ? el("span", { class: "ac-src" }, key === "hit" && c.eff.snapShot ? "(snap shooting: 6s only)" : "(fixed)") : st.capped ? el("span", { class: "ac-src", title: "Modifiers to the roll count at most +1 or −1 in total" }, "(max ±1)") : null,
      st.critOn != null && st.critOn !== 6 ? el("span", { class: "ac-src" }, "crit on " + st.critOn + "+") : null);
  };
  const tapOne = (key, i, v) => {
    if (A.ui.pickDrop === key) {
      const st = attackCalc(A).steps[key], cur = new Set(st.dropped);
      cur.has(i) ? cur.delete(i) : cur.add(i); A.drop[key] = [...cur].sort((a, b) => a - b); draw(); return;
    }
    tapDie(A, key, i, (v % 6) + 1, draw);
  };
  const dieEl = (key, i, extraCls = "") => { const v = A[key][i], re = (A[key + "Re"] || []).includes(i);
    return el("span", { class: "die" + (re ? " re" : "") + (A.ui.pickDrop === key || A.pickRe === key ? " pick" : "") + extraCls, title: re ? "Re-rolled from " + A[key + "First"]?.[i] : "Tap to change", onclick: () => tapOne(key, i, v) }, String(v)); };
  const rowsFor = (key, st) => {
    const out = [], names = key === "save" ? { miss: "Failed", hit: "Saved" } : { miss: "Miss", hit: key === "wound" ? "Wound" : "Hit", crit: "Crit" };
    if (st.rows.unsorted?.length) out.push(el("div", { class: "ac-bk" }, el("span", { class: "n" }, "Rolled " + st.rows.unsorted.length),
      el("div", { class: "dice" }, st.rows.unsorted.map((i) => dieEl(key, i))), el("span", { class: "ac-src" }, key === "save" ? "type the target number to sort them" : "no target number yet")));
    for (const r of key === "save" ? ["miss", "hit"] : ["miss", "hit", "crit"]) {
      const idx = st.rows[r], extra = r === "hit" ? st.extra : 0;
      out.push(el("div", { class: "ac-bk " + r }, el("span", { class: "n" }, names[r] + " " + (idx.length + extra)),
        el("div", { class: "dice" }, idx.map((i) => dieEl(key, i)), Array.from({ length: extra }, () => el("span", { class: "die extra", title: "An extra hit from a crit" }, "✓")))));
    }
    if (st.dropped.length) out.push(el("div", { class: "ac-bk drop" }, el("span", { class: "n" }, "Dropped " + st.dropped.length),
      el("div", { class: "dice" }, st.dropped.map((i) => dieEl(key, i))), el("span", { class: "ac-src" }, st.suggested ? "suggested: tap Drop dice… to change" : "")));
    if (st.critRules.length && key !== "save") out.push(el("div", { class: "ac-crits" }, "Crits: ", st.critRules.flatMap((n, k) => [k ? " · " : "", el("u", { onclick: () => openRule(n.split(":")[0]) }, n.split(" — ")[0])])));
    return out;
  };
  const tally = (key, st) => el("div", { class: "ac-tally" }, ["decided", "toRoll"].map((w) => {
    const ov = COUNTER_OVER[key]?.[w], n = st[w].n;
    return el("div", { class: "ac-t" }, el("div", { class: "adj" }, ov ? btn("−", () => { A.over[ov] = Math.max(0, n - 1); draw(); }) : null, el("b", {}, n), ov ? btn("+", () => { A.over[ov] = n + 1; draw(); }) : null),
      el("span", {}, COUNTER_LABEL[st[w].key] || st[w].key));
  }));
  // The Save step's allocation groups, in order, with Auto, the order picker and (for a precision weapon) the switch.
  // AP after the rules that change it, as the datasheet writes it ("-1").
  let saveChar = null; // the save step's AP (set by targetLine, drawn before the group list)
  const apShown = () => { const ch = saveChar; const n = ch?.value ?? ch?.base ?? A.w.AP; return typeof n === "number" ? String(n ? -n : 0) : String(n ?? "0"); };
  const needText = (g) => (g.invuln != null && g.invuln <= g.need ? "Inv " + g.invuln + "+ (ignores AP)"
    : (g.need >= 7 ? "no armour save" : "Sv " + g.Sv + "+" + " · AP " + apShown() + " → " + g.need + "+") + (g.invuln != null ? " · Inv " + g.invuln + "+" : ""));
  // The order (and a precision choice) is declared before the save rolls: once the dice are rolled it is fixed.
  const groupList = (st) => { if (st.groups.length < 2) return null; // one group: nothing to order
    const declared = Array.isArray(A.save) && A.save.length > 0, fixedT = "The order was declared before the save rolls"; return el("div", { class: "ac-groups" },
    el("div", { class: "ac-gh" }, el("span", {}, "Allocation order" + (declared ? " (declared)" : "")),
      btn(A.alloc?.auto !== false ? "Auto ✓" : "Auto", () => { A.alloc.auto = true; draw(); }, { title: declared ? fixedT : "A legal order that favours the target", disabled: declared }),
      btn("Change order", () => { close(); startOrderPick(A, st.groups); }, { title: declared ? fixedT : "Tap models on the board in the order their groups take attacks", disabled: declared })),
    st.groups.map((g, i) => {
      const lost = g.models.reduce((n, m) => n + (m.max - m.wounds), 0);
      return el("div", { class: "ac-grp" }, el("b", {}, (i + 1) + "."), el("span", {}, g.label + (g.character ? " (character)" : "") + " ×" + g.models.length + " · W" + g.W),
        el("span", { class: "ac-src" }, needText(g) + (lost ? " · " + lost + " lost" : "")),
        A.setup.rules?.precision && g.character ? el("button", { class: "ac-sw" + (A.alloc.precision === g.id ? " on" : ""), title: declared ? fixedT : "Precision: this character's group takes the attacks first",
          disabled: declared, onclick: () => { A.alloc.precision = A.alloc.precision === g.id ? null : g.id; draw(); } }) : null);
    })); };
  // The save dice lowest first, each tagged with its group's number and whether it was saved.
  const sortedRows = (st) => {
    const num = Object.fromEntries(st.groups.map((g, i) => [g.id, i + 1]));
    return [el("div", { class: "ac-bk" }, el("span", { class: "n" }, "Lowest first"),
      el("div", { class: "dice" }, st.sorted.map((x) => el("span", { class: "ac-gd " + (x.group == null ? "spare" : x.saved ? "hit" : "miss"),
        title: x.group == null ? "No models left" : (x.saved ? "Saved" : "Failed") + " · group " + num[x.group] }, dieEl("save", x.at), el("small", {}, x.group == null ? "–" : num[x.group] + (x.saved ? "✓" : "✗")))))),
      st.dropped.length ? el("div", { class: "ac-bk drop" }, el("span", { class: "n" }, "Dropped " + st.dropped.length), el("div", { class: "dice" }, st.dropped.map((i) => dieEl("save", i)))) : null];
  };
  const COUNT_OVER = { hit: "attacks", wound: "woundRolls", save: "saveRolls" };
  const stepParts = (c, key) => {
    const st = c.steps[key], has = Array.isArray(A[key]) && A[key].length > 0, ui = A.ui, out = [];
    const after = has && ui.folded;
    if (key !== "save") out.push(startLine(c, key, st));
    if (!after) out.push(el("div", { class: "ac-lbl" }, "Rules for the " + STEP_LABEL[key].toLowerCase() + " roll"), rulesBox(key));
    else out.push(foldedLine(key));
    // Snap shooting's limits, as warnings: the table doesn't stop the attack.
    if (key === "hit" && c.eff.snapShot && !A.opts.melee) for (const w of E.snapShotWarnings({ distance: E.unitDistance(A.attacker, A.v), targets: shooter()?.id === A.attacker.id ? shooter().targets.length : 1 }))
      out.push(el("div", { class: "ac-warn" }, "⚠ " + w));
    out.push(key === "save" ? targetLine(c, key, st, after) : resultLine(c, key, st));
    if (key === "save" && st.groups) out.push(groupList(st));
    const needAtk = key === "hit" && !c.steps.attacks.rolled;
    // A weapon with a dice number of attacks rolls them first.
    // The Save tab: the dice count with − / +, the dice in rows and the counters. The Hit and Wound tabs: the d6 area.
    if (key === "save") {
      const ov = COUNT_OVER[key];
      out.push(el("div", { class: "ac-line" }, "Dice", btn("−", () => { A.over[ov] = Math.max(0, st.count - 1); draw(); }), el("b", {}, st.count), btn("+", () => { A.over[ov] = st.count + 1; draw(); }),
        st.need >= 7 ? el("span", { class: "ac-src", style: "margin-left:auto" }, "no save possible")
          : has ? el("button", { class: "ac-roll", disabled: !st.count, onclick: () => { attackRoll(A, key); ui.folded = true; ui.pickDrop = null; draw(); } },
            st.short ? "Roll " + st.short + " more" : "Roll again") : null));
      out.push(el("div", { class: "ac-zone" }, !st.count ? el("div", { class: "ac-src" }, "No wounds, so no saves.") : null, has || st.rolled ? [...(has ? (st.sorted ? sortedRows(st) : rowsFor(key, st)) : []), rerollHint(A, key), tally(key, st)] : el("div", { class: "ac-src" }, "Dice land here.")));
    } else if (key === "hit" && A.setup.rules?.autoHit) out.push(el("div", { class: "ac-zone" }, el("div", { class: "ac-src" }, "No hit roll: every attack hits.")));
    else if (needAtk) out.push(el("div", { class: "ac-zone" }, el("div", { class: "ac-src" }, "Roll the attacks first (Attacks tab).")));
    else out.push(el("div", { class: "ac-zone" }, diceArea(A, key, st, { draw, box }),
      st.critRules.length ? el("div", { class: "ac-crits" }, "Crits: ", st.critRules.flatMap((n, k) => [k ? " · " : "", el("u", { onclick: () => openRule(n.split(":")[0]) }, n.split(" — ")[0])])) : null));
    const i = c.steps.order.indexOf(key), nk = c.steps.order[i + 1];
    const auto = key === "hit" && A.setup.rules?.autoHit; // no hit roll: the button carries the hits on, and the player rolls to wound
    const go = () => { ui.step = nk; ui.folded = true; ui.more = false; draw(); }; // the next step's dice are rolled there
    const b = E.stepButton(c.steps, key, { has, autoHit: auto });
    const roll = () => animated(box, () => { attackRoll(A, key); ui.folded = true; ui.pickDrop = null; draw(); });
    out.push(el("button", { class: "ac-next", disabled: b.disabled || needAtk, onclick: b.act === "roll" ? roll : go }, b.label));
    return out;
  };
  /* The Attacks step: the weapon's A and how many fire, the rules that change the count, the attack dice (a random A,
     one roll per weapon; hold a weapon's roll to roll it again, once), and the total. */
  const attacksParts = (c) => {
    const st = c.steps.attacks, out = [], expr = A.setup.attacksExpr, ui = A.ui, n = A.setup.instances || 1;
    const back = new Set(A.atkBack || []), re = new Set(A.atkRe || []);
    const toRoll = !expr ? 0 : A.atkDice ? A.atkDice.filter((d, i) => !d || back.has(i)).length : n; // weapons still to roll
    out.push(el("div", { class: "ac-line" }, st.char ? charSum(st.char, shown("A", OWN.A)) : ["A ", shown("A", OWN.A)], el("span", { class: "ac-src" }, "per weapon"), " × " + n));
    if (st.bonus) out.push(el("div", { class: "ac-line" }, "+" + st.bonus + " attacks", el("span", { class: "ac-src" }, "from the weapon's rules (" + [A.setup.rules?.perFiveAttacks ? "per five models" : null, A.setup.rules?.rapid ? "half range" : null].filter(Boolean).join(", ") + ")")));
    out.push(el("div", { class: "ac-lbl" }, "Rules for the number of attacks"), rulesBox("attacks"));
    if (expr) {
      const rows = Array.from({ length: n }, (_, i) => {
        const d = A.atkDice?.[i], gone = back.has(i) || !d;
        const row = el("div", { class: "ac-bk" + (gone ? "" : " hit") }, el("span", { class: "n" }, "Weapon " + (i + 1)),
          el("div", { class: "dice" }, gone ? el("span", { class: "die d6" }, String(expr).replace(/D/g, "d")) : [...d.map((v) => el("span", { class: "die" + (re.has(i) ? " re" : "") }, String(v))), el("b", {}, " = " + A.atkTotals[i])]));
        if (!gone && !re.has(i)) holdable(row, () => { A.atkBack = [...back, i]; draw(); });
        return row;
      });
      out.push(el("div", { class: "ac-zone" }, rows, A.atkDice ? el("span", { class: "ac-src" }, "Hold a weapon's roll to roll it again (once).") : null));
      if (toRoll) out.push(el("button", { class: "ac-next", onclick: () => animated(box, () => { attackRoll(A, "attacks"); draw(); }) }, "Roll " + toRoll + " × " + expr + " ▸"));
    }
    out.push(el("div", { class: "ac-line" }, "= ", el("b", {}, st.count ?? "?"), " attacks", st.extra ? el("span", { class: "ac-src" }, "(" + (st.extra > 0 ? "+" : "") + st.extra + " from rules)") : null));
    if (!expr || A.atkDice && !toRoll) out.push(el("button", { class: "ac-next", disabled: !st.rolled, onclick: () => { ui.step = "hit"; ui.folded = true; draw(); } }, (st.count ?? 0) + " attacks ▸"));
    return out;
  };
  // With allocation groups: which model takes each failed save and each mortal wound, applied exactly as shown.
  const groupedDamage = (c) => {
    const d = c.steps.damage, res = c.steps.save.resolution, gs = c.steps.save.groups, out = [], fixed = E.diceFixed(A.damage) != null;
    const num = Object.fromEntries(gs.map((g, i) => [g.id, i + 1])), slain = res.slain.length;
    if (A.conds.some((x) => onStep(x, "damage"))) out.push(el("div", { class: "ac-lbl" }, "Rules for the damage"), rulesBox("damage"));
    out.push(el("div", { class: "ac-line" }, "Damage ", typedDamage(), d.char ? [" → ", charSum(d.char)] : null, " per injury",
      !fixed && A.dmg?.length ? el("button", { class: "ac-roll", onclick: () => { A.dmg = null; A.ignoreDice = null; draw(); } }, "Roll again") : null));
    if (A.ignoreOn) out.push(el("div", { class: "ac-line" }, "Ignore wounds on", typed(A.ignoreOn + "+", "", "Tap to type it", (v) => { A.ignoreOn = v; A.ignoreDice = null; })));
    const p = d.pending;
    if (p?.damage) out.push(el("div", { class: "ac-line" }, el("button", { class: "ac-roll", onclick: () => { A.dmg = [...(A.dmg || []), ...Array.from({ length: p.damage }, () => E.rollExpr(A.damage))]; draw(); } }, "Roll " + p.damage + " damage")));
    if (p?.ignore) out.push(el("div", { class: "ac-line" }, el("button", { class: "ac-roll", onclick: () => { A.ignoreDice = [...(A.ignoreDice || []), ...E.rollDice(p.ignore)]; draw(); } }, "Roll " + p.ignore + " ignore-wounds")));
    const who = (x) => { const v = unitById(x.unit), m = v?.models.find((mm) => mm.mid === x.mid); return (v?.name || "") + " " + (v && m ? E.modelLabel(v, m) : ""); };
    const line = (x, what) => el("div", { class: "ac-bk " + (x.lost ? "miss" : "hit") }, el("span", { class: "n" }, what + " · group " + num[x.group]),
      x.waiting ? el("span", { class: "ac-src" }, "waits for its damage roll") : el("span", {}, who(x) + " takes " + x.lost + (x.ignored ? " (" + x.ignored + " ignored)" : "") + (res.slain.some((y) => y.unit === x.unit && y.mid === x.mid) && x.lost ? " → slain" : "")));
    const rows = [...res.rows.filter((x) => x.saved === false).map((x) => line(x, "Save " + x.die)), ...res.mortal.map((x) => line(x, "Mortal"))];
    out.push(el("div", { class: "ac-zone" }, rows.length ? rows : el("div", { class: "ac-src" }, "Nothing got through."),
      el("div", { class: "ac-tally" }, tallyBox(c.failed + c.devN, "Injuries"), tallyBox(d.dealt, "Damage dealt"), tallyBox(slain, "Casualties"), A.ignoreOn ? tallyBox(d.ignored, "Ignored") : null)));
    if (d.hits.length) out.push(el("div", { class: "ac-line" }, el("span", { class: "ac-src" }, A.alloc?.prefer?.length ? "Models chosen by the target player" : "First models of each group take it"),
      btn("Choose models ▸", () => { close(); startModelPick(A); }, { title: "Show the board and tap which of a group's models take the damage, in order (a wounded model always goes first)" })));
    out.push(el("button", { class: "ac-next", disabled: !!p, onclick: () => { close(); applyHits(A); } },
      p ? "Roll the dice above first" : !d.hits.length ? "Log the attack (no damage) ▸" : "Apply: " + d.dealt + " damage, " + slain + (slain === 1 ? " casualty ▸" : " casualties ▸")));
    return out;
  };
  // An injury is a hit that got through (a failed save or a mortal wound); a casualty is a model reduced to 0 wounds.
  const tallyBox = (n, label) => el("div", { class: "ac-t" }, el("b", {}, n), el("span", {}, label));
  const damageParts = (c) => {
    if (c.steps.save.resolution) return groupedDamage(c);
    const d = c.steps.damage, out = [], fixed = E.diceFixed(A.damage) != null;
    if (A.conds.some((x) => onStep(x, "damage"))) out.push(el("div", { class: "ac-lbl" }, "Rules for the damage"), rulesBox("damage"));
    out.push(el("div", { class: "ac-line" }, "Damage ", typedDamage(), d.char ? [" → ", charSum(d.char)] : null, " per injury", d.count ? el("span", { class: "ac-src" }, "· " + d.count + (d.count === 1 ? " injury" : " injuries") + (c.devN ? " (" + c.devN + " mortal)" : "")) : null,
      !fixed && d.count ? el("button", { class: "ac-roll", onclick: () => { attackRoll(A, "damage"); draw(); } }, A.dmg ? "Roll again" : "Roll damage") : null));
    if (A.ignoreOn && c.split) out.push(el("div", { class: "ac-line" }, "Ignore wounds on", typed(A.ignoreOn + "+", "", "Tap to type it", (v) => { A.ignoreOn = v; A.ignoreRoll = null; }),
      el("button", { class: "ac-roll", onclick: () => { attackRoll(A, "ignoreOn"); draw(); } }, A.ignoreRoll ? "Roll again" : "Roll ignore-wounds")));
    const rows = (c.split ? [...c.split.saves, ...c.split.dev] : []).map((n, k) => el("div", { class: "ac-bk hit" }, el("span", { class: "n" }, "Wound " + (k + 1)), el("div", { class: "dice" }, el("span", { class: "die" }, n))));
    out.push(el("div", { class: "ac-zone" }, rows.length ? rows : el("div", { class: "ac-src" }, d.count ? "Roll the damage." : "Nothing got through."),
      el("div", { class: "ac-tally" }, tallyBox(d.count || 0, "Injuries"), tallyBox(c.total + c.mortal, "Damage dealt"), A.ignoreOn ? tallyBox(d.ignored, "Ignored") : null)));
    out.push(el("button", { class: "ac-next", disabled: !!d.count && !c.split, onclick: () => { close(); allocateAttack(A); } },
      !c.total && !c.mortal ? "Log the attack (no damage) ▸" : "Choose who takes " + c.total + (c.mortal ? " + " + c.mortal + " mortal" : "") + " ▸"));
    return out;
  };
  draw();
}

/* Applying an attack: the target's models are numbered on the board and in a list; tap them in the order they take
   the damage (a model already wounded must take it first, by the rules), then Apply. Logged with the dice. */
// The log entry for an attack: every step's target, dice (re-rolled dice with what they were) and result.
export function attackLog(A, c, extra = {}) {
  const re = (key) => (A[key + "Re"] || []).map((i) => [i, A[key + "First"]?.[i]]).filter(([, v]) => v != null);
  const ignoreDice = A.ignoreRoll ? [...A.ignoreRoll.saves.dice, ...A.ignoreRoll.dev.dice] : null;
  const drops = (key) => (c.steps[key]?.dropped?.length ? c.steps[key].dropped : undefined); // dice rolled but not counted
  return { kind: "attack", attacker: A.attacker.id, model_unit: A.m.id, target: A.v.id, weapon: A.w.name, melee: !!A.opts.melee, autoHit: !!A.setup.rules?.autoHit || undefined,
    attacks: c.nAtk, attackDice: A.atkRoll || undefined, hitOn: A.hitOn, hits: A.hit, hitRe: re("hit"), hitDrop: drops("hit"), hitExtra: c.hit?.extra || undefined, autoWounds: c.auto || undefined,
    woundOn: c.steps.wound.base ?? A.woundOn, wounds: A.wound, woundRe: re("wound"), woundDrop: drops("wound"), dev: c.devN || undefined, saveOn: c.steps.save.base ?? A.saveOn, saves: A.save, saveRe: re("save"), saveDrop: drops("save"),
    dmgDice: A.dmg ? A.dmg.map((r) => (typeof r === "number" ? r : r.total)) : undefined, ignoreDice: ignoreDice?.length ? ignoreDice : undefined,
    damage: c.left, mortal: c.mortal, ignoreOn: A.ignoreOn || null,
    conditions: A.conds.filter((x) => x.on).map((x) => x.label),
    ...(c.steps.damage.logged || {}), // a grouped attack: what each model lost and only the dice used
    S: c.steps.wound.S ?? A.w.S, T: c.steps.wound.T ?? A.setup.T, hitNeed: c.hitNeed, woundNeed: c.woundNeed, saveNeed: c.saveNeed, hitCount: c.hit?.hits, woundCount: c.wounds, failed: c.failed, ...extra };
}
// Applied: the card shows it read-only, and where the game log stood, so the game's Undo can be noticed (forgetUndone).
const markApplied = (A) => { A.applied = true; A.logSeq = gs().logSeq; };
export function allocateAttack(A) {
  if (A.applied) return;
  const c = attackCalc(A), chunks = [...c.left.filter((x) => x > 0), ...c.devLeft.filter((x) => x > 0)];
  if (!chunks.length) { // nothing to allocate: the attack is still logged with its dice
    A.shown = c;
    snap();
    const e = act({ type: "attack", unit: A.v.id, chunks: [], entry: attackLog(A, c, {}) }).events.find((x) => x.kind === "attack");
    commit("damage", E.entryText(e, gs()));
    markApplied(A);
    attackBack(A);
    return;
  }
  const tv = units().find((x) => x.id === A.v.id) || A.v;
  setPicking({ id: tv.id, mids: new Set(), order: [], alloc: { A, chunks, mortal: c.mortal, total: c.total, precision: !!A.setup.rules?.precision } });
  pickBar(); render();
}
// Apply a grouped resolution exactly as the card shows it: each hit on its model, the save dice and their groups logged.
export function applyHits(A) {
  if (A.applied) return;
  const c = attackCalc(A), res = c.steps.save.resolution, d = c.steps.damage, gs = c.steps.save.groups;
  const label = Object.fromEntries(gs.map((g, i) => [g.id, (i + 1) + ". " + g.label]));
  A.shown = c;
  snap();
  const r = act({ type: "attack", unit: A.v.id, hits: d.hits, entry: attackLog(A, c, { saveGroups: res.rows.map((x) => ({ die: x.die, group: x.group == null ? null : label[x.group], saved: x.saved })) }) }).applied[0];
  const boomAt = A.cinema ? (r.slainModels || []).map((x) => { const v = unitById(x.unit), mm = v?.models.find((m) => m.mid === x.mid); return mm ? E.modelCenter(v, mm) : null; }).filter(Boolean) : null;
  commit("damage", A.w.name + " → " + A.v.name + ": " + d.dealt + " damage · " + r.slain + " slain (marked; removed after the activation)" + (r.wiped ? " · whole unit slain" : ""));
  markApplied(A);
  if (boomAt?.length) cinemaFinale(boomAt, r.slain, r.wiped, () => attackBack(A)); else attackBack(A);
}
export function applyAllocation() {
  const P = picking, { A, chunks } = P.alloc, c = attackCalc(A);
  A.shown = c;
  snap();
  const tv0 = units().find((x) => x.id === A.v.id) || A.v;
  const order = P.order.map((k) => { const [unit, mid] = k.split(":"); return { unit: units().find((v) => String(v.id) === unit)?.id ?? unit, mid: Number(mid) }; });
  const res = act({ type: "attack", unit: tv0.id, chunks, order, precision: P.alloc.precision, entry: attackLog(A, c, {}) }).applied[0];
  const removed = res.slain, destroyed = res.wiped;
  const boomAt = A.cinema ? (res.slainModels || []).map((x) => { const v = unitById(x.unit), mm = v?.models.find((m) => m.mid === x.mid); return mm ? E.modelCenter(v, mm) : null; }).filter(Boolean) : null;
  endPick();
  commit("damage", A.w.name + " → " + A.v.name + ": " + c.total + " damage" + (c.mortal ? " + " + c.mortal + " mortal" : "") + " · " + removed + " slain (marked; removed after the activation)" + (destroyed ? " · whole unit slain" : ""));
  markApplied(A);
  if (boomAt?.length) cinemaFinale(boomAt, removed, destroyed, () => attackBack(A)); else attackBack(A);
}
