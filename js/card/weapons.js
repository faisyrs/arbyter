// The attack card's first two tabs. Targets: every weapon of the attacking unit as a label, grouped, dragged from
// "No target" onto the targets it fires at. Shoot (Fight in melee): the same areas, each weapon combined per target,
// fired with one tap. Each attack opened from here returns here (attackBack), with the labels it fired ticked.
import * as E from "../engine.js";
import { el, btn, toast } from "../ui/dom.js";
import { units, gs, sheetFor, membersOf, groupOf, terrain, openShootCard, openFightCard, finishUnit, enterTargeting, openSheet } from "../ui/bridge.js";
import { newAttack, openAttackCard, refreshAttack, setAttackRolls } from "./card.js";

document.head.append(el("style", {}, `#attackCard .wt-zone{flex:1;min-height:0;overflow:auto;display:flex;flex-direction:column;gap:8px}
#attackCard .wa{border:1px dashed #9fb6c366;border-radius:10px;padding:6px;min-height:40px}#attackCard .wa.tgt{flex:1 0 auto;border-style:solid;border-color:#ffd45c88}#attackCard .wa.chr{margin:6px 0 0 14px;border-color:#ff9f6b88}
#attackCard .wa.over{background:#226c8955;border-color:#9fd3ff}#attackCard .wa-h{display:flex;align-items:center;gap:6px;font:700 12px system-ui;color:#8fb0c2;margin-bottom:4px}#attackCard .wa-h b{flex:1;color:#e8f1f6;font-size:14px}
#attackCard .wa.tgt>.wa-h b{color:#ffd45c}#attackCard .wls{display:flex;flex-wrap:wrap;gap:5px}
#attackCard .wl{touch-action:none;user-select:none;-webkit-user-select:none;cursor:grab;padding:4px 8px;border-radius:7px;background:#2b3d48;border:1px solid #9fd3ff55;font:600 13px system-ui;white-space:nowrap}
#attackCard .wl b{color:#ffd45c;margin-left:4px}#attackCard .wl.fire{cursor:pointer;border-color:#5cff8a;background:#1f3a2c}#attackCard .wl.off{opacity:.45;cursor:default}
#attackCard .wl.done.seen{cursor:pointer}#attackCard .ac-title .wpn,#attackCard .wa-h .tname{cursor:pointer;text-decoration:underline dotted #9fd3ff;text-underline-offset:4px}#attackCard .wl.warn{border-color:#ff9f40;background:#4a3418;color:#ffd9b0}#attackCard .wl.warn::after{content:" ⚠";color:#ff9f40}#attackCard .wl.done{background:#1f5a3a;border-color:#5cff8a;cursor:default;opacity:.8}
#attackCard .wt-foot{display:flex;gap:6px;align-items:center}#attackCard .wt-foot .ac-next{flex:1}#attackCard .wt-link{background:none;border:none;color:#9fd3ff;text-decoration:underline;font-size:12px;padding:0 4px}
.wl-fly{box-sizing:border-box;padding:4px 8px;border-radius:7px;background:#2b3d48;border:1px solid #9fd3ff55;color:#e8f1f6;font:600 13px system-ui;white-space:nowrap}.wl-fly b{color:#ffd45c;margin-left:4px}
.wghost{position:fixed;z-index:50;pointer-events:none;transform:translate(-50%,-120%);padding:4px 8px;border-radius:7px;background:#ffd45c;color:#111;font:700 13px system-ui;box-shadow:0 4px 14px #000a}`));

