// The Weapons tab of an attack: each model's weapons as labels that are placed on targets. Pure; no DOM, no network.
import { equippedProfiles, modelCarries, profileBase } from "./datasheets.js";
import { EPS, modelInCover, modelObscured, modelPolygons, modelSight, polyDistance, round2, unitDistance } from "./geometry.js";
import { ENGAGEMENT_RANGE, isDestroyed, modelView } from "./state.js";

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

/** What one weapon placed on one target amounts to: the shape newAttack's q takes. Every placed label counts, also one
    the engine thinks can't reach the target (it is warned about, not refused); such a shot has no half range or cover. */
export function fireQuery(labels, placed, targetId, weapon) {
  const on = labels.filter((l) => l.weapon === weapon && placed?.[l.id] != null && String(placed[l.id]) === String(targetId));
  const ok = (l) => l.reach?.[targetId]?.ok;
  return {
    shots: on.length,
    models: new Set(on.map((l) => `${l.unit.id}:${l.mid}`)).size,
    halfShots: on.filter((l) => ok(l) && l.reach[targetId].half).length,
    coverShots: on.filter((l) => ok(l) && l.reach[targetId].cover).length,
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
export function labelGroups(labels, { placed = {}, precise = {}, done = new Set(), split = new Set(), warn = {}, apart = true } = {}) {
  const out = new Map();
  for (const l of labels) {
    const area = placed[l.id] != null ? String(placed[l.id]) : null, p = precise[l.id] || null, d = done.has(l.id), single = split.has(l.id);
    const key = single ? "1|" + l.id : [l.unit.id, l.weapon, area, p, d, apart && warn[l.id] ? "!" : ""].join("|");
    if (!out.has(key)) out.set(key, { key, unit: l.unit, weapon: l.weapon, attacks: l.attacks, area, precise: p, done: d, single, warn: null, labels: [] });
    out.get(key).labels.push(l);
  }
  // A group's warning: its members' reasons, with how many of them when only some are warned.
  for (const g of out.values()) {
    const why = g.labels.map((l) => warn[l.id]).filter(Boolean), uniq = [...new Set(why)].join("; ");
    g.warn = !why.length ? null : why.length === g.labels.length ? uniq : why.length + " of " + g.labels.length + ": " + uniq;
  }
  return [...out.values()];
}

/** Why each placed label breaks the rules, as far as the engine can tell (the placement stands; the card warns):
    its target out of its reach (the reach reason), a character area without Precision (`precisionOf(l)` false), or
    another profile of the same weapon on the same model placed too (a model uses one profile at a time). */
export function labelWarnings(labels, placed = {}, precise = {}, precisionOf = () => true) {
  const out = {}, on = labels.filter((l) => placed[l.id] != null);
  const base = (l) => profileBase(String(l.weapon).toLowerCase());
  for (const l of on) {
    const r = l.reach?.[placed[l.id]];
    if (r && !r.ok) out[l.id] = r.reason || "can't reach the target";
    else if (precise[l.id] && !precisionOf(l)) out[l.id] = "no Precision";
    else if (on.some((x) => x !== l && x.unit.id === l.unit.id && x.mid === l.mid && x.weapon !== l.weapon && base(x) === base(l))) out[l.id] = "other profile used";
  }
  return out;
}

/* ---------- who can shoot and fight a target ---------- */

/**
 * Per-model visibility of attacker unit vs target unit.
 * Each attacking model checks every target model. A model can fire at the unit if it sees at least one target model
 * (and, per weapon, the target unit is within range of it). The target has cover against that model's attacks only if
 * every target model it can see is in cover (INFANTRY/SWARM only). Damage is allocated to the unit as a whole.
 * opts.weapons: [{name, range}] → per-weapon count of models that can fire it.
 */
export function unitVisibility(ctx, attacker, target, opts = {}) {
  const pa = modelPolygons(attacker), pt = modelPolygons(target);
  // Cover is per target model, from its own keywords (an INFANTRY character attached to a vehicle unit gets it).
  const eligible = (j) => { const k = modelView(target, target.models[j] || {}).keywords; return k.length ? k.includes("INFANTRY") || k.includes("SWARM") : !target.vehicle; };
  const tCover = pt.map((q, j) => eligible(j) && modelInCover(ctx, q));
  const seenBy = pt.map(() => 0);
  const models = pa.map((poly, i) => {
    const sees = [], lines = [];
    let near = Infinity;
    pt.forEach((q, j) => {
      near = Math.min(near, polyDistance(poly, q));
      const s = modelSight(ctx, poly, q);
      if (s.visible) { sees.push(j); lines.push(s.line); seenBy[j]++; }
    });
    // A seen target model is in cover against this model if it touches an area (and qualifies) or a piece obscures it.
    const clearShot = sees.some((j) => !tCover[j] && !modelObscured(ctx, poly, pt[j]));
    return { model: i, sees: sees.length, line: lines[0] || null, lines, distance: round2(near), cover: sees.length > 0 && !clearShot };
  });
  const seeing = models.filter((m) => m.sees > 0);
  const range = opts.range;
  // Per weapon: models that carry it (per their recorded loadout), see the target and have it in range; `shots` counts
  // carried instances (e.g. a gun truck with 4 heavy guns). Without a loadout every model is assumed to carry everything.
  const carry = (i, w) => { const m = attacker.models[i]; return Array.isArray(m?.gear) ? m.gear.filter((g) => modelCarries({ gear: [g] }, w.name)).length : 1; };
  const weapons = (opts.weapons || []).map((w) => {
    const able = seeing.filter((m) => m.distance <= w.range + EPS && carry(m.model, w) > 0);
    const half = able.filter((m) => m.distance <= w.range / 2 + EPS);
    return { name: w.name, range: w.range, models: able.length, shots: able.reduce((n, m) => n + carry(m.model, w), 0),
      halfShots: half.reduce((n, m) => n + carry(m.model, w), 0), coverShots: able.filter((m) => m.cover).reduce((n, m) => n + carry(m.model, w), 0) };
  });
  // "Can fire" = models that see the target and have at least one carried weapon in range (range alone if no weapons given).
  const canFire = opts.weapons?.length ? seeing.filter((m) => opts.weapons.some((w) => m.distance <= w.range + EPS && carry(m.model, w) > 0)) : null;
  return {
    attacker: attacker.name, target: target.name, range: range ?? null,
    distance: round2(unitDistance(attacker, target)),
    visible: seeing.length > 0,
    attackersEligible: canFire ? canFire.length : range == null ? seeing.length : seeing.filter((m) => m.distance <= range + EPS).length,
    attackersTotal: pa.length,
    attackersWithCover: seeing.filter((m) => m.cover).length,
    targetModelsVisible: seenBy.filter((n) => n > 0).length, targetModelsTotal: pt.length,
    targetInCover: seeing.length > 0 && seeing.every((m) => m.cover),
    targetObscuredByDense: pt.length > 0 && pt.every((q) => ctx.dense.some((r) => polyDistance(q, r) < EPS)),
    weapons, models,
    note: "2D: sight runs base-to-base; terrain areas block lines passing through them and dense pieces' walls block lines crossing them (floors and low sections don't). Cover is per firing model (all models it sees are in cover): a target model is in cover if it touches a terrain area (INFANTRY/SWARM) or is obscured (no point on the firing model sees all of it past every terrain piece).",
  };
}

/** Who can fight a target (11th): the attacker's models within engagement range (2") of it, edge to edge, and for each
    melee weapon how many of those models carry it and how many they carry (instances). */
export function meleeReach(attacker, target, weapons = [], range = ENGAGEMENT_RANGE) {
  const pa = modelPolygons(attacker), pt = modelPolygons(target);
  const dist = pa.map((q) => Math.min(Infinity, ...pt.map((r) => polyDistance(q, r))));
  const models = dist.map((d, i) => [d, i]).filter(([d]) => d <= range + EPS).map(([, i]) => i);
  const carry = (i, w) => { const m = attacker.models[i]; return Array.isArray(m?.gear) ? m.gear.filter((g) => modelCarries({ gear: [g] }, w.name)).length : 1; };
  return {
    models, engaged: models.length > 0, distance: round2(Math.min(Infinity, ...dist)),
    weapons: weapons.map((w) => { const able = models.filter((i) => carry(i, w) > 0); return { name: w.name, models: able.length, instances: able.reduce((n, i) => n + carry(i, w), 0) }; }),
  };
}
