// The Weapons tab of an attack: each model's weapons as labels that are placed on targets. Pure; no DOM, no network.
import { equippedProfiles, modelCarries } from "./datasheets.js";
import { meleeReach, unitVisibility } from "./geometry.js";
import { EPS, isDestroyed } from "./state.js";

const rangeOf = (w) => parseFloat(String(w.range).replace(/[^0-9.]/g, "")) || 0;
const instances = (m, name) => (Array.isArray(m?.gear) ? m.gear.filter((g) => modelCarries({ gear: [g] }, name)).length : 1);

/**
 * One label per weapon instance per model of the attacking units. `reach` says, for each target, whether that model
 * can use that weapon on it (and if not, why), and whether the shot is at half range or against a target in cover.
 * A target is a whole unit: `membersOf(t)` gives its units on the table (a leader and its bodyguard), and a model may
 * use a weapon on the target if it is engaged with, or sees and has in range, any of them. Half range and cover are
 * those of the best member it can shoot (out of cover first, then the nearest).
 */
export function weaponLabels({ group = [], targets = [], melee = false, ctx, sheetOf, membersOf = (t) => [t] }) {
  const labels = [];
  const membersFor = new Map(targets.map((t) => { const ms = (membersOf(t) || []).filter(Boolean); return [t.id, ms.length ? ms : [t]]; }));
  for (const unit of group) {
    const profiles = equippedProfiles(sheetOf(unit), unit, melee ? "melee" : "ranged").filter((w) => melee || rangeOf(w) > 0);
    const views = new Map();
    for (const t of targets) {
      const ms = membersFor.get(t.id);
      views.set(t.id, ms.map((x) => (melee ? meleeReach(unit, x) : unitVisibility(ctx, unit, x, { weapons: profiles.map((w) => ({ name: w.name, range: rangeOf(w) })) }))));
    }
    unit.models.forEach((m, i) => {
      for (const w of profiles) {
        for (let k = 0, n = instances(m, w.name); k < n; k++) {
          const reach = {};
          for (const t of targets) {
            const vs = views.get(t.id);
            if (melee) {
              const ok = vs.some((v) => v.models.includes(i));
              reach[t.id] = { ok, reason: ok ? null : "not engaged with the target", half: false, cover: false };
              continue;
            }
            const range = rangeOf(w), rs = vs.map((v) => v.models[i]).filter(Boolean);
            const able = rs.filter((r) => r.sees > 0 && r.distance <= range + EPS).sort((a, b) => (a.cover ? 1 : 0) - (b.cover ? 1 : 0) || a.distance - b.distance);
            const best = able[0];
            if (best) { reach[t.id] = { ok: true, reason: null, half: best.distance <= range / 2 + EPS, cover: !!best.cover }; continue; }
            const seen = rs.filter((r) => r.sees > 0).sort((a, b) => a.distance - b.distance)[0];
            reach[t.id] = { ok: false, reason: seen ? "out of range (" + seen.distance + '" of ' + range + '")' : "can't see the target", half: false, cover: false };
          }
          labels.push({ id: `${unit.id}:${m.mid ?? i}:${w.name}:${k}`, unit, mid: m.mid ?? i, weapon: w.name, attacks: String(w.A ?? ""), reach });
        }
      }
    });
  }
  return labels;
}

/** What one weapon placed on one target amounts to: the shape newAttack's q takes. Refused placements don't count. */
export function fireQuery(labels, placed, targetId, weapon) {
  const on = labels.filter((l) => l.weapon === weapon && placed?.[l.id] != null && String(placed[l.id]) === String(targetId) && l.reach?.[targetId]?.ok);
  return {
    shots: on.length,
    models: new Set(on.map((l) => `${l.unit.id}:${l.mid}`)).size,
    halfShots: on.filter((l) => l.reach[targetId].half).length,
    coverShots: on.filter((l) => l.reach[targetId].cover).length,
  };
}

/** Labels on a target with no living model in any of its units (`membersOf`, as for weaponLabels) go back to no
    target. Returns a new placement map. */
export function unplaceDestroyed(placed, labels, targets, membersOf = (t) => [t]) {
  const dead = (u) => isDestroyed(u) || !(u.models || []).length;
  const gone = new Set(targets.filter((t) => { const ms = (membersOf(t) || []).filter(Boolean); return (ms.length ? ms : [t]).every(dead); }).map((t) => String(t.id)));
  const out = { ...placed };
  for (const l of labels) if (out[l.id] != null && gone.has(String(out[l.id]))) out[l.id] = null;
  return out;
}

/** The labels as the Weapons tab shows them: grouped by the unit carrying the weapon, the weapon, the area it is in
    (`area` is the target's id as a string, or null for no target), the character it picks out (Precision) and whether
    it has fired. A label in `split` is a group of its own (`single`). Groups keep the order of their first label. */
export function labelGroups(labels, { placed = {}, precise = {}, done = new Set(), split = new Set() } = {}) {
  const out = new Map();
  for (const l of labels) {
    const area = placed[l.id] != null ? String(placed[l.id]) : null, p = precise[l.id] || null, d = done.has(l.id), single = split.has(l.id);
    const key = single ? "1|" + l.id : [l.unit.id, l.weapon, area, p, d].join("|");
    if (!out.has(key)) out.set(key, { key, unit: l.unit, weapon: l.weapon, attacks: l.attacks, area, precise: p, done: d, single, labels: [] });
    out.get(key).labels.push(l);
  }
  return [...out.values()];
}
