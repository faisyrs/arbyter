// What a tap on a unit means while choosing shooting targets. Pure: the board maps the tapped unit to its group's
// representative and says whether it is friendly (on the attacker's side, or the active side with no attacker) and
// whether the attacker can target it; this decides the new selection and what the board should do.
//   sel: { attacker: id | null, targets: [id], fired? }   tap: { id, friendly, eligible }
//   action: "attacker" | "add" | "remove" | "shoot" | "reopen" | "refuse" | "inspect" | "none"
// fired: the attacker has already shot this phase and its targets are shown; tapping one reopens its card, and a new
// target starts afresh (fired is cleared).
export function tapTarget(sel, tap) {
  const same = { ...sel, targets: [...sel.targets] };
  if (tap.friendly) {
    if (sel.attacker === tap.id) return { sel: same, action: "none" };
    return { sel: { attacker: tap.id, targets: [] }, action: "attacker" };
  }
  if (sel.attacker == null) return { sel: same, action: "inspect" };
  if (!tap.eligible) return { sel: same, action: "refuse" };
  if (sel.fired) return sel.targets.includes(tap.id) ? { sel: same, action: "reopen" } : { sel: { attacker: sel.attacker, targets: [tap.id], fired: false }, action: "add" };
  if (sel.targets.at(-1) === tap.id) return { sel: same, action: "shoot" };
  if (sel.targets.includes(tap.id)) return { sel: { attacker: sel.attacker, targets: sel.targets.filter((t) => t !== tap.id) }, action: "remove" };
  return { sel: { attacker: sel.attacker, targets: [...sel.targets, tap.id] }, action: "add" };
}
