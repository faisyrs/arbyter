// Rule pop-ups: any rule name or keyword as a link that opens its rule over the current dialog.
import * as E from "../engine.js";
import { el, btn, toast, sheet, holdable } from "../ui/dom.js";
import { rules, loadRules, gs, snap, act, commit, session, cloudRequest } from "../ui/bridge.js";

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

/* ---------- correcting a datasheet value ---------- */
// Whether the signed-in user may write datasheet corrections to the database; asked once per sign-in.
let editorFor = null, editorAnswer = false;
export async function isContentEditor() {
  const token = session()?.access_token || null;
  if (!token) return false;
  if (editorFor !== token) {
    editorFor = token; editorAnswer = false;
    try { editorAnswer = (await cloudRequest("/rest/v1/rpc/is_content_editor", { method: "POST", body: {} })) === true; } catch { editorAnswer = false; }
  }
  return editorAnswer;
}
/** The dialog that corrects one datasheet value for this game (and, for a content editor, in the database).
    part: "profiles" | "ranged" | "melee"; value: the value now shown;
    opts.sheetName: the datasheet's name to show; opts.onDone runs after a correction is saved or undone. */
export function openCorrection(sheetSlug, part, name, key, value, opts = {}) {
  const { onDone } = opts, sheetName = opts.sheetName || sheetSlug;
  const existing = (gs().datasheetFixes || []).find((f) => f.sheet === sheetSlug && f.part === part && f.name === name && f.key === key);
  sheet("Correct datasheet", (body, rebuild, d) => {
    const input = el("input", { type: "text", value: value ?? "", class: "big", "aria-label": "New value" });
    const db = el("input", { type: "checkbox" });
    const dbRow = el("label", { class: "muted", style: "display:none;align-items:center;gap:6px;margin-top:8px" }, db, "Update database (for everyone)");
    isContentEditor().then((ok) => { if (ok) dbRow.style.display = "flex"; });
    const finish = (text) => { d.close(); commit("save", text); onDone?.(); };
    const save = async () => {
      const v = input.value.trim().replace("\u2212", "-");
      if (!v) return toast("Type the new value.");
      snap(); act({ type: "datasheet_fix", sheet: sheetSlug, part, name, key, value: v });
      let note = sheetName + " " + name + ": " + key + " " + (value ?? "–") + " \u2192 " + v;
      if (db.checked) {
        try { await cloudRequest("/rest/v1/rpc/datasheet_correct", { method: "POST", body: { p_slug: sheetSlug, p_part: part, p_name: name, p_key: key, p_value: v } }); note += " (database updated)"; }
        catch (e) { toast("Corrected for this game; the database was not updated: " + e.message, 6000); }
      }
      finish(note);
    };
    const undo = () => { snap(); act({ type: "datasheet_fix", sheet: sheetSlug, part, name, key, value: null }); finish(sheetName + " " + name + ": " + key + " correction removed"); };
    input.addEventListener("keydown", (e) => { if (e.key === "Enter") save(); });
    body.append(el("p", {}, el("b", {}, sheetName), " \u00b7 ", name), el("p", { class: "muted" }, key + " is now " + (value ?? "\u2013") + (existing ? " (corrected for this game)" : "")),
      input, dbRow, el("div", { class: "btns", style: "margin-top:10px" }, btn("Save", save), btn("Cancel", () => d.close()), existing ? btn("Undo correction", undo) : null));
    setTimeout(() => input.focus(), 0);
  });
}

/* ---------- a weapon's definition ---------- */
const WEAPON_COLS = { ranged: [["range", "Range"], ["A", "A"], ["BS", "BS"], ["S", "S"], ["AP", "AP"], ["D", "D"]], melee: [["A", "A"], ["WS", "WS"], ["S", "S"], ["AP", "AP"], ["D", "D"]] };
/** The popup for one weapon: its profile as the datasheet gives it, and its keywords, each opening its rule. A long press
    on a value corrects it (openCorrection); opts.onDone runs after a correction is saved or undone. */
export function openWeapon(w, sheetData, opts = {}) {
  const part = (sheetData?.melee || []).some((x) => x.name === w.name) && !(sheetData?.ranged || []).some((x) => x.name === w.name) ? "melee" : (sheetData?.ranged || []).some((x) => x.name === w.name) ? "ranged" : (w.WS != null ? "melee" : "ranged");
  const cols = WEAPON_COLS[part], ctx = { sheet: sheetData };
  // After a correction the popup shows the corrected values: opts.fresh() gives the weapon and sheet as they are now.
  const done = () => { opts.onDone?.(); if (opts.fresh) { d.close(); openWeapon(...opts.fresh(), opts); } };
  const cell = (key) => {
    const v = w[key], td = el("td", {}, v == null || v === "" ? "–" : String(v));
    if (sheetData?.slug) holdable(td, () => openCorrection(sheetData.slug, part, w.name, key, v == null ? "" : String(v), { sheetName: sheetData.name, onDone: done }));
    return td;
  };
  const d = el("dialog", { class: "rulepop" });
  d.append(el("div", { class: "dhead" }, el("h2", {}, w.name), el("button", { class: "dx", onclick: () => d.close(), title: "Close", "aria-label": "Close" }, "\u2715")),
    el("div", { class: "kind" }, part === "melee" ? "Melee weapon" : "Ranged weapon"),
    el("table", {}, el("tr", {}, cols.map(([, h]) => el("th", {}, h))), el("tr", {}, cols.map(([k]) => cell(k)))),
    (w.kw || []).length ? el("p", {}, (w.kw || []).flatMap((k, i) => [i ? ", " : null, ruleLink(k, ctx)])) : el("p", { class: "muted" }, "No weapon keywords."),
    el("p", { class: "muted", style: "font-size:11px" }, "Hold a value to correct the datasheet."));
  d.addEventListener("close", () => d.remove());
  document.body.append(d); d.showModal();
}
