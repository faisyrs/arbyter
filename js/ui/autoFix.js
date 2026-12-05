// Tidying a unit when a move is released: whether to apply the engine's tidy (E.tidyUnit) and what the toast says.

/** `result` is E.tidyUnit's answer (null when there is no full solution or nothing to move); `ctrl` is whether Ctrl
    (or Cmd) was held on release; `enabled` is the "Tidy models after a move" setting; `allowed` is whether the unit may
    be tidied now. Returns { apply, message }. */
export function autoFixPlan({ result, ctrl, enabled, allowed }) {
  if (!result || ctrl || !enabled || !allowed) return { apply: false, message: null };
  const n = result.nudged;
  return { apply: true, message: "Tidied: " + n + " model" + (n === 1 ? "" : "s") + " nudged" };
}
