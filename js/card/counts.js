// What the attack card's header counts: the models firing and the weapons each carries. Pure.

/** From the labels an attack fires (one per weapon instance per model): how many distinct models fire, and how many of
    the weapon each carries, or the weapon's total when the models carry different numbers. Without labels (an attack
    opened some other way) it falls back to the query: its models and its shots spread over them. */
export function headCounts(labels, q = {}) {
  if (labels?.length) {
    const per = new Map();
    for (const l of labels) { const k = l.unit.id + ":" + l.mid; per.set(k, (per.get(k) || 0) + 1); }
    const counts = [...per.values()];
    return { models: per.size, weapon: counts.every((n) => n === counts[0]) ? counts[0] : labels.length };
  }
  const models = q.models || 1, shots = q.shots || models;
  return { models, weapon: shots % models === 0 ? shots / models : shots };
}
