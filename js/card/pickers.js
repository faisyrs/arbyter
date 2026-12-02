// The picker bar: choosing models on the board, to remove them, or for an attack: the allocation order (orderPick),
// the models that take the damage (modelPick) and allocating damage without groups (alloc); and its board drawing.
import * as E from "../engine.js";
import { el, btn, toast } from "../ui/dom.js";
import { units, render, snap, act, commit, membersOf, unitTitle, replay, canvas, ctx as boardCtx, pt } from "../ui/bridge.js";
import { attackCalc, openAttackCard, applyHits, applyAllocation } from "./card.js";

/* ---------- choosing casualties ----------
   "−Model" opens a bar listing the unit's models by number, kind and gear; tap them there or on the board to mark
   them, then remove exactly those. The numbers (E.modelLabel) are the ones the AI uses in remove_models. */
// A model's wounds in the lists (" · 2/3W", only for models with more than one), and the class marking a damaged one.
const woundsText = (v, m) => { const W = E.maxWounds(v, m); return W > 1 ? " · " + (m.wounds ?? W) + "/" + W + "W" : ""; };
const hurtCls = (v, m) => { const W = E.maxWounds(v, m); return W && (m.wounds ?? W) < W ? " hurt" : ""; };
export let picking = null; // { id, mids: Set } removing casualties, or { id, order: [mids], alloc } allocating an attack's damage
export function setPicking(p) { picking = p; }
// Choosing who takes an attack's damage (not removing casualties): models already slain are shown grey, out of play.
export const choosingDamage = () => !!(picking && (picking.alloc || picking.orderPick || picking.modelPick));
export const pickUnit = () => picking && units().find((v) => v.id === picking.id);
// The units whose models the picker shows: the whole target unit when allocating damage, else the one unit.
const pickUnits = () => { const u = pickUnit(); return !u ? [] : picking.alloc || picking.orderPick || picking.modelPick ? membersOf(u).filter((v) => E.isOnTable(v)) : [u]; };
const pickKey = (v, m) => (picking?.alloc || picking?.orderPick || picking?.modelPick ? v.id + ":" + m.mid : m.mid);
// Choosing the allocation order (picking.orderPick): a tapped model puts its group next.
const groupOfKey = (k) => picking?.orderPick?.groups.find((g) => g.models.some((m) => m.unit + ":" + m.mid === k))?.id;
// Choosing models (picking.modelPick): after the saves, the target player taps which of a group's identical models
// take the damage, in order; the board shows the outcome as they go. Kept in A.alloc.prefer.
export function startModelPick(A) {
  const tv = units().find((x) => x.id === A.v.id) || A.v;
  picking = { id: tv.id, mids: new Set(), order: (A.alloc?.prefer || []).map((p) => p.unit + ":" + p.mid), modelPick: { A } };
  pickBar(); render();
}
const modelOutcome = () => { const res = attackCalc(picking.modelPick.A).steps.save.resolution; return res || { hits: [], slain: [] }; };
export function startOrderPick(A, groups) {
  const tv = units().find((x) => x.id === A.v.id) || A.v;
  picking = { id: tv.id, mids: new Set(), order: [], orderPick: { A, groups } };
  pickBar(); render();
}
// While allocating: the bodyguard takes damage before its characters, unless the attack can pick them out (precision).
// A character may still be put later in the order when the damage outnumbers the bodyguard's living models: it takes
// whatever is left once they fall (the engine skips it until then).
const mayTake = (v) => {
  if (!picking?.alloc || picking.alloc.precision) return true;
  const ms = pickUnits(), guard = ms[0];
  if (v.id === guard?.id || guard?.attachedTo != null) return true;
  return (guard?.models.filter((m) => !m.slain).length || 0) < picking.alloc.chunks.length;
};
export function startPick(u) {
  if (!u?.models?.length) return;
  E.upgradeUnit(u);
  picking = { id: u.id, mids: new Set() };
  pickBar(); render();
}
export function endPick() { picking = null; document.getElementById("pickBar")?.remove(); render(); }
export function togglePick(mid) {
  if (!picking) return;
  if (picking.modelPick) {
    const P = picking, k = P.order.indexOf(mid);
    if (k >= 0) P.order.splice(k, 1); else P.order.push(mid);
    const A = P.modelPick.A; A.alloc.prefer = P.order.map((x) => { const [unit, m] = String(x).split(":"); return { unit, mid: Number(m) }; });
    pickBar(); render(); return;
  }
  if (picking.orderPick) {
    const P = picking, gs = P.orderPick.groups, gid = groupOfKey(mid);
    if (!gid) return;
    const k = P.order.indexOf(gid);
    if (k >= 0) P.order.splice(k); // untapping a group takes it and those after it out
    else if (E.canAppend(gs, P.order, gid)) P.order.push(gid);
    else toast(E.orderProblem(gs, [...P.order, gid, ...E.autoOrder(gs.filter((g) => ![...P.order, gid].includes(g.id)))]) || "That group can't go next.");
    pickBar(); render(); return;
  }
  if (picking.alloc) { const k = picking.order.indexOf(mid); if (k >= 0) picking.order.splice(k, 1); else picking.order.push(mid); }
  else picking.mids.has(mid) ? picking.mids.delete(mid) : picking.mids.add(mid);
  pickBar(); render();
}
export function pickBar() {
  const u = pickUnit();
  if (!u) return endPick();
  let bar = document.getElementById("pickBar");
  if (!bar) { bar = el("div", { id: "pickBar" }); document.getElementById("boardArea")?.append(bar); }
  const n = picking.mids.size;
  bar.classList.toggle("top", Number(u.y) > 30); // keep the unit's models in view
  if (picking.modelPick) {
    const P = picking, { A } = P.modelPick, ms = pickUnits(), out = modelOutcome(), key = (x) => x.unit + ":" + x.mid;
    const lost = new Map(), slain = new Set(out.slain.map(key));
    for (const h of out.hits) lost.set(key(h), (lost.get(key(h)) || 0) + h.damage);
    const fate = (k) => (slain.has(k) ? " ☠" : lost.get(k) ? " −" + lost.get(k) + "W" : "");
    return bar.replaceChildren(
      el("div", { class: "head" }, el("b", {}, unitTitle(u)), el("span", { class: "muted" }, " · tap models in the order you want them to take the damage (a wounded model always goes first) · ☠ slain")),
      el("div", { class: "list" }, ms.flatMap((v) => v.models.filter((m) => !m.slain).map((m) => {
        const k = pickKey(v, m), o = P.order.indexOf(k);
        return btn((o >= 0 ? (o + 1) + "▸ " : "") + (ms.length > 1 ? v.name + " " : "") + E.modelLabel(v, m) + woundsText(v, m) + fate(k), () => togglePick(k), { cls: ((o >= 0 ? "on" : "") + hurtCls(v, m)).trim() });
      }))),
      el("div", { class: "btns" }, btn("First models", () => { P.order = []; A.alloc.prefer = []; pickBar(); render(); }, { title: "Clear the choice: the first models of each group take it" }),
        btn("◂ Attack", () => { endPick(); openAttackCard(A); }), btn("Apply", () => { endPick(); applyHits(A); }, { cls: "primary" })));
  }
  if (picking.orderPick) {
    const P = picking, { A, groups } = P.orderPick, ms = pickUnits(), ordOf = (v, m) => P.order.indexOf(groupOfKey(pickKey(v, m)));
    const finish = (order) => { A.alloc = { ...(A.alloc || {}), order, auto: !order }; endPick(); openAttackCard(A); };
    return bar.replaceChildren(
      el("div", { class: "head" }, el("b", {}, unitTitle(u)), el("span", { class: "muted" }, " · tap models in the order their groups take attacks (a group with a wounded model first, characters last)")),
      el("div", { class: "list" }, ms.flatMap((v) => v.models.filter((m) => !m.slain).map((m) => {
        const k = pickKey(v, m), o = ordOf(v, m);
        return btn((o >= 0 ? (o + 1) + "▸ " : "") + (ms.length > 1 ? v.name + " " : "") + E.modelLabel(v, m) + woundsText(v, m), () => togglePick(k), { cls: ((o >= 0 ? "on" : "") + hurtCls(v, m)).trim(), disabled: o < 0 && !E.canAppend(groups, P.order, groupOfKey(k)) });
      }))),
      el("div", { class: "btns" }, btn("Auto", () => finish(null), { title: "A legal order that favours the target" }),
        btn("◂ Attack", () => finish(P.order.length ? [...P.order, ...E.autoOrder(groups.filter((g) => !P.order.includes(g.id)))] : A.alloc?.auto === false ? A.alloc.order : null), { cls: "primary" }),
        btn("Cancel", () => { endPick(); openAttackCard(A); })));
  }
  if (picking.alloc) {
    const P = picking, { chunks, A } = P.alloc, ord = (k) => P.order.indexOf(k), ms = pickUnits();
    return bar.replaceChildren(
      el("div", { class: "head" }, el("b", {}, unitTitle(u)), el("span", { class: "muted" }, " · takes " + chunks.join(", ") + " damage · tap models in the order they take it (a wounded model goes first" + (ms.length > 1 ? (P.alloc.precision ? "; precision: characters may be picked" : "; the bodyguard before its characters") : "") + ")")),
      el("div", { class: "list" }, ms.flatMap((v) => v.models.map((m) => { const k = pickKey(v, m), o = ord(k); return btn((m.slain ? "☠ " : o >= 0 ? (o + 1) + "▸ " : "") + (ms.length > 1 ? v.name + " " : "") + E.modelLabel(v, m) + (m.slain ? " · slain" : woundsText(v, m)), () => togglePick(k), { cls: ((o >= 0 ? "on" : "") + hurtCls(v, m)).trim(), disabled: !!m.slain || !mayTake(v) }); }))),
      el("div", { class: "btns" }, btn("◂ Attack", () => { endPick(); openAttackCard(A); }, { title: "Back to the dice" }),
        btn("Apply" + (P.order.length ? "" : " (default order)"), applyAllocation, { cls: "primary" }), btn("Cancel", endPick)));
  }
  bar.replaceChildren(
    el("div", { class: "head" }, el("b", {}, u.name), el("span", { class: "muted" }, " · tap models to remove")),
    el("div", { class: "list" }, u.models.map((m) => btn(E.modelLabel(u, m) + woundsText(u, m), () => togglePick(m.mid), { cls: ((picking.mids.has(m.mid) ? "on" : "") + hurtCls(u, m)).trim() }))),
    el("div", { class: "btns" }, btn(n ? "Remove " + n : "Remove", () => {
      const v = pickUnit(); // the table may have been reloaded since the bar was drawn
      if (!v || !E.isOnTable(v)) return endPick();
      const mids = [...picking.mids].filter((id) => v.models.some((m) => m.mid === id));
      if (!mids.length) return pickBar();
      const labels = v.models.filter((m) => mids.includes(m.mid)).map((m) => E.modelLabel(v, m));
      snap(); act({ type: "remove_models", unit: v.id, model_ids: mids });
      endPick();
      commit("damage", v.name + ": removed " + labels.join(", "));
    }, { cls: "primary", disabled: !n }), btn("Cancel", endPick)));
}
document.head.append(el("style", {}, `#pickBar{position:absolute;left:50%;transform:translateX(-50%);bottom:44px;z-index:7;width:min(96%,520px);background:#152732f0;border:1px solid #ff8080;border-radius:12px;padding:6px 8px;color:#eaf1f6;font-size:12px}
#pickBar .list{display:flex;flex-wrap:wrap;gap:4px;max-height:30vh;overflow:auto;margin:4px 0}#pickBar .list button{font-size:12px;padding:4px 7px}#pickBar .list button.on{background:#7a2a2a;border-color:#ff8080}#pickBar .list button.hurt{border-color:#ff9f40;box-shadow:inset 3px 0 0 #ff9f40}
#pickBar .btns{display:flex;gap:6px;justify-content:flex-end}#pickBar.top{bottom:auto;top:8px}`));
// While choosing, a tap on the board marks the model under it (of that unit) instead of moving anything.
export function listenForPicks() {
  canvas().addEventListener("pointerdown", (e) => {
    const u = pickUnit(); if (!u || !e.isPrimary || replay() || !E.isOnTable(u)) return;
    const q = pt(e), p = [q.x, q.y];
    const near = pickUnits().filter(mayTake).flatMap((v) => E.modelPolygons(v).map((poly, k) => [E.pointPoly(p, poly), v, k])).sort((a, b) => a[0] - b[0])[0];
    if (!near || near[0] >= 0.3) return; // elsewhere: let the board pan
    e.stopImmediatePropagation(); e.preventDefault();
    const [, v, k] = near;
    if (!v.models[k].slain) togglePick(pickKey(v, v.models[k]));
  }, { capture: true });
}
// Drawn over the board: each model's number, and a red cross on the ones marked.
export function drawPick() {
  const u0 = pickUnit(); if (!u0 || replay() || !E.isOnTable(u0)) return;
  for (const u of pickUnits()) drawPickOf(u);
}
function drawPickOf(u) {
  const ctx = boardCtx();
  const Sx = 20, polys = E.modelPolygons(u), doomed = picking.modelPick ? new Set(modelOutcome().slain.map((x) => x.unit + ":" + x.mid)) : null;
  if (!mayTake(u)) return;
  u.models.forEach((m, i) => {
    const poly = polys[i], c = poly.reduce((a, q) => [a[0] + q[0] / poly.length, a[1] + q[1] / poly.length], [0, 0]);
    const r = Math.max(0.35, Math.min(...poly.map((q) => Math.hypot(q[0] - c[0], q[1] - c[1])))) * Sx;
    if (m.slain && choosingDamage()) { // an earlier casualty: a grey number, nothing to tap
      const fs = Math.max(13, r * 1.1);
      ctx.fillStyle = "#000b"; ctx.beginPath(); ctx.arc(c[0] * Sx, c[1] * Sx, fs * 0.72, 0, Math.PI * 2); ctx.fill();
      ctx.font = "bold " + fs + "px system-ui"; ctx.textAlign = "center"; ctx.textBaseline = "middle"; ctx.fillStyle = "#777";
      ctx.fillText(String(m.mid), c[0] * Sx, c[1] * Sx + 1); ctx.textAlign = "start"; ctx.textBaseline = "alphabetic";
      return;
    }
    const ord = picking.alloc || picking.modelPick ? picking.order.indexOf(pickKey(u, m)) : picking.orderPick ? picking.order.indexOf(groupOfKey(pickKey(u, m))) : -1;
    if (ord >= 0) { ctx.strokeStyle = "#ffd45c"; ctx.lineWidth = 3; ctx.beginPath(); ctx.arc(c[0] * Sx, c[1] * Sx, r + 3, 0, Math.PI * 2); ctx.stroke(); ctx.font = "bold 12px system-ui"; ctx.fillStyle = "#ffd45c"; ctx.fillText((ord + 1) + "▸", c[0] * Sx + r, c[1] * Sx - r); }
    if (picking.mids?.has(m.mid) || doomed?.has(pickKey(u, m))) { // marked to remove, or slain by the chosen allocation
      ctx.strokeStyle = "#ff4d4d"; ctx.lineWidth = 3;
      ctx.beginPath(); ctx.moveTo(c[0] * Sx - r, c[1] * Sx - r); ctx.lineTo(c[0] * Sx + r, c[1] * Sx + r); ctx.moveTo(c[0] * Sx + r, c[1] * Sx - r); ctx.lineTo(c[0] * Sx - r, c[1] * Sx + r); ctx.stroke();
    }
    // The model's number, large and on a dark disc so it reads at any zoom.
    const fs = Math.max(13, r * 1.1);
    ctx.fillStyle = "#000b"; ctx.beginPath(); ctx.arc(c[0] * Sx, c[1] * Sx, fs * 0.72, 0, Math.PI * 2); ctx.fill();
    ctx.font = "bold " + fs + "px system-ui"; ctx.textAlign = "center"; ctx.textBaseline = "middle"; ctx.fillStyle = "#fff";
    ctx.fillText(String(m.mid), c[0] * Sx, c[1] * Sx + 1); ctx.textAlign = "start"; ctx.textBaseline = "alphabetic";
  });
}