// Each unit's card for this phase (by unit and melee): reopening it keeps its placements, ticks and fired attacks.
const kept = new Map();
let keptTurn = null;
const keptFor = (u, melee) => { if (keptTurn !== turnKey()) { kept.clear(); keptTurn = turnKey(); } const W = kept.get(u.id + "|" + melee) || null; if (W) forgetUndone(W); return W; };
/** The game's Undo took an applied attack back (the log is behind where it stood): its weapons can fire again. */
function forgetUndone(W) {
  const seq = Number(gs().logSeq) || 0;
  for (const [id, A] of W.appliedBy) if (A.logSeq != null && seq < A.logSeq) { W.appliedBy.delete(id); W.done.delete(id); }
}
const turnKey = () => { const t = gs().turn || {}; return [t.round, t.active, t.phase].join("|"); };
const liveUnit = (u) => units().find((x) => x.id === u.id) || u;
const kindOf = (l) => l.unit.id + "|" + l.weapon;
// A target is its whole unit: every member on the table (a leader and its bodyguard).
const membersOn = (t) => membersOf(t).filter((v) => E.isOnTable(v));

/** Open the Weapons tab for a unit and its targets (melee: the enemies it is engaged with). The labels are worked out
    again on every open (the table may have changed); placements and ticks carry over for the same unit and phase. */
export function weaponsFor(attacker, targets, melee = false) {
  const labels = E.weaponLabels({ group: groupOf(attacker), targets, melee, ctx: terrain(), sheetOf: sheetFor, membersOf: membersOn });
  const W = keptFor(attacker, melee) || { attacker, melee, turn: turnKey(), placed: {}, precise: {}, done: new Set(), split: new Set(), rolled: {}, pending: new Map(), opened: new Set(), appliedBy: new Map() };
  const ids = new Set(targets.map((t) => String(t.id))), have = new Set(labels.map((l) => l.id));
  for (const id of Object.keys(W.placed)) if (!have.has(id) || (W.placed[id] != null && !ids.has(String(W.placed[id])))) { delete W.placed[id]; delete W.precise[id]; }
  Object.assign(W, { attacker, targets, labels, tab: "targets", profiles: new Map() });
  kept.set(attacker.id + "|" + melee, W);
  return weaponsTab(W);
}

/** Reopen a unit's card on the Shoot (Fight) tab, with its targets, placements and fired weapons, when it has fired
    something this phase; null otherwise (the caller picks targets instead). */
export function reopenWeapons(u, melee = false) {
  const W = keptFor(u, melee);
  if (!W || !W.done.size) return null;
  const box = weaponsFor(u, W.targets.map(liveUnit), melee);
  W.tab = "attack";
  W.draw();
  return box;
}

// The weapon's profile, as the label's unit carries it.
function profileOf(W, l) {
  const k = kindOf(l);
  if (!W.profiles.has(k)) W.profiles.set(k, E.equippedProfiles(sheetFor(l.unit), l.unit, W.melee ? "melee" : "ranged").find((w) => w.name === l.weapon) || null);
  return W.profiles.get(k);
}
const hasPrecision = (W, l) => !!E.weaponRules(profileOf(W, l) || {}, []).precision;
// Why each placed label breaks the rules, as far as the engine can tell: shown in orange, never refused.
const warningsOf = (W) => E.labelWarnings(W.labels, W.placed, W.precise, (l) => hasPrecision(W, l));
// A target's character models, each its own area, when one of the weapons can pick them out (Precision).
function characterAreas(W, t) {
  if (!W.labels.some((l) => hasPrecision(W, l))) return [];
  const ms = membersOf(t).filter((v) => E.isOnTable(v));
  return (E.allocationGroups(ms.length ? ms : [t], sheetFor) || []).filter((g) => g.character);
}
const placedOn = (W, l, tid) => W.placed[l.id] != null && String(W.placed[l.id]) === String(tid);
// What fires at a target: its labels not yet fired, grouped by the unit carrying the weapon, the weapon, and the
// character it picks out (Precision); each group is one attack.
function kindsOn(W, t) {
  const out = new Map();
  for (const l of W.labels) {
    if (W.done.has(l.id) || !placedOn(W, l, t.id)) continue;
    const key = kindOf(l) + "|" + (W.precise[l.id] || "");
    if (!out.has(key)) out.set(key, { key, unit: l.unit, weapon: l.weapon, precision: W.precise[l.id] || null, labels: [] });
    out.get(key).labels.push(l);
  }
  return [...out.values()];
}

