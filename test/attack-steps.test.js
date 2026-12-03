// Each step of an attack, worked out by the engine: the target as a sum, misses, hits and crits, and the counters.
import { test } from "node:test";
import assert from "node:assert/strict";
import * as E from "../js/engine.js";
import { appSource } from "./app-source.js";
import { readFileSync } from "node:fs";
// The attack count defaults to the hit dice given, so a test rolls exactly what the attack needs.
const base = (x = {}) => ({ attacks: x.dice?.hit?.length ?? 6, autoHit: false, bs: 4, woundOn: 4, critWoundOn: 6, saveOn: 4, damage: "1", ignoreOn: null,
  conds: [], set: {}, adj: {}, over: {}, dice: {}, ...x });
const on = (id, effect, label = id) => ({ id, label, on: true, effect });

test("the hit target is a sum of parts; modifiers are capped at ±1, cover is not", () => {
  const s = E.attackSteps(base({ conds: [on("cover", { hitOn: 1 }, "Cover"), on("a", { hit: 1 }, "A"), on("b", { hit: 1 }, "B")] }));
  assert.deepEqual(s.hit.parts.map((p) => [p.label, p.delta, p.capped]), [["Cover", -1, false], ["A", 1, true], ["B", 1, true]]);
  assert.equal(s.hit.need, 4);            // 4 + 1 (cover) − 1 (capped +2 → +1)
  assert.equal(s.hit.capped, true);
});
test("−/+ and a typed number change the final target directly", () => {
  assert.equal(E.attackSteps(base({ adj: { hit: -1 } })).hit.need, 3);
  const t = E.attackSteps(base({ set: { hit: 5 }, conds: [on("a", { hit: 1 })] })).hit;
  assert.deepEqual([t.need, t.fixed], [5, true]);
});
test("hit dice sort into miss, hit and crit; extra hits and auto-wounds feed the counters", () => {
  const s = E.attackSteps(base({ conds: [on("x", { critExtraHits: "1" }, "X"), on("y", { critAutoWound: true }, "Y")], dice: { hit: [1, 2, 3, 5, 5, 6] } }));
  assert.deepEqual(s.hit.rows, { miss: [0, 1, 2], hit: [3, 4], crit: [5] });
  assert.deepEqual([s.hit.extra, s.hit.critRules], [1, ["X", "Y"]]);
  assert.deepEqual([s.hit.decided, s.hit.toRoll], [{ key: "wounds", n: 1 }, { key: "woundRolls", n: 3 }]);
  assert.equal(s.wound.count, 3);
});
test("a lowered crit number puts 5s in the crit row; a 1 is always a miss", () => {
  const s = E.attackSteps(base({ bs: 2, conds: [on("c", { critHit: 5 })], dice: { hit: [1, 5, 6] } }));
  assert.deepEqual(s.hit.rows, { miss: [0], hit: [], crit: [1, 2] });
});
test("snap shooting: only 6s hit, they are not crits, and hit re-rolls are not allowed", () => {
  const conds = [on("snap", { snapShot: true }, "Snap"), on("y", { critAutoWound: true }, "Y"), on("r", { rerollHit: "fails" })];
  const h = E.attackSteps(base({ bs: 3, conds, dice: { hit: [5, 6, 6] } })).hit;
  assert.deepEqual([h.need, h.fixed, h.critOn, h.rerollAllowed], [6, true, null, false]);
  assert.deepEqual(h.rows, { miss: [0], hit: [1, 2], crit: [] });
  assert.deepEqual([h.decided.n, h.toRoll.n, h.critRules], [0, 2, []]);
  conds[0].on = false;
  const off = E.attackSteps(base({ bs: 3, conds, dice: { hit: [5, 6, 6] } })).hit;
  assert.deepEqual([off.need, off.critOn, off.rerollAllowed, off.decided.n], [3, 6, true, 2]);
});
test("auto-hit weapons have no hit rows and send every attack to the wound roll", () => {
  const h = E.attackSteps(base({ autoHit: true, bs: null })).hit;
  assert.deepEqual([h.count, h.rolled, h.toRoll.n, h.rows.crit], [0, true, 6, []]);
});
test("variable attacks: no count until the attacks are known, then over.attacks sets it", () => {
  assert.equal(E.attackSteps(base({ attacks: null })).hit.count, 0);
  assert.equal(E.attackSteps(base({ attacks: null, over: { attacks: 4 } })).hit.count, 4);
});
test("counter corrections win and flow into the next step", () => {
  const s = E.attackSteps(base({ dice: { hit: [5, 5] }, over: { woundRolls: 5, autoWounds: 1 } }));
  assert.deepEqual([s.hit.toRoll.n, s.hit.decided.n, s.wound.count], [5, 1, 5]);
});
test("wound step: crit wounds with crit-mortals go to Unsaved and skip the save", () => {
  const s = E.attackSteps(base({ conds: [on("d", { critMortals: true }, "D")], dice: { hit: [4, 4, 4], wound: [6, 4, 2] } }));
  assert.deepEqual(s.wound.rows, { miss: [2], hit: [1], crit: [0] });
  assert.deepEqual([s.wound.decided, s.wound.toRoll], [{ key: "unsaved", n: 1 }, { key: "saveRolls", n: 1 }]);
});
test("save step: a 1 always fails; no save means every wound is unsaved", () => {
  const s = E.attackSteps(base({ saveOn: 2, dice: { hit: [4, 4], wound: [4, 4], save: [1, 6] } }));
  assert.deepEqual([s.save.rows.miss, s.save.critOn, s.save.decided.n], [[0], null, 1]);
  const none = E.attackSteps(base({ saveOn: 7, dice: { hit: [4, 4], wound: [4, 4] } }));
  assert.equal(none.save.decided.n, 2);
});
test("no datasheet: typed numbers drive the wound and save steps", () => {
  const s = E.attackSteps(base({ woundOn: null, saveOn: 7, set: { wound: 3, save: 5 }, dice: { hit: [4], wound: [3], save: [4] } }));
  assert.deepEqual([s.wound.need, s.save.need, s.save.decided.n], [3, 5, 1]);
});
test("more dice needed: the rolled ones stay and only the rest are rolled", () => {
  const w = E.attackSteps(base({ dice: { hit: [4, 4, 4], wound: [5, 2] } })).wound;
  assert.deepEqual([w.count, w.short, w.rolled, w.rows.hit], [3, 1, false, [0]]);
});
test("fewer dice needed: the best for the roller is dropped by default; the player's pick wins", () => {
  const a = E.attackSteps(base({ dice: { hit: [4, 4], wound: [6, 2, 5] } })).wound;
  assert.deepEqual([a.dropped, a.suggested, a.rows], [[0], true, { miss: [1], hit: [2], crit: [] }]);
  const b = E.attackSteps(base({ dice: { hit: [4, 4], wound: [6, 2, 5] }, drop: { wound: [1] } })).wound;
  assert.deepEqual([b.dropped, b.suggested, b.rows.crit], [[1], false, [0]]);
});
test("steps come as an ordered list", () => {
  assert.deepEqual(E.attackSteps(base()).order, ["hit", "wound", "save", "damage"]);
});
test("fixed damage needs no roll; dealt counts it per unsaved wound", () => {
  const s = E.attackSteps(base({ damage: "2", dice: { hit: [4, 4], wound: [4, 4], save: [1, 1] } }));
  assert.deepEqual([s.damage.count, s.damage.perWound, s.damage.dealt], [2, [2, 2], 4]);
});

