// Which model a press in model mode takes. The unit has already been chosen as the one nearest the press, so the
// press always takes one of its models — the nearest — and never falls back to dragging the whole unit: a press near
// a base's edge, between models or toward the long end of a hull still takes a model.

/** The index of u's model nearest p (table inches), or -1 when u has no models. worldOf(u, m) gives a model's place. */
export function pickModel(u, p, worldOf) {
  let best = -1, bd = Infinity;
  (u?.models || []).forEach((m, i) => {
    const w = worldOf(u, m), d = Math.hypot(w.x - p.x, w.y - p.y);
    if (d < bd) { bd = d; best = i; }
  });
  return best;
}

/** What "Back to start" resets for unit u: in Unit mode the whole unit ({mi: -1}); in Model mode the model last pressed
    (last = {id, mid}, by its model number, so it survives casualties) as {mi, mid}, or null when no model of u has been
    pressed (or it is gone): nothing to reset. */
export function resetTarget(modelMode, last, u) {
  if (!modelMode) return { mi: -1 };
  if (!last || String(last.id) !== String(u?.id)) return null;
  const mi = (u.models || []).findIndex((m) => m.mid === last.mid);
  return mi < 0 ? null : { mi, mid: last.mid };
}