/** Fire one kind at a target: the attack from the engine's count of its labels, opened on the card. Dice for the number of attacks are rolled once per label and logged; a label keeps its roll (wherever it is
    moved) until its attack is applied, and firing the same labels again reopens the attack not yet applied. */
function fire(W, t, kind) {
  const key = t.id + "|" + kind.key, ids = kind.labels.map((l) => l.id);
  const P = W.pending.get(key);
  if (P && P.fired.length === ids.length && ids.every((id) => P.fired.includes(id))) { refreshAttack(P); return openAttackCard(P); }
  const w = profileOf(W, kind.labels[0]);
  if (!w) return toast("No profile for " + kind.weapon + " on the datasheet.");
  const q = E.fireQuery(kind.labels, W.placed, t.id, kind.weapon);
  const A = newAttack(W.attacker, liveUnit(kind.unit), w, t, q, W.melee ? { melee: true } : {});
  A.from = W;
  A.fired = ids;
  A.pendingKey = key;
  if (kind.precision) A.alloc = { order: null, auto: true, precision: kind.precision };
  // The attack dice are rolled on the card's Attacks step; labels that kept a roll (an attack left pending, then fired
  // again) bring it back.
  if (A.setup.attacksExpr && kind.labels.every((l) => W.rolled[l.id])) setAttackRolls(A, kind.labels.map((l) => W.rolled[l.id]));
  else if (A.setup.attacksExpr && kind.labels.some((l) => W.rolled[l.id])) { // some kept a roll: only the others are rolled
    A.atkDice = kind.labels.map((l) => W.rolled[l.id]?.dice || null); A.atkTotals = kind.labels.map((l) => W.rolled[l.id]?.total ?? null);
  }
  W.pending.set(key, A);
  for (const id of ids) W.opened.add(id);
  return openAttackCard(A);
}

/** Back from an attack, to the Targets or the Shoot tab: an applied attack ticks the labels it fired; labels on a
    target with no model left go back to No target. */
export function backToWeapons(A, tab = "attack") {
  const W = A.from;
  W.profiles = new Map(); // a datasheet correction made during the attack reaches the next one
  W.tab = tab;
  // The attack dice as the card left them (an undone roll is gone), kept per weapon label.
  if (!A.applied) (A.fired || []).forEach((id, i) => { const d = A.atkDice?.[i]; if (d && !A.atkBack?.includes(i)) W.rolled[id] = { total: A.atkTotals[i], dice: d }; else delete W.rolled[id]; });
  if (A.applied) { for (const id of A.fired || []) { W.done.add(id); W.appliedBy.set(id, A); } if (W.pending.get(A.pendingKey) === A) W.pending.delete(A.pendingKey); }
  // Slain models are only marked until the activation ends: a member counts as gone once none of its models lives.
  const alive = (v) => ({ ...v, models: (v.models || []).filter((m) => !m.slain) });
  const before = { ...W.placed };
  W.placed = E.unplaceDestroyed(W.placed, W.labels, W.targets.map(liveUnit), (t) => membersOn(t).map(alive));
  // Labels back from a destroyed target: a roll whose attack was never opened is dropped; one that was opened is kept.
  for (const id of Object.keys(before)) if (before[id] != null && W.placed[id] == null && !W.opened.has(id)) delete W.rolled[id];
  for (const [k, P] of W.pending) if (P.fired.some((id) => W.placed[id] == null)) W.pending.delete(k);
  for (const id of Object.keys(W.precise)) if (W.placed[id] == null) delete W.precise[id];
  return weaponsTab(W);
}

