// Phase-aware single-screen HUD for the Grim Dark Battles table.
// Loaded as a module after the main script; it uses the main script's globals
// (units, selected, render, snap, unit, loadedMetadata, cloud* helpers) and the shared engine.
import * as E from "./engine.js";
import { $, el, btn, toast, toastEl, sheet } from "./ui/dom.js";
import { connect } from "./ui/bridge.js";
import { openRule, ruleText, ruleLink } from "./card/popups.js";
import { openAttack } from "./card/card.js";
import { weaponsFor, reopenWeapons } from "./card/weapons.js";
import { tapTarget } from "./ui/targeting.js";
import { cpRoundRows, splitCpOffers, appliedRuleKey, cpGainedText, discardLabel } from "./ui/cp.js";
import { rulesGate } from "./ui/rulesGate.js";
import { pinPage } from "./ui/viewport.js";
import { pickModel, resetTarget } from "./ui/pick.js";
import { doubleTapper } from "./ui/doubleTap.js";
import { idlePoller } from "./ui/idle.js";
import { autoLayer, autoLayerState, warningsSeen } from "./ui/autoLayer.js";
import { groupNotes } from "./ui/warnNotes.js";
import { autoFixPlan } from "./ui/autoFix.js";
import { startPick, endPick, drawPick, listenForPicks, choosingDamage, picking } from "./card/pickers.js";
pinPage(); // the page goes back to the top if a browser scrolls it (js/ui/viewport.js)
window.pickModel = (u, p) => pickModel(u, p, worldModel); // model mode: the press takes the nearest model of the unit (js/ui/pick.js)
// The replay being shown (see "replay" below). Declared first: render-time code reads it, and the first render runs
// while this module is still loading.
let replay = null;
window.replayActive = () => !!replay;
let lastPressedModel = null; // { id, mid }: in Model mode, the model last pressed on the board (Back to start returns it)

// The attack card's modules reach the HUD's state and functions through the bridge; each is looked up when called.
connect({ gs: () => gs(), act: (a) => act(a), commit: (...a) => commit(...a), sheetFor: (u) => sheetFor(u), membersOf: (u) => membersOf(u),
  unitById: (id) => unitById(id), unitTitle: (u) => unitTitle(u), visTo: (u, v) => visTo(u, v), factionOf: (u, s) => factionOf(u, s),
  loadRules: () => loadRules(), loadStrats: () => loadStrats(), logDice: (...a) => logDice(...a), cinemaFinale: (...a) => cinemaFinale(...a),
  openShootCard: (u, o) => openShootCard(u, o), openFightCard: (u, o) => openFightCard(u, o),
  groupOf: (u) => groupOf(u), terrain: () => terrain(), finishUnit: (u, melee) => finishUnit(u, melee), enterTargeting: (u) => enterTargeting(u),
  openSheet: (u, s, tab) => openSheet(u, s, tab), sideColor: () => SIDE_COLOR,
  rules: () => rules, strats: () => strats, shooter: () => shooter, replay: () => replay });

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
const world = () => ({ map: activeCatalogMap ? { ...activeCatalogMap.map, features: features() } : null, terrain: terrain(), rules: (u) => unitRules(unitById(u.id) || u) });
function act(action) {
  if (!moveRules.ready) { refuseMove(); throw lockedError(); } // read-only until the game's rules are in
  const r = E.apply(gs(), action, world(), { allow_overrun: true });
  const { units: next, ...rest } = r.state;
  units.splice(0, units.length, ...next);
  for (const k of Object.keys(loadedMetadata)) delete loadedMetadata[k];
  Object.assign(loadedMetadata, rest);
  // A rolled map dropped in Muster (a side's disposition changed) comes off the board too; a save would keep its map_id.
  if (r.applied?.some((x) => x.op === "muster_map" && x.dropped)) activeCatalogMap = null;
  if (action?.type === "datasheet_fix" || action?.op === "datasheet_fix") applySheets();
  return r;
}
const unitById = (id) => units.find((v) => v.id === id);
/** A gesture finished on the board (a drag, a rotation, a placement) is recorded as the action it amounts to, so the
    saved revision's journal lists it; the board already shows its result. */
