// The board's unit menu opens on a double tap: two quick taps on the same unit. A tap is a press released within
// `tapMs` that moved no more than `px`; a second press on the same unit within `ms` of that tap and within `px` of it
// is the double tap. Holding a unit does nothing special, so short moves and turns never open the menu.

/** up(ev) records a release (ev: {t, x, y, key, start: {t, x, y}}); down(ev) says whether this press is a double tap. */
export function doubleTapper({ ms = 350, px = 12, tapMs = 300 } = {}) {
  let last = null; // the last tap: {t, x, y, key}
  return {
    up({ t, x, y, key, start }) {
      const tap = start && t - start.t <= tapMs && Math.hypot(x - start.x, y - start.y) <= px;
      last = tap ? { t, x, y, key } : null;
    },
    down({ t, x, y, key }) {
      const hit = !!last && key != null && key === last.key && t - last.t <= ms && Math.hypot(x - last.x, y - last.y) <= px;
      last = null; // used once either way: a third press starts over
      return hit;
    },
  };
}
