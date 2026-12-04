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
