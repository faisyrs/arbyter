// The Hit, Wound and Save tabs' dice area: the dice still to roll as "d6" chips with a [+], the rolled dice sorted by value
// and coloured by result, and a rolled die dragged (or held) back to the d6s to be rolled again.
import * as E from "../engine.js";
import { el, toast, holdable } from "../ui/dom.js";

// The count each step's [+] and a removed d6 change (A.over): it stays until that step is set up again.
const COUNT_OVER = { hit: "attacks", wound: "woundRolls", save: "saveRolls" };

document.head.append(el("style", {}, `#attackCard .ac-unrolled{display:flex;align-items:center;gap:4px;flex-wrap:wrap;min-height:32px;padding:3px 4px;border:1px dashed #9fd3ff55;border-radius:8px}
#attackCard .ac-unrolled.over{background:#226c8955;border-color:#9fd3ff}#attackCard .ac-unrolled .lbl{font:700 10.5px system-ui;letter-spacing:.08em;text-transform:uppercase;color:#8fb0c2;margin-right:4px}
#attackCard .ac-unrolled button{padding:0 8px;height:26px;border-radius:6px}
#attackCard .ac-rolled{display:flex;align-items:center;gap:4px;flex-wrap:wrap;min-height:30px}
#attackCard .die{touch-action:none}#attackCard .die.d6{background:none;border:1px dashed #9fd3ff;color:#9fd3ff;font:700 11px system-ui;box-sizing:border-box}
#attackCard .die.d-crit{background:#ffd45c;color:#111}#attackCard .die.d-ok{background:#f4f7f9;color:#111}#attackCard .die.d-fail{background:#4a565e;color:#9aa7af}
#attackCard .die.d-surplus,#attackCard .die.d-spare{opacity:.3}#attackCard .die.lifted{opacity:.25}#attackCard .ac-surplus{font:700 11px system-ui;color:#8fb0c2;opacity:.6}
#attackCard .die.re{outline:2px solid #9fd3ff}
.ac-ghost{position:fixed;z-index:99;width:26px;height:26px;border-radius:6px;display:grid;place-items:center;font:800 14px system-ui;pointer-events:none;box-shadow:0 4px 12px #000a}`));

/** The step's rolled dice as {i, v, cls}, highest first: a critical gold, a success white, a failure grey; dice rolled
    before the target is known stay plain. */
function sorted(A, key, st) {
  const cls = {};
  for (const i of st.rows.crit || []) cls[i] = "d-crit";
  for (const i of st.rows.hit || []) cls[i] = "d-ok";
  for (const i of st.rows.miss || []) cls[i] = "d-fail";
  for (const i of st.rows.unsorted || []) cls[i] = "";
  for (const i of st.rows.spare || []) cls[i] = "d-spare"; // a save die past the target's last model
  return Object.keys(cls).map(Number).map((i) => ({ i, v: A[key][i], cls: cls[i] })).sort((x, y) => y.v - x.v || x.i - y.i);
}

/** Send die i back to be rolled again: it becomes a d6 in its own place, and its value is kept as the first roll. */
export function sendBack(A, key, i, st) {
  const rerolled = new Set([...(A.reroll?.[key] || []), ...(A[key + "Re"] || [])]);
  const v = E.canSendBack({ rerolled, index: i, rerollAllowed: st.rerollAllowed });
  if (!v.ok) { toast(v.reason); return false; }
  A.reroll ??= {};
  (A.reroll[key] ??= new Set()).add(i);
  const first = (A[key + "First"] || A[key]).slice();
  first[i] = A[key][i]; // the value it is re-rolled from, as the log shows it ("1→5")
  A[key + "First"] = first;
  A[key] = A[key].slice();
  A[key][i] = null;
  return true;
}
/** Take one d6 away: a die sent back leaves the step (every index after it moves down one); either way the step's count
    goes down by one. */
export function removeUnrolled(A, key, st, i) {
  if (i != null) {
    const shift = (j) => (j > i ? j - 1 : j), out = (xs) => xs.filter((j) => j !== i).map(shift);
    A[key] = A[key].filter((_, j) => j !== i);
    if (A[key + "First"]) A[key + "First"] = A[key + "First"].filter((_, j) => j !== i);
    A[key + "Re"] = out(A[key + "Re"] || []);
    if (A.reroll?.[key]) A.reroll[key] = new Set(out([...A.reroll[key]]));
    if (A.drop?.[key]) A.drop[key] = out(A.drop[key]);
  }
  A.over[COUNT_OVER[key]] = Math.max(0, st.count - 1);
}
export function addUnrolled(A, key, st) { A.over[COUNT_OVER[key]] = st.count + 1; }

/* Dragging a rolled die: past a few pixels it lifts, a copy follows the pointer, and letting go over the d6s calls
   onDrop. Listens on the document (no pointer capture), so a touch drag and a dispatched one both work; the click that
   ends a drag is swallowed. */
