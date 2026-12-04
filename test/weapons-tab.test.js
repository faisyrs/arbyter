// The attack card's Weapons tab: targeting opens it, and each attack fired from it returns to it.
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { appSource } from "./app-source.js";

test("targeting opens the card on the Weapons tab, and an attack returns to it", () => {
  const src = appSource();
  assert.match(src, /function weaponsTab\(/);
  assert.match(src, /E\.fireQuery\(/);
  assert.match(src, /E\.weaponLabels\(/);
  assert.match(src, /E\.unplaceDestroyed\(/);
  assert.match(src, /function finishTargeting\([\s\S]{0,400}openWeapons\(/);
  assert.match(src, /attackBack = \(A, tab\) => [\s\S]{0,120}A\.from/);
  assert.match(src, /A\.from = W/);
});

test("a weapon's rolled number of attacks is kept until its attack is applied, and the roll is logged", () => {
  const src = readFileSync(new URL("../js/card/weapons.js", import.meta.url), "utf8");
  const fire = src.slice(src.indexOf("function fire("), src.indexOf("\n}\n", src.indexOf("function fire(")));
  assert.match(fire, /W\.pending\.get\(/, "firing again reopens the pending attack");
  assert.match(fire, /W\.rolled\[l\.id\]/, "a label's kept roll is reused");
  assert.match(readFileSync(new URL("../js/card/card.js", import.meta.url), "utf8"), /attackDice: A\.atkRoll/, "the attack dice are logged with the attack");
  const drop = src.slice(src.indexOf("function drop("));
  assert.doesNotMatch(drop, /delete W\.rolled/, "moving a label keeps its roll");
  assert.match(src, /E\.weaponLabels\(\{[^}]*membersOf/, "reach counts every member of the target unit");
  assert.match(src, /E\.unplaceDestroyed\([\s\S]{0,120}membersOn\(/, "a target is gone only when none of its members has a living model");
});

// Browser-only code: checked through appSource() and the module text.
test("a datasheet correction reaches the next attack fired from the Weapons tab", () => {
  const src = readFileSync(new URL("../js/card/weapons.js", import.meta.url), "utf8");
  const back = src.slice(src.indexOf("export function backToWeapons("), src.indexOf("export function weaponsTab("));
  assert.match(back, /W\.profiles = new Map\(\)/, "the weapon profiles are read again after an attack");
  const fire = src.slice(src.indexOf("function fire("), src.indexOf("\n}\n", src.indexOf("function fire(")));
  assert.match(fire, /refreshAttack\(P\)/, "a reopened pending attack is refreshed");
});

test("a long press works on a phone, only from the primary button, and a correction shows at once", () => {
  const dom = readFileSync(new URL("../js/ui/dom.js", import.meta.url), "utf8");
  const hold = dom.slice(dom.indexOf("export function holdable("));
  assert.match(hold, /userSelect: "none"/);
  assert.match(hold, /webkitTouchCallout: "none"/);
  assert.match(dom, /\.holdable\{touch-action:manipulation\}/); assert.match(hold, /classList\.add\("holdable"\)/);
  assert.match(hold, /if \(e\.button\) return/);
  assert.match(hold, /"contextmenu", \(e\) => e\.preventDefault\(\)/);
  const pop = readFileSync(new URL("../js/card/popups.js", import.meta.url), "utf8");
  assert.match(pop, /snap\(\); act\(\{ type: "datasheet_fix"[^\n]*value: v/, "a correction is its own undo step");
  assert.match(pop, /opts\.fresh\(\)/, "the weapon popup is shown again with the corrected values");
});

test("MCP.md says a game's corrections reach everyone", () => {
  const md = readFileSync(new URL("../MCP.md", import.meta.url), "utf8");
  assert.match(md, /state\.datasheetFixes/);
});

test("a long-press target leaves touch-action to the stylesheet, so a die's own touch-action:none (dragging) still wins", async () => {
  const dom = (await import("node:fs")).readFileSync(new URL("../js/ui/dom.js", import.meta.url), "utf8");
  assert.doesNotMatch(dom, /touchAction:/);
  assert.match(dom, /classList\.add\("holdable"\)/);
  assert.match(dom, /\.holdable\{[^}]*touch-action:manipulation/);
});

test("weapons start grouped; a long press splits a group or regroups a single weapon; target areas fill the space", () => {
  const src = readFileSync(new URL("../js/card/weapons.js", import.meta.url), "utf8");
  assert.match(src, /E\.labelGroups\(sorted, \{[^}]*split: W\.split/, "labels are drawn as groups");
  const drag = src.slice(src.indexOf("function dragLabel("), src.indexOf("function toggleSplit("));
  assert.match(drag, /moving = g\.labels/, "dragging a group moves all of it");
  assert.match(drag, /setTimeout\(\(\) => \{ end\(\);[^}]*toggleSplit\(W, g\)/, "a long press splits or regroups");
  const tog = src.slice(src.indexOf("function toggleSplit("), src.indexOf("function drop("));
  assert.match(tog, /W\.split\.add/); assert.match(tog, /W\.split\.delete/);
  assert.match(src, /\.wa\.tgt\{flex:1 0 auto/, "target areas grow into the free space");
});

test("a group dropped partly out of reach names each reason once in its warning", () => {
  const src = readFileSync(new URL("../js/card/weapons.js", import.meta.url), "utf8");
  const drop = src.slice(src.indexOf("function drop("));
  assert.match(drop, /bad\.length > 1 \? bad\.map\(\(r\) => r\.replace\(/);
});

test("choosing models shows each model's wounds and marks damaged ones", () => {
  const src = readFileSync(new URL("../js/card/pickers.js", import.meta.url), "utf8");
  const bar = src.slice(src.indexOf("export function pickBar("));
  const model = bar.slice(bar.indexOf("if (picking.modelPick)"), bar.indexOf("if (picking.orderPick)"));
  const order = bar.slice(bar.indexOf("if (picking.orderPick)"), bar.indexOf("if (picking.alloc)"));
  for (const part of [model, order]) { assert.match(part, /woundsText\(v, m\)/); assert.match(part, /hurtCls\(v, m\)/); }
  assert.match(src, /#pickBar \.list button\.hurt\{/);
});

test("the Weapons tab is two tabs: Targets to place weapons and Shoot (or Fight) to fire them with one tap", () => {
  const src = readFileSync(new URL("../js/card/weapons.js", import.meta.url), "utf8");
  const tab = src.slice(src.indexOf("export function weaponsTab("), src.indexOf("function dragLabel("));
  assert.match(tab, /"Targets"/);
  assert.doesNotMatch(src, /Move weapons|W\.shooting|Which weapon\?/);
  assert.doesNotMatch(tab, /btn\(verb, \(\) => \{ W\.pick/);
  assert.match(tab, /E\.labelGroups\([^)]*split: new Set\(\)/, "the Shoot tab combines a weapon's labels on a target");
  assert.match(tab, /fire\(W, t, /);
  assert.match(tab, /verb \+ " ▸"/);
  assert.match(tab, /"Done ✓"/);
  assert.match(tab, /"Retarget"[\s\S]{0,40}|enterTargeting\(/);
  assert.match(src, /enterTargeting\(W\.attacker\)/);
  const fire = src.slice(src.indexOf("function fire("), src.indexOf("\n}\n", src.indexOf("function fire(")));
  assert.match(fire, /openAttackCard\(/, "a tap opens the attack");
  assert.match(src, /function combine\([\s\S]*\.animate\([\s\S]*prefers-reduced-motion|function combine\([\s\S]*prefers-reduced-motion[\s\S]*\.animate\(/);
  const card = readFileSync(new URL("../js/card/card.js", import.meta.url), "utf8");
  assert.match(card, /attackBack\(A, "targets"\)/);
  assert.match(card, /attackBack\(A, "attack"\)/);
  assert.match(src, /export function backToWeapons\(A, tab = "attack"\)/);
});

test("the number of attacks has its own step before Hit, where the attack dice are rolled", () => {
  const card = readFileSync(new URL("../js/card/card.js", import.meta.url), "utf8");
  assert.match(card, /attacks: "Attacks"/, "the strip names the step");
  assert.match(card, /\["attacks", \.\.\.S\.order\]/, "it comes before the engine's steps");
  assert.match(card, /step: "attacks"/, "a new attack opens on it");
  assert.match(card, /plusOthers\(A, key, draw\)/);
  assert.match(card, /key === "attacks" \|\| key === "hit" \|\| key === "wound" \|\| key === "damage" \? plusOthers/);
  assert.match(card, /" attacks ▸"/);
  assert.doesNotMatch(card, /"Roll attacks \(" \+ A\.setup\.attacksExpr/, "the Hit tab no longer rolls them");
  const src = readFileSync(new URL("../js/card/weapons.js", import.meta.url), "utf8");
  const fire = src.slice(src.indexOf("function fire("), src.indexOf("\n}\n", src.indexOf("function fire(")));
  assert.doesNotMatch(fire, /E\.rollExpr\(/, "firing no longer rolls the attacks");
  assert.match(src.slice(src.indexOf("export function backToWeapons(")), /W\.rolled\[id\] = \{ total: A\.atkTotals\[i\]/, "the roll the card left is kept per weapon label");
});

test("an added extra-attacks row says what it does", () => {
  const card = readFileSync(new URL("../js/card/card.js", import.meta.url), "utf8");
  assert.match(card, /if \(e\.extraAttacks\) out\.push\(/);
});

test("a unit that has shot reopens its card, and a fired weapon reopens its attack read-only", () => {
  const src = readFileSync(new URL("../js/card/weapons.js", import.meta.url), "utf8");
  assert.match(src, /const kept = new Map\(\)/);
  assert.doesNotMatch(src, /let current/);
  const reopen = src.slice(src.indexOf("export function reopenWeapons("), src.indexOf("\n}\n", src.indexOf("export function reopenWeapons(")));
  assert.match(reopen, /if \(!W \|\| !W\.done\.size\) return null/, "nothing fired: no card to reopen");
  assert.match(reopen, /W\.tab = "attack"/);
  const back = src.slice(src.indexOf("export function backToWeapons("), src.indexOf("export function weaponsTab("));
  assert.match(back, /W\.appliedBy\.set\(/);
  assert.match(src, /const done = W\.appliedBy\.get\([\s\S]{0,160}openAttackCard\(done\)/);
  const hud = readFileSync(new URL("../js/hud.js", import.meta.url), "utf8");
  assert.match(hud, /targeting\.fired[\s\S]{0,200}reopenWeapons\(/, "a unit that has fired reopens its card from a tap on one of its targets");
  const card = readFileSync(new URL("../js/card/card.js", import.meta.url), "utf8");
  assert.match(card, /box\.classList\.toggle\("ro", !!A\.applied\)/);
  assert.match(card, /"Applied: use Undo to change it\."/);
  assert.match(card, /#attackCard\.ro \.ac-body \.die,/, "dice and switches of an applied attack do nothing; the lists still scroll");
  assert.match(card, /disabled: !A\.applied && firstOpen >= 0 && i > firstOpen/, "every step of an applied attack can be viewed");
});

test("an applied attack shows the results it was applied with, not ones worked out again from the table", () => {
  const card = readFileSync(new URL("../js/card/card.js", import.meta.url), "utf8");
  assert.match(card, /const c = A\.applied && A\.shown \? A\.shown : attackCalc\(A\)/);
  for (const fn of ["export function allocateAttack(", "export function applyHits(", "export function applyAllocation("]) {
    const body = card.slice(card.indexOf(fn), card.indexOf("\n}\n", card.indexOf(fn)));
    assert.match(body, /A\.shown = c;/, fn);
  }
});

test("a weapon can be put on any target: one the rules don't allow turns orange, with a toast saying why", () => {
  const src = readFileSync(new URL("../js/card/weapons.js", import.meta.url), "utf8");
  const drop = src.slice(src.indexOf("function drop("));
  assert.doesNotMatch(drop, /refused\.push/);
  assert.match(drop, /W\.placed\[l\.id\] = t\.id/);
  assert.match(drop, /"invalid target: "/i);
  assert.match(src, /#attackCard \.wl\.warn\{/);
  assert.match(src, /E\.labelWarnings\(/);
  const kinds = src.slice(src.indexOf("function kindsOn("), src.indexOf("\n}\n", src.indexOf("function kindsOn(")));
  assert.doesNotMatch(kinds, /reach\[t\.id\]\?\.ok/, "a warned weapon still fires");
});

test("the Targets and Shoot tabs show the same strip as the card", () => {
  const src = readFileSync(new URL("../js/card/weapons.js", import.meta.url), "utf8");
  assert.match(src, /\["Attacks", "Hit", "Wound", "Save", "Damage"\]/);
});

test("final review fixes: partial attack rolls, pending attacks, read-only cards and the game's undo", () => {
  const src = readFileSync(new URL("../js/card/weapons.js", import.meta.url), "utf8");
  const card = readFileSync(new URL("../js/card/card.js", import.meta.url), "utf8");
  const fire = src.slice(src.indexOf("function fire("), src.indexOf("\n}\n", src.indexOf("function fire(")));
  assert.match(fire, /A\.atkDice = kind\.labels\.map\(\(l\) => W\.rolled\[l\.id\]\?\.dice \|\| null\)/, "labels that kept a roll keep it when others join");
  assert.match(card, /rolledA: A\.atkTotals\?\.every\(\(t\) => t != null\) \? A\.atkTotals : undefined/);
  const back = src.slice(src.indexOf("export function backToWeapons("), src.indexOf("export function weaponsTab("));
  assert.match(back, /if \(W\.pending\.get\(A\.pendingKey\) === A\) W\.pending\.delete\(A\.pendingKey\)/, "viewing an applied attack leaves a pending one alone");
  assert.doesNotMatch(card, /\.ac-body\{pointer-events:none/, "a read-only card still scrolls");
  assert.match(card, /if \(A\.applied\) for \(const n of bodyEl\.querySelectorAll\("button, select, input"\)\) n\.disabled = true/);
  for (const fn of ["export function allocateAttack(", "export function applyHits("]) assert.match(card.slice(card.indexOf(fn), card.indexOf(fn) + 200), /if \(A\.applied\) return/, fn);
  assert.match(card, /A\.logSeq = gs\(\)\.logSeq/, "an applied attack remembers where the game log stood");
  assert.match(src, /function forgetUndone\(W\)/);
  assert.match(card, /alloc: \{ order: null, auto: true, precision: null \}/, "a new attack starts with its allocation choice");
  assert.match(card, /rebaseUndo\(A, \["damage", "ignoreOn", "attacks"\]\)/);
});

test("on the Targets and Shoot tabs the unit's name and each target's name open their datasheets", () => {
  const src = readFileSync(new URL("../js/card/weapons.js", import.meta.url), "utf8");
  assert.match(src, /onclick: \(\) => openSheet\(W\.attacker, sheetFor\(W\.attacker\)\)/);
  assert.match(src, /onclick: \(\) => openSheet\(t, sheetFor\(t\)\)/);
});

test("while choosing who takes an attack's damage, models already slain are grey and can't be picked", () => {
  const src = readFileSync(new URL("../js/card/pickers.js", import.meta.url), "utf8");
  assert.match(src, /export const choosingDamage = \(\) =>/);
  const draw = src.slice(src.indexOf("function drawPickOf("));
  assert.match(draw, /if \(m\.slain && choosingDamage\(\)\)/, "a slain model gets a grey number and no order mark");
  const hud = readFileSync(new URL("../js/hud.js", import.meta.url), "utf8");
  const slain = hud.slice(hud.indexOf("function drawSlain("));
  assert.match(slain, /choosingDamage\(\) \? "#8a8a8a" : "#ff4d4d"/, "earlier casualties' crosses turn grey");
});

test("shooting uses single taps through tapTarget", () => {
  const src = appSource(), html = readFileSync(new URL("../index.html", import.meta.url), "utf8");
  assert.match(src, /from "\.\/ui\/targeting\.js"/);
  assert.match(src, /tapTarget\(/);
  assert.doesNotMatch(src, /lastTap/, "no double-tap");
  assert.doesNotMatch(src, /targeting\.multi/, "no hold-to-pick-several");
  assert.match(src, /isn't visible to/);
  assert.match(src, /out of range of/);
  assert.match(src, /function liveTargets\(/);
  assert.match(html, /data-act="shoot"/);
});

test("targeting presses leave room for casualty picking, the ruler, panning and pinching", () => {
  const hud = readFileSync(new URL("../js/hud.js", import.meta.url), "utf8");
  assert.match(hud, /import \{[^}]*\bpicking\b[^}]*\} from "\.\/card\/pickers\.js"/, "hud knows when models are being picked");
  assert.match(hud, /if \(!e\.isPrimary \|\| !inBattle\(\) \|\| picking \|\| mode === "measure"\) return;/);
  assert.match(hud, /view\.ox \+= /, "a press that moves pans the board");
  assert.match(hud, /dispatchEvent\(new PointerEvent\("pointerdown"/, "a second finger hands the first back to the page for a pinch");
  assert.match(hud, /r\.action === "reopen"/);
});

test("setting the turn marker reopens a finished game (the turn button shows the phase, not Game over)", () => {
  const hud = readFileSync(new URL("../js/hud.js", import.meta.url), "utf8");
  assert.match(hud, /btn\("Set the turn to this", \(\) => \{\s*snap\(\); act\(\{ type: "phase", round: turnPick\.round, active: turnPick\.side, to: turnPick\.phase, started: true, reopen: true \}\)/);
});

test("drags follow the phase; Move… starts any other move", () => {
  const src = appSource(), html = readFileSync(new URL("../index.html", import.meta.url), "utf8");
  assert.match(html, /window\.canDrag\?\.\(u\)===false/);
  assert.match(html, /data-act="move"/);
  assert.match(html, /u\.visitSpent\|\|0/);
  assert.doesNotMatch(html, /u\.move\+u\.bonus-u\.spent/, "every readout goes through the allowance helper");
  assert.match(src, /window\.canDrag = \(u\) => E\.canDragUnit\(gs\(\), u\)/);
  assert.match(src, /type: "move_start"/);
});

test("swipe, wheel and keys change phase; going back is a visit", () => {
  const src = appSource();
  assert.match(src, /visit: true/);
  assert.match(src, /"Correcting " \+/);
  assert.match(src, /"Return to " \+/);
  assert.match(src, /turnBtn\.addEventListener\("wheel"/);
  assert.match(src, /e\.key === "\]"/);
  assert.doesNotMatch(src, /confirm\("Go back to/);
  assert.doesNotMatch(src, /phaseBack/, "going back is never an undo");
});

test("wheel and a second finger rotate during a drag", () => {
  const html = readFileSync(new URL("../index.html", import.meta.url), "utf8");
  assert.match(html, /function rotateDuringDrag\(/);
  assert.match(html, /e\.shiftKey\?1:15/);
  assert.match(html, /drag\.twist=/);
  assert.match(html, /drag\.rotated/);
});

test("holding Shift during a drag turns what is dragged to follow the pointer; letting go moves it again", () => {
  const html = readFileSync(new URL("../index.html", import.meta.url), "utf8");
  assert.match(html, /function dragPivot\(/);
  assert.match(html, /e\.shiftKey&&drag\.type==='move'/);
  assert.match(html, /drag\.spin=/);
  assert.match(html, /if\(drag\.spin\)\{delete drag\.spin;rebaseDrag\(p\)\}/);
});

test("a pan from a gated unit and a wheel turn never trip the hold menu; phase steps don't stack", () => {
  const src = appSource(), html = readFileSync(new URL("../index.html", import.meta.url), "utf8");
  assert.match(html, /if\(drag\.type==='pan'\)\{if\(longStart&&Math\.hypot/, "moving past the threshold while panning cancels the hold");
  assert.match(html, /function rotateDuringDrag\(deg,quiet\)\{clearTimeout\(longTimer\);longStart=null;/);
  assert.match(src, /let phaseBusy = false/);
  assert.match(src, /if \(e\.repeat\) return;/);
  assert.match(src, /turnWheelQuiet/);
});

test("New game can start over with the same armies, or the same deployment; names change any time", () => {
  const src = appSource();
  assert.match(src, /E\.newGameState\(cloudState\(\), \{ keep: "armies" \}\)/);
  assert.match(src, /E\.newGameState\(await deploymentEndState\(\), \{ keep: "deployment" \}\)/);
  assert.match(src, /async function deploymentEndState\(/);
  assert.match(src, /function renameSide\(/);
});

test("the Game log's sections are tabs, opening on Turn", () => {
  const src = appSource();
  const log = src.slice(src.indexOf("function openLog()"), src.indexOf("/* ---------- obstacle drawing"));
  assert.match(log, /let logTab = "turn"/);
  for (const name of ["Turn", "Log", "Destroyed units", "Terrain"]) assert.ok(log.includes('"' + name + '"'), name + " tab");
  assert.match(log, /class: "tabs"/);
  for (const tab of ["turn", "log", "destroyed", "terrain"]) assert.match(log, new RegExp('logTab === "' + tab + '"'));
});

test("a right-click on the board opens the unit menu, never the browser's menu", () => {
  const src = appSource(), html = readFileSync(new URL("../index.html", import.meta.url), "utf8");
  assert.match(html, /canvas\.addEventListener\('contextmenu',e=>e\.preventDefault\(\)\)/);
  assert.match(html, /canvas\.addEventListener\('pointerdown',e=>\{\nif\(e\.button===2\)\{/);
  assert.match(src, /canvas\.addEventListener\("pointerdown", \(e\) => \{\n  if \(handingBack \|\| e\.button === 2\) return;/);
});

test("Caps Lock switches Unit and Model mode; the mode shows on the models", () => {
  const html = readFileSync(new URL("../index.html", import.meta.url), "utf8");
  assert.match(html, /e\.key!=='CapsLock'/);
  assert.match(html, /function modelAt\(/);
  assert.match(html, /hover=modelAt\(/);          // the mouse over a model marks it (Model mode) or its unit (Unit mode)
  const src = appSource();
  assert.match(src, /window\.modelAt = function/);
  assert.match(src, /modelMode \? hover\.mi : -2/);
  assert.match(src, /touchUI && !modelMode && u\.models\.length > 1/); // touch: in Unit mode, units of 2+ models get a unit outline
});

test("Back to start is in the hold menu and on Backspace", () => {
  const html = readFileSync(new URL("../index.html", import.meta.url), "utf8"), src = appSource();
  assert.match(html, /data-act="reset"/);
  assert.match(html, /act==='reset'/);
  assert.match(src, /e\.key !== "Backspace"\) return;[\s\S]{0,600}window\.resetToStart\(/);
  assert.match(src, /window\.resetToStart = /);
  assert.match(src, /if \(modelMode && !h\) return;/); // Model mode acts on the hovered model only
});

test("a drag records its path and is tidied on release", () => {
  const html = readFileSync(new URL("../index.html", import.meta.url), "utf8");
  const move = html.slice(html.indexOf("canvas.addEventListener('pointermove'"), html.indexOf("canvas.addEventListener('pointerup'"));
  assert.match(move, /drag\.raw/, "each move frame records the dragged models' points");
  const up = html.slice(html.indexOf("canvas.addEventListener('pointerup'"), html.indexOf("canvas.addEventListener('pointercancel'"));
  assert.match(up, /finishRoute[\s\S]*recordGesture/, "the route is tidied before the move is recorded");
  const turn = html.slice(html.indexOf("function rotateDuringDrag("), html.indexOf("function rotateUnit("));
  assert.match(turn, /recordRaw\(\)/, "a turn during a drag adds points too");
  assert.match(html, /window\.drawRoutes\?\.\(ctx\)[\s\S]{0,200}drawMarker\(u,/, "routes are drawn under the markers");
});

test("the move readout shows cost, issues, Tidy route and the type chip", () => {
  const src = appSource();
  assert.match(src, /moveReadout/);
  assert.match(src, /Tidy route/);
  assert.match(src, /E\.moveCheck\(/);
  assert.match(src, /type: "move_type"/);
  assert.match(src, /window\.finishRoute = /);
  assert.match(src, /window\.drawRoutes = /);
  assert.match(src, /E\.extendRoutes\(/);
  assert.match(src, /E\.tidyRoutes\(/);
  assert.doesNotMatch(src, /E\.terrainMoveIssues\(terrain\(\)/, "the unit card shows the move check's issues");
});

test("a flagged model's red ring is drawn over the models; the info chip and status line count the route", () => {
  const html = readFileSync(new URL("../index.html", import.meta.url), "utf8"), src = appSource();
  assert.match(html, /drawMarker\(u,[^;]*\)\);window\.drawRouteRings\?\.\(ctx\)/, "rings after the markers");
  assert.match(src, /window\.drawRouteRings = /);
  const up = html.slice(html.indexOf("canvas.addEventListener('pointerup'"), html.indexOf("canvas.addEventListener('pointercancel'"));
  assert.match(up, /finishRoute\?\.\(drag\);[^}]*moveStatus\(gu\)/, "the status line is written again once the route is tidied");
  assert.match(html, /'″ left'/);
  assert.match(html, /window\.moveLeft\?\.\(u\)\?\?\(allowOf\(u\)-u\.spent\)\)\)\+'″ left'/, "the info chip shows the move check's left");
  assert.match(src, /E\.issueLines\(chk\)/, "the readout's problem lines are the engine's, as the AI's warnings are");
  const rings = src.slice(src.indexOf("window.drawRouteRings = "), src.indexOf("window.moveUsed = "));
  assert.match(rings, /if \(!show\("paths"\)\) return;[\s\S]*g\.arc\(x \* Sx, y \* Sx, MARK_R \* Sx[\s\S]*fillText\("!"/, "the warning marks are drawn only with the Movement paths layer on");
  assert.match(rings, /Array\.isArray\(x\.at\)/, "a mark at each problem's point of contact");
  assert.match(src, /where = show\("paths"\), key = checkKey\(st, u, rules\) \+ where/, "contact points are asked for only with the layer on, and the memo knows which");
  assert.match(src, /E\.moveCheck\(st, u, terrain\(\), \{ rules, where \}\)/);
  assert.match(src, /const chk = movedCheck\(u\);\n\s+const bad = /, "every drawn route is checked, not just the selected unit's");
});

test("the board's own resetOrigin clears the routed-move state, as the engine's does", () => {
  const html = readFileSync(new URL("../index.html", import.meta.url), "utf8");
  const src = html.match(/function resetOrigin\(u\)\{.*?\}\n/s)?.[0];
  assert.ok(src, "found the board's resetOrigin");
  const reset = new Function("worldModel", src + "return resetOrigin;")((u, m) => ({ x: m.x, y: m.y }));
  const u = { x: 1, y: 2, angle: 0, models: [{ x: 1, y: 2, angle: 30 }] };
  for (const k of ["routes", "moveCost", "moveCostAt", "moveKind", "moveTicks", "priorRoutes"]) u[k] = 1;
  reset(u);
  for (const k of ["routes", "moveCost", "moveCostAt", "moveKind", "moveTicks", "priorRoutes"]) assert.equal(k in u, false, k + " cleared");
  assert.equal(u.origin.models[0].angle, 30);
});
test("the move type chip has a label for every kind", () => {
  const hud = readFileSync(new URL("../js/hud.js", import.meta.url), "utf8");
  const labels = hud.match(/const KIND_LABEL = \{([^}]*)\}/)[1];
  return import("../js/engine.js").then((eng) => { for (const k of eng.MOVE_KINDS) assert.match(labels, new RegExp("\\b" + k + ":"), k); });
});
test("the Movement paths layer shows each route's centre lines over its shadow; problems stay red without it", () => {
  const hud = readFileSync(new URL("../js/hud.js", import.meta.url), "utf8");
  assert.match(hud, /\["paths", "Movement paths", true\]/, "a layer, on by default");
  const draw = hud.slice(hud.indexOf("window.drawRoutes = function"), hud.indexOf("window.drawRouteRings"));
  assert.match(draw, /all = show\("paths"\)/);
  assert.match(draw, /if \(all\) \{[\s\S]*shadowOf\(u, v\.routes\)[\s\S]*g\.fill\("nonzero"\)/, "the shadow is drawn only with the layer on");
  assert.match(draw, /if \(!all && !red && !trail\) continue;/, "red legs and the live trail show whatever the layer");
  assert.match(hud, /E\.routeShadow\(u, i, r\)/, "the shadow comes from the engine");
  assert.match(draw, /globalAlpha = 0\.3; g\.fillStyle = FILL\[u\.side\]/, "the shadow is in the side's strong colour, not its pale tint");
  assert.match(draw, /strokeStyle = "#1b1b1b"; g\.lineWidth = 4\.5/, "the centre line has a dark edge so it reads on pale ground");
});
