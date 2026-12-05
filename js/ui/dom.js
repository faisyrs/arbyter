// DOM helpers shared by the HUD, the attack card and its pickers.

export const $ = (id) => document.getElementById(id);
export const el = (tag, attrs = {}, ...kids) => {
  const n = document.createElement(tag);
  for (const [k, v] of Object.entries(attrs)) {
    if (k === "class") n.className = v;
    else if (k.startsWith("on")) n.addEventListener(k.slice(2), v);
    else if (v === true) n.setAttribute(k, "");
    else if (v != null && v !== false) n.setAttribute(k, v);
  }
  for (const c of kids.flat()) if (c != null && c !== false) n.append(c instanceof Node ? c : document.createTextNode(String(c)));
  return n;
};
export const btn = (label, fn, opts = {}) => el("button", { onclick: fn, class: opts.cls || "", title: opts.title || "", disabled: opts.disabled || false }, label);
// The toast line; the HUD places it on the board.
export const toastEl = el("div", { id: "hudToast" });
let toastTimer;
/** Show `t` for `ms`; an `action` ({ label, run }) adds a button that runs it and hides the toast. */
export function toast(t, ms = 3500, action = null) {
  toastEl.textContent = t;
  if (action) toastEl.append(" ", el("button", { class: "toastAction", onclick: () => { toastEl.style.display = "none"; action.run(); } }, action.label));
  toastEl.style.display = "block"; clearTimeout(toastTimer); toastTimer = setTimeout(() => (toastEl.style.display = "none"), ms);
}

export function sheet(title, build) {
  document.querySelector("dialog.hud")?.close();
  const d = el("dialog", { class: "hud" });
  const body = el("div");
  d.append(el("div", { class: "dhead" }, el("h2", {}, title), el("button", { class: "dx", onclick: () => d.close(), title: "Close", "aria-label": "Close" }, "✕")), body);
  d.addEventListener("close", () => d.remove());
  document.body.append(d);
  const rebuild = () => { body.replaceChildren(); build(body, rebuild, d); };
  rebuild();
  d.showModal();
  return d;
}

/** A long press: holding the node for 500 ms calls onHold and swallows the click that follows; a press that moves or
    is released earlier is an ordinary tap. */
document.head.append(Object.assign(document.createElement("style"), { textContent: ".holdable{touch-action:manipulation}" }));
export function holdable(node, onHold, ms = 500) {
  let timer = null, held = false, x0 = 0, y0 = 0;
  const stop = () => { clearTimeout(timer); timer = null; };
  // No text selection, callout or context menu while pressing, or a phone cancels the press at about 500 ms.
  // touch-action comes from the .holdable rule, so a more specific rule (a draggable die's touch-action:none) still wins.
  Object.assign(node.style, { userSelect: "none", webkitUserSelect: "none", webkitTouchCallout: "none" });
  node.classList.add("holdable");
  node.addEventListener("pointerdown", (e) => { if (e.button) return; held = false; x0 = e.clientX; y0 = e.clientY; stop(); timer = setTimeout(() => { timer = null; held = true; onHold(e); }, ms); });
  node.addEventListener("pointermove", (e) => { if (timer && Math.hypot(e.clientX - x0, e.clientY - y0) > 10) stop(); });
  for (const t of ["pointerup", "pointercancel", "pointerleave"]) node.addEventListener(t, stop);
  node.addEventListener("contextmenu", (e) => e.preventDefault());
  node.addEventListener("click", (e) => { if (held) { held = false; e.stopImmediatePropagation(); e.preventDefault(); } }, true);
  return node;
}
