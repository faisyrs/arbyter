// The attack card's undo: a history of the attack's own data (dice, typed counts, rules switched, allocation choices
// and the step shown), one entry per change. The card records after every redraw; undo restores the entry before the
// last. No DOM, so it is tested on its own.

/** The attack's fields that undo takes back; the step shown (A.ui.step) is kept as `step`. */
export const UNDO_KEYS = ["attacks", "atkRoll", "atkTotals", "atkDice", "atkBack", "atkRe", "hit", "hitFirst", "hitRe", "wound", "woundFirst", "woundRe", "save", "saveFirst", "saveRe",
  "dmg", "ignoreRoll", "ignoreDice", "over", "set", "adj", "drop", "reroll", "conds", "genN", "alloc", "damage", "ignoreOn", "critHitOn"];

const snapshotOf = (A) => {
  const s = { step: A.ui?.step ?? null, has: {} };
  for (const k of UNDO_KEYS) if (k in A) { s.has[k] = true; s[k] = structuredClone(A[k]); }
  return s;
};
const keyOf = (s) => JSON.stringify(s, (_, v) => (v instanceof Set ? { set: [...v].sort() } : v === undefined ? null : v));

/** Add the attack as it is now to its history, when it differs from the last entry. */
export function recordUndo(A) {
  const s = snapshotOf(A), h = (A.undo ??= []);
  if (!h.length || keyOf(h[h.length - 1]) !== keyOf(s)) h.push(s);
}
/** Values the player didn't change on this card (a datasheet correction re-read into the attack) become part of every
    entry, so undo never takes them back. */
export function rebaseUndo(A, keys) {
  for (const s of A.undo || []) for (const k of keys) { if (k in A) { s.has[k] = true; s[k] = structuredClone(A[k]); } else { delete s.has[k]; delete s[k]; } }
}
export const canUndo = (A) => (A.undo?.length || 0) > 1;
/** Take back the last change: the attack returns to the entry before it. False when there is nothing to take back. */
export function undoAttack(A) {
  if (!canUndo(A)) return false;
  A.undo.pop();
  const s = A.undo[A.undo.length - 1];
  for (const k of UNDO_KEYS) { if (s.has[k]) A[k] = structuredClone(s[k]); else delete A[k]; }
  if (A.ui && s.step != null) A.ui.step = s.step;
  return true;
}