export function weaponsTab(W) {
  document.querySelector("dialog.hud")?.close();
  document.getElementById("attackCard")?.remove();
  const box = el("div", { id: "attackCard" });
  document.getElementById("boardArea")?.append(box);
  const verb = W.melee ? "Fight" : "Shoot";
  const close = () => box.remove();
  const toTab = (tab) => { if (W.tab === tab) return; const before = labelRects(box); W.tab = tab; draw(); if (tab === "attack") combine(box, before); };
  const draw = () => {
    forgetUndone(W);
    W.targets = W.targets.map(liveUnit);
    const firing = W.tab === "attack";
    const order = new Map(); W.labels.forEach((l) => order.has(kindOf(l)) || order.set(kindOf(l), order.size));
    const sorted = [...W.labels].sort((a, b) => order.get(kindOf(a)) - order.get(kindOf(b)));
    // Targets: one label per group, or per weapon once a long press has split it. Shoot: a weapon's labels on a target
    // always combine, since they attack together.
    const warn = warningsOf(W);
    const groups = firing ? E.labelGroups(sorted, { placed: W.placed, precise: W.precise, done: W.done, split: new Set(), warn, apart: false })
      : E.labelGroups(sorted, { placed: W.placed, precise: W.precise, done: W.done, split: W.split, warn });
    const label = (g, t) => {
      const n = g.labels.length, a = String(g.attacks).replace(/D/g, "d"), rs = g.labels.map((l) => W.rolled[l.id]?.total);
      const sum = rs.every((r) => r != null) ? "=" + rs.reduce((x, r) => x + r, 0) : "";
      const who = g.single || n === 1 ? g.unit.name + " · model " + g.labels[0].mid : g.unit.name + " · " + n + " weapons";
      const tip = who + (g.done ? " · fired: tap to see the attack" : firing ? (t ? " · tap to " + verb.toLowerCase() : " · not firing") : g.single ? " · hold to regroup" : n > 1 ? " · hold to split" : "");
      const off = firing && !g.done && !t;
      const node = el("span", { class: "wl" + (g.done ? " done" : "") + (off ? " off" : "") + (firing && t && !g.done ? " fire" : "") + (g.warn && !g.done ? " warn" : ""), "data-id": g.labels[0].id, "data-ids": g.labels.map((l) => l.id).join(","), title: tip + (g.warn ? " · ⚠ invalid target: " + g.warn : "") },
        (g.done ? "✓ " : "") + g.weapon + (n > 1 ? " ×" + n : ""), el("b", {}, a + sum));
      if (g.done) { // a fired weapon: its attack, read-only, with its dice and results
        const done = W.appliedBy.get(g.labels[0].id);
        if (done) { node.classList.add("seen"); node.addEventListener("click", () => openAttackCard(done)); }
        return node;
      }
      if (!firing) node.addEventListener("pointerdown", (e) => dragLabel(W, e, g));
      else if (t) node.addEventListener("click", () => {
        const k = kindsOn(W, t).find((x) => x.unit.id === g.unit.id && x.weapon === g.weapon && (x.precision || null) === (g.precise || null));
        if (k) fire(W, t, k);
      });
      return node;
    };
    const area = (title, attrs, gs, t) => el("div", attrs, el("div", { class: "wa-h" }, title), el("div", { class: "wls" }, gs.map((g) => label(g, t))));
    const none = area(el("b", {}, "No target"), { class: "wa", "data-area": "none" }, groups.filter((g) => g.area == null), null);
    const tAreas = W.targets.map((t) => {
      const chars = characterAreas(W, t), gids = new Set(chars.map((g) => g.id));
      for (const l of W.labels) if (W.precise[l.id] && placedOn(W, l, t.id) && !gids.has(W.precise[l.id])) delete W.precise[l.id];
      const here = groups.filter((g) => g.area === String(t.id));
      const node = area(el("b", { class: "tname", role: "button", tabindex: "0", title: "The target's datasheet", onclick: () => openSheet(t, sheetFor(t)) }, t.name), { class: "wa tgt", "data-area": t.id }, here.filter((g) => !g.precise), t);
      for (const g of chars) node.append(area(el("b", {}, "🎯 " + g.label), { class: "wa chr", "data-area": t.id, "data-char": g.id, title: "Precision: attacks dropped here pick out this character" }, here.filter((x) => x.precise === g.id), t));
      return node;
    });
    const placed = W.labels.some((l) => !W.done.has(l.id) && W.targets.some((t) => placedOn(W, l, t.id)));
    const fired = W.done.size > 0;
    const head = el("div", { class: "ac-head" },
      el("div", { class: "ac-title" }, el("small", {}, W.melee ? "Fight" : "Shooting"), el("span", { class: "wpn", role: "button", tabindex: "0", title: "The unit's datasheet", onclick: () => openSheet(W.attacker, sheetFor(W.attacker)) }, W.attacker.name)),
      !W.melee ? el("button", { class: "wt-link", title: "Pick new targets on the board", onclick: () => { close(); enterTargeting(W.attacker); } }, "Retarget") : null,
      el("button", { class: "wt-link", title: "The unit's stratagems, abilities and detachment rules", onclick: () => (W.melee ? openFightCard : openShootCard)(W.attacker, { rulesOnly: true }) }, "Rules & stratagems"),
      el("button", { class: "ac-x", title: "Close", onclick: close }, "✕"));
    const strip = el("div", { class: "ac-steps" }, el("button", { class: firing ? "" : "cur", onclick: () => toTab("targets") }, "Targets"),
      el("button", { class: firing ? "cur" : "", onclick: () => toTab("attack") }, verb), ["Attacks", "Hit", "Wound", "Save", "Damage"].map((k) => el("button", { disabled: true }, k)));
    const zone = el("div", { class: "wt-zone" }, none, ...tAreas,
      !W.labels.length ? el("p", { class: "muted" }, "No " + (W.melee ? "melee" : "ranged") + " weapons (link a datasheet or import the army list).") : null,
      !W.targets.length ? el("p", { class: "muted" }, "No targets.") : null);
    const hint = el("span", { class: "muted", style: "font-size:12px" }, firing ? (placed ? "Tap a weapon to " + verb.toLowerCase() + " with it." : fired ? "Every placed weapon has fired." : "Put weapons on targets first.")
      : "Drag weapons onto targets; hold a group to split it, or a single weapon to regroup.");
    const foot = el("div", { class: "wt-foot" }, firing
      ? el("button", { class: "ac-next", disabled: placed || !fired, title: "Finish this unit", onclick: () => { close(); finishUnit(W.attacker, W.melee); } }, "Done ✓")
      : el("button", { class: "ac-next", disabled: !placed, onclick: () => toTab("attack") }, verb + " ▸"));
    box.replaceChildren(head, strip, zone, hint, foot);
  };
  W.draw = draw;
  draw();
  return box;
}

