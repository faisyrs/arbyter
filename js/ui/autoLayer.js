// A map layer that switches itself on while there is something to show (the Unit warnings layer), and back to the
// player's own setting when there is nothing.
//
// State: { on, auto, prior }
// - on: whether the layer shows now.
// - auto: the layer was switched on by warnings appearing, and returns to `prior` when they clear.
// - prior: the setting the layer had before it switched itself on (null while not auto).

/** A state for a layer the player last left `on`, with no warnings yet seen. Takes a saved state as well. */
export function autoLayerState(saved, on = false) {
  if (saved && typeof saved === "object") {
    const auto = saved.auto === true;
    return { on: saved.on === true, auto, prior: auto ? saved.prior === true : null };
  }
  return { on: !!on, auto: false, prior: null };
}

/** Whether the table has warnings, from a check's rows: null (not known) while a game is `loading` (the table drawn
    meanwhile is not the game's), and when the check is `partial` (it left some warnings out, as moves before their
    rules load) and found none. */
export function warningsSeen(rows, { loading = false, partial = false } = {}) {
  if (loading) return null;
  if ((rows || []).length) return true;
  return partial ? null : false;
}

/**
 * The layer's next state. `hasWarnings`: whether any warning shows now (null: not known, so nothing switches by
 * itself). `userToggled`: the player flipped the layer.
 * - Warnings appear: the layer turns on, remembering what it was.
 * - The player's toggle is kept; while auto-on it holds until the warnings clear.
 * - Warnings clear while auto-on: the layer returns to the remembered setting.
 */
export function autoLayer(prev, { hasWarnings = false, userToggled = false } = {}) {
  const { on, auto, prior } = autoLayerState(prev);
  if (hasWarnings == null) return userToggled ? { on: !on, auto, prior } : { on, auto, prior };
  // A toggle while warnings show holds until they clear, then the setting from before they appeared comes back.
  if (userToggled) return hasWarnings ? { on: !on, auto: true, prior: auto ? prior : on } : { on: !on, auto: false, prior: null };
  if (hasWarnings && !auto) return { on: true, auto: true, prior: on };
  if (!hasWarnings && auto) return { on: prior, auto: false, prior: null };
  return { on, auto, prior };
}
