// Phase-aware single-screen HUD for the Grim Dark Battles table.
// Loaded as a module after the main script; it uses the main script's globals
// (units, selected, render, snap, unit, loadedMetadata, cloud* helpers) and the shared engine.
import * as E from "./engine.js";

const $ = (id) => document.getElementById(id);
const el = (tag, attrs = {}, ...kids) => {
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
const SIDE_SHORT = { p1: "P1", p2: "P2" }, SIDE_NAME = { p1: "Player 1", p2: "Player 2" }; // refreshed from the game (imported lists / names set in Deployment)
window.SIDE_NAME = SIDE_NAME;
const SIDE_COLOR = { p1: "#c8553f", p2: "#2a9d76" };
const d6 = () => 1 + Math.floor(Math.random() * 6);

/* ---------- state access ---------- */
function gs() {
  loadedMetadata.board ??= { width: 44, height: 60 };
  loadedMetadata.units = units; // live reference; cloudState() overrides with a clone
  const st = E.upgradeState(loadedMetadata);
  for (const x of E.SIDES) { SIDE_NAME[x] = E.sideName(st, x); SIDE_SHORT[x] = E.sideShort(st, x); }
  return st;
}
const selUnit = () => (typeof unit === "function" ? unit() : null);

/* ---------- actions: every change to the game goes through the engine ----------
   act() applies one action (E.apply) and adopts the new state in place: the units array and loadedMetadata keep their
   identity, so the rest of the app reads the result as before. Unit objects are replaced; look units up again after. */
const world = () => ({ map: activeCatalogMap ? { ...activeCatalogMap.map, features: features() } : null, terrain: terrain() });
function act(action) {
  const r = E.apply(gs(), action, world(), { allow_overrun: true });
  const { units: next, ...rest } = r.state;
  units.splice(0, units.length, ...next);
  for (const k of Object.keys(loadedMetadata)) delete loadedMetadata[k];
  Object.assign(loadedMetadata, rest);
  return r;
}
const unitById = (id) => units.find((v) => v.id === id);
/** A gesture finished on the board (a drag, a rotation, a placement) is recorded as the action it amounts to, so the
    saved revision's journal lists it; the board already shows its result. */
// A whole-unit drag is one move (the other members of the unit follow it); a single model or a turn moves alone.
function recordGesture(id, type = "move", extra = {}) {
  const u = unitById(id);
  if (!u || replay) return;
  E.recordAction(loadedMetadata, { type, unit: u.id, x: u.x, y: u.y, rotation: u.angle ?? 0, models: (u.models || []).map((m) => ({ x: m.x, y: m.y })), ...(extra.alone ? { alone: true } : {}) });
}
window.recordGesture = recordGesture;
window.recordAction = (action) => { if (!replay) E.recordAction(loadedMetadata, action); };
const features = () => (activeCatalogMap?.features || []);
const objectives = () => E.objectivesFromFeatures(features());
const terrain = () => E.terrainContext(features(), gs().obstacles);
const online = () => !!(cloudSession && cloudGameId && cloudRevision !== null);

/* ---------- styles ---------- */
document.head.append(el("style", {}, `
#hudTurn,#hudScore{font:600 12px system-ui;padding:5px 8px;border-radius:6px;border:1px solid #5d7786;background:#263b49;color:#eef5f8;white-space:nowrap}
#hudTurn .ph{color:#ffe080}#hudScore b{font-size:13px}#hudScore .cp{color:#9fb6c3;font-weight:400}
@media(max-width:640px){#hudTurn,#hudScore{padding:4px 5px;font-size:11px}#unitCard{max-width:72vw}#unitCard .pip{min-width:17px;height:17px;font-size:10px}}
#hudScore{position:absolute;left:8px;top:40px;z-index:3;background:#14242de0}
#hudArmy{position:absolute;left:162px;top:72px;z-index:3;background:#2a4150;font:600 12px system-ui;padding:5px 8px;border-radius:6px;border:1px solid #5d7786;color:#fff}
#hudObj{position:absolute;left:72px;top:72px;z-index:3;background:#226c89;font:600 12px system-ui;padding:5px 8px;border-radius:6px;border:1px solid #5d7786;color:#fff}
#hudLayers{position:absolute;left:8px;top:72px;z-index:3;background:#14242de0;font:600 12px system-ui;padding:5px 8px;border-radius:6px;border:1px solid #5d7786;color:#eef5f8}
#phaseBar{flex:0 0 auto;display:flex;gap:4px;align-items:center;padding:4px 6px;background:#16242e;border-top:1px solid #344956;overflow-x:auto;z-index:6}
#phaseBar button{flex:0 0 auto;padding:7px 9px;font-size:12.5px;white-space:nowrap}
#phaseBar .nav{margin-left:auto;display:flex;gap:4px;position:sticky;right:0;background:#16242e;box-shadow:-8px 0 10px #16242e}#phaseBar .next{background:#226c89;font-weight:700}#phaseBar .prev{padding:0 9px}
#phaseBar .tag{font:700 11px system-ui;color:#9fb6c3;padding:0 4px;white-space:nowrap}
#unitCard{position:absolute;right:8px;top:8px;z-index:4;max-width:min(300px,62vw);background:#14242df0;border:1px solid #4e6878;border-radius:10px;padding:7px 9px;font-size:12px;box-shadow:0 6px 18px #0008}
#unitCard h3{margin:0;font-size:13px;display:flex;gap:6px;align-items:center}
#unitCard .row{display:flex;flex-wrap:wrap;gap:4px;margin-top:5px;align-items:center}
#unitCard button{padding:4px 7px;font-size:12px}
#unitCard .pip{display:inline-flex;align-items:center;justify-content:center;min-width:20px;height:20px;border-radius:10px;background:#3a4d59;font:700 11px system-ui;cursor:pointer;border:1px solid #6f8794}
#unitCard .stratBtn{padding:1px 6px;margin-left:4px;font-size:12px}
#ruleTips{position:absolute;left:50%;transform:translateX(-50%);top:8px;z-index:8;max-width:min(96%,640px);background:#152732f2;border:1px solid #ffe080;border-radius:12px;padding:5px 8px;font-size:12px;box-shadow:0 6px 20px #0008}
#ruleTips .tipHead{display:flex;align-items:center;gap:6px;color:#ffe080;font-weight:700}#ruleTips .tipHead span{flex:1}#ruleTips .tipHead button{padding:0 7px}
#ruleTips .tipChips{display:flex;flex-wrap:wrap;gap:4px;margin-top:4px}
#ruleTips .tip{padding:3px 8px;border-radius:12px;font-size:12px;border:1px solid #668397;background:#22343f;color:#eaf1f6}
#ruleTips .tip.stratagem{border-color:#4a8fe0}#ruleTips .tip.army,#ruleTips .tip.detachment{border-color:#c56cf0}#ruleTips .tip.weapon{border-color:#9fb6c3;color:#cfe0ea}
#ruleTips .tip.on{background:#ffe080;color:#10202a;border-color:#ffe080}#ruleTips .tip small{opacity:.7}
#ruleTips .tipDetail{margin-top:5px;line-height:1.35}#ruleTips .tipDetail:empty{display:none}
#targetBar button{white-space:nowrap;padding:5px 8px}#targetBar span{flex:1;min-width:0}
#targetBar .warn{color:#ffd45c;font-size:12px}#targetBar{position:absolute;left:50%;transform:translateX(-50%);bottom:44px;z-index:7;display:flex;gap:6px;align-items:center;background:#152732f0;border:1px solid #ff8080;border-radius:12px;padding:6px 10px;font-size:13px;font-weight:600;max-width:94%}
dialog.hud .strat.off{opacity:.55}dialog.hud .strat{border-left:4px solid;border-radius:6px;background:#22343f;padding:5px 7px;margin:4px 0;font-size:12px}
dialog.hud .strat.yours{border-color:#3fbf5f}dialog.hud .strat.opponents{border-color:#e0524a}dialog.hud .strat.either{border-color:#4a8fe0}
dialog.hud .btns button.on{background:#226c89;border-color:#9fd3ff}
dialog.hud .strat.now{box-shadow:0 0 0 1px #ffe080}dialog.hud .strat b{font-size:12.5px}
dialog.hud .strat .meta{float:right;color:#9fb6c3}dialog.hud .legend span{margin-right:10px;font-size:12px}
dialog.hud .tagchip{padding:1px 6px;border-radius:9px;font-size:11px;background:#2a4150;margin-left:4px}
#unitCard .pip.hurt{background:#8f3b2f}#unitCard .chip{background:#2a4150;border-radius:9px;padding:2px 7px;cursor:pointer}
#unitCard .stats{color:#c8d7e0;font-size:11px}#unitCard.min .body{display:none}
#hudToast{position:absolute;left:50%;bottom:8px;transform:translateX(-50%);z-index:9;background:#0d1a22f0;border:1px solid #557080;border-radius:8px;padding:7px 11px;font-size:13px;max-width:92%;display:none}
dialog.hud{width:min(94vw,560px);max-height:84dvh;overflow:auto;background:#1b2a35;color:#eef5f8;border:1px solid #668397;border-radius:12px;padding:12px}
dialog.hud h2{margin:0 0 8px;font-size:16px}dialog.hud h3{margin:10px 0 5px;font-size:13px;color:#ffe080}
dialog.hud .grid{display:grid;grid-template-columns:auto 1fr auto;gap:5px;align-items:center}
dialog.hud .btns{display:flex;flex-wrap:wrap;gap:5px}dialog.hud table{border-collapse:collapse;font-size:12px;width:100%}
dialog.hud td,dialog.hud th{border-bottom:1px solid #33495a;padding:3px 4px;text-align:left}
dialog.hud .muted{color:#9fb6c3;font-size:12px}
dialog.hud.full{width:min(100vw,760px);max-width:100vw;max-height:100dvh;height:min(100dvh,980px)}
@media(max-width:700px){dialog.hud.full{width:100vw;height:100dvh;margin:0;border-radius:0;border:0;padding:10px}}
dialog.hud .tabs{display:flex;gap:4px;flex-wrap:wrap;align-items:center;position:sticky;top:-12px;background:#1b2a35;padding:6px 0;z-index:2}
dialog.hud .tabs button.on{background:#226c89;border-color:#9fd3ff}dialog.hud .tabs button.now,dialog.hud .btns button.now{box-shadow:inset 0 -3px #ffe080}
dialog.hud h3 .tot,dialog.hud .grp .tot{float:right}
dialog.hud .card{background:#223442;border:1px solid #36505f;border-radius:8px;padding:6px 8px;margin:6px 0}dialog.hud .card.done{opacity:.55}
dialog.hud .cardh{display:flex;gap:6px;align-items:center;margin-bottom:4px}
dialog.hud .cond{display:flex;align-items:center;gap:8px;padding:7px 2px;border-top:1px solid #2e4452;font-size:13px}
dialog.hud .cond.got{background:#1e4a3a55}dialog.hud .cond .vp{min-width:44px;font-weight:700;color:#ffe080;font-size:12px}
dialog.hud .cond .txt{flex:1}dialog.hud .cond .when{font-size:11px;color:#9fb6c3;margin-top:2px}dialog.hud .cond .when.now{color:#ffe080;font-weight:700}dialog.hud .cond.nowc{box-shadow:inset 3px 0 #ffe080}dialog.hud .cond input[type=checkbox]{width:24px;height:24px}
dialog.hud .ctr{display:inline-flex;gap:6px;align-items:center}dialog.hud .ctr button{min-width:34px;padding:6px}dialog.hud .ctr b{min-width:18px;text-align:center}
dialog.hud .totals{position:sticky;bottom:-12px;background:#16242e;padding:8px;margin-top:10px;border-top:1px solid #36505f;font-size:13px}
dialog.hud .sumcard{background:#f2f2f2;color:#111;border-radius:10px;overflow:hidden;margin:10px 0}
dialog.hud .sumh{display:flex;justify-content:space-between;align-items:center;padding:10px 12px;border-left:6px solid;font-size:16px;background:#fff;color:#111}
dialog.hud .vpb{color:#fff;border-radius:6px;padding:3px 8px;font-weight:700}
dialog.hud table.sum{width:100%;border-collapse:collapse;font-size:13px}
dialog.hud table.sum td,dialog.hud table.sum th{border:0;padding:6px 4px;text-align:center;color:#111}
dialog.hud table.sum td.lbl{text-align:right;padding-right:8px;white-space:nowrap}
dialog.hud table.sum .alt{background:#d7e2ea}dialog.hud table.sum .now{outline:2px solid #e0a800;outline-offset:-2px}
dialog.hud table.sum tr.grp td{background:#c9c9c9;font-weight:800;text-align:left;padding:8px 10px;letter-spacing:.03em}
dialog.hud table.sum td.r,dialog.hud table.sum th.r{cursor:pointer;width:13%}
#chatLog{max-height:45dvh;overflow:auto;font-size:13px;display:flex;flex-direction:column;gap:4px}
#chatLog .ai{color:#ffd9a0}#chatBadge{background:#c8553f;border-radius:8px;padding:0 5px;margin-left:3px;font-size:11px}
dialog.hud button.fire{background:#7a2a20;border-color:#e0524a;color:#fff;font-weight:700;padding:2px 8px}
dialog.hud .games section{border:1px solid #33505f;border-radius:10px;padding:8px 10px;margin:8px 0;background:#16242d}
dialog.hud .games h3{margin:0 0 6px;font-size:13px;color:#9fd3ff;text-transform:uppercase;letter-spacing:.04em}
dialog.hud .games input[type=text],dialog.hud .games input[type=email],dialog.hud .games select{flex:1;min-width:140px}
dialog.hud .games .row{display:flex;align-items:center;gap:6px;padding:5px 0;border-top:1px solid #26404d}dialog.hud .games .row:first-of-type{border-top:0}
dialog.hud .games .row .nm{flex:1;min-width:0}dialog.hud .games .row .nm b{display:block;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
dialog.hud .games .row.cur{background:#1f3a2a;border-radius:6px;padding:5px}dialog.hud .games .msg{color:#ffe080;font-size:12px;min-height:16px}
dialog.hud .games label.opt{display:flex;gap:6px;align-items:center;font-size:12.5px;margin:3px 0}
dialog.hud .atk{border:1px solid #33505f;border-radius:10px;padding:6px 8px;margin:6px 0;background:#16242d}
dialog.hud .atk.done{border-color:#3fbf5f55}dialog.hud .atk.off{opacity:.45}
dialog.hud .atk h4{margin:0 0 4px;font-size:13px;display:flex;align-items:center;gap:6px;flex-wrap:wrap}dialog.hud .atk h4 .out{margin-left:auto;color:#5cff8a}
dialog.hud .atk input[type=number]{width:54px}dialog.hud .atk .muted{font-size:11px}
dialog.hud .dice{display:flex;flex-wrap:wrap;gap:4px;min-height:30px;margin:4px 0;position:relative}
dialog.hud .die{width:26px;height:26px;border-radius:6px;background:#eef5f8;color:#10202a;font-weight:800;display:grid;place-items:center;cursor:pointer;position:relative;transition:opacity .5s,transform .3s;user-select:none}
dialog.hud .die.crit{background:#ffe080}dialog.hud .die.fail{opacity:.28;transform:scale(.85)}
dialog.hud .die.fail::before{content:"✕";position:absolute;left:-7px;top:-6px;color:#e0524a;font-size:13px;font-weight:900}
dialog.hud .die.edited{outline:2px dashed #4a8fe0}
dialog.hud .die.roll{animation:dieRoll .65s cubic-bezier(.2,.7,.3,1) both}
@keyframes dieRoll{0%{transform:translateX(-260px) rotate(-540deg) scale(.6);opacity:0}70%{opacity:1}100%{transform:none}}
`));

/* ---------- DOM ---------- */
const header = document.querySelector("header");
const turnBtn = el("button", { id: "hudTurn", title: "Turn and phase" });
const scoreBtn = el("button", { id: "hudScore", title: "Victory points and CP" });

turnBtn.onclick = () => openLog();
scoreBtn.onclick = () => openSummary();
const phaseBar = el("div", { id: "phaseBar", role: "toolbar", "aria-label": "Phase actions" });
$("bottom-bar").before(phaseBar);
const card = el("div", { id: "unitCard" });
const toastEl = el("div", { id: "hudToast" });
const layersBtn = el("button", { id: "hudLayers", title: "Map layers" }, "Layers");
const objBtn = el("button", { id: "hudObj", title: "Score objectives" }, "Objectives");
objBtn.onclick = () => openObjectives();
const armyBtn = el("button", { id: "hudArmy", title: "Army lists: import the official app export" }, "Army");
armyBtn.onclick = () => openArmy();
$("boardArea").append(card, toastEl, scoreBtn, layersBtn, objBtn, armyBtn);
layersBtn.onclick = () => openLayers();
// 👁 turns the line-of-sight shading for the selected unit on and off (the "sight" layer).
const sightBtn = el("button", { id: "hudSight", title: "Line of sight for the selected unit (on/off)", "aria-label": "Line of sight" }, "👁");
document.head.append(el("style", {}, "#hudSight{position:absolute;left:8px;top:104px;z-index:3;font:600 14px system-ui;padding:3px 8px;border-radius:6px;border:1px solid #5d7786;background:#14242de0;color:#eef5f8;opacity:.6}#hudSight.on{opacity:1;background:#226c89;border-color:#9fd3ff}"));
$("boardArea").append(sightBtn);
const syncSight = () => sightBtn.classList.toggle("on", show("sight"));
sightBtn.onclick = () => { setLayer("sight", !show("sight")); syncSight(); if (show("sight") && !selUnit()) toast("Select a unit to see what it can see."); };
let toastTimer;
function toast(t, ms = 3500) { toastEl.textContent = t; toastEl.style.display = "block"; clearTimeout(toastTimer); toastTimer = setTimeout(() => (toastEl.style.display = "none"), ms); }

function sheet(title, build) {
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

/* Every dialog closes with the ✕ at its top right (it stays in view while the dialog scrolls). */
document.head.append(el("style", {}, `dialog.hud .dhead,dialog.rulepop .dhead{position:sticky;top:-12px;margin:-12px -12px 6px;padding:10px 12px 6px;background:#1b2a35;display:flex;align-items:flex-start;gap:8px;z-index:3}
dialog.hud .dhead h2,dialog.rulepop .dhead h2{flex:1;margin:0}.dx{background:none;border:none;color:#cfe3ee;font-size:20px;line-height:1;padding:2px 6px;cursor:pointer;min-width:36px;min-height:32px}.dx:hover{color:#fff}
.rulelink{text-decoration:underline dotted #9fd3ff;text-underline-offset:3px;cursor:pointer}.rulelink:hover{color:#9fd3ff}
dialog.rulepop{width:min(92vw,440px);max-height:70dvh;overflow:auto;background:#1b2a35;color:#eef5f8;border:1px solid #9fd3ff;border-radius:12px;padding:12px}dialog.rulepop .kind{color:#9fb6c3;font-size:12px;text-transform:uppercase;letter-spacing:.05em}`));
/* Any keyword or ability name can be a link (ruleLink) that pops up its rule (E.findRule) over the current dialog:
   a short paraphrase and a link to the full wording; a plain keyword lists the rules that mention it. */
/** Rule text with its rule names and keywords as links (E.ruleTokens); ctx.self, the rule being shown, isn't linked. */
function ruleText(text, ctx = {}) {
  if (!rules) { loadRules(); return [String(text ?? "")]; }
  return E.ruleTokens(text, rules, { self: ctx.self }).map((t) => (t.link ? el("span", { class: "rulelink", role: "button", tabindex: "0", onclick: (e) => { e.stopPropagation(); openRule(t.link, ctx); } }, t.text) : t.text));
}
function ruleLink(name, ctx = {}) { return el("span", { class: "rulelink", role: "button", tabindex: "0", onclick: (e) => { e.stopPropagation(); openRule(name, ctx); } }, name); }
async function openRule(name, ctx = {}) {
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

/* ---------- persistence ---------- */
let saving = false;
/* Every save logs what changed since the last saved state (moves, placements): see E.recordSave. index.html's Save
   buttons call it too. Undo and redo don't: they write a stored state back untouched. */
window.beforeSave = () => { let prior = null; try { prior = proposalBaseline ? JSON.parse(proposalBaseline) : null; } catch { prior = null; } E.recordSave(prior, gs()); };
async function commit(action = "turn", why = "") {
  if (replay) { toast("Close the replay to change the game."); return; }
  render();
  if (!online()) { loadedMetadata.journal = []; toast((why ? why + " · " : "") + "Local only (sign in and load a cloud game to sync)."); return; }
  if (saving) return;
  saving = true;
  const before = history.length; // snapshots taken while this save is in flight (a drag that just started) survive it
  try {
    window.beforeSave();
    const state = cloudState(), journalled = (state.journal || []).length;
    const rev = await cloudRequest("/rest/v1/rpc/tabletop_commit", { method: "POST", body: { p_game: cloudGameId, p_expected_revision: cloudRevision, p_state: state, p_action: action } });
    cloudRevision = Number(rev);
    savedRedo = { at: cloudRevision, n: 0 }; // a new save ends the chance to redo
    // The next save records only the actions taken after this one (including any taken while this save was in flight);
    // the baseline is the saved state without its journal, which is each revision's own record.
    loadedMetadata.journal = (loadedMetadata.journal || []).slice(journalled);
    proposalBaseline = JSON.stringify({ ...state, journal: [] });
    clearLocalHistory(before); // a save point: local undo never reaches back past it
    $("cloudGameId").textContent = "Game: " + cloudGameId + " · revision " + cloudRevision;
    if (why) toast(why + " · saved r" + cloudRevision);
  } catch (e) {
    if (/Revision conflict/.test(e.message)) {
      toast("The game changed elsewhere. Reloading the latest version; redo your last action.", 6000);
      await reloadLatest();
    } else toast("Save failed: " + e.message, 6000);
  } finally { saving = false; }
}
async function reloadLatest() {
  const g = await cloudRequest("/rest/v1/tabletop_games?id=eq." + encodeURIComponent(cloudGameId) + "&select=revision,state");
  await cloudLoadState(g[0].state);
  cloudRevision = Number(g[0].revision);
  proposalBaseline = JSON.stringify(cloudState());
  $("cloudGameId").textContent = "Game: " + cloudGameId + " · revision " + cloudRevision;
}

/* ---------- undo ----------
   Undo first undoes unsaved local edits (index.html's whole-state snapshots, cleared at every save). With none left,
   it goes back one saved revision by saving that revision's prior state again (action "undo"), so the undo itself is
   saved and survives a reload. Redo mirrors it. E.savedHistory decides which revision each one applies to. */
let undoing = false;
// How many saved revisions Redo could re-apply, as of revision `at`. Worked out again whenever the revision changes.
let savedRedo = { at: null, n: 0 }, redoFetch = null;
const eventRows = async (gid, select = "revision,action") => {
  const rows = []; // the whole event list, a page at a time (PostgREST returns at most 1000 rows per request)
  for (let page; (page = await cloudRequest("/rest/v1/tabletop_events?game_id=eq." + gid + "&revision=gt." + (rows.at(-1)?.revision ?? 0) + "&select=" + select + "&order=revision.asc&limit=1000")).length;) { rows.push(...page); if (page.length < 1000) break; }
  return rows;
};
// Redo is greyed out unless it would do something: a local redo, or a saved redo with no unsaved edits on the table.
function syncRedo() {
  const b = $("redo"), top = $("topRedo"); if (!b) return;
  const rev = cloudRevision;
  if (online() && rev != null && savedRedo.at !== rev && !redoFetch && !undoing) {
    redoFetch = eventRows(encodeURIComponent(cloudGameId))
      .then((rows) => { if (cloudRevision === rev) savedRedo = { at: rev, n: E.savedHistory(rows).redoable.length }; })
      .catch(() => {}).finally(() => { redoFetch = null; syncRedo(); });
  }
  const saved = online() && savedRedo.at === cloudRevision && savedRedo.n > 0 && !(history.length && history[0] !== stateNow());
  b.disabled = !(future.length || saved);
  if (top) top.disabled = b.disabled;
}
const changeText = (c) => c.text || ({
  moved: () => c.unit + " moved " + c.distance + "″", models: () => c.unit + " models " + c.from + "→" + c.to,
  wounds: () => c.unit + " wounds " + c.from + "→" + c.to, location: () => c.unit + " " + c.from + "→" + c.to,
  score: () => SIDE_SHORT[c.side] + " " + c.kind + " " + c.from + "→" + c.to, effects: () => c.unit + " effects changed", added: () => c.unit + " added",
}[c.type]?.() ?? c.type);
async function savedStep(kind) {
  if (!online()) return toast(kind === "undo" ? "Nothing to undo." : "Nothing to redo.");
  undoing = true;
  const base = cloudRevision, gid = encodeURIComponent(cloudGameId);
  try {
    if (JSON.stringify(cloudState()) !== proposalBaseline && !confirm((kind === "undo" ? "Undo" : "Redo") + " the last save? Unsaved changes on the table will be lost.")) return;
    const rows = await eventRows(gid);
    const t = E.savedStepTarget(rows, kind, base);
    if (t.error === "nothing") return toast(kind === "undo" ? "Nothing earlier to undo." : "Nothing to redo.");
    if (t.error === "stale" || cloudRevision !== base) { toast("The game just changed. Showing the latest version; try again.", 6000); return await reloadLatest(); }
    const [row] = await cloudRequest("/rest/v1/tabletop_events?game_id=eq." + gid + "&revision=eq." + t.revision + "&select=action,prior_state,next_state");
    if (!row) return toast("That revision is missing; nothing changed.");
    const state = kind === "undo" ? row.prior_state : row.next_state;
    const what = row.action.replace(/_/g, " ") + ": " + (E.stepCaption(row.prior_state, row.next_state).slice(0, 2).join("; ") || "no visible change");
    // Save first, against the revision the step was worked out from; the table shows the state only once it is saved.
    let rev;
    try { rev = await cloudRequest("/rest/v1/rpc/tabletop_commit", { method: "POST", body: { p_game: cloudGameId, p_expected_revision: base, p_state: { ...state, journal: [] }, p_action: kind } }); }
    catch (e) {
      if (!/Revision conflict/.test(e.message)) throw e;
      toast("The game just changed. Showing the latest version; try again.", 6000); return await reloadLatest();
    }
    const sel = selected;
    await cloudLoadState(state);
    if (units.some((u) => u.id === sel)) selected = sel;
    cloudRevision = Number(rev);
    savedRedo = { at: cloudRevision, n: E.savedHistory([...rows, { revision: cloudRevision, action: kind }]).redoable.length };
    proposalBaseline = JSON.stringify(cloudState());
    $("cloudGameId").textContent = "Game: " + cloudGameId + " · revision " + cloudRevision;
    rings = false; losTarget = null; render();
    toast((kind === "undo" ? "Undid " : "Redid ") + what + " · saved r" + cloudRevision);
  } catch (e) { toast("Couldn't " + kind + ": " + e.message, 6000); }
  finally { undoing = false; }
}
const busy = () => (replay ? (toast("Close the replay first."), true) : (saving || undoing) && (toast("Saving…"), true));
async function undoAction() { if (busy()) return; if (!localUndo()) await savedStep("undo"); }
async function redoAction() { if (busy()) return; if (!localRedo()) await savedStep("redo"); }
$("undo").onclick = () => undoAction();
$("redo").onclick = () => redoAction();

/* ---------- datasheets ---------- */
let sheets = null;
async function loadSheets() {
  if (sheets || !cloudSession) return sheets;
  try { sheets = await cloudRequest("/rest/v1/datasheets?edition=eq.11&select=faction,slug,name,base,profiles,ranged,melee,abilities,keywords,faction_keywords,leader_of,source_url&limit=1000"); }
  catch { sheets = null; return null; }
  E.useDatasheets(sheets); // the engine looks models' stats up in these (E.modelView, E.maxWounds)
  // Filling stats from datasheets must not count as an unsaved local edit.
  const clean = typeof proposalBaseline === "string" && proposalBaseline === JSON.stringify(cloudState());
  applySheets();
  if (clean) proposalBaseline = JSON.stringify(cloudState());
  return sheets;
}
const sheetFor = (u) => E.matchDatasheet(u, sheets);
function applySheets() { for (const u of units) E.applyDatasheet(u, sheetFor(u)); }
const maxRange = (s) => Math.max(0, ...((s?.ranged || []).map((w) => parseFloat(String(w.range).replace(/[^0-9.]/g, "")) || 0)));

/* ---------- overlays ---------- */
let rings = false, losTarget = null, drawObstacle = null;
/* Sight field: dim everything the selected unit cannot see (union of per-point ray fans), cached per pose/terrain. */
let sightCache = { key: null, canvas: null };
function sightLayer(u) {
  const st = gs(), key = JSON.stringify([u.id, u.x, u.y, u.angle, u.models, features().length, gameMapId, st.obstacles]);
  if (sightCache.key === key || (sightCache.canvas && typeof drag !== "undefined" && drag)) return sightCache.canvas;
  const Sx = 20, W = 44, H = 60, c = sightCache.canvas || document.createElement("canvas");
  c.width = W * Sx; c.height = H * Sx;
  const z = c.getContext("2d");
  z.globalCompositeOperation = "source-over"; z.fillStyle = "#061018"; z.fillRect(0, 0, c.width, c.height);
  z.globalCompositeOperation = "destination-out"; z.fillStyle = "#000";
  for (const f of E.sightFans(terrain(), u, { width: W, height: H })) {
    z.beginPath();
    for (const quad of E.sightQuads(f)) quad.forEach(([x, y], i) => (i ? z.lineTo(x * Sx, y * Sx) : z.moveTo(x * Sx, y * Sx)));
    z.fill();
  }
  z.globalCompositeOperation = "source-over";
  sightCache = { key, canvas: c };
  return c;
}
const rangeOf = (w) => parseFloat(String(w.range).replace(/[^0-9.]/g, "")) || 0;
// Ranged weapons the unit actually carries (per imported loadout; every datasheet weapon when there is none).
const weaponsOf = (u) => E.equippedProfiles(sheetFor(u), u, "ranged").map((w) => ({ name: w.name, range: rangeOf(w) })).filter((w) => w.range);
/* ---------- layers ---------- */
const LAYERS = [
  ["zones", "Deployment zones", true], ["territory", "Territories", false], ["terrain", "Terrain areas", true],
  ["dense", "Dense / light terrain", true], ["objectives", "Objective control", true], ["markers", "Objective markers", false],
  ["joins", "Terrain join marks", false], ["obstacles", "Solid / low terrain", true], ["labels", "Unit names", true],
  ["status", "Wounds & effects", true], ["sight", "Line-of-sight shading (selected unit)", false], ["los", "Line-of-sight lines to target", true],
];
let layers = {};
try { layers = JSON.parse(localStorage.getItem("gdb-layers") || "{}"); } catch {}
for (const [k, , d] of LAYERS) layers[k] ??= d;
const show = (k) => layers[k] !== false;
const saveLayers = () => { try { localStorage.setItem("gdb-layers", JSON.stringify(layers)); } catch {} };
const setLayer = (k, v) => { layers[k] = v; saveLayers(); render(); };

const MAP_STYLE = {
  attacker_territory: ["territory", "#b94b4b18", "#b94b4b88", 1], defender_territory: ["territory", "#4579b518", "#4579b588", 1],
  attacker_deployment: ["zones", "#b94b4b40", "#b94b4b", 1.5], defender_deployment: ["zones", "#4579b540", "#4579b5", 1.5],
  terrain_area: ["terrain", "#8d8d8d40", "#4a4a4a", 2], dense: ["dense", "#43895bcc", "#27633e", 1], light: ["dense", "#d6bd65cc", "#9a8037", 1],
};
const pathRings = (rs, Sx) => { ctx.beginPath(); for (const r of rs) { r.forEach(([x, y], i) => (i ? ctx.lineTo(x * Sx, y * Sx) : ctx.moveTo(x * Sx, y * Sx))); ctx.closePath(); } };
// Name a deployment zone at the centre of its largest ring's bounding box.
function labelZone(geom, text, col, Sx) {
  const ring = E.rings(geom).sort((a, b) => b.length - a.length)[0];
  if (!ring?.length) return;
  const xs = ring.map((p) => p[0]), ys = ring.map((p) => p[1]);
  const x = (Math.min(...xs) + Math.max(...xs)) / 2, y = (Math.min(...ys) + Math.max(...ys)) / 2;
  ctx.save(); ctx.font = "bold 14px system-ui"; ctx.textAlign = "center"; ctx.lineWidth = 3; ctx.strokeStyle = "#000a"; ctx.fillStyle = col;
  ctx.strokeText(text, x * Sx, y * Sx); ctx.fillText(text, x * Sx, y * Sx); ctx.restore();
}
window.drawCatalogMap = function (data) {
  const Sx = 20;
  ctx.fillStyle = "#d8d7ce"; ctx.fillRect(0, 0, 880, 1200);
  // light grid, 1" squares, every 6" darker
  ctx.lineWidth = 1;
  for (let i = 0; i <= 60; i++) { ctx.strokeStyle = i % 6 ? "#c8c7bc" : "#b3b2a6"; ctx.beginPath(); ctx.moveTo(0, i * Sx); ctx.lineTo(880, i * Sx); ctx.stroke(); }
  for (let i = 0; i <= 44; i++) { ctx.strokeStyle = i % 6 ? "#c8c7bc" : "#b3b2a6"; ctx.beginPath(); ctx.moveTo(i * Sx, 0); ctx.lineTo(i * Sx, 1200); ctx.stroke(); }
  try {
    for (const type of Object.keys(MAP_STYLE)) {
      const [layer, fill, stroke, lw] = MAP_STYLE[type];
      if (!show(layer)) continue;
      // Zones and territories take the colour of the army that holds them, once attacker and defender are set.
      const owner = E.zoneSide(gs(), type), col = owner && SIDE_COLOR[owner];
      const zf = col ? col + fill.slice(7) : fill, zs = col ? col + stroke.slice(7) : stroke;
      for (const f of data.features) {
        if (f.feature_type !== type || (type === "terrain_area" && f.geometry.physical_component)) continue;
        pathRings(E.rings(f.geometry), Sx);
        ctx.fillStyle = zf; ctx.fill("evenodd"); ctx.strokeStyle = zs; ctx.lineWidth = lw; ctx.stroke();
        if (col && type.endsWith("_deployment")) labelZone(f.geometry, SIDE_NAME[owner] + " deployment", col, Sx);
      }
    }
    if (show("joins")) for (const m of data.map.geometry?.terrain_join_markers || []) {
      if (!m.point) continue;
      ctx.fillStyle = "#fff"; ctx.beginPath(); ctx.arc(m.point[0] * Sx, m.point[1] * Sx, 7, 0, Math.PI * 2); ctx.fill();
      ctx.fillStyle = "#222"; ctx.font = "bold 11px system-ui"; ctx.textAlign = "center"; ctx.fillText(m.kind === "separate" ? "×" : "=", m.point[0] * Sx, m.point[1] * Sx + 4);
    }
    const st = gs();
    if (show("obstacles")) for (const o of st.obstacles || []) {
      pathRings([o.polygon], Sx);
      ctx.fillStyle = o.kind === "low" ? "#8a6a3a88" : "#2b2b2bcc"; ctx.strokeStyle = o.kind === "low" ? "#d9b06a" : "#000"; ctx.lineWidth = 2; ctx.fill(); ctx.stroke();
    }
    const objs = objectives();
    if (show("objectives")) {
      const oc = E.objectiveControl(st, objs);
      oc.objectives.forEach((o, k) => {
        const col = o.controller ? SIDE_COLOR[o.controller] : null;
        const rs = objs[k].rings || [Array.from({ length: 24 }, (_, i) => [o.x + 3.79 * Math.cos(i * Math.PI / 12), o.y + 3.79 * Math.sin(i * Math.PI / 12)])];
        pathRings(rs, Sx);
        ctx.fillStyle = col ? col + "38" : "#ffffff00"; ctx.fill("evenodd");
        ctx.strokeStyle = col || "#ffffffcc"; ctx.lineWidth = 3; ctx.setLineDash([9, 5]); ctx.stroke(); ctx.setLineDash([]);
        if (o.oc.p1 || o.oc.p2) {
          ctx.font = "bold 13px system-ui"; ctx.textAlign = "center"; ctx.lineWidth = 3; ctx.strokeStyle = "#000"; ctx.fillStyle = "#fff";
          const t = o.oc.p1 + " : " + o.oc.p2;
          ctx.strokeText(t, o.x * Sx, o.y * Sx + 5); ctx.fillText(t, o.x * Sx, o.y * Sx + 5);
        }
      });
    }
    if (show("markers")) for (const o of objs) { ctx.beginPath(); ctx.arc(o.x * Sx, o.y * Sx, 0.787 * Sx, 0, Math.PI * 2); ctx.strokeStyle = "#333"; ctx.lineWidth = 2; ctx.stroke(); }
  } catch (e) { console.warn("map", e); }
};

function openLayers() {
  sheet("Map layers", (b, rebuild) => {
    for (const [k, label] of LAYERS) {
      const cb = el("input", { type: "checkbox" }); cb.checked = show(k);
      cb.onchange = () => { layers[k] = cb.checked; saveLayers(); render(); };
      b.append(el("label", { style: "display:flex;gap:8px;align-items:center;padding:5px 0;font-size:14px" }, cb, label));
    }
    b.append(el("div", { class: "btns", style: "margin-top:8px" },
      btn("Board only", () => { for (const [k] of LAYERS) layers[k] = ["terrain", "dense", "zones"].includes(k); saveLayers(); render(); rebuild(); }),
      btn("Defaults", () => { for (const [k, , d] of LAYERS) layers[k] = d; saveLayers(); render(); rebuild(); })));
  });
}

const FILL = { p1: "#b54b3b", p2: "#248f6c" }, DOT = { p1: "#e1a897", p2: "#9ad9c5" };
window.modelDimsFor = (u, m) => E.modelDims(u, m);
window.unitPolygons = (u, x, y) => E.modelPolygons(u, x, y, u.angle ?? 0);
const fpText = (u) => {
  const fp = E.modelFootprint(u, u.models?.[0]);
  if (!fp) return "size unknown";
  const kinds = [...new Set((u.models || []).map((m) => m.footprint && m.kind ? m.kind + " " + m.footprint.w + (m.footprint.w === m.footprint.l ? "" : "×" + m.footprint.l) + "mm" : null).filter(Boolean))];
  return (fp.kind === "hull" ? "hull " + fp.w + "×" + fp.l + "mm" : fp.w === fp.l ? fp.w + "mm base" : fp.w + "×" + fp.l + "mm oval base") + (kinds.length ? " (" + kinds.join(", ") + ")" : "");
};
// Set a unit's size by hand: a base (round when width = length) or a hull. It sticks until changed here.
function openSize(u) {
  const fp = E.modelFootprint(u, u.models?.[0]) || { kind: "base", w: 32, l: 32 };
  sheet("Size · " + u.name, (b, _rb, d) => {
    const kind = el("select", {}, el("option", { value: "base" }, "Base"), el("option", { value: "hull" }, "Hull"));
    kind.value = fp.kind;
    const w = el("input", { type: "number", min: 10, max: 400, step: 0.5, value: fp.w, style: "width:70px" }), l = el("input", { type: "number", min: 10, max: 400, step: 0.5, value: fp.l, style: "width:70px" });
    b.append(el("p", { class: "muted" }, "Now: " + fpText(u) + ". Width is across the model, length front to back, in mm. A base with equal width and length is round."),
      el("div", { class: "btns" }, kind, el("label", {}, "W ", w), el("label", {}, "L ", l),
        btn("Save", () => { const W = Number(w.value), L = Number(l.value); if (!(W > 0 && L > 0)) return toast("Width and length must be positive."); snap(); act({ type: "unit_edit", unit: u.id, footprint: { kind: kind.value, w: W, l: L } }); d.close(); commit("save", u.name + " size: " + fpText(unitById(u.id))); }, { cls: "primary" })));
  });
}
window.drawMarker = function (u, sel) {
  const Sx = 20;
  try {
    const polys = E.modelPolygons(u);
    if (!polys.length) return;
    polys.forEach((poly, i) => {
      pathRings([poly], Sx);
      const unknown = E.modelDims(u, u.models[i]).unknown;
      ctx.fillStyle = FILL[u.side] || "#777"; ctx.fill();
      if (unknown) ctx.setLineDash([3, 3]);
      ctx.strokeStyle = unknown ? "#ffb000" : sel ? "#ffdc63" : "#f6f6f6"; ctx.lineWidth = sel ? 2.5 : 1.4; ctx.stroke(); ctx.setLineDash([]);
      const c = E.modelCenter(u, u.models[i]);
      if (["rectangle", "polygon"].includes(E.modelDims(u, u.models[i]).shape)) {
        // facing chevron toward the model's front (local -y)
        const a = (((u.angle || 0) + (Number(u.models[i].angle) || 0)) * Math.PI) / 180, h = E.modelDims(u, u.models[i]).h / 2, w = E.modelDims(u, u.models[i]).w / 2;
        const P = (lx, ly) => [(c.x + lx * Math.cos(a) - ly * Math.sin(a)) * Sx, (c.y + lx * Math.sin(a) + ly * Math.cos(a)) * Sx];
        ctx.beginPath(); ctx.moveTo(...P(-w * 0.45, -h * 0.4)); ctx.lineTo(...P(0, -h * 0.75)); ctx.lineTo(...P(w * 0.45, -h * 0.4)); ctx.stroke();
      } else {
        const r = Math.max(1.5, (E.modelDims(u, u.models[i]).w / 2) * Sx * 0.27);
        ctx.beginPath(); ctx.arc(c.x * Sx, c.y * Sx, r, 0, Math.PI * 2); ctx.fillStyle = DOT[u.side] || "#ccc"; ctx.fill();
      }
    });
    if (show("status")) for (const m of u.models) {
      if (m.wounds == null || !E.maxWounds(u, m) || m.wounds >= E.maxWounds(u, m)) continue;
      const p = E.modelCenter(u, m);
      ctx.beginPath(); ctx.arc(p.x * Sx, p.y * Sx, 7, 0, Math.PI * 2); ctx.fillStyle = "#d33"; ctx.fill();
      ctx.font = "bold 10px system-ui"; ctx.textAlign = "center"; ctx.textBaseline = "middle"; ctx.fillStyle = "#fff"; ctx.fillText(String(m.wounds), p.x * Sx, p.y * Sx + 0.5); ctx.textBaseline = "alphabetic";
    }
    // Label: centred above the actual footprint of the models.
    let x0 = Infinity, x1 = -Infinity, y0 = Infinity, y1 = -Infinity;
    for (const poly of polys) for (const [x, y] of poly) { x0 = Math.min(x0, x); x1 = Math.max(x1, x); y0 = Math.min(y0, y); y1 = Math.max(y1, y); }
    const cx = ((x0 + x1) / 2) * Sx;
    const lines = [];
    if (show("labels") || sel) lines.push([u.name.length > 24 ? u.name.slice(0, 22) + "…" : u.name, "#fff", "bold 13px system-ui"]);
    if (E.sizeUnknown(u)) lines.push(["size unknown", "#ffb000", "bold 11px system-ui"]);
    if (show("status") && u.effects?.length) lines.push([u.effects.map((e) => e.label.split(/[ /]/)[0]).join(" · "), "#ffe080", "bold 11px system-ui"]);
    let ty = y0 * Sx - 5;
    ctx.textAlign = "center"; ctx.lineWidth = 3; ctx.strokeStyle = "#101820";
    // Nudge the label block up until it clears labels already drawn this frame.
    const widths = lines.map(([t, , font]) => { ctx.font = font; return ctx.measureText(t).width; });
    const w = Math.max(0, ...widths) + 4, h = lines.length * 13;
    const hit = (y) => labelBoxes.some((r) => Math.abs(r.x - cx) * 2 < r.w + w && y - h < r.y && y > r.y - r.h);
    for (let k = 0; k < 6 && lines.length && hit(ty); k++) ty -= 13;
    if (lines.length) labelBoxes.push({ x: cx, y: ty, w, h });
    for (const [t, col, font] of lines.reverse()) { ctx.font = font; ctx.fillStyle = col; ctx.strokeText(t, cx, ty); ctx.fillText(t, cx, ty); ty -= 13; }
  } catch (e) { console.warn("marker", e); }
};

/* A leader and the bodyguard it is attached to are one unit: selecting, moving, targeting and damage take every member
   on the table (E.unitMembers; the bodyguard first). */
const membersOf = (u) => { try { return u ? E.unitMembers(gs(), u) : []; } catch { return u ? [u] : []; } };
const repOf = (u) => membersOf(u)[0] || u;
const sameUnit = (a, b) => !!a && !!b && (a.id === b.id || membersOf(a).some((v) => v.id === b.id));
/** A unit's name in lists: the bodyguard, then its leaders. */
const unitTitle = (u) => { const m = membersOf(u); return m.length > 1 ? m[0].name + " + " + m.slice(1).map((v) => v.name).join(", ") : u.name; };
window.unitMembersOf = (u) => membersOf(u).filter((v) => E.isOnTable(v));
window.inSelectedUnit = (u) => sameUnit(selUnit(), u);

/* ---------- proposal preview: draw each pending proposal as a diff against the board ---------- */
const GHOST = { p1: "#e06a55", p2: "#3cc79a" };
const centroid = (pts) => pts.reduce((a, p) => [a[0] + p[0] / pts.length, a[1] + p[1] / pts.length], [0, 0]);
function arrowHead(x, y, ang, size) {
  ctx.beginPath(); ctx.moveTo(x, y);
  ctx.lineTo(x - size * Math.cos(ang - 0.45), y - size * Math.sin(ang - 0.45));
  ctx.lineTo(x - size * Math.cos(ang + 0.45), y - size * Math.sin(ang + 0.45));
  ctx.closePath(); ctx.fill();
}
function outlined(draw, color, width) { ctx.strokeStyle = "#000c"; ctx.lineWidth = width + 3; draw(); ctx.stroke(); ctx.strokeStyle = color; ctx.lineWidth = width; draw(); ctx.stroke(); }
/** Pair current models with proposed survivors; removed = current indexes taken as casualties in the proposal. */
function modelDiff(u, v) {
  const cur = u.models || [], next = v.models || [];
  const fresh = (v.casualties || []).slice((u.casualties || []).length);
  const removed = new Set();
  for (const c of fresh) {
    const i = cur.findIndex((m, k) => !removed.has(k) && Math.abs(m.x - c.x) < 1e-6 && Math.abs(m.y - c.y) < 1e-6);
    if (i >= 0) removed.add(i);
  }
  for (let k = cur.length - 1; cur.length - removed.size > next.length && k >= 0; k--) removed.add(k); // fallback: from the back
  const survivors = cur.map((m, i) => i).filter((i) => !removed.has(i));
  return { removed: [...removed], pairs: survivors.slice(0, next.length).map((i, j) => [i, j]) };
}
function drawGhost(v, halo) {
  const Sx = 20;
  for (const poly of E.modelPolygons(v)) {
    pathRings([poly], Sx);
    if (halo) { ctx.save(); ctx.shadowColor = "#8dffc0"; ctx.shadowBlur = 22; ctx.strokeStyle = "#8dffc0"; ctx.lineWidth = 4; ctx.stroke(); ctx.restore(); }
    ctx.fillStyle = (GHOST[v.side] || "#999") + "66"; ctx.fill();
    ctx.setLineDash([5, 4]); ctx.strokeStyle = halo ? "#c8ffe0" : "#ffffffcc"; ctx.lineWidth = 1.6; ctx.stroke(); ctx.setLineDash([]);
  }
}
function greyOut(u) { for (const poly of E.modelPolygons(u)) { pathRings([poly], 20); ctx.fillStyle = "#9aa4abcc"; ctx.fill(); ctx.strokeStyle = "#e8eef2"; ctx.lineWidth = 1.2; ctx.stroke(); } }
function crossOut(poly) {
  const Sx = 20, xs = poly.map((p) => p[0]), ys = poly.map((p) => p[1]), c = centroid(poly);
  const r = Math.min(Math.max(...xs) - Math.min(...xs), Math.max(...ys) - Math.min(...ys)) / 2 * 0.85;
  outlined(() => { ctx.beginPath(); ctx.moveTo((c[0] - r) * Sx, (c[1] - r) * Sx); ctx.lineTo((c[0] + r) * Sx, (c[1] + r) * Sx); ctx.moveTo((c[0] + r) * Sx, (c[1] - r) * Sx); ctx.lineTo((c[0] - r) * Sx, (c[1] + r) * Sx); }, "#ff3b3b", 3);
}
function previewLabel(x, y, text, color) {
  ctx.font = "bold 13px system-ui"; ctx.textAlign = "center"; ctx.lineWidth = 4; ctx.strokeStyle = "#000c"; ctx.strokeText(text, x, y); ctx.fillStyle = color; ctx.fillText(text, x, y); ctx.textAlign = "start";
}
function drawProposalDiff(p) {
  const Sx = 20, next = p.proposed_state?.units || [];
  const byId = (list, id) => list.find((x) => String(x.id) === String(id));
  for (const v of next) {
    const u = byId(units, v.id);
    const was = u ? E.isOnTable(u) : false, now = v.locationState === "deployed";
    if (!u && !now) continue;
    // Arrivals (deploy, drop in, disembark…): ghost with a halo.
    if (now && !was) { drawGhost(v, true); const c = centroid(E.modelPolygons(v).flat()); previewLabel(c[0] * Sx, c[1] * Sx - 18, "arrives", "#8dffc0"); continue; }
    if (!was) continue;
    const pa = E.modelPolygons(u), uc = centroid(pa.flat());
    // Whole unit destroyed: X through every model.
    if (v.locationState === "destroyed") { pa.forEach(crossOut); continue; }
    // Embarking: grey out, curved arrow into the transport.
    if (v.locationState === "embarked") {
      greyOut(u);
      const t = byId(next, v.transportId) || byId(units, v.transportId);
      if (t && t.locationState === "deployed") {
        const tc = centroid(E.modelPolygons(t).flat()), mx = (uc[0] + tc[0]) / 2, my = (uc[1] + tc[1]) / 2, dx = tc[0] - uc[0], dy = tc[1] - uc[1];
        const cx = mx - dy * 0.35, cy = my + dx * 0.35;
        ctx.fillStyle = "#9fd3ff";
        outlined(() => { ctx.beginPath(); ctx.moveTo(uc[0] * Sx, uc[1] * Sx); ctx.quadraticCurveTo(cx * Sx, cy * Sx, tc[0] * Sx, tc[1] * Sx); }, "#9fd3ff", 3);
        arrowHead(tc[0] * Sx, tc[1] * Sx, Math.atan2(tc[1] - cy, tc[0] - cx), 14);
      }
      continue;
    }
    // Leaving the table for any other reason (reserves…): grey out, arrow straight up.
    if (!now) {
      greyOut(u);
      const top = Math.min(...pa.flat().map((q) => q[1]));
      ctx.fillStyle = "#f2f2f2";
      outlined(() => { ctx.beginPath(); ctx.moveTo(uc[0] * Sx, uc[1] * Sx); ctx.lineTo(uc[0] * Sx, (top - 2.2) * Sx); }, "#f2f2f2", 3.5);
      arrowHead(uc[0] * Sx, (top - 2.6) * Sx, -Math.PI / 2, 16);
      previewLabel(uc[0] * Sx, (top - 3) * Sx, v.locationState, "#f2f2f2");
      continue;
    }
    // Still on the table: moves, rotations, casualties and damage.
    const { removed, pairs } = modelDiff(u, v), pv = E.modelPolygons(v);
    let maxMove = 0, moved = false;
    for (const [i, j] of pairs) {
      const a = E.modelCenter(u, u.models[i]), b = E.modelCenter(v, v.models[j]), d = Math.hypot(b.x - a.x, b.y - a.y);
      const turned = Math.abs(((v.angle || 0) + (v.models[j].angle || 0)) - ((u.angle || 0) + (u.models[i].angle || 0))) > 0.5;
      if (d > 0.05 || turned) { moved = true; maxMove = Math.max(maxMove, d); }
    }
    if (moved) {
      pairs.forEach(([, j]) => { pathRings([pv[j]], Sx); ctx.fillStyle = (GHOST[v.side] || "#999") + "66"; ctx.fill(); ctx.setLineDash([5, 4]); ctx.strokeStyle = "#ffffffcc"; ctx.lineWidth = 1.6; ctx.stroke(); ctx.setLineDash([]); });
      for (const [i, j] of pairs) {
        const a = E.modelCenter(u, u.models[i]), b = E.modelCenter(v, v.models[j]);
        if (Math.hypot(b.x - a.x, b.y - a.y) < 0.05) continue;
        ctx.fillStyle = "#ffd45c";
        outlined(() => { ctx.beginPath(); ctx.moveTo(a.x * Sx, a.y * Sx); ctx.lineTo(b.x * Sx, b.y * Sx); }, "#ffd45c", 1.8);
        arrowHead(b.x * Sx, b.y * Sx, Math.atan2(b.y - a.y, b.x - a.x), 8);
      }
      const gc = centroid(pv.flat()), top = Math.min(...pv.flat().map((q) => q[1]));
      if (maxMove > 0.05) previewLabel(gc[0] * Sx, (top - 0.6) * Sx, maxMove.toFixed(1) + "″", "#ffd45c");
    }
    for (const i of removed) crossOut(pa[i]);
    for (const [i, j] of pairs) {
      const lost = Number(u.models[i].wounds ?? u.wounds ?? v.wounds ?? 0) - Number(v.models[j].wounds ?? v.wounds ?? 0);
      if (lost > 0) { const c = E.modelCenter(v, v.models[j]); previewLabel(c.x * Sx + 12, c.y * Sx - 10, "−" + lost, "#ff6b6b"); }
    }
  }
}

// Approving with unsaved edits on the table: save them first, so the proposal is re-applied on top of them (and only a
// unit both changed blocks it) instead of the edits being thrown away.
window.saveBeforeApprove = async function () {
  await commit("save", "Saved your edits before approving");
  if (proposalBaseline !== JSON.stringify(cloudState())) { toast("Couldn't save your edits; nothing was approved.", 6000); return false; }
  return true;
};
window.toast = toast;
// During deployment: what is wrong with a unit's spot (zone, 8" from enemies, overlaps, coherency).
window.deploymentIssuesFor = function (u) {
  const st = gs(), role = E.sideRole(st.setup, u.side);
  const zone = role && activeCatalogMap?.features ? E.deploymentZone(activeCatalogMap.features, role) : null;
  return E.deploymentIssues(st, u, zone);
};
// A proposal made before the player's last change is re-applied onto the current game (only what it changes), then
// approved as usual. Refused when the player has since changed the same units.
window.rebaseStaleProposal = async function (p) {
  const gid = encodeURIComponent(cloudGameId);
  const [ev] = await cloudRequest("/rest/v1/tabletop_events?game_id=eq." + gid + "&revision=eq." + Number(p.based_on_revision) + "&select=next_state");
  const [g] = await cloudRequest("/rest/v1/tabletop_games?id=eq." + gid + "&select=revision,state");
  if (!ev || !g) { toast("Couldn't find the game as it was when the AI proposed this; ask it to propose again.", 6000); return false; }
  const r = E.rebaseProposal(ev.next_state, p.proposed_state, g.state);
  if (r.conflicts) { toast("You've changed " + r.conflicts.join(", ") + " since the AI proposed this. Reject it and ask the AI to propose again.", 7000); return false; }
  await cloudRequest("/rest/v1/tabletop_proposals?id=eq." + encodeURIComponent(p.id), { method: "PATCH", body: { proposed_state: r.state, based_on_revision: Number(g.revision) } });
  return true;
};
/* Editing an AI proposal: its changes go onto the table as your own unsaved edits (rebased first if the game moved on);
   change anything (keep slain models for a fight-on-death stratagem, nudge a move), then "Accept with my edits" saves
   your version and marks the proposal accepted, with its log entry marked as modified so the AI knows. "Discard"
   goes back to the saved game and leaves the proposal pending. Polling waits while you edit. */
let editing = null; // { p }
window.editingProposal = () => !!editing;
const editBar = el("div", { id: "editBar" });
document.head.append(el("style", {}, "#editBar{position:absolute;left:50%;transform:translateX(-50%);top:8px;z-index:8;display:none;gap:6px;align-items:center;flex-wrap:wrap;background:#14303ef2;border:1px solid #9fd3ff;border-radius:12px;padding:5px 8px;color:#e6f6ff;font-size:12px;max-width:96%}#editBar button{font-size:12px;padding:4px 8px}"));
function syncEditBar() {
  if (!editBar.isConnected) document.getElementById("boardArea")?.append(editBar);
  editBar.style.display = editing ? "flex" : "none";
  if (!editing) return;
  editBar.replaceChildren(el("span", {}, "✎ Editing the AI's proposal: ", el("b", {}, (editing.p.note || "").slice(0, 60))),
    btn("Accept with my edits", acceptEditedProposal, { cls: "primary" }), btn("Discard", discardEditedProposal));
}
window.editProposal = async function (p) {
  if (editing) return toast("Already editing a proposal.");
  if (replay) return toast("Close the replay first.");
  try {
    if (proposalBaseline !== JSON.stringify(cloudState()) && !confirm("Editing the proposal replaces your unsaved changes on the table. Continue?")) return;
    if (Number(p.based_on_revision) !== cloudRevision) {
      if (!(await window.rebaseStaleProposal(p))) return;
      [p] = await cloudRequest("/rest/v1/tabletop_proposals?id=eq." + encodeURIComponent(p.id) + "&select=id,based_on_revision,proposed_state,note,status");
      if (!p || p.status !== "pending") return toast("That proposal is no longer pending.");
    }
    const baseline = proposalBaseline, rev = cloudRevision;
    await cloudLoadState(p.proposed_state);
    proposalBaseline = baseline; cloudRevision = rev; // the saved game is unchanged: the proposal is now unsaved edits
    editing = { p };
    pendingPreviews = pendingPreviews.filter((x) => x.id !== p.id); window.proposalUI?.();
    syncEditBar(); render();
    toast("The proposal is on the table. Change what you need, then Accept with my edits.", 6000);
  } catch (e) { toast("Couldn't open the proposal: " + e.message, 6000); }
};
async function acceptEditedProposal() {
  const p = editing?.p; if (!p) return;
  const st = gs(), entry = [...(st.log || [])].reverse().find((e) => e.kind === "proposal" && e.by === "ai");
  if (entry) { entry.modified = true; entry.via = "app"; }
  editing = null; syncEditBar();
  await commit("proposal_accept", "AI proposal accepted with your edits");
  if (proposalBaseline !== JSON.stringify(cloudState())) { toast("Couldn't save; the proposal is still pending.", 6000); return; }
  await cloudRequest("/rest/v1/tabletop_proposals?id=eq." + encodeURIComponent(p.id), { method: "PATCH", body: { status: "accepted", resolved_via: "app", resolved_at: new Date().toISOString(), resolved_revision: cloudRevision } }).catch((e) => toast("Saved, but the proposal couldn't be marked accepted: " + e.message, 6000));
  pollProposals();
}
async function discardEditedProposal() {
  editing = null; syncEditBar();
  await reloadLatest().catch((e) => toast("Couldn't reload: " + e.message, 6000));
  pollProposals(); render();
}
// The approval panel lists, in words, what each proposal changes off the board (embarking, reserves, score…).
if (typeof window.proposalUI === "function") {
  const baseUI = window.proposalUI;
  window.proposalUI = function (message) {
    baseUI(message);
    const panel = $("proposalControls");
    // Several proposals stack in a scrolling box instead of pushing the board down.
    Object.assign(panel.style, { flexDirection: "column", alignItems: "stretch", maxHeight: "30vh", overflowY: "auto", flexBasis: "100%" });
    if (message) return;
    const rows = [...panel.children];
    (window.pendingPreviews || (typeof pendingPreviews !== "undefined" ? pendingPreviews : [])).forEach((p, k) => {
      const lines = E.offTableChanges(cloudState(), p.proposed_state);
      if (p.note) lines.unshift("AI: " + p.note);
      if (!lines.length || !rows[k]) return;
      rows[k].prepend(el("div", { class: "proposalText", style: "font-size:12px;line-height:1.3;max-width:60vw;white-space:normal;align-self:center" }, ...lines.flatMap((t, i) => (i ? [el("br"), t] : [t]))));
    });
  };
}
window.drawPendingProposals = function () {
  try {
    for (const p of window.pendingPreviews || (typeof pendingPreviews !== "undefined" ? pendingPreviews : [])) {
      const stale = Number(p.based_on_revision) !== Number(typeof cloudRevision !== "undefined" ? cloudRevision : NaN);
      ctx.save(); ctx.globalAlpha = stale ? 0.45 : 1; drawProposalDiff(p); ctx.restore();
    }
  } catch (e) { console.warn("proposal preview", e); }
  try { drawTargeting(); } catch (e) { console.warn("targeting", e); }
  try { drawPick(); } catch (e) { console.warn("casualty pick", e); }
  try { drawSlain(); } catch (e) { console.warn("slain models", e); }
  try {
    const Sx = 20, u = selUnit();
    if (rings && u && E.isOnTable(u)) {
      const s = sheetFor(u), ranges = [...new Set((s?.ranged || []).map((w) => parseFloat(String(w.range).replace(/[^0-9.]/g, ""))).filter((n) => n > 0))].sort((a, b) => a - b);
      const show = ranges.length ? ranges : [E.allowance(u) || 6, 12];
      show.forEach((rg, k) => {
        ctx.strokeStyle = ["#ffe15c", "#ff9f43", "#ff6b6b", "#c56cf0"][k % 4]; ctx.lineWidth = 1.5; ctx.setLineDash([4, 4]);
        for (const poly of E.modelPolygons(u)) {
          const c = poly.reduce((a, p) => [a[0] + p[0] / poly.length, a[1] + p[1] / poly.length], [0, 0]);
          const r = Math.max(...poly.map((p) => Math.hypot(p[0] - c[0], p[1] - c[1])));
          ctx.beginPath(); ctx.arc(c[0] * Sx, c[1] * Sx, (rg + r) * Sx, 0, Math.PI * 2); ctx.stroke();
        }
        ctx.setLineDash([]);
        ctx.font = "bold 13px system-ui"; ctx.fillStyle = ctx.strokeStyle; ctx.fillText(rg + "″", (u.x + rg + 1) * Sx, u.y * Sx - 4 - k * 14);
      });
    }
    if (show("sight") && u && E.isOnTable(u)) {
      ctx.save(); ctx.globalAlpha = 0.55; ctx.drawImage(sightLayer(u), 0, 0); ctx.restore();
    }
    if (losTarget && show("los") && u) {
      const t = units.find((v) => v.id === losTarget);
      if (t && E.isOnTable(t) && E.isOnTable(u)) {
        const vis = E.unitVisibility(terrain(), u, t, { weapons: weaponsOf(u) });
        const pa = E.modelPolygons(u), pt = E.modelPolygons(t), mid = (poly) => poly.reduce((a, p) => [a[0] + p[0] / poly.length, a[1] + p[1] / poly.length], [0, 0]);
        ctx.lineCap = "round";
        for (const m of vis.models) {
          if (m.line) {
            ctx.strokeStyle = m.cover ? "#ffd45c" : "#5cff8a"; ctx.lineWidth = 2; ctx.setLineDash([]);
            ctx.beginPath(); ctx.moveTo(m.line[0][0] * Sx, m.line[0][1] * Sx); ctx.lineTo(m.line[1][0] * Sx, m.line[1][1] * Sx); ctx.stroke();
            ctx.fillStyle = ctx.strokeStyle; for (const p of m.line) { ctx.beginPath(); ctx.arc(p[0] * Sx, p[1] * Sx, 2.5, 0, 7); ctx.fill(); }
          } else {
            const a = mid(pa[m.model]); let best = null, bd = Infinity;
            for (const q of pt) { const c = mid(q), d = Math.hypot(c[0] - a[0], c[1] - a[1]); if (d < bd) { bd = d; best = c; } }
            if (best) { ctx.strokeStyle = "#ff5c5c99"; ctx.lineWidth = 1.5; ctx.setLineDash([3, 4]); ctx.beginPath(); ctx.moveTo(a[0] * Sx, a[1] * Sx); ctx.lineTo(best[0] * Sx, best[1] * Sx); ctx.stroke(); ctx.setLineDash([]); }
          }
        }
        const c = mid(pt.flat());
        const lbl = vis.distance.toFixed(1) + "″ · " + vis.attackersEligible + "/" + vis.attackersTotal + " can fire" + (vis.attackersWithCover ? " · " + vis.attackersWithCover + " vs cover" : "") + " · sees " + vis.targetModelsVisible + "/" + vis.targetModelsTotal;
        ctx.font = "bold 15px system-ui"; ctx.textAlign = "center"; ctx.lineWidth = 4; ctx.strokeStyle = "#000c"; ctx.fillStyle = vis.visible ? "#5cff8a" : "#ff5c5c";
        ctx.strokeText(lbl, c[0] * Sx, c[1] * Sx - 26); ctx.fillText(lbl, c[0] * Sx, c[1] * Sx - 26); ctx.textAlign = "start";
      }
    }
    if (drawObstacle?.points.length) {
      ctx.strokeStyle = "#fff"; ctx.lineWidth = 2; ctx.beginPath();
      drawObstacle.points.forEach(([x, y], i) => (i ? ctx.lineTo(x * Sx, y * Sx) : ctx.moveTo(x * Sx, y * Sx)));
      ctx.stroke();
    }
  } catch (e) { console.warn("overlay2", e); }
};

let labelBoxes = [];
const baseRender = window.render;
window.render = function () { labelBoxes = []; baseRender(); try { updateHud(); syncRedo(); syncAsOf(); syncSight(); syncEditBar(); } catch (e) { console.warn("hud", e); } };

const baseLoad = window.cloudLoadState;
let gameMapId = null;
window.cloudLoadState = async function (state) {
  gameMapId = state?.map_id || null;
  await baseLoad(state);
  for (const u of units) if (E.isOnTable(u) && u.models?.length === 1) E.recentreUnit(u); // a lone model is the unit: its centre sits on it
  gs();
  if (sheets) applySheets(); else loadSheets().then(() => render());
  losTarget = null;
  render();
};

/* ---------- top bar ---------- */
function updateTop() {
  const st = gs(), t = st.turn;
  const dep = E.deploymentStatus(st);
  if (dep.pending) turnBtn.replaceChildren("Deployment");
  else if (dep.active) turnBtn.replaceChildren("Deployment", dep.next ? el("span", {}, " · ", el("span", { style: "color:" + SIDE_COLOR[dep.next] }, SIDE_SHORT[dep.next])) : " · done");
  else turnBtn.replaceChildren("R" + t.round + " · ", el("span", { style: "color:" + SIDE_COLOR[t.active] }, SIDE_SHORT[t.active]), " · ", el("span", { class: "ph" }, t.over ? "Game over" : E.PHASE_LABEL[t.phase]));
  scoreBtn.replaceChildren(...E.SIDES.flatMap((s, i) => [i ? " | " : "", el("span", { style: "color:" + SIDE_COLOR[s] }, SIDE_SHORT[s] + " "), el("b", {}, E.vpTotal(st.score[s])), el("span", { class: "cp" }, " " + st.score[s].cp + "CP")]));
}

/* ---------- phase bar ---------- */
const btn = (label, fn, opts = {}) => el("button", { onclick: fn, class: opts.cls || "", title: opts.title || "", disabled: opts.disabled || false }, label);
function mineSelected() { const u = selUnit(), t = gs().turn; return u && u.side === t.active ? u : null; }

function updatePhaseBar() {
  const st = gs(), t = st.turn, u = selUnit();
  const mine = mineSelected(), onTable = u && E.isOnTable(u);
  const kids = [turnBtn];
  const dep = E.deploymentStatus(st);
  if (dep.pending) {
    kids.push(el("span", { class: "muted", style: "align-self:center;font-size:12px" }, "Before the battle: roll off, then place units"), el("span", { class: "nav" }, btn("Roll off ▸", openDeployment, { cls: "next" })));
    phaseBar.replaceChildren(...kids);
    return;
  }
  if (dep.active) {
    if (dep.next !== lastDeployNext) { if (lastDeployNext !== undefined && dep.next) toast(SIDE_NAME[dep.next] + " to place a unit" + (dep.remaining[E.otherSide(dep.next)].length ? "" : " (the other army is done)")); lastDeployNext = dep.next; }
    if (dep.done) kids.push(el("span", { class: "muted", style: "align-self:center" }, "All units placed."), el("span", { class: "nav" }, btn("Roll for first turn ▸", startBattle, { cls: "next" })));
    else kids.push(el("span", { class: "muted", style: "align-self:center;font-size:12px" }, SIDE_NAME[dep.next] + " to place · " + (dep.remaining.p1.length + dep.remaining.p2.length) + " left · Deploy (top)"));
    phaseBar.replaceChildren(...kids);
    return;
  }
  if (t.phase === "command") {
    kids.push(btn(E.label("nerveTest"), () => { nerveTest(u); ruleEvent("nerve_test", u); }, { disabled: !u || !onTable, title: "Roll 2D6 vs Leadership for the selected unit" }));
    kids.push(btn("Objectives", () => openObjectives()));
  }
  if (t.phase === "movement") {
    kids.push(btn("Advance", () => advanceUnit(u), { disabled: !mine || !onTable || E.hasEffect(u, "Advanced") }));
    kids.push(btn("Fall back", () => { tag(u, "Fell back"); ruleEvent("fall_back", u); }, { disabled: !mine || !onTable }));
    kids.push(btn("Stationary", () => { tag(u, "Remained stationary"); ruleEvent("remain_stationary", u); }, { disabled: !mine || !onTable }));
    if (t.round >= 2 || st.units.some((v) => v.side === t.active && v.locationState === "reserves")) kids.push(btn("Reserves", openReserves));
    kids.push(btn("Coherency", () => { const c = E.coherencyAll(st, t.active); toast(c.length ? c.map((x) => x.unit + ": " + x.issues.join("; ")).join(" | ") : "All units in coherency."); }));
  }
  if (t.phase === "shooting") {
    kids.push(btn(show("sight") ? "Sight ✓" : "Sight", () => setLayer("sight", !show("sight")), { disabled: !onTable, title: "Shade what this unit cannot see (also in Layers)" }));
    if (losTarget) kids.push(btn(show("los") ? "Lines ✓" : "Lines", () => setLayer("los", !show("los")), { title: "Sight lines to the chosen target (also in Layers)" }));
    kids.push(btn(rings ? "Rings ✓" : "Rings", () => { rings = !rings; render(); }, { disabled: !onTable }));
    kids.push(btn("Shot ✓", () => tag(u, "Shot"), { disabled: !mine || !onTable }));
  }
  if (t.phase === "charge") {
    kids.push(btn("Charge 2D6", () => { chargeUnit(u); ruleEvent("charge", u); }, { disabled: !mine || !onTable }));
    kids.push(btn("Targets", () => openTargets(u, 12), { disabled: !onTable }));
  }
  if (t.phase === "fight") {
    kids.push(btn("⚔️ Fight", () => { openFightCard(u); ruleEvent("select_to_fight", u); }, { cls: "primary", disabled: !onTable, title: "Melee attacks against engaged enemies, like the shooting card" }));
    kids.push(btn("Pile in 3″", () => { pileIn(u, "Pile in"); ruleEvent(["pile_in", "select_to_fight"], u); }, { disabled: !onTable }));
    kids.push(btn("Consolidate 3″", () => { pileIn(u, "Consolidate"); ruleEvent("consolidate", u); }, { disabled: !onTable }));
    kids.push(btn("Fought ✓", () => tag(u, "Fought"), { disabled: !onTable }));
  }
  const slainN = E.pendingCasualties(gs()).reduce((n, p) => n + p.slain, 0);
  if (slainN) kids.push(btn("☠ Remove casualties (" + slainN + ")", openCasualties, { cls: "primary", title: "Slain models marked by attacks, waiting to be removed" }));
  kids.push(btn("Dice", openDice), btn(chatLabel(), openChat), btn("Log", openLog));
  const pv = prevPosition(t);
  kids.push(el("span", { class: "nav" }, btn("◂", prevPhase, { cls: "prev", disabled: !pv, title: pv ? "Back to " + posLabel(pv) : "At the start of the game" }),
    btn(t.over ? "Game over" : nextLabel(t) + " ▸", nextPhase, { cls: "next", disabled: !!t.over })));
  phaseBar.replaceChildren(...kids);
}
function nextLabel(t) { const i = E.PHASES.indexOf(t.phase); return i < E.PHASES.length - 1 ? E.PHASE_LABEL[E.PHASES[i + 1]] : "End turn"; }

/* ---------- unit card ---------- */
let cardMin = window.innerWidth < 640;
function updateCard() {
  const u = selUnit();
  if (!u) { card.style.display = "none"; return; }
  card.style.display = "block";
  card.classList.toggle("min", cardMin);
  const s = sheetFor(u), p = s?.profiles?.[0];
  const lost = u.casualties?.length || 0, alive = u.models.length;
  const head = el("h3", {}, el("span", { style: "color:" + SIDE_COLOR[u.side] }, "●"), u.name, btn("⚡", () => openSheet(u, s, "strats"), { title: "Stratagems for this unit", cls: "stratBtn" }), el("small", { style: "margin-left:auto;color:#9fb6c3" }, alive + "/" + (alive + lost)), btn(cardMin ? "▸" : "▾", () => { cardMin = !cardMin; updateCard(); }));
  const body = el("div", { class: "body" });
  // One unit of several members (a leader with its bodyguard): a tab per member; the card below shows the chosen one.
  const members = membersOf(u);
  if (members.length > 1) body.append(el("div", { class: "row members" }, members.map((v) => btn(v.name + " · " + v.models.filter((m) => !m.slain).length, () => { selected = v.id; cardMin = false; render(); }, { cls: v.id === u.id ? "on" : "", title: "This member's datasheet, models and wounds" }))));
  if (p) body.append(el("div", { class: "stats" }, ["M", "T", "Sv", "W", "Ld", "OC"].map((k) => k + " " + (p[k] ?? "–")).join(" · ") + (p.invuln ? " · " + p.invuln + "++" : "")));
  if (E.isOnTable(u) && gs().obstacles?.length && u.origin) {
    const issues = E.terrainMoveIssues(terrain(), { ...u, x: u.origin.x, y: u.origin.y, angle: u.origin.angle, models: u.models }, u.x, u.y, u.angle);
    if (issues.length) head.append(el("span", { title: issues.join("; "), style: "color:#ff8a65" }, "⚠"));
    if (issues.length) body.append(el("div", { style: "color:#ff8a65" }, ruleText(issues.join("; "))));
  }
  // Loadout items the linked datasheet has no profile for (#: wrong datasheet, or wargear): fix in Gear or relink.
  const noProf = E.unmatchedGear(u, s);
  if (noProf.length) body.append(el("div", { class: "stats", style: "color:#ffb000;font-size:11px", title: "These items match no weapon on the linked datasheet: wargear, or the wrong datasheet (Datasheet → Change datasheet…)" }, "⚠ Not on datasheet: " + noProf.join(", ")));
  // Keywords, each opening what it means (rules that use it).
  const kws = u.models[0] ? E.modelView(u, u.models[0], s).keywords : (u.keywords || []);
  if (kws.length) body.append(el("div", { class: "stats muted", style: "font-size:11px" }, kws.flatMap((k, i) => [i ? ", " : null, ruleLink(k, { sheet: s })])));
  body.append(el("div", { class: "stats", style: E.sizeUnknown(u) ? "color:#ffb000" : "" }, "Size: " + fpText(u) + " ", btn(E.sizeUnknown(u) ? "Set size" : "Change", () => openSize(u), { title: "Set this unit's base or hull size" })));
  if (u.locationState !== "deployed") body.append(el("div", { class: "stats" }, "Status: " + u.locationState + (u.needsEmergencyDisembark ? " · emergency disembark!" : "")));
  if (u.models.some((m) => E.maxWounds(u, m)) && alive <= 20) body.append(el("div", { class: "row" }, u.models.map((m, i) => el("span", { class: "pip" + (m.wounds < E.maxWounds(u, m) ? " hurt" : ""), title: E.modelLabel(u, { ...m, gear: [] }) + (m.slain ? ": slain, waiting to be removed" : ": " + (m.wounds ?? E.maxWounds(u, m)) + "/" + E.maxWounds(u, m) + "W · tap to deal 1 damage"), onclick: () => m.slain || hurt(u, 1, i) }, m.slain ? "☠" : m.wounds ?? E.maxWounds(u, m)))));
  const W = el("input", { type: "number", min: 1, max: 30, value: u.override?.W ?? (u.models[0] ? E.maxWounds(u, u.models[0]) : u.wounds) ?? "", style: "width:46px;padding:3px", title: "Wounds per model: from the datasheet; a number typed here overrides it for the whole unit" });
  W.onchange = () => {
    snap();
    // A W typed here overrides the datasheet for every model of the unit; cleared, the datasheet applies again.
    const nw = Number(W.value) || null;
    act({ type: "unit_edit", unit: u.id, wounds_override: nw });
    commit("damage", u.name + ": W " + (nw ?? "unknown"));
  };
  body.append(el("div", { class: "row" },
    u.locationState === "destroyed"
      ? btn("Restore unit", () => { snap(); act({ type: "restore", unit: u.id }); commit("damage", u.name + " restored"); })
      : [btn("−1 W", () => hurt(u, 1)), btn("Damage…", () => openDamage(u)), btn("−Model", () => startPick(u), { disabled: !alive || !E.isOnTable(u), title: "Choose which models to remove" }), btn("+Model", () => { snap(); act({ type: "revive_model", unit: u.id }); commit("damage", u.name + ": model returned"); }, { disabled: !lost }), btn("Destroy", () => { if (confirm("Destroy " + u.name + "?")) { snap(); act({ type: "destroy", unit: u.id }); commit("damage", u.name + " destroyed"); } })],
    el("label", { class: "stats" }, "W ", W)));
  body.append(el("div", { class: "row" },
    (u.effects || []).map((e) => el("span", { class: "chip", title: "Tap to remove · expires " + (typeof e.expires === "string" ? e.expires.replace(/_/g, " ") : "later"), onclick: () => { snap(); act({ type: "effect", unit: u.id, id: e.id, remove: true }); commit("effect"); } }, e.label, " ×")),
    btn("+Effect", () => openEffects(u)), s ? btn("Datasheet", () => openSheet(u, s)) : btn("Link sheet", () => openLink(u)), btn("Gear", () => openSheet(u, s, "gear"), { title: "Each model's weapons and wargear; fix them by hand" })));
  // A transport lists the units embarked in it; tapping one opens its card.
  const aboard = passengersOf(u, false);
  if (aboard.length) body.append(el("div", { class: "row" }, el("span", { class: "muted" }, "Embarked:"),
    aboard.map((v) => btn(v.name + " · " + (v.models?.length || 0), () => { selected = v.id; cardMin = false; render(); }, { title: "Open this unit's card" }))));
  card.replaceChildren(head, body);
}

function updateHud() { updateTop(); updatePhaseBar(); updateCard(); }

/* ---------- actions ---------- */
function tag(u, label) { if (!u) return; snap(); const q = E.quickEffects().find((x) => x.label === label || x.key === label) || { label }; act({ type: "effect", unit: u.id, ...q }); commit("effect", u.name + ": " + label); }
function hurt(u, n, model) { snap(); const r = act({ type: "damage", unit: u.id, wounds: n, model, remove_now: true }).applied[0]; commit("damage", u.name + (r.destroyed ? " destroyed" : r.removed ? ": " + r.removed + " model(s) removed" : ": " + n + " damage")); }
function advanceUnit(u) { if (!u) return; snap(); const r = d6(); act({ type: "advance", unit: u.id, roll: r }); u = unitById(u.id); commit("move", u.name + " advances +" + r + "″" + (E.allowance(u) == null ? "" : " (allowance " + E.allowance(u) + "″)")); ruleEvent("advance", u); }
function chargeUnit(u) {
  if (!u) return; snap();
  const c = act({ type: "charge", unit: u.id, dice: [d6(), d6()] }).applied[0];
  commit("move", u.name + " charge roll " + c.roll + "″" + (c.target ? " · nearest enemy " + c.target + " " + c.distance.toFixed(1) + "″" + (c.reachable ? " ✓ roll exceeds it; needs a legal move ending within " + E.ENGAGEMENT_RANGE + "″" : " ✗ short") : ""));
}
function pileIn(u, label) { if (!u) return; snap(); act({ type: label === "Consolidate" ? "consolidate" : "pile_in", unit: u.id }); commit("move", u.name + ": " + label + " up to 3″ (drag the unit)"); }
function nerveTest(u) {
  if (!u) return;
  const ld = E.bestLeadership(membersOf(u).map((v) => sheetFor(v)?.profiles?.[0]?.Ld)); // one test for the unit, its best Ld
  const a = d6(), b = d6(), r = a + b;
  snap();
  act({ type: "nerve_test", unit: u.id, dice: [a, b], ld });
  if (ld == null) { toast("Rolled " + a + "+" + b + " = " + r + ". No Leadership on file; decide pass/fail.", 6000); commit("effect"); return; }
  if (r >= ld) commit("effect", u.name + " passes the " + E.label("nerveTest").toLowerCase() + " (" + r + " vs " + ld + "+)");
  else commit("effect", u.name + " is " + E.label("shaken").toLowerCase() + " (" + r + " vs " + ld + "+)");
}
/* Going back a phase. Right after advancing (nothing changed since), Back restores the table exactly as it was —
   expired effects, CP and movement included. Otherwise it only moves the phase marker back and keeps later changes. */
const phaseBack = []; // stack of { game, after (state key) }: Back right after an advance undoes it; consecutive advances undo one by one
const stateKey = (v) => JSON.stringify(v, (k, x) => (x && typeof x === "object" && !Array.isArray(x) ? Object.fromEntries(Object.keys(x).sort().map((q) => [q, x[q]])) : x)); // key order independent
const posLabel = (p) => "R" + p.round + " " + SIDE_SHORT[p.active] + " " + E.PHASE_LABEL[p.phase];
function prevPosition(t) {
  if (t.over) return { round: t.round, active: t.active, phase: "fight" };
  const i = E.PHASES.indexOf(t.phase);
  if (i > 0) return { round: t.round, active: t.active, phase: E.PHASES[i - 1] };
  if (t.active !== t.first) return { round: t.round, active: t.first, phase: "fight" };
  if (t.round > 1) return { round: t.round - 1, active: E.otherSide(t.first), phase: "fight" };
  return null;
}
async function prevPhase() {
  const st = gs(), t = st.turn;
  hideTips();
  const top = phaseBack.at(-1);
  const exact = top && top.game === (cloudGameId ?? null) && top.after === stateKey(cloudState());
  if (!exact) phaseBack.length = 0;
  if (exact) { // nothing changed since the advance: undo it, restoring expired effects, CP and movement exactly
    phaseBack.pop();
    rings = false; losTarget = null;
    await undoAction();
    return;
  }
  const pv = prevPosition(t);
  if (!pv) return toast("Already at the start of the game.");
  if (!confirm("Go back to " + posLabel(pv) + "?\n\nChanges made since stay as they are. Effects that expired and CP gained when the phase advanced are not restored; adjust them by hand if needed.")) return;
  snap();
  act({ type: "phase", round: pv.round, active: pv.active, to: pv.phase, reopen: true });
  rings = false; losTarget = null;
  await commit("turn", "Back to " + posLabel(pv));
}
async function nextPhase() {
  const st = gs(), t = st.turn;
  if (t.phase === "movement") {
    const c = E.coherencyAll(st, t.active);
    if (c.length && !confirm("Coherency warnings:\n" + c.map((x) => x.unit + ": " + x.issues.join("; ")).join("\n") + "\n\nConfirm end of phase? (Cancel to go back)")) return;
  }
  const endTurn = t.phase === "fight";
  let r;
  try { E.apply(gs(), { type: "phase", to: "next" }); } catch (e) { return toast(e.message.replace(/^#\d+ \S+: /, ""), 5000); } // refused: nothing changes
  snap();
  r = act({ type: "phase", to: "next" }).applied[0];
  rings = false; losTarget = null;
  await commit("turn", "Now: R" + r.to.round + " " + SIDE_SHORT[r.to.active] + " " + E.PHASE_LABEL[r.to.phase] + (r.expired.length ? " · " + r.expired.length + " effect(s) expired" : ""));
  phaseBack.push({ game: cloudGameId ?? null, after: stateKey(cloudState()) });
  if (phaseBack.length > 10) phaseBack.shift();
  if (!r.gameOver) phaseRules(r.to.phase, r.to.active);
  if (r.gameOver) { toast("Game over! " + E.SIDES.map((s) => SIDE_SHORT[s] + " " + E.vpTotal(st.score[s])).join(" – "), 10000); openSummary(); return; }
  if (endTurn || r.to.phase === "command") openObjectives({ prompt: endTurn ? "End of " + SIDE_SHORT[r.from.active] + " turn: score end-of-turn conditions." : "Command phase: score command-phase conditions.", side: endTurn ? r.from.active : r.to.active, round: endTurn ? r.from.round : r.to.round });
}

/* ---------- sheets ---------- */
async function mcp(name, args) {
  const r = await fetch(CLOUD_URL + "/functions/v1/battlefield-mcp", { method: "POST", headers: { apikey: CLOUD_KEY, authorization: "Bearer " + cloudSession.access_token, "content-type": "application/json" }, body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "tools/call", params: { name, arguments: args } }) });
  const j = await r.json();
  if (j.error) throw Error(j.error.message);
  return JSON.parse(j.result.content[0].text);
}

/* ---------- objectives & scoring pages ---------- */
let missionData = null;
const drewRedrawable = new Set(); // cards just drawn that may be redrawn in round 1 (this session only)
const openScored = new Set(), cardRound = new Map(); // scored cards opened again, and the round picked per card (this session only)
/* A secondary mission card's rules: when drawn, its action (who, when, where, what it does), scoring and notes. */
function openMissionCard(m, card, kind = "secondary") {
  const d = el("dialog", { class: "rulepop" }), s = Array.isArray(m?.scoring) ? { conditions: m.scoring } : m?.scoring || {}, a = s.action;
  const conds = (s.conditions || []).filter((c) => !c.mode || !card?.mode || c.mode === card.mode);
  const rounds = (c) => (c.rounds?.length && c.rounds.length < 5 ? " · R" + (c.rounds.length > 1 ? c.rounds[0] + "–R" + c.rounds.at(-1) : c.rounds[0]) : "");
  const row = (k, v) => v ? el("div", { style: "margin:3px 0" }, el("b", {}, k + ": "), ruleText(v)) : null;
  d.append(...[el("div", { class: "dhead" }, el("h2", {}, m?.mission_name || card?.name), el("button", { class: "dx", onclick: () => d.close(), title: "Close", "aria-label": "Close" }, "✕")),
    el("div", { class: "kind" }, kind === "primary" ? "Primary mission" + (m?.disposition ? " · " + m.disposition + " vs " + m.opponent_disposition : "")
      : "Secondary mission" + (card ? " · " + card.mode : "") + (m?.fixed_available ? " · can be fixed" : " · tactical only")),
    typeof s.special_rule === "string" ? el("div", {}, el("h3", {}, "Special rule"), el("p", {}, ruleText(s.special_rule))) : null,
    s.drawn ? el("div", {}, el("h3", {}, "When drawn"), el("p", {}, ruleText(s.drawn))) : null,
    a ? el("div", {}, el("h3", {}, "Action: " + a.name), row("Units", a.units), row("Starts", a.starts), row("Where", a.where), row("Completes", a.completes), row("Effect", a.effect), row("Limit", a.use_limit)) : null,
    conds.length ? el("div", {}, el("h3", {}, "Scoring"), conds.map((c) => el("div", { style: "margin:3px 0" }, el("b", {}, c.vp + (c.per_each || c.per ? "× " : " ") + "VP"), " · ", ruleText(c.condition), el("span", { class: "muted" }, " (" + c.timing + rounds(c) + ")")))) : null,
    s.notes?.length ? el("div", {}, el("h3", {}, "Notes"), s.notes.map((n) => el("p", { style: "margin:3px 0" }, ruleText(n)))) : null,
    m?.source_url ? el("p", {}, el("a", { href: m.source_url, target: "_blank", rel: "noopener", style: "color:#9fd3ff" }, "Full wording ↗")) : null,
    el("p", { class: "muted", style: "font-size:11px" }, "Short paraphrase for quick reference; the card decides.")].filter(Boolean));
  d.addEventListener("close", () => d.remove()); document.body.append(d); d.showModal();
}
async function loadMissions() {
  if (missionData) return missionData;
  const [primary, secondary] = await Promise.all([
    cloudRequest("/rest/v1/mission_matrix?edition=eq.11&select=mission_name,disposition,opponent_disposition,scoring,source_url"),
    cloudRequest("/rest/v1/mission_secondary_catalog?edition=eq.11&select=mission_name,fixed_available,scoring,source_url&order=mission_name"),
  ]);
  return (missionData = { primary, secondary });
}
const dispositionOf = (st, side) => E.playerSetup(st, side).disposition;
function primaryFor(st, side) {
  const d = dispositionOf(st, side), o = dispositionOf(st, E.otherSide(side));
  return missionData?.primary.find((m) => m.disposition === d && m.opponent_disposition === o) || null;
}
const conds = (m) => (Array.isArray(m?.scoring) ? m.scoring : m?.scoring?.conditions || []);
const isEob = (c) => /end of battle/i.test(c.timing || "");
// Friendly scoring timing, e.g. "own command phase end; own turn end in round 5".
function timingText(c) {
  const t = String(c.timing || "").trim();
  if (!t) return "Timing not recorded";
  const piece = (x) => {
    x = x.trim().toLowerCase();
    const r = (x.match(/in round (\d)/) || [])[1];
    let out = /end of battle/.test(x) ? "End of battle"
      : /command/.test(x) ? (/start/.test(x) ? "Start" : "End") + " of " + (/either/.test(x) ? "either player's" : /opponent/.test(x) ? "opponent's" : "your") + " Command phase"
      : /turn/.test(x) ? (/start/.test(x) ? "Start" : "End") + " of " + (/either/.test(x) ? "either player's" : /opponent/.test(x) ? "opponent's" : "your") + " turn"
      : /while card active/.test(x) ? "While the card is active"
      : x.charAt(0).toUpperCase() + x.slice(1);
    return r ? out + " (round " + r + ")" : out;
  };
  return t.split(/;/).map(piece).join(" · or ");
}
// Does this condition score at the current moment of the game for this side?
function scoresNow(c, st, side, round) {
  const t = String(c.timing || "").toLowerCase(), cur = E.moment(st);
  if (round !== cur.round) return false;
  const mine = cur.active === side, own = !/either|opponent/.test(t), opp = /opponent/.test(t);
  const whoOk = /either/.test(t) || (own && mine) || (opp && !mine);
  if (!whoOk) return false;
  const r5turn = /turn end in round 5/.test(t) && round === 5;
  if (/command/.test(t) && !r5turn) return cur.phase === "command";
  if (/turn end|end of turn|r5/.test(t) || r5turn) return cur.phase === "fight";
  if (/end of battle/.test(t)) return round === 5 && cur.phase === "fight";
  return false;
}
let commitTimer = null;
let commitPending = null; // the action of a save commitSoon is waiting to make
function commitSoon(action = "score") { clearTimeout(commitTimer); commitPending = action; commitTimer = setTimeout(async () => { if (saving) return commitSoon(action); commitPending = null; await commit(action); }, 700); render(); }

function fullSheet(title, build) {
  const d = sheet(title, build);
  d.classList.add("full");
  return d;
}

function openObjectives(ctx = {}) {
  const st0 = gs();
  const m0 = E.moment(st0);
  let side = ctx.side || m0.active, round = ctx.round || m0.round;
  fullSheet("Objectives", async (b, rebuild) => {
    const st = gs(), sc = st.score[side];
    b.append(el("div", { class: "tabs" },
      E.SIDES.map((x) => btn(SIDE_SHORT[x] + " " + E.vpTotal(st.score[x]), () => { side = x; rebuild(); }, { cls: x === side ? "on" : "" })),
      el("span", { style: "flex:1" }),
      [1, 2, 3, 4, 5].map((r) => btn("R" + r, () => { round = r; rebuild(); }, { cls: (r === round ? "on" : "") + (r === E.moment(st).round ? " now" : "") }))));
    if (ctx.prompt) b.append(el("p", { class: "muted" }, ctx.prompt));
    try { await loadMissions(); } catch (e) { b.append(el("p", { class: "muted" }, "Sign in to load mission cards (" + e.message + "). Manual adjustments still work.")); }
    const oc = E.objectiveControl(st, objectives());
    const held = oc.objectives.filter((o) => o.controller === side);
    const heldNoHome = held.filter((o) => !(o.kind === "home" && (!o.side || o.side === E.sideRole(st.setup, side)))).length;
    if (oc.objectives.length) b.append(el("p", { class: "muted" }, "Board now: " + SIDE_NAME[side] + " control " + held.length + " objective(s), " + heldNoHome + " excluding home."));
    const rowFor = (kind, mission, c, i, r = round) => {
      const key = E.conditionKey(kind, mission, i), cur = sc.sheet?.[r]?.[key]?.n || 0;
      const set = (n) => { E.setCondition(st, side, r, { kind, mission, index: i, vp: c.vp, label: c.condition || c.per, n, eob: isEob(c) }); commitSoon(); rebuild(); };
      const text = (c.condition || (c.per ? "Per " + c.per : "")) + (c.max ? " (max " + c.max + ")" : "");
      const hint = E.isCounter(c) && /objective/i.test(text) ? el("small", { class: "muted" }, " board: " + (/excluding your home/i.test(text) ? heldNoHome : held.length)) : "";
      const ctl = E.isCounter(c)
        ? el("span", { class: "ctr" }, btn("−", () => set(cur - 1), { disabled: !cur }), el("b", {}, cur), btn("+", () => set(cur + 1), { disabled: !!(c.max && (cur + 1) * c.vp > c.max) }))
        : (() => { const cb = el("input", { type: "checkbox" }); cb.checked = !!cur; cb.onchange = () => set(cb.checked ? 1 : 0); return cb; })();
      const now = scoresNow(c, st, side, r);
      return el("div", { class: "cond" + (cur ? " got" : "") + (now ? " nowc" : "") }, el("span", { class: "vp" }, c.vp + (E.isCounter(c) ? "×" : "") + " VP"),
        el("span", { class: "txt" }, text, hint, el("div", { class: "when" + (now ? " now" : "") }, "⏱ " + timingText(c) + (now ? " — score now" : ""))), ctl);
    };
    const subtotal = (kind, mission, r = round) => Object.values(sc.sheet?.[r] || {}).filter((e) => e.kind === kind && e.mission === mission).reduce((a, e) => a + e.n * e.vp, 0);
    const pm = primaryFor(st, side);
    b.append(el("h3", {}, "Primary", el("span", { class: "tot" }, sc.primary + "/" + E.CAPS.primary)));
    if (!pm) b.append(el("p", { class: "muted" }, dispositionOf(st, side) ? "No primary card found for " + dispositionOf(st, side) + "." : "Set dispositions in the game setup to load the primary card."));
    else {
      const list = conds(pm).map((c, i) => [c, i]).filter(([c]) => !c.rounds || c.rounds.includes(round));
      b.append(el("div", { class: "card" }, el("div", { class: "cardh" }, el("b", { class: "rulelink", role: "button", tabindex: "0", title: "The mission's rules", onclick: () => openMissionCard(pm, null, "primary") }, pm.mission_name), el("span", { style: "margin-left:auto" }, "R" + round + ": " + subtotal("primary", pm.mission_name) + " VP")),
        list.length ? list.map(([c, i]) => rowFor("primary", pm.mission_name, c, i)) : el("p", { class: "muted" }, "Nothing scores in round " + round + ".")));
    }
    b.append(el("h3", {}, "Secondary", el("span", { class: "tot" }, sc.secondary + "/" + E.CAPS.secondary)));
    // Each card: its rules (tap the name), Scored, Discard, and × to put it back if it was picked by mistake.
    const sec = (c) => { snap(); E.setSecondary(st, side, c); commitSoon(); rebuild(); };
    const nowM = E.moment(st), lastRound = Math.max(1, Number(nowM.round) || 1);
    for (const card of sc.secondaries || []) {
      const m = missionData?.secondary.find((x) => x.mission_name === card.name);
      const ck = side + "|" + card.name, total = [1, 2, 3, 4, 5].reduce((a, r) => a + subtotal("secondary", card.name, r), 0);
      // A card scored in an earlier turn shows just its name and score (tap ▸ to open it again).
      const past = card.done && !(Number(card.doneRound) === Number(nowM.round) && (card.doneSide ?? side) === nowM.active);
      if (past && !openScored.has(ck)) {
        b.append(el("div", { class: "card done" }, el("div", { class: "cardh" },
          el("b", { class: "rulelink", role: "button", tabindex: "0", title: "The card's rules", onclick: () => openMissionCard(m, card) }, card.name),
          el("small", { class: "muted" }, " scored" + (card.doneRound ? " in R" + card.doneRound : "")), el("span", { style: "margin-left:auto" }, total + " VP"),
          btn("▸", () => { openScored.add(ck); rebuild(); }, { title: "Show the card's scoring" }))));
        continue;
      }
      // The round this card scores in: this one, or an earlier round picked here.
      const cr = Math.min(cardRound.get(ck) ?? (card.done ? card.doneRound : null) ?? round, Math.max(round, lastRound));
      const rSel = el("select", { title: "The round this card scores in" }, Array.from({ length: Math.max(round, lastRound) }, (_, k) => el("option", { value: k + 1, selected: k + 1 === cr }, "R" + (k + 1))));
      rSel.onchange = () => { cardRound.set(ck, Number(rSel.value)); rebuild(); };
      const list = conds(m).map((c, i) => [c, i]).filter(([c]) => !c.mode || c.mode === card.mode);
      const nameEl = el("b", { class: "rulelink", role: "button", tabindex: "0", title: "The card's rules", onclick: () => openMissionCard(m, card) }, card.name);
      b.append(el("div", { class: "card" + (card.done ? " done" : "") + (card.discarded ? " discarded" : ""), style: card.discarded ? "opacity:.55" : "" },
        el("div", { class: "cardh" }, nameEl, el("small", { class: "muted" }, " " + card.mode + (card.discarded ? " · discarded" : card.done ? " · scored" : "")), el("span", { style: "margin-left:auto" }, rSel, ": " + subtotal("secondary", card.name, cr) + " VP"),
          card.mode === "tactical" && !card.discarded ? btn(card.done ? "Scored ✓" : "Scored?", () => { openScored.delete(ck); sec({ name: card.name, done: !card.done, round: cr }); }, { title: "Mark this card achieved (scored) in R" + cr }) : "",
          past ? btn("▾", () => { openScored.delete(ck); rebuild(); }, { title: "Fold it again" }) : "",
          card.mode === "tactical" && !card.done ? btn(card.discarded ? "Undo discard" : "Discard", () => sec({ name: card.name, discard: !card.discarded }), { title: card.discarded ? "Make it active again" : "Discard it (it can't be drawn again)" }) : "",
          drewRedrawable.has(card.name) && Number(E.moment(st).round) === 1 ? btn("Redraw (round 1)", () => {
            snap(); drewRedrawable.delete(card.name); E.setSecondary(st, side, { name: card.name, remove: true });
            const r = E.drawSecondary(st, side, (missionData?.secondary || []).filter((x) => x.mission_name !== card.name)); if (r?.canRedraw) drewRedrawable.add(r.name);
            toast(r ? "Shuffled " + card.name + " back; drew " + r.name + "." : "No other card to draw."); commitSoon(); rebuild();
          }, { title: "This card may be shuffled back and redrawn in the first battle round" }) : "",
          btn("×", () => sec({ name: card.name, remove: true }), { title: "Put back: picked by mistake (as if never drawn)" })),
        card.discarded ? null : list.length ? list.map(([c, i]) => rowFor("secondary", card.name, c, i, cr)) : el("p", { class: "muted" }, m ? "No scoring data for this mode." : "Card not in catalog.")));
    }
    b.append(el("div", { class: "btns" }, btn("+ Add secondary", () => pickSecondary(side, () => openObjectives({ side, round }))),
      btn("🎲 Draw at random", () => {
        snap(); const r = E.drawSecondary(st, side, missionData?.secondary || []);
        if (!r) return toast("No cards left to draw.");
        if (r.canRedraw) drewRedrawable.add(r.name);
        toast("Drew " + r.name + (r.redrawn.length ? " (" + r.redrawn.join(", ") + " went back: it must be redrawn in round 1)" : "") + (r.canRedraw ? ". It may be redrawn in round 1." : "."), 6000);
        commitSoon(); rebuild();
      }, { title: "Draw a tactical card at random from the ones this army doesn't hold yet" })));
    b.append(el("h3", {}, "Other"));
    const adj = (kind) => sc.sheet?.[round]?.[(kind === "primary" ? "P|" : "S|") + "Adjustment|0"]?.n || 0;
    const setAdj = (kind, n) => { E.setCondition(st, side, round, { kind, mission: "Adjustment", index: 0, vp: 1, n }); commitSoon(); rebuild(); };
    for (const kind of ["primary", "secondary"]) b.append(el("div", { class: "cond" }, el("span", { class: "vp" }, ""), el("span", { class: "txt" }, "Manual " + kind + " adjustment (R" + round + ")"),
      el("span", { class: "ctr" }, btn("−", () => setAdj(kind, adj(kind) - 1), { disabled: !adj(kind) }), el("b", {}, adj(kind)), btn("+", () => setAdj(kind, adj(kind) + 1)))));
    b.append(el("div", { class: "cond" }, el("span", { class: "vp" }, ""), el("span", { class: "txt" }, "Command points"),
      el("span", { class: "ctr" }, btn("−", () => { E.addVP(st, side, "cp", -1, "spent"); commitSoon(); rebuild(); }, { disabled: !sc.cp }), el("b", {}, sc.cp), btn("+", () => { E.addVP(st, side, "cp", 1, "gained"); commitSoon(); rebuild(); }))));
    const pb = el("input", { type: "checkbox" }); pb.checked = !!sc.painted; pb.onchange = () => { E.setPainted(st, side, pb.checked); commitSoon(); rebuild(); };
    b.append(el("div", { class: "cond" }, el("span", { class: "vp" }, "10 VP"), el("span", { class: "txt" }, "Painted battle-ready"), pb));
    b.append(el("div", { class: "totals" }, "Primary " + sc.primary + "/45 · Secondary " + sc.secondary + "/45 · Painted " + (sc.painted ? 10 : 0) + "/10 · ", el("b", {}, E.vpTotal(sc) + " VP"), " ", btn("Round summary", () => openSummary())));
  });
}

function openSummary() {
  fullSheet("Score summary", (b) => {
    const st = gs(), rnow = st.turn.round;
    b.append(el("p", { class: "muted" }, "Columns are battle rounds. Tap a round to edit it."));
    for (const side of E.SIDES) {
      const sm = E.scoreSummary(st, side);
      const head = el("tr", {}, el("th", {}, ""), [1, 2, 3, 4, 5].map((r) => el("th", { class: "r" + (r === rnow ? " now" : ""), onclick: () => openObjectives({ side, round: r }) }, "R" + r)));
      const cell = (v, r) => el("td", { class: "r" + (r + 1 === rnow ? " now" : "") + (r % 2 ? "" : " alt"), onclick: () => openObjectives({ side, round: r + 1 }) }, v == null ? "-" : v);
      const group = (kind, label, total, cap) => [el("tr", { class: "grp" }, el("td", { colspan: 6 }, label, el("span", { class: "tot" }, total + "/" + cap))),
        ...sm.rows.filter((x) => x.kind === kind).map((x) => el("tr", {}, el("td", { class: "lbl" }, x.label), x.cells.map(cell)))];
      b.append(el("div", { class: "sumcard" },
        el("div", { class: "sumh", style: "border-color:" + SIDE_COLOR[side] }, el("b", {}, SIDE_NAME[side]), el("span", { class: "vpb", style: "background:" + SIDE_COLOR[side] }, sm.total + "VP")),
        el("table", { class: "sum" }, head, ...group("primary", "PRIMARY MISSION", sm.primary, sm.caps.primary), ...group("secondary", "SECONDARY MISSIONS", sm.secondary, sm.caps.secondary),
          el("tr", { class: "cp" }, el("td", { class: "lbl" }, "CP Remaining"), sm.cp.map(cell)),
          el("tr", { class: "grp" }, el("td", { colspan: 6 }, "PAINTED BATTLE-READY", el("span", { class: "tot" }, sm.painted + "/10"))))));
    }
  });
}

async function pickSecondary(side, done) {
  let list = [];
  try { list = (await loadMissions()).secondary; } catch {}
  sheet("Add secondary — " + SIDE_NAME[side], (b, _r, d) => {
    if (!list.length) b.append(el("p", { class: "muted" }, "Sign in to load the mission catalog."));
    const have = new Set(gs().score[side].secondaries.map((c) => c.name));
    for (const m of list.filter((x) => !have.has(x.mission_name))) b.append(el("div", { class: "btns", style: "margin:3px 0" }, el("span", { style: "flex:1" }, m.mission_name),
      btn("Tactical", () => add(m.mission_name, "tactical")), m.fixed_available ? btn("Fixed", () => add(m.mission_name, "fixed")) : ""));
    function add(name, mode) { gs().score[side].secondaries.push({ name, mode, done: false }); commitSoon(); d.close(); done?.(); }
  });
}

function openDamage(u) {
  ruleEvent("targeted", u);
  sheet("Damage — " + u.name, (b, _r, d) => {
    b.append(el("p", { class: "muted" }, "Either total wounds (spills over), or failed saves × Damage (no spill-over). Wounded models take damage first."));
    const n = el("input", { type: "number", min: 1, value: 1, style: "width:70px" }), dmg = el("input", { type: "number", min: 1, value: 1, style: "width:70px" });
    b.append(el("div", { class: "btns" }, el("label", {}, "Failed saves / wounds ", n), el("label", {}, " Damage each ", dmg)));
    b.append(el("div", { class: "btns", style: "margin-top:8px" },
      btn("Apply as failed saves", () => { snap(); const r = act({ type: "damage", unit: u.id, wounds: Number(n.value), damage: Number(dmg.value), remove_now: true }).applied[0]; d.close(); commit("damage", u.name + ": " + r.removed + " removed, " + r.remaining + " left"); }),
      btn("Apply as total wounds", () => { snap(); const r = act({ type: "damage", unit: u.id, wounds: Number(n.value) * Number(dmg.value), remove_now: true }).applied[0]; d.close(); commit("damage", u.name + ": " + r.removed + " removed, " + r.remaining + " left"); })));
  });
}

function openEffects(u) {
  sheet("Effects — " + u.name, (b, _r, d) => {
    b.append(el("div", { class: "btns" }, E.quickEffects().map((q) => btn(q.label, () => { snap(); act({ type: "effect", unit: u.id, ...q }); d.close(); commit("effect", u.name + ": " + q.label); }))));
    const label = el("input", { placeholder: "Custom effect, e.g. +1 to wound", style: "flex:1" });
    const exp = el("select", {}, ["end_of_phase", "end_of_turn", "end_of_round", "start_of_your_command", "manual"].map((x) => el("option", { value: x }, x.replace(/_/g, " "))));
    exp.value = "end_of_turn";
    b.append(el("h3", {}, "Custom"), el("div", { class: "btns" }, label, exp, btn("Add", () => { if (!label.value.trim()) return; snap(); act({ type: "effect", unit: u.id, label: label.value.trim(), expires: exp.value }); d.close(); commit("effect"); })));
  });
}

/* ---------- stratagems ---------- */
let strats = null;
let stratsP = null;
function loadStrats() {
  if (strats) return Promise.resolve(strats);
  const cols = "faction,detachment,name,cp,phases,turn,target_any,target_none,tags,when_text,target_text,summary";
  return (stratsP ??= (async () => {
    let rows = null;
    try { if (cloudSession) rows = await cloudRequest("/rest/v1/stratagems?edition=eq.11&select=" + cols + "&limit=2000"); } catch { rows = null; }
    if (rows?.length) provisional.delete("stratagems"); else provisional.add("stratagems");
    strats = rows?.length ? rows : []; stratsP = null;
    return strats;
  })());
}
const TURN_LABEL = { yours: "your turn", opponents: "opponent's turn", either: "either turn" };
let stratTags = new Set(), stratQ = "";

function drawStrats(b, u, s, rebuild) {
  if (!strats) { b.append(el("p", { class: "muted" }, "Loading stratagems…")); loadStrats().then(rebuild); return; }
  const st = gs(), setup = (st.setup ??= {});
  const faction = s ? E.stratFaction(s) : E.sideFaction(st, u.side);
  const dets = [...new Set(strats.filter((x) => x.faction === faction).map((x) => x.detachment))].sort();
  const cur = E.playerSetup(st, u.side).detachment || "";
  const combo = cur && !dets.includes(cur) ? [el("option", { value: cur, selected: true }, cur)] : [];
  const pick = el("select", { title: "Detachment(s) for this army (saved with the game; set by importing your army list)" }, el("option", { value: "" }, "All detachments"), ...combo, dets.map((d) => el("option", { value: d, selected: d === cur }, d)));
  pick.onchange = () => { act({ type: "player_setup", side: u.side, detachment: pick.value || null }); commit("save", "Detachment: " + (pick.value || "all")); rebuild(); };
  const q = el("input", { placeholder: "Search: AP, mortal, reserves…", value: stratQ, style: "flex:1;min-width:120px" });
  q.oninput = () => { stratQ = q.value; clearTimeout(q.t); q.t = setTimeout(() => { rebuild(); const n = document.querySelector("dialog.hud input[placeholder^=Search]"); n?.focus(); n?.setSelectionRange(n.value.length, n.value.length); }, 250); };
  const tagBtn = (t) => btn(t, () => { stratTags.has(t) ? stratTags.delete(t) : stratTags.add(t); rebuild(); }, { cls: stratTags.has(t) ? "on" : "" });
  b.append(el("div", { class: "btns", style: "margin:6px 0" }, pick, ...E.STRAT_TAGS.map(tagBtn), q),
    el("div", { class: "legend" }, el("span", { style: "color:#3fbf5f" }, "■ your turn"), el("span", { style: "color:#e0524a" }, "■ opponent's turn"), el("span", { style: "color:#4a8fe0" }, "■ either"), el("span", { style: "color:#ffe080" }, "□ usable now")));
  if (!s) b.append(el("p", { class: "muted" }, "No datasheet linked, so keyword restrictions aren't checked."));
  const list = E.filterStratagems(strats, { sheet: s, unit: u, faction, detachment: cur || null, tags: [...stratTags], q: stratQ });
  const myTurn = E.stratTurnFor(st, u.side), phase = st.turn?.phase;
  const nowOk = (x) => (x.phases.includes(phase) || x.phases.includes("any")) && (x.turn === "either" || x.turn === myTurn);
  if (!list.length) b.append(el("p", { class: "muted" }, "No stratagems match."));
  for (const ph of E.STRAT_PHASES) {
    const rows = list.filter((x) => (ph === "any" ? x.phases.includes("any") : x.phases.includes(ph) && !x.phases.includes("any")));
    if (!rows.length) continue;
    b.append(el("h3", {}, (ph === "any" ? "Any phase" : E.PHASE_LABEL?.[ph] || ph[0].toUpperCase() + ph.slice(1)) + (ph === phase ? " · now" : "")));
    for (const x of rows) b.append(el("div", { class: "strat " + x.turn + (nowOk(x) ? " now" : ""), title: TURN_LABEL[x.turn] },
      el("span", { class: "meta" }, x.cp + "CP · " + (x.faction === "core" ? "Core" : x.detachment)),
      el("b", {}, x.name), ...(x.tags || []).map((t) => el("span", { class: "tagchip" }, t[0].toUpperCase())),
      el("div", { class: "muted" }, ruleText(x.when_text + " · " + x.target_text)),
      el("div", {}, ruleText(x.summary)),
      el("div", { class: "btns" }, btn("Use · " + x.cp + "CP", () => {
        snap();
        try { act({ type: "stratagem", side: u.side, name: x.name, cp: Number(x.cp || 0), unit: u.id }); } catch (e) { toast(e.message.replace(/^#\d+ \S+( \S+)?: /, "")); return; }
        commit("stratagem", SIDE_NAME[u.side] + " used " + x.name + " on " + u.name + " · " + st.score[u.side].cp + "CP left"); rebuild();
      }, { disabled: Number(st.score[u.side]?.cp || 0) < Number(x.cp || 0) }))));
  }
  b.append(el("p", { class: "muted" }, "Short summaries; check the full wording at the source. Tags: O offensive, D defensive, U utility."));
}


/* ---------- shooting flow: double-tap a unit to pick targets; tap it again for the shooting card ---------- */
/* Content (army/detachment rules and the core glossary, unit abilities, stratagems) comes from the database for a
   signed-in player. Signed out, or if a read fails, a source is empty and marked provisional; once the player is signed
   in, the 6-second tick reloads just those sources. Each source has one request in flight at a time. */
const provisional = new Set();
const EMPTY_DOC = { rules: () => ({ factions: {}, detachments: {}, core: [] }), abilities: () => ({ units: {} }) };
async function contentDoc(key) {
  let body = null;
  try { if (cloudSession) body = (await cloudRequest("/rest/v1/content_documents?key=eq." + key + "&select=body&limit=1"))?.[0]?.body || null; } catch { body = null; }
  if (body) provisional.delete(key); else provisional.add(key);
  return body || EMPTY_DOC[key]();
}
function dropProvisionalContent() {
  if (!provisional.size || !cloudSession) return;
  if (provisional.has("rules")) { rules = null; loadRules(); }
  if (provisional.has("abilities")) abilityLib = null;
  if (provisional.has("stratagems")) { strats = null; loadStrats(); }
}
let rules = null, rulesP = null;
/** The drawer's arrival buttons use the content's names (the inline page script reads window.gdbLabel too). */
function showAliases() {
  window.gdbLabel = E.label;
  for (const [id, key] of [["dropIn", "dropIn"], ["quickArrival", "quickArrival"]]) { const b = document.getElementById(id); if (b) b.textContent = E.label(key); }
}
function loadRules() {
  if (rules) return Promise.resolve(rules);
  return (rulesP ??= contentDoc("rules").then((r) => { rules = r; rulesP = null; E.setVocabulary(r.vocabulary); showAliases(); return r; }));
}
let shooter = null;                         // { id, targets: [ids] } — the one unit currently firing (one at a time)
let targeting = null;                       // { id, eligible: Map(id -> visibility), picks: [], multi }
let shootPhaseKey = null, tapState = null, lastTap = { id: null, t: 0 }, holdTimer = null, cardTimer = null;
const inBattle = () => !!gs().turn?.started; // shooting is open in any phase of either turn once the battle starts
const factionOf = (u, s) => (s ? E.stratFaction(s) : E.sideFaction(gs(), u.side));
function syncShootPhase() {
  const t = gs().turn || {}, k = [t.round, t.active, t.phase].join("|");
  if (k !== shootPhaseKey) { shootPhaseKey = k; shooter = null; targeting = null; targetBar(); }
}
const groupOf = (u) => { try { return E.attachedGroup(gs(), u).filter((v) => E.isOnTable(v)); } catch { return [u]; } };
const weaponReach = (w) => (w.length ? Math.max(...w.map((x) => x.range)) : undefined);
function visTo(u, v) { const w = weaponsOf(u); return E.unitVisibility(terrain(), u, v, { weapons: w, range: weaponReach(w) }); }
function eligibleTargets(u) {
  // Keyed by every member of a target unit; the unit is visible if any member is (its best view counts).
  const out = new Map(), w = weaponsOf(u), done = new Set();
  for (const v of units) {
    if (v.side === u.side || !E.isOnTable(v) || done.has(v.id)) continue;
    const ms = membersOf(v).filter((x) => E.isOnTable(x));
    ms.forEach((x) => done.add(x.id));
    const views = ms.map((x) => visTo(u, x)).filter((vis) => vis.visible && (!w.length || vis.attackersEligible > 0));
    if (!views.length) continue;
    const best = views.sort((a, b) => b.attackersEligible - a.attackersEligible || a.distance - b.distance)[0];
    for (const x of ms) out.set(x.id, best);
  }
  return out;
}
function enterTargeting(u) {
  u = repOf(u);
  if (shooter && shooter.id !== u.id) shooter = null; // only one unit fires at a time
  targeting = { id: u.id, eligible: eligibleTargets(u), picks: [], multi: false };
  selected = u.id; targetBar(); render(); ruleEvent("select_to_shoot", u);
}
function finishTargeting(commitPicks = true) {
  if (!targeting) return;
  if (commitPicks && targeting.picks.length) shooter = { id: targeting.id, targets: [...targeting.picks] };
  targeting = null; targetBar(); render();
}
function targetBar() {
  let bar = document.getElementById("targetBar");
  if (!targeting && !shooter) { bar?.remove(); return; }
  if (!bar) { bar = el("div", { id: "targetBar" }); document.getElementById("boardArea")?.append(bar); }
  const name = (id) => units.find((v) => v.id === id)?.name || "?";
  // Snap shooting (a stratagem used on the unit this phase grants it): its limits are shown as warnings, not enforced.
  const snapWarn = (id, picks) => {
    const s = gs(), u0 = units.find((v) => v.id === id);
    if (!u0 || !E.snapShotting(s, E.attachedGroup(s, u0).map((x) => x.id), strats || [])) return [];
    const far = Math.max(0, ...picks.map((t) => units.find((v) => v.id === t)).filter(Boolean).map((v) => E.unitDistance(u0, v)));
    return E.snapShotWarnings({ distance: far, targets: picks.length }).map((w) => el("span", { class: "warn" }, "⚠ " + w));
  };
  if (targeting) {
    const n = targeting.eligible.size, k = targeting.picks.length;
    bar.replaceChildren(...[
      el("span", {}, "🎯 " + name(targeting.id) + ": " + (!n ? "no eligible targets" : targeting.multi ? "tap more targets (" + k + " chosen)" : "tap a target · hold to pick several")),
      ...snapWarn(targeting.id, targeting.picks),
      k ? btn("Done (" + k + ")", () => finishTargeting(true), { cls: "primary" }) : null,
      btn("Cancel", () => finishTargeting(false))].filter(Boolean));
    return;
  }
  const u = units.find((v) => v.id === shooter.id);
  if (!u) { shooter = null; bar.remove(); return; }
  bar.replaceChildren(
    el("span", {}, "🎯 " + u.name + " → " + shooter.targets.map(name).join(", ")),
    ...snapWarn(u.id, shooter.targets),
    btn("Weapons", () => openShootCard(u)),
    btn("Retarget", () => enterTargeting(u)),
    btn("Done ✓", () => { shooter = null; targetBar(); tag(u, "Shot"); render(); }, { cls: "primary", title: "Finish this unit's shooting" }));
}
document.addEventListener("keydown", (e) => { if (e.key !== "Escape") return; if (targeting) finishTargeting(false); else if (shooter) { shooter = null; targetBar(); render(); } });

canvas.addEventListener("pointerdown", (e) => {
  if (!e.isPrimary || !inBattle()) return;
  syncShootPhase();
  const p = pt(e), hit = selectNearest(p);
  if (targeting) {
    if (!hit) return; // empty board: let it pan
    e.stopImmediatePropagation(); e.preventDefault();
    // A long press on the shooter or on a unit that isn't a target still opens the unit menu.
    const holdMenu = (st) => { tapState = st; clearTimeout(holdTimer); holdTimer = setTimeout(() => { if (tapState !== st) return; tapState = { kind: "swallow" }; selected = hit.id; showContext(hit); }, 550); };
    if (sameUnit(unitById(targeting.id), hit)) { holdMenu({ kind: "done" }); return; }
    if (!targeting.eligible.has(hit.id)) { holdMenu({ kind: "swallow" }); return; }
    const tid = repOf(hit).id; // a member stands for its whole unit
    tapState = { kind: "target", id: tid };
    clearTimeout(holdTimer);
    holdTimer = setTimeout(() => {
      if (!tapState || tapState.id !== tid) return;
      tapState.held = true; targeting.multi = true;
      if (!targeting.picks.includes(tid)) targeting.picks.push(tid);
      navigator.vibrate?.(25); targetBar(); render();
    }, 500);
    return;
  }
  if (!hit) return; // any unit, in any turn: reactive shooting (overwatch and abilities) happens in the opponent's turn
  const now = performance.now();
  if (lastTap.id === hit.id && now - lastTap.t < 350) {
    clearTimeout(cardTimer); lastTap = { id: null, t: 0 };
    e.stopImmediatePropagation(); e.preventDefault();
    tapState = { kind: "swallow" }; enterTargeting(hit);
    return;
  }
  lastTap = { id: hit.id, t: now };
  tapState = { kind: "maybeCard", id: hit.id, x: e.clientX, y: e.clientY, t: now };
}, { capture: true });

canvas.addEventListener("pointerup", (e) => {
  if (!tapState || !e.isPrimary) return;
  const st = tapState; tapState = null; clearTimeout(holdTimer);
  if (st.kind === "swallow") { e.stopImmediatePropagation(); return; }
  if (st.kind === "done") { e.stopImmediatePropagation(); finishTargeting(true); return; }
  if (st.kind === "target") {
    e.stopImmediatePropagation();
    if (st.held) return;
    if (targeting.multi) { const i = targeting.picks.indexOf(st.id); i >= 0 ? targeting.picks.splice(i, 1) : targeting.picks.push(st.id); targetBar(); render(); }
    else { targeting.picks = [st.id]; finishTargeting(true); }
    return;
  }
  if (st.kind === "maybeCard") {
    if (Math.hypot(e.clientX - st.x, e.clientY - st.y) > 8 || performance.now() - st.t > 450) return;
    if (shooter?.id !== st.id || !shooter.targets.length) return;
    clearTimeout(cardTimer);
    cardTimer = setTimeout(() => { const u = units.find((v) => v.id === st.id); if (u) openShootCard(u); }, 330);
  }
}, { capture: true });

function drawTargeting() {
  if (!inBattle()) return;
  syncShootPhase();
  const Sx = 20;
  const ring = (u, color, w, glow) => {
    for (const poly of E.modelPolygons(u)) {
      pathRings([poly], Sx);
      if (glow) { ctx.save(); ctx.shadowColor = color; ctx.shadowBlur = 14; ctx.strokeStyle = color; ctx.lineWidth = w; ctx.stroke(); ctx.restore(); }
      else { ctx.strokeStyle = color; ctx.lineWidth = w; ctx.stroke(); }
    }
  };
  const ctr = (u) => centroid(E.modelPolygons(u).flat());
  const reticle = (c, n) => {
    ctx.strokeStyle = "#ff4d4d"; ctx.lineWidth = 2.5;
    ctx.beginPath(); ctx.arc(c[0] * Sx, c[1] * Sx, 14, 0, Math.PI * 2); ctx.stroke();
    for (const [dx, dy] of [[1, 0], [-1, 0], [0, 1], [0, -1]]) { ctx.beginPath(); ctx.moveTo((c[0] * Sx) + dx * 9, (c[1] * Sx) + dy * 9); ctx.lineTo((c[0] * Sx) + dx * 20, (c[1] * Sx) + dy * 20); ctx.stroke(); }
    if (n) previewLabel(c[0] * Sx + 18, c[1] * Sx - 14, String(n), "#ff8080");
  };
  if (targeting) {
    const u = units.find((v) => v.id === targeting.id);
    if (!u) { targeting = null; return; }
    for (const v of units) {
      if (v.side === u.side || !E.isOnTable(v)) continue;
      const vis = targeting.eligible.get(v.id);
      if (!vis) { for (const poly of E.modelPolygons(v)) { pathRings([poly], Sx); ctx.fillStyle = "#0b141bb0"; ctx.fill(); } continue; }
      ring(v, "#5cff8a", 3, true);
      const c = ctr(v), top = Math.min(...E.modelPolygons(v).flat().map((q) => q[1]));
      previewLabel(c[0] * Sx, (top - 0.5) * Sx, vis.attackersEligible + "/" + vis.attackersTotal + (vis.targetInCover ? " · cover" : "") + " · " + vis.distance.toFixed(0) + "″", "#5cff8a");
    }
    ring(u, "#ffe080", 3, true);
    targeting.picks.forEach((id, i) => { const v = units.find((x) => x.id === id); if (v) reticle(ctr(v), targeting.picks.length > 1 ? i + 1 : 0); });
    return;
  }
  for (const [id, list] of shooter ? [[shooter.id, shooter.targets]] : []) {
    const u = units.find((v) => v.id === id);
    if (!u || !E.isOnTable(u)) continue;
    const a = ctr(u);
    list.forEach((tid, i) => {
      const v = units.find((x) => x.id === tid);
      if (!v || !E.isOnTable(v)) return;
      const b = ctr(v);
      ctx.save(); ctx.setLineDash([10, 6]); ctx.fillStyle = "#ff4d4d";
      outlined(() => { ctx.beginPath(); ctx.moveTo(a[0] * Sx, a[1] * Sx); ctx.lineTo(b[0] * Sx, b[1] * Sx); }, "#ff4d4d", 2.2);
      ctx.restore();
      reticle(b, list.length > 1 ? i + 1 : 0);
    });
  }
}

const SHOOT_RE = /shoot|ranged|hit roll|wound roll|\bBS\b|attacks? (?:target|made)|targets?|cover|range|\[[A-Z ]+\]|re-?roll|stealth|visible/i;
function stratCard(x) {
  return el("div", { class: "strat " + x.turn }, el("span", { class: "meta" }, x.cp + "CP · " + (x.faction === "core" ? "Core" : x.detachment)),
    el("b", {}, x.name), el("div", { class: "muted" }, ruleText(x.when_text + " · " + x.target_text)), el("div", {}, ruleText(x.summary)));
}
function ruleCard(name, summary, tag) {
  return el("div", { class: "strat either" }, tag ? el("span", { class: "meta" }, tag) : null, el("b", {}, name), el("div", {}, ruleText(summary, { self: name })));
}
function openShootCard(u) {
  const d = sheet("🎯 " + u.name + " — shooting", (b, rebuild) => {
    if (!strats || !rules) { b.append(el("p", { class: "muted" }, "Loading…")); Promise.all([loadStrats(), loadRules()]).then(rebuild); return; }
    const st = gs(), group = groupOf(u), targets = (shooter?.id === u.id ? shooter.targets : []).map((id) => units.find((v) => v.id === id)).filter((v) => v && E.isOnTable(v));
    const s = sheetFor(u), faction = factionOf(u, s), det = E.playerSetup(st, u.side).detachment || null;
    // Targets
    b.append(el("div", { class: "btns" }, btn("Retarget", () => { d.close(); enterTargeting(u); }), btn("Clear targets", () => { shooter = null; targetBar(); d.close(); render(); })));
    const pend = casualtyNotice(rebuild); if (pend) b.append(pend);
    for (const v of targets) {
      const per = group.map((m) => [m, visTo(m, v)]);
      const fire = per.reduce((n, [, x]) => n + x.attackersEligible, 0), tot = per.reduce((n, [, x]) => n + x.attackersTotal, 0);
      const cover = per.some(([, x]) => x.attackersWithCover);
      b.append(el("div", { class: "strat opponents" }, el("span", { class: "meta" }, per[0][1].distance.toFixed(1) + "″"), el("b", {}, "→ " + v.name),
        el("div", {}, fire + "/" + tot + " models can fire" + (cover ? " · some shots into cover" : "") + " · sees " + per[0][1].targetModelsVisible + "/" + per[0][1].targetModelsTotal + " models")));
    }
    // Weapons
    b.append(el("h3", {}, "Ranged weapons"));
    const cols = ["range", "A", "BS", "S", "AP", "D"];
    for (const m of group) {
      const ms = sheetFor(m), profs = E.equippedProfiles(ms, m, "ranged");
      if (!profs.length) continue;
      const vis = targets.map((v) => visTo(m, v));
      const carried = (w) => m.models.reduce((n, x) => n + (Array.isArray(x.gear) ? x.gear.filter((g) => E.modelCarries({ gear: [g] }, w.name)).length : 1), 0);
      if (group.length > 1) b.append(el("div", { class: "muted", style: "margin-top:6px" }, m.name));
      b.append(el("table", {}, el("tr", {}, el("th", {}, "Weapon"), el("th", { title: "Carried by the unit's models" }, "#"), cols.map((c) => el("th", {}, c)), targets.map((v) => el("th", { title: v.name }, "→" + v.name.slice(0, 10)))),
        profs.map((w) => el("tr", {}, el("td", {}, el("div", {}, w.name), el("div", { class: "muted", style: "font-size:11px" }, (w.kw || w.keywords || []).join(", "))),
          el("td", {}, carried(w)),
          cols.map((c) => el("td", {}, w[c] ?? "")),
          vis.map((x, ti) => { const q = x.weapons.find((y) => y.name === w.name) || {}; const n = q.models || 0; return el("td", { title: n ? n + " model(s) can fire " + (q.shots || n) + " of these" : "none in range/visible" }, n ? btn("Fire ×" + (q.shots || n), () => openAttack(u, m, w, targets[ti], q), { cls: "fire" }) : el("span", { style: "opacity:.5" }, "—")); })))));
    }
    if (!group.some((m) => E.equippedProfiles(sheetFor(m), m, "ranged").length)) b.append(el("p", { class: "muted" }, "No ranged weapons (link a datasheet or import your army list)."));
    // Stratagems
    const sList = E.filterStratagems(strats, { sheet: s, unit: u, faction, detachment: det, phase: "shooting", turn: "yours" });
    b.append(el("h3", {}, "Stratagems" + (det ? " · " + det : " · all detachments")));
    if (!sList.length) b.append(el("p", { class: "muted" }, "None."));
    sList.forEach((x) => b.append(stratCard(x)));
    // Abilities
    const abil = group.flatMap((m) => (sheetFor(m)?.abilities || []).map((a) => ({ ...a, from: group.length > 1 ? m.name : "" })));
    const rel = abil.filter((a) => SHOOT_RE.test(a.name + " " + (a.summary || ""))), other = abil.filter((a) => !rel.includes(a));
    b.append(el("h3", {}, "Abilities"));
    if (!abil.length) b.append(el("p", { class: "muted" }, "No datasheet abilities."));
    rel.forEach((a) => b.append(ruleCard(a.name, a.summary || "", a.from)));
    if (other.length) b.append(el("details", {}, el("summary", { class: "muted" }, other.length + " other abilities"), ...other.map((a) => ruleCard(a.name, a.summary || "", a.from))));
    // Detachment and army rules
    const dets = E.detachmentList(det);
    b.append(el("h3", {}, dets.length > 1 ? "Detachment rules" : "Detachment rule"));
    if (!dets.length) b.append(el("p", { class: "muted" }, "Pick your detachment in the Stratagems tab, or import your army list, to see it here."));
    for (const d of dets) { const dr = rules.detachments?.[faction]?.[d]; b.append(dr ? ruleCard(dr.name, dr.summary, d) : el("p", { class: "muted" }, "No summary for " + d + ".")); }
    const army = rules.factions?.[faction]?.army || [];
    const hot = army.filter((r) => r.phases.includes("shooting")), cold = army.filter((r) => !hot.includes(r));
    b.append(el("h3", {}, "Army rules"));
    hot.forEach((r) => b.append(ruleCard(r.name, r.summary)));
    if (cold.length) b.append(el("details", {}, el("summary", { class: "muted" }, cold.length + " more"), ...cold.map((r) => ruleCard(r.name, r.summary))));
    b.append(el("p", { class: "muted" }, "Short summaries for quick reference; see the source for exact wording."));
  });
  d.classList.add("full");
}


/* ---------- casualties marked slain ----------
   Attacks resolve together, so models reduced to 0 wounds are marked slain (crossed out on the board) and removed at
   the end of the attacking unit's activation: from here, the Shoot and Fight cards, or the ☠ button in the phase bar.
   A unit whose models fight on death keeps them until it has fought. Changing phase removes any still marked. */
function removeCasualties(ids) {
  const st = gs(), list = units.filter((u) => ids.includes(u.id) && u.models?.some((m) => m.slain));
  if (!list.length) return;
  snap();
  const names = list.map((u) => u.name + " (" + act({ type: "remove_slain", unit: u.id }).applied[0].removed + ")");
  commit("damage", "Removed casualties: " + names.join(", "));
}
function casualtyNotice(after) {
  const pend = E.pendingCasualties(gs());
  if (!pend.length) return null;
  return el("div", { class: "strat opponents", style: "border-left-color:#ff4d4d" }, el("b", {}, "☠ Slain, not yet removed"),
    pend.map((p) => el("div", { class: "btns", style: "align-items:center" }, el("span", { style: "flex:1;color:" + SIDE_COLOR[p.side] }, p.name + ": " + p.slain),
      btn("Remove", () => { removeCasualties([p.unit]); after?.(); }, { title: "Remove them now" }))),
    pend.length > 1 ? el("div", { class: "btns" }, btn("Remove all", () => { removeCasualties(pend.map((p) => p.unit)); after?.(); }, { cls: "primary" })) : null,
    el("div", { class: "muted", style: "font-size:11px" }, "Remove at the end of the attacking unit's activation. Keep them if they fight on death and haven't fought yet."));
}
function openCasualties() { sheet("☠ Casualties", (b, rebuild) => { const n = casualtyNotice(rebuild); b.append(n || el("p", { class: "muted" }, "No slain models waiting to be removed.")); }); }
// Slain models stay on the board, dimmed and crossed out, until removed.
function drawSlain() {
  const Sx = 20;
  for (const u of units) {
    if (!E.isOnTable(u) || !u.models?.some((m) => m.slain)) continue;
    const polys = E.modelPolygons(u);
    u.models.forEach((m, i) => {
      if (!m.slain) return;
      const poly = polys[i], c = poly.reduce((a, q) => [a[0] + q[0] / poly.length, a[1] + q[1] / poly.length], [0, 0]);
      const r = Math.max(0.3, Math.min(...poly.map((q) => Math.hypot(q[0] - c[0], q[1] - c[1])))) * Sx;
      ctx.fillStyle = "#000a"; ctx.beginPath(); poly.forEach(([x, y], k) => (k ? ctx.lineTo(x * Sx, y * Sx) : ctx.moveTo(x * Sx, y * Sx))); ctx.closePath(); ctx.fill();
      ctx.strokeStyle = "#ff4d4d"; ctx.lineWidth = 3; ctx.beginPath();
      ctx.moveTo(c[0] * Sx - r * 0.8, c[1] * Sx - r * 0.8); ctx.lineTo(c[0] * Sx + r * 0.8, c[1] * Sx + r * 0.8); ctx.moveTo(c[0] * Sx + r * 0.8, c[1] * Sx - r * 0.8); ctx.lineTo(c[0] * Sx - r * 0.8, c[1] * Sx + r * 0.8); ctx.stroke();
    });
  }
}

/* ---------- fight: like the shooting card, for melee. Targets are enemy units within engagement range of the unit (or
   of a unit attached to it); each melee weapon gets a Fight button per target with the attacks its models in range
   bring (E.meleeReach), and the same attack sequence as shooting. ---------- */
const FIGHT_RE = /fight|melee|charge|pile|consolidat|close combat|engagement/i;
function openFightCard(u) {
  const d = sheet("⚔️ " + u.name + " — fight", (b, rebuild) => {
    if (!strats || !rules) { b.append(el("p", { class: "muted" }, "Loading…")); Promise.all([loadStrats(), loadRules()]).then(rebuild); return; }
    const st = gs(), group = groupOf(u), s = sheetFor(u), faction = factionOf(u, s), det = E.playerSetup(st, u.side).detachment || null;
    const foes = units.filter((v) => v.side !== u.side && E.isOnTable(v));
    const reach = (m, v) => E.meleeReach(m, v, E.equippedProfiles(sheetFor(m), m, "melee"));
    const rows = foes.map((v) => ({ v, per: group.map((m) => [m, reach(m, v)]) })).map((x) => ({ ...x, engaged: x.per.some(([, r]) => r.engaged), dist: Math.min(...x.per.map(([, r]) => r.distance)) })).sort((a, b) => a.dist - b.dist);
    const targets = rows.filter((x) => x.engaged);
    b.append(el("div", { class: "btns" }, btn("Pile in 3″", () => { d.close(); pileIn(u, "Pile in"); }), btn("Consolidate 3″", () => { d.close(); pileIn(u, "Consolidate"); }), btn("Fought ✓", () => { d.close(); tag(u, "Fought"); })));
    const pend = casualtyNotice(rebuild); if (pend) b.append(pend);
    b.append(el("h3", {}, "Engaged enemies"));
    if (!targets.length) b.append(el("p", { class: "muted" }, "No enemy within engagement range (" + E.ENGAGEMENT_RANGE + "″)." + (rows[0] ? " Nearest: " + rows[0].v.name + " " + rows[0].dist.toFixed(1) + "″ — pile in first?" : "")));
    for (const x of targets) {
      const n = x.per.reduce((k, [, r]) => k + r.models.length, 0), tot = group.reduce((k, m) => k + m.models.length, 0);
      b.append(el("div", { class: "strat opponents" }, el("span", { class: "meta" }, x.dist.toFixed(1) + "″"), el("b", {}, "⚔ " + x.v.name), el("div", {}, n + "/" + tot + " models within " + E.ENGAGEMENT_RANGE + "″")));
    }
    // Melee weapons
    b.append(el("h3", {}, "Melee weapons"));
    const cols = ["A", "WS", "S", "AP", "D"];
    for (const m of group) {
      const ms = sheetFor(m), profs = E.equippedProfiles(ms, m, "melee");
      if (!profs.length) continue;
      const carried = (w) => m.models.reduce((k, y) => k + (Array.isArray(y.gear) ? y.gear.filter((g) => E.modelCarries({ gear: [g] }, w.name)).length : 1), 0);
      if (group.length > 1) b.append(el("div", { class: "muted", style: "margin-top:6px" }, m.name));
      const head = el("tr", {}, el("th", {}, "Weapon"), el("th", { title: "Carried by the unit's models" }, "#"), cols.map((c) => el("th", {}, c)), targets.map((x) => el("th", { title: x.v.name }, "→" + x.v.name.slice(0, 10))));
      const kwLinks = (w) => (w.kw || w.keywords || []).flatMap((k, i) => [i ? ", " : null, ruleLink(k, { sheet: ms })]);
      const cell = (w, x) => {
        const q = ((x.per.find(([mm]) => mm === m) || [])[1]?.weapons || []).find((y) => y.name === w.name) || {};
        const go = () => { d.close(); openAttack(u, m, w, x.v, { shots: q.instances, models: q.models }, { melee: true }); };
        return el("td", { title: q.models ? q.models + " model(s) in range carry it" : "no model in range carries it" }, q.instances ? btn("Fight ×" + q.instances, go, { cls: "primary" }) : "—");
      };
      const row = (w) => el("tr", {}, el("td", {}, el("div", {}, w.name), el("div", { class: "muted", style: "font-size:11px" }, kwLinks(w))), el("td", {}, carried(w)), cols.map((c) => el("td", {}, w[c] ?? "")), targets.map((x) => cell(w, x)));
      b.append(el("table", {}, head, profs.map(row)));
    }
    if (!group.some((m) => E.equippedProfiles(sheetFor(m), m, "melee").length)) b.append(el("p", { class: "muted" }, "No melee weapons (link a datasheet or import your army list)."));
    // Stratagems, abilities, rules for the fight phase
    const sList = E.filterStratagems(strats, { sheet: s, unit: u, faction, detachment: det, phase: "fight", turn: "either" });
    b.append(el("h3", {}, "Stratagems" + (det ? " · " + det : " · all detachments")));
    if (!sList.length) b.append(el("p", { class: "muted" }, "None."));
    sList.forEach((x) => b.append(stratCard(x)));
    const abil = group.flatMap((m) => (sheetFor(m)?.abilities || []).map((a) => ({ ...a, from: group.length > 1 ? m.name : "" })));
    const rel = abil.filter((a) => FIGHT_RE.test(a.name + " " + (a.summary || ""))), other = abil.filter((a) => !rel.includes(a));
    b.append(el("h3", {}, "Abilities"));
    if (!abil.length) b.append(el("p", { class: "muted" }, "No datasheet abilities."));
    rel.forEach((a) => b.append(ruleCard(a.name, a.summary || "", a.from)));
    if (other.length) b.append(el("details", {}, el("summary", { class: "muted" }, other.length + " other abilities"), ...other.map((a) => ruleCard(a.name, a.summary || "", a.from))));
    const dets = E.detachmentList(det);
    if (dets.length) { b.append(el("h3", {}, dets.length > 1 ? "Detachment rules" : "Detachment rule")); for (const dn of dets) { const dr = rules.detachments?.[faction]?.[dn]; if (dr) b.append(ruleCard(dr.name, dr.summary, dn)); } }
    const army = rules.factions?.[faction]?.army || [], hot = army.filter((r) => r.phases.includes("fight"));
    if (hot.length) { b.append(el("h3", {}, "Army rules")); hot.forEach((r) => b.append(ruleCard(r.name, r.summary))); }
  });
  d.classList.add("full");
}

/* ---------- attack sequence: Fire → hit → wound → save → damage → ignored wounds; every number can be edited ---------- */
function diceRow(rolls, okFn, { critFn, onEdit, fresh } = {}) {
  const row = el("div", { class: "dice" });
  const order = rolls.map((v, i) => [v, i]).sort((a, b) => b[0] - a[0]);
  order.forEach(([v, i], k) => {
    const ok = okFn(v);
    const d = el("span", { class: "die" + (ok ? "" : " fail") + (critFn?.(v) ? " crit" : "") + (fresh ? " roll" : ""), title: "Tap to change this die", style: fresh ? "animation-delay:" + k * 35 + "ms" : "" }, String(v));
    if (fresh) { d.classList.remove("fail"); setTimeout(() => ok || d.classList.add("fail"), 700 + k * 35); }
    d.onclick = () => onEdit?.(i, (v % 6) + 1);
    row.append(d);
  });
  return row;
}
/* ---------- one attack: shared by the page view and the splash overlay ----------
   The attack object holds the dice and the player's choices; attackCalc works out every step from them with the
   engine (E.hitStep, E.woundStep, E.saveStep), applying the conditions that are switched on (E.attackConditions:
   weapon abilities and effects automatically, ability text as suggestions) plus the player's own modifiers and
   re-rolls. Any die can be changed by tapping it, and any count can be typed over. */
function newAttack(attacker, m, w, v, q, opts = {}) {
  const vs = sheetFor(v), ms = sheetFor(m), st = gs();
  const near = opts.melee ? E.meleeReach(m, v) : visTo(m, v);
  const setup = E.attackSetup(w, vs, v, { instances: q.shots || q.models || 1, halfInstances: q.halfShots || 0, cover: (q.coverShots || 0) > 0 && q.coverShots >= (q.shots || 0) });
  const faction = factionOf(m, ms), det = E.playerSetup(st, m.side).detachment || null;
  const attackerRules = rules?.factions?.[faction]?.army || [], detachmentRules = E.detachmentList(det).map((dn) => rules?.detachments?.[faction]?.[dn]).filter(Boolean);
  // Units attached to the attacker (a leader and its bodyguard) bring their abilities; a leader's apply while it leads.
  const group = E.attachedGroup(st, m).filter((x) => x.id !== m.id).map((x) => ({ sheet: sheetFor(x), leading: E.isLeading(st, x) })).filter((g) => g.sheet);
  if (!strats) loadStrats();
  const used = E.stratagemsUsedOn(st, E.attachedGroup(st, m).map((x) => x.id), strats || []);
  const halfRange = opts.melee ? undefined : (q.halfShots || 0) >= (q.shots || 1) ? true : !q.halfShots ? false : undefined;
  const conds = E.attackConditions({ weapon: w, attacker: m, attackerLeading: E.isLeading(st, m), target: v, attackerSheet: ms, targetSheet: vs, melee: !!opts.melee, attackerRules, detachmentRules, groupSheets: group, stratagems: used, turn: st.turn?.started ? st.turn : null, halfRange, cover: setup.cover });
  // Weapon rules the player can switch on: the common ones listed (off) on their steps, the rest under "Other rules".
  const tk = [...(vs?.keywords || v.keywords || []), ...(vs?.faction_keywords || [])];
  const options = E.weaponOptions({ melee: !!opts.melee, autoHit: !!setup.rules?.autoHit, targetKeywords: tk, have: conds });
  conds.push(...options.likely);
  return { attacker, m, w, v, q, opts, setup, near, conds, vs, others: options.others,
    set: {}, adj: {}, drop: {},
    attacks: setup.attacks, atkRoll: null, hitOn: setup.bs, critHitOn: 6, woundOn: setup.woundOn, critWoundOn: setup.critWoundOn,
    saveOn: setup.saveOn, damage: setup.damage, ignoreOn: setup.ignoreOn,
    hit: null, hitFirst: null, hitRe: [], wound: null, woundFirst: null, woundRe: [], save: null, saveFirst: null, saveRe: [], dmg: null, ignoreRoll: null, pickRe: null,
    over: {}, stat: {}, fresh: null };
}
// The engine's input for this attack: the base numbers, the rules, typed numbers, corrections, and every die rolled
// or dropped.
function attackInput(A) {
  const o = A.over;
  return { attacks: o.attacks ?? A.attacks, autoHit: !!A.setup.rules?.autoHit, bs: A.hitOn, woundOn: A.woundOn, critWoundOn: A.critWoundOn,
    saveOn: A.saveOn ?? 7, damage: A.damage, ignoreOn: A.ignoreOn, conds: A.conds,
    set: { ...A.set, ...(A.critHitOn !== 6 ? { critHit: A.critHitOn } : {}) }, adj: A.adj,
    over: { attacks: o.attacks, autoWounds: o.autoWounds, woundRolls: o.woundRolls, dev: o.dev, saveRolls: o.saveRolls, unsaved: o.unsaved },
    dice: { hit: A.hit, wound: A.wound, save: A.save, damage: A.dmg, ignore: A.ignoreRoll, ignoreDice: A.ignoreDice }, drop: A.drop, alloc: allocFor(A),
    // The characteristics the rules change: A per model (rolled totals for dice A), S against T, AP against the armour
    // save (not the invulnerable one), and D (with any half-range bonus already in it).
    weapon: { A: A.stat.A ?? A.w.A, S: A.stat.S ?? A.w.S, AP: A.stat.AP ?? A.w.AP, D: A.damage, instances: A.stat.N ?? A.setup.instances, bonus: A.setup.bonus, rolledA: A.atkTotals },
    target: { T: A.stat.T ?? A.setup.T, Sv: A.stat.Sv ?? A.setup.Sv, invuln: A.stat.Inv ?? A.setup.invuln } };
}
// The target's allocation groups (core rules 05.03) from the table as it is now, and their order: Auto unless the
// player set one. undefined when a member has no datasheet or Sv: the card then keeps one save target.
function allocFor(A) {
  const tv = units.find((x) => x.id === A.v.id) || A.v, ms = membersOf(tv).filter((v) => E.isOnTable(v));
  const groups = E.allocationGroups(ms.length ? ms : [tv], sheetFor);
  if (!groups?.length) return undefined;
  A.alloc ??= { order: null, auto: true, precision: null };
  const auto = E.autoOrder(groups), chosen = A.alloc.auto ? [] : (A.alloc.order || []).filter((id) => groups.some((g) => g.id === id));
  const precision = A.setup.rules?.precision && groups.some((g) => g.id === A.alloc.precision) ? A.alloc.precision : null;
  return { groups, order: [...chosen, ...auto.filter((id) => !chosen.includes(id))], precision, prefer: A.alloc.prefer || [] };
}
// Every step of the attack, from the engine, in the shape the views and the log read.
function attackCalc(A) {
  const steps = E.attackSteps(attackInput(A)), sh = steps.hit, sw = steps.wound, ss = steps.save, R = A.setup.rules;
  const nAtk = R.autoHit ? sh.toRoll.n : sh.count, toWound = sh.toRoll.n, auto = sh.decided.n;
  const hit = sh.rolled && (R.autoHit || sh.count > 0) ? { hits: R.autoHit ? toWound : sh.rows.hit.length + sh.rows.crit.length + sh.extra, extra: sh.extra, autoWounds: auto, toWound, crits: sh.rows.crit.length } : null;
  const dev = sw.decided.n, wounds = sw.toRoll.n, saveable = ss.need < 7;
  const failed = steps.damage.failed, devN = steps.damage.dev; // mortal wounds never exceed the unsaved count
  const split = steps.damage.split ?? E.attackDamages(failed, devN, A.damage, A.dmg);
  // An ignore-wounds roll made for a different set of wounds no longer applies.
  const ignoreFits = !!(A.ignoreRoll && split && A.ignoreRoll.saves.left.length === split.saves.length && A.ignoreRoll.dev.left.length === split.dev.length);
  const left = ignoreFits ? A.ignoreRoll.saves.left : split?.saves || [], devLeft = ignoreFits ? A.ignoreRoll.dev.left : split?.dev || [];
  const sum = (xs) => xs.reduce((x, y) => x + y, 0);
  return { steps, eff: steps.eff, nAtk, hit, critHit: sh.critOn ?? 7, critWound: sw.critOn, toWound, auto, wound: sw.rolled && sw.count > 0 ? { wounds: wounds - auto, critMortals: dev } : null,
    wounds, dev, devN, save: ss.rolled && ss.count > 0 ? { failed } : null, saveable, failed, split, left, devLeft, total: sum(left), mortal: sum(devLeft),
    hitNeed: sh.need, woundNeed: sw.need ?? 4, saveNeed: ss.need };
}
const d6s = (n) => E.rollDice(n);
// Roll a step; re-rolls in force are made straight away (the first roll is kept to show what changed). A step that
// already has dice and is short of the count keeps them and rolls only the rest.
function rollStep(A, key, st, mode) {
  const more = Array.isArray(A[key]) && A[key].length && st.short > 0;
  const d = more ? A[key].slice() : [], start = d.length;
  d.push(...d6s(more ? st.short : st.count));
  const first = more ? (A[key + "First"] || A[key]).concat(d.slice(start)) : d.slice();
  const good = (x) => x !== 1 && ((st.critOn != null && x >= st.critOn) || (st.need != null && x >= st.need));
  const re = mode && st.rerollAllowed ? d.map((x, i) => i).filter((i) => i >= start && (mode === "ones" ? d[i] === 1 : !good(d[i]))) : [];
  for (const i of re) d[i] = d6s(1)[0];
  A[key] = d; A[key + "First"] = first; A[key + "Re"] = (more ? A[key + "Re"] || [] : []).concat(re);
  if (!more) delete A.drop[key];
}
function attackRoll(A, step) {
  const c = attackCalc(A), S = c.steps;
  if (step === "attacks" && A.setup.attacksExpr) { const rs = Array.from({ length: A.stat.N ?? A.setup.instances }, () => E.rollExpr(A.setup.attacksExpr)); A.atkRoll = rs.flatMap((r) => r.dice); A.atkTotals = rs.map((r) => r.total); A.attacks = rs.reduce((n, r) => n + r.total, 0) + (A.setup.bonus || 0); delete A.over.attacks; }
  if (step === "hit") { rollStep(A, "hit", S.hit, c.eff.rerollHit); delete A.over.woundRolls; delete A.over.autoWounds; }
  if (step === "wound") { rollStep(A, "wound", S.wound, c.eff.rerollWound); delete A.over.saveRolls; delete A.over.dev; }
  if (step === "save") { rollStep(A, "save", S.save, null); delete A.over.unsaved; }
  if (step === "damage") { A.dmg = Array.from({ length: c.failed + c.devN }, () => E.rollExpr(A.damage)); A.ignoreRoll = null; }
  if (step === "ignoreOn" && c.split) A.ignoreRoll = { saves: E.applyIgnoreWounds(c.split.saves, A.ignoreOn), dev: E.applyIgnoreWounds(c.split.dev, A.ignoreOn) };
  A.fresh = step; A.pickRe = null;
}
// Tap a die: in re-roll mode it is re-rolled (each die once); otherwise its value steps up by one.
function tapDie(A, key, i, nv, redraw) {
  if (A.pickRe === key) {
    const r = E.rerollDie({ dice: A[key], first: A[key + "First"], re: A[key + "Re"] }, i, d6s(1)[0]);
    if (!r) return toast("That die has already been re-rolled.");
    A[key] = r.dice; A[key + "First"] = r.first; A[key + "Re"] = r.re;
  } else A[key][i] = nv;
  redraw();
}
const rerollBtn = (A, key, redraw) => btn(A.pickRe === key ? "✓ Done re-rolling" : "Re-roll dice…", () => { A.pickRe = A.pickRe === key ? null : key; redraw(); },
  { cls: A.pickRe === key ? "primary" : "", title: "Then tap each die to re-roll it" });
const rerollHint = (A, key) => (A.pickRe === key ? el("span", { class: "muted", style: "font-size:11px" }, "Tap the dice to re-roll; each die once.") : null);
// "Other rules…": the weapon rules not listed, to switch on for this attack (they join the step they change).
function otherRules(A, redraw) {
  const left = (A.others || []).filter((o) => !A.conds.some((c) => c.id === o.id));
  if (!left.length) return null;
  const sel = el("select", { title: "Switch on another weapon rule for this attack" }, el("option", { value: "" }, "Other rules…"), left.map((o) => el("option", { value: o.id, title: o.summary }, o.label)));
  sel.onchange = () => { const o = left.find((x) => x.id === sel.value); if (o) { A.conds.push({ ...o, on: true }); redraw(); } };
  return sel;
}
function openAttack(shooterUnit, m, w, v, q, opts = {}) {
  const A = newAttack(shooterUnit, m, w, v, q, opts);
  return openAttackCard(A);
}
const attackBack = (A) => (A.opts.melee ? openFightCard(A.attacker) : openShootCard(A.attacker));
/* ---------- the attack card: one fixed-height card over the bottom of the board ----------
   One step at a time (hit, wound, save, damage, as the engine lists them). Before a step's roll: the rules for that
   step, each with a switch and a description that opens in place; the target as a sum; the dice count; Roll. After
   it: the rules fold to one line, the dice sort into miss / hit / crit, and two counters carry the result forward.
   Every number can be corrected, every die changed, re-rolled or dropped; the card's height never changes. */
document.head.append(el("style", {}, `#attackCard{position:absolute;left:50%;transform:translateX(-50%);bottom:8px;z-index:9;width:min(96%,560px);height:min(560px,calc(100% - 16px));
display:flex;flex-direction:column;gap:6px;box-sizing:border-box;padding:10px 12px;border-radius:14px;background:#12202af7;border:2px solid #3a4c57;color:#e8f1f6;font:14px system-ui;box-shadow:0 10px 40px #000a}
#attackCard .ac-head{display:flex;align-items:center;gap:6px}#attackCard .ac-title{font:800 15px system-ui;flex:1;min-width:0}#attackCard .ac-title .wpn{font-size:18px}#attackCard .ac-title .tgt{font-size:18px;color:#ffd45c}
#attackCard .ac-vs{display:flex;align-items:flex-start;gap:10px}#attackCard .ac-vs .col{display:flex;flex-direction:column;min-width:0;flex:1}#attackCard .ac-vs .arr{padding-top:2px;color:#9fb6c3}#attackCard .ac-vs .stat{font:800 18px system-ui;margin-top:2px}#attackCard .ac-vs .tot{font-size:14px;color:#9fb6c3}#attackCard .ac-box.big,#attackCard input.big{font-size:20px;min-width:1.6em;text-align:center}#attackCard input.big{width:3em}#attackCard .ac-title small{display:block;font-weight:400;color:#9fb6c3;font-size:12px}
#attackCard .ac-d6{display:flex;align-items:center;gap:4px;border:1px solid #9fd3ff;border-radius:9px;padding:2px 3px;background:#1b2c36}#attackCard .ac-d6 button{border:none;background:none;color:#fff;font-weight:800;padding:2px 6px}
#attackCard .ac-d6 .r{min-width:24px;height:24px;border-radius:5px;background:#ffd45c;color:#111;font:800 14px system-ui;display:grid;place-items:center}#attackCard .ac-d6 .r:empty{background:#2b3d48}
#attackCard .ac-steps{display:flex;gap:4px}#attackCard .ac-steps button{flex:1;font:700 11px system-ui;padding:3px;border-radius:6px;background:#1b2c36;color:#8fb0c2;border:none}#attackCard .ac-steps button.cur{background:#226c89;color:#fff}#attackCard .ac-steps button:disabled{opacity:.4}
#attackCard .ac-lbl{font:700 10.5px system-ui;letter-spacing:.08em;text-transform:uppercase;color:#8fb0c2}
#attackCard .ac-rules{height:170px;flex:none;overflow-y:auto;border:1px solid #ffffff1a;border-radius:8px;padding:3px}
#attackCard .ac-warn{color:#ffd45c;font-size:12px;padding:2px 6px;border:1px solid #ffd45c55;border-radius:6px;margin:2px 0}#attackCard .ac-groups{border:1px solid #ffffff1a;border-radius:8px;padding:3px 6px;margin:2px 0}#attackCard .ac-gh{display:flex;gap:6px;align-items:center;font:700 11px system-ui;color:#8fb0c2}#attackCard .ac-gh span{flex:1}
#attackCard .ac-grp{display:flex;gap:6px;align-items:center;flex-wrap:wrap;padding:2px 0;font-size:12px}#attackCard .ac-gd{display:inline-flex;flex-direction:column;align-items:center;margin:0 2px}#attackCard .ac-gd small{font:700 10px system-ui}#attackCard .ac-gd.miss small{color:#ff8080}#attackCard .ac-gd.hit small{color:#5cff8a}#attackCard .ac-gd.spare{opacity:.5}
#attackCard .ac-rule{display:flex;align-items:center;gap:8px;padding:4px 6px;border-radius:7px;margin:2px 0;border:1px solid var(--src);border-left-width:4px}#attackCard .ac-rule.src-core{--src:#8a99a6aa}#attackCard .ac-rule.src-army{--src:#e3b341}#attackCard .ac-rule.src-detachment{--src:#b48cff;border-style:dashed;border-left-style:solid}#attackCard .ac-rule.src-ability{--src:#4fb6e0}#attackCard .ac-rule.src-stratagem{--src:#ff7a59}#attackCard .ac-rule.on{background:#1f3a2c}#attackCard .ac-rule.hint{opacity:.6}
#attackCard .ac-sw{width:28px;height:15px;border-radius:9px;background:#4a5a64;position:relative;flex:none;border:none;padding:0}#attackCard .ac-sw::after{content:"";position:absolute;left:2px;top:2px;width:11px;height:11px;border-radius:50%;background:#12202a}
#attackCard .ac-sw.on{background:#5cff8a}#attackCard .ac-sw.on::after{left:auto;right:2px}
#attackCard .ac-rn{flex:1;text-decoration:underline dotted;cursor:pointer;min-width:0}#attackCard .ac-fx{font:700 12px ui-monospace,monospace;color:#ffd45c;white-space:nowrap}#attackCard .ac-src{font-size:11px;color:#8fb0c2}
#attackCard .ac-inl{margin:0 0 4px 36px;padding:6px 8px;background:#1b2c36;border-left:3px solid #ffd45c;border-radius:6px;font-size:12px}
#attackCard .ac-more{display:flex;gap:6px;align-items:center;padding:4px 6px}#attackCard .ac-more select{max-width:60%}
#attackCard .ac-strip{font-size:12px;color:#cfe3ee;padding:5px 8px;border:1px solid #ffffff1a;border-radius:8px;cursor:pointer;white-space:nowrap;overflow:hidden;text-overflow:ellipsis;flex:none}
#attackCard .ac-line{display:flex;align-items:center;gap:6px;padding:5px 8px;border:1px solid #ffffff22;border-radius:8px;font:600 14px ui-monospace,monospace;flex-wrap:wrap;flex:none}
#attackCard .ac-box{font:800 17px system-ui;background:#ffd45c;color:#111;border-radius:6px;padding:0 8px;cursor:pointer}#attackCard .ac-box.crit{background:#fff}#attackCard .ac-line input{width:52px}
#attackCard .ac-line button{padding:2px 8px}#attackCard .ac-roll{margin-left:auto;background:#226c89;border:1px solid #9fd3ff;color:#fff;border-radius:8px;padding:5px 12px;font:800 14px system-ui}
#attackCard .ac-zone{flex:1;min-height:0;border:1px solid #ffffff1a;border-radius:8px;padding:6px;overflow:auto;display:flex;flex-direction:column;gap:6px}
#attackCard .ac-bk{display:flex;align-items:center;gap:6px;padding:4px;border-radius:8px}#attackCard .ac-bk .n{width:62px;font:800 13px system-ui;flex:none}#attackCard .ac-bk .dice{display:flex;gap:4px;flex-wrap:wrap;flex:1}
#attackCard .die{width:26px;height:26px;border-radius:6px;display:grid;place-items:center;font:800 14px system-ui;cursor:pointer;user-select:none;background:#2b3d48;color:#cfe3ee}
#attackCard .miss{background:#2a1e22}#attackCard .miss .die{background:#3a2b30;color:#c99}#attackCard .hit{background:#163323}#attackCard .hit .die{background:#1f5a3a;color:#fff}
#attackCard .crit{background:#3a3214;border:1px solid #ffd45c}#attackCard .crit .die{background:#ffd45c;color:#111}#attackCard .die.extra{background:#1f5a3a;color:#fff;box-shadow:inset 0 0 0 2px #ffd45c;cursor:default}
#attackCard .drop .die{opacity:.5;text-decoration:line-through}#attackCard .die.re{outline:2px solid #9fd3ff}#attackCard .die.pick{outline:2px dashed #ffd45c}
#attackCard .ac-crits{font:700 12px system-ui;color:#ffd45c}#attackCard .ac-crits u{text-decoration:underline dotted;cursor:pointer}
#attackCard .ac-tally{display:flex;gap:8px;border-top:1px solid #ffffff1a;padding-top:6px}#attackCard .ac-t{flex:1;display:flex;flex-direction:column;align-items:center;background:#1b2c36;border-radius:8px;padding:4px}
#attackCard .ac-t .adj{display:flex;align-items:center;gap:6px}#attackCard .ac-t b{font:800 22px system-ui;color:#5cff8a}#attackCard .ac-t span{font:700 12px system-ui}#attackCard .ac-t button{padding:0 8px}
#attackCard .ac-next{flex:none;background:#1f5a3a;border:1px solid #5cff8a;color:#fff;border-radius:8px;padding:6px;font:800 14px system-ui}#attackCard .ac-next:disabled{opacity:.5}
#attackCard .ac-x{border:none;background:none;color:#cfe3ee;font-size:18px;padding:0 4px}`));

const onStep = (x, key) => (x.steps?.length ? x.steps : [x.step]).includes(key); // a rule changing two characteristics shows on both steps
const SOURCE_NAME = { core: "Core rule", army: "Army rule", detachment: "Detachment rule", ability: "Unit ability", stratagem: "Stratagem" };
const STEP_LABEL = { hit: "Hit", wound: "Wound", save: "Save", damage: "Damage" };
const COUNTER_LABEL = { wounds: "Wounds", woundRolls: "Wound rolls", unsaved: "Unsaved", saveRolls: "Save rolls", damageRolls: "Damage rolls", dealt: "Damage dealt", ignored: "Ignored" };
// The A.over key each counter corrects (none: the counter follows from the others).
const COUNTER_OVER = { hit: { decided: "autoWounds", toRoll: "woundRolls" }, wound: { decided: "dev", toRoll: "saveRolls" }, save: { decided: "unsaved" } };
const ruleFx = (c) => {
  const e = c.effect || {}, sg = (v) => (v > 0 ? "+" : "") + v, out = [];
  if (e.autoHit) out.push("auto hits");
  if (e.snapShot) out.push("6s only");
  if (e.ignoreCover) out.push("no cover");
  if (e.hitOn) out.push("−" + e.hitOn + " BS");
  if (e.hit) out.push(sg(e.hit) + " hit"); if (e.wound) out.push(sg(e.wound) + " wound"); if (e.save) out.push(sg(e.save) + " save");
  if (e.rerollHit) out.push("re-roll " + (e.rerollHit === "ones" ? "1s" : "fails")); if (e.rerollWound) out.push("re-roll " + (e.rerollWound === "ones" ? "1s" : "fails"));
  if (e.critExtraHits) out.push("crit +" + e.critExtraHits + " hit"); if (e.critAutoWound) out.push("crit wounds"); if (e.critMortals) out.push("crit → mortal");
  if (e.critHit) out.push("crit " + e.critHit + "+"); if (e.critWound) out.push("crit " + e.critWound + "+");
  for (const [k, xs] of Object.entries(e.chars || {})) for (const x of xs) out.push(charOp(k, x));
  return out.join(", ");
};
// A characteristic change as the rules say it: "+1 A", "-1 D", "½ D". AP changes read as the rule words them ("+1 AP").
const charOp = (k, x) => (x.op === "add" ? "+" + x.v + " " + k : x.op === "sub" ? "−" + x.v + " " + k : x.op === "mul" ? "×" + x.v + " " + k : x.op === "div" ? (x.v === 2 ? "½ " + k : k + " ÷" + x.v) : k + " " + x.v);
/* A characteristic as a sum, from a step's char ({key, base, parts, value}): "A 2 +1 = 3", "S 4 +2 = 6",
   "AP -1 −1 = -2" (the engine holds AP as penetration: 1 for AP -1), "D D3 −1" (dice: changed per roll). */
function charSum(ch, baseEl) {
  if (!ch) return null;
  const ap = ch.key === "AP", show = (n) => (typeof n !== "number" ? n : ap ? String(n ? -n : 0) : String(n));
  const part = (p) => {
    const sign = ap ? (p.op === "add" ? "−" : p.op === "sub" ? "+" : "") : p.op === "add" ? "+" : p.op === "sub" ? "−" : "";
    return el("span", { title: p.label }, " " + (sign ? sign + p.v : p.op === "mul" ? "×" + p.v : p.op === "div" ? "÷" + p.v : "set " + show(p.v)));
  };
  return el("span", { class: "ac-char", title: ch.parts.map((p) => p.label).join(" · ") }, ch.key + " ", baseEl ?? show(ch.base), ch.parts.map(part), ch.value != null ? " = " + show(ch.value) : "");
}
function openAttackCard(A) {
  document.querySelector("dialog.hud")?.close();
  document.getElementById("attackCard")?.remove();
  const box = el("div", { id: "attackCard" });
  document.getElementById("boardArea")?.append(box);
  A.ui = A.ui || { step: "hit", open: new Set(), more: false, folded: true, pickDrop: null, d6: null };
  const close = () => box.remove();
  const draw = () => {
    const c = attackCalc(A), S = c.steps, ui = A.ui, step = ui.step;
    const firstOpen = S.order.findIndex((k) => k !== "damage" && !S[k].rolled), [left, right] = statsFor(step, S);
    const head = el("div", { class: "ac-head" },
      el("div", { class: "ac-title" }, el("small", {}, A.m.name + " · " + (A.setup.attacksExpr && A.attacks == null ? A.setup.attacksExpr + " attacks" : c.nAtk + " attacks")),
        el("div", { class: "ac-vs" }, el("div", { class: "col" }, el("span", { class: "wpn" }, A.w.name), left), el("span", { class: "arr" }, "→"),
          el("div", { class: "col" }, el("span", { class: "tgt" }, A.v.name), right))),
      el("div", { class: "ac-d6", title: "A die of its own, not part of the attack (logged)" },
        btn("🎲 D6", () => { ui.d6 = E.rollDice(1)[0]; logDice([ui.d6]); draw(); }), el("span", { class: "r" }, ui.d6 ?? "")),
      el("button", { class: "ac-x", title: "Close", onclick: () => { close(); attackBack(A); } }, "✕"));
    const strip = el("div", { class: "ac-steps" }, S.order.map((k, i) => el("button", { class: k === step ? "cur" : "", disabled: firstOpen >= 0 && i > firstOpen,
      onclick: () => { ui.step = k; ui.folded = true; draw(); } }, STEP_LABEL[k] || k)));
    box.replaceChildren(head, strip, ...(step === "damage" ? damageParts(c) : stepParts(c, step)));
  };
  // The rules for one step: a switch, the name (tap for its text, in place), what it does.
  // Under snap shooting, hit crits and hit re-rolls are off unless the player forces a rule back on.
  const snapOn = () => A.conds.some((x) => x.on && x.effect?.snapShot);
  const snapped = (x) => x.step === "hit" && !x.effect?.snapShot && ["critExtraHits", "critAutoWound", "critHit", "rerollHit"].some((k) => x.effect?.[k]) && snapOn();
  const coverIgnored = (x) => x.id === "cover" && A.conds.some((c) => c.on && c.effect?.ignoreCover);
  const isOn = (x) => x.on && (!snapped(x) || !!x.force) && !coverIgnored(x);
  const flip = (x) => { if (x.effect?.autoHit) return; // the weapon's own keyword: always applies
    if (snapped(x)) { if (isOn(x)) x.force = false; else { x.on = true; x.force = true; } } else x.on = !x.on; draw(); };
  const rulesBox = (key) => {
    const cs = A.conds.filter((x) => onStep(x, key)), ui = A.ui;
    const shown = ui.more ? cs : cs.slice(0, 5), rest = cs.length - shown.length;
    const rows = [];
    for (const x of shown) {
      const fx = ruleFx(x), reminder = !fx;
      const lit = isOn(x), why = coverIgnored(x) && x.on ? "off: cover ignored" : snapped(x) && !lit ? "off: snap shooting" : null;
      rows.push(el("div", { class: "ac-rule src-" + E.ruleSource(x.kind) + (lit ? " on" : "") + (reminder ? " hint" : ""), title: SOURCE_NAME[E.ruleSource(x.kind)] },
        el("button", { class: "ac-sw" + (lit ? " on" : ""), title: lit ? "Applied: tap to switch off" : why ? "Off under snap shooting: tap to apply it anyway" : "Tap to switch on", onclick: () => flip(x) }),
        el("span", { class: "ac-rn", onclick: () => { ui.open.has(x.id) ? ui.open.delete(x.id) : ui.open.add(x.id); draw(); } }, x.label.split(" — ")[0] + (ui.open.has(x.id) ? " ▾" : "")),
        why ? el("span", { class: "ac-src" }, why) : reminder ? el("span", { class: "ac-src" }, "reminder") : el("span", { class: "ac-fx" }, fx)));
      if (ui.open.has(x.id)) rows.push(el("div", { class: "ac-inl" }, x.summary || x.label, x.when ? el("div", { class: "ac-src" }, "Check: " + x.when) : null,
        el("div", { class: "ac-src" }, "From " + x.source + (x.kind ? " (" + x.kind + ")" : "") + " · ", el("a", { href: "#", onclick: (ev) => { ev.preventDefault(); openRule(x.source); } }, "full rule"))));
    }
    if (!cs.length) rows.push(el("div", { class: "ac-src", style: "padding:6px" }, "No rules found for this step."));
    rows.push(el("div", { class: "ac-more" }, rest > 0 ? btn("More… (" + rest + ")", () => { ui.more = true; draw(); }) : ui.more && cs.length > 5 ? btn("Fewer", () => { ui.more = false; draw(); }) : null,
      key === "hit" || key === "wound" ? otherRules(A, draw) : null));
    return el("div", { class: "ac-rules" }, rows);
  };
  const foldedLine = (key) => {
    const cs = A.conds.filter((x) => onStep(x, key)), on = cs.filter((x) => isOn(x) && ruleFx(x)), rem = cs.filter((x) => !ruleFx(x)).length;
    return el("div", { class: "ac-strip", onclick: () => { A.ui.folded = false; draw(); } }, "▸ " + (on.map((x) => x.label.split(":")[0].split(" — ")[0] + " " + ruleFx(x)).join(" · ") || "No rules applied") + (rem ? " · " + rem + " reminder" + (rem > 1 ? "s" : "") : ""));
  };
  // A number in a box: tap to type it.
  const typed = (value, cls, title, onSet) => {
    const b = el("span", { class: "ac-box" + (cls ? " " + cls : ""), title }, value);
    b.onclick = () => { const i = el("input", { type: "number", min: 2, max: 7, value: String(value).replace(/\D/g, "") }); i.onchange = () => { onSet(i.value === "" ? null : Number(i.value)); draw(); }; b.replaceWith(i); i.focus(); };
    return b;
  };
  // The weapon's Damage, typed over: a number or dice ("D3", "D6+1"); empty restores the weapon's own.
  const typedDamage = () => {
    const b = el("span", { class: "ac-box", title: "Tap to type the Damage (a number, or dice like D3 or D6+1)" }, A.damage);
    b.onclick = () => {
      const i = el("input", { type: "text", value: A.damage, size: 5 });
      i.onchange = () => {
        const v = i.value.trim().toUpperCase();
        if (!v) A.damage = A.setup.damage; else if (E.parseDice(v)) A.damage = v; else toast("Damage must be a number or dice like D3 or D6+1.");
        A.dmg = null; A.ignoreDice = null; A.ignoreRoll = null; draw();
      };
      b.replaceWith(i); i.focus();
    };
    return b;
  };
  // A characteristic typed over the profile (empty restores it), as a big box: the weapon's S, A, AP and how many
  // models fire it (N); the target's T, Sv and invulnerable save (Inv). Numbers only: a dice A stays as rolled.
  const STAT = { S: ["the weapon's Strength", () => A.w.S], T: ["the target's Toughness", () => A.setup.T], N: ["how many models fire this weapon", () => A.setup.instances],
    A: ["the weapon's Attacks per model", () => A.w.A], Sv: ["the target's save", () => A.setup.Sv], Inv: ["the target's invulnerable save", () => A.setup.invuln], AP: ["the weapon's AP", () => A.w.AP] };
  const typedStat = (key) => {
    const [what, ownOf] = STAT[key], own = ownOf(), cur = A.stat[key] ?? own;
    const show = (v) => (v == null || v === "" ? "–" : (key === "Sv" || key === "Inv") && /^\d+$/.test(String(v)) ? v + "+" : String(v));
    const b = el("span", { class: "ac-box big", title: "Tap to type " + what + " (empty restores " + show(own) + ")" }, show(cur));
    b.onclick = () => {
      const i = el("input", { type: "text", inputmode: "numeric", value: String(cur ?? "").replace(/\+$/, ""), class: "big" });
      i.onchange = () => {
        const t = i.value.trim().replace("−", "-"), n = parseInt(t, 10);
        if (!t) delete A.stat[key];
        else if (!Number.isFinite(n)) return toast("Type a number.");
        else A.stat[key] = key === "AP" ? -Math.abs(n) : Math.max(key === "Sv" || key === "Inv" ? 2 : 1, n);
        draw();
      };
      b.replaceWith(i); i.focus();
    };
    return b;
  };
  // Under the weapon its Strength, under the target its Toughness: each typeable, each a sum when rules change it.
  const sPart = (st) => el("div", { class: "stat" }, st.char ? charSum(st.char, typedStat("S")) : ["S ", typedStat("S")]);
  const tPart = (st) => el("div", { class: "stat" }, st.charT ? charSum(st.charT, typedStat("T")) : ["T ", typedStat("T")]);
  // What sits under the weapon (left) and the target (right) on each tab: Hit — the models firing the weapon | A each
  // and the total; Wound and Damage — S | T; Save — Sv and invulnerable save (by group when the unit has groups) | AP.
  const statsFor = (step, S) => {
    if (step === "hit") {
      const h = S.hit, n = A.stat.N ?? A.setup.instances, total = A.setup.rules?.autoHit ? h.toRoll.n : h.count;
      const known = !(A.setup.attacksExpr && A.attacks == null && A.over.attacks == null && A.stat.A == null);
      return [el("div", { class: "stat" }, typedStat("N"), n === 1 ? " model" : " models"),
        el("div", { class: "stat" }, h.char ? charSum(h.char, typedStat("A")) : ["A ", typedStat("A")], el("span", { class: "tot" }, " · " + (known ? total : "?") + " attacks"))];
    }
    if (step === "save") {
      const sv = S.save;
      return [el("div", { class: "stat" }, sv.groups ? "Sv by group" : ["Sv ", typedStat("Sv"), " / Inv ", typedStat("Inv")]),
        el("div", { class: "stat" }, sv.char ? charSum(sv.char, typedStat("AP")) : ["AP ", typedStat("AP")])];
    }
    return [sPart(S.wound), tPart(S.wound)];
  };
  const targetLine = (c, key, st, after) => {
    const base = key === "hit" ? "BS " + (A.hitOn ?? "?") + "+"
      : key === "wound" ? "Wound on"
      : st.groups ? "Best save in the unit" // each group's own target is in the list below; − / + and a typed number change every group's armour save
      : st.invuln ? "Save on (invulnerable, ignores AP)" : "Save on"; // Sv, Inv and AP are in the title
    const setKey = key, critKey = key === "hit" ? "critHit" : "critWound";
    if (key === "hit" && A.setup.rules?.autoHit) return el("div", { class: "ac-line" }, "Hits automatically" + (st.rolled ? " · " + st.toRoll.n + " hits" : ""));
    const need = st.need == null ? "?" : st.need >= 7 ? "no save" : st.need + "+";
    return el("div", { class: "ac-line" }, after ? "Need" : base,
      after ? null : st.parts.map((p) => el("span", { title: p.label }, (p.delta > 0 ? "+" : "−") + Math.abs(p.delta))),
      "=", typed(need, "", "Tap to type the number", (v) => { if (v == null) delete A.set[setKey]; else A.set[setKey] = v; }),
      st.fixed ? el("span", { class: "ac-src" }, "(fixed)") : st.capped ? el("span", { class: "ac-src" }, "(max ±1)") : null,
      btn("−", () => { A.adj[key] = (A.adj[key] ?? 0) - 1; draw(); }, { title: key === "save" ? "One easier armour save (an invulnerable save is never modified)" : "One easier" }),
      btn("+", () => { A.adj[key] = (A.adj[key] ?? 0) + 1; draw(); }, { title: key === "save" ? "One harder armour save (an invulnerable save is never modified)" : "One harder" }),
      st.critOn != null ? ["crit on", typed(st.critOn, "crit", "Tap to type the crit number", (v) => { if (v == null) delete A.set[critKey]; else A.set[critKey] = v; })] : null,
      after ? el("span", { style: "margin-left:auto;display:flex;gap:4px" }, st.rerollAllowed ? rerollBtn(A, key, draw) : btn("No re-rolls", null, { disabled: true, title: "Re-rolls are not allowed here (snap shooting)" }), btn(A.ui.pickDrop === key ? "✓ Done" : "Drop dice…", () => { A.ui.pickDrop = A.ui.pickDrop === key ? null : key; A.pickRe = null; draw(); }, { title: "Tap dice to drop them or bring them back" })) : null);
  };
  const tapOne = (key, i, v) => {
    if (A.ui.pickDrop === key) {
      const st = attackCalc(A).steps[key], cur = new Set(st.dropped);
      cur.has(i) ? cur.delete(i) : cur.add(i); A.drop[key] = [...cur].sort((a, b) => a - b); draw(); return;
    }
    tapDie(A, key, i, (v % 6) + 1, draw);
  };
  const dieEl = (key, i, extraCls = "") => { const v = A[key][i], re = (A[key + "Re"] || []).includes(i);
    return el("span", { class: "die" + (re ? " re" : "") + (A.ui.pickDrop === key || A.pickRe === key ? " pick" : "") + extraCls, title: re ? "Re-rolled from " + A[key + "First"]?.[i] : "Tap to change", onclick: () => tapOne(key, i, v) }, String(v)); };
  const rowsFor = (key, st) => {
    const out = [], names = key === "save" ? { miss: "Failed", hit: "Saved" } : { miss: "Miss", hit: key === "wound" ? "Wound" : "Hit", crit: "Crit" };
    if (st.rows.unsorted?.length) out.push(el("div", { class: "ac-bk" }, el("span", { class: "n" }, "Rolled " + st.rows.unsorted.length),
      el("div", { class: "dice" }, st.rows.unsorted.map((i) => dieEl(key, i))), el("span", { class: "ac-src" }, "type the target number to sort them")));
    for (const r of key === "save" ? ["miss", "hit"] : ["miss", "hit", "crit"]) {
      const idx = st.rows[r], extra = r === "hit" ? st.extra : 0;
      out.push(el("div", { class: "ac-bk " + r }, el("span", { class: "n" }, names[r] + " " + (idx.length + extra)),
        el("div", { class: "dice" }, idx.map((i) => dieEl(key, i)), Array.from({ length: extra }, () => el("span", { class: "die extra", title: "An extra hit from a crit" }, "✓")))));
    }
    if (st.dropped.length) out.push(el("div", { class: "ac-bk drop" }, el("span", { class: "n" }, "Dropped " + st.dropped.length),
      el("div", { class: "dice" }, st.dropped.map((i) => dieEl(key, i))), el("span", { class: "ac-src" }, st.suggested ? "suggested: tap Drop dice… to change" : "")));
    if (st.critRules.length && key !== "save") out.push(el("div", { class: "ac-crits" }, "Crits: ", st.critRules.flatMap((n, k) => [k ? " · " : "", el("u", { onclick: () => openRule(n.split(":")[0]) }, n.split(" — ")[0])])));
    return out;
  };
  const tally = (key, st) => el("div", { class: "ac-tally" }, ["decided", "toRoll"].map((w) => {
    const ov = COUNTER_OVER[key]?.[w], n = st[w].n;
    return el("div", { class: "ac-t" }, el("div", { class: "adj" }, ov ? btn("−", () => { A.over[ov] = Math.max(0, n - 1); draw(); }) : null, el("b", {}, n), ov ? btn("+", () => { A.over[ov] = n + 1; draw(); }) : null),
      el("span", {}, COUNTER_LABEL[st[w].key] || st[w].key));
  }));
  // The Save step's allocation groups, in order, with Auto, the order picker and (for a precision weapon) the switch.
  const needText = (g) => (g.invuln != null && g.invuln <= g.need ? "InSv " + g.invuln + "+ (ignores AP)"
    : (g.need >= 7 ? "no armour save" : "Sv " + g.Sv + "+ → " + g.need + "+") + (g.invuln != null ? " · InSv " + g.invuln + "+" : ""));
  // The order (and a precision choice) is declared before the save rolls: once the dice are rolled it is fixed.
  const groupList = (st) => { const declared = Array.isArray(A.save) && A.save.length > 0, fixedT = "The order was declared before the save rolls"; return el("div", { class: "ac-groups" },
    el("div", { class: "ac-gh" }, el("span", {}, "Allocation order" + (declared ? " (declared)" : "")),
      btn(A.alloc?.auto !== false ? "Auto ✓" : "Auto", () => { A.alloc.auto = true; draw(); }, { title: declared ? fixedT : "A legal order that favours the target", disabled: declared }),
      btn("Change order", () => { close(); startOrderPick(A, st.groups); }, { title: declared ? fixedT : "Tap models on the board in the order their groups take attacks", disabled: declared })),
    st.groups.map((g, i) => {
      const lost = g.models.reduce((n, m) => n + (m.max - m.wounds), 0);
      return el("div", { class: "ac-grp" }, el("b", {}, (i + 1) + "."), el("span", {}, g.label + (g.character ? " (character)" : "") + " ×" + g.models.length + " · W" + g.W),
        el("span", { class: "ac-src" }, needText(g) + (lost ? " · " + lost + " lost" : "")),
        A.setup.rules?.precision && g.character ? el("button", { class: "ac-sw" + (A.alloc.precision === g.id ? " on" : ""), title: declared ? fixedT : "Precision: this character's group takes the attacks first",
          disabled: declared, onclick: () => { A.alloc.precision = A.alloc.precision === g.id ? null : g.id; draw(); } }) : null);
    })); };
  // The save dice lowest first, each tagged with its group's number and whether it was saved.
  const sortedRows = (st) => {
    const num = Object.fromEntries(st.groups.map((g, i) => [g.id, i + 1]));
    return [el("div", { class: "ac-bk" }, el("span", { class: "n" }, "Lowest first"),
      el("div", { class: "dice" }, st.sorted.map((x) => el("span", { class: "ac-gd " + (x.group == null ? "spare" : x.saved ? "hit" : "miss"),
        title: x.group == null ? "No models left" : (x.saved ? "Saved" : "Failed") + " · group " + num[x.group] }, dieEl("save", x.at), el("small", {}, x.group == null ? "–" : num[x.group] + (x.saved ? "✓" : "✗")))))),
      st.dropped.length ? el("div", { class: "ac-bk drop" }, el("span", { class: "n" }, "Dropped " + st.dropped.length), el("div", { class: "dice" }, st.dropped.map((i) => dieEl("save", i)))) : null];
  };
  const COUNT_OVER = { hit: "attacks", wound: "woundRolls", save: "saveRolls" };
  const stepParts = (c, key) => {
    const st = c.steps[key], has = Array.isArray(A[key]) && A[key].length > 0, ui = A.ui, out = [];
    const after = has && ui.folded;
    if (!after) out.push(el("div", { class: "ac-lbl" }, "Rules for the " + STEP_LABEL[key].toLowerCase() + " roll"), rulesBox(key));
    else out.push(foldedLine(key));
    // Snap shooting's limits, as warnings: the table doesn't stop the attack.
    if (key === "hit" && c.eff.snapShot && !A.opts.melee) for (const w of E.snapShotWarnings({ distance: E.unitDistance(A.attacker, A.v), targets: shooter?.id === A.attacker.id ? shooter.targets.length : 1 }))
      out.push(el("div", { class: "ac-warn" }, "⚠ " + w));
    if (key === "hit" && st.char) out.push(el("div", { class: "ac-line" }, charSum(st.char), el("span", { class: "ac-src" }, "per model")));
    out.push(targetLine(c, key, st, after));
    if (key === "save" && st.groups) out.push(groupList(st));
    const needAtk = key === "hit" && A.setup.attacksExpr && A.attacks == null && A.over.attacks == null && A.stat.A == null;
    if (key === "hit" && A.setup.rules?.autoHit && needAtk) out.push(el("div", { class: "ac-line" }, "Attacks",
      el("button", { class: "ac-roll", onclick: () => { attackRoll(A, "attacks"); draw(); } }, "Roll attacks (" + A.setup.attacksExpr + ")")));
    if (!(key === "hit" && A.setup.rules?.autoHit)) {
      const ov = COUNT_OVER[key];
      out.push(el("div", { class: "ac-line" }, "Dice", btn("−", () => { A.over[ov] = Math.max(0, st.count - 1); draw(); }), el("b", {}, st.count), btn("+", () => { A.over[ov] = st.count + 1; draw(); }),
        needAtk ? el("button", { class: "ac-roll", onclick: () => { attackRoll(A, "attacks"); draw(); } }, "Roll attacks (" + A.setup.attacksExpr + ")")
          : key === "save" && st.need >= 7 ? el("span", { class: "ac-src", style: "margin-left:auto" }, "no save possible")
          : has ? el("button", { class: "ac-roll", disabled: !st.count, onclick: () => { attackRoll(A, key); ui.folded = true; ui.pickDrop = null; draw(); } },
            st.short ? "Roll " + st.short + " more" : "Roll again") : null));
    }
    out.push(el("div", { class: "ac-zone" }, has || st.rolled ? [...(has ? (key === "save" && st.sorted ? sortedRows(st) : rowsFor(key, st)) : []), rerollHint(A, key), tally(key, st)] : el("div", { class: "ac-src" }, "Dice land here.")));
    const i = c.steps.order.indexOf(key), nk = c.steps.order[i + 1];
    const auto = key === "hit" && A.setup.rules?.autoHit; // no hit roll: the button carries the hits on, and the player rolls to wound
    const go = () => { ui.step = nk; ui.folded = true; ui.more = false; draw(); }; // the next step's dice are rolled there
    const b = E.stepButton(c.steps, key, { has, autoHit: auto });
    const roll = () => { attackRoll(A, key); ui.folded = true; ui.pickDrop = null; draw(); };
    out.push(el("button", { class: "ac-next", disabled: b.disabled, onclick: b.act === "roll" ? roll : go }, b.label));
    return out;
  };
  // With allocation groups: which model takes each failed save and each mortal wound, applied exactly as shown.
  const groupedDamage = (c) => {
    const d = c.steps.damage, res = c.steps.save.resolution, gs = c.steps.save.groups, out = [], fixed = E.diceFixed(A.damage) != null;
    const num = Object.fromEntries(gs.map((g, i) => [g.id, i + 1])), slain = res.slain.length;
    if (A.conds.some((x) => onStep(x, "damage"))) out.push(el("div", { class: "ac-lbl" }, "Rules for the damage"), rulesBox("damage"));
    out.push(el("div", { class: "ac-line" }, "Damage ", typedDamage(), d.char ? [" → ", charSum(d.char)] : null, " per unsaved wound",
      !fixed && A.dmg?.length ? el("button", { class: "ac-roll", onclick: () => { A.dmg = null; A.ignoreDice = null; draw(); } }, "Roll again") : null));
    if (A.ignoreOn) out.push(el("div", { class: "ac-line" }, "Ignore wounds on", typed(A.ignoreOn + "+", "", "Tap to type it", (v) => { A.ignoreOn = v; A.ignoreDice = null; })));
    const p = d.pending;
    if (p?.damage) out.push(el("div", { class: "ac-line" }, el("button", { class: "ac-roll", onclick: () => { A.dmg = [...(A.dmg || []), ...Array.from({ length: p.damage }, () => E.rollExpr(A.damage))]; draw(); } }, "Roll " + p.damage + " damage")));
    if (p?.ignore) out.push(el("div", { class: "ac-line" }, el("button", { class: "ac-roll", onclick: () => { A.ignoreDice = [...(A.ignoreDice || []), ...E.rollDice(p.ignore)]; draw(); } }, "Roll " + p.ignore + " ignore-wounds")));
    const who = (x) => { const v = unitById(x.unit), m = v?.models.find((mm) => mm.mid === x.mid); return (v?.name || "") + " " + (v && m ? E.modelLabel(v, m) : ""); };
    const line = (x, what) => el("div", { class: "ac-bk " + (x.lost ? "miss" : "hit") }, el("span", { class: "n" }, what + " · group " + num[x.group]),
      x.waiting ? el("span", { class: "ac-src" }, "waits for its damage roll") : el("span", {}, who(x) + " takes " + x.lost + (x.ignored ? " (" + x.ignored + " ignored)" : "") + (res.slain.some((y) => y.unit === x.unit && y.mid === x.mid) && x.lost ? " → slain" : "")));
    const rows = [...res.rows.filter((x) => x.saved === false).map((x) => line(x, "Save " + x.die)), ...res.mortal.map((x) => line(x, "Mortal"))];
    out.push(el("div", { class: "ac-zone" }, rows.length ? rows : el("div", { class: "ac-src" }, "Nothing got through."),
      el("div", { class: "ac-tally" }, el("div", { class: "ac-t" }, el("b", {}, d.dealt), el("span", {}, "Damage dealt")), el("div", { class: "ac-t" }, el("b", {}, slain), el("span", {}, "Slain")), el("div", { class: "ac-t" }, el("b", {}, d.ignored), el("span", {}, "Ignored")))));
    if (d.hits.length) out.push(el("div", { class: "ac-line" }, el("span", { class: "ac-src" }, A.alloc?.prefer?.length ? "Models chosen by the target player" : "First models of each group take it"),
      btn("Choose models ▸", () => { close(); startModelPick(A); }, { title: "Show the board and tap which of a group's models take the damage, in order (a wounded model always goes first)" })));
    out.push(el("button", { class: "ac-next", disabled: !!p, onclick: () => { close(); applyHits(A); } },
      p ? "Roll the dice above first" : !d.hits.length ? "Log the attack (no damage) ▸" : "Apply: " + d.dealt + " damage, " + slain + " slain ▸"));
    return out;
  };
  const damageParts = (c) => {
    if (c.steps.save.resolution) return groupedDamage(c);
    const d = c.steps.damage, out = [], fixed = E.diceFixed(A.damage) != null;
    if (A.conds.some((x) => onStep(x, "damage"))) out.push(el("div", { class: "ac-lbl" }, "Rules for the damage"), rulesBox("damage"));
    out.push(el("div", { class: "ac-line" }, "Damage ", typedDamage(), d.char ? [" → ", charSum(d.char)] : null, " per unsaved wound", d.count ? el("span", { class: "ac-src" }, "· " + d.count + " unsaved" + (c.devN ? " (" + c.devN + " mortal)" : "")) : null,
      !fixed && d.count ? el("button", { class: "ac-roll", onclick: () => { attackRoll(A, "damage"); draw(); } }, A.dmg ? "Roll again" : "Roll damage") : null));
    if (A.ignoreOn && c.split) out.push(el("div", { class: "ac-line" }, "Ignore wounds on", typed(A.ignoreOn + "+", "", "Tap to type it", (v) => { A.ignoreOn = v; A.ignoreRoll = null; }),
      el("button", { class: "ac-roll", onclick: () => { attackRoll(A, "ignoreOn"); draw(); } }, A.ignoreRoll ? "Roll again" : "Roll ignore-wounds")));
    const rows = (c.split ? [...c.split.saves, ...c.split.dev] : []).map((n, k) => el("div", { class: "ac-bk hit" }, el("span", { class: "n" }, "Wound " + (k + 1)), el("div", { class: "dice" }, el("span", { class: "die" }, n))));
    out.push(el("div", { class: "ac-zone" }, rows.length ? rows : el("div", { class: "ac-src" }, d.count ? "Roll the damage." : "Nothing got through."),
      el("div", { class: "ac-tally" }, el("div", { class: "ac-t" }, el("b", {}, c.total + c.mortal), el("span", {}, "Damage dealt")), el("div", { class: "ac-t" }, el("b", {}, d.ignored), el("span", {}, "Ignored")))));
    out.push(el("button", { class: "ac-next", disabled: !!d.count && !c.split, onclick: () => { close(); allocateAttack(A); } },
      !c.total && !c.mortal ? "Log the attack (no damage) ▸" : "Choose who takes " + c.total + (c.mortal ? " + " + c.mortal + " mortal" : "") + " ▸"));
    return out;
  };
  draw();
}

/* ---------- cinema: the attack as a broadcast ----------
   No window: huge animated words across the middle of the board, dice tumbling across the screen, shots streaming
   from the attacker to the target, explosions where models fall. Only what the next roll needs is shown. Tap to roll
   or continue. The same layer replays recorded attacks (cinemaReplay) when stepping through a game. */
document.head.append(el("style", {}, `#cinema{position:absolute;inset:0;z-index:30;pointer-events:auto;overflow:hidden;background:radial-gradient(ellipse at center,#0000 30%,#000a 100%);font-family:system-ui,sans-serif;user-select:none;-webkit-user-select:none}
#cinema canvas{position:absolute;inset:0;width:100%;height:100%;pointer-events:none}
#cinema .stage{position:absolute;left:0;right:0;top:30%;display:flex;flex-direction:column;align-items:center;gap:8px;text-align:center;pointer-events:none;padding:0 12px}
#cinema .t1{font:900 clamp(28px,8vw,64px)/1 system-ui;color:#fff;text-shadow:0 4px 0 #000,0 0 24px #ffd45c88;letter-spacing:.02em;text-transform:uppercase;animation:slam .45s cubic-bezier(.2,1.6,.4,1)}
#cinema .t2{font:800 clamp(16px,4.5vw,30px)/1.1 system-ui;color:#ffd45c;text-shadow:0 3px 0 #000;text-transform:uppercase;animation:slide .4s ease-out}
#cinema .tags{display:flex;gap:6px;flex-wrap:wrap;justify-content:center;animation:slide .5s ease-out}#cinema .tags span{font:800 13px system-ui;padding:3px 10px;border-radius:14px;background:#1f5a3a;border:2px solid #5cff8a;color:#eafff0;text-transform:uppercase}
#cinema .res{font:900 clamp(30px,9vw,72px)/1 system-ui;color:#5cff8a;text-shadow:0 4px 0 #000,0 0 30px #5cff8a88;animation:slam .5s cubic-bezier(.2,1.6,.4,1)}#cinema .res.bad{color:#ff6b6b;text-shadow:0 4px 0 #000,0 0 30px #ff6b6b88}
#cinema .hint{position:absolute;left:0;right:0;bottom:14%;text-align:center;font:800 16px system-ui;color:#fff;opacity:.85;animation:pulse 1.2s ease-in-out infinite;pointer-events:none}
#cinema .belt{position:absolute;left:0;right:0;top:56%;display:flex;flex-wrap:wrap;justify-content:center;gap:6px;padding:0 16px;pointer-events:none}
#cinema .cd{width:clamp(28px,7vw,44px);height:clamp(28px,7vw,44px);border-radius:8px;background:#f4f1e8;color:#111;font:900 clamp(16px,4.5vw,26px)/clamp(28px,7vw,44px) system-ui;text-align:center;box-shadow:0 4px 0 #0008;animation:rollin .7s cubic-bezier(.2,.9,.3,1.1) both}
#cinema .cd.ok{background:#5cff8a;box-shadow:0 0 16px #5cff8a,0 4px 0 #0008}#cinema .cd.crit{background:#ffd45c;box-shadow:0 0 22px #ffd45c,0 4px 0 #0008}#cinema .cd.no{opacity:.35;transform:scale(.85)}
#cinema .ctl{position:absolute;right:8px;top:8px;display:flex;gap:6px;pointer-events:auto}#cinema .ctl button{background:#000a;border:1px solid #fff5;color:#fff;font-size:13px;padding:5px 10px;border-radius:8px}
@keyframes slam{0%{transform:scale(2.6) rotate(-4deg);opacity:0}60%{opacity:1}100%{transform:none}}@keyframes slide{from{transform:translateY(20px);opacity:0}to{transform:none;opacity:1}}
@keyframes rollin{0%{transform:translateX(-70vw) rotate(-900deg);opacity:0}70%{opacity:1}100%{transform:none}}@keyframes pulse{50%{opacity:.35}}`));
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
function boardToScreen(x, y) {
  const r = canvas.getBoundingClientRect(), a = document.getElementById("boardArea").getBoundingClientRect(), sc = fitScale() * view.scale;
  return { x: r.left - a.left + view.ox + x * S * sc, y: r.top - a.top + view.oy + y * S * sc };
}
function cinemaLayer() {
  let root = document.getElementById("cinema");
  if (root) return root.api;
  root = el("div", { id: "cinema" });
  const fx = el("canvas"), stage = el("div", { class: "stage" }), belt = el("div", { class: "belt" }), hint = el("div", { class: "hint" }), ctl = el("div", { class: "ctl" });
  root.append(fx, stage, belt, hint, ctl);
  document.getElementById("boardArea").append(root);
  const g = fx.getContext("2d");
  const size = () => { const b = root.getBoundingClientRect(), dpr = devicePixelRatio || 1; fx.width = b.width * dpr; fx.height = b.height * dpr; g.setTransform(dpr, 0, 0, dpr, 0, 0); };
  size();
  let tapWait = null, skip = false;
  root.onclick = (e) => { if (e.target.closest(".ctl")) return; if (tapWait) { const f = tapWait; tapWait = null; f(); } else skip = true; };
  const api = {
    root, skipRequested: () => { const s2 = skip; skip = false; return s2; },
    controls(btns) { ctl.replaceChildren(...btns); },
    say(t1, t2, tags) { stage.replaceChildren(...[t1 ? el("div", { class: "t1" }, t1) : null, t2 ? el("div", { class: "t2" }, t2) : null, tags?.length ? el("div", { class: "tags" }, tags.map((x) => el("span", {}, x))) : null].filter(Boolean)); },
    result(t, bad) { stage.append(el("div", { class: "res" + (bad ? " bad" : "") }, t)); },
    clearDice() { belt.replaceChildren(); },
    async dice(values, okFn, critFn) {
      belt.replaceChildren(...values.map((v, i) => el("span", { class: "cd", style: "animation-delay:" + Math.min(i * 30, 900) + "ms" }, String(v))));
      await sleep(Math.min(values.length * 30, 900) + 750);
      [...belt.children].forEach((d, i) => d.classList.add(critFn?.(values[i]) ? "crit" : okFn(values[i]) ? "ok" : "no"));
      await sleep(350);
    },
    tap(text) { hint.textContent = text || "Tap to continue"; return new Promise((r) => { tapWait = () => { hint.textContent = ""; r(); }; }); },
    wait(ms) { return new Promise((r) => { const t0 = Date.now(); const tick = () => (skip || Date.now() - t0 > ms ? (skip = false, r()) : setTimeout(tick, 60)); tick(); }); },
    // Shots: streaks (lasers), dots with trails (rockets) or slashes at the target (melee).
    volley(from, to, n, kind = "laser") {
      size();
      const shots = Array.from({ length: Math.min(14, Math.max(1, n)) }, (_, i) => ({ t0: i * 70 + Math.random() * 60, jx: (Math.random() - 0.5) * 30, jy: (Math.random() - 0.5) * 30, kx: (Math.random() - 0.5) * 24, ky: (Math.random() - 0.5) * 24 }));
      const dur = 420, end = Math.max(...shots.map((x) => x.t0)) + dur + 150, start = performance.now();
      return new Promise((res) => { const frame = (now) => {
        const t = now - start; g.clearRect(0, 0, fx.width, fx.height);
        for (const s3 of shots) {
          const k = (t - s3.t0) / dur; if (k < 0 || k > 1.3) continue;
          const ax = from.x + s3.jx, ay = from.y + s3.jy, bx = to.x + s3.kx, by = to.y + s3.ky, kk = Math.min(1, k);
          const x = ax + (bx - ax) * kk, y = ay + (by - ay) * kk;
          if (kind === "melee") { if (k > 0.2) { g.strokeStyle = "rgba(255,240,200," + (1.3 - k) + ")"; g.lineWidth = 4; g.beginPath(); g.arc(bx, by, 18, -2.4 + k * 2, -1 + k * 2); g.stroke(); } }
          else if (kind === "rocket") { g.strokeStyle = "rgba(255,170,60,.7)"; g.lineWidth = 3; g.beginPath(); g.moveTo(ax + (bx - ax) * Math.max(0, kk - 0.25), ay + (by - ay) * Math.max(0, kk - 0.25)); g.lineTo(x, y); g.stroke(); g.fillStyle = "#fff6c0"; g.beginPath(); g.arc(x, y, 4, 0, 6.3); g.fill(); }
          else { g.strokeStyle = "rgba(120,255,255,.95)"; g.shadowColor = "#5ff"; g.shadowBlur = 12; g.lineWidth = 3; g.beginPath(); g.moveTo(ax + (bx - ax) * Math.max(0, kk - 0.35), ay + (by - ay) * Math.max(0, kk - 0.35)); g.lineTo(x, y); g.stroke(); g.shadowBlur = 0; }
          if (k >= 1 && k < 1.3) { g.fillStyle = "rgba(255,220,120," + (1.3 - k) * 2 + ")"; g.beginPath(); g.arc(bx, by, 6 + (k - 1) * 40, 0, 6.3); g.fill(); }
        }
        if (t < end) requestAnimationFrame(frame); else { g.clearRect(0, 0, fx.width, fx.height); res(); }
      }; requestAnimationFrame(frame); });
    },
    // Explosions with sparks on each casualty.
    booms(points) {
      size();
      const parts = points.map((p, i) => ({ p, t0: i * 120, sparks: Array.from({ length: 10 }, () => ({ a: Math.random() * 6.3, v: 40 + Math.random() * 70 })) }));
      const dur = 750, end = parts.length * 120 + dur, start = performance.now();
      return new Promise((res) => { const frame = (now) => {
        const t = now - start; g.clearRect(0, 0, fx.width, fx.height);
        for (const b of parts) { const k = (t - b.t0) / dur; if (k < 0 || k > 1) continue;
          g.fillStyle = "rgba(255," + Math.round(200 - 140 * k) + ",60," + (1 - k) + ")"; g.beginPath(); g.arc(b.p.x, b.p.y, 8 + k * 34, 0, 6.3); g.fill();
          g.fillStyle = "rgba(255,255,220," + (1 - k) + ")"; for (const s4 of b.sparks) { g.beginPath(); g.arc(b.p.x + Math.cos(s4.a) * s4.v * k, b.p.y + Math.sin(s4.a) * s4.v * k, 2.5, 0, 6.3); g.fill(); } }
        if (t < end) requestAnimationFrame(frame); else { g.clearRect(0, 0, fx.width, fx.height); res(); }
      }; requestAnimationFrame(frame); });
    },
    close() { root.remove(); },
  };
  root.api = api;
  return api;
}
const shotKind = (w, melee) => (melee ? "melee" : /rocket|missile|launcher|frag|cannon|mortar/i.test(w?.name || "") ? "rocket" : "laser");
const unitScreen = (u) => boardToScreen(u.x, u.y);
// Live: one attack, step by step; tap to roll each step.
async function cinemaFinale(points, slain, wiped, done) {
  const C = cinemaLayer();
  C.controls([btn("✕", () => { C.close(); done(); })]);
  C.say(wiped ? "Wiped out!" : slain + " slain", null);
  await C.booms(points.map((p) => boardToScreen(p.x, p.y)));
  await C.wait(700);
  C.close(); done();
}
// Replay: a recorded attack plays by itself (tap to hurry it along).
async function cinemaReplay(e, state) {
  const find = (id) => (state.units || []).find((u) => String(u.id) === String(id));
  const a = find(e.model_unit ?? e.attacker), t = find(e.target);
  if (!a || !t || !e.hits) return;
  const C = cinemaLayer();
  let quit = false; C.controls([btn("Skip ✕", () => { quit = true; C.close(); })]);
  const ok = (need) => (x) => x !== 1 && x >= (need ?? 4), crit = (x) => x === 6;
  C.say(a.name, (e.melee ? "⚔ " : "➜ ") + t.name);
  await C.volley(boardToScreen(a.x, a.y), boardToScreen(t.x, t.y), e.attacks || 4, shotKind({ name: e.weapon }, e.melee)); if (quit) return;
  C.say(e.attacks + " attacks", e.weapon + " · hit " + (e.hitNeed ?? e.hitOn) + "+"); await C.dice(e.hits || [], ok(e.hitNeed ?? e.hitOn), crit);
  if (e.hitCount != null) C.result(e.hitCount + " hits"); await C.wait(800); if (quit) return;
  if (e.wounds?.length) { C.clearDice(); C.say(e.S != null ? "S" + e.S + " vs T" + (e.T ?? "?") : "To wound", "Wound on " + (e.woundNeed ?? e.woundOn) + "+"); await C.dice(e.wounds, ok(e.woundNeed ?? e.woundOn), crit); if (e.woundCount != null) C.result(e.woundCount + " wounds"); await C.wait(800); if (quit) return; }
  if (e.saves?.length) { C.clearDice(); C.say(t.name + " save", (e.saveNeed ?? e.saveOn) + "+"); await C.dice(e.saves, ok(e.saveNeed ?? e.saveOn)); if (e.failed != null) C.result(e.failed + " failed", e.failed > 0 ? false : true); await C.wait(800); if (quit) return; }
  C.clearDice();
  const pts = (e.slainMids || []).map((mid) => t.models.find((mm) => mm.mid === mid)).filter(Boolean).map((mm) => { const p = E.modelCenter(t, mm); return boardToScreen(p.x, p.y); });
  C.say(e.wiped ? "Wiped out!" : (e.slain ?? e.removed ?? 0) + " slain", t.name);
  if (pts.length) await C.booms(pts); await C.wait(900);
  C.close();
}

/* Applying an attack: the target's models are numbered on the board and in a list; tap them in the order they take
   the damage (a model already wounded must take it first, by the rules), then Apply. Logged with the dice. */
// The log entry for an attack: every step's target, dice (re-rolled dice with what they were) and result.
function attackLog(A, c, extra = {}) {
  const re = (key) => (A[key + "Re"] || []).map((i) => [i, A[key + "First"]?.[i]]).filter(([, v]) => v != null);
  const ignoreDice = A.ignoreRoll ? [...A.ignoreRoll.saves.dice, ...A.ignoreRoll.dev.dice] : null;
  const drops = (key) => (c.steps[key]?.dropped?.length ? c.steps[key].dropped : undefined); // dice rolled but not counted
  return { kind: "attack", attacker: A.attacker.id, model_unit: A.m.id, target: A.v.id, weapon: A.w.name, melee: !!A.opts.melee, autoHit: !!A.setup.rules?.autoHit || undefined,
    attacks: c.nAtk, attackDice: A.atkRoll || undefined, hitOn: A.hitOn, hits: A.hit, hitRe: re("hit"), hitDrop: drops("hit"), hitExtra: c.hit?.extra || undefined, autoWounds: c.auto || undefined,
    woundOn: c.steps.wound.base ?? A.woundOn, wounds: A.wound, woundRe: re("wound"), woundDrop: drops("wound"), dev: c.devN || undefined, saveOn: c.steps.save.base ?? A.saveOn, saves: A.save, saveRe: re("save"), saveDrop: drops("save"),
    dmgDice: A.dmg ? A.dmg.map((r) => (typeof r === "number" ? r : r.total)) : undefined, ignoreDice: ignoreDice?.length ? ignoreDice : undefined,
    damage: c.left, mortal: c.mortal, ignoreOn: A.ignoreOn || null,
    conditions: A.conds.filter((x) => x.on).map((x) => x.label),
    ...(c.steps.damage.logged || {}), // a grouped attack: what each model lost and only the dice used
    S: c.steps.wound.S ?? A.w.S, T: c.steps.wound.T ?? A.setup.T, hitNeed: c.hitNeed, woundNeed: c.woundNeed, saveNeed: c.saveNeed, hitCount: c.hit?.hits, woundCount: c.wounds, failed: c.failed, ...extra };
}
function allocateAttack(A) {
  const c = attackCalc(A), chunks = [...c.left.filter((x) => x > 0), ...c.devLeft.filter((x) => x > 0)];
  if (!chunks.length) { // nothing to allocate: the attack is still logged with its dice
    snap();
    const e = act({ type: "attack", unit: A.v.id, chunks: [], entry: attackLog(A, c, {}) }).events.find((x) => x.kind === "attack");
    commit("damage", E.entryText(e, gs()));
    attackBack(A);
    return;
  }
  const tv = units.find((x) => x.id === A.v.id) || A.v;
  picking = { id: tv.id, mids: new Set(), order: [], alloc: { A, chunks, mortal: c.mortal, total: c.total, precision: !!A.setup.rules?.precision } };
  pickBar(); render();
}
// Apply a grouped resolution exactly as the card shows it: each hit on its model, the save dice and their groups logged.
function applyHits(A) {
  const c = attackCalc(A), res = c.steps.save.resolution, d = c.steps.damage, gs = c.steps.save.groups;
  const label = Object.fromEntries(gs.map((g, i) => [g.id, (i + 1) + ". " + g.label]));
  snap();
  const r = act({ type: "attack", unit: A.v.id, hits: d.hits, entry: attackLog(A, c, { saveGroups: res.rows.map((x) => ({ die: x.die, group: x.group == null ? null : label[x.group], saved: x.saved })) }) }).applied[0];
  const boomAt = A.cinema ? (r.slainModels || []).map((x) => { const v = unitById(x.unit), mm = v?.models.find((m) => m.mid === x.mid); return mm ? E.modelCenter(v, mm) : null; }).filter(Boolean) : null;
  commit("damage", A.w.name + " → " + A.v.name + ": " + d.dealt + " damage · " + r.slain + " slain (marked; removed after the activation)" + (r.wiped ? " · whole unit slain" : ""));
  if (boomAt?.length) cinemaFinale(boomAt, r.slain, r.wiped, () => attackBack(A)); else attackBack(A);
}
function applyAllocation() {
  const P = picking, { A, chunks } = P.alloc, c = attackCalc(A);
  snap();
  const tv0 = units.find((x) => x.id === A.v.id) || A.v;
  const order = P.order.map((k) => { const [unit, mid] = k.split(":"); return { unit: units.find((v) => String(v.id) === unit)?.id ?? unit, mid: Number(mid) }; });
  const res = act({ type: "attack", unit: tv0.id, chunks, order, precision: P.alloc.precision, entry: attackLog(A, c, {}) }).applied[0];
  const removed = res.slain, destroyed = res.wiped;
  const boomAt = A.cinema ? (res.slainModels || []).map((x) => { const v = unitById(x.unit), mm = v?.models.find((m) => m.mid === x.mid); return mm ? E.modelCenter(v, mm) : null; }).filter(Boolean) : null;
  endPick();
  commit("damage", A.w.name + " → " + A.v.name + ": " + c.total + " damage" + (c.mortal ? " + " + c.mortal + " mortal" : "") + " · " + removed + " slain (marked; removed after the activation)" + (destroyed ? " · whole unit slain" : ""));
  if (boomAt?.length) cinemaFinale(boomAt, removed, destroyed, () => attackBack(A)); else attackBack(A);
}

/* ---------- rule tips: actions emit events; matching rules pop up as chips at the top of the board ---------- */
let abilityLib = null, abilityP = null;
async function loadLib() {
  const [r, st] = await Promise.all([loadRules(), loadStrats()]);
  if (!abilityLib) abilityLib = await (abilityP ??= contentDoc("abilities").then((d) => { abilityP = null; return d.units || {}; }));
  return { rules: r, strats: st, abilities: abilityLib };
}
const EVENT_LABEL = { advance: "Advance", fall_back: "Fall back", normal_move: "Move", remain_stationary: "Stationary", ingress: "Arriving", disembark: "Disembark", deploy: "Deploy", select_to_shoot: "Shooting", charge: "Charge", select_to_fight: "Fight", pile_in: "Pile in", consolidate: "Consolidate", nerve_test: "Nerve test", targeted: "Under attack", command_phase: "Command phase", destroyed: "Destroyed" };
let tipSeq = 0;
async function ruleEvent(events, u, opts = {}) {
  events = [].concat(events);
  window.battlefieldHud && (window.battlefieldHud.lastEvent = { events, unit: u?.name || null });
  const seq = ++tipSeq;
  const lib = await loadLib();
  if (seq !== tipSeq) return; // a newer event replaced this one
  const st = gs(), side = u?.side ?? opts.side ?? st.turn?.active;
  const sheets = u ? groupOf(u).map((m) => sheetFor(m)).filter(Boolean) : [];
  const faction = sheets[0] ? E.stratFaction(sheets[0]) : E.sideFaction(st, side);
  const det = E.playerSetup(st, side).detachment || null;
  let all = E.rulesForUnit(lib, sheets, { detachment: det, faction });
  if (opts.armyOnly) all = all.filter((r) => ["army", "detachment", "stratagem"].includes(r.kind));
  const turn = st.turn?.active === side ? "yours" : "opponents";
  const order = { ability: 0, datasheet: 0, core: 1, wargear: 1, damaged: 1, transport: 2, leader: 3, weapon: 2, detachment: 2, army: 3, stratagem: 4 };
  const hits = E.queryRules(all, { event: events, turn }).sort((a, b) => (order[a.kind] ?? 2) - (order[b.kind] ?? 2));
  showTips(events.map((e) => (e === "nerve_test" ? E.label("nerveTest") : EVENT_LABEL[e]) || e).join(" · ") + (u ? " — " + u.name : ""), hits.slice(0, 9), hits.length);
}
/* At the start of each phase: the army, detachment and stratagem rules for it, the active side's and the other side's
   (those its wording ties to the opponent's turn), so a rule the engine can't apply is still in front of the players. */
async function phaseRules(phase, active) {
  if (!phase || phase === "deployment") return;
  const seq = ++tipSeq, lib = await loadLib();
  if (seq !== tipSeq) return;
  const st = gs(), q = phase === "command" ? { event: "command_phase" } : { phase, phaseOnly: true };
  const hits = E.SIDES.flatMap((side) => {
    const all = E.rulesForUnit(lib, [], { detachment: E.playerSetup(st, side).detachment || null, faction: E.sideFaction(st, side) }).filter((r) => ["army", "detachment", "stratagem"].includes(r.kind));
    const mine = side === active;
    return E.queryRules(all, { ...q, turn: mine ? "yours" : "opponents" }).filter((r) => mine || r.turn === "opponents").map((r) => (mine ? r : { ...r, name: r.name + " (" + SIDE_SHORT[side] + ")" }));
  });
  showTips(E.PHASE_LABEL[phase] + " phase rules", hits.slice(0, 12), hits.length);
}
function showTips(title, rules, total) {
  let box = document.getElementById("ruleTips");
  if (!rules.length) { box?.remove(); return; }
  if (!box) { box = el("div", { id: "ruleTips" }); document.getElementById("boardArea")?.append(box); }
  const detail = el("div", { class: "tipDetail" });
  const chips = rules.map((r) => {
    const c = el("button", { class: "tip " + (r.kind || ""), title: r.summary || "" }, r.name, r.cp ? el("small", {}, " " + r.cp + "CP") : null);
    c.onclick = (e) => {
      e.stopPropagation();
      const open = c.classList.toggle("on");
      box.querySelectorAll(".tip.on").forEach((o) => o !== c && o.classList.remove("on"));
      detail.replaceChildren(...(open ? [el("b", {}, r.name), el("span", { class: "muted" }, "  " + [r.source, r.cp ? r.cp + "CP" : "", r.when_text || ""].filter(Boolean).join(" · ")), el("div", {}, ruleText((r.target_text ? "Target: " + r.target_text + ". " : "") + (r.summary || ""), { self: r.name })),
        el("div", { class: "muted", style: "font-size:11px;margin-top:3px" }, [...r.conditions, ...r.affects].slice(0, 8).join(" · "))] : []));
    };
    return c;
  });
  box.replaceChildren(el("div", { class: "tipHead" }, el("span", {}, title + (total > rules.length ? " (+" + (total - rules.length) + ")" : "")), btn("×", hideTips)), el("div", { class: "tipChips" }, ...chips), detail);
}
function hideTips() { tipSeq++; document.getElementById("ruleTips")?.remove(); }
// Any new interaction with the board clears the tips (tapping a chip doesn't, since chips live outside the canvas).
canvas.addEventListener("pointerdown", () => { if (document.getElementById("ruleTips")) hideTips(); }, { capture: true });
// Ending a drag of your own unit in the Movement phase counts as a normal move.
let moveWatch = null;
canvas.addEventListener("pointerdown", () => { const u = selUnit(); moveWatch = u && gs().turn?.phase === "movement" ? { id: u.id, spent: u.spent || 0 } : null; });
canvas.addEventListener("pointerup", () => {
  const w = moveWatch; moveWatch = null;
  const u = w && units.find((v) => v.id === w.id);
  if (!u || u.side !== gs().turn?.active || (u.spent || 0) <= w.spent + 0.05) return;
  ruleEvent(E.hasEffect(u, "Advanced") ? ["advance"] : E.hasEffect(u, "Fell back") ? ["fall_back"] : ["normal_move"], u);
});
// Placement actions: arriving from reserves / drop in / quick arrival, disembarking, deploying.
if (typeof window.startPlacement === "function") {
  const baseStart = window.startPlacement;
  window.startPlacement = function (action) {
    const r = baseStart.apply(this, arguments);
    const u = selUnit(), ev = action === "disembark" ? "disembark" : action === "initial deployment" ? "deploy" : "ingress";
    if (u) ruleEvent(ev, u);
    return r;
  };
}


/* ---------- army lists: paste the official app export, preview, link/create units ---------- */
function loadoutLines(loadout) {
  const tally = new Map();
  for (const m of loadout) { const k = m.kind + ": " + (m.gear.join(", ") || "—"); tally.set(k, (tally.get(k) || 0) + 1); }
  return [...tally].map(([k, n]) => n + "× " + k);
}
function openArmy(initialSide) {
  let side = initialSide || gs().turn?.active || "p1", text = "", parsed = null, plan = null, showRaw = false, busy = false;
  const d = sheet("Army lists", (b, rebuild) => {
    const st = gs(), roster = st.rosters?.[side];
    b.append(el("div", { class: "tabs" }, ...E.SIDES.map((x) => btn(SIDE_NAME[x] + (st.rosters?.[x] ? " ✓" : ""), () => { side = x; parsed = plan = null; showRaw = false; rebuild(); }, { cls: x === side ? "on" : "" }))));
    if (roster && !parsed) {
      b.append(el("div", { class: "strat either" }, el("span", { class: "meta" }, (roster.points || "?") + " pts"), el("b", {}, roster.name || "Army list"),
        el("div", {}, [roster.faction, (roster.detachments || []).join(", "), roster.mission, roster.size].filter(Boolean).join(" · ")),
        el("div", { class: "muted" }, "Imported " + new Date(roster.importedAt).toLocaleString() + " · " + roster.units.length + " units")));
      b.append(el("div", { class: "btns" }, btn(showRaw ? "Hide original text" : "Show original text", () => { showRaw = !showRaw; rebuild(); }),
        btn("Copy original", () => navigator.clipboard?.writeText(roster.raw).then(() => toast("Copied the original export."), () => toast("Copy failed")))));
      if (showRaw) b.append(el("pre", { style: "white-space:pre-wrap;font-size:12px;background:#0d1a22;padding:8px;border-radius:6px;max-height:40vh;overflow:auto" }, roster.raw));
      b.append(el("h3", {}, "Units"));
      for (const ru of roster.units) {
        const u = units.find((v) => String(v.id) === String(ru.unitId));
        b.append(el("div", { class: "strat " + (u ? "yours" : "opponents") }, el("span", { class: "meta" }, ru.points + " pts" + (u ? " · " + u.name : " · not on the table list")),
          el("b", {}, ru.name), ru.warlord ? el("span", { class: "tagchip" }, "Warlord") : null, ru.enhancement ? el("span", { class: "tagchip" }, ru.enhancement) : null,
          el("div", { class: "muted" }, loadoutLines(E.unitLoadout(ru)).join(" · "))));
      }
      b.append(el("h3", {}, "Re-import"));
    }
    // Paste + preview
    const ta = el("textarea", { rows: 8, placeholder: "Paste the text export from the official army-builder app (Share → Copy as text)…", style: "width:100%;font-size:12px;background:#0d1a22;color:#eaf1f6;border:1px solid #5d7786;border-radius:6px" });
    ta.value = text; ta.oninput = () => { text = ta.value; };
    b.append(ta, el("div", { class: "btns" }, btn("Preview", async () => {
      if (!text.trim()) return toast("Paste the export first.");
      parsed = E.parseArmyList(text);
      const sh = await loadSheets();
      if (!sh) { toast("Sign in to load datasheets before importing."); parsed = null; return; }
      plan = E.rosterPlan(gs(), side, parsed, sh);
      rebuild();
    }, { cls: "primary" }), parsed ? btn("Clear", () => { parsed = plan = null; text = ""; rebuild(); }) : null));
    if (!parsed) return;
    // Preview
    const newOnes = plan.filter((p) => !p.unit && p.sheet && !p.skip).length, missing = plan.filter((p) => !p.sheet).length;
    b.append(el("h3", {}, "Preview · " + SIDE_NAME[side]),
      el("div", { class: "muted" }, [parsed.name, parsed.points && parsed.points + " pts", parsed.faction, parsed.subfaction, parsed.detachments.join(", "), parsed.mission, parsed.size].filter(Boolean).join(" · ")));
    for (const w of parsed.warnings) b.append(el("div", { class: "strat opponents" }, "⚠ " + w));
    // Per row: which game unit this entry links to (auto-matched; change it when names differ), new, or skip.
    function linkPicker(p) {
      const sel = el("select", { style: "max-width:100%;font-size:12px" },
        p.sheet ? el("option", { value: "new", selected: !p.unit && !p.skip }, "→ new unit (undeployed)") : null,
        el("option", { value: "skip", selected: p.skip || (!p.sheet && !p.unit) }, "→ skip"),
        units.filter((u) => u.side === side).map((u) => el("option", { value: String(u.id), selected: p.unit?.id === u.id }, "→ " + u.name + " (" + u.models.length + ")")));
      sel.onchange = () => {
        p.skip = sel.value === "skip"; const u = units.find((x) => String(x.id) === sel.value) || null;
        if (u) for (const q of plan) if (q !== p && q.unit?.id === u.id) q.unit = null; // a game unit links to one entry
        p.unit = u; p.warnings = p.warnings.filter((w) => !/ models; list has /.test(w));
        const n = u ? u.models.length + (u.casualties?.length || 0) : 0;
        if (u && n !== p.count) p.warnings.push(u.name + " has " + n + " models; list has " + p.count);
        rebuild();
      };
      return sel;
    }
    for (const p of plan) {
      const ru = p.roster;
      b.append(el("div", { class: "strat " + (p.skip || (!p.sheet && !p.unit) ? "opponents" : p.unit ? "yours" : "either") },
        el("span", { class: "meta" }, ru.points + " pts"),
        el("b", {}, ru.name), ru.warlord ? el("span", { class: "tagchip" }, "Warlord") : null, ru.enhancement ? el("span", { class: "tagchip" }, ru.enhancement) : null,
        ru.role ? el("span", { class: "tagchip" }, ru.role + " · group " + ru.group) : null,
        el("div", { style: "margin:3px 0" }, linkPicker(p)),
        ...loadoutLines(p.loadout).map((l) => el("div", {}, l)),
        p.otherGear.length ? el("div", { class: "muted", style: "font-size:11px" }, "Not weapon profiles on the datasheet: " + p.otherGear.join(", ")) : null,
        ...p.warnings.map((w) => el("div", { style: "color:#ffb36b" }, "⚠ " + w))));
    }
    b.append(el("p", { class: "muted" }, "Weapons whose count matches the model count go to every model; other weapons go one per model. Green = linked to a unit already in this game (change it with the picker), blue = will be added (undeployed), red = skipped. The original text is stored unchanged."));
    const apply = async (create) => {
      if (busy) return; busy = true;
      try {
        snap();
        const done = act({ type: "roster_import", side, parsed, create,
          plan: plan.map(({ unit, sheet, ...p }) => ({ ...p, unit: unit?.id ?? null, sheet: sheet?.slug ?? null })) }).applied[0];
        const res = { linked: { length: done.linked }, created: done.created.map(unitById).filter(Boolean), skipped: done.skipped };
        for (const u of res.created) { if (typeof initModels === "function") initModels(u); if (typeof arrange === "function") arrange(u); } // lay the new models out on the board
        applySheets();
        await commit("save", "Imported " + SIDE_NAME[side] + " list" + (parsed.name ? " “" + parsed.name + "”" : "") + ": " + res.linked.length + " linked, " + res.created.length + " added");
        toast(res.linked.length + " units linked" + (res.created.length ? ", " + res.created.length + " added (deploy them from Deploy)" : "") + (res.skipped.length ? ", " + res.skipped.length + " skipped" : "") + ".");
        parsed = plan = null; text = ""; rebuild(); render();
      } finally { busy = false; }
    };
    b.append(el("div", { class: "btns", style: "position:sticky;bottom:0;background:#1b2a35;padding:6px 0" },
      btn("Apply" + (newOnes ? " + add " + newOnes + " new" : ""), () => apply(true), { cls: "primary" }),
      newOnes ? btn("Link existing only", () => apply(false)) : null,
      missing ? el("span", { class: "muted" }, missing + " without datasheet") : null));
  });
  d.classList.add("full");
}

function openSheet(u, s, tab = "sheet") {
  const d = sheet(s ? s.name : u.name, (b, rebuild) => {
    b.append(el("div", { class: "tabs" }, btn("Datasheet", () => { tab = "sheet"; rebuild(); }, { cls: tab === "sheet" ? "on" : "", disabled: !s }), btn("Models & gear", () => { tab = "gear"; rebuild(); }, { cls: tab === "gear" ? "on" : "" }), btn("⚡ Stratagems", () => { tab = "strats"; rebuild(); }, { cls: tab === "strats" ? "on" : "" })));
    if (tab === "gear") return drawGear(b, unitById(u.id) || u, s, rebuild); // the unit as it is now: actions replace unit objects
    if (tab === "strats" || !s) return drawStrats(b, u, s, rebuild);
    const ctx = { sheet: s };
    const links = (list) => (list || []).flatMap((k, i) => [i ? ", " : null, ruleLink(k, ctx)]);
    const t = (rows, cols) => el("table", {}, el("tr", {}, cols.map((c) => el("th", {}, c))), rows.map((r) => el("tr", {}, cols.map((c) => el("td", {}, c === "kw" ? links(r.kw || r.keywords) : r[c] ?? "")))));
    b.append(t(s.profiles || [], ["name", "M", "T", "Sv", "W", "Ld", "OC", "invuln"]));
    if (s.ranged?.length) b.append(el("h3", {}, "Ranged"), t(s.ranged, ["name", "range", "A", "BS", "S", "AP", "D", "kw"]));
    if (s.melee?.length) b.append(el("h3", {}, "Melee"), t(s.melee, ["name", "A", "WS", "S", "AP", "D", "kw"]));
    if (s.abilities?.length) b.append(el("h3", {}, "Abilities"), ...s.abilities.map((a) => el("div", {}, el("b", {}, ruleLink(a.name, ctx)), a.summary ? [" — ", ruleText(a.summary, { ...ctx, self: a.name })] : "")));
    b.append(el("p", { class: "muted" }, links(s.keywords), (s.faction_keywords || []).length ? " · " : null, links(s.faction_keywords)), el("a", { href: s.source_url, target: "_blank", rel: "noopener", style: "color:#9fd3ff" }, "Full rules ↗"),
      el("div", { class: "btns", style: "margin-top:8px" }, btn("Change datasheet…", () => openLink(u), { title: "Link this unit to a different datasheet (a newer or more specific one)" })));
  });
  d.classList.add("full");
}

/* Models & gear: each model's weapons and wargear, editable by hand (to fix an import, or a model whose loadout the
   list didn't spell out). Items that match no weapon on the datasheet are amber: wargear, or a name to correct. */
function drawGear(b, u, s, rebuild) {
  const st = gs(); E.upgradeUnit(u);
  const names = [...new Set([...(s?.ranged || []), ...(s?.melee || [])].map((w) => w.name.replace(/\s+[-–]\s+.*$/, "").trim()))];
  const listId = "gearNames" + u.id;
  b.append(el("datalist", { id: listId }, names.map((n) => el("option", { value: n }))),
    el("p", { class: "muted" }, s ? "Amber items match no weapon on the datasheet: wargear, or a name to fix (remove it and add the right one)." : "No datasheet linked, so names can't be checked."));
  const save = (ms, gear, what) => { snap(); act({ type: "unit_edit", unit: u.id, gear: { models: ms, gear } }); u = unitById(u.id); commit("save", u.name + ": " + what); rebuild(); };
  for (const m of u.models) {
    const same = u.models.filter((v) => v !== m && (v.kind || "") === (m.kind || "") && JSON.stringify(v.gear || []) !== JSON.stringify(m.gear || []));
    const add = el("input", { type: "text", list: listId, placeholder: "Add weapon or wargear", style: "flex:1;min-width:120px" });
    const doAdd = () => { const v = add.value.trim(); if (v) save([m.mid], [...(m.gear || []), v], "#" + m.mid + " gets " + v); };
    add.onkeydown = (e) => { if (e.key === "Enter") doAdd(); };
    b.append(el("div", { class: "strat", style: "border-left-color:" + SIDE_COLOR[u.side] },
      el("b", {}, E.modelLabel(u, { ...m, gear: [] })),
      el("div", { class: "btns", style: "margin:4px 0" }, E.gearMatches(s, m).map((g) => el("span", { class: "tagchip", style: "display:inline-flex;gap:4px;align-items:center" + (s && !g.profiles.length ? ";background:#5a4310;color:#ffe0a0" : ""), title: g.profiles.length ? "Matches: " + g.profiles.join(", ") : "No weapon profile with this name" },
        g.item, btn("×", () => save([m.mid], (m.gear || []).filter((x) => x !== g.item), "#" + m.mid + " drops " + g.item), { title: "Remove" }))),
        !(m.gear || []).length ? el("span", { class: "muted" }, "No gear recorded") : null),
      el("div", { class: "btns" }, add, btn("+ Add", doAdd),
        same.length ? btn("Same for all " + u.models.filter((v) => (v.kind || "") === (m.kind || "")).length + " " + (m.kind || "models"), () => save([m, ...same].map((v) => v.mid), m.gear || [], "all " + (m.kind || "models") + " carry " + ((m.gear || []).join(", ") || "nothing")), { title: "Give every model of this kind this gear" }) : null)));
  }
}

function openLink(u) {
  sheet("Link datasheet — " + u.name, async (b, _r, d) => {
    await loadSheets();
    if (!sheets?.length) { b.append(el("p", { class: "muted" }, "No datasheets loaded (sign in first).")); return; }
    const q = el("input", { placeholder: "Search", style: "width:100%", value: E.datasheetKey(u.name) });
    const list = el("div");
    const draw = () => list.replaceChildren(...sheets.filter((s) => s.name.toLowerCase().includes(q.value.toLowerCase())).slice(0, 40).map((s) => el("div", { class: "btns", style: "margin:3px 0" }, el("span", { style: "flex:1" }, s.name + " (" + s.faction + ")"), btn("Use", () => { act({ type: "unit_edit", unit: u.id, datasheet: s.slug }); applySheets(); d.close(); commit("save", "Linked " + s.name); }))));
    q.oninput = draw; draw();
    b.append(q, list);
  });
}

function openTargets(u, maxD) {
  if (!u) return;
  const ctx = terrain(), s = sheetFor(u), weapons = weaponsOf(u);
  const rows = units.filter((v) => v.side !== u.side && E.isOnTable(v)).map((v) => ({ v, vis: E.unitVisibility(ctx, u, v, { weapons, range: weapons.length ? Math.max(...weapons.map((w) => w.range)) : undefined }) })).filter((x) => !maxD || x.vis.distance <= maxD + 1).sort((a, b) => b.vis.visible - a.vis.visible || a.vis.distance - b.vis.distance);
  sheet("Targets for " + u.name, (b, rebuild, d) => {
    const toggle = (k, label) => { const cb = el("input", { type: "checkbox" }); cb.checked = show(k); cb.onchange = () => { setLayer(k, cb.checked); rebuild(); }; return el("label", { style: "display:flex;gap:6px;align-items:center" }, cb, label); };
    b.append(el("div", { class: "btns", style: "margin-bottom:6px" }, toggle("sight", "Sight shading"), toggle("los", "Sight lines"),
      losTarget ? btn("Clear lines", () => { losTarget = null; render(); rebuild(); }) : null));
    if (!s) b.append(el("p", { class: "muted" }, "No datasheet linked: weapon ranges unknown."));
    b.append(el("table", {}, el("tr", {}, ["Target", "″", "Can fire", maxD ? "" : "Weapons (models)", ""].map((h) => el("th", {}, h))),
      rows.map(({ v, vis }) => el("tr", { style: vis.visible ? "" : "opacity:.55" }, el("td", {}, v.name), el("td", {}, vis.distance.toFixed(1)),
        el("td", {}, vis.visible ? vis.attackersEligible + "/" + vis.attackersTotal + (vis.attackersWithCover ? " (" + (vis.attackersWithCover === vis.attackersEligible ? "all" : vis.attackersWithCover) + " vs cover)" : "") : "not visible"),
        el("td", {}, maxD ? (vis.distance <= 12 ? "charge range" : "") : vis.weapons.filter((w) => w.models).map((w) => w.name + " ×" + w.models).join(", ") || "—"),
        el("td", {}, (losTarget === v.id && show("los") ? btn("Hide", () => { losTarget = null; render(); rebuild(); }) : btn("Show", () => { losTarget = v.id; layers.los = true; saveLayers(); rings = false; d.close(); render(); })), btn("Hit", () => { d.close(); openDamage(v); }))))));
    b.append(el("p", { class: "muted" }, "Each model checks its own sight lines (any part of base to any part of base); a line passing through a terrain area is blocked, but lines into or out of one are fine. ×N = models that see the unit and have it in range. Cover applies to a model's attacks only if every enemy model it sees is in cover. Damage goes to the unit, not just the visible models; a unit may split fire and fires all its ranged weapons together."));
  });
}

function openReserves() {
  const t = gs().turn;
  const list = units.filter((v) => v.side === t.active && ["reserves", "embarked"].includes(v.locationState));
  sheet("Reserves & transports", (b, _r, d) => {
    if (!list.length) b.append(el("p", { class: "muted" }, "No units in reserves or embarked."));
    for (const v of list) b.append(el("div", { class: "btns", style: "margin:3px 0" }, el("span", { style: "flex:1" }, v.name + " — " + v.locationState + (v.needsEmergencyDisembark ? " (transport destroyed!)" : "")),
      btn("Select", () => { selected = v.id; d.close(); $("barMenu").click(); render(); toast("Use Deploy reserves / " + E.label("dropIn") + " / Disembark in the drawer, then tap the destination."); })));
  });
}

/* Dice with no purpose the app knows are logged as plain dice. They don't make a save point of their own (that would
   end local undo mid-move); the entry goes with the next save. */
function logDice(dice, opts = {}) {
  if (replay) return;
  act({ type: "dice", dice, need: opts.need, d3: opts.d3 });
}
window.logDice = logDice;
function openDice() {
  sheet("Dice", (b, rebuild) => {
    const n = el("input", { type: "number", min: 1, max: 60, value: 10, style: "width:60px" }), need = el("input", { type: "number", min: 2, max: 6, value: 4, style: "width:50px" });
    const out = el("div", { style: "font-size:15px;margin-top:8px" });
    const roll = () => { const r = Array.from({ length: Number(n.value) }, d6); logDice(r, { need: Number(need.value) }); const ok = r.filter((x) => x >= Number(need.value)).length; out.textContent = ok + " successes (" + need.value + "+) · sixes " + r.filter((x) => x === 6).length + " · ones " + r.filter((x) => x === 1).length + " · [" + r.sort((a, b) => b - a).join(" ") + "]"; };
    b.append(el("div", { class: "btns" }, el("label", {}, "Dice ", n), el("label", {}, " Need ", need, "+"), btn("Roll", roll), btn("D6", () => { const a = d6(); logDice([a]); out.textContent = "D6: " + a; }), btn("2D6", () => { const a = d6(), c = d6(); logDice([a, c]); out.textContent = "2D6: " + a + " + " + c + " = " + (a + c); }), btn("D3", () => { const a = d6(); logDice([a], { d3: true }); out.textContent = "D3: " + Math.ceil(a / 2); })), out);
  });
}

/* Roll back: a copy of the game as it was at some point, which then becomes the open game. The original is not
   changed (it stays in Games, with the copy listed under it). pick(points) chooses the revision; see E.revisionForEntry
   and E.revisionForTurn. */
async function rollBackCopy(pick, what) {
  if (!online()) return toast("Open a cloud game first.");
  if (replay) return toast("Close the replay first.");
  try {
    const gid = encodeURIComponent(cloudGameId);
    const rows = await eventRows(gid, "revision,action,logSeq:next_state->logSeq,turn:next_state->turn,setup:next_state->setup");
    const eff = new Set(E.savedHistory(rows).effective);
    const points = rows.filter((r) => eff.has(Number(r.revision))).map((r) => ({ ...r, revision: Number(r.revision) }));
    const rev = pick(points);
    if (rev == null) return toast("That point isn't in the saved game: it hasn't happened yet, or it was never saved.", 6000);
    const at = points.find((p) => p.revision === rev);
    const name = E.branchName(window.cloudGameName || "Game", { turn: at.turn, setup: at.setup, rosters: gs().rosters });
    if (!confirm("Roll back to " + what + "?\n\nThis makes a copy, “" + name + "”, and switches to it. The current game stays as it is in Games.")) return;
    const id = await cloudRequest("/rest/v1/rpc/tabletop_branch", { method: "POST", body: { p_game: cloudGameId, p_revision: rev, p_name: name } });
    document.querySelector("dialog.hud")?.close();
    // With nothing unsaved, switching loses nothing, so skip loadGame's "discard changes?" question; otherwise it asks.
    if (proposalBaseline === JSON.stringify(cloudState())) cloudRevision = null;
    if (await loadGame(id)) toast("Now playing “" + name + "”. The original game is unchanged in Games.", 6000);
  } catch (e) { toast("Couldn't roll back: " + e.message, 6000); }
}
// Long press (or right click) on an element.
function onLongPress(node, fn) {
  let t = null, at = null;
  const stop = () => { clearTimeout(t); t = null; };
  node.addEventListener("pointerdown", (e) => { at = [e.clientX, e.clientY]; stop(); t = setTimeout(() => { t = null; fn(); }, 550); });
  node.addEventListener("pointermove", (e) => { if (t && Math.hypot(e.clientX - at[0], e.clientY - at[1]) > 10) stop(); });
  for (const ev of ["pointerup", "pointercancel", "pointerleave"]) node.addEventListener(ev, stop);
  node.addEventListener("contextmenu", (e) => { e.preventDefault(); stop(); fn(); });
}
let turnPick = null; // { round: 1-5 | "deployment", side, phase }
/* Recording at an earlier moment: gs().asOf ({round, active, phase}) makes the engine file log entries and VP there
   (E.moment). It is only an editing mode on this device, never saved; a banner shows it and Done ends it. */
const asOfBar = el("div", { id: "asOfBar" });
document.head.append(el("style", {}, "#asOfBar{position:absolute;left:50%;transform:translateX(-50%);top:8px;z-index:8;display:none;gap:6px;align-items:center;flex-wrap:wrap;background:#3a2c08f2;border:1px solid #ffb000;border-radius:12px;padding:5px 8px;color:#ffe9b0;font-size:12px;max-width:96%}#asOfBar button{font-size:12px;padding:4px 8px}"));
function startAsOf(m) {
  gs().asOf = { round: m.round, active: m.active, phase: m.phase };
  document.querySelector("dialog.hud")?.close();
  syncAsOf();
  toast("Recording at R" + m.round + " " + SIDE_NAME[m.active] + " " + E.PHASE_LABEL[m.phase] + ". Score or add what was missed; press Done when finished.", 6000);
}
function syncAsOf() {
  const a = loadedMetadata?.asOf;
  if (!asOfBar.isConnected) document.getElementById("boardArea")?.append(asOfBar);
  asOfBar.style.display = a ? "flex" : "none";
  if (!a) return;
  asOfBar.replaceChildren(el("span", {}, "⏱ Recording at ", el("b", {}, "R" + a.round + " · " + SIDE_NAME[a.active] + " · " + E.PHASE_LABEL[a.phase])),
    btn("Objectives", () => openObjectives()), btn("Done", () => { delete loadedMetadata.asOf; syncAsOf(); toast("Back to the current turn."); }, { cls: "primary" }));
}
function openLog() {
  turnPick = null;
  sheet("Game log", (b, rebuild) => {
    const st = gs();
    const rows = (st.log || []).slice(-60).reverse();
    if (!rows.length) b.append(el("p", { class: "muted" }, "Nothing logged yet."));
    else b.append(el("p", { class: "muted", style: "margin:0 0 4px" }, "Long-press an entry to roll the game back to that point (as a copy)."));
    const moments = new Map(E.logMoments(st.log || [], st).map((m, i) => [st.log[i], m]));
    for (const l of rows) {
      const row = el("div", { style: "font-size:12px;border-bottom:1px solid #2c4150;padding:2px 0;user-select:none;-webkit-user-select:none" }, el("span", { class: "muted" }, moments.get(l) + " · "), ruleText(E.entryText(l, st)));
      onLongPress(row, () => {
        row.parentElement.querySelector(".rowMenu")?.remove();
        row.after(el("div", { class: "btns rowMenu", style: "margin:3px 0 6px 10px" },
          l.seq ? btn("Roll back to here (copy)", () => rollBackCopy((p) => E.revisionForEntry(p, l.seq), "just after “" + E.entryText(l, st) + "”"), { cls: "primary" })
            : el("span", { class: "muted" }, "This entry is from before rolling back was possible."),
          btn("Cancel", (e) => e.target.closest(".rowMenu").remove())));
      });
      b.append(row);
    }
    const destroyed = units.filter((u) => u.locationState === "destroyed");
    if (destroyed.length) b.append(el("h3", {}, "Destroyed units"), ...destroyed.map((u) => el("div", { class: "btns" }, el("span", { style: "flex:1;color:" + SIDE_COLOR[u.side] }, u.name + " (R" + (u.destroyedRound ?? "?") + ")"), btn("Select", () => { selected = u.id; render(); }))));
    b.append(el("h3", {}, "Terrain obstacles (movement)"), el("div", { class: "btns" },
      btn("Draw solid", () => startObstacle("solid")), btn("Draw low", () => startObstacle("low")),
      btn("Remove last", () => { act({ type: "terrain", remove: "last" }); commit("save", "Obstacle removed"); }), el("span", { class: "muted" }, (st.obstacles?.length || 0) + " defined")),
      el("p", { class: "muted" }, "Solid: no model may end on it; only INFANTRY, SWARM, BEASTS, MONSTER, MOBILE (and FLY) cross it. Low: no model may end on it. Line of sight: a sight line passing through a terrain area is blocked; lines into or out of one are fine (Sight in the shooting bar or Layers shades what the selected unit can't see)."));
    // Turn, army and phase: pick a moment of the game, then record things at it (VP scored at the end of the
    // opponent's turn, a forgotten effect), move the turn marker to it, or roll back to it as a copy.
    const t = st.turn, order = [t.first || E.SIDES[0], E.otherSide(t.first || E.SIDES[0])];
    turnPick ??= t.started ? { round: t.round, side: t.active, phase: t.phase } : { round: "deployment", side: order[0], phase: "command" };
    const dep = turnPick.round === "deployment", isNow = (r, x, p) => t.started && r === t.round && (x == null || x === t.active) && (p == null || p === t.phase);
    const pickBtn = (label, on, now, fn) => btn(label, () => { fn(); rebuild(); }, { cls: (on ? "on" : "") + (now ? " now" : ""), title: now ? "Now" : "" });
    const label = () => "R" + turnPick.round + " · " + SIDE_NAME[turnPick.side] + " · " + E.PHASE_LABEL[turnPick.phase];
    b.append(...[el("h3", {}, "Turn"),
      el("div", { class: "btns" }, el("span", { class: "muted", style: "width:52px" }, "Turn"),
        pickBtn("Deployment", dep, !t.started, () => (turnPick.round = "deployment")),
        [1, 2, 3, 4, 5].map((r) => pickBtn(String(r), turnPick.round === r, isNow(r), () => (turnPick.round = r)))),
      dep ? null : el("div", { class: "btns", style: "margin-top:4px" }, el("span", { class: "muted", style: "width:52px" }, "Army"),
        order.map((x) => pickBtn(SIDE_NAME[x], turnPick.side === x, isNow(turnPick.round, x), () => (turnPick.side = x)))),
      dep ? null : el("div", { class: "btns", style: "margin-top:4px" }, el("span", { class: "muted", style: "width:52px" }, "Phase"),
        E.PHASES.map((p) => pickBtn(E.PHASE_LABEL[p], turnPick.phase === p, isNow(turnPick.round, turnPick.side, p), () => (turnPick.phase = p)))),
      el("div", { class: "btns", style: "margin-top:8px" },
        dep ? null : btn("Record things at this time", () => { startAsOf({ round: turnPick.round, active: turnPick.side, phase: turnPick.phase }); }, { cls: "primary", title: "Score VP or add what was forgotten as if it happened then; the game stays where it is" }),
        dep ? null : btn("Set the turn to this", () => {
          snap(); act({ type: "phase", round: turnPick.round, active: turnPick.side, to: turnPick.phase, started: true });
          commit("turn", "Turn set to " + label()); turnPick = null; rebuild();
        }, { title: "Moves the turn marker; units stay where they are" }),
        btn("Roll back to here (copy)", () => { const tp = { ...turnPick }; rollBackCopy((p) => E.revisionForTurn(p, tp.round === "deployment" ? "deployment" : { round: tp.round, active: tp.side, phase: tp.phase }), tp.round === "deployment" ? "the start of deployment" : "the start of " + label()); },
          { title: "A copy of the game as it was when this turn and phase began; this game is not changed" }),
        btn("First: " + SIDE_NAME[t.first], () => { st.turn.first = E.otherSide(st.turn.first); commit("turn"); turnPick = null; rebuild(); }, { title: "Which army takes the first turn of each round" }))].filter(Boolean)); // DOM append would print a skipped row as "null"
  });
}

/* ---------- obstacle drawing ---------- */
function startObstacle(kind) {
  document.querySelector("dialog.hud")?.close();
  drawObstacle = { kind, points: [] };
  toast("Tap the outline corners of the " + kind + " terrain. Tap the first point (or the ✓ button) to finish.", 8000);
  phaseBar.prepend(btn("✓ Finish", finishObstacle, { cls: "next" }), btn("✕", () => { drawObstacle = null; render(); }));
}
function finishObstacle() {
  if (!drawObstacle) return;
  if (drawObstacle.points.length >= 3) { act({ type: "terrain", add: { kind: drawObstacle.kind, polygon: drawObstacle.points } }); commit("save", drawObstacle.kind + " terrain added"); }
  drawObstacle = null; render();
}
canvas.addEventListener("pointerdown", (e) => {
  if (!drawObstacle) return;
  e.stopImmediatePropagation(); e.preventDefault();
  const p = pt(e), pts = drawObstacle.points;
  if (pts.length >= 3 && Math.hypot(pts[0][0] - p.x, pts[0][1] - p.y) < 0.8) { finishObstacle(); return; }
  pts.push([Math.round(p.x * 10) / 10, Math.round(p.y * 10) / 10]);
  render();
}, { capture: true });

/* ---------- chat + realtime ---------- */
let chat = [], unread = 0, chatOpen = false, lastChatId = 0;
const chatLabel = () => (unread ? "Chat (" + unread + ")" : "Chat");
async function pullChat() {
  if (!online()) return;
  try {
    const rows = await cloudRequest("/rest/v1/tabletop_messages?game_id=eq." + encodeURIComponent(cloudGameId) + "&id=gt." + lastChatId + "&select=id,author,side,body,created_at&order=id.asc&limit=100");
    if (!rows.length) return;
    chat.push(...rows); lastChatId = rows.at(-1).id;
    const fresh = rows.filter((r) => r.author === "ai");
    if (!chatOpen && fresh.length) { unread += fresh.length; toast("💬 " + fresh.at(-1).body.slice(0, 140), 6000); }
    if (chatOpen) document.querySelector("#chatLog") && drawChat(document.querySelector("#chatLog"));
    updatePhaseBar();
  } catch {}
}
function drawChat(box) { box.replaceChildren(...chat.slice(-80).map((m) => el("div", { class: m.author === "ai" ? "ai" : "" }, el("b", {}, m.author === "ai" ? "AI" : "You", m.side ? " (" + SIDE_SHORT[m.side] + ")" : "", ": "), m.body))); box.scrollTop = 1e9; }
function openChat() {
  unread = 0; chatOpen = true;
  const d = sheet("Table chat", (b) => {
    const log = el("div", { id: "chatLog" }), input = el("input", { placeholder: online() ? "Message the AI opponent…" : "Sign in to chat", style: "flex:1", disabled: !online() });
    const send = async () => { const t = input.value.trim(); if (!t) return; input.value = ""; try { await cloudRequest("/rest/v1/tabletop_messages", { method: "POST", body: { game_id: cloudGameId, author: "player", body: t } }); await pullChat(); } catch (e) { toast("Chat failed: " + e.message); } };
    input.onkeydown = (e) => { if (e.key === "Enter") send(); };
    b.append(log, el("div", { class: "btns", style: "margin-top:8px" }, input, btn("Send", send)), el("p", { class: "muted" }, "The AI reads this with get_events_since and replies with send_message."));
    drawChat(log);
  });
  d.addEventListener("close", () => { chatOpen = false; updatePhaseBar(); });
}

let rtGame = null, rtClient = null;
async function realtime() {
  if (!online() || rtGame === cloudGameId) return;
  try {
    if (!rtClient) {
      const { createClient } = await import("https://esm.sh/@supabase/supabase-js@2.45.4");
      rtClient = createClient(CLOUD_URL, CLOUD_KEY, { auth: { persistSession: false, autoRefreshToken: false } });
    }
    rtClient.realtime.setAuth(cloudSession.access_token);
    rtClient.removeAllChannels();
    rtGame = cloudGameId;
    const f = "game_id=eq." + cloudGameId;
    rtClient.channel("game-" + cloudGameId)
      .on("postgres_changes", { event: "*", schema: "public", table: "tabletop_proposals", filter: f }, () => { if (typeof pollProposals === "function") pollProposals(); toast("New proposal from the AI — review the board."); })
      .on("postgres_changes", { event: "UPDATE", schema: "public", table: "tabletop_games", filter: "id=eq." + cloudGameId }, () => { if (typeof pollProposals === "function") pollProposals(); })
      .on("postgres_changes", { event: "INSERT", schema: "public", table: "tabletop_messages", filter: f }, pullChat)
      .subscribe();
  } catch (e) { console.warn("realtime unavailable; polling", e); rtGame = cloudGameId; }
}
setInterval(() => { dropProvisionalContent(); if (!online()) return; if (rtGame !== cloudGameId) { chat = []; lastChatId = 0; unread = 0; realtime(); } pullChat(); if (!sheets) loadSheets().then(render); if (rtClient && cloudSession?.access_token) rtClient.realtime.setAuth(cloudSession.access_token); }, 6000);

/* ---------- sign-in / map status ---------- */
const banner = el("div", { id: "hudBanner", style: "position:absolute;left:50%;bottom:52px;transform:translateX(-50%);z-index:3;background:#3b2a12f0;border:1px solid #d9a441;border-radius:8px;padding:6px 10px;font-size:13px;display:none;max-width:92%" });
$("boardArea").append(banner);
let bannerHidden = "";
function updateBanner() {
  let text = "", action = null;
  if (!cloudSession) { text = "Not signed in — showing the offline sample board. Sign in to load your saved game and its map."; action = ["Sign in", () => { $("barMenu").click(); $("cloudEmail")?.scrollIntoView({ block: "center" }); $("cloudEmail")?.focus(); }]; }
  else if (cloudRevision === null) { text = "Signed in. Load a game to see its map."; action = ["Games", () => $("barGames").click()]; }
  else if (!activeCatalogMap && gameMapId) { text = "This game's map didn't load."; action = ["Retry", async () => { try { activeCatalogMap = await fetchCatalogMap(gameMapId); render(); } catch (e) { toast("Map load failed: " + e.message); } }]; }
  if (text && text === bannerHidden) text = "";
  banner.style.display = text ? "block" : "none";
  if (text) { const t = text; banner.replaceChildren(text, " ", action ? btn(action[0], action[1]) : "", " ", btn("×", () => { bannerHidden = t; updateBanner(); })); }
}
setInterval(updateBanner, 1500);

// After sign-in with no game selected, open the most recently played game automatically.
let autoLoaded = false;
setInterval(async () => {
  if (autoLoaded || !cloudSession || cloudRevision !== null || window.bootLoading) return;
  autoLoaded = true;
  try {
    const games = await refreshGames();
    const id = cloudGameId && games.some((g) => g.id === cloudGameId) ? cloudGameId : games[0]?.id;
    if (id) { if (await loadGame(id)) toast("Loaded " + (games.find((g) => g.id === id)?.name || "game")); }
    else startSince = 0; // no games yet: the start screen offers Games right away
  } catch (e) { startSince = 0; toast("Couldn't open your game: " + e.message, 6000); }
}, 700);

// After a drag, a single-model unit's centre follows its model (dragging it in model mode moves the model only).
canvas.addEventListener("pointerup", () => { const u = selUnit(); if (u && !drag && E.isOnTable(u) && u.models?.length === 1 && E.recentreUnit(u)) render(); });

/* ---------- choosing casualties ----------
   "−Model" opens a bar listing the unit's models by number, kind and gear; tap them there or on the board to mark
   them, then remove exactly those. The numbers (E.modelLabel) are the ones the AI uses in remove_models. */
let picking = null; // { id, mids: Set } removing casualties, or { id, order: [mids], alloc } allocating an attack's damage
const pickUnit = () => picking && units.find((v) => v.id === picking.id);
// The units whose models the picker shows: the whole target unit when allocating damage, else the one unit.
const pickUnits = () => { const u = pickUnit(); return !u ? [] : picking.alloc || picking.orderPick || picking.modelPick ? membersOf(u).filter((v) => E.isOnTable(v)) : [u]; };
const pickKey = (v, m) => (picking?.alloc || picking?.orderPick || picking?.modelPick ? v.id + ":" + m.mid : m.mid);
// Choosing the allocation order (picking.orderPick): a tapped model puts its group next.
const groupOfKey = (k) => picking?.orderPick?.groups.find((g) => g.models.some((m) => m.unit + ":" + m.mid === k))?.id;
// Choosing models (picking.modelPick): after the saves, the target player taps which of a group's identical models
// take the damage, in order; the board shows the outcome as they go. Kept in A.alloc.prefer.
function startModelPick(A) {
  const tv = units.find((x) => x.id === A.v.id) || A.v;
  picking = { id: tv.id, mids: new Set(), order: (A.alloc?.prefer || []).map((p) => p.unit + ":" + p.mid), modelPick: { A } };
  pickBar(); render();
}
const modelOutcome = () => { const res = attackCalc(picking.modelPick.A).steps.save.resolution; return res || { hits: [], slain: [] }; };
function startOrderPick(A, groups) {
  const tv = units.find((x) => x.id === A.v.id) || A.v;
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
function startPick(u) {
  if (!u?.models?.length) return;
  E.upgradeUnit(u);
  picking = { id: u.id, mids: new Set() };
  pickBar(); render();
}
function endPick() { picking = null; document.getElementById("pickBar")?.remove(); render(); }
function togglePick(mid) {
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
function pickBar() {
  const u = pickUnit();
  if (!u) return endPick();
  let bar = document.getElementById("pickBar");
  if (!bar) { bar = el("div", { id: "pickBar" }); document.getElementById("boardArea")?.append(bar); }
  const n = picking.mids.size;
  bar.classList.toggle("top", Number(u.y) > 30); // keep the unit's models in view
  const W = (m) => (E.maxWounds(u, m) ? " · " + (m.wounds ?? E.maxWounds(u, m)) + "/" + E.maxWounds(u, m) + "W" : "");
  if (picking.modelPick) {
    const P = picking, { A } = P.modelPick, ms = pickUnits(), out = modelOutcome(), key = (x) => x.unit + ":" + x.mid;
    const lost = new Map(), slain = new Set(out.slain.map(key));
    for (const h of out.hits) lost.set(key(h), (lost.get(key(h)) || 0) + h.damage);
    const fate = (k) => (slain.has(k) ? " ☠" : lost.get(k) ? " −" + lost.get(k) + "W" : "");
    return bar.replaceChildren(
      el("div", { class: "head" }, el("b", {}, unitTitle(u)), el("span", { class: "muted" }, " · tap models in the order you want them to take the damage (a wounded model always goes first) · ☠ slain")),
      el("div", { class: "list" }, ms.flatMap((v) => v.models.filter((m) => !m.slain).map((m) => {
        const k = pickKey(v, m), o = P.order.indexOf(k);
        return btn((o >= 0 ? (o + 1) + "▸ " : "") + (ms.length > 1 ? v.name + " " : "") + E.modelLabel(v, m) + fate(k), () => togglePick(k), { cls: o >= 0 ? "on" : "" });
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
        return btn((o >= 0 ? (o + 1) + "▸ " : "") + (ms.length > 1 ? v.name + " " : "") + E.modelLabel(v, m), () => togglePick(k), { cls: o >= 0 ? "on" : "", disabled: o < 0 && !E.canAppend(groups, P.order, groupOfKey(k)) });
      }))),
      el("div", { class: "btns" }, btn("Auto", () => finish(null), { title: "A legal order that favours the target" }),
        btn("◂ Attack", () => finish(P.order.length ? [...P.order, ...E.autoOrder(groups.filter((g) => !P.order.includes(g.id)))] : A.alloc?.auto === false ? A.alloc.order : null), { cls: "primary" }),
        btn("Cancel", () => { endPick(); openAttackCard(A); })));
  }
  if (picking.alloc) {
    const P = picking, { chunks, A } = P.alloc, ord = (k) => P.order.indexOf(k), ms = pickUnits();
    const Wv = (v, m) => (E.maxWounds(v, m) ? " · " + (m.wounds ?? E.maxWounds(v, m)) + "/" + E.maxWounds(v, m) + "W" : "");
    return bar.replaceChildren(
      el("div", { class: "head" }, el("b", {}, unitTitle(u)), el("span", { class: "muted" }, " · takes " + chunks.join(", ") + " damage · tap models in the order they take it (a wounded model goes first" + (ms.length > 1 ? (P.alloc.precision ? "; precision: characters may be picked" : "; the bodyguard before its characters") : "") + ")")),
      el("div", { class: "list" }, ms.flatMap((v) => v.models.map((m) => { const k = pickKey(v, m), o = ord(k); return btn((m.slain ? "☠ " : o >= 0 ? (o + 1) + "▸ " : "") + (ms.length > 1 ? v.name + " " : "") + E.modelLabel(v, m) + (m.slain ? " · slain" : Wv(v, m)), () => togglePick(k), { cls: o >= 0 ? "on" : "", disabled: !!m.slain || !mayTake(v) }); }))),
      el("div", { class: "btns" }, btn("◂ Attack", () => { endPick(); openAttackCard(A); }, { title: "Back to the dice" }),
        btn("Apply" + (P.order.length ? "" : " (default order)"), applyAllocation, { cls: "primary" }), btn("Cancel", endPick)));
  }
  bar.replaceChildren(
    el("div", { class: "head" }, el("b", {}, u.name), el("span", { class: "muted" }, " · tap models to remove")),
    el("div", { class: "list" }, u.models.map((m) => btn(E.modelLabel(u, m) + (E.maxWounds(u, m) ? " · " + (m.wounds ?? E.maxWounds(u, m)) + "/" + E.maxWounds(u, m) + "W" : ""), () => togglePick(m.mid), { cls: picking.mids.has(m.mid) ? "on" : "" }))),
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
#pickBar .list{display:flex;flex-wrap:wrap;gap:4px;max-height:30vh;overflow:auto;margin:4px 0}#pickBar .list button{font-size:12px;padding:4px 7px}#pickBar .list button.on{background:#7a2a2a;border-color:#ff8080}
#pickBar .btns{display:flex;gap:6px;justify-content:flex-end}#pickBar.top{bottom:auto;top:8px}`));
// While choosing, a tap on the board marks the model under it (of that unit) instead of moving anything.
canvas.addEventListener("pointerdown", (e) => {
  const u = pickUnit(); if (!u || !e.isPrimary || replay || !E.isOnTable(u)) return;
  const q = pt(e), p = [q.x, q.y];
  const near = pickUnits().filter(mayTake).flatMap((v) => E.modelPolygons(v).map((poly, k) => [E.pointPoly(p, poly), v, k])).sort((a, b) => a[0] - b[0])[0];
  if (!near || near[0] >= 0.3) return; // elsewhere: let the board pan
  e.stopImmediatePropagation(); e.preventDefault();
  const [, v, k] = near;
  if (!v.models[k].slain) togglePick(pickKey(v, v.models[k]));
}, { capture: true });
// Drawn over the board: each model's number, and a red cross on the ones marked.
function drawPick() {
  const u0 = pickUnit(); if (!u0 || replay || !E.isOnTable(u0)) return;
  for (const u of pickUnits()) drawPickOf(u);
}
function drawPickOf(u) {
  const Sx = 20, polys = E.modelPolygons(u), doomed = picking.modelPick ? new Set(modelOutcome().slain.map((x) => x.unit + ":" + x.mid)) : null;
  if (!mayTake(u)) return;
  u.models.forEach((m, i) => {
    const poly = polys[i], c = poly.reduce((a, q) => [a[0] + q[0] / poly.length, a[1] + q[1] / poly.length], [0, 0]);
    const r = Math.max(0.35, Math.min(...poly.map((q) => Math.hypot(q[0] - c[0], q[1] - c[1])))) * Sx;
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

/* ---------- replay ----------
   Steps through a game's effective history (E.savedHistory: undone revisions and their undos left out). The board
   shows each step's saved state; stepping forward slides the units that moved. A branch starts with its parent's
   history up to the branch point. Nothing here saves: while it is open, saves, snapshots, unit drags and cloud
   reloads are off, and Close puts the table back as it was. "Branch from here" writes a new game, never this one. */
let replay = null;
window.replayActive = () => !!replay;
document.head.append(el("style", {}, `
body.replaying #phaseBar,body.replaying #unitCard,body.replaying #targetBar,body.replaying #topDeploy,body.replaying #topSave,body.replaying #topUndo,body.replaying #topRedo,body.replaying #proposalControls,body.replaying #hudBanner,body.replaying #ruleTips,body.replaying #placementControls{display:none!important}
#replayBar{position:fixed;left:0;right:0;bottom:0;z-index:70;background:#14212ae8;border-top:1px solid #33505f;padding:6px 44px calc(6px + env(safe-area-inset-bottom)) 8px;display:flex;flex-direction:column;gap:4px;color:#eaf1f6;font-size:13px}
#replayBar .row{display:flex;gap:6px;align-items:center;flex-wrap:wrap}#replayBar input[type=range]{flex:1;min-width:120px}
#replayBar .cap{max-height:72px;overflow:auto;color:#cfe3ee}#replayBar .cap div{padding:1px 0}#replayBar .where{color:#ffe080;font-weight:700}
#replayBar button,#replayBar select,#replayBar input[type=text]{font-size:13px;padding:5px 8px}#replayBar input[type=text]{flex:1;min-width:140px}`));

async function replaySteps(game, upTo, onProgress) {
  const gid = encodeURIComponent(game.id);
  const all = await eventRows(gid);
  const rows = upTo != null ? all.filter((r) => Number(r.revision) <= Number(upTo)) : all;
  const eff = E.savedHistory(rows).effective;
  const start = all.length // the state before the first save, even when the steps stop at revision 0
    ? (await cloudRequest("/rest/v1/tabletop_events?game_id=eq." + gid + "&revision=eq." + all[0].revision + "&select=prior_state"))[0]?.prior_state
    : (await cloudRequest("/rest/v1/tabletop_games?id=eq." + gid + "&select=state"))[0]?.state;
  const got = new Map();
  for (let k = 0; k < eff.length; k += 20) {
    const chunk = eff.slice(k, k + 20);
    for (const r of await cloudRequest("/rest/v1/tabletop_events?game_id=eq." + gid + "&revision=in.(" + chunk.join(",") + ")&select=revision,action,created_at,next_state")) got.set(Number(r.revision), r);
    onProgress?.(Math.min(eff.length, k + 20), eff.length);
  }
  return [{ game, revision: 0, action: "start", state: start }, ...eff.map((r) => ({ game, revision: r, action: got.get(r)?.action, at: got.get(r)?.created_at, state: got.get(r)?.next_state })).filter((x) => x.state)];
}

// opts.start: "start" (the whole game), "lastTurn" (the previous player turn) or a bookmark label ("R2 Grunts",
// "Armies entered"); opts.play starts playing from there.
async function openReplay(game, opts = {}) {
  if (replay) return;
  if (!online() || game?.id !== cloudGameId) return toast("Open the game first.");
  if (placement) return toast("Finish placing the unit first.");
  endPick();
  if (commitPending) { clearTimeout(commitTimer); const a = commitPending; commitPending = null; await commit(a); } // save a change that was about to be saved
  if (saving || undoing || proposalBusy) return toast("Saving… try again in a moment.");
  const backup = { meta: structuredClone(loadedMetadata), units: structuredClone(units), map: activeCatalogMap, selected, revision: cloudRevision };
  replay = { game, backup, steps: [], i: 0, anim: 0 };
  document.body.classList.add("replaying");
  const bar = el("div", { id: "replayBar" }, el("div", { class: "row" }, "Loading the game's history…"));
  replay.bar = bar; document.body.append(bar);
  shooter = null; targeting = null; drag = null;
  try {
    let steps = await replaySteps(game, null, (n, of) => { bar.firstChild.textContent = "Loading the game's history… " + n + "/" + of; });
    if (game.parent_game_id) {
      const parent = (await cloudRequest("/rest/v1/tabletop_games?id=eq." + encodeURIComponent(game.parent_game_id) + "&select=id,name,parent_game_id,parent_revision").catch(() => []))[0];
      if (parent) { const before = await replaySteps(parent, game.parent_revision).catch(() => []); if (before.length) steps = [...before, ...steps.slice(1)]; }
    }
    if (!replay) return;
    replay.steps = steps; replay.marks = E.replayBookmarks(steps);
    const turns = replay.marks.filter((m) => /^R\d/.test(m.label));
    const at = opts.start === "start" ? 0 : opts.start === "lastTurn" ? (turns.length > 1 ? turns.at(-2) : turns.at(-1))?.index ?? 0
      : opts.start ? replay.marks.find((m) => m.label === opts.start)?.index ?? 0 : steps.length - 1;
    showStep(at);
    if (opts.play && at < steps.length - 1) startPlay();
  } catch (e) { toast("Couldn't load the history: " + e.message, 6000); closeReplay(); }
}

function replayState(st) {
  loadedMetadata = structuredClone(st); delete loadedMetadata.units; delete loadedMetadata.map_id;
  units = structuredClone(st.units || []); units.forEach((u) => { initModels(u); measureOrigin(u); });
  if ((st.map_id || null) !== (activeCatalogMap?.map?.id || null)) fetchCatalogMap(st.map_id).then((m) => { if (replay) { activeCatalogMap = m; render(); } }).catch(() => {});
}

// Slide units that moved between two states, in a straight line from where they were to where they ended.
function replaySlide(a, b) {
  replayState(b);
  const was = new Map((a.units || []).map((u) => [String(u.id), u]));
  const tracks = units.map((u) => {
    const o = was.get(String(u.id));
    if (!o || o.locationState !== "deployed" || u.locationState !== "deployed") return null;
    const om = (o.models || []).length === u.models.length ? o.models.map((m) => [m.x, m.y]) : null;
    if (Math.hypot(o.x - u.x, o.y - u.y) < 0.01 && (o.angle || 0) === (u.angle || 0) && JSON.stringify(om) === JSON.stringify(u.models.map((m) => [m.x, m.y]))) return null;
    return { u, o: { x: o.x, y: o.y, a: o.angle || 0, m: om }, t: { x: u.x, y: u.y, a: u.angle || 0, m: u.models.map((m) => [m.x, m.y]) } };
  }).filter(Boolean);
  if (!tracks.length) return render();
  const t0 = performance.now(), D = 700, token = ++replay.anim;
  const frame = (now) => {
    if (!replay || replay.anim !== token) return;
    const k = Math.min(1, (now - t0) / D), e = k < 0.5 ? 2 * k * k : 1 - (-2 * k + 2) ** 2 / 2;
    for (const { u, o, t } of tracks) {
      u.x = o.x + (t.x - o.x) * e; u.y = o.y + (t.y - o.y) * e;
      const da = ((t.a - o.a + 540) % 360) - 180; u.angle = k < 1 ? o.a + da * e : t.a;
      if (o.m) u.models.forEach((m, i) => { m.x = o.m[i][0] + (t.m[i][0] - o.m[i][0]) * e; m.y = o.m[i][1] + (t.m[i][1] - o.m[i][1]) * e; });
    }
    render();
    if (k < 1) requestAnimationFrame(frame);
  };
  frame(t0); // units start where they were, not where they end
}

function showStep(i, animate = false) {
  if (!replay?.steps.length) return;
  i = Math.max(0, Math.min(replay.steps.length - 1, i));
  const from = replay.i, step = replay.steps[i];
  replay.i = i; replay.anim++; replay.branching = false;
  if (animate && i === from + 1) replaySlide(replay.steps[from].state, step.state); else { replayState(step.state); render(); }
  drawReplayBar();
  if (animate && i === from + 1 && replay.cinema !== false) playStepAttacks(replay.steps[from].state, step.state);
}
// Attacks a replay step added play as cinema, one after another, on the board as it was before them.
async function playStepAttacks(prior, next) {
  const attacks = E.revisionEntries(prior, next).filter((e) => e.kind === "attack");
  if (!attacks.length || !replay) return;
  replay.cinemaBusy = true;
  try { for (const e of attacks) { if (!replay) break; await cinemaReplay(e, prior); } } finally { if (replay) replay.cinemaBusy = false; }
}

function drawReplayBar() {
  const r = replay, steps = r.steps, i = r.i, step = steps[i], st = step.state || {}, t = st.turn || {};
  const where = (step.game.id !== r.game.id ? step.game.name + " · " : "") + (i === 0 ? "Start" : "r" + step.revision) + " · " +
    (t.started ? "R" + t.round + " " + E.sideName(st, t.active) + " " + (E.PHASE_LABEL[t.phase] || t.phase) : st.setup?.deploying ? "Deployment" : "Setup") + (step.at ? " · " + ago(step.at) : "");
  const lines = i === 0 ? ["The game as it began."] : E.stepCaption(steps[i - 1].state, st);
  const range = el("input", { type: "range", min: 0, max: steps.length - 1, value: i, "aria-label": "Step" });
  range.oninput = () => { stopPlay(); showStep(Number(range.value)); };
  const marks = el("select", { title: "Jump to" }, el("option", { value: "" }, "Jump to…"), (r.marks || []).map((m) => el("option", { value: m.index }, m.label)));
  marks.onchange = () => { if (marks.value === "") return; stopPlay(); showStep(Number(marks.value)); };
  const rows = [
    el("div", { class: "row" }, btn("⏮", () => { stopPlay(); showStep(0); }, { title: "First" }), btn("◀", () => { stopPlay(); showStep(i - 1); }, { title: "Back", disabled: i === 0 }),
      btn(r.timer ? "⏸" : "⏵ Play", () => (r.timer ? (stopPlay(), drawReplayBar()) : startPlay()), { title: r.timer ? "Pause" : "Play from here", cls: "primary" }),
      btn("▶", () => { stopPlay(); showStep(i + 1, true); }, { title: "Forward", disabled: i === steps.length - 1 }), btn("⏭", () => { stopPlay(); showStep(steps.length - 1); }, { title: "Last" }),
      range, el("span", { class: "muted" }, (i + 1) + "/" + steps.length)),
    el("div", { class: "where" }, where),
    el("div", { class: "cap" }, (lines.length ? lines : ["No visible change."]).map((l) => el("div", {}, l))),
  ];
  if (r.branching) {
    const nm = el("input", { type: "text", value: E.branchName(step.game.name, st), "aria-label": "Branch name" });
    rows.push(el("div", { class: "row" }, nm, btn("Create branch", async (ev) => {
      ev.target.disabled = true;
      try {
        const id = await cloudRequest("/rest/v1/rpc/tabletop_branch", { method: "POST", body: { p_game: step.game.id, p_revision: step.revision, p_name: nm.value.trim() } });
        r.branched = { id, name: nm.value.trim() }; r.branching = false; drawReplayBar();
      } catch (e) { toast("Couldn't branch: " + e.message, 6000); ev.target.disabled = false; }
    }, { cls: "primary" }), btn("Cancel", () => { r.branching = false; drawReplayBar(); })));
  } else if (r.branched) {
    rows.push(el("div", { class: "row" }, el("span", { style: "flex:1" }, "Branch “" + r.branched.name + "” created."),
      btn("Open it", async () => { const id = r.branched.id; closeReplay(); await loadGame(id).catch((e) => toast(e.message, 6000)); }, { cls: "primary" }),
      btn("Keep watching", () => { r.branched = null; drawReplayBar(); })));
  } else rows.push(el("div", { class: "row" }, marks, btn(r.cinema === false ? "🎬 off" : "🎬 on", () => { r.cinema = r.cinema === false; drawReplayBar(); }, { title: "Play recorded attacks as cinema when stepping forward" }), btn("Branch from here", () => { stopPlay(); r.branching = true; drawReplayBar(); }, { title: "Start a new game from this point; this game is not changed" }),
    el("span", { style: "flex:1" })));
  r.bar.replaceChildren(el("button", { class: "dx", onclick: closeReplay, title: "Close the replay", "aria-label": "Close the replay", style: "position:absolute;right:4px;top:2px" }, "✕"), ...rows);
}

// Play: one step every 1.6 s (the slide takes 0.7 s), from the start if already at the end; stops at the last step.
function startPlay() {
  const r = replay; if (!r || r.timer) return;
  if (r.i >= r.steps.length - 1) showStep(0);
  r.timer = setInterval(() => { if (replay !== r || r.i >= r.steps.length - 1) { stopPlay(); if (replay === r) drawReplayBar(); return; } if (r.cinemaBusy) return; showStep(r.i + 1, true); if (r.i >= r.steps.length - 1) { stopPlay(); drawReplayBar(); } }, 1600);
  drawReplayBar();
}
function stopPlay() { if (replay?.timer) { clearInterval(replay.timer); replay.timer = null; } }
function closeReplay() {
  if (!replay) return;
  stopPlay();
  const b = replay.backup;
  replay.anim++; replay.bar?.remove(); replay = null;
  document.body.classList.remove("replaying");
  loadedMetadata = b.meta; units = b.units; activeCatalogMap = b.map; selected = b.selected;
  render();
  if (cloudRevision !== b.revision) reloadLatest().catch((e) => toast("Couldn't load the latest version: " + e.message, 6000)); // the game moved on meanwhile
}
document.addEventListener("keydown", (e) => {
  if (!replay || e.target.closest?.("input,select,textarea")) return;
  if (e.key === "ArrowRight") { stopPlay(); showStep(replay.i + 1, true); } else if (e.key === "ArrowLeft") { stopPlay(); showStep(replay.i - 1); } else if (e.key === " ") { e.preventDefault(); replay.timer ? (stopPlay(), drawReplayBar()) : startPlay(); } else if (e.key === "Escape") closeReplay();
});

/* ---------- start screen ----------
   Until a game is open, the board is covered: "Opening your game…" while a saved sign-in loads the last game, or a
   choice between signing in and trying the table offline with sample units. It goes as soon as a game is open. */
const startCover = el("div", { id: "startCover" });
document.head.append(el("style", {}, "#startCover{position:absolute;inset:0;z-index:9;background:#101820;display:flex;align-items:center;justify-content:center;padding:16px}#startCover .card{max-width:360px;background:#1b2a35;border:1px solid #33505f;border-radius:12px;padding:16px;color:#eaf1f6;text-align:center}#startCover .btns{justify-content:center;margin-top:10px}"));
let startState = null, startSince = Date.now();
function drawStart() {
  if (!startCover.isConnected) return;
  const hadSession = (() => { try { return !!localStorage.getItem("gdb-cloud-session"); } catch { return false; } })();
  const state = cloudSession || hadSession ? (Date.now() - startSince > 12000 ? "stuck" : "opening") : "signin";
  if (state === startState) return;
  startState = state;
  const offline = btn("Try it offline", () => closeStart(), { title: "Sample units on a plain board; nothing is saved to the cloud" });
  const games = btn(state === "signin" ? "Sign in" : "Open Games", () => openGames(), { cls: "primary" });
  startCover.replaceChildren(el("div", { class: "card" },
    el("h2", { style: "margin:0 0 6px" }, E.APP_NAME),
    state === "opening" ? el("p", { class: "muted" }, "Opening your game…")
      : state === "stuck" ? el("p", { class: "muted" }, autoLoaded && !startSince ? "No game opened yet. Create or pick one in Games, or try the table offline." : "Your game is taking a while to open. Pick one from Games, or try the table offline.")
      : el("p", { class: "muted" }, "Sign in to open your games, or try the table offline."),
    state === "opening" ? null : el("div", { class: "btns" }, games, offline)));
}
function closeStart() { startCover.remove(); render(); }
canvas.parentElement.append(startCover);
drawStart();
const startTimer = setInterval(() => { if (cloudRevision !== null || !startCover.isConnected) { clearInterval(startTimer); closeStart(); } else drawStart(); }, 300);

/* ---------- boot ---------- */
loadRules(); // rule links (ruleText) need the rules at hand
gs();
render();
/* ---------- deployment: roll-off → attacker/defender → alternate placements → battle ---------- */
let lastDeployNext;
const unitLabel = (u) => {
  const st = gs(), riders = st.units.filter((v) => v.attachedTo === u.id && v.side === u.side).map((v) => v.name);
  return u.name + (riders.length ? " + " + riders.join(" + ") : "") + " · " + u.models.length + (u.models.length === 1 ? " model" : " models") + (E.placementCost(u) > 1 ? " · TITANIC (2 placements)" : "");
};
// While deployment runs, units are placed only from the Deployment sheet, which keeps the alternating order.
window.deploymentActive = () => E.deploymentStatus(gs()).active;
function placeUnit(u) {
  document.querySelectorAll("dialog[open]").forEach((d) => d.close());
  selected = u.id; render();
  startPlacement("initial deployment");
}
function reserveUnit(u) {
  snap();
  act({ type: "declare", unit: u.id, status: "reserves" }); // the unit with its leaders, whichever was picked
  commit("save", u.name + " placed in reserves");
}
// Units that deploy on their own: attached leaders go with their unit.
const deployRootsOf = (st, side) => st.units.filter((u) => u.side === side && !(u.attachedTo != null && st.units.some((v) => v.id === u.attachedTo && v.side === u.side)));
// A unit put in reserves during deployment can be brought back and placed after all.
function unreserveUnit(u) {
  snap();
  act({ type: "declare", unit: u.id, status: "undeployed" });
  placeUnit(unitById(u.id));
}
// Declared embarked before placing: the unit (and its attached leaders) rides in the transport and is never placed itself.
function embarkUnit(u, t) {
  snap();
  act({ type: "declare", unit: u.id, status: "embarked", transport: t.id });
  commit("save", u.name + " embarked in " + t.name);
}
// Which transport: a short list, then back to the Deployment sheet.
function pickTransport(u, rides) {
  sheet("Embark " + u.name + " in…", (b, _rb, d) => {
    const st = gs();
    for (const t of rides) {
      const aboard = st.units.filter((v) => v.locationState === "embarked" && v.transportId === t.id).map((v) => v.name);
      b.append(el("div", { class: "strat" }, el("div", { style: "flex:1" }, t.name + " · " + t.locationState + (aboard.length ? " · carrying " + aboard.join(", ") : "")),
        el("div", { class: "btns" }, btn("Embark", () => { embarkUnit(u, t); d.close(); openDeployment(); }, { cls: "primary" }))));
    }
    b.append(el("div", { class: "btns", style: "margin-top:8px" }, btn("Back", () => { d.close(); openDeployment(); })));
  });
}
function unembarkUnit(u) {
  snap();
  act({ type: "declare", unit: u.id, status: "undeployed" });
  commit("save", u.name + " taken out of its transport");
}
function startBattle() {
  let roll = null;
  const d = sheet("First turn", (b, rb) => {
    b.append(el("p", { class: "muted" }, "Deployment is over. Both players roll a D6 (re-roll ties): the highest takes the first turn."),
      el("div", { class: "btns" }, btn(roll ? "Roll again" : "Roll off (D6 each)", () => { roll = E.rollOff(); rb(); }, { cls: roll ? "" : "primary" }),
        roll ? el("span", {}, E.SIDES.map((x) => SIDE_SHORT[x] + " " + roll[x]).join(" vs ") + " → " + SIDE_NAME[roll.winner] + " goes first") : null));
    if (roll) b.append(el("div", { class: "btns" }, btn("Start: " + SIDE_NAME[roll.winner] + " goes first ▸", () => { d.close(); begin(roll.winner, roll); }, { cls: "primary" })));
    else b.append(el("details", {}, el("summary", { class: "muted" }, "Rolled with real dice?"), el("div", { class: "btns" }, ...E.SIDES.map((x) => btn(SIDE_NAME[x] + " won, goes first", () => { d.close(); begin(x, { winner: x }); })))));
  });
  async function begin(first, rolloff) {
    snap();
    act({ type: "finish_deployment", firstSide: first, rolloff });
    lastDeployNext = undefined;
    await commit("turn", "Battle begins · " + SIDE_NAME[first] + " takes the first turn" + (rolloff?.p1 ? " (" + E.SIDES.map((x) => SIDE_SHORT[x] + " " + rolloff[x]).join(" vs ") + ")" : ""));
    phaseRules("command", first);
  }
}
function openDeployment() {
  let roll = null;
  const d = sheet("Deployment", (b, rb) => {
    const st = gs(), dep = E.deploymentStatus(st), setup = (st.setup ??= {});
    // Army names
    const names = E.SIDES.map((x) => {
      const i = el("input", { type: "text", value: setup.names?.[x] || "", placeholder: E.sideName({ ...st, setup: { ...setup, names: {} } }, x), style: "flex:1;min-width:120px" });
      i.onchange = () => { act({ type: "player_setup", side: x, name: i.value.trim() || null }); commit("save", "Army name: " + E.sideName(gs(), x)); rb(); };
      return el("label", { class: "btns", style: "flex:1" }, el("span", { style: "color:" + SIDE_COLOR[x] + ";font-weight:700" }, "●"), i);
    });
    b.append(el("h3", {}, "Armies"), el("div", { class: "btns" }, ...names));
    // Roll-off and roles
    b.append(el("h3", {}, "Roll-off"));
    const choose = (winner) => el("div", { class: "btns" }, el("span", { class: "muted" }, SIDE_NAME[winner] + " chooses:"),
      btn(SIDE_NAME[winner] + " attacks", () => begin(winner, winner), { cls: "primary" }), btn(SIDE_NAME[winner] + " defends", () => begin(E.otherSide(winner), winner)));
    const begin = (attacker, winner) => {
      snap();
      act({ type: "start_deployment", attacker, rolloff: roll ? { ...roll } : winner ? { winner } : null });
      lastDeployNext = undefined;
      commit("turn", "Deployment: " + SIDE_NAME[attacker] + " attacker, " + SIDE_NAME[E.otherSide(attacker)] + " defender (places first)");
      rb();
    };
    if (dep.attacker) b.append(el("p", {}, SIDE_NAME[dep.attacker] + " is the attacker; " + SIDE_NAME[dep.defender] + " is the defender and placed first." + (setup.rolloff?.p1 ? " Roll-off: " + E.SIDES.map((x) => SIDE_SHORT[x] + " " + setup.rolloff[x]).join(" vs ") + "." : "")));
    if (!setup.deployed && st.turn.round === 1) {
      b.append(el("div", { class: "btns" }, btn(roll ? "Roll again" : "Roll off (D6 each)", () => { roll = E.rollOff(); rb(); }),
        roll ? el("span", {}, E.SIDES.map((x) => SIDE_SHORT[x] + " " + roll[x]).join(" vs ") + " → " + SIDE_NAME[roll.winner] + " wins") : null));
      if (roll) b.append(choose(roll.winner));
      else b.append(el("details", {}, el("summary", { class: "muted" }, dep.attacker ? "Change roles" : "Rolled with real dice?"), ...E.SIDES.map((w) => choose(w))));
    }
    // Progress
    if (dep.active) {
      b.append(el("h3", {}, "Placing"));
      b.append(el("p", { class: "muted" }, "Declare reserves and embarked units before placing. Neither counts as a placement, so they don't change whose turn it is."));
      if (dep.done) b.append(el("p", {}, "All units are placed. Roll off for the first turn: the highest goes first."), el("div", { class: "btns" }, btn("Roll for first turn ▸", () => { d.close(); startBattle(); }, { cls: "primary" })));
      else b.append(el("p", {}, el("b", { style: "color:" + SIDE_COLOR[dep.next] }, SIDE_NAME[dep.next]), " places next. An agent playing that army can propose its placement; approve it here as usual."));
      for (const x of E.SIDES) {
        const left = dep.remaining[x].map((id) => st.units.find((u) => u.id === id)).filter(Boolean);
        const empty = (dep.emptyTransports?.[x] || []).map((id) => st.units.find((u) => u.id === id)?.name).filter(Boolean);
        if (empty.length) b.append(el("div", { style: "color:#ffb000;margin-top:6px" }, "⚠ " + empty.join(", ") + ": a dedicated transport must start with a unit embarked."));
        b.append(el("div", { class: "muted", style: "margin-top:6px" }, el("b", { style: "color:" + SIDE_COLOR[x] }, SIDE_NAME[x]), " · placed " + dep.placed[x] + " · " + left.length + " to place" + (dep.reserves[x].length ? " · " + dep.reserves[x].length + " in reserves" : "")));
        const transports = E.deployTransports(st, x);
        const place = (u) => (x === dep.next || confirm("It's " + SIDE_NAME[dep.next] + "'s turn to place. Place this " + SIDE_NAME[x] + " unit anyway?")) && placeUnit(u);
        const embarkBtn = (u, title) => { const rides = transports.filter((t) => t.id !== u.id); return rides.length ? btn("Embarked", () => pickTransport(u, rides), { title }) : null; };
        b.append(...unitPicker([
          { label: left.length ? "To place" + (x === dep.next ? " (tap a unit to place it)" : "") : "", units: left, dim: x !== dep.next, primary: place, primaryLabel: "Place",
            note: (u) => (E.placementCost(u) > 1 ? " · TITANIC (2 placements)" : ""),
            actions: (u) => [btn("Place", () => place(u)), btn("Reserves", () => { reserveUnit(u); rb(); }), embarkBtn(u, "Declare this unit embarked in a transport: it isn't placed itself")] },
          { label: "Embarked", units: deployRootsOf(st, x).filter((u) => u.locationState === "embarked"), dim: true,
            note: (u) => " · in " + (st.units.find((t) => t.id === u.transportId)?.name || "?"),
            actions: (u) => [btn("Take out", () => { unembarkUnit(u); rb(); }, { title: "Back to the units still to place" })] },
          { label: "In reserves", units: dep.reserves[x].map((id) => st.units.find((v) => v.id === id)).filter(Boolean), dim: true,
            actions: (u) => [btn("Place instead", () => unreserveUnit(u), { title: "Take it out of reserves and place it on the table" }), embarkBtn(u, "Declare this unit embarked in a transport instead")] },
        ], rb));
      }
      if (!dep.done) b.append(el("div", { class: "btns", style: "margin-top:8px" }, btn("Finish deployment now", () => confirm("End deployment with units still unplaced?") && (d.close(), startBattle()))));
    }
    if (setup.deployed || st.turn.round > 1) b.append(el("p", { class: "muted" }, "The battle has started. Reserves and other arrivals: use the unit list below."), btn("Reserves & arrivals…", () => { d.close(); legacyDeploy?.(); }));
  });
}
// Accepting a placement saves it (so an agent sees deployment progress right away).
let placingNames = null, placingIds = null;
$("placementConfirm").addEventListener("click", () => {
  const placed = units.filter((u) => u.placing);
  placingNames = placed.map((u) => u.name);
  placingIds = placed.map((u) => u.id);
}, true);
$("placementConfirm").addEventListener("click", () => {
  if (!placingNames?.length || placement) return;
  for (const id of placingIds || []) recordGesture(id, "deploy");
  const warn = /Warning: (.*?) Adjust/.exec($("status").textContent)?.[1];
  commit("move", "Placed " + placingNames.join(" + ") + (warn ? " · ⚠ " + warn : ""));
  placingNames = null;
});

// Placement bar: formation and model mode right next to Accept (deploying uses the normal movement tools).
{
  const conf = $("placementConfirm");
  const fBtn = el("button", { title: "Cycle the selected unit's formation (compact, abreast, column, loose)" }, "Formation");
  const mBtn = el("button", { title: "Drag single models instead of the whole unit" }, "Models");
  fBtn.onclick = () => { if (!placement?.placed) return toast("Tap the board to place the unit first."); const u = unit(), opts = ["compact", "abreast", "column", "loose"]; snap(); u.formation = opts[(opts.indexOf(u.formation) + 1) % opts.length]; arrange(u); render(); toast("Formation: " + u.formation); };
  mBtn.onclick = () => { if (mode === "measure") mode = "move"; modelMode = !modelMode; syncModeButtons(); render(); };
  conf.before(fBtn, mBtn, " ");
  new MutationObserver(() => { mBtn.textContent = modelMode ? "Models ✓" : "Models"; }).observe($("modeChip"), { childList: true, characterData: true, subtree: true });
}

/* One Deploy button (top bar): it shows until the battle starts and opens the Deployment sheet (roll-off, placing,
   reserves, embarking). Once the battle is on, units arrive from reserves or disembark from the army list (Units). */
$("topDeploy").onclick = () => openDeployment();
function syncDeployButton() {
  const st = gs(), b = $("topDeploy");
  if (b) b.hidden = !!(st.turn?.started || st.setup?.deployed);
}
setInterval(syncDeployButton, 1000); syncDeployButton();

/* ---------- games: one place for sign-in, the current game, new games, saved games and file transfer ---------- */
const ago = (t) => { const s = (Date.now() - new Date(t)) / 1000; return s < 90 ? "just now" : s < 5400 ? Math.round(s / 60) + " min ago" : s < 129600 ? Math.round(s / 3600) + " h ago" : new Date(t).toLocaleDateString(); };
const mapLabel = (m) => m ? m.disposition_a + " / " + m.disposition_b + (m.variant ? " " + m.variant : "") : "Plain board";
let mapList = null;
async function loadMaps() { if (!mapList) mapList = await cloudRequest("/rest/v1/battlefield_maps?status=eq.verified&select=id,disposition_a,disposition_b,variant&order=source_page"); return mapList; }
function openGames() {
  let games = null, user = null, msg = "", hist = null, renaming = null, busy = false;
  const run = async (fn, done) => { if (busy) return; busy = true; msg = "Working…"; rebuild(); try { msg = (await fn()) || ""; } catch (e) { msg = "⚠ " + e.message; } busy = false; if (done) done(); else rebuild(); };
  const refresh = async () => { user = cloudSession ? await cloudRequest("/auth/v1/user") : null; games = user ? await cloudRequest("/rest/v1/tabletop_games?select=id,name,revision,updated_at,parent_game_id,parent_revision&order=updated_at.desc&limit=100") : []; if (user) await loadMaps().catch(() => (mapList = [])); };
  const mapPick = (value) => el("select", {}, el("option", { value: "" }, "Plain board"), (mapList || []).map((m) => el("option", { value: m.id, selected: m.id === value }, mapLabel(m))));
  const curMap = () => activeCatalogMap?.map?.id || "";
  let rebuild = () => {};
  const d = sheet("Games", (b, rb) => {
    rebuild = rb;
    const box = el("div", { class: "games" }); b.append(box);
    box.append(el("div", { class: "msg" }, msg));
    if (games === null) { box.append(el("p", { class: "muted" }, "Loading…")); refresh().catch((e) => (msg = "⚠ " + e.message)).finally(rebuild); return; }
    // Account
    if (!user) {
      // Sign in in this window, whatever browser opened it: paste the email's link here instead of opening it.
      const link = el("input", { type: "text", autocomplete: "one-time-code", placeholder: "Code (or link) from the email" });
      let email = null;
      const verify = () => run(async () => { await cloudVerifyCode(link.value, codeEmail || email?.value); games = null; return "Signed in."; });
      link.onkeydown = (e) => { if (e.key === "Enter") verify(); };
      link.onpaste = () => setTimeout(verify, 0);
      if (codeEmail) {
        box.append(el("section", {}, el("h3", {}, "Sign in"),
          el("p", { class: "muted" }, "Type the code we emailed to " + codeEmail + ". You can also paste the email's link (right-click, Copy link); opening it instead signs in the browser it opens in."),
          el("div", { class: "btns" }, link, btn("Sign in", verify, { cls: "primary" })),
          el("div", { class: "btns" }, btn("Send a new code", () => run(() => cloudSendCode(codeEmail))), btn("Use another email", () => { codeEmail = null; msg = ""; rebuild(); }))));
        setTimeout(() => link.focus(), 0);
      } else {
        email = el("input", { type: "email", placeholder: "you@example.com", autocomplete: "email" });
        box.append(el("section", {}, el("h3", {}, "Sign in"), el("p", { class: "muted" }, "Cloud games need an account. We'll email you a sign-in code to type here."),
          el("div", { class: "btns" }, email, btn("Email me a code", () => run(() => cloudSendCode(email.value)), { cls: "primary" })),
          el("div", { class: "btns" }, link, btn("Sign in", verify))));
      }
    }
    const cur = games.find((g) => g.id === cloudGameId);
    // This game
    if (cur) {
      const nm = el("input", { type: "text", value: cur.name, title: "Rename this game" });
      const doRename = () => nm.value.trim() && nm.value.trim() !== cur.name && run(async () => { await cloudRequest("/rest/v1/rpc/tabletop_rename", { method: "POST", body: { p_game: cur.id, p_name: nm.value.trim() } }); cur.name = nm.value.trim(); return "Renamed."; });
      nm.onchange = doRename; nm.onkeydown = (e) => { if (e.key === "Enter") nm.blur(); };
      const lay = mapPick(curMap());
      box.append(el("section", {}, el("h3", {}, "This game"),
        el("div", { class: "btns" }, nm),
        el("div", { class: "muted", style: "margin:4px 0" }, "Revision " + cloudRevision + " · saved " + ago(cur.updated_at) + " · " + mapLabel(activeCatalogMap?.map)),
        cur.parent_game_id ? el("div", { class: "muted" }, "Branched from " + (games.find((g) => g.id === cur.parent_game_id)?.name || "a deleted game") + " at r" + cur.parent_revision) : null,
        el("div", { class: "btns" },
          btn("Save now", () => run(async () => { await commit("save", "Saved"); games = null; return "Saved (revision " + cloudRevision + ")."; }), { cls: "primary" }),
          btn("Copy link", () => run(async () => { const u = new URL(location.href); u.search = "?game=" + cur.id; u.hash = ""; await navigator.clipboard.writeText(u.toString()); return "Link copied. It only opens for your account."; })),
          btn("Replay", () => { d.close(); openReplay(cur); }, { title: "Step through this game's history; branch from any point" }),
          btn(hist ? "Hide history" : "History", () => hist ? (hist = null, rebuild()) : run(async () => { hist = await cloudRequest("/rest/v1/tabletop_events?game_id=eq." + encodeURIComponent(cur.id) + "&select=revision,action,created_at&order=revision.desc&limit=20"); }))),
        hist ? el("div", { class: "muted", style: "max-height:140px;overflow:auto;margin-top:4px" }, hist.map((h) => el("div", {}, "r" + h.revision + " · " + h.action + " · " + ago(h.created_at)))) : null,
        el("div", { class: "btns", style: "margin-top:6px" }, el("span", { class: "muted" }, "Layout"), lay, btn("Change", () => lay.value !== curMap() && run(async () => {
          if (!confirm("Change the battlefield layout? Unit positions stay where they are.")) return "";
          act({ type: "layout", map_id: lay.value || null }); activeCatalogMap = await fetchCatalogMap(lay.value); render(); await commit("save", "Layout: " + mapLabel(activeCatalogMap?.map)); return "Layout changed and saved.";
        })))));
    } else if (user) box.append(el("section", {}, el("h3", {}, "This game"), el("p", { class: "muted" }, cloudGameId ? "The selected game isn't in your list." : "Not saved to the cloud yet. Create a game below to save this table, or open one of your games.")));
    // New game
    if (user) {
      const today = new Date().toLocaleDateString(undefined, { month: "short", day: "numeric" });
      const name = el("input", { type: "text", value: SIDE_NAME.p1 + " vs " + SIDE_NAME.p2 + " · " + today });
      const lay = mapPick(curMap());
      const copy = el("input", { type: "radio", name: "ng", checked: true }), empty = el("input", { type: "radio", name: "ng" });
      box.append(el("section", {}, el("h3", {}, "New game"),
        el("div", { class: "btns" }, name), el("div", { class: "btns", style: "margin-top:6px" }, el("span", { class: "muted" }, "Layout"), lay),
        el("label", { class: "opt" }, copy, "Copy the units on this table (positions, wounds and turn)"),
        el("label", { class: "opt" }, empty, "Empty table: import army lists next"),
        el("div", { class: "btns" }, btn("Create game", () => run(async () => {
          const nmv = name.value.trim(); if (!nmv) throw Error("Give the game a name.");
          let state;
          if (copy.checked) { state = cloudState(); if (lay.value) state.map_id = lay.value; else delete state.map_id; }
          else state = { version: E.STATE_VERSION, board: { width: 44, height: 60 }, units: [], ...(lay.value ? { map_id: lay.value } : {}) };
          const rows = await cloudRequest("/rest/v1/tabletop_games", { method: "POST", body: { owner_id: user.id, name: nmv, state } });
          if (!rows?.[0]?.id) throw Error("No game returned.");
          cloudRevision = null; // the new game already holds this table; nothing to lose
          await loadGame(rows[0].id);
          games = null;
          if (empty.checked) { d.close(); openArmy(); return; }
          return "Created “" + nmv + "”.";
        }), { cls: "primary" }))));
    }
    // Saved games
    if (user) {
      const list = el("section", {}, el("h3", {}, "Your games (" + games.length + ")"));
      if (!games.length) list.append(el("p", { class: "muted" }, "No saved games yet."));
      // Branches sit under the game they came from.
      const ids = new Set(games.map((g) => g.id)), kids = new Map(), tree = [];
      for (const g of games) if (g.parent_game_id && ids.has(g.parent_game_id)) kids.set(g.parent_game_id, [...(kids.get(g.parent_game_id) || []), g]);
      const walk = (g, depth) => { tree.push([g, depth]); for (const k of kids.get(g.id) || []) walk(k, depth + 1); };
      for (const g of games) if (!(g.parent_game_id && ids.has(g.parent_game_id))) walk(g, 0);
      for (const [g, depth] of tree) {
        const isCur = g.id === cloudGameId;
        let nameEl = el("b", {}, g.name);
        if (renaming === g.id) {
          nameEl = el("input", { type: "text", value: g.name });
          nameEl.onkeydown = (e) => { if (e.key === "Enter") nameEl.blur(); if (e.key === "Escape") { renaming = null; rebuild(); } };
          nameEl.onchange = () => run(async () => { await cloudRequest("/rest/v1/rpc/tabletop_rename", { method: "POST", body: { p_game: g.id, p_name: nameEl.value } }); g.name = nameEl.value.trim(); renaming = null; return "Renamed."; });
          setTimeout(() => nameEl.focus(), 0);
        }
        list.append(el("div", { class: "row" + (isCur ? " cur" : ""), style: depth ? "margin-left:" + Math.min(depth, 4) * 16 + "px" : "" },
          el("div", { class: "nm" }, depth ? el("span", { class: "muted" }, "↳ ") : null, nameEl, el("span", { class: "muted" }, (isCur ? "Open · " : "") + (g.parent_game_id ? "branch at r" + g.parent_revision + " · " : "") + "r" + g.revision + " · " + ago(g.updated_at))),
          isCur ? null : btn("Open", () => run(async () => { if (await loadGame(g.id)) { d.close(); return; } return ""; }, () => {})),
          btn("✎", () => { renaming = g.id; rebuild(); }, { title: "Rename" }),
          btn("🗑", () => run(async () => {
            if (!confirm("Delete “" + g.name + "” and its whole history? This can't be undone.")) return "";
            await cloudRequest("/rest/v1/tabletop_games?id=eq." + encodeURIComponent(g.id), { method: "DELETE" });
            if (isCur) { cloudGameId = null; cloudRevision = null; localStorage.removeItem("gdb-cloud-game-id"); const u = new URL(location.href); u.searchParams.delete("game"); window.history.replaceState(null, "", u); }
            games = games.filter((x) => x !== g); return "Deleted “" + g.name + "”.";
          }), { title: "Delete" })));
      }
      box.append(list);
        // Only this browser: the default would end every session of the account, including the AI connection (MCP).
      box.append(el("div", { class: "btns" }, el("span", { class: "muted", style: "flex:1" }, "Signed in as " + (user.email || user.id)), btn("Sign out", () => run(async () => {
        await cloudRequest("/auth/v1/logout?scope=local", { method: "POST" }).catch(() => {});
        cloudSession = null; persistSession(); cloudRevision = null; games = null; user = null; return "Signed out.";
      }))));
    }
    // Files
    const file = el("input", { type: "file", accept: "application/json,.json", style: "display:none" });
    file.onchange = () => run(async () => {
      const obj = JSON.parse(await file.files[0].text());
      if (!Array.isArray(obj.units) || obj.board?.width !== 44 || obj.board?.height !== 60) throw Error("That file isn't a " + E.APP_NAME + " game.");
      await cloudLoadState(obj); closeStart(); return "Loaded " + file.files[0].name + ". Create a game or Save to keep it in the cloud.";
    });
    box.append(el("details", {}, el("summary", { class: "muted" }, "Files (offline backup)"),
      el("div", { class: "btns", style: "margin-top:6px" },
        btn("Download .json", () => { const a = el("a", { href: URL.createObjectURL(new Blob([JSON.stringify(cloudState(), null, 2)], { type: "application/json" })), download: ((cur?.name || "battlefield").replace(/[^\w\- ]+/g, "") || "battlefield") + ".json" }); a.click(); }),
        btn("Open .json…", () => file.click()), file)));
  });
  d.classList.add("full");
}
// The Games button opens the new dialog; the drawer's old cloud, layout and file sections are retired.
$("barGames").onclick = () => openGames();
for (const id of ["cloudLogin", "save", "catalogMap"]) { const sec = document.getElementById(id)?.closest("section"); if (sec) sec.hidden = true; }
/* The ☰ menu: Games first. Sections that only repeat controls found elsewhere are hidden, not removed, because other code
   still clicks their buttons: table controls (bottom and top bars, phase bar), vehicle turns (long-press Rotate), dice
   (bottom bar; Advance and Charge roll their own), and the unit/model mode switch (long-press menu). With a game open,
   Games lives here; with none, the bottom bar shows it as the main action. */
const drawerEl = document.getElementById("drawer");
for (const h of drawerEl?.querySelectorAll("section > h2") || []) if (["Table controls", "Vehicle controls", "Dice"].includes(h.textContent.trim())) h.parentElement.hidden = true;
const modeRow = document.getElementById("unitMode")?.parentElement; if (modeRow) modeRow.style.display = "none";
const gameLabel = el("span", { class: "grow muted" });
// Rewatch: the replay, playing (with cinema for attacks) from the last turn or a chosen point.
const rewatchPick = el("select", { title: "Rewatch from a point in the game" });
async function rewatch(start) {
  if (drawerEl?.classList.contains("open")) $("barMenu").click();
  if (!online()) return toast("Open a cloud game first.");
  const [g] = await cloudRequest("/rest/v1/tabletop_games?id=eq." + encodeURIComponent(cloudGameId) + "&select=id,name,parent_game_id,parent_revision").catch(() => []);
  if (!g) return toast("Couldn't find this game.");
  openReplay(g, { start, play: true });
}
rewatchPick.onchange = () => { const v = rewatchPick.value; rewatchPick.value = ""; if (v) rewatch(v); };
let rewatchKey = null;
function syncRewatch() {
  const t = gs().turn || {}, key = [t.round, t.active, t.first, t.started].join("|") + E.sideName(gs(), "p1") + E.sideName(gs(), "p2");
  if (key === rewatchKey) return; rewatchKey = key;
  const order = [t.first || "p1", E.otherSide(t.first || "p1")], opts = [["", "Rewatch from…"], ["start", "The whole game"], ["Armies entered", "Deployment"]];
  if (t.started) for (let r = 1; r <= (t.round || 1); r++) for (const x of order) { opts.push(["R" + r + " " + E.sideName(gs(), x), "R" + r + " " + E.sideName(gs(), x)]); if (r === t.round && x === t.active) break; }
  rewatchPick.replaceChildren(...opts.map(([v, l]) => el("option", { value: v }, l)));
}
drawerEl?.prepend(el("section", {}, el("h2", {}, "Game"), el("div", { class: "flex" }, gameLabel,
  btn("Games…", () => { if (drawerEl.classList.contains("open")) $("barMenu").click(); openGames(); }, { cls: "primary" })),
  el("div", { class: "flex", style: "margin-top:6px" }, el("span", { class: "muted" }, "Rewatch"), btn("▶ Last turn", () => rewatch("lastTurn"), { title: "Play the previous player turn and everything since, attacks as cinema" }), rewatchPick)));
function syncGamesButton() {
  const open = cloudRevision !== null, b = $("barGames");
  if (b) { b.hidden = open; b.classList.toggle("primary", !open); }
  gameLabel.textContent = open ? (window.cloudGameName || "Game open") + " · r" + cloudRevision : "No game open";
  try { syncRewatch(); } catch { /* before the game state is ready */ }
}
setInterval(syncGamesButton, 1000); syncGamesButton();

/* ---------- unit picker ----------
   Units shown as they stand on the table (a grid of their bases in formation, in the army colour, with name and model
   count) or as a compact list with attached leaders under their unit. Used by the Units list and the Deployment sheet.
   groups: [{ label, units, actions(u) -> buttons, primary(u) -> fn for a tap on the unit, dim }]. The choice of view
   is remembered on this device. */
let pickerView = (() => { try { return localStorage.getItem("unitPickerView") || "grid"; } catch { return "grid"; } })();
document.head.append(el("style", {}, `.ugrid{display:grid;grid-template-columns:repeat(auto-fill,minmax(108px,1fr));gap:6px;margin:4px 0}
.ucard{background:#22343f;border-radius:8px;padding:5px;text-align:center;font-size:11px;border-top:3px solid;display:flex;flex-direction:column;gap:3px}
.ucard.off{opacity:.55}.ucard.on{outline:2px solid #9fd3ff}.ucard canvas{align-self:center;cursor:pointer}.ucard b{font-size:12px;cursor:pointer}
.ucard .btns{justify-content:center}.ucard .btns button{font-size:11px;padding:3px 6px}
.urow{display:flex;gap:6px;align-items:center;background:#22343f;border-left:4px solid;border-radius:6px;padding:4px 7px;margin:3px 0;font-size:12px}
.urow.off{opacity:.55}.urow.on{outline:2px solid #9fd3ff}.urow .nm{flex:1;cursor:pointer}.urow .sub{color:#9fb6c3;padding-left:12px}`));
function unitThumb(u, px = 84) {
  const c = el("canvas", { width: px * 2, height: px * 2, style: "width:" + px + "px;height:" + px + "px" }), g = c.getContext("2d");
  try {
    const polys = E.modelPolygons({ ...u, angle: 0 }, 0, 0, 0).filter((p) => p.length);
    const pts = polys.flat();
    if (!pts.length) throw 0;
    const xs = pts.map((p) => p[0]), ys = pts.map((p) => p[1]);
    const x0 = Math.min(...xs), y0 = Math.min(...ys), w = Math.max(...xs) - x0 || 1, h = Math.max(...ys) - y0 || 1;
    const k = Math.min((px * 2 - 12) / w, (px * 2 - 12) / h, 40), ox = (px * 2 - w * k) / 2, oy = (px * 2 - h * k) / 2;
    g.fillStyle = FILL[u.side] || "#888"; g.strokeStyle = DOT[u.side] || "#ccc"; g.lineWidth = 2;
    for (const p of polys) { g.beginPath(); p.forEach(([x, y], i) => (i ? g.lineTo : g.moveTo).call(g, ox + (x - x0) * k, oy + (y - y0) * k)); g.closePath(); g.fill(); g.stroke(); }
  } catch { g.fillStyle = "#3a4d59"; g.font = "bold 28px system-ui"; g.textAlign = "center"; g.fillText("?", px, px + 10); }
  return c;
}
function unitPicker(groups, rebuild) {
  const out = [el("div", { class: "btns", style: "justify-content:flex-end" },
    ["grid", "list"].map((v) => btn(v === "grid" ? "▦ Grid" : "☰ List", () => { pickerView = v; try { localStorage.setItem("unitPickerView", v); } catch { /* per-device convenience only */ } rebuild(); }, { cls: pickerView === v ? "on" : "" })))];
  const st = gs();
  for (const gr of groups) {
    if (!gr.units.length) continue;
    if (gr.label) out.push(el("div", { class: "muted", style: "margin:6px 0 2px" }, gr.label));
    const riders = (u) => E.attachedUnits(st, u).map((v) => v.name);
    const count = (u) => { const a = u.models?.length || 0, all = a + (u.casualties?.length || 0); return a === all ? a + (a === 1 ? " model" : " models") : a + "/" + all + " models"; };
    const tap = (u) => gr.primary ? () => gr.primary(u) : null;
    if (pickerView === "grid") {
      out.push(el("div", { class: "ugrid" }, gr.units.map((u) => {
        const t = unitThumb(u), name = el("b", {}, u.name);
        if (gr.primary) { t.onclick = tap(u); name.onclick = tap(u); t.title = name.title = gr.primaryLabel || "Select"; }
        const rs = riders(u);
        return el("div", { class: "ucard" + ((typeof gr.dim === "function" ? gr.dim(u) : gr.dim) ? " off" : "") + (u.id === selected && gr.mark ? " on" : ""), style: "border-top-color:" + SIDE_COLOR[u.side] },
          t, name, rs.length ? el("span", { class: "muted" }, "+ " + rs.join(", ")) : null, el("span", { class: "muted" }, count(u) + (gr.note ? gr.note(u) : "")),
          gr.actions ? el("div", { class: "btns" }, gr.actions(u)) : null);
      })));
    } else {
      for (const u of gr.units) {
        const nm = el("span", { class: "nm" }, el("b", {}, u.name), " · " + count(u) + (gr.note ? gr.note(u) : ""), ...riders(u).map((r) => el("div", { class: "sub" }, "↳ " + r)));
        if (gr.primary) { nm.onclick = tap(u); nm.title = gr.primaryLabel || "Select"; }
        out.push(el("div", { class: "urow" + ((typeof gr.dim === "function" ? gr.dim(u) : gr.dim) ? " off" : "") + (u.id === selected && gr.mark ? " on" : ""), style: "border-left-color:" + SIDE_COLOR[u.side] },
          nm, gr.actions ? el("div", { class: "btns" }, gr.actions(u)) : null));
      }
    }
  }
  return out;
}

/* ---------- every unit, wherever it is ----------
   The bottom bar's unit button opens a list of both armies: on the table, in reserves, embarked, still to deploy and
   destroyed. Tapping one selects it, so its card (stats, wounds, weapons, stratagems) shows even when it isn't on the
   board; a unit on the table is also brought to the middle of the view. */
const WHERE = { deployed: "On the table", reserves: "In reserves", embarked: "Embarked", undeployed: "Not deployed yet", destroyed: "Destroyed" };
function centerOn(u) {
  if (!E.isOnTable(u)) return;
  const r = canvas.getBoundingClientRect(), sc = fitScale() * view.scale;
  view.ox = r.width / 2 - u.x * S * sc; view.oy = r.height / 2 - u.y * S * sc;
}
let unitQ = "";
/* Once the battle is on, a unit arrives from reserves (walking on, or by the content's arrival rules) or disembarks,
   from the army list: the unit is selected and placed on the board like any placement. */
function arrivalButtons(u) {
  const st = gs();
  if (!(st.turn?.started || st.setup?.deployed)) return [];
  const go = (action) => () => { selected = u.id; document.querySelector("dialog.hud")?.close(); render(); startPlacement(action); };
  if (u.locationState === "reserves") return [btn("Walk on", go("deploy reserves"), { cls: "primary", title: "Arrive from reserves along a battlefield edge" }),
    btn(E.label("dropIn"), go("drop in")), btn(E.label("quickArrival"), go("quick arrival"))];
  if (u.locationState === "embarked") return [btn("Disembark", go("disembark"), { cls: "primary" })];
  return [];
}
/** The units embarked in a transport: every unit aboard (roots: false), or only the ones that get out on their own,
    leaving attached leaders with their unit (roots: true). */
function passengersOf(t, roots = true) {
  if (!t) return [];
  const aboard = units.filter((v) => v.locationState === "embarked" && v.transportId === t.id);
  return roots ? aboard.filter((v) => !(v.attachedTo != null && aboard.some((w) => w.id === v.attachedTo))) : aboard;
}
/** Disembark from a transport (the long-press menu): one unit aboard is placed straight away; several open the unit
    picker showing only them. */
function disembarkFrom(t) {
  const list = passengersOf(t);
  if (!list.length) return toast((t?.name || "This unit") + " carries no units.");
  const go = (u) => { selected = u.id; document.querySelector("dialog.hud")?.close(); render(); startPlacement("disembark"); };
  if (list.length === 1) return go(list[0]);
  sheet("Disembark from " + t.name, (b, rb) => {
    b.append(...unitPicker([{ label: "", units: list, primary: go, primaryLabel: "Disembark", actions: (u) => [btn("Disembark", () => go(u), { cls: "primary" })] }], rb),
      el("p", { class: "muted" }, "Pick the unit to get out, then tap the board where it sets up. Attached leaders come with their unit."));
  });
}
/* Long-press menu: a unit on the table goes into a transport or back into reserves, with every member of its unit
   (attached leaders ride along). Whether the rules allow it is the player's call. */
const transportsFor = (u) => units.filter((t) => t.side === u.side && t.id !== u.id && E.isOnTable(t) && (t.transport || E.unitKeywords(t).includes("TRANSPORT")) && !membersOf(u).some((v) => v.id === t.id));
const canEmbark = (u) => !!u && E.isOnTable(u) && !u.vehicle && !(gs().setup?.deploying && !gs().setup?.deployed) && transportsFor(u).length > 0;
function embarkFrom(u) {
  if (!canEmbark(u)) return toast("No transport of yours on the table for " + (u?.name || "this unit") + ".");
  const rep = repOf(u), list = transportsFor(rep).map((t) => ({ t, d: E.unitDistance(rep, t) })).sort((a, b) => a.d - b.d);
  sheet("Embark " + unitTitle(rep) + " in…", (b, _rb, d) => {
    for (const { t, d: dist } of list) {
      const aboard = units.filter((v) => v.locationState === "embarked" && v.transportId === t.id).map((v) => v.name);
      b.append(el("div", { class: "strat" }, el("div", { style: "flex:1" }, t.name + " · " + dist.toFixed(1) + "″" + (dist > 3 ? " (more than 3″ away)" : "") + (aboard.length ? " · carrying " + aboard.join(", ") : "")),
        el("div", { class: "btns" }, btn("Embark", () => {
          snap(); act({ type: "location", unit: rep.id, action: "embark", transport_id: t.id });
          d.close(); selected = t.id; commit("move", unitTitle(rep) + " embarked in " + t.name);
        }, { cls: dist > 3 ? "" : "primary" }))));
    }
    b.append(el("p", { class: "muted" }, "Every model must end its move within 3″ of the transport, and it must have room; you check that."));
  });
}
function returnToReserves(u) {
  if (!u || !E.isOnTable(u)) return;
  const rep = repOf(u);
  snap(); act({ type: "location", unit: rep.id, action: "reserves" });
  selected = null; commit("move", unitTitle(rep) + " returned to reserves");
}
window.canEmbark = canEmbark;
window.embarkFrom = embarkFrom;
window.returnToReserves = returnToReserves;
window.passengersOf = passengersOf;
window.disembarkFrom = disembarkFrom;
function openUnits() {
  sheet("Units", (b, rebuild) => {
    const q = el("input", { type: "search", placeholder: "Find a unit…", value: unitQ, style: "width:100%;margin-bottom:6px" });
    q.oninput = () => { unitQ = q.value; clearTimeout(q.t); q.t = setTimeout(() => { rebuild(); const n = document.querySelector("dialog.hud input[type=search]"); n?.focus(); n?.setSelectionRange(n.value.length, n.value.length); }, 200); };
    b.append(q);
    const match = (u) => !unitQ.trim() || [u, ...E.attachedUnits(gs(), u)].some((v) => v.name.toLowerCase().includes(unitQ.trim().toLowerCase()));
    const st = gs(), lead = (u) => E.isLeading(st, u) && st.units.some((v) => v.id === u.attachedTo && v.side === u.side);
    const choose = (u) => { selected = u.id; cardMin = false; document.querySelector("dialog.hud")?.close(); centerOn(u); render(); };
    for (const side of E.SIDES) {
      const mine = units.filter((u) => u.side === side && !lead(u) && match(u));
      if (!mine.length) continue;
      b.append(el("h3", { style: "color:" + SIDE_COLOR[side] }, SIDE_NAME[side] + " (" + mine.length + ")"));
      b.append(...unitPicker(Object.entries(WHERE).map(([state, label]) => ({
        label, units: mine.filter((u) => (u.locationState ?? "deployed") === state), primary: choose, mark: true,
        note: (u) => state === "embarked" ? " · in " + (units.find((v) => v.id === u.transportId)?.name || "a transport") : "",
        actions: (u) => [...arrivalButtons(u), ...E.attachedUnits(st, u).map((v) => btn(v.name, () => choose(v), { title: "Open this leader's card" }))],
      })), rebuild));
    }
    if (!units.length) b.append(el("p", { class: "muted" }, "No units yet: import the army lists (Army)."));
  });
}
$("compactUnit").onclick = () => openUnits();

window.battlefieldHud = { cinemaReplay, openFightCard, openRule, openArmy, openGames, openDeployment, E, gs, commit, openObjectives, openSummary, sheetFor, loadSheets };
