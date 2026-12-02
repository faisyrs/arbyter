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
export function toast(t, ms = 3500) { toastEl.textContent = t; toastEl.style.display = "block"; clearTimeout(toastTimer); toastTimer = setTimeout(() => (toastEl.style.display = "none"), ms); }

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
