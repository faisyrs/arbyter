// Engine module: allocation. Part of the shared engine (no DOM, no network); js/engine.js is the public entry.
// Saves and damage by core rules 05.03 and 05.04 (paraphrased): the target unit is split into allocation groups,
// the defender declares their order, and the save rolls are resolved one at a time, lowest first, each allocated to
// the current group (the first in the order with a model left).
import { diceFixed, modifyCharacteristic } from "./attack.js";
import { maxWounds, modelProfile } from "./datasheets.js";

const num = (v) => { const n = parseInt(String(v ?? "").replace(/[^\d-]/g, ""), 10); return Number.isFinite(n) ? n : null; };
const isCharacter = (sheet) => (sheet?.keywords || []).some((k) => String(k).toUpperCase() === "CHARACTER");

/** The target unit's allocation groups: one per CHARACTER model, and one for all other models sharing W, Sv and InSv,
 * across the attached units (members in order, bodyguard first). Slain models are left out. null when a living
 * model's profile has no Sv, or its unit no datasheet: the card then keeps one save target. */
export function allocationGroups(members, sheetOf) {
  const groups = [];
  for (const u of members || []) {
    const sheet = sheetOf(u);
    if (!sheet) return null;
    const character = isCharacter(sheet);
    for (const m of u.models || []) {
      if (m.slain) continue;
      const p = modelProfile(sheet, m), Sv = num(p?.Sv);
      if (Sv == null) return null;
      const W = maxWounds(u, m, sheet) ?? 1, invuln = num(p?.invuln), wounds = m.wounds ?? W;
      const id = character ? "c:" + u.id + ":" + m.mid : "g:" + W + "|" + Sv + "|" + (invuln ?? "-");
      let g = groups.find((x) => x.id === id);
      if (!g) groups.push((g = { id, label: "", units: [], character, W, Sv, invuln, models: [], wounded: false }));
      if (!g.units.includes(u.name)) g.units.push(u.name);
      g.models.push({ unit: u.id, mid: m.mid, wounds, max: W });
      if (wounds < W) g.wounded = true;
    }
  }
  return groups.map(({ units, ...g }) => ({ ...g, label: units.join(" + ") }));
}

/** The Auto order (group ids), the way players usually soak attacks: wounded non-character groups (the rules put them
 * first), then the other non-character groups unit by unit, the bodyguard's first and the biggest group of a unit
 * first, so a bodyguard with no save still screens a better-saved attached model; then character groups, wounded
 * first. Groups come in member order (bodyguard first), which sets the unit order. Ties keep the groups' order. */
export function autoOrder(groups) {
  const rank = (g) => (g.character ? 2 : 0) + (g.wounded ? 0 : 1);
  const unitOf = (g) => String(g.models?.[0]?.unit), units = [...new Set(groups.map(unitOf))];
  return groups.map((g, i) => [g, i]).sort(([a, i], [b, j]) => rank(a) - rank(b)
    || (a.character ? 0 : units.indexOf(unitOf(a)) - units.indexOf(unitOf(b)) || (b.models?.length || 0) - (a.models?.length || 0)) || i - j).map(([g]) => g.id);
}

/** The first constraint an allocation order breaks, in words, or null when it is legal. */
export function orderProblem(groups, order) {
  const gs = order.map((id) => groups.find((g) => g.id === id)).filter(Boolean);
  for (let i = 0; i < gs.length; i++) for (let j = i + 1; j < gs.length; j++) {
    const a = gs[i], b = gs[j];
    if (a.character && !b.character) return a.label + ": a character group can't come before " + b.label + ".";
    if (!a.character && !b.character && !a.wounded && b.wounded) return b.label + " has a wounded model, so it must come before " + a.label + ".";
    if (a.character && b.character && !a.wounded && b.wounded) return b.label + " is wounded, so it must come before " + a.label + ".";
  }
  return null;
}

/** May the picker put group `id` next after `chosen`? Only when the order can still be completed legally. */
export function canAppend(groups, chosen, id) {
  if (chosen.includes(id)) return false;
  const next = [...chosen, id], rest = autoOrder(groups.filter((g) => !next.includes(g.id)));
  return orderProblem(groups, [...next, ...rest]) == null;
}

/** Resolve the save rolls of one attack (05.04, paraphrased): the dice are taken lowest first, each allocated to the
 * current group (the precision group while it has a model left, else the first group in the order with one). A die is
 * saved when it isn't a 1 and, modified by AP, it reaches the group's Sv, or unmodified it reaches its InSv. A failed
 * save inflicts the weapon's Damage on one model of that group, a wounded one first; the excess is lost. Critical-wound
 * mortal wounds (dev) follow, one model each. Damage and ignore-wounds dice are used in order from their queues; when
 * a queue runs out the resolution stops there and `pending` says how many more dice it needs.
 * Also returns the full `order` (groups left out of r.order come last) and each group's armour `needs`.
 * r: { groups, order, precision, prefer ([{unit, mid}], the target player's choice among a group's models), saves, dLimit (the Damage limit, RULESET.limits.D), pen, saveMod, set, adj, damage, dChanges, dev, damageDice, ignoreDice, ignoreOn } */
