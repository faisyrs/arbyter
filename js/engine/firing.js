// The Weapons tab of an attack: each model's weapons as labels that are placed on targets. Pure; no DOM, no network.
import { equippedProfiles, modelCarries } from "./datasheets.js";
import { meleeReach, unitVisibility } from "./geometry.js";
import { EPS, isDestroyed } from "./state.js";

const rangeOf = (w) => parseFloat(String(w.range).replace(/[^0-9.]/g, "")) || 0;
const instances = (m, name) => (Array.isArray(m?.gear) ? m.gear.filter((g) => modelCarries({ gear: [g] }, name)).length : 1);

/**
 * One label per weapon instance per model of the attacking units. `reach` says, for each target, whether that model
 * can use that weapon on it (and if not, why), and whether the shot is at half range or against a target in cover.
 */
export function weaponLabels({ group = [], targets = [], melee = false, ctx, sheetOf }) {
  const labels = [];
  for (const unit of group) {
    const profiles = equippedProfiles(sheetOf(unit), unit, melee ? "melee" : "ranged").filter((w) => melee || rangeOf(w) > 0);
    const views = new Map();
    for (const t of targets) {
      views.set(t.id, melee ? meleeReach(unit, t) : unitVisibility(ctx, unit, t, { weapons: profiles.map((w) => ({ name: w.name, range: rangeOf(w) })) }));
    }
    unit.models.forEach((m, i) => {
      for (const w of profiles) {
        for (let k = 0, n = instances(m, w.name); k < n; k++) {
          const reach = {};
          for (const t of targets) {
            const v = views.get(t.id);
            if (melee) {
              const ok = v.models.includes(i);
              reach[t.id] = { ok, reason: ok ? null : "not engaged with the target", half: false, cover: false };
              continue;
            }
            const r = v.models[i], range = rangeOf(w);
            const ok = r.sees > 0 && r.distance <= range + EPS;
            const reason = ok ? null : r.distance > range + EPS ? "out of range (" + r.distance + '" of ' + range + '")' : "can't see the target";
            reach[t.id] = { ok, reason, half: ok && r.distance <= range / 2 + EPS, cover: ok && r.cover };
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

/** Labels on a target with no living model go back to no target. Returns a new placement map. */
export function unplaceDestroyed(placed, labels, targets) {
  const gone = new Set(targets.filter((t) => isDestroyed(t) || !(t.models || []).length).map((t) => String(t.id)));
  const out = { ...placed };
  for (const l of labels) if (out[l.id] != null && gone.has(String(out[l.id]))) out[l.id] = null;
  return out;
}
