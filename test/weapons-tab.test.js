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
  assert.match(src, /window\.canDrag = \(u\) => moveRules\.ready && E\.canDragUnit\(gs\(\), u\)/);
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

test("no press on the board opens a menu by being held (so pans, short moves and turns never do); phase steps don't stack", () => {
  const src = appSource(), html = readFileSync(new URL("../index.html", import.meta.url), "utf8");
  assert.doesNotMatch(html, /longTimer|longStart/, "the page has no hold timer");
  assert.doesNotMatch(src, /holdTimer/, "nor does choosing targets");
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
  assert.match(src, /e\.key !== "Backspace" \|\| replay\) return;[\s\S]{0,800}window\.resetToStart\(/);
  assert.match(src, /document\.addEventListener\("keydown", backspaceReset\)/);
  assert.match(src, /window\.resetToStart = /);
  assert.match(src, /if \(modelMode && !h\) return;/); // Model mode acts on the hovered model only
});

test("a drag records its path and is tidied on release", () => {
  const html = readFileSync(new URL("../index.html", import.meta.url), "utf8");
  const move = html.slice(html.indexOf("canvas.addEventListener('pointermove'"), html.indexOf("canvas.addEventListener('pointerup'"));
  assert.match(move, /drag\.raw/, "each move frame records the dragged models' points");
  const settle = html.slice(html.indexOf("function settleDrag("), html.indexOf("canvas.addEventListener('pointerup'"));
  assert.match(settle, /finishRoute[\s\S]*recordGesture/, "the route is tidied before the move is recorded");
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
  const settle = html.slice(html.indexOf("function settleDrag("), html.indexOf("canvas.addEventListener('pointerup'"));
  assert.match(settle, /finishRoute\?\.\(drag\);[^}]*moveStatus\(gu\)/, "the status line is written again once the route is tidied");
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

/* ---------- board fixes: handlers evaluated with stubs ---------- */
const hudText = () => readFileSync(new URL("../js/hud.js", import.meta.url), "utf8");
const pageText = () => readFileSync(new URL("../index.html", import.meta.url), "utf8");
/** The source of one function (or assignment) from `start` to the brace that closes its body. */
function sourceOf(text, start) {
  const i = text.indexOf(start);
  assert.ok(i >= 0, "found " + start);
  // The body's brace comes after the parameter list, which may hold a default such as `= {}`.
  let k = text.indexOf("(", i), depth = 0;
  for (let j = k; j < text.length; j++) {
    if (text[j] === "(") depth++;
    else if (text[j] === ")" && --depth === 0) { k = text.indexOf("{", j); break; }
  }
  for (let j = k; j < text.length; j++) {
    if (text[j] === "{") depth++;
    else if (text[j] === "}" && --depth === 0) return text.slice(i, j + 1);
  }
  throw Error("unclosed " + start);
}
/** Evaluate a function's source with the named free variables bound; returns what `ret` names. */
const bind = (src, ret, vars) => new Function(...Object.keys(vars), src + ";\nreturn " + ret + ";")(...Object.values(vars));

test("the move rules lock: loading refuses moves with the notice, a failed load shows its error until a retry succeeds", async () => {
  const { rulesGate } = await import("../js/ui/rulesGate.js");
  let calls = 0, fail = true;
  const g = rulesGate(async () => { calls++; if (fail) throw Error("network down"); return { rules: [1] }; });
  assert.equal(g.ready, false, "locked before anything loads");
  assert.equal(g.notice(), "Loading rules…");
  assert.throws(() => g.refuse(), /^Error: Loading rules…$/);
  const a = g.ensure(), b = g.ensure();
  assert.equal(a, b, "one load at a time");
  await a;
  assert.equal(calls, 1);
  assert.equal(g.ready, false, "a failed load keeps the board read-only");
  assert.equal(g.status, "failed");
  assert.match(g.notice(), /network down/);
  assert.throws(() => g.refuse(), /network down/);
  fail = false;
  await g.retry();
  assert.equal(g.ready, true, "a retry that succeeds unlocks the board");
  assert.equal(g.notice(), null);
  assert.doesNotThrow(() => g.refuse());
  assert.deepEqual(g.lib, { rules: [1] });
  await g.ensure();
  assert.equal(calls, 2, "a loaded library is not fetched again");
  let release;
  fail = false;
  const slow = rulesGate(() => new Promise((r) => { release = r; }));
  await Promise.resolve(); slow.ensure();
  assert.equal(slow.notice(), "Loading rules…");
  release({ rules: [] }); await slow.ensure();
  assert.equal(slow.ready, true);
  const fresh = slow.ensure(true);
  assert.equal(slow.ready, false, "a fresh load locks the board until it is in");
  release({ rules: [2] }); await fresh;
  assert.deepEqual(slow.lib, { rules: [2] });
});

test("move rules load as part of loading a game; until they are in, no move is taken and no check answers", async () => {
  const hud = hudText(), html = pageText();
  assert.doesNotMatch(hud, /primeMoveRules|resetMoveRules/, "no lazy load on first use");
  assert.match(sourceOf(html, "async function loadGame("), /await window\.ensureMoveRules\?\.\(\)/, "loading a game waits for its rules (test/game-load.test.js: after its ids are set)");
  assert.match(hud, /\nensureMoveRules\(\);/, "the offline board loads them as it starts");
  const { rulesGate } = await import("../js/ui/rulesGate.js");
  const gate = rulesGate(async () => ({ rules: [], abilities: {} }));
  // A move action is refused with the notice.
  const applied = [];
  const E = { apply: (st, a) => { applied.push(a.type); return { state: { units: [] } }; } };
  const act = bind(sourceOf(hud, "function act("), "act", { refuseMove: () => !gate.ready, lockedError: () => Object.assign(Error(gate.notice()), { rulesLocked: true }), E, gs: () => ({}), world: () => ({}), units: [], loadedMetadata: {}, applySheets() {}, moveRules: gate });
  assert.throws(() => act({ type: "move", unit: 1, x: 1, y: 1 }), /Loading rules…/);
  assert.deepEqual(applied, []);
  // No check while the rules load: the unit's rules are never answered without them.
  const unitRules = bind(sourceOf(hud, "function unitRules("), "unitRules", { moveRules: gate, gs: () => ({}), groupOf: () => [], sheetFor: () => null, E: {}, unitRulesCache: new Map() });
  assert.throws(() => unitRules({ id: 1 }), /not loaded/);
  const movedCheck = bind(sourceOf(hud, "function movedCheck("), "movedCheck", { moveRules: gate, E: { isOnTable: () => true }, replay: null, routeView: (u) => ({ v: u, raw: null }), window: { awayFromStart: () => true }, checkOf: () => { throw Error("checked without rules"); } });
  assert.equal(movedCheck({ id: 1, origin: {} }), null);
  await gate.ensure();
  assert.doesNotThrow(() => act({ type: "move", unit: 1, x: 1, y: 1 }));
  // Drags and turns don't start while the board is locked, and the board says why.
  assert.match(hud, /window\.canDrag = \(u\) => moveRules\.ready && E\.canDragUnit\(/);
  assert.match(html, /if\(mode==='rotate'&&window\.refuseMove\?\.\(\)\)return;/, "a turn is refused too");
  assert.match(html, /window\.canDrag\?\.\(u\)===false\)\{window\.refuseMove\?\.\(\);/, "a refused drag shows the notice");
  assert.match(sourceOf(hud, "function updateBanner("), /moveRules\.notice\(\)[\s\S]*"Retry"[\s\S]*retryMoveRules/, "the banner shows the notice, with Retry after a failure");
});

test("a double tap on a model opens the menu with that model's index", () => {
  const html = pageText(), hud = hudText();
  const at = bind(sourceOf(html, "function modelIndexAt("), "modelIndexAt", { modelAt: (p) => (p.x === 1 ? { id: 7, mi: 3 } : p.x === 2 ? { id: 8, mi: 0 } : null) });
  assert.equal(at({ id: 7 }, { x: 1 }), 3);
  assert.equal(at({ id: 7 }, { x: 2 }), -1, "a model of another unit is not this unit's");
  assert.equal(at({ id: 7 }, { x: 3 }), -1);
  assert.match(hud, /if \(hit && boardTaps\.down\(at\)\)/, "a double tap on any unit, dragged or not, choosing targets or not");
  assert.match(hud, /showContext\(hit, modelIndexAt\(hit, p\)\)/, "opens its menu at the model tapped");
});

test("Backspace: nothing during replay or on a unit that can't be dragged; Model mode resets the hovered model, Unit mode the unit", () => {
  const hud = hudText();
  const run = (o) => {
    const resets = [], e = { key: "Backspace", target: {}, prevented: false, preventDefault() { this.prevented = true; } };
    const u1 = { id: 1, locationState: "deployed" }, u2 = { id: 2, locationState: "deployed" };
    const f = bind(sourceOf(hud, "function backspaceReset("), "backspaceReset", {
      hover: o.hover ?? null, modelMode: !!o.modelMode, selected: 1, replay: o.replay ?? null, unitById: (id) => [u1, u2].find((u) => u.id === id),
      window: { canDrag: (u) => o.canDrag?.(u) ?? true, resetToStart: (u, mi) => resets.push([u.id, mi]) }, document: { querySelector: () => null } });
    f(e);
    return { resets, prevented: e.prevented };
  };
  assert.deepEqual(run({ replay: {} }), { resets: [], prevented: false }, "replay: the key is left alone");
  assert.deepEqual(run({ canDrag: () => false }), { resets: [], prevented: false }, "a unit the player can't drag");
  assert.deepEqual(run({ modelMode: true }), { resets: [], prevented: false }, "Model mode with nothing hovered");
  assert.deepEqual(run({ modelMode: true, hover: { id: 2, mi: 3 } }), { resets: [[2, 3]], prevented: true });
  assert.deepEqual(run({}), { resets: [[1, -1]], prevented: true }, "Unit mode: the selected unit");
  // Back to start from the menu (or the readout) refuses a unit the player can't drag.
  const calls = [];
  const reset = bind(sourceOf(hud, "window.resetToStart = "), "window.resetToStart", { window: { canDrag: () => false }, replay: null, snap: () => calls.push("snap"), act: () => calls.push("act"), history: [], toast() {}, commit: () => calls.push("commit"), refuseMove: () => false });
  reset({ id: 1, name: "A" }, -1);
  assert.deepEqual(calls, []);
  assert.match(pageText(), /\[data-act="reset"\]'\)\.hidden=!window\.awayFromStart\?\.\(u,contextModel\)\|\|window\.canDrag\?\.\(u\)===false/, "the menu hides it then");
});

test("a unit's move check is redone when an enemy model moves within its unit, terrain is edited, or a rule's lifts change", () => {
  const checkKey = bind(sourceOf(hudText(), "function checkKey("), "checkKey", { E: { moveType: () => "move", allowance: () => 6, isOnTable: () => true }, activeCatalogMap: null });
  const st = () => ({ turn: { round: 1, phase: "movement", active: "p1" }, units: [{ id: 2, side: "p2", x: 20, y: 20, angle: 0, models: [{ x: 0, y: 0 }, { x: 1.4, y: 0 }] }], obstacles: [{ id: "a", kind: "solid", polygon: [[0, 0], [1, 0], [1, 1]] }] });
  const u = { id: 1, side: "p1", x: 5, y: 5, angle: 0, models: [{ x: 0, y: 0 }] }, rules = [{ name: "R", lifts: ["pass_models"] }];
  const base = checkKey(st(), u, rules);
  const s1 = st(); s1.units[0].models[1].x = 3;
  assert.notEqual(checkKey(s1, u, rules), base, "an enemy model moved within its unit");
  const s2 = st(); s2.obstacles[0] = { id: "b", kind: "solid", polygon: [[5, 5], [6, 5], [6, 6]] };
  assert.notEqual(checkKey(s2, u, rules), base, "a piece of terrain replaced by another");
  assert.notEqual(checkKey(st(), u, [{ name: "R", lifts: ["cross_dense"] }]), base, "a rule's lifts changed");
  assert.equal(checkKey(st(), u, rules), base);
});

test("a turn ends the route at the model's present pose, and so does a drag the browser cancels", () => {
  const html = pageText(), calls = [];
  const u = { id: 1, x: 5, y: 5, models: [{ x: 0, y: 0 }] };
  const drag = { type: "rotate", id: 1, modelIndex: -1 };
  const settle = bind(sourceOf(html, "function settleDrag("), "settleDrag", {
    drag, units: [u], placement: null, resetOrigin() {}, measureOrigin() {}, moveStatus() {}, $: () => ({}),
    window: { deploymentActive: () => false, finishRoute: (d) => { calls.push(["route", d.type]); return new Map(); }, recordGesture: (id, t) => calls.push(["record", id, t]) } });
  settle();
  assert.deepEqual(calls, [["route", "rotate"], ["record", 1, "move"]]);
  const cancel = html.slice(html.indexOf("canvas.addEventListener('pointercancel'"));
  assert.match(cancel.slice(0, 400), /drag\?\.type==='move'[^;]*settleDrag\(\)/, "a cancelled move drag is settled like a released one");
  const up = html.slice(html.indexOf("canvas.addEventListener('pointerup'"), html.indexOf("canvas.addEventListener('pointercancel'"));
  assert.match(up, /settleDrag\(\)/);
});

test("Tidy route first extends the route to where the models are", () => {
  const calls = [], v = { id: 1, origin: {} };
  const tidy = bind(sourceOf(hudText(), "function tidyRoute("), "tidyRoute", {
    unitById: () => v, snap() {}, membersOf: () => [v], gs: () => ({}), terrain: () => ({}), liftsFor: () => new Set(), commit() {}, refuseMove: () => false,
    E: { isOnTable: () => true, extendRoutes: (u, p) => calls.push(["extend", p.length]), tidyRoutes: () => calls.push(["tidy"]) } });
  tidy(1);
  assert.deepEqual(calls, [["extend", 0], ["tidy"]]);
});

test("while dragging the readout's cost is approximate; released and tidied it is exact", () => {
  const head = bind(sourceOf(hudText(), "function readoutHead("), "readoutHead", { KIND_LABEL: { move: "Move" }, format: (n) => n.toFixed(1) });
  const chk = { kind: "move", allowance: 6, cost: 4.24, used: "straight", legs: 1, left: 1.76 };
  assert.match(head({ name: "A" }, chk, true), /used about 4\.2″/);
  assert.match(head({ name: "A" }, chk, false), /used 4\.2″/);
  assert.doesNotMatch(head({ name: "A" }, chk, false), /about/);
});

test("the move readout sits above the offline banner, and its buttons are big enough to press", () => {
  const hud = hudText();
  assert.match(hud, /#moveReadout button,#moveReadout select\{[^}]*min-height:32px/);
  assert.match(hud, /@media\(pointer:coarse\)\{#moveReadout button,#moveReadout select\{min-height:44px\}\}/);
  assert.match(hud, /#boardArea\.withBanner #moveReadout\{bottom:calc\(var\(--banner-top\) \+ 8px\)\}/);
  const upd = sourceOf(hud, "function updateBanner(");
  assert.match(upd, /classList\.toggle\("withBanner", !!text\)/);
  assert.match(upd, /setProperty\("--banner-top", /);
});

test("a unit that hasn't moved but stands on terrain it can't says it stands there", () => {
  assert.match(hudText(), /E\.endTerrainIssues\(terrain\(\), u, u\.x, u\.y, u\.angle \?\? 0, "stands on"\)/);
});

test("a board drag's journal entry carries each model's corners, as an AI's move does", async () => {
  const E = await import("../js/engine.js");
  const unitOf = () => ({ id: 1, name: "U1", side: "p1", x: 10, y: 10, angle: 0, move: 6, bonus: 0, footprint: { kind: "base", w: 32, l: 32 }, locationState: "deployed", models: [{ x: 0, y: 0 }, { x: 1.4, y: 0 }] });
  const s = E.upgradeState({ version: 2, board: { width: 44, height: 60 }, setup: { players: { p1: { role: "attacker" }, p2: { role: "defender" } } }, units: [unitOf()] });
  s.turn = { round: 2, active: "p1", first: "p1", phase: "movement", started: true };
  E.resetOrigin(s.units[0]);
  const before = structuredClone(s);
  // Around an enemy model: the drag goes up, across and down, so the tidied route keeps its corners.
  s.units.push({ id: 2, name: "U2", side: "p2", x: 12.7, y: 10, angle: 0, move: 6, bonus: 0, footprint: { kind: "base", w: 32, l: 32 }, locationState: "deployed", models: [{ x: 0, y: 0 }] });
  E.resetOrigin(s.units[1]);
  const ctx = E.terrainContext([], []);
  const u = s.units[0];
  const path = (dx) => [[10, 10], [10, 6], [14, 6], [14, 10]].map(([x, y]) => [x + dx, y, 0]);
  u.x = 14; u.y = 10;
  const finish = bind(sourceOf(hudText(), "window.finishRoute = "), "window.finishRoute", { window: {}, replay: null, E, moveRules: { ready: true }, gs: () => s, terrain: () => ctx, unitById: (id) => s.units.find((v) => v.id === id), liftsFor: () => new Set() });
  const added = finish({ id: 1, raw: [{ id: 1, paths: [path(0), path(1.4)] }] });
  const corners = added.get(1);
  assert.equal(corners.length, 2);
  assert.ok(corners.every((l) => l.length >= 2 && l.every((p) => p.length === 3 && p[2] === 0)), "each corner with its facing: " + JSON.stringify(corners));
  const journal = { journal: [] };
  const record = bind(sourceOf(hudText(), "function recordGesture("), "recordGesture", { unitById: () => u, replay: null, E, loadedMetadata: journal });
  record(1, "move", { model_routes: corners });
  const a = journal.journal[0].action;
  assert.deepEqual(a.model_routes, corners);
  // Applied to the state before the drag, the journalled action draws the same route.
  const r = E.apply(before, a, { terrain: ctx }, { allow_overrun: true }).state.units[0];
  assert.deepEqual(r.routes.map((l) => l.map((p) => [E.round2(p[0]), E.round2(p[1])])), u.routes.map((l) => l.map((p) => [E.round2(p[0]), E.round2(p[1])])));
});

test("a turning drag of a hull is recorded with its facing at each corner, so replaying it turns the same way", async () => {
  const E = await import("../js/engine.js");
  const hull = { id: 1, name: "Tank", side: "p1", x: 10, y: 10, angle: 0, move: 12, bonus: 0, vehicle: true, keywords: ["VEHICLE"], footprint: { kind: "hull", w: 101.6, l: 71.12 }, locationState: "deployed", models: [{ x: 0, y: 0 }] };
  const s = E.upgradeState({ version: 2, board: { width: 44, height: 60 }, setup: { players: { p1: { role: "attacker" }, p2: { role: "defender" } } }, units: [hull] });
  s.turn = { round: 2, active: "p1", first: "p1", phase: "movement", started: true };
  E.resetOrigin(s.units[0]);
  const before = structuredClone(s);
  // A wall either side of a gap the hull only fits through turned side-on.
  const walls = [[0, 15.5, 8.4, 16.5], [11.6, 15.5, 44, 16.5]].map(([x0, y0, x1, y1], i) => ({ feature_id: "w" + i, feature_type: "solid", geometry: { type: "Polygon", coordinates: [[[x0, y0], [x1, y0], [x1, y1], [x0, y1], [x0, y0]]] } }));
  const ctx = E.terrainContext(walls);
  const u = s.units[0];
  u.x = 10; u.y = 22; u.angle = 0;
  const path = [[10, 10, 0], [10, 13, 90], [10, 19, 90], [10, 22, 0]];
  const finish = bind(sourceOf(hudText(), "window.finishRoute = "), "window.finishRoute", { window: {}, replay: null, E, moveRules: { ready: true }, gs: () => s, terrain: () => ctx, unitById: (id) => s.units.find((v) => v.id === id), liftsFor: () => new Set() });
  const corners = finish({ id: 1, raw: [{ id: 1, paths: [path], skipFix: true }], skipFix: true }).get(1);
  assert.ok(corners[0].some((p) => p[2] === 90), "the turn is kept: " + JSON.stringify(corners));
  const journal = { journal: [] };
  bind(sourceOf(hudText(), "function recordGesture("), "recordGesture", { unitById: () => u, replay: null, E, loadedMetadata: journal })(1, "move", { model_routes: corners });
  const r = E.apply(before, journal.journal[0].action, { terrain: ctx });
  assert.deepEqual(r.warnings, [], "replayed, the hull turns through the gap");
  assert.deepEqual(r.state.units[0].routes[0].map((p) => p.map(E.round2)), u.routes[0].map((p) => p.map(E.round2)));
});

test("while the rules load or after they failed, the board takes no game action at all, and says so at most once every 2 s", async () => {
  const hud = hudText(), html = pageText();
  const { rulesGate } = await import("../js/ui/rulesGate.js");
  const gate = rulesGate(async () => ({ rules: [], abilities: {} }));
  const applied = [];
  const E = { apply: (st, a) => { applied.push(a.type); return { state: { units: [] } }; } };
  const act = bind(sourceOf(hud, "function act("), "act", { refuseMove: () => !gate.ready, lockedError: () => Object.assign(Error(gate.notice()), { rulesLocked: true }), E, gs: () => ({}), world: () => ({}), units: [], loadedMetadata: {}, applySheets() {}, moveRules: gate });
  for (const type of ["move", "attack", "damage", "effect", "stratagem", "phase", "dice"]) assert.throws(() => act({ type }), /Loading rules…/, type);
  assert.deepEqual(applied, []);
  await gate.ensure();
  act({ type: "phase" });
  assert.deepEqual(applied, ["phase"]);
  // One notice per burst of refused presses.
  let now = 0;
  const toasts = [];
  const refuse = bind("let lastRefusal = -Infinity;\n" + sourceOf(hud, "function refuseMove("), "refuseMove", { moveRules: { notice: () => "Loading rules…" }, toast: (t) => toasts.push(t), performance: { now: () => now } });
  assert.equal(refuse(), true); now = 500; assert.equal(refuse(), true); now = 1900; refuse();
  assert.equal(toasts.length, 1);
  now = 2600; refuse();
  assert.equal(toasts.length, 2);
  // Saves, and the controls that change the game without an action, are refused too; viewing and Retry are not.
  assert.match(sourceOf(hud, "async function commit("), /if \(refuseMove\(\)\) \{/);
  const guard = (target, ready) => {
    let stopped = false, refused = 0;
    const e = { target: { closest: (sel) => (target.split(" ").some((t) => sel.split(",").map((s) => s.trim()).includes(t)) ? target : null) }, stopImmediatePropagation() { stopped = true; }, preventDefault() {} };
    bind(sourceOf(hud, "function lockedGuard("), "lockedGuard", { moveRules: { ready }, LOCKED_CONTROLS: sourceOf(hud, "function lockedGuard(") && hud.match(/const LOCKED_CONTROLS = "([^"]+)"/)[1], refuseMove: () => { refused++; return true; } })(e);
    return { stopped, refused };
  };
  assert.deepEqual(guard("#topSave", false), { stopped: true, refused: 1 });
  assert.deepEqual(guard("#formation", false), { stopped: true, refused: 1 });
  assert.deepEqual(guard("#topSave", true), { stopped: false, refused: 0 });
  assert.deepEqual(guard("#hudLayers", false), { stopped: false, refused: 0 }, "viewing still works");
  assert.match(hud, /for \(const ev of \["click", "change", "input"\]\) document\.addEventListener\(ev, lockedGuard, true\);/);
  assert.match(html, /function startPlacement\(action\)\{if\(window\.refuseMove\?\.\(\)\)return;/, "no unit is set up or arrives");
});

test("a cancelled pointer of a move drag (the twist finger too) settles it; a release while the rules reload doesn't throw", async () => {
  const html = pageText();
  const cancel = html.slice(html.indexOf("canvas.addEventListener('pointercancel'"));
  assert.match(cancel.slice(0, 300), /if\(drag\?\.type==='move'\)settleDrag\(\);/);
  const E = await import("../js/engine.js");
  const finish = bind(sourceOf(hudText(), "window.finishRoute = "), "window.finishRoute", { window: {}, replay: null, E, moveRules: { ready: false }, gs: () => ({ turn: { started: true } }), terrain: () => ({}), unitById: () => { throw Error("asked for a unit"); }, liftsFor: () => { throw Error("asked for rules"); } });
  assert.equal(finish({ id: 1, raw: [{ id: 1, paths: [] }] }).size, 0);
});

test("the rules lock always clears its load and survives a failing change callback; a signed-in read that finds no row is loaded content", async () => {
  const { rulesGate } = await import("../js/ui/rulesGate.js");
  let boom = true;
  const g = rulesGate(async () => ({ rules: [] }), () => { if (boom) throw Error("render failed"); });
  await g.ensure();
  assert.equal(g.ready, true, "a failing callback doesn't stop the load");
  boom = false;
  let n = 0;
  const h = rulesGate(async () => { n++; return { rules: [] }; });
  await h.ensure(); await h.ensure(true);
  assert.equal(n, 2, "the load clears, so a fresh one runs");
  const doc = sourceOf(hudText(), "async function contentDoc(");
  assert.match(doc, /if \(body \|\| \(cloudSession && !contentError\.has\(key\)\)\) provisional\.delete\(key\); else provisional\.add\(key\);/);
});

test("read-only, round 2: the score panel, snapshots and refused actions change nothing, and refuse quietly", async () => {
  const hud = hudText(), html = pageText();
  // The score panel's handlers change the game without act(): each refuses first.
  assert.match(hud, /const set = \(n\) => \{ if \(refuseMove\(\)\) return; E\.setCondition\(/);
  assert.match(hud, /const sec = \(c\) => \{ if \(refuseMove\(\)\) return; snap\(\);/);
  assert.match(hud, /function add\(name, mode\) \{ if \(refuseMove\(\)\) return; gs\(\)\.score\[side\]\.secondaries\.push/);
  // A snapshot while locked is refused, so a handler that snaps then acts leaves no history entry and changes nothing.
  const { rulesGate } = await import("../js/ui/rulesGate.js");
  const gate = rulesGate(async () => ({}));
  const history = [], refusals = [];
  const lockedSnap = bind(sourceOf(hud, "function lockedSnap("), "lockedSnap", { moveRules: gate, refuseMove: () => (refusals.push(1), true), lockedError: () => Object.assign(Error("Loading rules…"), { rulesLocked: true }), baseSnap: () => history.push("s"), window: { replayActive: () => false } });
  assert.throws(() => lockedSnap(), (e) => e.rulesLocked === true);
  assert.deepEqual(history, []);
  await gate.ensure();
  lockedSnap();
  assert.deepEqual(history, ["s"]);
  // Refusals are quiet: the page drops a refused action's error instead of reporting it uncaught.
  assert.match(hud, /addEventListener\("error", \(e\) => \{ if \(e\.error\?\.rulesLocked\) e\.preventDefault\(\); \}\)/);
  assert.match(hud, /addEventListener\("unhandledrejection", \(e\) => \{ if \(e\.reason\?\.rulesLocked\) e\.preventDefault\(\); \}\)/);
  // Handlers that catch a failed action skip a refusal (its notice is the throttled one, and there is no snapshot to drop).
  for (const at of ['act({ type: "move_reset"', 'act({ type: "move_type"', 'act({ type: "stratagem"']) {
    const i = hud.indexOf(at);
    assert.match(hud.slice(i, i + 220), /catch \(e\) \{ if \(e\.rulesLocked\) return;/, at);
  }
  // Placement can be cancelled while locked (nothing in the game changes); Confirm and a new game from the table can't.
  const list = hud.match(/const LOCKED_CONTROLS = "([^"]+)"/)[1].split(",");
  assert.ok(!list.includes("#placementControls") && !list.includes("#placementCancel"));
  assert.ok(list.includes("#placementConfirm") && list.includes("#cloudCreate"));
  assert.match(html, /\$\('cloudCreate'\)[\s\S]{0,300}cloudState\(\)/, "Create uploads the table as it stands");
});

test("a save refused while locked is made once the rules are in, when there are unsaved changes", () => {
  const hud = hudText();
  assert.match(sourceOf(hud, "async function commit("), /if \(refuseMove\(\)\) \{ refusedSave \?\?= \{ action, why, gid: cloudGameId, rev: cloudRevision \}; return false; \}/);
  const run = (state, ready = true) => {
    const calls = [];
    const f = bind("let refusedSave = { action: \"score\", why: \"VP\", gid: \"g\", rev: 3 };\n" + sourceOf(hud, "function saveRefused("), "saveRefused", { moveRules: { ready }, online: () => true, cloudGameId: "g", cloudRevision: 3, proposalBaseline: "saved", cloudState: () => state, JSON: { stringify: (x) => x }, commit: (a, w) => calls.push([a, w]) });
    f(); f();
    return calls;
  };
  assert.deepEqual(run("changed"), [["score", "VP"]], "saved once, when the rules come in");
  assert.deepEqual(run("saved"), [], "nothing unsaved: no save");
  assert.deepEqual(run("changed", false), [], "still locked: no save");
  assert.match(hud, /rulesGate\(loadMoveLib, \(\) => \{[^}]*saveRefused\(\);/, "the lock's change runs it");
});