/* ---------- the labels sliding together when the Shoot tab combines them ---------- */
const labelRects = (box) => [...box.querySelectorAll(".wl[data-ids]")].map((n) => ({ ids: n.dataset.ids.split(","), r: n.getBoundingClientRect(), node: n.cloneNode(true) }));
/** Each old label whose weapons now belong to a bigger label slides into it and fades; the combined label fades in. */
function combine(box, before) {
  if (typeof matchMedia === "function" && matchMedia("(prefers-reduced-motion: reduce)").matches) return;
  for (const n of box.querySelectorAll(".wl[data-ids]")) {
    const ids = n.dataset.ids.split(","), from = before.filter((b) => b.ids.every((id) => ids.includes(id)) && b.ids.length < ids.length);
    if (!from.length || typeof n.animate !== "function") continue;
    const to = n.getBoundingClientRect();
    n.animate([{ opacity: 0 }, { opacity: 0, offset: 0.5 }, { opacity: 1 }], { duration: 340, easing: "ease-out" });
    for (const b of from) {
      const g = Object.assign(b.node, { className: b.node.className + " wl-fly" });
      Object.assign(g.style, { position: "fixed", left: b.r.left + "px", top: b.r.top + "px", width: b.r.width + "px", margin: 0, zIndex: 60, pointerEvents: "none" });
      document.body.append(g);
      g.animate([{ transform: "none", opacity: 1 }, { transform: "translate(" + (to.left - b.r.left) + "px," + (to.top - b.r.top) + "px)", opacity: 0.2 }], { duration: 320, easing: "ease-in-out" }); setTimeout(() => g.remove(), 360); // also when the page isn't drawing (a hidden tab)
    }
  }
}

