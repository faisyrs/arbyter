// Engine module: allocation. Part of the shared engine (no DOM, no network); js/engine.js is the public entry.
// Saves and damage by core rules 05.03 and 05.04 (paraphrased): the target unit is split into allocation groups,
// the defender declares their order, and the save rolls are resolved one at a time, lowest first, each allocated to
// the current group (the first in the order with a model left).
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

const best = (g) => Math.min(g.Sv ?? 7, g.invuln ?? 7);
/** The Auto order (group ids): wounded non-character groups, the other non-character groups from best save to worst,
 * then character groups, wounded first. Ties keep the groups' order. */
export function autoOrder(groups) {
  const rank = (g) => (g.character ? 2 : 0) + (g.wounded ? 0 : 1);
  return groups.map((g, i) => [g, i]).sort(([a, i], [b, j]) => rank(a) - rank(b) || (a.character ? 0 : best(a) - best(b)) || i - j).map(([g]) => g.id);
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
