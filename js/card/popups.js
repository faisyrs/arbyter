// Rule pop-ups: any rule name or keyword as a link that opens its rule over the current dialog.
import * as E from "../engine.js";
import { el } from "../ui/dom.js";
import { rules, loadRules } from "../ui/bridge.js";

/* Every dialog closes with the ✕ at its top right (it stays in view while the dialog scrolls). */
document.head.append(el("style", {}, `dialog.hud .dhead,dialog.rulepop .dhead{position:sticky;top:-12px;margin:-12px -12px 6px;padding:10px 12px 6px;background:#1b2a35;display:flex;align-items:flex-start;gap:8px;z-index:3}
dialog.hud .dhead h2,dialog.rulepop .dhead h2{flex:1;margin:0}.dx{background:none;border:none;color:#cfe3ee;font-size:20px;line-height:1;padding:2px 6px;cursor:pointer;min-width:36px;min-height:32px}.dx:hover{color:#fff}
.rulelink{text-decoration:underline dotted #9fd3ff;text-underline-offset:3px;cursor:pointer}.rulelink:hover{color:#9fd3ff}
dialog.rulepop{width:min(92vw,440px);max-height:70dvh;overflow:auto;background:#1b2a35;color:#eef5f8;border:1px solid #9fd3ff;border-radius:12px;padding:12px}dialog.rulepop .kind{color:#9fb6c3;font-size:12px;text-transform:uppercase;letter-spacing:.05em}`));
/* Any keyword or ability name can be a link (ruleLink) that pops up its rule (E.findRule) over the current dialog:
   a short paraphrase and a link to the full wording; a plain keyword lists the rules that mention it. */
/** Rule text with its rule names and keywords as links (E.ruleTokens); ctx.self, the rule being shown, isn't linked. */
export function ruleText(text, ctx = {}) {
  if (!rules()) { loadRules(); return [String(text ?? "")]; }
  return E.ruleTokens(text, rules(), { self: ctx.self }).map((t) => (t.link ? el("span", { class: "rulelink", role: "button", tabindex: "0", onclick: (e) => { e.stopPropagation(); openRule(t.link, ctx); } }, t.text) : t.text));
}
export function ruleLink(name, ctx = {}) { return el("span", { class: "rulelink", role: "button", tabindex: "0", onclick: (e) => { e.stopPropagation(); openRule(name, ctx); } }, name); }
export async function openRule(name, ctx = {}) {
  const lib = await loadRules();
  const r = E.findRule(lib, name, ctx);
  const d = el("dialog", { class: "rulepop" });
  const KIND = { core: "Core ability", weapon: "Weapon ability", army: "Army rule", detachment: "Detachment rule", datasheet: "Datasheet ability", faction: "Faction ability", keyword: "Keyword" };
  d.append(...[el("div", { class: "dhead" }, el("h2", {}, r.name), el("button", { class: "dx", onclick: () => d.close(), title: "Close", "aria-label": "Close" }, "✕")),
    el("div", { class: "kind" }, (KIND[r.kind] || r.kind) + (r.detachment ? " · " + r.detachment : "")),
    r.summary ? el("p", {}, ruleText(r.summary, { ...ctx, self: r.name })) : el("p", { class: "muted" }, r.kind === "keyword" ? "A keyword: it has no rule of its own, but other rules depend on it." : "No rule text on record for this yet."),
    r.mentions?.length ? el("div", {}, el("div", { class: "muted" }, "Rules that mention it:"), el("div", { class: "btns" }, r.mentions.map((m) => ruleLink(m, ctx)))) : null,
    r.source ? el("p", {}, el("a", { href: r.source, target: "_blank", rel: "noopener", style: "color:#9fd3ff" }, "Full wording ↗")) : null,
    el("p", { class: "muted", style: "font-size:11px" }, "Short paraphrase for quick reference; the full rule decides.")].filter(Boolean));
  d.addEventListener("close", () => d.remove());
  document.body.append(d); d.showModal();
}