function draggable(node, zone, onDrop) {
  node.addEventListener("pointerdown", (e) => {
    if (e.button > 0) return;
    const x0 = e.clientX, y0 = e.clientY;
    let ghost = null;
    const inside = (ev) => { const r = zone().getBoundingClientRect(); return ev.clientX >= r.left && ev.clientX <= r.right && ev.clientY >= r.top && ev.clientY <= r.bottom; };
    const move = (ev) => {
      if (!ghost && Math.hypot(ev.clientX - x0, ev.clientY - y0) < 10) return;
      if (!ghost) {
        const cs = getComputedStyle(node);
        ghost = el("div", { class: "ac-ghost", style: "background:" + cs.backgroundColor + ";color:" + cs.color }, node.textContent);
        document.body.append(ghost);
        node.classList.add("lifted");
      }
      ghost.style.left = ev.clientX - 13 + "px"; ghost.style.top = ev.clientY - 13 + "px";
      zone().classList.toggle("over", inside(ev));
    };
    const up = (ev) => {
      for (const t of ["pointermove", "pointerup", "pointercancel"]) document.removeEventListener(t, t === "pointermove" ? move : up);
      if (!ghost) return;
      ghost.remove(); node.classList.remove("lifted"); zone().classList.remove("over");
      node.dataset.dragged = String(Date.now());
      if (ev.type === "pointerup" && node.isConnected && inside(ev)) onDrop();
    };
    document.addEventListener("pointermove", move);
    document.addEventListener("pointerup", up);
    document.addEventListener("pointercancel", up);
  });
  node.addEventListener("click", (e) => { if (Date.now() - Number(node.dataset.dragged || 0) < 400) { e.stopImmediatePropagation(); e.preventDefault(); } }, true);
  return node;
}

/* Animation: a change to the dice redrawn with each die (data-die "<step>:<index>", a d6 chip carrying the index its
   die will take) moved from where it was. A d6 that became a rolled die tumbles on the way; the others slide. The state
   is changed and drawn first, so skipping the animation loses nothing. */
const quiet = () => typeof matchMedia === "function" && matchMedia("(prefers-reduced-motion: reduce)").matches;
export function animated(box, change) {
  const before = new Map();
  for (const n of box.querySelectorAll("[data-die]")) before.set(n.dataset.die, { r: n.getBoundingClientRect(), d6: n.classList.contains("d6") });
  change();
  if (quiet()) return;
  for (const n of box.querySelectorAll("[data-die]")) {
    const was = before.get(n.dataset.die);
    if (!was || typeof n.animate !== "function") continue;
    const r = n.getBoundingClientRect(), dx = was.r.left - r.left, dy = was.r.top - r.top, at = "translate(" + dx + "px," + dy + "px)";
    if (was.d6 && !n.classList.contains("d6")) // rolled: tumbles where the d6 was, then slides into its place by value
      n.animate([{ transform: at + " rotate(0deg) scale(1.15)" }, { transform: at + " rotate(540deg) scale(1.15)", offset: 0.5 }, { transform: "none" }], { duration: 440, easing: "ease-out" });
    else if (Math.abs(dx) + Math.abs(dy) > 1) n.animate([{ transform: at }, { transform: "none" }], { duration: 260, easing: "ease-out" });
  }
}

/** The dice area for the hit or wound step `st`. opts: { draw, box }. A rolled die is never edited by hand: a tap
    only says how to roll it again. */
export function diceArea(A, key, st, { draw, box }) {
  const dice = Array.isArray(A[key]) ? A[key] : [];
  const redraw = (change) => animated(box, () => { change(); draw(); });
  let zoneEl;
  const zone = () => zoneEl;
  // The d6s: each die sent back in its own place, then the places the step has no die for yet.
  const nulls = dice.map((d, i) => (d == null ? i : null)).filter((i) => i != null);
  const chip = (at, i) => el("span", { class: "die d6", "data-die": key + ":" + at, title: "Not rolled yet: tap to take it away", onclick: () => { removeUnrolled(A, key, st, i); draw(); } }, "d6");
  zoneEl = el("div", { class: "ac-unrolled", title: "Drag a rolled die here to roll it again" }, el("span", { class: "lbl" }, "To roll"),
    nulls.map((i) => chip(i, i)), Array.from({ length: st.short }, (_, n) => chip(dice.length + n, null)),
    el("button", { title: "One more die", onclick: () => { addUnrolled(A, key, st); draw(); } }, "+"));
  // The rolled dice, highest first, coloured by result; the extra hits a crit scores; then the surplus, faded.
  const rolled = sorted(A, key, st).map(({ i, v, cls }) => {
    const re = (A[key + "Re"] || []).includes(i);
    const n = el("span", { class: "die " + cls + (re ? " re" : ""), "data-die": key + ":" + i,
      title: (re ? "Re-rolled from " + A[key + "First"]?.[i] + " · " : "") + "Hold, or drag to the d6s, to roll it again", onclick: () => toast("Hold a die, or drag it to the d6s, to roll it again.") }, String(v));
    const back = () => redraw(() => sendBack(A, key, i, st));
    holdable(n, back);
    return draggable(n, zone, back);
  });
  const extra = Array.from({ length: st.extra || 0 }, () => el("span", { class: "die d-ok", title: "An extra hit from a crit" }, "✓"));
  const surplus = st.dropped.map((i) => el("span", { class: "die d-surplus", "data-die": key + ":" + i, title: "More dice than the step needs: not counted" }, String(dice[i])));
  const row = el("div", { class: "ac-rolled" }, rolled, extra, surplus.length ? [...surplus, el("span", { class: "ac-surplus" }, "extra")] : null,
    !rolled.length && !surplus.length ? el("span", { class: "ac-src" }, key === "save" && st.need >= 7 ? "No save possible: every wound gets through." : key === "save" && !st.count ? "No wounds, so no saves." : key === "wound" && !st.count ? "No hits, so no wound rolls." : st.count ? "Dice land here." : "No dice to roll.") : null);
  const notes = [];
  if (st.rows.unsorted?.length) notes.push(el("span", { class: "ac-src" }, "No target number yet: the dice are not sorted."));
  if (rolled.length) notes.push(el("span", { class: "ac-src" }, st.rerollAllowed ? "Hold a die, or drag it to the d6s, to roll it again (each die once)." : "No re-rolls: snap shooting allows none."));
  return [zoneEl, row, ...notes];
}