test("the app builds the attack from attackSteps and no longer adds cover into the base", async () => {
  const src = appSource();
  assert.match(src, /E\.attackSteps\(attackInput\(A\)\)/);
  assert.doesNotMatch(src, /hitOn: setup\.hitOn/);
});

test("the attack card exists and the free die logs its roll", async () => {
  const src = appSource();
  assert.match(src, /function openAttackCard\(A\)/);
  assert.match(src, /logDice\(\[/);
});

test("one live attack view; the replay layer stays", async () => {
  const src = appSource();
  assert.doesNotMatch(src, /function openAttackPage|function openAttackSplash|setAttackView/);
  assert.match(src, /async function cinemaReplay/);
});

/* ---------- final review fixes ---------- */
test("an auto-hit weapon with variable attacks is not rolled until its attacks are known", () => {
  const s = E.attackSteps(base({ autoHit: true, bs: null, attacks: null }));
  assert.deepEqual([s.hit.rolled, s.hit.toRoll.n, s.wound.rolled], [false, 0, false]);
  assert.equal(E.attackSteps(base({ autoHit: true, bs: null, attacks: null, over: { attacks: 4 } })).hit.toRoll.n, 4);
});
test("a hand-picked drop that still leaves too many dice drops the rest too", () => {
  const h = E.attackSteps(base({ attacks: 3, dice: { hit: [6, 5, 4, 3, 2] }, drop: { hit: [4] } })).hit;
  assert.equal(h.rows.miss.length + h.rows.hit.length + h.rows.crit.length, 3);
  assert.deepEqual(h.dropped, [0, 4]);
});
test("an ignore-wounds roll for a different number of wounds is not used", () => {
  const ig = { saves: { left: [0, 0, 0], dice: [6, 6, 6] }, dev: { left: [], dice: [] } };
  const d = E.attackSteps(base({ dice: { hit: [4, 4], wound: [4, 4], save: [1, 1], ignore: ig } })).damage;
  assert.deepEqual([d.dealt, d.ignored], [2, 0]);
});
test("a typed crit-wound number wins over a rule's", () => {
  const w = E.attackSteps(base({ conds: [on("anti", { critWound: 4 })], set: { critWound: 6 } })).wound;
  assert.equal(w.critOn, 6);
});
test("under snap shooting a crit or hit re-roll rule the player forces back on applies", () => {
  const conds = [on("snap", { snapShot: true }), { ...on("y", { critAutoWound: true }, "Y"), force: true }, { ...on("r", { rerollHit: "fails" }), force: true }];
  const h = E.attackSteps(base({ bs: 3, conds, dice: { hit: [5, 6, 6] } })).hit;
  assert.deepEqual([h.critOn, h.rows.crit, h.decided.n, h.rerollAllowed, h.critRules], [6, [1, 2], 2, true, ["Y"]]);
});
test("dice rolled before the target number is known are listed unsorted", () => {
  const w = E.attackSteps(base({ woundOn: null, dice: { hit: [4, 4], wound: [3, 5] } })).wound;
  assert.deepEqual([w.rows.unsorted, w.rolled], [[0, 1], false]);
});
test("the card honours the engine: re-roll blocked when not allowed, unsorted dice drawn, forced rules, auto-hit attack roll", async () => {
  const src = appSource();
  assert.match(src, /st\.rerollAllowed \? "Hold a die/);
  assert.match(src, /rows\.unsorted/);
  assert.match(src, /\.force = /);
  assert.match(src, /needAtk = key === "hit" && !c\.steps\.attacks\.rolled/);
  assert.match(src, /ignoreFits/);
});

/* ---------- modifier rules (core rules 02.02): characteristics first, within their limits, then the roll ---------- */
test("cover worsens BS within its limit before the +1 hit-roll modifier: BS 6+ in cover with +1 to hit needs 5+", () => {
  const h = E.attackSteps(base({ bs: 6, conds: [on("cover", { hitOn: 1 }, "Cover"), on("a", { hit: 1 }, "A")] })).hit;
  assert.equal(h.need, 5);
});
test("save-roll modifiers are not capped at ±1 (only hit and wound rolls are)", () => {
  const s = E.attackSteps(base({ saveOn: 5, conds: [on("a", { save: 1 }, "A"), on("b", { save: 1 }, "B")] })).save;
  assert.deepEqual([s.need, s.capped], [3, false]);
  assert.deepEqual(E.saveStep([3], { saveOn: 5, mod: 2 }).ok, [true]);
});

test("characteristic changes go in the core order and round up, whatever order the rules came in", () => {
  assert.equal(E.modifyCharacteristic(2, [{ op: "add", v: 1 }, { op: "mul", v: 2 }]), 5);
  assert.equal(E.modifyCharacteristic(5, [{ op: "div", v: 2 }]), 3);
  assert.equal(E.modifyCharacteristic(3, [{ op: "set", v: 0 }, { op: "add", v: 2 }]), 0);
  assert.equal(E.modifyCharacteristic(null, [{ op: "add", v: 1 }]), null);
});
test("limits hold after every change: A, S and D at least 1; AP no worse than 0", () => {
  assert.equal(E.modifyCharacteristic(1, [{ op: "sub", v: 1 }], E.RULESET.limits.D), 1);
  assert.equal(E.modifyCharacteristic(0, [{ op: "sub", v: 1 }], E.RULESET.limits.AP), 0); // pen 0 worsened stays 0
  assert.equal(E.modifyCharacteristic(1, [{ op: "add", v: 1 }], E.RULESET.limits.AP), 2); // AP -1 improved by 1 is -2
});

/* ---------- characteristics: the weapon's A, S, AP and D, changed by rules, feed each step ---------- */
const wpn = (x = {}) => ({ A: "2", S: "4", AP: "-1", D: "1", instances: 3, bonus: 0, ...x });
const ch = (id, chars, label = id) => ({ id, label, on: true, effect: { chars } });
test("+1 A adds one attack per model firing; +2 S changes the wound target; +1 AP worsens the armour save", () => {
  const s = E.attackSteps(base({ weapon: wpn(), target: { T: 5, Sv: 3, invuln: null },
    conds: [ch("a", { A: [{ op: "add", v: 1 }] }), ch("s", { S: [{ op: "add", v: 2 }] }), ch("p", { AP: [{ op: "add", v: 1 }] })] }));
  assert.equal(s.hit.count, 9);
  assert.deepEqual([s.wound.need, s.wound.char.value], [3, 6]);
  assert.deepEqual([s.save.need, s.save.char.value], [5, 2]);
});
test("an invulnerable save ignores AP", () => {
  const s = E.attackSteps(base({ weapon: wpn({ AP: "-3" }), target: { T: 4, Sv: 3, invuln: 4 }, conds: [ch("p", { AP: [{ op: "add", v: 1 }] })] }));
  assert.equal(s.save.need, 4);
});
test("dice Attacks get the change per rolled instance; dice Damage per roll, never below 1", () => {
  const s = E.attackSteps(base({ weapon: wpn({ A: "D6", D: "D3", instances: 2, rolledA: [3, 5] }), target: { T: 4, Sv: 7, invuln: null },
    conds: [ch("a", { A: [{ op: "add", v: 1 }] }), ch("d", { D: [{ op: "sub", v: 1 }] })],
    dice: { hit: [6, 6, 6, 6, 6, 6, 6, 6, 6, 6], wound: [6, 6, 6, 6, 6, 6, 6, 6, 6, 6], damage: [1, 3, 2, 1, 1, 1, 1, 1, 1, 1] } }));
  assert.equal(s.hit.count, 10);
  assert.deepEqual(s.damage.perWound.slice(0, 3), [1, 2, 1]);
});
test("a weapon characteristic of N/A is never changed", () => {
  const s = E.attackSteps(base({ weapon: wpn({ S: "N/A" }), target: { T: 4, Sv: 3, invuln: null }, conds: [ch("s", { S: [{ op: "add", v: 2 }] })] }));
  assert.equal(s.wound.char?.value ?? null, null);
});
test("each change shows on its step as a sum: base, the rules' parts, the value", () => {
  const s = E.attackSteps(base({ weapon: wpn(), target: { T: 4, Sv: 3, invuln: null }, conds: [ch("d", { D: [{ op: "add", v: 1 }] }, "Rule D")] }));
  assert.deepEqual(s.damage.char, { key: "D", base: 1, parts: [{ label: "Rule D", op: "add", v: 1 }], value: 2 });
  assert.equal(s.hit.char, null);
});
test("the app passes the weapon and target characteristics and draws their sums", async () => {
  const src = appSource();
  assert.match(src, /weapon: \{ A: A\.w\.A/);
  assert.match(src, /\.char\b/);
  assert.match(src, /rulesBox\("damage"\)/);
});
test("a typed unsaved count still gets the Damage changes", () => {
  const s = E.attackSteps(base({ weapon: wpn(), target: { T: 4, Sv: 3, invuln: null }, over: { unsaved: 3 }, conds: [ch("d", { D: [{ op: "add", v: 1 }] })] }));
  assert.deepEqual(s.damage.perWound, [2, 2, 2]);
});
test("AP written as 1 or with a true minus sign is still AP -1", () => {
  for (const AP of ["1", "−1", "-1"]) assert.equal(E.attackSteps(base({ weapon: wpn({ AP }), target: { T: 4, Sv: 3, invuln: null } })).save.need, 4, AP);
});
test("the app hides hit-roll rules for a weapon that hits automatically, and its next button carries the hits on", async () => {
  const src = appSource();
  assert.match(src, /weaponOptions\(\{ melee: !!opts\.melee, autoHit: /);
  assert.match(src, /E\.stepButton\(c\.steps, key, \{ has, autoHit: auto \}\)/);
});

test("a step with dice to roll and none rolled offers to roll them on its main button", () => {
  const s = E.attackSteps(base({ attacks: 6 }));
  assert.deepEqual(E.stepButton(s, "hit"), { label: "Roll 6 to hit ▸", act: "roll", disabled: false });
  // A weapon that hits automatically: the hit step carries the hits on, and the wound step then rolls them.
  const auto = E.attackSteps(base({ autoHit: true, attacks: 6 }));
  assert.deepEqual(E.stepButton(auto, "hit", { autoHit: true }), { label: "6 wound rolls ▸", act: "next", disabled: false });
  assert.deepEqual(E.stepButton(auto, "wound"), { label: "Roll 6 to wound ▸", act: "roll", disabled: false });
  // Once rolled, the button names what it carries to the next step and moves there without rolling.
  const rolled = E.attackSteps(base({ dice: { hit: [1, 4, 4, 5, 6, 6], wound: [1, 4, 4, 5, 6] } }));
  assert.deepEqual(E.stepButton(rolled, "hit", { has: true }), { label: "5 wound rolls ▸", act: "next", disabled: false });
  assert.deepEqual(E.stepButton(rolled, "wound", { has: true }), { label: "4 saves ▸", act: "next", disabled: false });
  // No save possible: nothing to roll, the button carries the wounds on as injuries.
  const noSave = E.attackSteps(base({ saveOn: 7, dice: { hit: [6, 6], wound: [6, 6] } }));
  assert.deepEqual(E.stepButton(noSave, "save"), { label: "2 injuries ▸", act: "next", disabled: false });
  const one = E.attackSteps(base({ dice: { hit: [6], wound: [6], save: [1] } }));
  assert.deepEqual(E.stepButton(one, "save", { has: true }), { label: "1 injury ▸", act: "next", disabled: false });
  // Attack count not known yet: nothing to roll, and the button waits.
  const unknown = E.attackSteps(base({ attacks: null }));
  assert.equal(E.stepButton(unknown, "hit").disabled, true);
});

test("the steps report the changed Strength and the targets before modifiers, for the log", () => {
  const s = E.attackSteps(base({ conds: [on("s", { chars: { S: [{ op: "add", v: 2 }] } })], weapon: { A: 6, S: 4, AP: 0, D: 1 }, target: { T: 5, Sv: 3 } }));
  assert.deepEqual([s.wound.S, s.wound.base, s.save.base], [6, 3, 3]);
});

test("the save step says when the invulnerable save set the number", () => {
  const inv = E.attackSteps(base({ weapon: { A: 6, S: 4, AP: -3, D: 1 }, target: { T: 4, Sv: 3, invuln: 5 } })).save;
  assert.deepEqual([inv.need, inv.invuln], [5, true]);
  const arm = E.attackSteps(base({ weapon: { A: 6, S: 4, AP: -1, D: 1 }, target: { T: 4, Sv: 3, invuln: 5 } })).save;
  assert.deepEqual([arm.need, arm.invuln], [4, false]);
});

test("a typed unsaved count below the critical-wound mortal count caps the mortal wounds at it", () => {
  const s = E.attackSteps(base({ over: { attacks: 3, woundRolls: 3, dev: 3, saveRolls: 0, unsaved: 2 }, damage: "2" }));
  assert.deepEqual([s.damage.dev, s.damage.failed, s.damage.split.dev.length, s.damage.split.saves.length], [2, 0, 2, 0]);
});

test("the wound step shows the Toughness as a sum when rules change it, and wounds against the changed Toughness", () => {
  const s = E.attackSteps(base({ conds: [on("t", { chars: { T: [{ op: "add", v: 1 }] } }, "Thick Hide")], weapon: { A: 6, S: 4, AP: 0, D: 1 }, target: { T: 4, Sv: 3 } })).wound;
  assert.deepEqual([s.T, s.charT?.base, s.charT?.value, s.base], [5, 4, 5, 5]);
  const none = E.attackSteps(base({ weapon: { A: 6, S: 4, AP: 0, D: 1 }, target: { T: 4, Sv: 3 } })).wound;
  assert.deepEqual([none.T, none.charT], [4, null]);
});

test("the log records Toughness as changed", async () => {
  const src = appSource();
  assert.match(src, /T: c\.steps\.wound\.T \?\? A\.setup\.T/);
});

/* ---------- saves per allocation group ---------- */
const grp = (id, n, W, Sv, invuln = null, x = {}) => ({ id, label: id, character: false, W, Sv, invuln, wounded: false,
  models: Array.from({ length: n }, (_, i) => ({ unit: id, mid: i + 1, wounds: W, max: W })), ...x });
const alloc05 = () => ({ groups: [grp("E", 2, 1, 2, 4), grp("D", 5, 1, 3, 5), grp("F", 1, 3, 2, 4, { character: true })], order: ["E", "D", "F"], precision: null });
const grouped = (x = {}) => base({ weapon: { A: 5, S: 4, AP: -1, D: x.D ?? 1, instances: 1 }, target: { T: 3, Sv: 2, invuln: 4 }, alloc: alloc05(),
  over: { attacks: 5, woundRolls: 5, saveRolls: 5 }, dice: { save: x.save ?? [6, 3, 1, 4, 1], damage: x.damage }, damage: String(x.D ?? 1) });

test("with groups, the save step resolves each die against its group and the damage step lists the hits", () => {
  const s = E.attackSteps(grouped());
  assert.deepEqual(s.save.groups.map((g) => [g.id, g.need]), [["E", 3], ["D", 4], ["F", 3]]);
  assert.equal(s.save.resolution.hits.length, 3);
  assert.deepEqual([s.save.rolled, s.save.decided.n, s.save.rows.miss.length, s.save.rows.hit.length], [true, 3, 3, 2]);
  assert.deepEqual([s.damage.hits.length, s.damage.dealt, s.damage.pending], [3, 3, null]);
});

test("changing a save die after the damage was rolled recomputes the hits from the same damage dice", () => {
  const a = E.attackSteps(grouped({ D: "D6", damage: [2, 3, 4] })), b = E.attackSteps(grouped({ D: "D6", damage: [2, 3, 4], save: [6, 6, 1, 4, 1] }));
  assert.deepEqual(a.damage.hits.map((h) => h.unit), ["E", "E", "D"]);
  assert.deepEqual(b.damage.hits.map((h) => h.unit), ["E", "E"]);
  assert.equal(a.damage.perWound[0], 2);
  assert.equal(b.damage.perWound[0], 2);
});

test("without groups the save step is unchanged", () => {
  const s = E.attackSteps(base({ over: { attacks: 2, woundRolls: 2, saveRolls: 2 }, dice: { save: [1, 6] } }));
  assert.deepEqual([s.save.need, s.save.decided.n, s.save.resolution, s.damage.hits], [4, 1, undefined, undefined]);
});

test("each group's save target is known before the dice are rolled, and each sorted die keeps its place in the roll", () => {
  const before = E.attackSteps(base({ weapon: { A: 5, S: 4, AP: -1, D: 1, instances: 1 }, target: { T: 3, Sv: 2, invuln: 4 }, alloc: alloc05(), over: { attacks: 5, woundRolls: 5, saveRolls: 5 } }));
  assert.deepEqual(before.save.groups.map((g) => g.need), [3, 4, 3]);
  const after = E.attackSteps(grouped());
  assert.deepEqual(after.save.sorted.map((x) => [x.at, x.die]), [[2, 1], [4, 1], [1, 3], [3, 4], [0, 6]]);
});

test("the card passes the target's groups to the engine and has an order picker", async () => {
  const src = appSource();
  assert.match(src, /alloc: allocFor\(A\)/);
  assert.match(src, /picking\.orderPick/);
  assert.equal(E.allocationGroups([{ id: 1, name: "X", models: [{ mid: 1 }] }], () => null), null); // no datasheet: one save target, as before
});

test("the Damage step applies the resolved hits directly, with no second picker", async () => {
  const src = appSource();
  assert.match(src, /function applyHits\(A\)[\s\S]{0,600}act\(\{ type: "attack", unit: [^,]+, hits: /);
});

test("moving to the next step never rolls its dice: the player rolls them there", async () => {
  const src = appSource();
  assert.doesNotMatch(src, /attackRoll\(A, nk\)/);
});

test("with groups, the save dice are rolled when any group can save, even if the first group can't", () => {
  const a = { groups: [grp("G", 3, 1, 5), grp("C", 1, 4, 3, 4, { character: true })], order: ["G", "C"], precision: null };
  const s = E.attackSteps(base({ weapon: { A: 3, S: 4, AP: -3, D: 1, instances: 1 }, target: { T: 3, Sv: 5 }, alloc: a, over: { attacks: 3, woundRolls: 3, saveRolls: 3 } }));
  assert.deepEqual([s.save.need, s.save.count], [4, 3]);
  const rolled = E.attackSteps(base({ weapon: { A: 3, S: 4, AP: -3, D: 1, instances: 1 }, target: { T: 3, Sv: 5 }, alloc: a, over: { attacks: 3, woundRolls: 3, saveRolls: 3 }, dice: { save: [1, 2, 6] } }));
  assert.equal(rolled.save.need, 4); // still the best target, not the first group's "no save"
});

test("for the log, a grouped attack reports the damage each model lost and only the dice it used", () => {
  const s = E.attackSteps(grouped({ D: "D3", damage: [3, 2, 1, 3, 3] }));
  assert.deepEqual(s.damage.logged, { damage: [1, 1, 1], mortal: 0, dmgDice: [3, 2, 1], ignoreDice: [] });
});

test("without groups, modifiers change the armour save but never the invulnerable save", () => {
  const s = E.attackSteps(base({ weapon: { A: 2, S: 4, AP: -3, D: 1, instances: 1 }, target: { T: 4, Sv: 3, invuln: 4 }, adj: { save: 1 } })).save;
  assert.equal(s.need, 4);
  const easier = E.attackSteps(base({ weapon: { A: 2, S: 4, AP: -1, D: 1, instances: 1 }, target: { T: 4, Sv: 3, invuln: 4 }, adj: { save: -1 } })).save;
  assert.equal(easier.need, 3); // armour 4+ made one easier beats the 4++
});

test("any unit can be picked to shoot in any turn (reactive shooting such as overwatch)", async () => {
  const src = appSource();
  assert.doesNotMatch(src, /if \(!hit \|\| hit\.side !== gs\(\)\.turn\?\.active\) return;/);
  assert.match(src, /dataset\?\.act !== "shoot"[\s\S]{0,200}enterTargeting\(u\)/, "Shoot… in the unit menu starts targeting in any phase");
  assert.doesNotMatch(src, /inShooting\(\)/); // not only in the Shooting phase: overwatch comes in Movement and Charge
  assert.match(src, /const inBattle = \(\) => !!gs\(\)\.turn\?\.started;/);
});

test("a switched-on rule that denies cover cancels the cover penalty", () => {
  const cover = { ...on("cover", { hitOn: 1 }, "Cover"), id: "cover" };
  assert.equal(E.attackSteps(base({ conds: [cover] })).hit.need, 5);
  assert.equal(E.attackSteps(base({ conds: [cover, on("opt:ignoreCover", { ignoreCover: true }, "No cover")] })).hit.need, 4);
  const opt = [...E.weaponOptions({}).likely, ...E.weaponOptions({}).others].find((x) => x.id === "opt:ignoreCover");
  assert.deepEqual(opt.effect, { ignoreCover: true });
});

test("the attack log marks dropped dice as dropped, not as dice that counted", () => {
  const st = { units: [{ id: 1, name: "Gunners" }, { id: 2, name: "Target" }] };
  const e = { kind: "attack", attacker: 1, target: 2, weapon: "Gun", hits: [1, 4, 6, 5], hitDrop: [3], hitNeed: 4, hitCount: 2, attacks: 3 };
  assert.match(E.entryText(e, st), /\[1, 4, 6, \(5 dropped\)\]/);
});

test("the card logs each step's dropped dice", async () => {
  const src = appSource();
  assert.match(src, /hitDrop: drops\("hit"\)/);
});

test("the Damage value can be typed over on the Damage step, as a number or dice", async () => {
  const src = appSource();
  assert.equal((src.match(/"Damage ", typedDamage\(\)/g) || []).length, 2); // both damage views
  assert.match(src, /E\.parseDice\(v\)/);
});

test("the card works from the weapon's and the target's characteristics as the datasheets give them", async () => {
  const src = appSource();
  for (const re of [/S: A\.w\.S/, /T: A\.setup\.T/, /A: A\.w\.A/, /instances: A\.setup\.instances/,
    /AP: A\.w\.AP/, /Sv: A\.setup\.Sv/, /invuln: A\.setup\.invuln/]) assert.match(src, re);
  assert.doesNotMatch(src, /class: "ac-st"/);
});

test("a typed Strength or Toughness sets the wound target", () => {
  const s = E.attackSteps(base({ weapon: { A: 2, S: 8, AP: 0, D: 1 }, target: { T: 4, Sv: 3 } })).wound;
  assert.equal(s.need, 2); // the typed numbers reach the engine as the weapon's S and the target's T
});

test("the allocation order is declared before the save rolls, and models are chosen on the board after them", async () => {
  const src = appSource();
  assert.match(src, /const declared = Array\.isArray\(A\.save\) && A\.save\.length > 0/);
  assert.match(src, /picking\.modelPick/);
  assert.match(src, /prefer: A\.alloc\.prefer \|\| \[\]/);
});

test("the app lays the game's corrections over the datasheets it loaded", () => {
  assert.ok(appSource().includes("E.correctSheets(sheetsRaw"));
});

test("every render re-reads the game's corrections, so local undo and redo restore them (source check)", () => {
  const src = appSource();
  assert.ok(/window\.render = function \(\) \{[^\n]*syncCorrections\(\);[^\n]*baseRender\(\)/.test(src));
  assert.ok(/function syncCorrections\(\)[^\n]*fixesKey[^\n]*applySheets\(\)/.test(src));
});

/* ---------- the Hit and Wound tabs: start numbers, rule rows and the generic modifiers ---------- */
const gen = (step, id, n = 1) => ({ ...E.genericModifiers(step).find((g) => g.id === id), id: id + "#" + n, on: true });
test("+1 BS makes BS one better and is not capped; +1 to hit is capped at one", () => {
  const bs = E.attackSteps(base({ bs: 4, conds: [gen("hit", "gen:bs+1", 1), gen("hit", "gen:bs+1", 2)] })).hit;
  assert.deepEqual([bs.need, bs.capped], [2, false]);
  const hit = E.attackSteps(base({ bs: 4, conds: [gen("hit", "gen:hit+1", 1), gen("hit", "gen:hit+1", 2)] })).hit;
  assert.deepEqual([hit.need, hit.capped], [3, true]);
  assert.equal(E.attackSteps(base({ bs: 2, conds: [gen("hit", "gen:bs+1"), gen("hit", "gen:hit+1")] })).hit.need, 2, "never better than 2+");
  assert.equal(E.attackSteps(base({ bs: 6, conds: [gen("hit", "gen:bs-1"), gen("hit", "gen:hit-1")] })).hit.need, 6, "never worse than 6+");
});
test("+1 S and +1 T change the wound table", () => {
  const at = (conds) => E.attackSteps(base({ weapon: { A: 2, S: 4, AP: 0, D: 1, instances: 1 }, target: { T: 4, Sv: 3 }, conds })).wound;
  assert.equal(at([]).need, 4);
  const s = at([gen("wound", "gen:s+1")]);
  assert.deepEqual([s.need, s.S, s.char?.value], [3, 5, 5]);
  const t = at([gen("wound", "gen:t+1")]);
  assert.deepEqual([t.need, t.T, t.charT?.value], [5, 5, 5]);
  assert.equal(at([gen("wound", "gen:wound+1", 1), gen("wound", "gen:wound+1", 2)]).need, 3, "wound-roll modifiers count at most +1");
  assert.equal(at([gen("wound", "gen:s-1"), gen("wound", "gen:t-1")]).need, 4);
});
test("the Hit and Wound tabs change only through rules and + others: no typed target and no − / + on them", () => {
  const src = appSource();
  assert.ok(src.includes('"+ others"'));
  assert.match(src, /E\.genericModifiers\(/);
  const from = (a, b) => src.slice(src.indexOf(a), src.indexOf(b, src.indexOf(a)));
  const lines = from("const startLine = ", "// The Save step's allocation groups");
  assert.ok(lines.length > 200, "the start and result lines are found");
  assert.doesNotMatch(lines, /typed\(|ac-box|A\.(?:set|adj)\b|btn\("[−+]"/);
  assert.match(lines, /holdable|shown\(/, "the start numbers are datasheet values a long press corrects");
  assert.match(src, /key === "save" \? targetLine\(/, "the typed target stays on the Save tab only");
  assert.doesNotMatch(src, /A\.stat\b/, "nothing types the characteristics any more");
});
test("in melee the generic modifiers and the rule rows speak of WS, not BS", () => {
  assert.deepEqual(E.genericModifiers("hit", { melee: true }).map((g) => g.label).slice(0, 2), ["+1 WS", "−1 WS"]);
  assert.deepEqual(E.genericModifiers("hit").map((g) => g.label).slice(0, 2), ["+1 BS", "−1 BS"]);
  const src = appSource();
  assert.match(src, /E\.genericModifiers\(key, \{ melee: !!A\.opts\.melee \}\)/);
  assert.match(src, /const ruleFx = \(c, skill = "BS"\)/);
  assert.doesNotMatch(src, /player's changes to them are in A\.set and A\.adj/, "the stale comment is gone");
});

/* ---------- the d6 dice area on the Hit and Wound tabs ---------- */
test("an unrolled die counts toward the step's dice but not its results", () => {
  const s = E.attackSteps(base({ attacks: 3, dice: { hit: [6, null, 2] } }));
  assert.deepEqual([s.hit.unrolled, s.hit.short, s.hit.dropped], [1, 0, []], "the null fills a place in the count");
  assert.deepEqual(s.hit.rows, { miss: [2], hit: [], crit: [0] }, "only rolled dice are sorted");
  assert.equal(s.hit.rolled, false, "the step waits for its unrolled die");
  assert.deepEqual([s.hit.toRoll.n, s.wound.count], [0, 0], "nothing carries on until it is rolled");
  // More places than dice: the step is short as well; an unrolled die is never taken as surplus.
  const short = E.attackSteps(base({ attacks: 4, dice: { hit: [6, null] } })).hit;
  assert.deepEqual([short.unrolled, short.short], [1, 2]);
  const over = E.attackSteps(base({ attacks: 2, dice: { hit: [6, null, 3] } })).hit;
  assert.deepEqual([over.unrolled, over.dropped], [1, [0]]);
  // Once every die is rolled the step counts as before.
  const done = E.attackSteps(base({ attacks: 3, dice: { hit: [6, 5, 2] } })).hit;
  assert.deepEqual([done.unrolled, done.rolled, done.toRoll.n], [0, true, 2]);
  // On the wound step too.
  const w = E.attackSteps(base({ dice: { hit: [6, 6], wound: [null, 5] } })).wound;
  assert.deepEqual([w.unrolled, w.rolled, w.rows.hit], [1, false, [1]]);
  // The main button rolls the unrolled dice, even once some are rolled.
  assert.deepEqual(E.stepButton(E.attackSteps(base({ attacks: 3, dice: { hit: [6, null, 2] } })), "hit", { has: true }), { label: "Roll 1 to hit ▸", act: "roll", disabled: false });
  assert.deepEqual(E.stepButton(E.attackSteps(base({ attacks: 4, dice: { hit: [6, null] } })), "hit", { has: true }).label, "Roll 3 to hit ▸");
});
test("the next button carries automatic wounds and mortal wounds", () => {
  const s = E.attackSteps(base({ conds: [on("y", { critAutoWound: true }), on("m", { critMortals: true })], dice: { hit: [4, 4, 4, 6], wound: [2, 6, 4] } }));
  assert.deepEqual(E.stepButton(s, "hit", { has: true }), { label: "3 wound rolls + 1 auto-wound ▸", act: "next", disabled: false });
  assert.deepEqual(E.stepButton(s, "wound", { has: true }), { label: "2 saves + 1 mortal ▸", act: "next", disabled: false });
  const one = E.attackSteps(base({ dice: { hit: [1, 4], wound: [4] } }));
  assert.equal(E.stepButton(one, "hit", { has: true }).label, "1 wound roll ▸");
  assert.equal(E.stepButton(one, "wound", { has: true }).label, "1 save ▸");
  const many = E.attackSteps(base({ conds: [on("y", { critAutoWound: true })], dice: { hit: [4, 6, 6], wound: [4] } }));
  assert.equal(E.stepButton(many, "hit", { has: true }).label, "1 wound roll + 2 auto-wounds ▸");
  assert.equal(E.stepButton(many, "wound", { has: true }).label, "3 saves ▸", "auto-wounds join the saves");
  const mortals = E.attackSteps(base({ conds: [on("m", { critMortals: true })], dice: { hit: [4, 4, 4], wound: [6, 6, 6] } }));
  assert.equal(E.stepButton(mortals, "wound", { has: true }).label, "3 mortals ▸");
});
test("a die can be sent back once, and never under snap shooting", () => {
  assert.deepEqual(E.canSendBack({ rerolled: new Set(), index: 2, rerollAllowed: true }), { ok: true, reason: null });
  const twice = E.canSendBack({ rerolled: new Set([2]), index: 2, rerollAllowed: true });
  assert.equal(twice.ok, false);
  assert.match(twice.reason, /already been re-rolled/);
  assert.equal(E.canSendBack({ rerolled: new Set([2]), index: 1, rerollAllowed: true }).ok, true, "another die still can");
  // Snap shooting allows no hit re-rolls: the engine's step says so and the die is refused with a note.
  const snapStep = E.attackSteps(base({ conds: [on("snap", { snapShot: true })], dice: { hit: [1, 6] } })).hit;
  const snapped = E.canSendBack({ rerolled: new Set(), index: 0, rerollAllowed: snapStep.rerollAllowed });
  assert.equal(snapped.ok, false);
  assert.match(snapped.reason, /snap shooting/);
});
test("the Hit, Wound and Save tabs show the d6 area: no counters, no Re-roll dice… or Drop dice…, no − / + count", () => {
  const src = appSource();
  const from = (a, b) => src.slice(src.indexOf(a), src.indexOf(b, src.indexOf(a)));
  const parts = from("const stepParts = ", "const groupedDamage = ");
  assert.ok(parts.length > 500, "the step's parts are found");
  const rest = parts;
  assert.doesNotMatch(rest, /tally\(|rowsFor\(|btn\("[−+]"|rerollHint\(/);
  assert.match(rest, /diceArea\(A, key, st,/);
  assert.doesNotMatch(src, /diceTools/, "no Re-roll dice… or Drop dice…");
  // The dice area: d6s with a [+], a tap removes one; dragging or holding a die sends it back when the engine allows.
  assert.match(src, /E\.canSendBack\(\{ rerolled, index: i, rerollAllowed: st\.rerollAllowed \}\)/);
  assert.match(src, /holdable\(n, back\)/);
  assert.match(src, /draggable\(n, zone, back\)/);
  assert.match(src, /A\.reroll\[key\] \?\?= new Set\(\)/);
  // A roll fills the d6s in place: a die sent back keeps its first value and is logged as a re-roll.
  assert.match(src, /if \(x == null\) \{ d\[i\] = d6s\(1\)\[0\]; if \(back\.has\(i\)\) again\.push\(i\)/);
  // The roll is drawn before it is animated, so skipping the animation loses nothing.
  assert.match(src, /animated\(box, \(\) => \{ attackRoll\(A, key\);[^}]*draw\(\); \}\)/);
});
test("a tap on a rolled Hit or Wound die changes nothing: only hold or drag sends it back", () => {
  // Source check: the dice area needs the DOM, which the node tests don't load.
  const src = appSource();
  const area = src.slice(src.indexOf("export function diceArea("));
  assert.ok(area.length > 500, "the dice area is found");
  assert.doesNotMatch(area, /onTap/, "the dice area takes no tap handler");
  assert.match(area, /onclick: \(\) => toast\("Hold a die, or drag it to the d6s, to roll it again\."\)/);
  assert.doesNotMatch(src, /diceArea\(A, key, st, \{[^}]*tapDie/, "the card wires no hand edit into the dice area");
});
test("while the attacks are still to roll, the Hit tab points to the Attacks tab and waits", () => {
  // Source check: the card needs the DOM. No d6s or [+] (which would set the attacks and hide Roll attacks for good),
  // and the main button waits.
  const src = appSource();
  assert.match(src, /else if \(needAtk\) out\.push\(el\("div", \{ class: "ac-zone" \}, el\("div", \{ class: "ac-src" \}, "Roll the attacks first \(Attacks tab\)\."\)\)\);\s*else out\.push\(el\("div", \{ class: "ac-zone" \}, diceArea\(/);
  assert.match(src, /disabled: b\.disabled \|\| needAtk,/);
});

test("the Damage tab counts injuries, damage and casualties", () => {
  const src = appSource();
  assert.match(src, / per injury"/);
  assert.doesNotMatch(src, /per unsaved wound/);
  assert.match(src, /" injuries"/);
  assert.match(src, /" casualties"/);
  assert.doesNotMatch(src, /el\("span", \{\}, "Slain"\)/);
  assert.match(src, / casualties ▸"/);
});

test("a step with nothing to roll can still be carried on", () => {
  const s = E.attackSteps(base({ dice: { hit: [1, 2, 3] } }));
  assert.deepEqual(E.stepButton(s, "hit", { has: true }), { label: "0 wound rolls ▸", act: "next", disabled: false });
  assert.deepEqual(E.stepButton(s, "wound"), { label: "0 saves ▸", act: "next", disabled: false });
  assert.deepEqual(E.stepButton(s, "save"), { label: "0 injuries ▸", act: "next", disabled: false });
});

test("the Wound and Save tabs say when there is nothing to roll, and dice can still be added", () => {
  const dice = readFileSync(new URL("../js/card/dice.js", import.meta.url), "utf8");
  assert.match(dice, /key === "wound" && !st\.count \? "No hits, so no wound rolls\."/);
  assert.match(dice, /"One more die"/);
  const card = readFileSync(new URL("../js/card/card.js", import.meta.url), "utf8");
});

test("extra attacks add to the total after per-model changes", () => {
  const on = (effect) => ({ id: "x" + Math.random(), on: true, effect });
  const s = E.attackSteps(base({ attacks: null, weapon: { A: 2, S: 4, AP: 0, D: 1, instances: 3, bonus: 0 }, conds: [on({ chars: { A: [{ op: "add", v: 1 }] } }), on({ extraAttacks: 6 })] }));
  assert.deepEqual([s.attacks.count, s.attacks.extra, s.attacks.rolled, s.hit.count], [15, 6, true, 15]);
  const r = E.attackSteps(base({ attacks: null, weapon: { A: "D6", S: 4, AP: 0, D: 1, instances: 2, bonus: 0 } }));
  assert.deepEqual([r.attacks.count, r.attacks.rolled], [null, false]);
});

test("the Save tab rolls with the same dice area as Hit and Wound", () => {
  const dice = readFileSync(new URL("../js/card/dice.js", import.meta.url), "utf8");
  assert.match(dice, /const COUNT_OVER = \{ hit: "attacks", wound: "woundRolls", save: "saveRolls" \}/);
  assert.match(dice, /key === "save" && !st\.count \? "No wounds, so no saves\."/);
  assert.match(dice, /for \(const i of st\.rows\.spare \|\| \[\]\) cls\[i\] = "d-spare"/, "dice past the last model show faded");
  const card = readFileSync(new URL("../js/card/card.js", import.meta.url), "utf8");
  const parts = card.slice(card.indexOf("const stepParts = "), card.indexOf("const groupedDamage = "));
  assert.doesNotMatch(parts, /"Dice", btn\("−"/, "no − / + dice counter");
  assert.match(parts, /diceArea\(A, key, st, \{ draw, box \}\)/);
  assert.match(parts, /key === "save" && st\.sorted && st\.groups\.length > 1 \? sortedRows\(st\)/, "several groups: which group each die reached");
});

test("the Damage tab sums up injuries, damage and casualties in one line outside the scrolling list", () => {
  const card = readFileSync(new URL("../js/card/card.js", import.meta.url), "utf8");
  const dmg = card.slice(card.indexOf("const groupedDamage = "), card.indexOf("/* Applying an attack"));
  assert.doesNotMatch(dmg, /ac-tally/);
  assert.match(dmg, /const summary = \(/);
  assert.match(card, /n === 1 \? "1 injury" : n \+ " injuries"/);
  assert.match(card, /d\.count && !c\.split \? "Roll the damage first"/, "the greyed button says what it waits for");
});

test("the Damage tab always has its rules box with + others", () => {
  const card = readFileSync(new URL("../js/card/card.js", import.meta.url), "utf8");
  assert.doesNotMatch(card, /if \(A\.conds\.some\(\(x\) => onStep\(x, "damage"\)\)\)/, "shown even with no damage rule");
  assert.match(card, /key === "attacks" \|\| key === "hit" \|\| key === "wound" \|\| key === "damage" \? plusOthers/);
  assert.match(card, /c\.steps\.save\.sorted \? "Save " \+ x\.die : "No save"/, "a wound no save could stop says so");
});