export function resolveSaves(r) {
  const groups = (r.groups || []).map((g) => ({ ...g, models: g.models.map((m) => ({ ...m })) }));
  const order = [...(r.order || []).map((id) => groups.find((g) => g.id === id)).filter(Boolean), ...groups.filter((g) => !(r.order || []).includes(g.id))];
  const alive = (g) => g.models.some((m) => m.wounds > 0);
  const current = () => { const p = r.precision && groups.find((g) => g.id === r.precision); return p && alive(p) ? p : order.find(alive) || null; };
  const needOf = (g) => Math.min(7, Math.max(2, r.set != null ? r.set : g.Sv == null || g.Sv >= 7 ? 7 : g.Sv + (r.pen || 0) - (r.saveMod || 0) + (r.adj || 0)));
  // An invulnerable save is never modified: AP, save bonuses, the player's one easier / harder and a typed number all
  // change the armour save only.
  const savedBy = (g, die) => die !== 1 && (die >= needOf(g) || (g.invuln != null && die >= g.invuln));
  const fixed = diceFixed(r.damage), dmgQ = r.damageDice || [], igQ = r.ignoreDice || [];
  const prefer = r.prefer || []; // [{unit, mid}]: the order the target player wants identical models to take damage
  let usedDamage = 0, usedIgnore = 0, pending = null, stalled = null, stuckPoints = 0;
  const rows = [], mortal = [], hits = [], slain = [];
  // One allocation of damage to the current group: null when a dice queue ran out (pending is set).
  const inflict = (g) => {
    let raw = fixed;
    if (raw == null) { if (usedDamage >= dmgQ.length) { stalled = "damage"; return null; } raw = Number(dmgQ[usedDamage++]?.total ?? dmgQ[usedDamage - 1]) || 0; }
    const damage = modifyCharacteristic(raw, r.dChanges || [], r.dLimit || { min: 1 });
    let ignored = 0;
    if (r.ignoreOn != null) for (let k = 0; k < damage; k++) {
      if (usedIgnore >= igQ.length) { stalled = "ignore"; stuckPoints = damage - k; return null; }
      if (Number(igQ[usedIgnore++]) >= r.ignoreOn) ignored++;
    }
    // A wounded model first (the rules ask it); then the target player's choice (prefer), else the first living model.
    const rank = (x) => { const k = prefer.findIndex((p) => String(p.unit) === String(x.unit) && Number(p.mid) === x.mid); return k < 0 ? Infinity : k; };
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
  // Once a dice queue runs out no more damage lands, so the current group stays: the remaining dice are still sorted
  // against it, the failed ones marked as waiting for their damage.
  for (let i = 0; i < sorted.length; i++) {
    const { die, index } = sorted[i], g = current();
    if (!g) { rows.push({ index, die, group: null, unit: null, mid: null, need: null, invuln: null, saved: null, damage: 0, ignored: 0, lost: 0 }); continue; }
    const row = { index, die, group: g.id, need: needOf(g), invuln: g.invuln, saved: savedBy(g, die), unit: null, mid: null, damage: 0, ignored: 0, lost: 0 };
    if (!row.saved) {
      const a = stalled ? null : inflict(g);
      if (a) Object.assign(row, a, { group: g.id }); else row.waiting = true;
      failed++;
    }
    rows.push(row);
  }
  let devLeft = r.dev || 0;
  for (let k = 0; k < (r.dev || 0) && !stalled; k++) {
    const g = current();
    if (!g) break;
    const a = inflict(g);
    if (a) { mortal.push(a); devLeft--; }
  }
  if (stalled) { // how many more dice the rest needs, assuming no group change (asked again if one happens)
    const waiting = rows.filter((x) => x.waiting).length;
    if (stalled === "damage") pending = { damage: Math.max(1, waiting + devLeft), ignore: 0 };
    else pending = { damage: 0, ignore: Math.max(1, stuckPoints + (waiting - 1 + devLeft) * (fixed ?? 1)) };
  }
  return { rows, mortal, hits, slain, unsaved: failed + (r.dev || 0), pending, usedDamage, usedIgnore,
    order: order.map((g) => g.id), needs: Object.fromEntries(groups.map((g) => [g.id, needOf(g)])) };
}