/* ---------- dragging a group to another area; a long press splits it, or regroups a split weapon ---------- */
function dragLabel(W, e, g) {
  if (!e.isPrimary) return;
  e.preventDefault();
  const x0 = e.clientX, y0 = e.clientY;
  let moving = null, ghost = null, over = null;
  const areaAt = (ev) => document.elementFromPoint(ev.clientX, ev.clientY)?.closest("#attackCard [data-area]") || null;
  const end = () => { clearTimeout(timer); for (const [t, f] of handlers) window.removeEventListener(t, f); ghost?.remove(); over?.classList.remove("over"); };
  const timer = setTimeout(() => { end(); navigator.vibrate?.(25); toggleSplit(W, g); W.draw(); }, 450);
  const move = (ev) => {
    if (ev.pointerId !== e.pointerId) return;
    if (!moving && Math.hypot(ev.clientX - x0, ev.clientY - y0) < 6) return;
    clearTimeout(timer);
    if (!moving) {
      moving = g.labels;
      ghost = el("div", { class: "wghost" }, g.weapon + (moving.length > 1 ? " ×" + moving.length : ""));
      document.body.append(ghost);
    }
    ghost.style.left = ev.clientX + "px"; ghost.style.top = ev.clientY + "px";
    const a = areaAt(ev);
    if (a !== over) { over?.classList.remove("over"); a?.classList.add("over"); over = a; }
  };
  const up = (ev) => {
    if (ev.pointerId !== e.pointerId) return;
    end();
    if (moving && ev.type === "pointerup") drop(W, moving, areaAt(ev));
  };
  const handlers = [["pointermove", move], ["pointerup", up], ["pointercancel", up]];
  for (const [t, f] of handlers) window.addEventListener(t, f);
}

/** A long press on a group splits it into one label per weapon; on a single label, it regroups every single label of
    that weapon in the same area. */
function toggleSplit(W, g) {
  if (!g.single) { for (const l of g.labels) W.split.add(l.id); return; }
  const l0 = g.labels[0], area = (l) => [W.placed[l.id] ?? null, W.precise[l.id] || null].join("|");
  for (const l of W.labels) if (kindOf(l) === kindOf(l0) && area(l) === area(l0) && !W.done.has(l.id)) W.split.delete(l.id);
}

/** Drop labels on an area: every area takes them. A placement the engine thinks breaks the rules (out of reach, a
    character area without Precision, a second profile of the same weapon on one model) stands, since the rules data or
    the positions may be wrong; the labels turn orange and a toast says why. */
function drop(W, moving, a) {
  if (!a) return;
  const tid = a.dataset.area, gid = a.dataset.char || null, t = tid === "none" ? null : W.targets.find((x) => String(x.id) === tid);
  if (tid !== "none" && !t) return;
  for (const l of moving) {
    if (!t) { W.placed[l.id] = null; delete W.precise[l.id]; continue; }
    W.placed[l.id] = t.id;
    if (gid) W.precise[l.id] = gid; else delete W.precise[l.id];
  }
  const warn = warningsOf(W), bad = t ? moving.map((l) => warn[l.id]).filter(Boolean) : [];
  if (bad.length) {
    // Several warnings name the reason once ("out of range"), not each model's distance.
    const why = [...new Set(bad.length > 1 ? bad.map((r) => r.replace(/ \(.*\)$/, "")) : bad)].join("; ");
    toast(bad.length < moving.length ? bad.length + " of " + moving.length + " " + moving[0].weapon + ": invalid target: " + why : "Invalid target: " + why);
  }
  W.draw();
}