// A whole-unit drag is one move (the other members of the unit follow it); a single model or a turn moves alone.
// A drag's journal entry carries the corners it added to each model's route (model_routes), as an AI's move does.
function recordGesture(id, type = "move", extra = {}) {
  const u = unitById(id);
  if (!u || replay) return;
  const routes = Array.isArray(extra.model_routes) && extra.model_routes.some((l) => l?.length) ? { model_routes: extra.model_routes } : {};
  E.recordAction(loadedMetadata, { type, unit: u.id, x: u.x, y: u.y, rotation: u.angle ?? 0, models: (u.models || []).map((m) => ({ x: m.x, y: m.y })), ...routes, ...(extra.alone ? { alone: true } : {}) });
}
window.recordGesture = recordGesture;
window.recordAction = (action) => { if (!replay) E.recordAction(loadedMetadata, action); };
// A map's terrain: its catalogue placements applied over the traced features (the traced ones when it has none).
const placedCache = new WeakMap();
const placedFeatures = (m) => {
  if (!m) return [];
  let hit = placedCache.get(m);
  if (!hit || hit.src !== m.features) placedCache.set(m, (hit = { src: m.features, list: E.placeTerrain(m.catalogue, m.placements, m.features || []) }));
  return hit.list;
};
const features = () => placedFeatures(activeCatalogMap);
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
#phaseBar .visitTag{align-self:center;padding:3px 8px;border-radius:10px;border:1px solid #ffe080;color:#ffe080;font-size:12px;font-weight:700;white-space:nowrap}#phaseBar .nav{margin-left:auto;display:flex;gap:4px;position:sticky;right:0;background:#16242e;box-shadow:-8px 0 10px #16242e}#phaseBar .next{background:#226c89;font-weight:700}#phaseBar .prev{padding:0 9px}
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
#hudToast .toastAction{margin-left:8px;padding:3px 9px;font-size:12.5px}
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
dialog.hud .cpside{border-left:5px solid;padding:6px 10px;margin:10px 0;background:#1c2f3a;border-radius:6px}dialog.hud .cpside .cph{display:flex;align-items:center;gap:8px;font-size:15px}dialog.hud .cpover{color:#ff7a70;font-weight:600}
dialog.hud .cplog{margin:4px 0;padding-left:18px;font-size:13px}dialog.hud .cplog li{margin:2px 0}dialog.hud .cplog button{font-size:11px;padding:2px 6px;margin-left:6px}dialog.hud .cprem{font-size:12px;color:#9fb6c3;margin:4px 0}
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
const scoreBtn = el("button", { id: "hudScore", title: "Command points (and victory points)" });

/* The turn button: a tap opens the log; a swipe right goes to the next phase and a swipe left goes back (a correction
   visit). The scroll wheel over it, and the ] and [ keys, do the same. */
let turnSwipe = null, turnSwiped = false, turnWheelAt = 0, turnWheelQuiet = 0;
let phaseBusy = false; // one phase step at a time: a held key or a flick never stacks steps
const phaseStep = async (dir) => {
  if (phaseBusy || replay || !gs().turn?.started) return;
  phaseBusy = true;
  try {
    const cpSaid = await (dir > 0 ? nextPhase() : prevPhase());
    const t = gs().turn;
    toast(posLabel(t) + (t.visit ? " · correcting" : "") + (typeof cpSaid === "string" && cpSaid ? " · " + cpSaid : ""), cpSaid ? 5000 : 1500);
  } finally { phaseBusy = false; }
};
turnBtn.style.touchAction = "none";
turnBtn.addEventListener("pointerdown", (e) => { turnSwipe = { x: e.clientX, y: e.clientY }; turnSwiped = false; });
turnBtn.addEventListener("pointerup", (e) => {
  if (!turnSwipe) return;
  const dx = e.clientX - turnSwipe.x, dy = e.clientY - turnSwipe.y;
  turnSwipe = null;
  if (Math.abs(dx) >= 40 && Math.abs(dx) > Math.abs(dy)) { turnSwiped = true; phaseStep(dx > 0 ? 1 : -1); }
});
turnBtn.addEventListener("pointercancel", () => { turnSwipe = null; });
turnBtn.onclick = () => { if (turnSwiped) { turnSwiped = false; return; } openLog(); };
turnBtn.addEventListener("wheel", (e) => {
  e.preventDefault();
  // One step per scroll gesture: a trackpad flick keeps sending wheel events for a while, so a step needs a pause first.
  const now = Date.now(), quiet = now - turnWheelQuiet;
  turnWheelQuiet = now;
  if (!e.deltaY || quiet < 250 || now - turnWheelAt < 400) return;
  turnWheelAt = now;
  phaseStep(e.deltaY > 0 ? 1 : -1);
}, { passive: false });
document.addEventListener("keydown", (e) => {
  if (e.key !== "]" && e.key !== "[") return;
  if (e.repeat) return;
  if (e.ctrlKey || e.metaKey || e.altKey || e.target.closest?.("input,select,textarea,[contenteditable]") || document.querySelector("dialog[open]")) return;
  e.preventDefault();
  phaseStep(e.key === "]" ? 1 : -1);
});
/** Is the unit (or the model mi, when 0 or more) away from where its current move began? */
window.awayFromStart = E.awayFromStart;
/** Back to start: the unit (or one model, mi) returns to where its current move began, with its route cleared. */
window.resetToStart = (u, mi = -1) => {
  if (!u || replay) return;
  if (window.canDrag?.(u) === false) { refuseMove(); return; } // only a unit the player may move now
  snap();
  try { act({ type: "move_reset", unit: u.id, ...(mi >= 0 ? { model: mi } : {}) }); } catch (e) { if (e.rulesLocked) return; history.pop(); toast(e.message.replace(/^#\d+ \S+ \S+: /, "")); return; }
  commit("move", u.name + " back to start");
};
/** Fix Unit (the unit menu): the engine rearranges the unit and the units attached with it (E.fixUnit), with the table's
    terrain, the unit's rules and, while deploying, its deployment zone. A unit with nothing wrong is left alone ("Nothing
    to fix"); a full solution is applied and saved. Otherwise a sheet lists what is still wrong with
    the best try: Keep best try applies and saves it (the Unit warnings layer then shows what is left), Reset leaves the
    unit as it was. */
// How and when a unit came onto the table (the app's placement records it like the engine's location action does).
window.markArrival = (u, method, from) => E.markArrival(gs(), u, method, from);
window.walkedOnThisTurn = (v) => E.walkedOnThisTurn(gs(), v);
window.fixUnit = (u) => {
  if (!u || replay || u.locationState !== "deployed") return;
  if (refuseMove()) return; // the rules say which checks are lifted: no fix without them
  if (window.canDrag?.(u) === false) { if (!refuseMove()) toast(u.name + " can't move now, so Fix Unit leaves it as it is."); return; } // only a unit the player may move now
  const st = gs(), r = E.fixUnit(st, u.id, terrain(), { rulesOf: (v) => unitRules(unitById(v.id) || v), zoneOf: warnZones(st) });
  const name = membersOf(u).map((v) => v.name).join(" + ") || u.name;
  const keep = (why) => {
    snap();
    try { act({ type: "fix_unit", unit: u.id, positions: r.positions }); } catch (e) { if (e.rulesLocked) return; history.pop(); toast(e.message.replace(/^#\d+ \S+ \S+: /, "")); return; }
    for (const v of membersOf(unitById(u.id))) measureOrigin(v);
    commit("move", why);
  };
  if (r.ok && !r.moved) { toast("Nothing to fix: " + name + " has no overlaps, terrain, range, allowance or coherency problems."); return; }
  if (r.ok) { keep("Fix Unit · " + name); return; }
  const SHOWN = 12, rest = r.issues.length - SHOWN;
  sheet("Fix Unit can't find a full solution", (b, _rb, d) => {
    b.append(el("p", {}, "The best try for " + name + " still has " + (r.issues.length === 1 ? "this problem" : "these problems") + ":"),
      el("ul", { style: "margin:4px 0 8px;padding-left:18px;font-size:12.5px" }, r.issues.slice(0, SHOWN).map((i) => el("li", {}, i.text))),
      el("p", { class: "muted", hidden: rest <= 0 }, "and " + rest + " more"),
      // A best try that moves nothing has nothing to keep: only Reset is offered.
      el("p", { class: "muted", hidden: !!r.moved }, "Nothing to keep: the best try leaves every model where it is."),
      el("div", { class: "btns" },
        r.moved ? btn("Keep best try", () => { d.close(); keep("Fix Unit best try · " + name); }, { cls: "primary", title: "Move the models to the best try; the Unit warnings layer shows what is left" }) : null,
        btn("Reset", () => d.close(), { title: "Leave the unit as it was" })));
  });
};
/** The setting "Tidy models after a move" (the drawer; on unless turned off on this device). */
const TIDY_KEY = "gdb-tidy-moves";
const tidyMovesOn = () => $("tidyMoves")?.checked !== false;
if ($("tidyMoves")) {
  try { $("tidyMoves").checked = localStorage.getItem(TIDY_KEY) !== "0"; } catch { /* per-device convenience only */ }
  $("tidyMoves").onchange = (e) => { try { localStorage.setItem(TIDY_KEY, e.target.checked ? "1" : "0"); } catch { /* per-device convenience only */ } };
}
/** Releasing a move (index.html's settleDrag): the unit and the units attached with it are tidied (E.tidyUnit), keeping
    where the player put what was dragged (the one model of a model drag; every model of the unit otherwise), when the
    engine finds a full solution that moves no model more than RULESET.tidyMax (1″). Ctrl (or Cmd) on release, or the
    setting off, skips it. The tidy is its own undo step
    after the drag's, and is saved with the drag, by the next save. Nothing happens, and nothing is said, during a
    replay or deployment, while the rules load, on a unit the player may not move now, or on a unit still being placed
    (placement stays local until it is confirmed; Fix Unit in the unit menu checks a placed unit's set-up limits). A
    tidy the engine refuses is undone and reported. */
window.autoFix = (drag) => {
  const u = drag && unitById(drag.id);
  if (!u || u.placing || replay || drag.skipFix || !tidyMovesOn() || moveRules.notice() || window.canDrag?.(u) === false) return;
  const st = gs();
  if (E.deploymentStatus(st).active) return;
  const midOf = (v, m, i) => v.id + ":" + (m?.mid ?? i + 1);
  const keep = new Set((drag.modelIndex ?? -1) >= 0 // a model dragged or turned in Model mode
    ? [midOf(u, u.models[drag.modelIndex], drag.modelIndex)]
    : membersOf(u).flatMap((v) => (v.models || []).map((m, i) => midOf(v, m, i))));
  const result = E.tidyUnit(st, u.id, terrain(), { rulesOf: (v) => unitRules(unitById(v.id) || v), zoneOf: warnZones(st), keep });
  const plan = autoFixPlan({ result, ctrl: !!drag.skipFix, enabled: tidyMovesOn(), allowed: true });
  if (!plan.apply) return;
  snap();
  try { act({ type: "fix_unit", unit: u.id, positions: result.positions }); } catch (e) {
    if (e.rulesLocked) return;
    history.pop(); console.warn("Tidy after a move failed", e);
    toast("Couldn't tidy " + u.name + ": " + e.message.replace(/^#\d+ \S+ \S+: /, ""), 6000); return;
  }
  for (const v of membersOf(unitById(u.id))) measureOrigin(v);
  toast(plan.message, 6000, { label: "Undo", run: () => undoAction() });
};
/** The readout's Back to start: the whole unit in Unit mode; in Model mode only the model last pressed (greyed out until
    one of this unit's models has been pressed). */
function backToStart(u, dragged) {
  const t = resetTarget(modelMode, lastPressedModel, u);
  if (!t) return btn("Back to start", null, { title: "In Model mode, press one of this unit's models first: only that model goes back", disabled: true });
  const label = t.mi < 0 ? "Back to start" : "Model #" + t.mid + " back to start";
  return btn(label, () => { const v = unitById(u.id); if (v) window.resetToStart(v, t.mi); }, { title: t.mi < 0 ? "Return the unit to where its move began" : "Return only this model to where its move began", disabled: !!dragged });
}
/** Backspace: Back to start for the hovered model (Model mode) or the hovered, else selected, unit (Unit mode). A key it
    does nothing with is left to the page: during a replay, or on a unit the player can't move now. */
function backspaceReset(e) {
  if (e.key !== "Backspace" || replay) return;
  if (e.ctrlKey || e.metaKey || e.altKey || e.target.closest?.("input,select,textarea,[contenteditable]") || document.querySelector("dialog[open]")) return;
  const h = hover && unitById(hover.id);
  if (modelMode && !h) return; // Model mode acts on the hovered model only
  const u = h || unitById(selected);
  if (!u || u.locationState !== "deployed") return;
  if (window.canDrag?.(u) === false) { window.refuseMove?.(); return; }
  e.preventDefault();
  window.resetToStart(u, modelMode ? hover.mi : -1);
}
document.addEventListener("keydown", backspaceReset);
scoreBtn.onclick = () => openCommandPoints();
const phaseBar = el("div", { id: "phaseBar", role: "toolbar", "aria-label": "Phase actions" });
$("bottom-bar").before(phaseBar);
const card = el("div", { id: "unitCard" });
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



/* ---------- persistence ---------- */
let saving = false;
/* Saved history keeps a whole state only at keyframes (a game's first save, or a save sent without a change); other
   saves store what they changed (js/engine/history.js). The app holds the open game's history in memory
   (E.historyCache): each save sends its change from the state saved at the revision it builds on, and undo, redo and
   rollback rebuild states from memory. Reaching back before the game was opened fetches the rows once. */
const reader = E.historyReader((path) => cloudRequest("/rest/v1/" + path));
const firstSavedState = reader.start, historyRows = reader.rows;
const savedStates = E.historyCache({ load: (rev, upTo, from) => reader.load(encodeURIComponent(cloudGameId), rev, upTo, from) });
const savedHist = () => { if (savedStates.game !== cloudGameId) savedStates.reset(cloudGameId); return savedStates; };
/** Remember the state saved at revision rev of game gid. action and change: the save made here that produced it and
    the change it sent. Call it before the state is loaded onto the table, which changes it. */
window.noteSaved = (gid, rev, state, action, change) => { if (!gid || E.musterActive(state)) return; /* a Muster save has no history row */ if (savedStates.game !== gid) savedStates.reset(gid); savedStates.put(rev, state, action, change); };
/** What state changes from the state saved at the table's revision, for tabletop_commit's p_change; null (save a
    keyframe) when that state isn't known here. */
window.saveChange = (state) => {
  const base = cloudGameId && cloudRevision != null ? savedHist().peek(cloudRevision) : null;
  return base ? E.recordChange(base, state) : null;
};
/* Every save logs what changed since the last saved state (moves, placements): see E.recordSave. index.html's Save
   buttons call it too. Undo and redo don't: they write a stored state back untouched. */
window.beforeSave = () => E.recordSave(savedBaseline(), gs(), { warnings: saveWarnings() });
/** The table's warnings for a save to keep on each unit's log entry for this phase; undefined (entries left as they
    were) while the game's rules are not in, as the move rows need them. */
function saveWarnings() {
  if (!moveRules.ready) return undefined;
  try { const st = gs(); return E.unitWarnings(st, { ctx: terrain(), rulesOf: (u) => unitRules(u), zoneOf: warnZones(st) }); }
  catch (e) { console.warn("warnings", e); return undefined; }
}
/** The last saved state (the baseline), or null when there is none. */
function savedBaseline() { try { return proposalBaseline ? JSON.parse(proposalBaseline) : null; } catch { return null; } }
/** Every app save goes through this: the new revision of game gid. While the state is in Muster it is kept without a
    history row (tabletop_muster_save); the save that ends Muster is a keyframe (no change), as the stored state before
    it has no history; any other save sends its change. Reads the baseline (the last saved state), so call it before
    the baseline is updated. */
window.saveGameState = async (gid, expectedRevision, state, action, change) => {
  if (E.musterActive(state)) return await cloudRequest("/rest/v1/rpc/tabletop_muster_save", { method: "POST", body: { p_game: gid, p_expected_revision: expectedRevision, p_state: state } });
  return await cloudRequest("/rest/v1/rpc/tabletop_commit", { method: "POST", body: { p_game: gid, p_expected_revision: expectedRevision, p_state: state, p_action: action, p_change: E.musterActive(savedBaseline()) ? null : change ?? null } });
};
const inMuster = () => E.musterActive(savedBaseline()) || E.musterActive(gs());
/** Saved history (undo, redo, replay, branching) starts at deployment: Muster saves keep no history. */
const musterNoHistory = () => inMuster() && (toast("Muster has no history yet: undo and replay start at deployment.", 6000), true);
/** Save the table to the cloud game. Returns whether it was saved. */
async function commit(action = "turn", why = "") {
  if (replay) { toast("Close the replay to change the game."); return false; }
  if (refuseMove()) { refusedSave ??= { action, why, gid: cloudGameId, rev: cloudRevision }; return false; }
  render();
  if (!online()) { loadedMetadata.journal = []; toast((why ? why + " · " : "") + "Local only (sign in and load a cloud game to sync)."); return false; }
  if (saving) return false;
  saving = true;
  const gid = cloudGameId, before = history.length; // snapshots taken while this save is in flight (a drag that just started) survive it
  try {
    window.beforeSave();
    const state = JSON.parse(JSON.stringify(cloudState())), journalled = (state.journal || []).length;
    const change = window.saveChange(state);
    const rev = await window.saveGameState(gid, cloudRevision, state, action, change);
    if (gid !== cloudGameId) return true; // saved, but another game was opened meanwhile: its revision, baseline and history are its own
    window.noteSaved(gid, Number(rev), state, action, change);
    cloudRevision = Number(rev);
    savedRedo = { at: cloudRevision, n: 0 }; // a new save ends the chance to redo
    // The next save records only the actions taken after this one (including any taken while this save was in flight);
    // the baseline is the saved state without its journal, which is each revision's own record.
    loadedMetadata.journal = (loadedMetadata.journal || []).slice(journalled);
    proposalBaseline = JSON.stringify({ ...state, journal: [] });
    clearLocalHistory(before); // a save point: local undo never reaches back past it
    $("cloudGameId").textContent = "Game: " + cloudGameId + " · revision " + cloudRevision;
    if (why) toast(why + " · saved r" + cloudRevision);
    return true;
  } catch (e) {
    if (gid !== cloudGameId) return false; // another game is open now: nothing of this save's game to reload
    if (/Revision conflict/.test(e.message)) {
      toast("The game changed elsewhere. Reloading the latest version; redo your last action.", 6000);
      await reloadLatest();
    } else toast("Save failed: " + e.message, 6000);
    return false;
  } finally { saving = false; }
}
async function reloadLatest() {
  const gid = cloudGameId, g = await cloudRequest("/rest/v1/tabletop_games?id=eq." + encodeURIComponent(gid) + "&select=revision,state");
  window.noteSaved(gid, Number(g[0].revision), g[0].state);
  await cloudLoadState(g[0].state);
  cloudRevision = Number(g[0].revision);
  proposalBaseline = JSON.stringify(cloudState());
  $("cloudGameId").textContent = "Game: " + cloudGameId + " · revision " + cloudRevision;
}

/* ---------- undo ----------
   Undo first undoes unsaved local edits (index.html's whole-state snapshots, cleared at every save). With none left,
   it goes back one saved revision by saving the state before that revision again (action "undo"), so the undo itself
   is saved and survives a reload. Redo mirrors it. E.savedHistory decides which revision each one applies to; the
   states and the list of revisions come from the game's history in memory (savedHist). */
let undoing = false;
// How many saved revisions Redo could re-apply, as of revision `at`. Worked out again whenever the revision changes.
let savedRedo = { at: null, n: 0 }, redoFetch = null;
const eventRows = async (gid, select = "revision,action") => {
  const rows = []; // the whole event list, a page at a time (PostgREST returns at most 1000 rows per request)
  for (let page; (page = await cloudRequest("/rest/v1/tabletop_events?game_id=eq." + gid + "&revision=gt." + (rows.at(-1)?.revision ?? 0) + "&select=" + select + "&order=revision.asc&limit=1000")).length;) { rows.push(...page); if (page.length < 1000) break; }
  return rows;
};
/** Whether the table has local edits since the save point (the first local snapshot). Worked out again only when the
    snapshots change, and taken as yes while a piece is being dragged, so a redraw never serialises the game. A change
    made without a snapshot can leave it stale; Redo's saved step still asks before dropping unsaved changes. */
let redoEdits = null;
function unsavedEdits() {
  if (!history.length) return false;
  if (drag && drag.type !== "pan" && drag.type !== "measure") return true;
  if (redoEdits?.first !== history[0] || redoEdits.last !== history.at(-1) || redoEdits.n !== history.length)
    redoEdits = { first: history[0], last: history.at(-1), n: history.length, edited: history[0] !== stateNow() };
  return redoEdits.edited;
}
// Redo is greyed out unless it would do something: a local redo, or a saved redo with no unsaved edits on the table.
function syncRedo() {
  const b = $("redo"), top = $("topRedo"); if (!b) return;
  const rev = cloudRevision;
  const known = online() && rev != null && savedRedo.at !== rev ? savedHist().rowsAt(rev) : null;
  if (known) savedRedo = { at: rev, n: E.savedHistory(known).redoable.length };
  else if (online() && rev != null && savedRedo.at !== rev && !redoFetch && !undoing) {
    const h = savedHist();
    redoFetch = eventRows(encodeURIComponent(cloudGameId))
      .then((rows) => { if (savedHist() === h && h.game === cloudGameId) h.setRows(rows); if (cloudRevision === rev) savedRedo = { at: rev, n: E.savedHistory(rows).redoable.length }; })
      .catch(() => {}).finally(() => { redoFetch = null; syncRedo(); });
  }
  const saved = online() && savedRedo.at === cloudRevision && savedRedo.n > 0 && !unsavedEdits();
  b.disabled = !(future.length || saved);
  if (top) top.disabled = b.disabled;
}
const changeText = (c) => c.text || ({
  moved: () => c.unit + " moved " + c.distance + "″", models: () => c.unit + " models " + c.from + "→" + c.to,
  wounds: () => c.unit + " wounds " + c.from + "→" + c.to, location: () => c.unit + " " + c.from + "→" + c.to,
  score: () => SIDE_SHORT[c.side] + " " + c.kind + " " + c.from + "→" + c.to, effects: () => c.unit + " effects changed", added: () => c.unit + " added", removed: () => c.unit + " removed",
}[c.type]?.() ?? c.type);
async function savedStep(kind) {
  if (!online()) return toast(kind === "undo" ? "Nothing to undo." : "Nothing to redo.");
  if (musterNoHistory()) return;
  undoing = true;
  const base = cloudRevision, gid = encodeURIComponent(cloudGameId);
  try {
    if (JSON.stringify(cloudState()) !== proposalBaseline && !confirm((kind === "undo" ? "Undo" : "Redo") + " the last save? Unsaved changes on the table will be lost.")) return;
    const h = savedHist(), game = cloudGameId;
    const rows = h.rowsAt(base) ?? h.setRows(await eventRows(gid));
    // Undoing the first saved revision asks whether the history keeps a state before it (not one in Muster).
    const first = kind === "undo" && E.savedHistory(rows).effective.at(-1) === Number(rows[0]?.revision);
    const t = E.savedStepTarget(rows, kind, base, { noStart: first && !(await reader.hasStart(gid)) });
    if (t.error === "nothing") return toast(kind === "undo" ? "Nothing earlier to undo." : "Nothing to redo.");
    if (t.error === "stale" || cloudRevision !== base) { toast("The game just changed. Showing the latest version; try again.", 6000); return await reloadLatest(); }
    const after = await h.state(t.revision), before = await h.state(t.revision - 1);
    if (cloudRevision !== base || cloudGameId !== game) { toast("The game just changed. Showing the latest version; try again.", 6000); return await reloadLatest(); }
    const state = { ...(kind === "undo" ? before : after), journal: [] };
    const what = String(rows.find((r) => r.revision === t.revision)?.action || kind).replace(/_/g, " ") + ": " + (E.stepCaption(before, after).slice(0, 2).join("; ") || "no visible change");
    // Save first, against the revision the step was worked out from; the table shows the state only once it is saved.
    let rev;
    const change = window.saveChange(state);
    try { rev = await window.saveGameState(game, base, state, kind, change); }
    catch (e) {
      if (!/Revision conflict/.test(e.message)) throw e;
      toast("The game just changed. Showing the latest version; try again.", 6000); return await reloadLatest();
    }
    const sel = selected;
    window.noteSaved(game, Number(rev), state, kind, change);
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
let sheets = null, sheetsRaw = null, fixesKey = null;
/** The datasheets with this game's corrections laid over the database rows; the engine looks these up. Recomputed when
    the game's corrections change. */
function applyCorrections() {
  if (!sheetsRaw) return sheets;
  const fixes = gs().datasheetFixes || [], key = JSON.stringify(fixes);
  if (sheets && key === fixesKey) return sheets;
  fixesKey = key;
  sheets = E.correctSheets(sheetsRaw, fixes);
  E.useDatasheets(sheets); // the engine looks models' stats up in these (E.modelView, E.maxWounds)
  return sheets;
}
async function loadSheets() {
  if (sheetsRaw || !cloudSession) return sheets;
  try { sheetsRaw = await cloudRequest("/rest/v1/datasheets?edition=eq.11&select=faction,slug,name,base,profiles,ranged,melee,abilities,keywords,faction_keywords,leader_of,source_url&limit=1000"); }
  catch { sheetsRaw = null; return null; }
  applyCorrections();
  // Filling stats from datasheets must not count as an unsaved local edit.
  const clean = typeof proposalBaseline === "string" && proposalBaseline === JSON.stringify(cloudState());
  applySheets();
  if (clean) proposalBaseline = JSON.stringify(cloudState());
  return sheets;
}
const sheetFor = (u) => E.matchDatasheet(u, sheets);
/** Any path that swaps the game (local undo and redo, a load) shows corrections as the game has them now. */
function syncCorrections() { if (sheetsRaw && JSON.stringify(gs().datasheetFixes || []) !== fixesKey) applySheets(); }
function applySheets() { applyCorrections(); for (const u of units) E.applyDatasheet(u, sheetFor(u)); }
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
  ["joins", "Terrain join marks", false], ["terrainIds", "Terrain IDs (A = area, F = piece)", false], ["obstacles", "Solid / low terrain", true], ["labels", "Unit names", true],
  ["status", "Wounds & effects", true], ["paths", "Movement paths", true], ["sight", "Line-of-sight shading (selected unit)", false], ["los", "Line-of-sight lines to target", true], ["attacks", "Attacks this phase", true],
  ["warnings", "Unit warnings", false], ["unitIds", "Unit IDs (unit#model)", false],
];
let layers = {};
try { layers = JSON.parse(localStorage.getItem("gdb-layers") || "{}"); } catch {}
for (const [k, , d] of LAYERS) layers[k] ??= d;
const show = (k) => layers[k] !== false;
const saveLayers = () => { try { localStorage.setItem("gdb-layers", JSON.stringify(layers)); } catch {} };
/* The Unit warnings layer switches itself on while any unit has a warning and back to the player's setting when the
   last one clears (js/ui/autoLayer.js); what it remembers is saved with the layers. */
let warnAuto = autoLayerState({ ...(layers.warningsAuto || {}), on: layers.warnings === true });
let warnRows = []; // the table's warnings as last worked out (drawUnitWarnings)
let warnSeen = null; // whether the table has warnings, as the last full check found (null: not known)
const putWarnAuto = (next) => { warnAuto = next; layers.warnings = next.on; layers.warningsAuto = { auto: next.auto, prior: next.prior }; };
/** Set one layer; the warnings layer through its auto state, as the player's own toggle. */
const putLayer = (k, v) => {
  if (k !== "warnings") { layers[k] = v; return; }
  if (!!v !== show("warnings")) putWarnAuto(autoLayer(warnAuto, { hasWarnings: warnSeen, userToggled: true }));
};
const setLayer = (k, v) => { putLayer(k, v); saveLayers(); render(); };

const MAP_STYLE = {
  attacker_territory: ["territory", "#b94b4b18", "#b94b4b88", 1], defender_territory: ["territory", "#4579b518", "#4579b588", 1],
  attacker_deployment: ["zones", "#b94b4b40", "#b94b4b", 1.5], defender_deployment: ["zones", "#4579b540", "#4579b5", 1.5],
  terrain_area: ["terrain", "#8d8d8d40", "#4a4a4a", 2], dense: ["dense", "#43895bcc", "#27633e", 1], light: ["dense", "#d6bd65cc", "#9a8037", 1],
  // Parts of a piece: floors (a model may end there) drawn lighter, low sections (2" or lower) in their own shade.
  piece_floor: ["dense", "#a9d8b4dd", "#27633e", 0.5], piece_low: ["dense", "#c7a77ccc", "#7a5a2e", 0.5],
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
      for (const f of placedFeatures(data)) {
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

/* Terrain IDs: each area (A13 = logical-13) and piece (F10 = layer-10) named on the board, drawn over the units so
   they can be read on a full table. The names are the map's own ids, so the AI can look up exactly what is meant. */
window.drawTerrainIds = function (g) {
  if (!show("terrainIds") || !activeCatalogMap) return;
  const Sx = 20;
  g.save(); g.font = "bold 12px system-ui"; g.textBaseline = "middle";
  for (const l of E.terrainLabels(features())) {
    const w = g.measureText(l.label).width + 8, h = 16;
    const x = l.x * Sx - w / 2, y = l.kind === "area" ? l.y * Sx + 3 : l.y * Sx - h / 2; // an area's hangs just below its top corner
    g.fillStyle = l.kind === "area" ? "#1d2b36e6" : "#27633ee6"; g.strokeStyle = "#fff"; g.lineWidth = 1;
    g.beginPath(); g.roundRect ? g.roundRect(x, y, w, h, 4) : g.rect(x, y, w, h); g.fill(); g.stroke();
    g.fillStyle = "#fff"; g.textAlign = "left"; g.fillText(l.label, x + 4, y + h / 2 + 0.5);
  }
  g.restore();
};

let layersSheet = null; // the open Map layers sheet, rebuilt when the warnings layer switches itself
function openLayers() {
  layersSheet = sheet("Map layers", (b, rebuild, d) => {
    d.rebuild = rebuild;
    for (const [k, label] of LAYERS) {
      const cb = el("input", { type: "checkbox" }); cb.checked = show(k);
      cb.onchange = () => { putLayer(k, cb.checked); saveLayers(); render(); };
      b.append(el("label", { style: "display:flex;gap:8px;align-items:center;padding:5px 0;font-size:14px" }, cb, label));
    }
    b.append(el("div", { class: "btns", style: "margin-top:8px" },
      btn("Board only", () => { for (const [k] of LAYERS) putLayer(k, ["terrain", "dense", "zones"].includes(k)); saveLayers(); render(); rebuild(); }),
      btn("Defaults", () => { for (const [k, , d] of LAYERS) putLayer(k, d); saveLayers(); render(); rebuild(); })));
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
/** The model under a board point, as { id, mi }, or null: the board's hover cue asks this. */
window.modelAt = function (p) {
  for (const u of units) {
    if (u.locationState !== "deployed" && !u.placing) continue;
    const i = E.modelPolygons(u).findIndex((poly) => E.insidePoly([p.x, p.y], poly));
    if (i >= 0) return { id: u.id, mi: i };
  }
  return null;
};
window.drawMarker = function (u, sel) {
  const Sx = 20;
  // Mode cues: the mouse over a model lights that model in Model mode, or every model of its unit in Unit mode. On a
  // touch screen (no hover), Unit mode outlines the models of a unit of two or more in the army's tint instead.
  const hl = hover && hover.id === u.id && (mode === "move" || mode === "rotate") ? (modelMode ? hover.mi : -2) : -1;
  const tint = touchUI && !modelMode && u.models.length > 1;
  try {
    const polys = E.modelPolygons(u);
    if (!polys.length) return;
    polys.forEach((poly, i) => {
      pathRings([poly], Sx);
      const unknown = E.modelDims(u, u.models[i]).unknown;
      if (hl === -2 || hl === i) { ctx.strokeStyle = "#8fe3ff"; ctx.lineWidth = 8; ctx.stroke(); }
      ctx.fillStyle = FILL[u.side] || "#777"; ctx.fill();
      if (unknown) ctx.setLineDash([3, 3]);
      ctx.strokeStyle = unknown ? "#ffb000" : sel ? "#ffdc63" : tint ? DOT[u.side] || "#ccc" : "#f6f6f6"; ctx.lineWidth = sel ? 2.5 : tint ? 2.8 : 1.4; ctx.stroke(); ctx.setLineDash([]);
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
// approved as usual. Refused when the player has since changed the same units. Returns the rebased proposal's state, the
// revision it now applies to and that revision's state, or false.
window.rebaseStaleProposal = async function (p) {
  const gid = encodeURIComponent(cloudGameId);
  const then = await savedHist().state(Number(p.based_on_revision)).catch(() => null);
  const [g] = await cloudRequest("/rest/v1/tabletop_games?id=eq." + gid + "&select=revision,state");
  if (!then || !g) { toast("Couldn't find the game as it was when the AI proposed this; ask it to propose again.", 6000); return false; }
  const r = E.rebaseProposal(then, p.proposed_state, g.state);
  if (r.conflicts) { toast("You've changed " + r.conflicts.join(", ") + " since the AI proposed this. Reject it and ask the AI to propose again.", 7000); return false; }
  await cloudRequest("/rest/v1/tabletop_proposals?id=eq." + encodeURIComponent(p.id), { method: "PATCH", body: { proposed_state: r.state, based_on_revision: Number(g.revision) } });
  return { state: r.state, revision: Number(g.revision), base: g.state };
};
/** What approving proposal p saves, and the revision the game must be at: its change from the game it was rebased onto
    (rebased: what rebaseStaleProposal returned), else from the table's saved state. A null change saves a keyframe. */
window.approvalChange = function (p, rebased) {
  if (rebased) return { change: E.recordChange(rebased.base, rebased.state), revision: rebased.revision };
  return { change: Number(p.based_on_revision) === cloudRevision ? window.saveChange(p.proposed_state) : null, revision: cloudRevision };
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
  try { drawEngaged(); } catch (e) { console.warn("engaged", e); }
  try { if (show("attacks")) drawAttacks(); } catch (e) { console.warn("attacks", e); }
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

/* ---------- routes: the drawn route of a move, its check and the move readout ----------
   A drag records each model's path (index.html); on release the path joins the unit's route for this phase and is
   tidied by the engine. The check (cost, problems, move type, the rules that apply) is the engine's moveCheck, the same
   one the MCP server runs for the AI's moves. Every problem is a warning, never a block. */
const KIND_LABEL = { move: "Move", advance: "Advance", fall_back: "Fall Back", charge: "Charge", pile_in: "Pile In", consolidate: "Consolidate", surge: "Surge", reactive: "Reactive move", other: "Other move" };
const LIFT_LABEL = { pass_models: "moving through models", cross_dense: "crossing dense walls", cross_solid: "crossing solid terrain", end_engaged: "ending within engagement range", end_terrain: "ending on terrain" };
const ROUTE_RED = "#ff5252";
// The rules that can lift a move's checks: the unit's own and its attached units', the army's and the detachment's, built
// as the MCP server builds them. They load as part of loading a game (and of opening the offline board); until they are
// in, the board is read-only: it takes no game action, and no check is worked out (moveRules, js/ui/rulesGate.js).
const moveRules = rulesGate(loadMoveLib, () => { unitRulesCache.clear(); readoutKey = null; updateBanner(); render(); saveRefused(); });
const unitRulesCache = new Map();
function unitRules(u) {
  if (!u) return [];
  if (!moveRules.ready) throw Error("Move rules are not loaded");
  const st = gs(), sheets = groupOf(u).map((v) => sheetFor(v)).filter(Boolean);
  const faction = sheets[0] ? E.stratFaction(sheets[0]) : E.sideFaction(st, u.side), detachment = E.playerSetup(st, u.side).detachment || null;
  const key = [detachment, faction, ...sheets.map((s) => s.name)].join("|"), hit = unitRulesCache.get(u.id);
  if (hit?.key === key) return hit.rules;
  const rules = E.rulesForUnit({ rules: moveRules.lib.rules, strats: [], abilities: moveRules.lib.abilities }, sheets, { detachment, faction });
  unitRulesCache.set(u.id, { key, rules });
  return rules;
}
/** Load the move rules for the game being opened. Content read while signed out, or from a read that failed, is read
    again once signed in; a library already loaded from the database is kept. A failed read is a failed load. */
function ensureMoveRules() {
  const fresh = !!cloudSession && ["rules", "abilities"].some((k) => provisional.has(k));
  return moveRules.ensure(fresh);
}
const retryMoveRules = () => moveRules.retry();
async function loadMoveLib() {
  dropProvisionalContent();
  const [r, abilities] = await Promise.all([loadRules(), loadAbilities()]);
  const failed = ["rules", "abilities"].find((k) => contentError.has(k));
  if (failed) throw Error(contentError.get(failed));
  return { rules: r, abilities: abilities || {} };
}
/** While the rules load (or after they failed), a game action is refused: true is returned, and the notice is shown once
    per burst of refused presses (the banner says it all along). */
let lastRefusal = -Infinity;
function refuseMove() {
  const n = moveRules.notice();
  if (!n) return false;
  const now = performance.now();
  if (now - lastRefusal >= 2000) { lastRefusal = now; toast(n, 4000); }
  return true;
}
window.refuseMove = refuseMove;
/** The error a refused action throws: the page drops it quietly (the notice has been shown). */
const lockedError = () => Object.assign(Error(moveRules.notice() || "Loading rules…"), { rulesLocked: true });
window.addEventListener("error", (e) => { if (e.error?.rulesLocked) e.preventDefault(); });
window.addEventListener("unhandledrejection", (e) => { if (e.reason?.rulesLocked) e.preventDefault(); });
/** An undo snapshot is taken only before a change; while the board is read-only there is none, so a handler that snaps
    then changes the game stops at the snapshot, leaving no history entry. */
const baseSnap = window.snap;
function lockedSnap() {
  if (!moveRules.ready && !window.replayActive?.()) { refuseMove(); throw lockedError(); }
  return baseSnap();
}
window.snap = lockedSnap;
/** A save refused while the board was read-only is made once the rules are in, if the table still has unsaved changes
    and still shows the game and revision the save was refused at. Loading any state onto the table drops it. */
let refusedSave = null;
function saveRefused() {
  if (!moveRules.ready || !refusedSave) return;
  const { action, why, gid, rev } = refusedSave;
  refusedSave = null;
  if (gid !== cloudGameId || rev !== cloudRevision) return;
  if (online() && proposalBaseline !== JSON.stringify(cloudState())) commit(action, why);
}
/* The controls that change the game without going through act() (saves, undo, set-up, the drawer's unit edits, the unit
   menu's actions, proposals): while the board is read-only, a press on one is stopped before its handler runs. Viewing,
   measuring, layers, sign-in, opening games and Retry are not among them. */
const LOCKED_CONTROLS = "#topDeploy,#topSave,#topUndo,#topRedo,#undo,#redo,#save,#import,#cloudSave,#resetView,#catalogApply,#placementConfirm,#proposalControls,#cloudCreate,#movement,#minus,#plus,#barMinus,#barPlus,#clearBonus,#applyDice,#clearUnit,#resetMove,#addModel,#formation,#modelCount,#baseSize,#rotateLeft,#rotateRight,#rotateReset,#unitContext [data-act]:not([data-act=close]):not([data-act=model])";
function lockedGuard(e) {
  if (moveRules.ready || !e.target?.closest?.(LOCKED_CONTROLS)) return;
  e.stopImmediatePropagation(); e.preventDefault();
  refuseMove();
}
for (const ev of ["click", "change", "input"]) document.addEventListener(ev, lockedGuard, true);

/* The check is memoised per unit on everything it reads: the unit's models, route, type, ticks and allowance, the phase,
   the enemy positions and the terrain. While a drag is on, it is worked out at most once per animation frame. */
const checkMemo = new Map();
const frameBusy = new Set();
let frameStale = false;
function checkKey(st, u, rules) {
  const enemies = (st.units || []).filter((v) => v.side !== u.side && E.isOnTable(v)).map((v) => [v.id, v.x, v.y, v.angle, (v.models || []).map((m) => (m.slain ? 0 : [m.x, m.y, m.angle || 0]))]);
  const lifts = rules.filter((r) => r.lifts?.length).map((r) => [r.name, r.lifts]);
  return JSON.stringify([st.turn?.round, st.turn?.phase, st.turn?.active, u.x, u.y, u.angle, (u.models || []).map((m) => [m.x, m.y, m.angle || 0]), u.routes, u.origin,
    E.moveType(st, u), u.moveTicks || [], E.allowance(u), u.moveCost, rules.length, lifts, enemies, st.obstacles || [], activeCatalogMap?.map?.id ?? null]);
}
function checkOf(u) {
  // Contact points (`at`) are worked out only while the Movement paths layer shows them.
  const st = gs(), rules = unitRules(u), where = show("paths"), key = checkKey(st, u, rules) + where, hit = checkMemo.get(u.id);
  if (hit?.key === key) return hit.value;
  const dragging = drag?.type === "move" && drag.raw;
  if (dragging && frameBusy.has(u.id)) { frameStale = true; return hit?.value ?? null; }
  const value = E.moveCheck(st, u, terrain(), { rules, where });
  checkMemo.set(u.id, { key, value });
  if (dragging) {
    frameBusy.add(u.id);
    requestAnimationFrame(() => { frameBusy.delete(u.id); if (frameStale) { frameStale = false; render(); } });
  }
  return value;
}
/** The unit as its move stands: while it is being dragged, its route with the path drawn so far (the unit itself is
    changed only on release). */
function routeView(u) {
  const raw = drag?.type === "move" ? drag.raw?.find((r) => r.id === u.id) : null, v = { ...u };
  E.extendRoutes(v, raw ? raw.paths : []);
  return { v, raw };
}
/** The check of a unit that has moved this phase (it stands away from where its move began), else null. */
function movedCheck(u) {
  if (!u || !moveRules.ready || !E.isOnTable(u) || !u.origin || replay) return null;
  const { v, raw } = routeView(u);
  if (!raw && !window.awayFromStart?.(u)) return null;
  return checkOf(raw ? v : u);
}
const liftsFor = (u) => E.moveLifts(unitRules(u), E.moveType(gs(), u), u.moveTicks || []).lifted;

/** On release of a drag that moved (or a turn): each dragged unit's path joins its route, which is tidied. Returns, per
    unit, the corners the drag added to each model's route ([x, y], the AI's model_routes): the tidied route after the
    part that was there before. */
window.finishRoute = (d) => {
  const added = new Map();
  if (replay || !d || !moveRules.ready || E.deploymentStatus(gs()).active) return added;
  const st = gs(), ctx = terrain();
  for (const r of d.raw || [{ id: d.id, paths: [] }]) {
    const u = unitById(r.id);
    if (!u || u.placing || !E.isOnTable(u)) continue;
    const lifted = liftsFor(u), before = Array.isArray(u.routes) && u.routes.length === u.models.length ? u.routes : E.routesOf(u).map((l) => l.slice(0, 1));
    E.extendRoutes(u, r.paths);
    // A model dropped straight across what it can't cross goes round it, if it can within its move; Ctrl skips this.
    if (!d.skipFix) for (const [i, route] of E.routeDrop(st, u, ctx, { lifted })) u.routes[i] = route;
    E.tidyRoutes(st, u, ctx, lifted);
    added.set(u.id, u.routes.map((l, i) => {
      const old = before[i] || [];
      let k = 0;
      while (k < old.length && k < l.length && old[k][0] === l[k][0] && old[k][1] === l[k][1]) k++;
      const rest = l.slice(k), from = l[k - 1];
      // A model the drag left where it was adds nothing.
      if (from && rest.every((p) => Math.hypot(p[0] - from[0], p[1] - from[1]) < 0.01)) return [];
      // Each corner keeps the model's facing there, so a hull that turned replays turning.
      return rest.map((p) => (p.length > 2 && Number.isFinite(p[2]) ? [E.round2(p[0]), E.round2(p[1]), E.round2(p[2])] : [E.round2(p[0]), E.round2(p[1])]));
    }));
  }
  return added;
};
/** The routes on the board, under the models: the selected unit's and every unit's moved this phase. With the Movement
    paths layer on, each model's centre line is drawn in the side's colour with a dark edge and corners as dots, over the route's
    shadow (the ground its bases cover along the way), and a route seen again on a correction visit is dashed. Whatever
    the layer, a leg with a problem is red (with a red ring at the flagged model), and while dragging the path drawn so far
    is a dotted trail. */
const shadowMemo = new Map();
function shadowOf(u, routes) {
  const key = JSON.stringify([routes, u.angle, u.models.map((m) => [m.angle, m.slain])]), hit = shadowMemo.get(u.id);
  if (hit?.key === key) return hit.value;
  const value = routes.flatMap((r, i) => (u.models[i]?.slain ? [] : E.routeShadow(u, i, r)));
  shadowMemo.set(u.id, { key, value });
  return value;
}
window.drawRoutes = function (g) {
  try {
    const Sx = 20, sel = selUnit(), all = show("paths");
    for (const u of units) {
      if (u.locationState !== "deployed") continue;
      const isSel = window.inSelectedUnit ? window.inSelectedUnit(u) : u === sel;
      const stored = Array.isArray(u.routes) && u.routes.length === u.models.length;
      const { v, raw } = routeView(u);
      if (all && Array.isArray(u.priorRoutes)) {
        g.save(); g.globalAlpha = 0.6; g.strokeStyle = FILL[u.side] || "#888"; g.lineWidth = 2; g.setLineDash([6, 5]);
        for (const r of u.priorRoutes) if (r?.length > 1) { g.beginPath(); r.forEach((p, k) => (k ? g.lineTo(p[0] * Sx, p[1] * Sx) : g.moveTo(p[0] * Sx, p[1] * Sx))); g.stroke(); }
        g.restore();
      }
      if (!raw && !stored && !(isSel && window.awayFromStart?.(u))) continue;
      const chk = movedCheck(u);
      const bad = new Set((chk?.issues || []).filter((i) => i.leg != null).map((i) => i.model + ":" + i.leg));
      if (all) {
        // The shadow: every step's covered ground in one path, filled once, so overlaps don't darken.
        g.save(); g.globalAlpha = 0.3; g.fillStyle = FILL[u.side] || "#888"; g.beginPath();
        for (const poly of shadowOf(u, v.routes)) poly.forEach(([x, y], k) => (k ? g.lineTo(x * Sx, y * Sx) : g.moveTo(x * Sx, y * Sx)));
        g.fill("nonzero"); g.restore();
      }
      v.routes.forEach((r, i) => {
        const keep = stored ? u.routes[i].length : 1; // points before the drag; the rest is the trail drawn so far
        for (let k = 0; k + 1 < r.length; k++) {
          const red = bad.has(i + ":" + k), trail = raw && k >= keep - 1;
          if (!all && !red && !trail) continue;
          const seg = () => { g.beginPath(); g.moveTo(r[k][0] * Sx, r[k][1] * Sx); g.lineTo(r[k + 1][0] * Sx, r[k + 1][1] * Sx); g.stroke(); };
          g.save(); g.lineCap = "round";
          if (!red && !trail) { g.globalAlpha = 0.55; g.strokeStyle = "#1b1b1b"; g.lineWidth = 4.5; seg(); } // a dark edge, so the line reads on any ground
          g.globalAlpha = red ? 0.9 : trail ? 0.7 : 0.95; g.strokeStyle = red ? ROUTE_RED : trail ? DOT[u.side] || "#ccc" : FILL[u.side] || "#888";
          g.lineWidth = 2.5; if (trail) g.setLineDash([1, 5]);
          seg(); g.restore();
        }
        if (!all) return;
        g.save(); g.globalAlpha = 0.95; g.fillStyle = FILL[u.side] || "#888"; g.strokeStyle = "#1b1b1b"; g.lineWidth = 1.5;
        for (let k = 1; k < Math.min(keep, r.length - 1); k++) { g.beginPath(); g.arc(r[k][0] * Sx, r[k][1] * Sx, 0.2 * Sx, 0, Math.PI * 2); g.fill(); g.stroke(); }
        g.restore();
      });
    }
  } catch (e) { console.warn("routes", e); }
};
/** Over the models: a red ring round each model a move check flags, outside the selection outline. With the Movement
    paths layer on, a small red mark with a white "!" where each leg first runs into what it may not (the problem's `at`). */
const MARK_R = 0.175; // inches: the warning mark is about 0.35″ across
window.drawRouteRings = function (g) {
  try {
    const Sx = 20, marks = [];
    for (const u of units) {
      if (u.locationState !== "deployed") continue;
      const chk = movedCheck(u);
      for (const i of new Set((chk?.issues || []).filter((x) => x.model != null).map((x) => x.model))) {
        const m = u.models[i];
        if (!m) continue;
        const c = E.modelCenter(u, m), d = E.modelDims(u, m);
        g.save(); g.globalAlpha = 0.95; g.strokeStyle = ROUTE_RED; g.lineWidth = 3;
        g.beginPath(); g.arc(c.x * Sx, c.y * Sx, (Math.max(d.w, d.h) / 2 + 0.25) * Sx, 0, Math.PI * 2); g.stroke(); g.restore();
      }
      for (const x of chk?.issues || []) if (Array.isArray(x.at)) marks.push(x.at);
    }
    if (!show("paths")) return;
    // After every ring, so no ring covers a mark.
    for (const [x, y] of marks) {
      g.save(); g.fillStyle = ROUTE_RED; g.strokeStyle = "#1b1b1b"; g.lineWidth = 1;
      g.beginPath(); g.arc(x * Sx, y * Sx, MARK_R * Sx, 0, Math.PI * 2); g.fill(); g.stroke();
      g.fillStyle = "#fff"; g.font = "bold " + Math.round(MARK_R * 1.7 * Sx) + "px system-ui"; g.textAlign = "center"; g.textBaseline = "middle";
      g.fillText("!", x * Sx, y * Sx + 0.5); g.restore();
    }
  } catch (e) { console.warn("routes", e); }
};
/* ---------- unit warnings and unit IDs ----------
   The table's warnings (E.unitWarnings): coherency for both armies, this phase's move problems once the rules are in,
   deployment problems while deploying. Worked out again only when something they read changes, and at most once an
   animation frame. During a drag only the dragged unit's coherency is worked out, and every other unit's warnings are
   kept from the last full check, which runs again on release. The layer switches itself on or off only on a full check
   whose answer is known: not while a game is loading (the table drawn meanwhile is not the game's), and not on "no
   warnings" from a check that left the moves out because their rules are not in yet. */
const WARN_COLOR = { problem: "#ff3b30", caution: "#ffb300" };
const warnMemo = { key: null, full: [], busy: false, stale: false, partial: false };
/** Each side's deployment zone on the map, for one check of the state `st` (worked out once a side). */
const warnZones = (st) => {
  const zones = new Map();
  return (u) => {
    const role = E.sideRole(st.setup, u.side);
    if (!role || !activeCatalogMap?.features) return null;
    if (!zones.has(role)) zones.set(role, E.deploymentZone(activeCatalogMap.features, role));
    return zones.get(role);
  };
};
// Loading only while the saved sign-in or the first automatic open is still under way: a game that never arrives (a
// failed load, a deleted game) doesn't stop the layer switching by itself. autoOpenSettled is set by the auto-open below.
const gameLoading = () => !!(cloudSession && cloudRevision === null && (window.bootLoading || !window.autoOpenSettled));
const dragOn = () => ["move", "rotate", "rotateModel"].includes(drag?.type);
/** The ids of the units a drag moves: the unit and its attached members, and the other units placed with it. */
function draggedIds(st) {
  const u = unitById(drag.id), ids = new Set((drag.group || []).map((g) => String(g.id)));
  if (u) for (const v of E.unitMembers(st, u)) ids.add(String(v.id));
  ids.add(String(drag.id));
  return ids;
}
function tableWarnings() {
  if (replay) return warnRows;
  const st = gs(), live = dragOn() && warnMemo.key != null;
  const key = JSON.stringify([st.turn, st.setup, st.units, st.obstacles || [], activeCatalogMap?.map?.id ?? null, moveRules.ready, !!sheets, fixesKey, live]);
  if (key === warnMemo.key) return warnRows;
  if (warnMemo.busy) { warnMemo.stale = true; return warnRows; }
  let rows;
  try {
    if (live) {
      // The dragged units show only their coherency as it is now, worked out on a table holding just them with
      // deployment over; their other warnings return on release.
      const ids = draggedIds(st), touched = (r) => r.units.some((id) => ids.has(String(id)));
      const sub = { ...st, setup: { ...st.setup, deploying: false }, units: st.units.filter((v) => ids.has(String(v.id))) };
      rows = warnMemo.full.filter((r) => !touched(r)).concat(E.unitWarnings(sub, {}));
    } else {
      rows = E.unitWarnings(st, { ctx: moveRules.ready ? terrain() : null, rulesOf: (u) => unitRules(u), zoneOf: warnZones(st) });
      warnMemo.full = rows;
      warnMemo.partial = !moveRules.ready && moveRules.status !== "failed" && !E.deploymentStatus(st).active; // the moves were left out while the rules load (once they have failed, the warnings shown are all there will be)
    }
  } catch (e) { console.warn("warnings", e); return warnRows; }
  warnMemo.key = key; warnMemo.live = live; warnRows = rows;
  warnMemo.busy = true;
  requestAnimationFrame(() => { warnMemo.busy = false; if (warnMemo.stale) { warnMemo.stale = false; render(); } });
  return rows;
}
/** A model of unit u by its number (its mid, or its place in the list when it has none). */
const modelByMid = (u, mid) => u.models?.find((m, i) => (Number(m.mid) > 0 ? Number(m.mid) : i + 1) === Number(mid));
const liveModels = (u) => (u.models || []).filter((m) => !m.slain);
/** A ring's radius in inches: round bases by their size, any other shape so its corners are inside. */
const ringRadius = (u, m) => { const d = E.modelDims(u, m); return (d.shape === "circle" || d.shape === "oval" ? Math.max(d.w, d.h) : Math.hypot(d.w, d.h)) / 2 + 0.4; };
window.drawUnitWarnings = function (g) {
  try {
    if (replay) return;
    const rows = tableWarnings();
    if (!warnMemo.live) {
      warnSeen = warningsSeen(rows, { loading: gameLoading(), partial: warnMemo.partial });
      const next = autoLayer(warnAuto, { hasWarnings: warnSeen });
      if (next.on !== warnAuto.on || next.auto !== warnAuto.auto || next.prior !== warnAuto.prior) {
        const flipped = next.on !== warnAuto.on;
        putWarnAuto(next); saveLayers();
        if (flipped && layersSheet?.open) layersSheet.rebuild();
      }
    }
    if (!show("warnings") || !rows.length) return;
    const Sx = 20, byId = (id) => units.find((v) => String(v.id) === String(id) && v.locationState === "deployed");
    const ring = (u, m, sev, lw) => {
      const c = E.modelCenter(u, m);
      g.save(); g.strokeStyle = WARN_COLOR[sev]; g.lineWidth = lw; g.setLineDash(sev === "caution" ? [6, 4] : []);
      g.beginPath(); g.arc(c.x * Sx, c.y * Sx, ringRadius(u, m) * Sx, 0, Math.PI * 2); g.stroke(); g.restore();
    };
    // The models the move check already rings (drawRouteRings): a move row doesn't ring them again.
    const routeRinged = (u) => { const chk = movedCheck(u); return new Set((chk?.issues || []).filter((x) => x.model != null).map((x) => u.models[x.model])); };
    // Each line rings the models it names, in its own severity; a member it names as a whole has all its models ringed.
    // A row whose lines name no member rings every member.
    const marks = [];
    for (const r of rows) {
      const per = r.lineMids?.length ? r.lineMids : [r.mids || {}], named = per.some((x) => Object.keys(x).length);
      per.forEach((lm, i) => {
        const sev = r.lineSeverity?.[i] ?? r.severity;
        const entries = named ? Object.entries(lm) : i ? [] : r.units.map((id) => [String(id), []]);
        for (const [id, mids] of entries) marks.push({ r, id, mids, sev });
      });
    }
    // Cautions first, so a problem's ring on the same model is on top.
    marks.sort((a, b) => (a.sev === b.sev ? 0 : a.sev === "caution" ? -1 : 1));
    const done = new Set();
    for (const { r, id, mids, sev } of marks) {
      const u = byId(id);
      if (!u) continue;
      const skip = r.kind === "move" ? routeRinged(u) : null;
      const ms = mids?.length ? mids.map((mid) => modelByMid(u, mid)).filter((m) => m && !m.slain) : liveModels(u);
      for (const m of ms) {
        const k = id + "|" + u.models.indexOf(m) + "|" + sev + "|" + (mids?.length ? 3 : 2);
        if (skip?.has(m) || done.has(k)) continue;
        done.add(k);
        ring(u, m, sev, mids?.length ? 3 : 2);
      }
    }
    // One note per attached unit, by the first model its warnings name; to the model's left at the board's right edge,
    // and kept inside the board top to bottom.
    const nameOf = (id) => units.find((v) => String(v.id) === String(id))?.name, board = gs().board;
    const bw = Number(board?.width || 44) * Sx, bh = Number(board?.height || 60) * Sx;
    g.save(); g.font = "bold 11px system-ui"; g.textBaseline = "middle"; g.textAlign = "left";
    for (const n of groupNotes(rows, nameOf)) {
      let u = byId(n.anchor?.unit), m = u && (n.anchor.mid != null ? modelByMid(u, n.anchor.mid) : null);
      if (m?.slain) m = null;
      if (u && !m) m = liveModels(u)[0];
      if (!m) { u = n.units.map(byId).find((v) => v && liveModels(v).length); m = u && liveModels(u)[0]; }
      if (!m) continue;
      const c = E.modelCenter(u, m), r = ringRadius(u, m), h = 15, lines = n.lines;
      const w = Math.max(...lines.map(([t]) => g.measureText(t).width)) + 10, bh2 = lines.length * h;
      let x = (c.x + r + 0.1) * Sx;
      if (x + w > bw) x = Math.max(0, (c.x - r - 0.1) * Sx - w);
      const y = Math.max(0, Math.min(bh - bh2, c.y * Sx - bh2 / 2));
      g.fillStyle = "#14242de6"; g.strokeStyle = "#fff"; g.lineWidth = 1;
      g.beginPath(); g.roundRect ? g.roundRect(x, y, w, lines.length * h, 4) : g.rect(x, y, w, lines.length * h); g.fill(); g.stroke();
      lines.forEach(([t, sev], i) => { g.fillStyle = sev === "problem" ? "#ff8a80" : "#ffd36b"; g.fillText(t, x + 5, y + i * h + h / 2 + 0.5); });
    }
    g.restore();
  } catch (e) { console.warn("warnings", e); }
};
/* Unit IDs: every model on the table named <unit id>#<model number>, the numbers the AI's tools use. */
window.drawUnitIds = function (g) {
  if (!show("unitIds")) return;
  const Sx = 20;
  g.save(); g.font = "bold 9px system-ui"; g.textAlign = "center"; g.textBaseline = "middle"; g.lineWidth = 2.5; g.strokeStyle = "#000c"; g.fillStyle = "#fff";
  for (const u of units) {
    if (u.locationState !== "deployed") continue;
    (u.models || []).forEach((m, i) => {
      if (m.slain) return;
      const c = E.modelCenter(u, m), t = u.id + "#" + (Number(m.mid) > 0 ? Number(m.mid) : i + 1);
      g.strokeText(t, c.x * Sx, c.y * Sx); g.fillText(t, c.x * Sx, c.y * Sx);
    });
  }
  g.restore();
};
/** The cost and what is left of a unit's move, as the move check counts them (null before it has moved): the info chip
    and the status line show these. */
window.moveUsed = (u) => movedCheck(u)?.cost ?? null;
window.moveLeft = (u) => movedCheck(u)?.left ?? null;
/* The move readout: above the mode chip, while the selected unit has moved 0.05″ or more this phase, or while dragging. */
document.head.append(el("style", {}, `
#moveReadout{position:absolute;left:8px;bottom:44px;z-index:5;max-width:min(440px,calc(100% - 32px));max-height:45%;overflow:auto;background:#14242df0;border:1px solid #4e6878;border-radius:10px;padding:6px 9px;font-size:12px;line-height:1.35;color:#eef5f8;box-shadow:0 6px 18px #0008}
#moveReadout[hidden]{display:none}#moveReadout .head{font-weight:700;touch-action:manipulation}#moveReadout .bad{color:#ff8a80}#moveReadout .ok{color:#8fe3a8}
#moveReadout .row{display:flex;flex-wrap:wrap;gap:6px;margin-top:5px;align-items:center}#moveReadout label{display:flex;gap:6px;align-items:center;margin-top:3px}
#moveReadout input[type=checkbox]{width:20px;height:20px;margin:0}#moveReadout button,#moveReadout select{padding:4px 8px;font-size:12px;min-height:32px}
@media(pointer:coarse){#moveReadout button,#moveReadout select{min-height:44px}}
#boardArea.withBanner #moveReadout{bottom:calc(var(--banner-top) + 8px)}
@media(max-width:640px){#moveReadout{left:16px;right:16px;max-width:none}}`));
const moveReadout = el("div", { id: "moveReadout", hidden: true });
$("boardArea").append(moveReadout);
let readoutKey = null;
/** Set the ticked reminder rules of a unit (and the rest of its unit): a ticked rule lifts its check. The stored cost
    follows, so the move's log entry matches the readout. */
function setTick(id, rule, on) {
  const u = unitById(id);
  if (!u || refuseMove()) return;
  snap();
  for (const v of membersOf(u)) {
    const t = new Set(v.moveTicks || []);
    if (on) t.add(rule); else t.delete(rule);
    v.moveTicks = [...t];
  }
  restoreCost(u);
  commit("move", u.name + ": " + rule + (on ? " applies" : " does not apply"));
}
function restoreCost(u) {
  for (const v of membersOf(u)) {
    if (!Number.isFinite(v.moveCost)) continue;
    v.moveCost = E.moveCost(gs(), v, terrain(), liftsFor(v)).cost; v.moveCostAt = E.centresOf(v);
  }
}
function tidyRoute(id) {
  const u = unitById(id);
  if (!u || refuseMove()) return;
  snap();
  // The route first reaches where the models stand (a model moved since without a drag), then is tidied.
  for (const v of membersOf(u)) if (v.origin && E.isOnTable(v)) { E.extendRoutes(v, []); E.tidyRoutes(gs(), v, terrain(), liftsFor(v)); }
  commit("move", u.name + ": route tidied");
}
function setKind(id, kind) {
  const u = unitById(id);
  if (!u) return;
  snap();
  try { act({ type: "move_type", unit: u.id, kind }); } catch (e) { if (e.rulesLocked) return; history.pop(); toast(e.message); return; }
  restoreCost(unitById(u.id));
  commit("move", u.name + ": " + KIND_LABEL[kind]);
}
/** The readout's first line: the move's type and allowance, its cost and what is left. While dragging, the path drawn so
    far is not yet tidied, so the cost is "about"; released and tidied, it is exact. */
function readoutHead(u, chk, dragging) {
  const al = chk.allowance, about = dragging ? "about " : "", split = chk.kind === "advance" ? advanceSplit(u) : null;
  const inch = (n) => Math.round(n * 10) / 10 + "″";
  const what = split ? "Advance " + inch(split.move) + " + " + inch(split.roll) + " = " + inch(split.total)
    : KIND_LABEL[chk.kind] + (al == null ? " (no limit)" : " " + format(al) + "″");
  return u.name + " · " + what + " · used " + about + format(chk.cost) + "″ ("
    + (chk.used === "route" ? "route, " + chk.legs + " leg" + (chk.legs === 1 ? "" : "s") : "straight") + ")" + (chk.left == null ? "" : " · " + about + format(Math.max(0, chk.left)) + "″ left");
}
function updateReadout() {
  const moving = drag?.type === "move" && drag.raw?.some((r) => r.paths.some((p) => p.length > 1));
  const dragged = moving ? unitById(drag.id) : null, u = dragged || selUnit();
  // A unit that has advanced shows its readout before it moves, so its roll (and the menu on it) is there at once.
  const advanced = !dragged && advanceEditable(u, gs()) && moveRules.ready && E.isOnTable(u) && !replay;
  const chk = u ? movedCheck(u) || (advanced ? checkOf(u) : null) : null;
  if (!chk || (!dragged && !advanced && !(chk.cost >= 0.05))) { moveReadout.hidden = true; readoutKey = null; return; }
  const ticks = u.moveTicks || [];
  const key = JSON.stringify([u.id, !!dragged, chk, ticks, modelMode, lastPressedModel]); // Back to start follows the mode and the model pressed
  moveReadout.hidden = false;
  if (key === readoutKey) return; // an open type chip or a focused tick box survives a redraw
  readoutKey = key;
  const lines = [el("div", { class: "head" + (chk.left != null && chk.left < -0.005 ? " bad" : ""),
    title: advanceEditable(u, gs()) ? "Double-tap to re-roll, enter or cancel the Advance" : null }, readoutHead(u, chk, !!dragged))];
  for (const text of E.issueLines(chk)) lines.push(el("div", { class: "bad" }, "! " + text));
  const labelOf = (checks) => checks.map((c) => LIFT_LABEL[c] || c).join(" and ");
  const box = (rule, checks, on, when) => {
    const cb = el("input", { type: "checkbox" });
    cb.checked = on;
    cb.onchange = () => setTick(u.id, rule, cb.checked);
    return el("label", { title: when ? "Applies " + when + ": tick it when it does" : "" }, cb, rule + " lifts " + labelOf(checks) + (when ? " (" + when + ")" : ""));
  };
  const byRule = new Map();
  for (const a of chk.applied) byRule.set(a.rule, [...(byRule.get(a.rule) || []), a.check]);
  for (const [rule, checks] of byRule) lines.push(ticks.includes(rule) ? box(rule, checks, true) : el("div", { class: "ok" }, "✓ " + rule + " lifts " + labelOf(checks)));
  for (const r of chk.reminders) lines.push(box(r.rule, r.checks, false, r.when));
  const kind = el("select", { title: "The move's type: it sets which checks and rules apply" }, E.MOVE_KINDS.map((k) => el("option", { value: k }, KIND_LABEL[k] || k)));
  kind.value = chk.kind;
  kind.onchange = () => setKind(u.id, kind.value);
  lines.push(el("div", { class: "row" },
    btn("Tidy route", () => tidyRoute(u.id), { title: "Remove every corner the route can do without", disabled: !!dragged }),
    backToStart(u, dragged), kind));
  moveReadout.replaceChildren(...lines);
}
/** The Move, the Advance roll and the total of a unit that has advanced this turn; null when it hasn't. */
function advanceSplit(u) {
  if (!u || !E.hasEffect(u, "Advanced") || !Number.isFinite(Number(u.move))) return null;
  const move = Number(u.move), roll = Number(u.bonus || 0);
  return { move, roll, total: move + roll };
}
/** Whether the unit's Advance can be looked at and changed now: it has advanced, and it is still the Movement phase (the
    Advanced effect lasts the whole turn). */
function advanceEditable(u, st) {
  return st?.turn?.phase === "movement" && !!advanceSplit(u);
}
/** One change to a unit's Advance, as its own undo step, logged as the engine's entry says it. */
function advanceAct(u, action) {
  snap();
  let r;
  try { r = act(action); } catch (e) { if (e.rulesLocked) return; history.pop(); toast(e.message.replace(/^#\d+ \S+ \S+: /, "")); return; }
  commit("move", E.entryText(r.state.log.at(-1), r.state));
}
/** The Advance menu as data: a re-roll per rule that grants one and the CP re-roll (both closed once the roll has been
    re-rolled), entering the roll from a real die (a new roll, not a re-roll), and cancelling the Advance. */
function advanceMenuItems(u, rules) {
  const done = !!u.advanceRerolled, reason = done ? "already re-rolled" : null;
  const reroll = (label, via) => ({ label, disabled: done, reason, act: () => advanceAct(u, { type: "advance_reroll", unit: u.id, roll: d6(), via }) });
  return [
    ...E.advanceRerollRules(rules).map((r) => reroll("Re-roll (" + r.name + ")", r.name)),
    reroll("Re-roll (" + E.RULESET.rerollCp + " CP stratagem)", "stratagem"),
    { label: "Enter the roll", disabled: false, reason: null, choices: [1, 2, 3, 4, 5, 6], act: (n) => advanceAct(u, { type: "advance", unit: u.id, roll: Number(n) }) },
    { label: "Cancel the Advance", disabled: false, reason: null, act: () => advanceAct(u, { type: "advance_cancel", unit: u.id }) },
  ];
}
function advanceMenu(u) {
  const s = advanceSplit(u);
  if (!s || !advanceEditable(u, gs()) || document.querySelector("dialog.advanceMenu") || refuseMove()) return;
  const items = advanceMenuItems(u, unitRules(u));
  const d = sheet("Advance · " + u.name, (b, _rb, dlg) => {
    b.append(el("p", {}, "Move " + s.move + "″ + Advance roll " + s.roll + "″ = " + s.total + "″"));
    for (const it of items) {
      const run = (...a) => { dlg.close(); it.act(...a); };
      if (it.choices) {
        const pick = el("select", { "aria-label": "The roll" }, it.choices.map((n) => el("option", { value: n }, String(n))));
        pick.value = String(s.roll);
        b.append(el("div", { class: "row" }, pick, btn(it.label, () => run(Number(pick.value)))));
      } else b.append(el("div", { class: "row" }, btn(it.label, () => run(), { disabled: it.disabled, title: it.reason || "" }), it.reason ? " " + it.reason : null));
    }
  });
  d.classList.add("advanceMenu");
}
// A double tap (or a double click) on the readout's head line opens the Advance menu of the unit it shows. The readout
// is rebuilt as the move changes, so the listeners sit on the readout itself and look at where the press landed.
const readoutTaps = doubleTapper();
let readoutPress = null;
const readoutAdvanced = (e) => { const u = selUnit(); return e.target.closest?.(".head") && advanceEditable(u, gs()) ? u : null; };
moveReadout.addEventListener("pointerdown", (e) => {
  readoutPress = null;
  const u = e.isPrimary ? readoutAdvanced(e) : null;
  if (!u) return;
  const at = { t: e.timeStamp, x: e.clientX, y: e.clientY, key: u.id };
  if (readoutTaps.down(at)) { e.preventDefault(); advanceMenu(u); return; }
  readoutPress = at;
});
moveReadout.addEventListener("pointerup", (e) => {
  if (!e.isPrimary || !readoutPress) return;
  readoutTaps.up({ t: e.timeStamp, x: e.clientX, y: e.clientY, key: readoutPress.key, start: readoutPress });
  readoutPress = null;
});
moveReadout.addEventListener("dblclick", (e) => { const u = readoutAdvanced(e); if (u) advanceMenu(u); });

let labelBoxes = [];
const baseRender = window.render;
window.render = function () { labelBoxes = []; syncCorrections(); baseRender(); try { updateHud(); syncRedo(); syncAsOf(); syncSight(); syncEditBar(); } catch (e) { console.warn("hud", e); } };

const baseLoad = window.cloudLoadState;
let gameMapId = null;
window.cloudLoadState = async function (state) {
  refusedSave = null; // a save refused for the table being replaced is never made
  clearTimeout(commitTimer); commitPending = null; // nor one that was about to be made (it would save the new table)
  clearTimeout(cpCheckTimer); cpCheckTimer = null; // nor CP rules added for the table being replaced
  gameMapId = state?.map_id || null;
  await baseLoad(state);
  refusedSave = null;
  for (const u of units) if (E.isOnTable(u) && u.models?.length === 1) E.recentreUnit(u); // a lone model is the unit: its centre sits on it
  gs();
  if (sheetsRaw) applySheets(); else loadSheets().then(() => render());
  losTarget = null;
  render();
};
/* Opening a game (index.html's loadGame) waits for the rules once the game's id, revision and saved baseline are set,
   so nothing the rules' arrival triggers (a refused save, a redraw) sees one game's ids over another's table. Until they
   are in, the board is read-only; a failure leaves it read-only, with Retry. */
window.ensureMoveRules = ensureMoveRules;

/* ---------- top bar ---------- */
function updateTop() {
  const st = gs(), t = st.turn;
  const dep = E.deploymentStatus(st);
  if (E.musterActive(st)) turnBtn.replaceChildren("Muster");
  else if (dep.pending) turnBtn.replaceChildren("Deployment");
  else if (dep.active) turnBtn.replaceChildren("Deployment", dep.next ? el("span", {}, " · ", el("span", { style: "color:" + SIDE_COLOR[dep.next] }, SIDE_SHORT[dep.next])) : " · done");
  else turnBtn.replaceChildren("R" + t.round + " · ", el("span", { style: "color:" + SIDE_COLOR[t.active] }, SIDE_SHORT[t.active]), " · ", el("span", { class: "ph" }, t.over ? "Game over" : E.PHASE_LABEL[t.phase] + (t.visit ? " (correcting)" : "")));
  scoreBtn.replaceChildren(...E.SIDES.flatMap((s, i) => [i ? " | " : "", el("span", { style: "color:" + SIDE_COLOR[s] }, SIDE_SHORT[s] + " "), el("b", {}, E.vpTotal(st.score[s])), el("span", { class: "cp" }, " " + st.score[s].cp + "CP")]));
}

/* ---------- muster: at the table, before deployment, each player brings an army and the map is settled ---------- */
/** The verified catalogue maps (id, dispositions, variant), loaded once. */
const mapLabel = (m) => m ? m.disposition_a + " / " + m.disposition_b + (m.variant ? " " + m.variant : "") : "Plain board";
let mapList = null;
async function loadMaps() { if (!mapList) mapList = await cloudRequest("/rest/v1/battlefield_maps?status=eq.verified&select=id,disposition_a,disposition_b,variant&order=source_page"); return mapList; }
/** The map is not changed outside Muster once a game has one: Muster settles it, and it's fixed from deployment on. */
const mapLock = (st) => E.musterActive(st) || E.musterOver(st);
window.mapLocked = () => { const st = gs(); return E.musterActive(st) ? "The map is settled in Muster." : E.musterOver(st) ? "Fixed at Muster: the map can't change in this game." : null; };
/** A Muster map record as players read it: a catalogue map's dispositions and variant, a plain board, or still to choose. */
function musterMapLabel(rec) {
  if (!rec) return "map to choose";
  if (!rec.id) return "Plain board";
  const m = (mapList || []).find((x) => x.id === rec.id) || (activeCatalogMap?.map?.id === rec.id ? activeCatalogMap.map : null);
  return m ? mapLabel(m) : "map " + rec.id;
}
const musterArmy = (st, x) => st.rosters?.[x] ? st.rosters[x].name || "army list" : "no army";
/** Muster done: armies and the map are fixed, the game is saved with its first history row, and the roll-off opens.
    It takes no undo snapshot, and the save clears local undo, so nothing steps back into Muster. If the save isn't
    made, the game stays in Muster. */
let finishingMuster = false;
async function finishMuster() {
  if (finishingMuster) return;
  if (!online()) { toast("Muster done is saved to the cloud game: sign in and open the game first.", 6000); return; }
  if (saving) { toast("A save is in progress: press Muster done again in a moment.", 4000); return; }
  if (refuseMove()) return;
  finishingMuster = true;
  const back = stateNow(), gid = cloudGameId;
  try {
    try { act({ type: "muster_done" }); } catch (e) { toast(e.message, 6000); return; }
    render();
    // Saved: the roll-off opens, unless another game was opened while it saved.
    if (await commit("save", "Muster done")) { if (gid === cloudGameId) { clearLocalHistory(); openDeployment(); } return; }
    // Not saved: back to Muster, unless the game was reloaded (a conflict) or another game opened meanwhile.
    if (gid === cloudGameId && E.musterOver(gs())) { restoreSnap(back); toast("Muster done wasn't saved; the game is still in Muster. Try again.", 6000); }
  } finally { finishingMuster = false; render(); }
}
function openMuster() {
  let armies = null, busy = false, loading = false, rolling = null, mapsFailed = false, rb = () => {};
  const fetchMaps = () => loadMaps().catch((e) => { mapsFailed = true; console.warn("Maps unavailable", e.message); });
  // Each save rebuilds the sheet; the field being typed in (or tabbed to) keeps the focus.
  const refocus = (k) => { if (k) document.querySelector('dialog.hud [data-focus="' + k + '"]')?.focus(); };
  const work = async (fn) => { if (busy) return; const k = document.activeElement?.dataset?.focus; busy = true; rb(); try { await fn(); } catch (e) { toast(e.message, 6000); } finally { busy = false; rb(); refocus(k); } };
  // The map goes on the board first, so a map that fails to load records nothing.
  const setMap = (a) => work(async () => {
    const m = a.map_id ? await fetchCatalogMap(a.map_id) : null;
    snap(); act({ type: "muster_map", ...a });
    activeCatalogMap = m; render();
    await commit("save", "Map: " + mapLabel(m?.map) + (a.how === "rolled" ? " (rolled " + a.roll + ")" : " (picked)"));
  });
  // The D3 tumbles on screen, then lands on the roll that names the map; both players watch the same die.
  const rollMap = (options) => {
    if (busy || rolling) return;
    const n = Math.min(options.length, 3), roll = 1 + Math.floor(Math.random() * n), gid = cloudGameId;
    rolling = el("span", { class: "die roll", style: "cursor:default" }, "1"); rb();
    let ticks = 0;
    const t = setInterval(() => {
      if (++ticks < 9) { rolling.textContent = String(1 + Math.floor(Math.random() * n)); return; }
      clearInterval(t); rolling.textContent = String(roll);
      setTimeout(() => { rolling = null; if (gid !== cloudGameId || !E.musterActive(gs())) { rb(); return; } setMap({ map_id: options[roll - 1], how: "rolled", roll, options }); }, 350); // another game opened meanwhile: not this one's roll
    }, 80);
  };
  const die = (n) => el("span", { class: "die", style: "cursor:default" }, String(n));
  const d = sheet("Muster", (b, rebuild) => {
    rb = rebuild;
    const st = gs();
    if (!E.musterActive(st)) { b.append(el("p", {}, E.musterOver(st) ? "Muster is over: the armies and the map are fixed for this game." : "This game has no Muster.")); return; }
    if (armies === null && !loading) {
      loading = true;
      Promise.all([fetchMaps(),
        (cloudSession ? fetchArmies() : Promise.resolve([])).then((a) => (armies = a), (e) => { console.warn("Armies unavailable", e.message); armies = []; })]).finally(() => rb());
    }
    const ms = E.musterStatus(st, mapList || []), lock = busy || !!rolling; // nothing changes while a change saves or the die rolls
    b.append(el("p", { class: "muted" }, "Each player brings an army, and the map comes from the two lists. Once both armies and the map are set, Muster is done and deployment begins; from then on both are fixed."));
    // The armies
    for (const x of E.SIDES) {
      const r = st.rosters?.[x], sec = el("section", {}, el("h3", {}, el("span", { style: "color:" + SIDE_COLOR[x] }, "● "), SIDE_NAME[x]));
      const nm = el("input", { type: "text", "data-focus": "name-" + x, value: st.setup?.names?.[x] || "", placeholder: E.sideName({ ...st, setup: { ...st.setup, names: {} } }, x), title: "Player name (empty shows the army's name)", style: "flex:1;min-width:120px" });
      nm.disabled = lock;
      nm.onchange = () => work(async () => { snap(); act({ type: "player_setup", side: x, name: nm.value.trim() || null }); render(); await commit("save", "Name: " + E.sideName(gs(), x)); });
      sec.append(el("div", { class: "btns" }, nm));
      if (r) sec.append(el("div", { class: "strat either" }, el("span", { class: "meta" }, (r.points || "?") + " pts"), el("b", {}, r.name || "Army list"),
        el("div", { class: "muted" }, [r.faction, (r.detachments || []).join(", "), r.mission].filter(Boolean).join(" · "))),
        el("div", { class: "btns" }, btn("Army list…", () => openArmy(x), { disabled: lock, title: "See this list" }),
          btn("Change army", () => confirm("Take " + SIDE_NAME[x] + "'s army off the table, to bring another?") && work(async () => {
            snap(); const gone = act({ type: "muster_clear_army", side: x }).applied[0].removed;
            if (gone.includes(selected)) selected = units[0]?.id ?? null;
            render(); await commit("save", "Muster: " + SIDE_NAME[x] + "'s army taken off, " + gone.length + " units");
          }), { disabled: lock, title: "Take this army and its units off, then pick or paste another" })));
      else {
        const pick = el("select", { title: SIDE_NAME[x] + "'s army: one of your saved armies" },
          el("option", { value: "" }, armies === null ? "Loading saved armies…" : armies.length ? "A saved army…" : "No saved armies yet"),
          (armies || []).map((a) => el("option", { value: a.id }, armyLabel(a))));
        pick.disabled = lock || !armies?.length;
        pick.onchange = () => pick.value && work(async () => { const res = await importSavedArmy(x, pick.value); render(); await commit("save", "Muster: " + SIDE_NAME[x] + " brings “" + res.name + "”, " + res.created.length + " units"); });
        sec.append(el("div", { class: "btns" }, pick, btn("Paste a list…", () => openArmy(x), { disabled: lock })));
      }
      // The disposition decides the map: from the list when it names one, else chosen here.
      const named = r ? E.dispositionName(r.mission) : null;
      if (named) sec.append(el("div", { class: "muted" }, "Disposition: " + named));
      else {
        const cur = E.playerSetup(st, x).disposition || "";
        const sel = el("select", { title: "This army's disposition: with the other army's, it decides the map" }, el("option", { value: "" }, "Disposition…"), E.DISPOSITIONS.map((dn) => el("option", { value: dn, selected: dn === cur }, dn)));
        sel.disabled = lock;
        sel.onchange = () => work(async () => { snap(); act({ type: "player_setup", side: x, disposition: sel.value || null }); render(); await commit("save", SIDE_NAME[x] + " disposition: " + (sel.value || "none")); });
        sec.append(el("div", { class: "btns" }, el("span", { class: "muted" }, r ? "The list names no disposition" : "Disposition"), sel));
      }
      b.append(sec);
    }
    // The map
    const map = ms.map, sec = el("section", {}, el("h3", {}, "Map"));
    if (map?.how === "preset") sec.append(el("p", {}, musterMapLabel(map) + " · chosen when the game was made"));
    else if (mapList === null) { // the options come from the catalogue: until it's in, nothing to roll or pick
      if (map) sec.append(el("div", { class: "btns" }, map.how === "rolled" ? die(map.roll) : null, el("span", {}, (map.how === "rolled" ? "→ " : "Picked: ") + musterMapLabel(map))));
      sec.append(mapsFailed ? el("div", { class: "btns" }, el("span", { class: "muted" }, "The map catalogue didn't load."), btn("Retry", () => { mapsFailed = false; rb(); fetchMaps().finally(() => rb()); }))
        : el("p", { class: "muted" }, "Loading maps…"));
    } else {
      const opts = ms.options, n = Math.min(opts.length, 3);
      const rolledHere = map?.how === "rolled" && JSON.stringify(map.options || []) === JSON.stringify(opts);
      if (map) sec.append(el("div", { class: "btns" }, map.how === "rolled" ? [die(map.roll), el("span", {}, "→ " + musterMapLabel(map))] : el("span", {}, "Picked: " + musterMapLabel(map))));
      if (rolling) sec.append(el("div", { class: "btns" }, rolling, el("span", { class: "muted" }, "Rolling…")));
      else if (opts.length && !rolledHere) {
        sec.append(el("p", { class: "muted" }, ms.pair.join(" / ") + ": " + opts.map((id, i) => (i + 1) + " → " + musterMapLabel({ id })).join(", ")));
        const real = el("select", { title: "Rolled with real dice? Enter the roll" }, el("option", { value: "" }, "Rolled real dice?"), Array.from({ length: n }, (_, i) => el("option", { value: i + 1 }, String(i + 1))));
        real.disabled = lock;
        real.onchange = () => { const roll = Number(real.value); if (roll) setMap({ map_id: opts[roll - 1], how: "rolled", roll, options: opts }); };
        sec.append(el("div", { class: "btns" }, btn("Roll for the map (D" + n + ")", () => rollMap(opts), { cls: "primary", disabled: lock }), real));
      } else if (!opts.length && (ms.pair || (ms.armies.p1 && ms.armies.p2))) {
        const sel = el("select", {}, el("option", { value: "" }, "Plain board"), (mapList || []).map((m) => el("option", { value: m.id, selected: m.id === map?.id }, mapLabel(m))));
        sec.append(el("p", { class: "muted" }, ms.pair ? "No map is stored for " + ms.pair.join(" / ") + ": either player picks one." : "A list names no disposition: either player picks the map, or choose its disposition above."),
          el("div", { class: "btns" }, sel, btn(map ? "Change map" : "Use this map", () => setMap({ map_id: sel.value || null, how: "picked" }), { disabled: lock })));
      } else if (!map) sec.append(el("p", { class: "muted" }, "The map comes from both armies' dispositions: bring both armies first."));
    }
    b.append(sec);
    // Done
    const missing = [...E.SIDES.filter((x) => !ms.armies[x]).map((x) => SIDE_NAME[x] + "'s army"), ...(map ? [] : ["the map"])];
    b.append(el("div", { class: "btns", style: "margin-top:10px" }, ms.ready ? btn("Muster done ▸", () => { d.close(); finishMuster(); }, { cls: "primary", disabled: lock })
      : el("span", { class: "muted" }, "Still to set: " + missing.join(", ") + ".")));
  });
}

/* ---------- phase bar ---------- */
function mineSelected() { const u = selUnit(), t = gs().turn; return u && u.side === t.active ? u : null; }

function updatePhaseBar() {
  const st = gs(), t = st.turn, u = selUnit();
  const mine = mineSelected(), onTable = u && E.isOnTable(u);
  const kids = [turnBtn];
  if (E.musterActive(st)) {
    const ms = E.musterStatus(st, mapList || []);
    kids.push(el("span", { class: "muted", style: "align-self:center;font-size:12px" }, "Muster · P1 " + musterArmy(st, "p1") + " · P2 " + musterArmy(st, "p2") + " · " + musterMapLabel(ms.map)),
      el("span", { class: "nav" }, ms.ready ? btn("Muster done ▸", finishMuster, { cls: "next", disabled: saving || finishingMuster }) : btn("Muster ▸", openMuster, { cls: "next" })));
    phaseBar.replaceChildren(...kids);
    return;
  }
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
    const n = E.SIDES.reduce((a, x) => a + cpSplit(st, x).buttons.length, 0); // reminders stay in the panel
    if (n) kids.push(btn("CP rules (" + n + ")", openCommandPoints, { title: "Command points your armies' rules may grant this phase" }));
    if (cpCanApply() && E.SIDES.some((x) => cpSplit(st, x).auto.length)) cpCheckSoon(); // a game opened (or the rules arrived) in a command phase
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
    kids.push(btn("⚔️ Fight", () => { openWeapons(u, true); ruleEvent("select_to_fight", u); }, { cls: "primary", disabled: !onTable, title: "Melee attacks against engaged enemies, like the shooting card" }));
    kids.push(btn("Pile in 3″", () => { pileIn(u, "Pile in"); ruleEvent(["pile_in", "select_to_fight"], u); }, { disabled: !onTable }));
    kids.push(btn("Consolidate 3″", () => { pileIn(u, "Consolidate"); ruleEvent("consolidate", u); }, { disabled: !onTable }));
    kids.push(btn("Fought ✓", () => tag(u, "Fought"), { disabled: !onTable }));
  }
  const slainN = E.pendingCasualties(gs()).reduce((n, p) => n + p.slain, 0);
  if (slainN) kids.push(btn("☠ Remove casualties (" + slainN + ")", openCasualties, { cls: "primary", title: "Slain models marked by attacks, waiting to be removed" }));
  kids.push(btn("Dice", openDice), btn(chatLabel(), openChat), btn("Log", openLog));
  const pv = prevPosition(t);
  if (t.visit) kids.push(el("span", { class: "visitTag", title: "Going back is a correction visit: nothing was rewound" }, "Correcting " + E.PHASE_LABEL[t.phase]));
  const nextText = t.visit ? "Return to " + E.PHASE_LABEL[t.visit.from.phase] + " ▸" : t.over ? "Game over" : nextLabel(t) + " ▸";
  kids.push(el("span", { class: "nav" }, btn("◂", prevPhase, { cls: "prev", disabled: !pv, title: pv ? "Back to " + posLabel(pv) + " to correct the board" : "At the start of the game" }),
    btn(nextText, nextPhase, { cls: "next", disabled: !!t.over && !t.visit, title: t.visit ? "Back to " + posLabel(t.visit.from) : "" })));
  phaseBar.replaceChildren(...kids);
}
function nextLabel(t) {
  const i = E.PHASES.indexOf(t.phase);
  if (i < E.PHASES.length - 1) return E.PHASE_LABEL[E.PHASES[i + 1]];
  return t.active !== t.first && t.round >= E.RULESET.rounds ? "End the battle" : "Pass the turn to " + E.sideName(gs(), E.otherSide(t.active));
}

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
  {
    // The move's problems, as the move readout lists them.
    const chk = movedCheck(u);
    const issues = chk ? E.issueLines(chk) : E.isOnTable(u) && gs().obstacles?.length ? E.endTerrainIssues(terrain(), u, u.x, u.y, u.angle ?? 0, "stands on") : [];
    if (issues.length) head.append(el("span", { title: issues.join("; "), style: "color:#ff8a65" }, "⚠"));
    if (issues.length) body.append(el("div", { style: "color:#ff8a65" }, ruleText(issues.join("; "))));
    // Where it arrived this phase, against the arrival's limits (the Unit warnings layer's arrival row).
    const arrival = warnRows.filter((r) => r.kind === "arrival" && r.units.some((id) => String(id) === String(u.id)));
    if (arrival.length && !issues.length) head.append(el("span", { title: arrival.map((r) => r.text).join("; "), style: "color:#ff8a65" }, "⚠"));
    for (const r of arrival) body.append(el("div", { style: "color:#ff8a65" }, r.text));
    // Warnings it had in earlier phases of this battle round, as they stood when last saved.
    const earlier = E.earlierWarnings(gs(), u.id);
    if (earlier.length) body.append(el("div", { class: "stats", style: "color:#ffb36b" }, earlier.map((w) =>
      el("div", {}, "Earlier · " + E.PHASE_LABEL[w.phase] + (w.side !== gs().turn?.active ? " (" + E.sideName(gs(), w.side) + "'s turn)" : "") + ": " + w.lines.join("; ")))));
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

function updateHud() { updateTop(); updatePhaseBar(); updateCard(); updateReadout(); }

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
/* Going back a phase is a correction visit, never an undo: nothing is rewound and nothing asks for confirmation. The
   engine remembers the phase it came from; Next (or a swipe right) goes straight back there. */
const posLabel = (p) => "R" + p.round + " " + SIDE_SHORT[p.active] + " " + E.PHASE_LABEL[p.phase];
function prevPosition(t) {
  const last = E.PHASES.at(-1);
  if (t.over) return { round: t.round, active: t.active, phase: last };
  const i = E.PHASES.indexOf(t.phase);
  if (i > 0) return { round: t.round, active: t.active, phase: E.PHASES[i - 1] };
  if (t.active !== t.first) return { round: t.round, active: t.first, phase: last };
  if (t.round > 1) return { round: t.round - 1, active: E.otherSide(t.first), phase: last };
  return null;
}
async function prevPhase() {
  const t = gs().turn;
  hideTips();
  const pv = prevPosition(t);
  if (!pv) return toast("Already at the start of the game.");
  snap();
  act({ type: "phase", visit: true, round: pv.round, active: pv.active, to: pv.phase });
  rings = false; losTarget = null;
  await commit("turn", "Back to " + posLabel(pv) + " (correction)");
}
async function nextPhase() {
  const st = gs(), t = st.turn;
  if (t.visit) { // the end of a correction visit: straight back, with no start-of-phase steps
    snap();
    const r = act({ type: "phase", to: "next" }).applied[0];
    rings = false; losTarget = null;
    await commit("turn", "Returned to " + posLabel(r.to));
    return;
  }
  if (t.phase === "movement") {
    const c = E.coherencyAll(st, t.active);
    if (c.length && !confirm("Coherency warnings:\n" + c.map((x) => x.unit + ": " + x.issues.join("; ")).join("\n") + "\n\nConfirm end of phase? (Cancel to go back)")) return;
  }
  let r;
  try { E.apply(gs(), { type: "phase", to: "next" }); } catch (e) { return toast(e.message.replace(/^#\d+ \S+: /, ""), 5000); } // refused: nothing changes
  snap();
  r = act({ type: "phase", to: "next" }).applied[0];
  rings = false; losTarget = null;
  const cpSaid = applyCommandCp(); // the CP the armies' rules surely grant at this command phase, in the same save
  await commit("turn", "Now: R" + r.to.round + " " + SIDE_SHORT[r.to.active] + " " + E.PHASE_LABEL[r.to.phase] + (r.expired.length ? " · " + r.expired.length + " effect(s) expired" : "") + (cpSaid ? " · " + cpSaid : ""));
  if (!r.gameOver) phaseRules(r.to.phase, r.to.active);
  if (r.gameOver) { toast("Game over! " + E.SIDES.map((s) => SIDE_SHORT[s] + " " + E.vpTotal(st.score[s])).join(" – "), 10000); openSummary(); return; }
  if (r.to.phase === "end") openObjectives({ prompt: "End of " + SIDE_SHORT[r.to.active] + " turn: score end-of-turn conditions" + (r.to.active !== r.to.first ? " and end-of-round ones" : "") + ".", side: r.to.active, round: r.to.round });
  else if (r.to.phase === "command") openObjectives({ prompt: "Command phase: score command-phase conditions." + (cpSaid ? " Added " + cpSaid + "." : ""), side: r.to.active, round: r.to.round });
  return cpSaid;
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
  if (/turn end|end of turn|r5/.test(t) || r5turn) return cur.phase === "end";
  if (/end of battle/.test(t)) return round === 5 && cur.phase === "end";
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
  let side = ctx.side || m0.active, round = ctx.round || m0.round, note = null;
  fullSheet("Objectives", async (b, rebuild) => {
    const st = gs(), sc = st.score[side];
    b.append(el("div", { class: "tabs" },
      E.SIDES.map((x) => btn(SIDE_SHORT[x] + " " + E.vpTotal(st.score[x]), () => { side = x; rebuild(); }, { cls: x === side ? "on" : "" })),
      el("span", { style: "flex:1" }),
      [1, 2, 3, 4, 5].map((r) => btn("R" + r, () => { round = r; rebuild(); }, { cls: (r === round ? "on" : "") + (r === E.moment(st).round ? " now" : "") }))));
    if (ctx.prompt) b.append(el("p", { class: "muted" }, ctx.prompt));
    if (note) { b.append(el("p", { style: "color:#ffe080" }, note)); note = null; } // the toast is under the sheet
    if (E.moment(st).phase === "end") b.append(el("p", { class: "muted" }, "You may discard secondaries for 1 CP each (" + E.RULESET.cpPerRoundCap + " per round)."));
    try { await loadMissions(); } catch (e) { b.append(el("p", { class: "muted" }, "Sign in to load mission cards (" + e.message + "). Manual adjustments still work.")); }
    const oc = E.objectiveControl(st, objectives());
    const held = oc.objectives.filter((o) => o.controller === side);
    const heldNoHome = held.filter((o) => !(o.kind === "home" && (!o.side || o.side === E.sideRole(st.setup, side)))).length;
    if (oc.objectives.length) b.append(el("p", { class: "muted" }, "Board now: " + SIDE_NAME[side] + " control " + held.length + " objective(s), " + heldNoHome + " excluding home."));
    const rowFor = (kind, mission, c, i, r = round) => {
      const key = E.conditionKey(kind, mission, i), cur = sc.sheet?.[r]?.[key]?.n || 0;
      const set = (n) => { if (refuseMove()) return; E.setCondition(st, side, r, { kind, mission, index: i, vp: c.vp, label: c.condition || c.per, n, eob: isEob(c) }); commitSoon(); rebuild(); };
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
    const sec = (c) => { if (refuseMove()) return; snap();
      const e = E.setSecondary(st, side, c);
      note = c.discard === true && e ? "Discarded " + c.name + ": " + (e.cp ? "+" + e.cp + " CP" : e.notEndOfTurn ? "no CP: only at the end of your turn" : "no CP: the round's cap is reached") : null;
      if (note) toast(note, 5000);
      commitSoon(); rebuild();
    };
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
          card.mode === "tactical" && !card.done ? btn(card.discarded ? "Undo discard" : discardLabel(E.discardCpNow(st, side)), () => sec({ name: card.name, discard: !card.discarded }), { title: card.discarded ? "Make it active again" : "Discard it (it can't be drawn again)" }) : "",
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
    const setAdj = (kind, n) => { if (refuseMove()) return; E.setCondition(st, side, round, { kind, mission: "Adjustment", index: 0, vp: 1, n }); commitSoon(); rebuild(); };
    for (const kind of ["primary", "secondary"]) b.append(el("div", { class: "cond" }, el("span", { class: "vp" }, ""), el("span", { class: "txt" }, "Manual " + kind + " adjustment (R" + round + ")"),
      el("span", { class: "ctr" }, btn("−", () => setAdj(kind, adj(kind) - 1), { disabled: !adj(kind) }), el("b", {}, adj(kind)), btn("+", () => setAdj(kind, adj(kind) + 1)))));
    b.append(el("div", { class: "cond" }, el("span", { class: "vp" }, ""), el("span", { class: "txt" }, "Command points"),
      el("span", { class: "ctr" }, btn("−", () => cpStep(side, -1, rebuild), { disabled: !sc.cp }), el("b", {}, sc.cp), btn("+", () => cpStep(side, 1, rebuild))), btn("Details", () => openCommandPoints(), { title: "Each army's CP: this round's changes, the cap and the rules that grant CP" })));
    const pb = el("input", { type: "checkbox" }); pb.checked = !!sc.painted; pb.onchange = () => { if (refuseMove()) { pb.checked = !!sc.painted; return; } E.setPainted(st, side, pb.checked); commitSoon(); rebuild(); };
    b.append(el("div", { class: "cond" }, el("span", { class: "vp" }, "10 VP"), el("span", { class: "txt" }, "Painted battle-ready"), pb));
    b.append(el("div", { class: "totals" }, "Primary " + sc.primary + "/45 · Secondary " + sc.secondary + "/45 · Painted " + (sc.painted ? 10 : 0) + "/10 · ", el("b", {}, E.vpTotal(sc) + " VP"), " ", btn("Round summary", () => openSummary())));
  });
}

/** Change the players' names (shown on the turn button, the score and the log); empty goes back to the army's name. */
function renameSide(side) {
  const d = sheet("Player names", (b) => {
    const st = gs();
    for (const x of E.SIDES) {
      const i = el("input", { type: "text", value: st.setup?.names?.[x] || "", placeholder: E.sideName({ ...st, setup: { ...st.setup, names: {} } }, x), style: "flex:1;min-width:140px" });
      if (E.musterOver(st)) { i.disabled = true; i.title = "Fixed at Muster"; }
      i.onchange = () => { snap(); act({ type: "player_setup", side: x, name: i.value.trim() || null }); commit("save", "Name: " + E.sideName(gs(), x)); };
      b.append(el("label", { class: "btns" }, el("span", { style: "color:" + SIDE_COLOR[x] + ";font-weight:700" }, "●"), i));
      if (x === side) setTimeout(() => i.focus(), 0);
    }
    b.append(el("p", { class: "muted" }, E.musterOver(st) ? "Names are fixed at Muster." : "Leave a name empty to show the army's name."));
  });
  d.addEventListener("close", () => openSummary());
}
/* ---------- command points: the panel (a tap on the score), the rules that grant CP at a command phase ---------- */
const cpSheetsOf = (u) => [sheetFor(u)].filter(Boolean);
const cpLib = () => (moveRules.ready ? { rules: moveRules.lib.rules, abilities: moveRules.lib.abilities } : null);
// Offers are worked out on every redraw of the phase bar, so they are kept until the turn, the side's CP rows, its
// units, the rules or the datasheets change.
const cpOfferMemo = new Map();
const cpAutoDone = new Set(); // the occasions added on opening a game: one undone (a saved-history undo) is not added again
const cpAutoKey = (key) => (cloudGameId ?? "") + "#" + key; // per game: another game's same occasion is its own
function cpOffers(st, side) {
  const lib = cpLib();
  if (!lib) return [];
  const t = st.turn || {}, sc = st.score[side];
  const key = [E.sideFaction(st, side), E.playerSetup(st, side).detachment, t.round, t.active, t.phase, !!t.visit, !!t.set, !!t.over, !!t.started, !!st.setup?.deployed, (sc.cpRulesApplied || []).join(","), (sc.cpLog || []).length,
    st.units.filter((u) => u.side === side && u.locationState !== "destroyed").map((u) => u.id + (u.warlord ? "*" : "") + (u.enhancement || "")).join(",")].join("|");
  const hit = cpOfferMemo.get(side);
  if (hit && hit.key === key && hit.lib === moveRules.lib && hit.sheets === sheets) return hit.offers;
  const offers = E.commandCpOffers(st, side, lib, cpSheetsOf);
  cpOfferMemo.set(side, { key, lib: moveRules.lib, sheets, offers });
  return offers;
}
/** A side's offers split into those the page adds itself, "+N CP" buttons and reminders. */
function cpSplit(st, side) {
  const o = splitCpOffers(cpOffers(st, side), st.score[side].cpLog, E.moment(st).round);
  // Rules the page can't add now (no datasheets, recording at an earlier moment) are offered rather than hidden.
  const undone = cpCanApply() ? o.auto.filter((x) => cpAutoDone.has(cpAutoKey(x.key))) : o.auto;
  return undone.length ? { auto: o.auto.filter((x) => !undone.includes(x)), buttons: [...undone, ...o.buttons], reminders: o.reminders } : o;
}
/** Adds the CP each army's rules surely grant at this command phase, once per occasion (the key), and says what was
    added ("" for nothing). Only on the live table, with the rules and the datasheets in. remember: an undo of these
    isn't added again (an advance into the phase is undone with the phase, and a new advance adds them afresh). */
const cpCanApply = () => !replay && moveRules.ready && !!sheets && !loadedMetadata.asOf && !window.editingProposal?.() && gs().turn?.phase === "command";
function applyCommandCp(remember = false) {
  if (!cpCanApply()) return "";
  const said = [];
  for (const side of E.SIDES) for (const o of cpSplit(gs(), side).auto) {
    if (remember) cpAutoDone.add(cpAutoKey(o.key));
    try {
      const r = act({ type: "cp", side, delta: o.cp, reason: o.rule.name, source: "rule", rule: o.rule.name, key: o.key }).applied[0];
      said.push("+" + o.cp + " CP: " + o.rule.name + " (" + SIDE_SHORT[side] + (r.over ? ", over the cap" : "") + ")");
    } catch (e) { if (!/already applied/.test(e.message)) console.warn("CP rule", e); }
  }
  return said.join(" · ");
}
/** A game opened, or the rules or datasheets arrived, in a command phase whose rules have CP still to add: added and
    saved once nothing else is saving (never inside a load, whose game id and revision are set after it). */
let cpCheckTimer = null;
function cpCheckSoon() {
  if (cpCheckTimer) return;
  cpCheckTimer = setTimeout(async () => {
    cpCheckTimer = null;
    if (saving || commitPending || drag || placement) return cpCheckSoon();
    // Only on a table that is as saved: not mid-load (another game's id and revision), and never sweeping edits into the save.
    if (online() && proposalBaseline !== JSON.stringify(cloudState())) return;
    const st = gs();
    if (!cpCanApply() || !E.SIDES.some((x) => cpSplit(st, x).auto.length)) return;
    snap();
    const said = applyCommandCp(true);
    if (said) await commit("score", said); else history.pop();
  }, 500);
}
/** Spend (−) or gain (+) one CP by hand. */
function cpStep(side, d, after) {
  if (refuseMove()) return;
  snap();
  try { act({ type: "cp", side, delta: d, reason: d < 0 ? "spent" : "gained", source: "manual" }); }
  catch (e) { history.pop(); if (!e.rulesLocked) toast(e.message.replace(/^#\d+ \S+: /, "")); return; }
  commitSoon(); after?.();
}
/** Take a rule's CP (an offer), or take an added rule's CP back. */
function cpRuleChange(side, action, why, after) {
  if (refuseMove()) return;
  snap();
  let r;
  try { r = act({ type: "cp", side, source: "rule", ...action }).applied[0]; }
  catch (e) { history.pop(); if (!e.rulesLocked) toast(e.message.replace(/^#\d+ \S+: /, "")); return; }
  commit("score", why + (r.over ? " · over the " + r.cap + "-per-round cap" : ""));
  after?.();
}
function openCommandPoints() {
  sheet("Command points", (b, rebuild) => {
    const st = gs(), round = E.moment(st).round;
    for (const side of E.SIDES) {
      const sc = st.score[side], g = cpGainedText(E.cpStatus(st, side)), offers = cpSplit(st, side);
      const rows = cpRoundRows(sc.cpLog, round);
      // A rule's CP still counted this round can be taken back (on its latest row).
      const lastGain = new Map();
      rows.forEach((r, i) => { if (r.source === "rule" && r.delta > 0) lastGain.set(r.rule || r.reason, i); });
      const back = (r, i) => {
        const name = r.rule || r.reason, key = r.source === "rule" && lastGain.get(name) === i ? appliedRuleKey(sc.cpRulesApplied, round, name) : null;
        return key ? btn("Take back", () => cpRuleChange(side, { delta: -r.delta, gain: true, key, rule: name, reason: name }, SIDE_SHORT[side] + " −" + r.delta + " CP: " + name + " taken back", rebuild), { title: "This rule's CP didn't apply: take it back (it is offered again)" }) : "";
      };
      b.append(el("div", { class: "cpside", style: "border-color:" + SIDE_COLOR[side] },
        el("div", { class: "cph" }, el("b", {}, SIDE_NAME[side]), el("span", { style: "flex:1" }),
          el("span", { class: "ctr" }, btn("−", () => cpStep(side, -1, rebuild), { disabled: !sc.cp, title: "Spend 1 CP" }), el("b", {}, sc.cp + " CP"), btn("+", () => cpStep(side, 1, rebuild), { title: "Gain 1 CP" }))),
        el("div", { class: g.over ? "cpover" : "muted" }, g.text, g.warning ? ": " + g.warning : ""),
        rows.length ? el("ul", { class: "cplog" }, rows.map((r, i) => el("li", { class: r.over ? "cpover" : "" }, r.text, r.over ? " (over the cap)" : "", back(r, i))))
          : el("p", { class: "muted" }, "No CP changes in round " + round + "."),
        offers.buttons.map((o) => el("div", { class: "cond" }, el("span", { class: "txt" }, el("b", {}, o.rule.name), el("div", { class: "when" }, o.reason)),
          btn("+" + o.cp + " CP", () => cpRuleChange(side, { delta: o.cp, key: o.key, rule: o.rule.name, reason: o.rule.name }, SIDE_SHORT[side] + " +" + o.cp + " CP: " + o.rule.name, rebuild), { title: "This rule applies: gain its CP" }))),
        offers.reminders.map((o) => el("div", { class: "cprem" }, "⏱ ", el("b", {}, o.rule.name), " (+" + o.cp + " CP): " + o.reason + ". ", el("span", {}, ruleText(o.rule.summary || ""))))));
    }
    if (!moveRules.ready) b.append(el("p", { class: "muted" }, "The armies' CP rules show once the rules are loaded."));
    b.append(el("div", { class: "btns" }, btn("Victory points", () => openObjectives()), btn("Round summary", () => openSummary())));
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
        el("div", { class: "sumh", style: "border-color:" + SIDE_COLOR[side] }, el("b", {}, SIDE_NAME[side]), btn("✎", () => renameSide(side), { title: "Change this player's name" }), el("span", { class: "vpb", style: "background:" + SIDE_COLOR[side] }, sm.total + "VP")),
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
    function add(name, mode) { if (refuseMove()) return; gs().score[side].secondaries.push({ name, mode, done: false }); commitSoon(); d.close(); done?.(); }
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
  if (E.musterOver(st)) { pick.disabled = true; pick.title = "Fixed at Muster"; }
  pick.onchange = () => { act({ type: "player_setup", side: u.side, detachment: pick.value || null }); commit("save", "Detachment: " + (pick.value || "all")); rebuild(); };
  const q = el("input", { placeholder: "Search: AP, mortal, reserves…", value: stratQ, style: "flex:1;min-width:120px" });
  q.oninput = () => { stratQ = q.value; clearTimeout(q.t); q.t = setTimeout(() => { rebuild(); const n = document.querySelector("dialog.hud input[placeholder^=Search]"); n?.focus(); n?.setSelectionRange(n.value.length, n.value.length); }, 250); };
  const tagBtn = (t) => btn(t, () => { stratTags.has(t) ? stratTags.delete(t) : stratTags.add(t); rebuild(); }, { cls: stratTags.has(t) ? "on" : "" });
  b.append(el("div", { class: "btns", style: "margin:6px 0" }, pick, ...E.STRAT_TAGS.map(tagBtn), q),
    el("div", { class: "legend" }, el("span", { style: "color:#3fbf5f" }, "■ your turn"), el("span", { style: "color:#e0524a" }, "■ opponent's turn"), el("span", { style: "color:#4a8fe0" }, "■ either"), el("span", { style: "color:#ffe080" }, "□ usable now")));
  if (!s) b.append(el("p", { class: "muted" }, "No datasheet linked, so keyword restrictions aren't checked."));
  // Rules that make stratagems cost more or less CP, this army's and the opponent's: reminders, nothing is enforced.
  const costs = moveRules.ready ? [u.side, E.otherSide(u.side)].flatMap((x) => E.sideCpRules(st, x, cpLib(), cpSheetsOf).filter((r) => E.cpCostRule(r)).map((r) => ({ x, r }))) : [];
  for (const { x, r } of costs) b.append(el("div", { class: "cprem", style: "border-left:3px solid " + SIDE_COLOR[x] + ";padding-left:6px" }, "CP cost (" + SIDE_SHORT[x] + (x === u.side ? "" : ", opponent") + "): ", el("b", {}, r.name), " · " + r.source + ": ", el("span", {}, ruleText(E.cpCostRule(r).text))));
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
        try { act({ type: "stratagem", side: u.side, name: x.name, cp: Number(x.cp || 0), unit: u.id }); } catch (e) { if (e.rulesLocked) return; toast(e.message.replace(/^#\d+ \S+( \S+)?: /, "")); return; }
        commit("stratagem", SIDE_NAME[u.side] + " used " + x.name + " on " + u.name + " · " + st.score[u.side].cp + "CP left"); rebuild();
      }, { disabled: Number(st.score[u.side]?.cp || 0) < Number(x.cp || 0) }))));
  }
  b.append(el("p", { class: "muted" }, "Short summaries; check the full wording at the source. Tags: O offensive, D defensive, U utility."));
}


/* ---------- shooting flow: double-tap a unit to pick targets; tap it again for the shooting card ---------- */
/* Content (army/detachment rules and the core glossary, unit abilities, stratagems) comes from the database for a
   signed-in player. Signed out, or if a read fails, a source is empty and marked provisional; once the player is signed
   in, the 6-second tick reloads just those sources. Each source has one request in flight at a time. */
const provisional = new Set(), contentError = new Map(); // contentError: the sources whose last read failed, and why
const EMPTY_DOC = { rules: () => ({ factions: {}, detachments: {}, core: [] }), abilities: () => ({ units: {} }) };
async function contentDoc(key) {
  let body = null;
  contentError.delete(key);
  try { if (cloudSession) body = (await cloudRequest("/rest/v1/content_documents?key=eq." + key + "&select=body&limit=1"))?.[0]?.body || null; } catch (e) { body = null; contentError.set(key, e.message); }
  // A signed-in read that finds no row is real "no content"; signed out, or after a failed read, it is read again later.
  if (body || (cloudSession && !contentError.has(key))) provisional.delete(key); else provisional.add(key);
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
let targeting = null;                       // { id, eligible: Map(id -> visibility), picks: [ids], fired } — choosing targets
const firedAt = new Map();                  // unit id -> the targets it fired at this phase (its card can be reopened)
let shootPhaseKey = null, tapState = null;
const shootingPhase = () => gs().turn?.phase === "shooting";
window.canShoot = () => inBattle(); // the unit menu shows "Shoot…" once the battle has started
const inBattle = () => !!gs().turn?.started; // shooting is open in any phase of either turn once the battle starts
const factionOf = (u, s) => (s ? E.stratFaction(s) : E.sideFaction(gs(), u.side));
function syncShootPhase() {
  const t = gs().turn || {}, k = [t.round, t.active, t.phase].join("|");
  if (k !== shootPhaseKey) { shootPhaseKey = k; shooter = null; targeting = null; firedAt.clear(); targetBar(); }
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
/** The targets in a list that are still on the table (a unit destroyed or removed while chosen drops out). */
function liveTargets(ids) { return ids.filter((id) => { const v = unitById(id); return v && E.isOnTable(v); }); }
/** Makes u the attacker, with no targets. With resume, a unit that has fired this phase shows the targets it fired at
    (a tap on one reopens its card); Retarget starts afresh. */
function enterTargeting(u, resume = false) {
  u = repOf(u);
  if (shooter && shooter.id !== u.id) shooter = null; // only one unit fires at a time
  closeCard();
  const fired = resume ? liveTargets(firedAt.get(u.id) || []) : [];
  targeting = { id: u.id, eligible: eligibleTargets(u), picks: fired, fired: fired.length > 0 };
  selected = u.id; targetBar(); render(); ruleEvent("select_to_shoot", u);
}
/** Shoots at the chosen targets (opens the card), or with commitPicks false clears the attacker and its targets. */
function finishTargeting(commitPicks = true) {
  if (!targeting) return;
  const u = unitById(targeting.id), picks = liveTargets(targeting.picks);
  if (commitPicks && targeting.fired && u) { targeting = null; shooter = { id: u.id, targets: picks }; targetBar(); render(); if (!reopenWeapons(u)) openWeapons(u); return; }
  const picked = commitPicks && picks.length;
  if (picked) { shooter = { id: targeting.id, targets: picks }; firedAt.set(targeting.id, picks); }
  targeting = null; targetBar(); render();
  if (picked && u && shooter?.id === u.id) openWeapons(u);
}
/** A tap on a unit while choosing targets (or, in the Shooting phase, on one of the active side's units). */
function targetTap(hit) {
  const a = targeting && unitById(targeting.id), rep = repOf(hit);
  const friendly = a ? rep.side === a.side : rep.side === gs().turn?.active;
  const id = a && sameUnit(a, hit) ? a.id : rep.id;
  const r = tapTarget({ attacker: targeting?.id ?? null, targets: targeting?.picks || [], fired: !!targeting?.fired }, { id, friendly, eligible: !!targeting?.eligible.has(hit.id) });
  if (r.action === "attacker") enterTargeting(rep, true);
  else if (r.action === "add" || r.action === "remove") { targeting.picks = r.sel.targets; targeting.fired = !!r.sel.fired; targetBar(); render(); }
  else if (r.action === "shoot" || r.action === "reopen") finishTargeting(true);
  else if (r.action === "refuse") {
    const vis = visTo(a, hit);
    toast(vis.visible ? rep.name + " is out of range of " + a.name + "'s weapons" : rep.name + " isn't visible to " + a.name);
  } else if (r.action === "inspect") { selected = hit.id; render(); }
}
/* The attack card's Weapons tab for a unit: shooting at the targets picked on the board, or fighting the enemies it is
   engaged with. With nobody engaged, the fight sheet says how far the nearest enemy is. */
function openWeapons(u, melee = false) {
  const targets = melee ? fightTargets(u) : (shooter?.id === u.id ? shooter.targets : []).map((id) => units.find((v) => v.id === id)).filter((v) => v && E.isOnTable(v));
  if (melee && !targets.length) return openFightCard(u);
  return weaponsFor(u, targets, melee);
}
function fightTargets(u) {
  const group = groupOf(u), seen = new Set();
  return units.filter((v) => v.side !== u.side && E.isOnTable(v) && group.some((m) => E.meleeReach(m, v).engaged)).map(repOf).filter((v) => !seen.has(v.id) && seen.add(v.id));
}
const closeCard = () => document.getElementById("attackCard")?.remove();
function finishUnit(u, melee) { if (!melee) { shooter = null; targetBar(); } tag(u, melee ? "Fought" : "Shot"); render(); }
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
    const n = targeting.eligible.size, picks = liveTargets(targeting.picks), k = picks.length;
    bar.replaceChildren(...[
      el("span", {}, "🎯 " + name(targeting.id) + (k ? " → " + picks.map(name).join(", ") : ": " + (!n ? "no eligible targets" : "tap a target"))),
      ...snapWarn(targeting.id, picks),
      k ? btn(targeting.fired ? "Card" : "Shoot (" + k + ")", () => finishTargeting(true), { cls: "primary", title: targeting.fired ? "Reopen this unit's card" : "Shoot at the chosen targets (or tap the last target again)" }) : null,
      btn("✕", () => finishTargeting(false), { title: "Clear the attacker and its targets (Esc)" })].filter(Boolean));
    return;
  }
  const u = units.find((v) => v.id === shooter.id);
  if (!u) { shooter = null; bar.remove(); return; }
  bar.replaceChildren(
    el("span", {}, "🎯 " + u.name + " → " + shooter.targets.map(name).join(", ")),
    ...snapWarn(u.id, shooter.targets),
    btn("Weapons", () => openWeapons(u)),
    btn("Retarget", () => enterTargeting(u)),
    btn("Done ✓", () => { closeCard(); finishUnit(u, false); }, { cls: "primary", title: "Finish this unit's shooting" }));
}
document.addEventListener("keydown", (e) => { if (e.key !== "Escape") return; if (targeting) finishTargeting(false); else if (shooter) { shooter = null; closeCard(); targetBar(); render(); } });

/* Shooting by taps: in the Shooting phase a tap on one of the active side's units makes it the attacker; while choosing
   targets every press on a unit is a tap (tapTarget decides what it means); a double tap opens the unit menu (see the
   listener above). A press that moves is a pan. Outside the Shooting phase, "Shoot…" in the unit menu starts choosing targets. */
/* The unit menu opens on a double tap (or a right click): two quick taps on the same unit. Holding a unit does nothing
   special, so a short move or a turn in place never opens the menu. This listener comes before the others, sees every
   press and release on the board, and on a double tap opens the menu instead of letting the press drag or target. */
const boardTaps = doubleTapper();
let pressStart = null; // the press being made: where, when, and on which unit
canvas.addEventListener("pointerdown", (e) => {
  pressStart = null;
  if (!e.isPrimary || e.button === 2 || handingBack || replay || picking || drawObstacle || mode === "measure" || placement) return;
  const p = pt(e), hit = selectNearest(p), at = { t: e.timeStamp, x: e.clientX, y: e.clientY, key: hit?.id ?? null };
  if (hit && boardTaps.down(at)) {
    e.stopImmediatePropagation(); e.preventDefault();
    if (targeting) finishTargeting(false); // the first tap of the pair may have started choosing targets
    tapState = null; drag = null; selected = hit.id;
    showContext(hit, modelIndexAt(hit, p)); render();
    return;
  }
  pressStart = at;
  // Model mode: the model pressed, by its number, is the one the readout's Back to start returns.
  if (modelMode && hit?.models?.length) { const mi = pickModel(hit, p, worldModel); lastPressedModel = { id: hit.id, mid: hit.models[mi]?.mid }; }
}, { capture: true });
canvas.addEventListener("pointerup", (e) => {
  if (!e.isPrimary || !pressStart) return;
  boardTaps.up({ t: e.timeStamp, x: e.clientX, y: e.clientY, key: pressStart.key, start: pressStart });
  pressStart = null;
}, { capture: true });

let handingBack = false; // a press being handed back to the page (a pinch began): hud lets it through untouched
canvas.addEventListener("pointerdown", (e) => {
  if (handingBack || e.button === 2) return; // a right-click opens the unit menu (the page handles it)
  if (!e.isPrimary && tapState?.kind === "tap") {
    // A second finger: give the first press back to the page so the two make a pinch.
    const st = tapState; tapState = null;
    handingBack = true;
    try { canvas.dispatchEvent(new PointerEvent("pointerdown", { pointerId: st.pointerId, pointerType: st.pointerType, clientX: st.lastX, clientY: st.lastY, isPrimary: true, bubbles: true, cancelable: true, buttons: 1 })); } finally { handingBack = false; }
    return;
  }
  if (!e.isPrimary || !inBattle() || picking || mode === "measure") return;
  syncShootPhase();
  const p = pt(e), hit = selectNearest(p);
  if (!hit) return; // empty board: let it pan
  if (!targeting) {
    // Not choosing yet: the page selects (and may drag) as usual; a quick tap on an active-side unit then starts targeting.
    if (shootingPhase() && !replay) tapState = { kind: "maybeAttacker", hit, x: e.clientX, y: e.clientY, t: performance.now() };
    return;
  }
  e.stopImmediatePropagation(); e.preventDefault();
  const st = { kind: "tap", hit, x: e.clientX, y: e.clientY, lastX: e.clientX, lastY: e.clientY, t: performance.now(), pointerId: e.pointerId, pointerType: e.pointerType };
  tapState = st;
 
}, { capture: true });

// While choosing targets, a press on a unit that moves more than 8 px pans the board instead of tapping.
canvas.addEventListener("pointermove", (e) => {
  const st = tapState;
  if (handingBack || st?.kind !== "tap" || e.pointerId !== st.pointerId) return;
  e.stopImmediatePropagation();
  if (!st.panning && Math.hypot(e.clientX - st.x, e.clientY - st.y) <= 8) return;
  st.panning = true;
  view.ox += e.clientX - st.lastX; view.oy += e.clientY - st.lastY;
  st.lastX = e.clientX; st.lastY = e.clientY;
  limitView(); render();
}, { capture: true });

canvas.addEventListener("pointerup", (e) => {
  if (handingBack || !tapState || !e.isPrimary || picking) return;
  const st = tapState; tapState = null;
  if (st.kind === "swallow") { e.stopImmediatePropagation(); return; }
  const isTap = !st.panning && Math.hypot(e.clientX - st.x, e.clientY - st.y) <= 8 && performance.now() - st.t < 450;
  if (st.kind === "tap") { e.stopImmediatePropagation(); if (isTap) targetTap(st.hit); return; }
  if (st.kind === "maybeAttacker" && isTap && repOf(st.hit).side === gs().turn?.active) setTimeout(() => { if (!targeting) targetTap(st.hit); }, 0);
}, { capture: true });

/* ---------- moving follows the phase ---------- */
// Whether a drag may move this unit now (the engine decides by phase); a drag on any other unit pans the board.
window.canDrag = (u) => moveRules.ready && E.canDragUnit(gs(), u);
const MOVE_LABEL = { move: "Normal", advance: "Advance", fall_back: "Fall Back", charge: "Charge", pile_in: "Pile In", consolidate: "Consolidate", surge: "Surge", reactive: "Reactive", other: "Other" };
const moveDefault = (u, mode) => (mode === "pile_in" || mode === "consolidate" ? E.PILE_IN : Number(u.move) || 0);
/** "Move…" in the unit menu: start a move of a chosen type, in any phase, from where the unit stands. */
function openMoveSheet(u) {
  let mode = inBattle() && gs().turn?.phase === "fight" ? "pile_in" : "move", inches = moveDefault(u, mode), edited = false;
  sheet("Move " + u.name, (b, rebuild, d) => {
    const pick = el("select", { onchange: () => { mode = pick.value; if (!edited) inches = moveDefault(u, mode); rebuild(); } },
      E.MOVE_MODES.map((m) => el("option", { value: m, selected: m === mode }, MOVE_LABEL[m] || m)));
    const num = el("input", { type: "number", min: "0", step: "0.5", value: String(inches), style: "width:64px", oninput: () => { edited = true; inches = Number(num.value); } });
    b.append(el("p", { class: "muted" }, "A new move, measured from where the unit stands now. It can be dragged until the phase changes."),
      el("div", { class: "flex" }, pick, num, "″",
        btn("Start", () => {
          if (!(inches >= 0)) return toast("Enter the inches the move allows.");
          if (refuseMove()) return;
          snap(); act({ type: "move_start", unit: u.id, mode, allowance: inches }); d.close();
          selected = u.id; commit("save", u.name + ": " + (MOVE_LABEL[mode] || mode) + " move, " + inches + "″");
        }, { cls: "primary" })));
  });
}
document.getElementById("unitContext")?.addEventListener("click", (e) => {
  if (e.target?.dataset?.act !== "move") return;
  const u = unitById(selected);
  hideContext();
  if (u && u.locationState === "deployed") openMoveSheet(u);
});

// "Shoot…" in the unit menu: start choosing targets for this unit in any phase (Overwatch, abilities).
document.getElementById("unitContext")?.addEventListener("click", (e) => {
  if (e.target?.dataset?.act !== "shoot") return;
  const u = unitById(selected);
  hideContext();
  if (u && inBattle()) { syncShootPhase(); enterTargeting(u); }
});

/** Rings every enemy unit within engagement range (2") of the selected unit. Drawn on every render, so it follows the
    models while they are dragged (charges included); in model mode the whole unit still counts. */
/** The Attacks layer: an arrow from each unit to each unit it has attacked this phase (E.attacksThisPhase), in the
    attacker's side colour, dashed for melee, labelled with the weapons fired and the models slain. Arrows each way
    between two units sit side by side. A target wiped out keeps its arrow, to where it stood. */
function drawAttacks() {
  if (!inBattle()) return;
  const Sx = 20, st = gs();
  const centre = (v) => {
    const pts = E.modelPolygons(v).flat();
    return pts.length ? pts.reduce((a, p) => [a[0] + p[0] / pts.length, a[1] + p[1] / pts.length], [0, 0]) : [v.x, v.y];
  };
  for (const a of E.attacksThisPhase(st)) {
    const from = units.find((v) => String(v.id) === String(a.attacker)), to = units.find((v) => String(v.id) === String(a.target));
    if (!from || !to || !E.isOnTable(from) || !Number.isFinite(to.x)) continue;
    const [x0, y0] = centre(from), [x1, y1] = E.isOnTable(to) ? centre(to) : [to.x, to.y];
    const len = Math.hypot(x1 - x0, y1 - y0);
    if (len < 1) continue;
    const ux = (x1 - x0) / len, uy = (y1 - y0) / len, side = 0.3; // to the right of the way it points
    const ax = x0 - uy * side + ux * 0.6, ay = y0 + ux * side + uy * 0.6, bx = x1 - uy * side - ux * 0.9, by = y1 + ux * side - uy * 0.9;
    const col = SIDE_COLOR[from.side] || "#fff";
    ctx.save();
    ctx.strokeStyle = col; ctx.fillStyle = col; ctx.lineWidth = 3; ctx.lineCap = "round";
    ctx.setLineDash(a.melee ? [7, 5] : []);
    ctx.beginPath(); ctx.moveTo(ax * Sx, ay * Sx); ctx.lineTo(bx * Sx, by * Sx); ctx.stroke();
    ctx.setLineDash([]);
    const h = 0.7; // arrowhead, inches
    ctx.beginPath(); ctx.moveTo(bx * Sx, by * Sx);
    ctx.lineTo((bx - ux * h - uy * h * 0.5) * Sx, (by - uy * h + ux * h * 0.5) * Sx);
    ctx.lineTo((bx - ux * h + uy * h * 0.5) * Sx, (by - uy * h - ux * h * 0.5) * Sx);
    ctx.closePath(); ctx.fill();
    const names = a.weapons.length > 2 ? a.weapons.slice(0, 2).join(", ") + " +" + (a.weapons.length - 2) : a.weapons.join(", ");
    const lbl = (names || (a.melee ? "Melee" : "Shot")) + (a.slain ? " · " + a.slain + " slain" : "");
    const mx = (ax + bx) / 2 * Sx, my = (ay + by) / 2 * Sx;
    ctx.font = "bold 13px system-ui"; ctx.textAlign = "center"; ctx.lineWidth = 4; ctx.strokeStyle = "#000c";
    ctx.strokeText(lbl, mx, my - 6); ctx.fillText(lbl, mx, my - 6);
    ctx.restore();
  }
}
function drawEngaged() {
  if (selected == null) return;
  const u = selUnit();
  if (!u || !E.isOnTable(u)) return;
  const Sx = 20;
  for (const id of E.engagedUnits(gs(), u)) {
    const v = unitById(id);
    if (!v) continue;
    ctx.save(); ctx.setLineDash([6, 4]); ctx.strokeStyle = "#ff9f40"; ctx.lineWidth = 3;
    for (const poly of E.modelPolygons(v)) { pathRings([poly], Sx); ctx.stroke(); }
    ctx.restore();
  }
}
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
    const picks = liveTargets(targeting.picks);
    picks.forEach((id, i) => { const v = unitById(id); if (v) reticle(ctr(v), picks.length > 1 ? i + 1 : 0); });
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
// The unit's shooting sheet: its targets, stratagems, abilities and rules, and (unless rulesOnly, as the Weapons tab
// opens it) its weapon table.
function openShootCard(u, { rulesOnly = false } = {}) {
  const d = sheet("🎯 " + u.name + " — shooting", (b, rebuild) => {
    if (!strats || !rules) { b.append(el("p", { class: "muted" }, "Loading…")); Promise.all([loadStrats(), loadRules()]).then(rebuild); return; }
    const st = gs(), group = groupOf(u), targets = (shooter?.id === u.id ? shooter.targets : []).map((id) => units.find((v) => v.id === id)).filter((v) => v && E.isOnTable(v));
    const s = sheetFor(u), faction = factionOf(u, s), det = E.playerSetup(st, u.side).detachment || null;
    // Targets
    b.append(el("div", { class: "btns" }, btn("Retarget", () => { d.close(); enterTargeting(u); }), btn("Clear targets", () => { shooter = null; closeCard(); targetBar(); d.close(); render(); })));
    const pend = casualtyNotice(rebuild); if (pend) b.append(pend);
    for (const v of targets) {
      const per = group.map((m) => [m, visTo(m, v)]);
      const fire = per.reduce((n, [, x]) => n + x.attackersEligible, 0), tot = per.reduce((n, [, x]) => n + x.attackersTotal, 0);
      const cover = per.some(([, x]) => x.attackersWithCover);
      b.append(el("div", { class: "strat opponents" }, el("span", { class: "meta" }, per[0][1].distance.toFixed(1) + "″"), el("b", {}, "→ " + v.name),
        el("div", {}, fire + "/" + tot + " models can fire" + (cover ? " · some shots into cover" : "") + " · sees " + per[0][1].targetModelsVisible + "/" + per[0][1].targetModelsTotal + " models")));
    }
    // Weapons
    if (!rulesOnly) b.append(el("h3", {}, "Ranged weapons"));
    const cols = ["range", "A", "BS", "S", "AP", "D"];
    for (const m of rulesOnly ? [] : group) {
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
    if (!rulesOnly && !group.some((m) => E.equippedProfiles(sheetFor(m), m, "ranged").length)) b.append(el("p", { class: "muted" }, "No ranged weapons (link a datasheet or import your army list)."));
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
      ctx.strokeStyle = choosingDamage() ? "#8a8a8a" : "#ff4d4d"; ctx.lineWidth = 3; ctx.beginPath();
      ctx.moveTo(c[0] * Sx - r * 0.8, c[1] * Sx - r * 0.8); ctx.lineTo(c[0] * Sx + r * 0.8, c[1] * Sx + r * 0.8); ctx.moveTo(c[0] * Sx + r * 0.8, c[1] * Sx - r * 0.8); ctx.lineTo(c[0] * Sx - r * 0.8, c[1] * Sx + r * 0.8); ctx.stroke();
    });
  }
}

/* ---------- fight: like the shooting card, for melee. Targets are enemy units within engagement range of the unit (or
   of a unit attached to it); each melee weapon gets a Fight button per target with the attacks its models in range
   bring (E.meleeReach), and the same attack sequence as shooting. ---------- */
const FIGHT_RE = /fight|melee|charge|pile|consolidat|close combat|engagement/i;
function openFightCard(u, { rulesOnly = false } = {}) {
  const d = sheet("⚔️ " + u.name + " — fight", (b, rebuild) => {
    if (!strats || !rules) { b.append(el("p", { class: "muted" }, "Loading…")); Promise.all([loadStrats(), loadRules()]).then(rebuild); return; }
    const st = gs(), group = groupOf(u), s = sheetFor(u), faction = factionOf(u, s), det = E.playerSetup(st, u.side).detachment || null;
    const foes = units.filter((v) => v.side !== u.side && E.isOnTable(v));
    const reach = (m, v) => E.meleeReach(m, v, E.equippedProfiles(sheetFor(m), m, "melee"));
    const rows = foes.map((v) => ({ v, per: group.map((m) => [m, reach(m, v)]) })).map((x) => ({ ...x, engaged: x.per.some(([, r]) => r.engaged), dist: Math.min(...x.per.map(([, r]) => r.distance)) })).sort((a, b) => a.dist - b.dist);
    const targets = rows.filter((x) => x.engaged);
    b.append(el("div", { class: "btns" }, btn("Pile in 3″", () => { d.close(); closeCard(); pileIn(u, "Pile in"); }), btn("Consolidate 3″", () => { d.close(); closeCard(); pileIn(u, "Consolidate"); }), btn("Fought ✓", () => { d.close(); closeCard(); finishUnit(u, true); })));
    const pend = casualtyNotice(rebuild); if (pend) b.append(pend);
    b.append(el("h3", {}, "Engaged enemies"));
    if (!targets.length) b.append(el("p", { class: "muted" }, "No enemy within engagement range (" + E.ENGAGEMENT_RANGE + "″)." + (rows[0] ? " Nearest: " + rows[0].v.name + " " + rows[0].dist.toFixed(1) + "″ — pile in first?" : "")));
    for (const x of targets) {
      const n = x.per.reduce((k, [, r]) => k + r.models.length, 0), tot = group.reduce((k, m) => k + m.models.length, 0);
      b.append(el("div", { class: "strat opponents" }, el("span", { class: "meta" }, x.dist.toFixed(1) + "″"), el("b", {}, "⚔ " + x.v.name), el("div", {}, n + "/" + tot + " models within " + E.ENGAGEMENT_RANGE + "″")));
    }
    // Melee weapons
    if (!rulesOnly) b.append(el("h3", {}, "Melee weapons"));
    const cols = ["A", "WS", "S", "AP", "D"];
    for (const m of rulesOnly ? [] : group) {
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
    if (!rulesOnly && !group.some((m) => E.equippedProfiles(sheetFor(m), m, "melee").length)) b.append(el("p", { class: "muted" }, "No melee weapons (link a datasheet or import your army list)."));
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
  C.say(e.wiped ? "Wiped out!" : (e.slain ?? 0) + " slain", t.name);
  if (pts.length) await C.booms(pts); await C.wait(900);
  C.close();
}


/* ---------- rule tips: actions emit events; matching rules pop up as chips at the top of the board ---------- */
let abilityLib = null, abilityP = null;
async function loadAbilities() {
  if (!abilityLib) abilityLib = await (abilityP ??= contentDoc("abilities").then((d) => { abilityP = null; return d.units || {}; }));
  return abilityLib;
}
async function loadLib() {
  const [r, st, abilities] = await Promise.all([loadRules(), loadStrats(), loadAbilities()]);
  return { rules: r, strats: st, abilities };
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
  const st = gs(), q = phase === "command" ? { event: "command_phase" } : phase === "end" ? { event: "end_of_turn" } : { phase, phaseOnly: true };
  const hits = E.SIDES.flatMap((side) => {
    const all = E.rulesForUnit(lib, [], { detachment: E.playerSetup(st, side).detachment || null, faction: E.sideFaction(st, side) }).filter((r) => ["army", "detachment", "stratagem"].includes(r.kind));
    const mine = side === active;
    return E.queryRules(all, { ...q, turn: mine ? "yours" : "opponents" }).filter((r) => (mine || r.turn === "opponents") && (phase !== "end" || E.endOfTurnRule(r))).map((r) => (mine ? r : { ...r, name: r.name + " (" + SIDE_SHORT[side] + ")" }));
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
/* ---------- saved armies: every imported list is kept as the player's army, to pick in later games ---------- */
const armyCols = "id,name,faction,points,updated_at";
const fetchArmies = () => cloudRequest("/rest/v1/tabletop_armies?select=" + armyCols + "&order=name.asc");
const armyLabel = (a) => a.name + (a.points ? " · " + a.points + " pts" : "") + (a.faction ? " · " + a.faction : "");
/** Saves a parsed list to the player's armies (the same text again keeps the army already saved). Returns the army, or null when it couldn't be saved. */
async function saveArmy(parsed) {
  if (!cloudSession) return null;
  const a = E.savedArmy(parsed);
  try { return (await cloudRequest("/rest/v1/rpc/tabletop_save_army", { method: "POST", body: { p_name: a.name, p_raw: a.raw, p_faction: a.faction, p_points: a.points } }))?.[0] || null; }
  catch (e) { console.warn("Army not saved to your armies", e.message); return null; }
}
/** Imports a parsed list on one side of the current game (plan from E.rosterPlan, possibly edited) and lays out the new units. Not saved yet. */
function importRoster(side, parsed, plan, create) {
  const done = act(E.rosterAction(side, parsed, plan, create)).applied[0];
  const created = done.created.map(unitById).filter(Boolean);
  for (const u of created) { if (typeof initModels === "function") initModels(u); if (typeof arrange === "function") arrange(u); } // lay the new models out on the board
  applySheets();
  return { linked: done.linked, created, skipped: done.skipped };
}
/** A saved army on one side of the current game, every unit added undeployed, as importing its text would. */
async function importSavedArmy(side, id) {
  const row = (await cloudRequest("/rest/v1/tabletop_armies?id=eq." + encodeURIComponent(id) + "&select=name,raw"))?.[0];
  if (!row) throw Error("That army is no longer saved.");
  const sh = await loadSheets();
  if (!sh) throw Error("Sign in to load datasheets before importing.");
  const parsed = E.parseArmyList(row.raw);
  return { name: row.name, ...importRoster(side, parsed, E.rosterPlan(gs(), side, parsed, sh), true) };
}

function openArmy(initialSide) {
  let side = initialSide || gs().turn?.active || "p1", text = "", parsed = null, plan = null, showRaw = false, busy = false, armies = null;
  let redraw = null;
  const loadArmies = () => cloudSession && fetchArmies().then((a) => { armies = a; redraw?.(); }, (e) => console.warn("Armies unavailable", e.message));
  loadArmies();
  const d = sheet("Army lists", (b, rebuild) => {
    redraw = rebuild;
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
      if (!E.musterOver(st)) b.append(el("h3", {}, "Re-import"));
    }
    // Once Muster is over the lists are fixed: they can be read, not replaced.
    if (E.musterOver(st)) { b.append(el("p", { class: "muted" }, roster ? "Fixed at Muster: this list can't be replaced in this game." : "No list was brought for " + SIDE_NAME[side] + ". Armies are fixed at Muster.")); return; }
    // Paste + preview
    const ta = el("textarea", { rows: 8, placeholder: "Paste the text export from the official army-builder app (Share → Copy as text)…", style: "width:100%;font-size:12px;background:#0d1a22;color:#eaf1f6;border:1px solid #5d7786;border-radius:6px" });
    ta.value = text; ta.oninput = () => { text = ta.value; };
    if (armies?.length && !parsed) {
      const pick = el("select", { title: "One of your saved armies: every list you import is saved" }, el("option", { value: "" }, "Your armies…"), armies.map((a) => el("option", { value: a.id }, armyLabel(a))));
      pick.onchange = async () => {
        if (!pick.value) return;
        try { const row = (await cloudRequest("/rest/v1/tabletop_armies?id=eq." + encodeURIComponent(pick.value) + "&select=raw"))?.[0]; text = row?.raw || ""; rebuild(); }
        catch (e) { toast("Couldn't load that army: " + e.message); }
      };
      b.append(el("div", { class: "btns" }, el("span", { class: "muted" }, "Load a saved army"), pick));
    }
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
    // A same-named rule is one rule and applies once; two that read differently on one unit mean the data needs fixing.
    if (moveRules.ready) for (const w of E.rosterRuleWarnings(plan, moveRules.lib, { detachment: parsed.detachments.join(", ") || null })) b.append(el("div", { class: "strat opponents" }, "⚠ " + w));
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
        const res = importRoster(side, parsed, plan, create);
        await commit("save", "Imported " + SIDE_NAME[side] + " list" + (parsed.name ? " “" + parsed.name + "”" : "") + ": " + res.linked + " linked, " + res.created.length + " added");
        const army = await saveArmy(parsed);
        toast(res.linked + " units linked" + (res.created.length ? ", " + res.created.length + " added (deploy them from Deploy)" : "") + (res.skipped.length ? ", " + res.skipped.length + " skipped" : "") + "."
          + (army ? (army.created ? " Saved to your armies as “" + army.name + "”." : " Already in your armies as “" + army.name + "”.") : cloudSession ? " Not saved to your armies (see console)." : ""));
        if (army?.created) loadArmies();
        parsed = plan = null; text = "";
        if (E.musterActive(gs())) { d.close(); render(); openMuster(); return; } // back to the table's Muster
        rebuild(); render();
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

/** The movement phase's Reserves button: the units of the side whose turn it is that can come onto the table, each
    with the buttons that place it (arrivalButtons): reserves walk on, drop in or arrive quickly; units in a transport
    disembark. Attached leaders come with their unit and aren't listed on their own. */
function openReserves() {
  sheet("Reserves & transports", (b, rebuild) => {
    const st = gs(), side = st.turn?.active;
    const lead = (u) => E.isLeading(st, u) && st.units.some((v) => v.id === u.attachedTo && v.side === u.side);
    const mine = units.filter((u) => u.side === side && !lead(u));
    const groups = [
      { label: WHERE.reserves, units: mine.filter((u) => u.locationState === "reserves") },
      { label: WHERE.embarked, units: mine.filter((u) => u.locationState === "embarked"), note: (u) => " · in " + (units.find((v) => v.id === u.transportId)?.name || "a transport") + (u.needsEmergencyDisembark ? " (transport destroyed!)" : "") },
    ].map((g) => ({ ...g, actions: arrivalButtons }));
    if (!groups.some((g) => g.units.length)) { b.append(el("p", { class: "muted" }, "No units in reserves or embarked.")); return; }
    b.append(...unitPicker(groups, rebuild), el("p", { class: "muted" }, "Pick how the unit arrives, then tap the board where it sets up. Attached leaders come with their unit."));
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

// A revision's turn, highest log number and setup, from the row's own columns (E.historyPoint).
const POINT_COLUMNS = "revision,action,turn,log_seq,setup";
/** The game as it stood when deployment ended: the table now if the battle hasn't begun, else the last saved revision
    before it began. */
async function deploymentEndState() {
  const now = cloudState();
  if (!now.turn?.started) return now;
  if (!online()) throw Error("Open a cloud game first: its saved history holds the deployment.");
  const gid = encodeURIComponent(cloudGameId);
  const rows = (await eventRows(gid, POINT_COLUMNS)).map(E.historyPoint);
  const eff = new Set(E.savedHistory(rows).effective);
  const last = rows.filter((r) => eff.has(r.revision) && !r.turn?.started).at(-1);
  if (!last) throw Error("This game has no saved point at the end of deployment.");
  return await savedHist().state(last.revision);
}

/* Roll back: a copy of the game as it was at some point, which then becomes the open game. The original is not
   changed (it stays in Games, with the copy listed under it). pick(points) chooses the revision; see E.revisionForEntry
   and E.revisionForTurn. */
async function rollBackCopy(pick, what) {
  if (!online()) return toast("Open a cloud game first.");
  if (replay) return toast("Close the replay first.");
  if (musterNoHistory()) return;
  try {
    const gid = encodeURIComponent(cloudGameId);
    const rows = (await eventRows(gid, POINT_COLUMNS)).map(E.historyPoint);
    const eff = new Set(E.savedHistory(rows).effective);
    const points = rows.filter((r) => eff.has(r.revision));
    const rev = pick(points);
    if (rev == null) return toast("That point isn't in the saved game: it hasn't happened yet, or it was never saved.", 6000);
    const at = points.find((p) => p.revision === rev);
    const name = E.branchName(window.cloudGameName || "Game", { turn: at.turn, setup: at.setup, rosters: gs().rosters });
    if (!confirm("Roll back to " + what + "?\n\nThis makes a copy, “" + name + "”, and switches to it. The current game stays as it is in Games.")) return;
    const state = await savedHist().state(rev);
    const id = await cloudRequest("/rest/v1/rpc/tabletop_branch", { method: "POST", body: { p_game: cloudGameId, p_revision: rev, p_name: name, p_state: state } });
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
  let logTab = "turn";
  sheet("Game log", (b, rebuild) => {
    const st = gs();
    const destroyed = units.filter((u) => u.locationState === "destroyed");
    if (logTab === "destroyed" && !destroyed.length) logTab = "turn";
    const tab = (key, label) => btn(label, () => { logTab = key; rebuild(); }, { cls: logTab === key ? "on" : "" });
    b.append(el("div", { class: "tabs" }, tab("turn", "Turn"), tab("log", "Log"), destroyed.length ? tab("destroyed", "Destroyed units") : null, tab("terrain", "Terrain")));
    if (logTab === "turn") {
    // Turn, army and phase: pick a moment of the game, then record things at it (VP scored at the end of the
    // opponent's turn, a forgotten effect), move the turn marker to it, or roll back to it as a copy.
    const t = st.turn, order = [t.first || E.SIDES[0], E.otherSide(t.first || E.SIDES[0])];
    turnPick ??= t.started ? { round: t.round, side: t.active, phase: t.phase } : { round: "deployment", side: order[0], phase: "command" };
    const dep = turnPick.round === "deployment", isNow = (r, x, p) => t.started && r === t.round && (x == null || x === t.active) && (p == null || p === t.phase);
    const pickBtn = (label, on, now, fn) => btn(label, () => { fn(); rebuild(); }, { cls: (on ? "on" : "") + (now ? " now" : ""), title: now ? "Now" : "" });
    const label = () => "R" + turnPick.round + " · " + SIDE_NAME[turnPick.side] + " · " + E.PHASE_LABEL[turnPick.phase];
    b.append(...[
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
          snap(); act({ type: "phase", round: turnPick.round, active: turnPick.side, to: turnPick.phase, started: true, reopen: true });
          commit("turn", "Turn set to " + label()); turnPick = null; rebuild();
        }, { title: "Moves the turn marker; units stay where they are" }),
        btn("Roll back to here (copy)", () => { const tp = { ...turnPick }; rollBackCopy((p) => E.revisionForTurn(p, tp.round === "deployment" ? "deployment" : { round: tp.round, active: tp.side, phase: tp.phase }), tp.round === "deployment" ? "the start of deployment" : "the start of " + label()); },
          { title: "A copy of the game as it was when this turn and phase began; this game is not changed" }),
        btn("First: " + SIDE_NAME[t.first], () => { if (refuseMove()) return; st.turn.first = E.otherSide(st.turn.first); commit("turn"); turnPick = null; rebuild(); }, { title: "Which army takes the first turn of each round" }))].filter(Boolean)); // DOM append would print a skipped row as "null"
    }
    if (logTab === "log") {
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
    }
    if (logTab === "destroyed") b.append(...destroyed.map((u) => el("div", { class: "btns" }, el("span", { style: "flex:1;color:" + SIDE_COLOR[u.side] }, u.name + " (R" + (u.destroyedRound ?? "?") + ")"), btn("Select", () => { selected = u.id; render(); }))));
    if (logTab === "terrain") b.append(el("p", { class: "muted", style: "margin:0 0 4px" }, "Obstacles for movement"), el("div", { class: "btns" },
      btn("Draw solid", () => startObstacle("solid")), btn("Draw low", () => startObstacle("low")),
      btn("Remove last", () => { act({ type: "terrain", remove: "last" }); commit("save", "Obstacle removed"); }), el("span", { class: "muted" }, (st.obstacles?.length || 0) + " defined")),
      el("p", { class: "muted" }, "Solid: no model may end on it; only INFANTRY, SWARM, BEASTS, MONSTER, MOBILE (and FLY) cross it. Low: no model may end on it. Line of sight: a sight line passing through a terrain area is blocked; lines into or out of one are fine (Sight in the shooting bar or Layers shades what the selected unit can't see)."));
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

let rtGame = null, rtClient = null, rtStale = false; // rtStale: reconnect (fresh sign-in) without starting the chat over
async function realtime() {
  if (!online() || (rtGame === cloudGameId && !rtStale)) return;
  rtStale = false;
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
/* Server polling follows the player (js/ui/idle.js): its normal pace while they use the tab, slower the longer they are
   idle, and none after 5 minutes without input. The live connection stays open, so the AI's moves and messages still
   arrive; input after a stop polls at once and reconnects it with a fresh sign-in, since its token may have expired. */
const poller = idlePoller();
for (const ev of ["pointerdown", "pointermove", "keydown", "wheel", "touchstart"]) window.addEventListener(ev, () => poller.active(), { capture: true, passive: true });
document.addEventListener("visibilitychange", () => { if (!document.hidden) poller.active(); });
window.addEventListener("focus", () => poller.active());
poller.onWake(() => { rtStale = true; });
poller.every(() => pollProposals(), 2500);
poller.every(async () => {
  dropProvisionalContent(); if (!online()) return;
  if (rtGame !== cloudGameId) { chat = []; lastChatId = 0; unread = 0; }
  await pullChat(); // goes through cloudRequest, which refreshes an expired sign-in before the live connection uses it
  realtime();
  if (!sheetsRaw) loadSheets().then(render);
  if (rtClient && cloudSession?.access_token) rtClient.realtime.setAuth(cloudSession.access_token);
}, 6000);

/* ---------- sign-in / map status ---------- */
const banner = el("div", { id: "hudBanner", style: "position:absolute;left:50%;bottom:52px;transform:translateX(-50%);z-index:3;background:#3b2a12f0;border:1px solid #d9a441;border-radius:8px;padding:6px 10px;font-size:13px;display:none;max-width:92%" });
$("boardArea").append(banner);
let bannerHidden = "";
function updateBanner() {
  let text = "", action = null;
  const rulesNotice = moveRules.notice();
  if (rulesNotice) { text = rulesNotice; action = moveRules.status === "failed" ? ["Retry", retryMoveRules] : null; }
  else if (!cloudSession) { text = "Not signed in — showing the offline sample board. Sign in to load your saved game and its map."; action = ["Sign in", () => { $("barMenu").click(); $("cloudEmail")?.scrollIntoView({ block: "center" }); $("cloudEmail")?.focus(); }]; }
  else if (cloudRevision === null) { text = "Signed in. Load a game to see its map."; action = ["Games", () => $("barGames").click()]; }
  else if (!activeCatalogMap && gameMapId) { text = "This game's map didn't load."; action = ["Retry", async () => { try { activeCatalogMap = await fetchCatalogMap(gameMapId); render(); } catch (e) { toast("Map load failed: " + e.message); } }]; }
  if (text && text === bannerHidden && !rulesNotice) text = "";
  banner.style.display = text ? "block" : "none";
  if (text) { const t = text; banner.replaceChildren(text, " ", action ? btn(action[0], action[1]) : "", " ", rulesNotice ? "" : btn("×", () => { bannerHidden = t; updateBanner(); })); }
  // The move readout sits above the banner while both show.
  const area = $("boardArea");
  area.classList.toggle("withBanner", !!text);
  if (text) area.style.setProperty("--banner-top", area.clientHeight - banner.offsetTop + "px");
}
setInterval(updateBanner, 1500);
ensureMoveRules(); // the offline board (or the game the saved sign-in opens) takes moves once the rules are in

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
  finally { window.autoOpenSettled = true; } // tried, whatever came of it: the warnings layer may switch by itself again
}, 700);

// After a drag, a single-model unit's centre follows its model (dragging it in model mode moves the model only).
canvas.addEventListener("pointerup", () => { const u = selUnit(); if (u && !drag && E.isOnTable(u) && u.models?.length === 1 && E.recentreUnit(u)) render(); });

listenForPicks();

/* ---------- replay ----------
   Steps through a game's effective history (E.savedHistory: undone revisions and their undos left out). The board
   shows each step's saved state; stepping forward slides the units that moved. A branch starts with its parent's
   history up to the branch point. Nothing here saves: while it is open, saves, snapshots, unit drags and cloud
   reloads are off, and Close puts the table back as it was. "Branch from here" writes a new game, never this one. */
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
  const start = await firstSavedState(gid); // the state before the first save, even when the steps stop at revision 0
  // A replay steps through the whole game, so every revision up to the last step is read in order: keyframes hold
  // whole states, the rows between them their changes (E.rebuildStates); only the steps shown are kept as states.
  const got = [], last = eff.at(-1) ?? 0, first = Number(all[0]?.revision ?? 1);
  for (let k = first; k <= last; k += 100) {
    got.push(...await historyRows(gid, k, Math.min(last, k + 99), "revision,action,created_at,keyframe,change,next_state"));
    onProgress?.(Math.min(last, k + 99) - first + 1, last - first + 1);
  }
  const states = new Map(E.rebuildStates(got, start, eff).map((x) => [x.revision, x.state])), meta = new Map(got.map((r) => [Number(r.revision), r]));
  const steps = eff.map((r) => ({ game, revision: r, action: meta.get(r)?.action, at: meta.get(r)?.created_at, state: states.get(r) })).filter((x) => x.state);
  // A game whose history starts after Muster has no state before its first save: that save is the start, shown once.
  if (steps.length && Number(steps[0].revision) === first && !(await reader.hasStart(gid))) return steps;
  return [{ game, revision: 0, action: "start", state: start }, ...steps];
}

// opts.start: "start" (the whole game), "lastTurn" (the previous player turn) or a bookmark label ("R2 Grunts",
// "Armies entered"); opts.play starts playing from there.
async function openReplay(game, opts = {}) {
  if (replay) return;
  if (!online() || game?.id !== cloudGameId) return toast("Open the game first.");
  if (placement) return toast("Finish placing the unit first.");
  if (musterNoHistory()) return;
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
        const id = await cloudRequest("/rest/v1/rpc/tabletop_branch", { method: "POST", body: { p_game: step.game.id, p_revision: step.revision, p_name: nm.value.trim(), p_state: JSON.parse(JSON.stringify(step.state)) } });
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
    const cpSaid = applyCommandCp();
    await commit("turn", "Battle begins · " + SIDE_NAME[first] + " takes the first turn" + (rolloff?.p1 ? " (" + E.SIDES.map((x) => SIDE_SHORT[x] + " " + rolloff[x]).join(" vs ") + ")" : "") + (cpSaid ? " · " + cpSaid : ""));
    phaseRules("command", first);
  }
}
function openDeployment() {
  if (E.musterActive(gs())) return openMuster(); // deployment begins once Muster is done
  let roll = null;
  const d = sheet("Deployment", (b, rb) => {
    const st = gs(), dep = E.deploymentStatus(st), setup = (st.setup ??= {});
    // Army names
    const names = E.SIDES.map((x) => {
      const i = el("input", { type: "text", value: setup.names?.[x] || "", placeholder: E.sideName({ ...st, setup: { ...setup, names: {} } }, x), style: "flex:1;min-width:120px" });
      if (E.musterOver(st)) { i.disabled = true; i.title = "Fixed at Muster"; }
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
function openGames() {
  let games = null, user = null, msg = "", hist = null, renaming = null, busy = false, armies = [], renamingArmy = null;
  const run = async (fn, done) => { if (busy) return; busy = true; msg = "Working…"; rebuild(); try { msg = (await fn()) || ""; } catch (e) { msg = "⚠ " + e.message; } busy = false; if (done) done(); else rebuild(); };
  const refresh = async () => { user = cloudSession ? await cloudRequest("/auth/v1/user") : null; games = user ? await cloudRequest("/rest/v1/tabletop_games?select=id,name,revision,updated_at,parent_game_id,parent_revision&order=updated_at.desc&limit=100") : []; if (user) { await loadMaps().catch((e) => console.warn("Maps unavailable", e.message)); armies = await fetchArmies().catch((e) => { console.warn("Armies unavailable", e.message); return []; }); } };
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
          btn("Save now", () => run(async () => { const saved = await commit("save", "Saved"); games = null; return saved ? "Saved (revision " + cloudRevision + ")." : moveRules.notice() ? "Not saved yet: " + moveRules.notice() + " It saves once the rules are in." : "Not saved."; }), { cls: "primary" }),
          btn("Copy link", () => run(async () => { const u = new URL(location.href); u.search = "?game=" + cur.id; u.hash = ""; await navigator.clipboard.writeText(u.toString()); return "Link copied. It only opens for your account."; })),
          btn("Replay", () => { d.close(); openReplay(cur); }, { title: "Step through this game's history; branch from any point" }),
          btn(hist ? "Hide history" : "History", () => hist ? (hist = null, rebuild()) : run(async () => { hist = await cloudRequest("/rest/v1/tabletop_events?game_id=eq." + encodeURIComponent(cur.id) + "&select=revision,action,created_at&order=revision.desc&limit=20"); }))),
        hist ? el("div", { class: "muted", style: "max-height:140px;overflow:auto;margin-top:4px" }, hist.map((h) => el("div", {}, "r" + h.revision + " · " + h.action + " · " + ago(h.created_at)))) : null,
        // The map is settled in Muster and fixed after it; only a game without Muster that hasn't begun deploying changes it here.
        mapLock(gs()) ? null : el("div", { class: "btns", style: "margin-top:6px" }, el("span", { class: "muted" }, "Layout"), lay, btn("Change", () => lay.value !== curMap() && run(async () => {
          if (!confirm("Change the battlefield layout? Unit positions stay where they are.")) return "";
          act({ type: "layout", map_id: lay.value || null }); activeCatalogMap = await fetchCatalogMap(lay.value); render(); await commit("save", "Layout: " + mapLabel(activeCatalogMap?.map)); return "Layout changed and saved.";
        })))));
    } else if (user) box.append(el("section", {}, el("h3", {}, "This game"), el("p", { class: "muted" }, cloudGameId ? "The selected game isn't in your list." : "Not saved to the cloud yet. Create a game below to save this table, or open one of your games.")));
    // New game
    if (user) {
      const today = new Date().toLocaleDateString(undefined, { month: "short", day: "numeric" });
      const name = el("input", { type: "text", value: SIDE_NAME.p1 + " vs " + SIDE_NAME.p2 + " · " + today });
      // The map: from the army lists (rolled or picked in Muster), or preset now as a plain board or a catalogue map.
      const lay = mapPick(null); lay.prepend(el("option", { value: "lists", selected: true }, "From the army lists")); lay.value = "lists";
      const empty = el("input", { type: "radio", name: "ng", checked: true }), copy = el("input", { type: "radio", name: "ng" });
      const again = el("input", { type: "radio", name: "ng" }), deployed = el("input", { type: "radio", name: "ng" });
      // A copy of the deployment or of the table keeps the copied game's map (and its Muster record): no layout to choose.
      const syncLayout = () => { const kept = deployed.checked || copy.checked; lay.disabled = kept; lay.title = kept ? "The map comes from the copied game" : ""; };
      // A game still in Muster has no deployment to copy (and no map fixed yet).
      if (E.musterActive(gs())) { deployed.disabled = true; deployed.title = "Finish Muster in this game first: it has no deployment yet"; }
      for (const r of [empty, again, deployed, copy]) r.onchange = syncLayout;
      box.append(el("section", {}, el("h3", {}, "New game"),
        el("div", { class: "btns" }, name), el("div", { class: "btns", style: "margin-top:6px" }, el("span", { class: "muted" }, "Layout"), lay),
        el("label", { class: "opt" }, empty, "New armies: muster at the table"),
        el("label", { class: "opt" }, again, "Same armies, from the start: muster again, then deploy (turns, score and log reset)"),
        el("label", { class: "opt" }, deployed, "Same armies and deployment, from the roll for the first turn (turns, score and log reset)"),
        el("label", { class: "opt" }, copy, "Copy the units on this table (positions, wounds and turn)"),
        el("div", { class: "btns" }, btn("Create game", () => run(async () => {
          const nmv = name.value.trim(); if (!nmv) throw Error("Give the game a name.");
          let state;
          if (empty.checked) state = E.applyMapChoice({ version: E.STATE_VERSION, board: { width: 44, height: 60 }, units: [] }, lay.value);
          else if (again.checked) state = E.applyMapChoice(E.newGameState(cloudState(), { keep: "armies" }), lay.value);
          else state = copy.checked ? cloudState() : E.newGameState(await deploymentEndState(), { keep: "deployment" }); // the copied game's map, whatever Layout says
          const rows = await cloudRequest("/rest/v1/tabletop_games", { method: "POST", body: { owner_id: user.id, name: nmv, state } });
          if (!rows?.[0]?.id) throw Error("No game returned.");
          cloudRevision = null; // the new game already holds this table; nothing to lose
          await loadGame(rows[0].id);
          games = null;
          if (E.musterActive(gs())) { d.close(); openMuster(); return; }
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
      // Saved armies: every imported list, to pick when setting up a game.
      const al = el("section", {}, el("h3", {}, "Your armies (" + armies.length + ")"));
      if (!armies.length) al.append(el("p", { class: "muted" }, "None yet: every army list you import is saved here."));
      for (const a of armies) {
        let nameEl = el("b", {}, a.name);
        if (renamingArmy === a.id) {
          nameEl = el("input", { type: "text", value: a.name });
          nameEl.onkeydown = (e) => { if (e.key === "Enter") nameEl.blur(); if (e.key === "Escape") { renamingArmy = null; rebuild(); } };
          nameEl.onchange = () => run(async () => {
            const nm = nameEl.value.trim(); if (!nm) throw Error("Give the army a name.");
            await cloudRequest("/rest/v1/tabletop_armies?id=eq." + encodeURIComponent(a.id), { method: "PATCH", body: { name: nm.slice(0, 120), updated_at: new Date().toISOString() } });
            a.name = nm.slice(0, 120); renamingArmy = null; armies.sort((x, y) => x.name.localeCompare(y.name)); return "Renamed.";
          });
          setTimeout(() => nameEl.focus(), 0);
        }
        al.append(el("div", { class: "row" },
          el("div", { class: "nm" }, nameEl, el("span", { class: "muted" }, [a.points && a.points + " pts", a.faction, "saved " + ago(a.updated_at)].filter(Boolean).join(" · "))),
          btn("✎", () => { renamingArmy = a.id; rebuild(); }, { title: "Rename" }),
          btn("🗑", () => run(async () => {
            if (!confirm("Delete the army “" + a.name + "”? Games already using it keep their units.")) return "";
            await cloudRequest("/rest/v1/tabletop_armies?id=eq." + encodeURIComponent(a.id), { method: "DELETE" });
            armies = armies.filter((x) => x !== a); return "Deleted “" + a.name + "”.";
          }), { title: "Delete" })));
      }
      box.append(al);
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
      await cloudLoadState(obj); await ensureMoveRules(); closeStart(); return "Loaded " + file.files[0].name + ". Create a game or Save to keep it in the cloud.";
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
   (bottom bar; Advance and Charge roll their own), and the unit/model mode switch (unit menu). With a game open,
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
/** Disembark from a transport (the unit menu): one unit aboard is placed straight away; several open the unit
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
/* Unit menu (double tap): a unit on the table goes into a transport or back into reserves, with every member of its unit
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
