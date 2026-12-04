import { test } from "node:test";
import assert from "node:assert/strict";
import * as E from "../js/engine.js";
import { appSource } from "./app-source.js";

/* ---------- rules that change an attack: named, with the step they change, checked against the situation ---------- */
const gunwagonSheet = { abilities: [
  { kind: "damaged", name: "Damaged 6", summary: "While this model has 6 or fewer wounds remaining, its attacks get -1 to hit rolls." },
  { kind: "datasheet", name: "Rolling Armory", summary: "In your Shooting phase, this unit's ranged attacks can re-roll hit rolls of 1." }] };
const wagon = (wounds) => ({ id: 1, name: "Gun Truck 1", side: "p1", models: [{ mid: 1, wounds }], effects: [] });
const lobber = { name: "Lobber", kw: [] };

test("attackConditions: a rule whose stated conditions hold is applied, named on the step it changes", () => {
  const c = E.attackConditions({ weapon: lobber, attacker: wagon(16), attackerSheet: gunwagonSheet, target: { name: "Scouts" }, turn: { phase: "shooting", active: "p1" } });
  const ma = c.find((x) => x.source === "Rolling Armory");
  assert.equal(ma.on, true, "your Shooting phase, ranged attack: nothing left to check");
  assert.equal(ma.step, "hit");
  assert.equal(ma.summary, gunwagonSheet.abilities[1].summary);
  assert.equal(ma.when, null);
  assert.equal(E.conditionEffects(c).rerollHit, "ones");
  assert.equal(c.find((x) => x.source === "Damaged 6"), undefined, "16 wounds left: not damaged");
});

test("attackConditions: a rule for another phase, or for melee attacks, is left out", () => {
  const fight = E.attackConditions({ weapon: lobber, attacker: wagon(16), attackerSheet: gunwagonSheet, target: {}, melee: true, turn: { phase: "fight", active: "p1" } });
  assert.equal(fight.find((x) => x.source === "Rolling Armory"), undefined);
  const theirs = E.attackConditions({ weapon: lobber, attacker: wagon(16), attackerSheet: gunwagonSheet, target: {}, turn: { phase: "shooting", active: "p2" } });
  assert.equal(theirs.find((x) => x.source === "Rolling Armory"), undefined, "not your Shooting phase");
});

test("attackConditions: a Damaged unit gets its to-hit penalty on the hit step", () => {
  const c = E.attackConditions({ weapon: lobber, attacker: wagon(5), attackerSheet: gunwagonSheet, target: {}, turn: { phase: "shooting", active: "p1" } });
  const d = c.find((x) => x.source === "Damaged 6");
  assert.deepEqual([d.on, d.step, d.effect.hit], [true, "hit", -1]);
  assert.equal(E.conditionEffects(c).hit, -1);
});

test("attackConditions: a condition the engine can't check is an 'if' reminder, not applied", () => {
  const sheet = { abilities: [{ name: "Scrapper Riggers", summary: "While this unit is within range of an objective marker you control, its ranged attacks can re-roll hit rolls of 1." }] };
  const c = E.attackConditions({ weapon: lobber, attacker: wagon(16), attackerSheet: sheet, target: {}, turn: { phase: "shooting", active: "p1" } });
  const r = c.find((x) => x.source === "Scrapper Riggers");
  assert.equal(r.on, false);
  assert.match(r.when, /objective marker/);
  assert.match(r.label, /^Scrapper Riggers: re-roll hit rolls of 1/);
});

test("attackConditions: a leader's ability applies to the unit it leads; half range and target keywords are checked", () => {
  const leader = { name: "Big Boss", abilities: [{ name: "Might is Right", summary: "While this model is leading a unit, each time a model in that unit makes a melee attack, add 1 to the hit roll." }] };
  const c = E.attackConditions({ weapon: { name: "Cleaver", kw: [] }, attacker: wagon(16), target: {}, melee: true, groupSheets: [{ sheet: leader, leading: true }], turn: { phase: "fight", active: "p2" } });
  const m = c.find((x) => x.source === "Might is Right");
  assert.deepEqual([m.on, m.effect.hit], [true, 1]);
  const half = { abilities: [{ name: "Rattle", summary: "Ranged attacks made within half range get +1 to wound." }] };
  assert.equal(E.attackConditions({ weapon: lobber, attacker: wagon(16), attackerSheet: half, target: {}, halfRange: true }).find((x) => x.source === "Rattle").on, true);
  assert.equal(E.attackConditions({ weapon: lobber, attacker: wagon(16), attackerSheet: half, target: {}, halfRange: false }).find((x) => x.source === "Rattle"), undefined);
  assert.equal(E.attackConditions({ weapon: lobber, attacker: wagon(16), attackerSheet: half, target: {} }).find((x) => x.source === "Rattle").on, false, "half range unknown: a reminder");
  const anti = { abilities: [{ name: "Tank Hunters", summary: "Each time this unit makes an attack that targets a VEHICLE unit, re-roll a wound roll of 1." }] };
  const vs = (kw) => E.attackConditions({ weapon: lobber, attacker: wagon(16), attackerSheet: anti, target: { keywords: kw } }).find((x) => x.source === "Tank Hunters");
  assert.equal(vs(["VEHICLE"]).on, true);
  assert.equal(vs(["INFANTRY"]), undefined);
});

test("attackConditions: a stratagem used on the unit this phase is listed with its effect", () => {
  const c = E.attackConditions({ weapon: lobber, attacker: wagon(16), target: {}, turn: { phase: "shooting", active: "p1" },
    stratagems: [{ name: "Careen", summary: "Until the end of the phase, each time this unit makes an attack, add 1 to the hit roll." }] });
  const s = c.find((x) => x.source === "Careen");
  assert.deepEqual([s.on, s.step, s.kind], [true, "hit", "stratagem"]);
});

test("stratagemsUsedOn: the stratagems used on a unit in the current phase, with their text", () => {
  const s = { turn: { round: 2, active: "p1", phase: "shooting", started: true }, units: [], score: { p1: { cp: 3, cpByRound: {} }, p2: { cp: 0, cpByRound: {} } } };
  E.useStratagem(s, "p1", { name: "Careen", cp: 1 }, { id: 1, name: "Gun Truck 1" });
  E.useStratagem(s, "p1", { name: "Other", cp: 1 }, { id: 2, name: "Grunts" });
  s.turn.phase = "fight"; E.useStratagem(s, "p1", { name: "Later", cp: 1 }, { id: 1, name: "Gun Truck 1" }); s.turn.phase = "shooting";
  const cat = [{ name: "Careen", summary: "Add 1 to the hit roll." }];
  assert.deepEqual(E.stratagemsUsedOn(s, [1], cat), [{ name: "Careen", summary: "Add 1 to the hit roll." }]);
});

/* ---------- every roll logged with its context ---------- */
const feed = { units: [{ id: 1, name: "Big Guns", side: "p1" }, { id: 2, name: "Gunskiff 1", side: "p2" }] };
test("entryText: an attack reads with every step's target, dice and result", () => {
  const e = { kind: "attack", attacker: 1, target: 2, weapon: "Zap Gun", attacks: 2, hitNeed: 4, hits: [4, 6], hitCount: 4, hitExtra: 2,
    woundNeed: 5, wounds: [6, 2, 5, 3], woundCount: 0, dev: 2, saves: null, failed: 0, damage: [], mortal: 8, slain: 1 };
  assert.equal(E.entryText(e, feed), "Big Guns · Zap Gun → Gunskiff 1: hit 4+ [4, 6] = 4 hits (2 extra); wound 5+ [6, 2, 5, 3] = 0 wounds, 2 as mortal wounds; 8 mortal; 1 slain");
});
test("entryText: an attack that does nothing is still a full line; re-rolled dice show before and after", () => {
  const e = { kind: "attack", attacker: 1, target: 2, weapon: "Lobber", attacks: 3, hitNeed: 5, hits: [5, 2, 6], hitRe: [[0, 1]], hitCount: 2,
    woundNeed: 4, wounds: [4, 1], woundRe: [], woundCount: 1, saveNeed: 3, saves: [5], failed: 0, damage: [], mortal: 0, slain: 0 };
  assert.equal(E.entryText(e, feed), "Big Guns · Lobber → Gunskiff 1: hit 5+ [1→5, 2, 6] = 2 hits; wound 4+ [4, 1] = 1 wounds; save 3+ [5] = 0 failed; no damage");
});
test("entryText: damage dice, ignored wounds and automatic hits", () => {
  const e = { kind: "attack", attacker: 1, target: 2, weapon: "Flamer", autoHit: true, attacks: 4, hitCount: 4, woundNeed: 3, wounds: [3, 4, 5, 6], woundCount: 4,
    saveNeed: 7, saves: null, failed: 4, dmgDice: [2, 1, 3, 1], ignoreOn: 6, ignoreDice: [6, 2, 1], damage: [1, 1, 3, 1], mortal: 0, slain: 2 };
  assert.equal(E.entryText(e, feed), "Big Guns · Flamer → Gunskiff 1: automatic, 4 hits; wound 3+ [3, 4, 5, 6] = 4 wounds; no save, 4 failed; damage [2, 1, 3, 1]; Ignore wounds 6+ [6, 2, 1]; 6 damage; 2 slain");
});
test("entryText: plain dice and nerve tests", () => {
  assert.equal(E.entryText({ kind: "dice", dice: [3, 5] }, feed), "Dice: 3 + 5 = 8");
  assert.equal(E.entryText({ kind: "dice", dice: [4], d3: true }, feed), "Dice: D3 = 2");
  assert.equal(E.entryText({ kind: "dice", dice: [1, 4, 6], need: 4 }, feed), "Dice: 3 rolled, 4+ [1, 4, 6] = 2 successes");
  assert.equal(E.entryText({ kind: "nerve", name: "Grunts", dice: [2, 3], ld: 7, passed: false }, feed), "Grunts nerve test 2 + 3 = 5 vs Ld 7+: shaken");
});

/* ---------- rules for units named by keyword ---------- */
const army = [{ name: "Sky Rule", summary: "FLYER units don't count towards the reserves limit; enraged FLYER and SKIFFS get +1 to hit with ranged attacks." }];
const plain = [{ name: "Plain Rule", summary: "FLYER and SKIFFS units get +1 to hit with ranged attacks." }];
const cond = (rules, attackerKeywords) => E.attackConditions({ weapon: { name: "Gun", A: 1 }, attacker: { side: "p1", name: "A" }, target: { side: "p2" }, attackerSheet: { keywords: attackerKeywords, abilities: [] }, melee: false, attackerRules: rules });

test("a rule for named keywords leaves out an attacker that has none of them", () => {
  assert.deepEqual(cond(plain, ["INFANTRY"]).map((c) => c.label), []);
  assert.deepEqual(cond(army, ["VEHICLE", "WAGON"]).map((c) => c.label), []);
});

test("a rule for named keywords applies to an attacker with one of them", () => {
  const c = cond(plain, ["VEHICLE", "SKIFFS"]);
  assert.equal(c.length, 1);
  assert.equal(c[0].on, true);
});

test("a state the rule asks for (a word before the keyword) is left to the player to check", () => {
  const c = cond(army, ["FLYER"]);
  assert.equal(c.length, 1);
  assert.equal(c[0].on, false);
  assert.match(c[0].when, /enraged/);
});

test("a rule whose keywords name the target is not read as naming the attacker", () => {
  const r = [{ name: "Hunter", summary: "Attacks by this unit that target a MONSTER or VEHICLE unit get +1 to hit." }];
  const c = cond(r, ["INFANTRY"]);
  assert.equal(c.length, 1);
  assert.match(c[0].when, /target is MONSTER or VEHICLE/);
});

/* ---------- re-rolling chosen dice ---------- */
test("rerollDie re-rolls one chosen die, keeps the first roll, and refuses a die already re-rolled", () => {
  let r = E.rerollDie({ dice: [1, 4, 2], first: null, re: [] }, 2, 6);
  assert.deepEqual(r, { dice: [1, 4, 6], first: [1, 4, 2], re: [2] });
  r = E.rerollDie(r, 0, 5);
  assert.deepEqual(r, { dice: [5, 4, 6], first: [1, 4, 2], re: [2, 0] });
  assert.equal(E.rerollDie(r, 2, 3), null, "a die is re-rolled at most once");
});

test("the attack log shows re-rolled saves as before → after", () => {
  const line = E.entryText({ kind: "attack", attacker: 1, target: 2, weapon: "Gun", attacks: 1, hits: [5], hitCount: 1, wounds: [5], woundCount: 1, saves: [2], saveRe: [[0, 1]], saveOn: 3, saveNeed: 3, failed: 1, damage: [1] }, { units: [] });
  assert.match(line, /save 3\+ \[1→2\]/);
});

/* ---------- weapon rules the player can switch on ---------- */
test("weaponOptions offers the common weapon rules for this kind of attack, off, and the rest under others", () => {
  const ranged = E.weaponOptions({ weapon: { name: "Gun", keywords: "" }, melee: false, targetKeywords: ["INFANTRY", "FLY"] });
  const ids = (xs) => xs.map((c) => c.id);
  assert.deepEqual(ids(ranged.likely), ["opt:critAutoWound", "opt:critExtraHits", "opt:critMortals", "opt:woundReroll", "opt:stationaryHit", "opt:ignoreCover"]);
  assert.ok(ranged.likely.every((c) => c.on === false && c.step));
  assert.ok(ids(ranged.others).includes("opt:critWoundsVs:INFANTRY"), "a critical-wounds rule for each of the target's keywords");
  assert.ok(ids(ranged.others).includes("opt:critExtraHits:2"));
  const melee = E.weaponOptions({ weapon: { name: "Claw" }, melee: true, targetKeywords: [] });
  assert.ok(ids(melee.likely).includes("opt:chargeWound") && !ids(melee.likely).includes("opt:stationaryHit"));
});

test("weaponOptions leaves out a rule the attack already has", () => {
  const have = [{ id: "critMortals" }, { id: "critExtraHits" }];
  const o = E.weaponOptions({ weapon: { name: "Gun" }, melee: false, targetKeywords: [], have });
  assert.ok(!o.likely.some((c) => c.id === "opt:critMortals" || c.id === "opt:critExtraHits"));
});

test("a critical-wounds rule switched on lowers the critical wound roll", () => {
  const o = E.weaponOptions({ weapon: { name: "Gun" }, melee: false, targetKeywords: ["INFANTRY"] });
  const c = o.others.find((x) => x.id === "opt:critWoundsVs:INFANTRY");
  assert.equal(E.conditionEffects([{ ...c, on: true }]).critWound, 4);
  assert.equal(E.conditionEffects([c]).critWound, null);
});

test("a rule whose effect comes from a D6 table is offered off, to switch on when the roll gives it", () => {
  const r = [{ name: "Wild Gadgets", summary: "In your Shooting phase, when a unit's ranged attacks all target one enemy unit, roll one D6: 1 the target gets a 4+ invulnerable save; 2-3 another enemy unit within 3\" suffers D3 mortal wounds; 4 those attacks get +1 to hit rolls; 5 the target loses cover; 6 the target has -1 Toughness." }];
  const c = E.attackConditions({ weapon: { name: "Gun" }, attacker: { side: "p1" }, target: { side: "p2" }, attackerSheet: { keywords: ["GADGETEER"], abilities: [] }, melee: false, attackerRules: r, turn: { phase: "shooting", active: "p1", started: true } });
  assert.equal(c.length, 2); // the +1 to hit row and the -1 Toughness row
  assert.ok(c.every((x) => !x.on && /roll/.test(x.when)));
});

/* ---------- cover and snap shooting are conditions; a stratagem the other side used reaches its unit's attack ---------- */
test("cover is a condition that worsens the hit target by one, outside the modifier cap", () => {
  const c = E.attackConditions({ weapon: { name: "W", BS: "4+" }, attacker: {}, target: {}, cover: true });
  const cover = c.find((x) => x.id === "cover");
  assert.deepEqual([cover.on, cover.step, cover.effect], [true, "hit", { hitOn: 1 }]);
  assert.equal(E.conditionEffects(c).hitOn, 1);
});
test("snap shooting from a stratagem's bracketed keyword is a hit-step condition", () => {
  E.setVocabulary({ keywords: { "SNAP X": { effect: "snapShot" } } });
  try {
    assert.deepEqual(E.ruleAttackEffect("Shoot with [SNAP X] at one target."), { snapShot: true });
    assert.equal(E.conditionStep({ snapShot: true }), "hit");
    assert.equal(E.conditionEffects([{ on: true, effect: { snapShot: true } }]).snapShot, true);
  } finally { E.setVocabulary(null); }
});
test("snap shooting can be switched on by hand for a ranged attack", () => {
  assert.ok(E.weaponOptions({ melee: false }).others.some((o) => o.id === "opt:snapShot"));
  assert.ok(!E.weaponOptions({ melee: true }).others.some((o) => o.id === "opt:snapShot"));
});
test("attackSetup reports the unmodified BS next to the cover-adjusted hitOn", () => {
  const s = E.attackSetup({ name: "W", A: "2", BS: "4+", S: "4", AP: "0", D: "1" }, null, null, { cover: true });
  assert.deepEqual([s.bs, s.hitOn], [4, 5]);
});
test("a stratagem the other side used on its own unit this phase reaches that unit's attack", () => {
  const s = { turn: { round: 2, active: "p1", phase: "movement", started: true }, units: [], score: { p1: { cp: 3, cpByRound: {} }, p2: { cp: 3, cpByRound: {} } } };
  E.useStratagem(s, "p2", { name: "Watch", cp: 1 }, { id: 7, name: "Guards" });
  assert.deepEqual(E.stratagemsUsedOn(s, [7], [{ name: "Watch", summary: "S" }]), [{ name: "Watch", summary: "S" }]);
});
test("a stratagem used in one player's turn does not carry into the other player's turn of the same round", () => {
  const s = { turn: { round: 2, active: "p1", phase: "fight", started: true }, units: [], score: { p1: { cp: 3, cpByRound: {} }, p2: { cp: 3, cpByRound: {} } } };
  E.useStratagem(s, "p1", { name: "Hard", cp: 1 }, { id: 1, name: "Grunts" });
  s.turn.active = "p2";
  assert.deepEqual(E.stratagemsUsedOn(s, [1], [{ name: "Hard", summary: "S" }]), []);
});

/* ---------- characteristic changes and D6 tables ---------- */
test("characteristic changes are read from rule text", () => {
  assert.deepEqual(E.ruleAttackEffect("Its attacks get +1 Attacks.").chars, { A: [{ op: "add", v: 1 }] });
  assert.deepEqual(E.ruleAttackEffect("Weapons have +1 AP and +2 Strength.").chars, { AP: [{ op: "add", v: 1 }], S: [{ op: "add", v: 2 }] });
  assert.deepEqual(E.ruleAttackEffect("Halve the Damage characteristic of that attack.").chars, { D: [{ op: "div", v: 2 }] });
  assert.equal(E.conditionStep({ chars: { S: [{ op: "add", v: 2 }] } }), "wound");
});
test("a D6 table becomes one switch per row the engine can apply, each off until the roll gives it", () => {
  const rule = { name: "Rule A", summary: "When this unit is selected to shoot, roll one D6: 1-2 +1 Attacks; 3-4 +2 Strength; 5-6 +1 AP. If you rolled two D6, it makes a hazard roll." };
  const c = E.attackConditions({ weapon: { name: "W", BS: "4+" }, attacker: {}, target: {}, attackerRules: [rule] });
  const rows = c.filter((x) => x.id.startsWith("text:Rule A:row:"));
  assert.deepEqual(rows.map((x) => [x.id.split(":row:")[1], x.on, x.step, x.when]),
    [["1-2", false, "attacks", "the D6 roll gives 1-2"], ["3-4", false, "wound", "the D6 roll gives 3-4"], ["5-6", false, "save", "the D6 roll gives 5-6"]]);
  assert.equal(c.filter((x) => x.source === "Rule A" && !x.id.includes(":row:")).length, 0);
});
test("a table row the engine can't apply is left out; the others still appear", () => {
  const rule = { name: "Rule B", summary: "In your Shooting phase, roll one D6: 1 the target gains a 4+ invulnerable save; 2-3 another enemy unit suffers D3 mortal wounds; 4 those attacks get +1 to hit rolls; 6 the target has -1 Toughness." };
  const c = E.attackConditions({ weapon: { name: "W", BS: "4+" }, attacker: {}, target: {}, attackerRules: [rule] });
  assert.deepEqual(c.filter((x) => x.source === "Rule B").map((x) => x.id.split(":row:")[1]), ["4", "6"]);
});
test("a plain +1 Strength rule is switched on; the switched-on changes reach conditionEffects with their rule's label", () => {
  const c = E.attackConditions({ weapon: { name: "W", BS: "4+" }, attacker: {}, target: {}, attackerRules: [{ name: "Rule C", summary: "Weapons equipped by this unit have +1 Strength." }] });
  const s = c.find((x) => x.source === "Rule C");
  assert.deepEqual([s.on, s.step], [true, "wound"]);
  assert.deepEqual(E.conditionEffects(c).chars.S, [{ op: "add", v: 1, label: s.label }]);
});
test("a target's rule that halves the Damage of attacks against it is a damage-step condition", () => {
  const c = E.attackConditions({ weapon: { name: "W", BS: "4+" }, attacker: {}, target: { name: "T" }, targetSheet: { abilities: [{ name: "Rule D", summary: "Each time an attack is allocated to this model, halve the Damage characteristic of that attack." }] } });
  const d = c.find((x) => x.source === "Rule D");
  assert.deepEqual([d.on, d.step, d.effect.chars], [true, "damage", { D: [{ op: "div", v: 2 }] }]);
});
test("a table whose lead-in has a second colon keeps every row", () => {
  const rule = { name: "Rule E", summary: "In your Shooting phase or the Fight phase, when a friendly WALKER unit is selected to attack, you can roll one D6 or two D6 (re-roll duplicates until they differ): its attacks get the bonus for each die: 1-2 +1 Attacks; 3-4 +2 Strength; 5-6 +1 AP. If you rolled two D6, the unit makes one hazard roll once it has attacked." };
  const c = E.attackConditions({ weapon: { name: "W", BS: "4+" }, attacker: {}, target: {}, attackerRules: [rule] });
  assert.deepEqual(c.filter((x) => x.source === "Rule E").map((x) => x.id.split(":row:")[1]), ["1-2", "3-4", "5-6"]);
});
test("a Damage change for attacks against a unit applies to attacks on it, never to that unit's own attacks", () => {
  const guard = { name: "Rule F", summary: "-1 Damage to attacks against it." };
  const own = E.attackConditions({ weapon: { name: "W", WS: "3+" }, attacker: {}, target: {}, melee: true, stratagems: [guard] });
  assert.equal(own.filter((x) => x.source === "Rule F").length, 0);
  const halve = { name: "Rule D", summary: "Each time an attack is allocated to this model, halve the Damage characteristic of that attack." };
  assert.equal(E.attackConditions({ weapon: { name: "W" }, attacker: {}, target: {}, attackerSheet: { abilities: [halve] } }).filter((x) => x.source === "Rule D").length, 0);
  const boost = { name: "Rule G", summary: "This unit's melee weapons have +1 Damage." };
  assert.equal(E.attackConditions({ weapon: { name: "W" }, attacker: {}, target: { name: "T" }, targetSheet: { abilities: [boost] } }).filter((x) => x.source === "Rule G").length, 0);
  const vs = E.attackConditions({ weapon: { name: "W" }, attacker: {}, target: { name: "T" }, targetSheet: { abilities: [guard] } }).find((x) => x.source === "Rule F");
  assert.deepEqual([vs.on, vs.step, vs.effect.chars], [true, "damage", { D: [{ op: "sub", v: 1 }] }]);
});

/* ---------- a weapon that hits automatically ---------- */
test("a weapon that hits automatically shows that rule on the hit step, and no rule that acts on a hit roll", () => {
  E.setVocabulary({ keywords: { "SPRAY": { effect: "autoHit" }, "SURE KILL": { effect: "critAutoWound" } } });
  try {
    const rules = [{ name: "Rule H", summary: "Ranged attacks get +1 to hit." }, { name: "Rule A", summary: "Its attacks get +1 Attacks." }, { name: "Rule S", summary: "Its weapons have +1 Strength." }];
    const c = E.attackConditions({ weapon: { name: "Spray Gun", kw: ["SPRAY", "SURE KILL"] }, attacker: {}, target: {}, cover: true, attackerRules: rules });
    assert.deepEqual(c.filter((x) => x.step === "hit").map((x) => [x.id, x.label, x.on]), [["autoHit", "Spray", true]]);
    assert.deepEqual(c.filter((x) => x.step === "attacks").map((x) => [x.id, x.label, x.on]), [["text:Rule A:chars", "Rule A: +1 A", true]]);
    assert.ok(c.some((x) => x.source === "Rule S"));
    const o = E.weaponOptions({ melee: false, autoHit: true, have: c });
    assert.deepEqual([...o.likely, ...o.others].filter((x) => x.step === "hit"), []);
  } finally { E.setVocabulary(null); }
});

test("each rule on an attack says where it comes from: a detachment rule is marked as one, apart from army rules", () => {
  const c = E.attackConditions({ weapon: { name: "W", BS: "4+" }, attacker: {}, target: {},
    attackerRules: [{ name: "Army Rule", summary: "Weapons equipped by this unit have +1 Strength." }],
    detachmentRules: [{ name: "Detachment Rule", summary: "Weapons equipped by this unit have +1 AP." }] });
  assert.equal(c.find((x) => x.source === "Army Rule")?.kind, "army");
  assert.equal(c.find((x) => x.source === "Detachment Rule")?.kind, "detachment");
});

test("rules on an attack fall into five sources, each drawn in its own style", () => {
  const src = Object.fromEntries(["core", "weapon", "effect", "army", "detachment", "ability", "leader", "damaged", "target", "stratagem", null].map((k) => [k, E.ruleSource(k)]));
  assert.deepEqual(src, { core: "core", weapon: "core", effect: "core", army: "army", detachment: "detachment", ability: "ability", leader: "ability", damaged: "ability", target: "ability", stratagem: "stratagem", null: "core" });
});

test("a rule about attacks that the engine can't read is offered as a reminder on the step it talks about", () => {
  const rules = [
    { name: "Odd Rule", summary: "Each time a model in this unit makes an attack that targets a MONSTER, the target cannot use the Fights First ability." },
    { name: "Two Dice Saves", summary: "Each time a saving throw is made against an attack made by this unit, the defender rolls two D6 and keeps the highest." },
    { name: "Movement Rule", summary: "This unit can advance and charge in the same turn." }];
  const c = E.attackConditions({ weapon: { name: "W", BS: "4+" }, attacker: {}, target: {}, detachmentRules: rules });
  const odd = c.find((x) => x.source === "Odd Rule"), two = c.find((x) => x.source === "Two Dice Saves");
  assert.deepEqual([odd?.step, odd?.on, odd?.kind, odd?.effect], ["hit", false, "detachment", {}]);
  assert.equal(two?.step, "save");
  assert.equal(c.find((x) => x.source === "Movement Rule"), undefined);
});

test("rules for one phase can be listed without the rules that apply in any phase", () => {
  const rules = [{ name: "Shoot", summary: "In your Shooting phase, ..." , phases: ["shooting"] }, { name: "Always", summary: "x", phases: ["any"] }];
  assert.deepEqual(E.queryRules(rules, { phase: "shooting", phaseOnly: true }).map((r) => r.name), ["Shoot"]);
  assert.deepEqual(E.queryRules(rules, { phase: "shooting" }).map((r) => r.name), ["Shoot", "Always"]);
});

test("an attacker's rule about its own saves is not a reminder on its attacks", () => {
  const c = E.attackConditions({ weapon: { name: "W", BS: "4+" }, attacker: {}, target: {}, attackerRules: [{ name: "Tough", summary: "While charged up, models in this unit have a 5+ invulnerable save." }] });
  assert.equal(c.find((x) => x.source === "Tough"), undefined);
});

test("the official wordings of characteristic changes are read, and an en-dash minus is a minus", () => {
  const fx = (t) => E.ruleAttackEffect(t).chars;
  assert.deepEqual(fx("Add 1 to the Strength characteristic of ranged weapons equipped by this unit."), { S: [{ op: "add", v: 1 }] });
  assert.deepEqual(fx("Improve the Armour Penetration characteristic of those weapons by 1."), { AP: [{ op: "add", v: 1 }] });
  assert.deepEqual(fx("Improve the AP of those weapons by 1."), { AP: [{ op: "add", v: 1 }] });
  assert.deepEqual(fx("Subtract 1 from the Attacks characteristic of melee weapons equipped by this unit."), { A: [{ op: "sub", v: 1 }] });
  assert.deepEqual(fx("Weapons equipped by this unit get –1 Damage."), { D: [{ op: "sub", v: 1 }] });
});

test("a rule that offers a choice becomes one switch per option", () => {
  const c = E.attackConditions({ weapon: { name: "W", BS: "4+" }, attacker: {}, target: {}, detachmentRules: [{ name: "Pick", summary: "When this unit is selected to shoot, select one: +1 Attacks or +1 Strength." }] });
  const rows = c.filter((x) => x.source === "Pick");
  assert.deepEqual(rows.map((x) => [x.step, x.on, x.when, JSON.stringify(x.effect.chars)]), [
    ["attacks", false, "you select it", JSON.stringify({ A: [{ op: "add", v: 1 }] })], ["wound", false, "you select it", JSON.stringify({ S: [{ op: "add", v: 1 }] })]]);
});

test("a rule that changes two characteristics is listed on both steps it changes", () => {
  const c = E.attackConditions({ weapon: { name: "W", BS: "4+" }, attacker: {}, target: {}, attackerRules: [{ name: "Both", summary: "Weapons equipped by this unit have +1 Strength and +1 AP." }] });
  assert.deepEqual(c.find((x) => x.source === "Both")?.steps, ["wound", "save"]);
});

test("a target's rule changing its own Toughness is read; an attacker's own Toughness is not part of its attacks", () => {
  assert.deepEqual(E.ruleAttackEffect("Models in this unit have +1 Toughness.", "target").chars, { T: [{ op: "add", v: 1 }] });
  assert.equal(E.ruleAttackEffect("Models in this unit have +1 Toughness.").chars, undefined);
  assert.deepEqual(E.ruleAttackEffect("Until the end of the phase, the target unit has -1 Toughness.").chars, { T: [{ op: "sub", v: 1 }] });
  const c = E.attackConditions({ weapon: { name: "W", BS: "4+" }, attacker: {}, target: {}, targetSheet: { abilities: [{ name: "Thick Hide", summary: "Models in this unit have +1 Toughness." }] } });
  assert.deepEqual([c.find((x) => x.source === "Thick Hide")?.step, c.find((x) => x.source === "Thick Hide")?.kind], ["wound", "target"]);
});

test("an army aura that worsens enemy Toughness is offered off, to check the range", () => {
  const rules = [
    { name: "Blight Aura", summary: "Each enemy unit within Blight Range of one or more units from your army has -1 Toughness." },
    { name: "Blight Aura B", summary: "While an enemy unit is within Blight Range of this unit, subtract 1 from the Toughness characteristic of models in that unit." }];
  const c = E.attackConditions({ weapon: { name: "W", BS: "4+" }, attacker: {}, target: {}, attackerRules: rules });
  for (const name of ["Blight Aura", "Blight Aura B"]) {
    const x = c.find((y) => y.source === name);
    assert.deepEqual([x?.step, x?.on, JSON.stringify(x?.effect.chars)], ["wound", false, JSON.stringify({ T: [{ op: "sub", v: 1 }] })], name);
    assert.match(x.when, /range/i, name);
  }
});

test("snap shooting warns when the target is beyond 24 inches or the unit has more than one target", () => {
  assert.deepEqual(E.snapShotWarnings({ distance: 18, targets: 1 }), []);
  const far = E.snapShotWarnings({ distance: 30.46, targets: 1 });
  assert.equal(far.length, 1);
  assert.match(far[0], /24″/);
  assert.match(far[0], /30\.5″/);
  const two = E.snapShotWarnings({ distance: 10, targets: 2 });
  assert.equal(two.length, 1);
  assert.match(two[0], /one target/);
});

test("the attack card shows the snap shooting warnings on the Hit step", async () => {
  const src = appSource();
  assert.match(src, /E\.snapShotWarnings\(/);
});

test("a unit is snap shooting when a stratagem used on it this phase grants snap shooting", () => {
  E.setVocabulary({ keywords: { "SNAP SHOOTING": { effect: "snapShot" } } });
  try {
  const state = { turn: { round: 2, phase: "movement", active: "p1" }, log: [{ kind: "stratagem", unit: 5, name: "WATCH FIRE", round: 2, phase: "movement", side: "p1", turnSide: "p1" }] };
  const catalog = [{ name: "WATCH FIRE", summary: "The unit shoots using [SNAP SHOOTING]." }];
  assert.equal(E.snapShotting(state, [5], catalog), true);
  assert.equal(E.snapShotting(state, [6], catalog), false);
  assert.equal(E.snapShotting({ ...state, turn: { ...state.turn, phase: "shooting" } }, [5], catalog), false);
  } finally { E.setVocabulary(null); }
});

test("the target bar warns about snap shooting's limits while targets are picked", async () => {
  const src = appSource();
  assert.match(src, /function targetBar\(\)[\s\S]{0,1500}E\.snapShotting\([\s\S]{0,600}E\.snapShotWarnings\(/);
});

/* ---------- generic modifiers: the "+ others" menu's +1 / −1 rows ---------- */
test("genericModifiers lists the hit step's BS and hit-roll modifiers and the wound step's S, T and wound-roll modifiers", () => {
  assert.deepEqual(E.genericModifiers("hit").map((g) => [g.id, g.effect]), [
    ["gen:bs+1", { hitOn: -1 }], ["gen:bs-1", { hitOn: 1 }], ["gen:hit+1", { hit: 1 }], ["gen:hit-1", { hit: -1 }]]);
  assert.deepEqual(E.genericModifiers("wound").map((g) => [g.id, g.effect]), [
    ["gen:s+1", { chars: { S: [{ op: "add", v: 1 }] } }], ["gen:s-1", { chars: { S: [{ op: "sub", v: 1 }] } }],
    ["gen:t+1", { chars: { T: [{ op: "add", v: 1 }] } }], ["gen:t-1", { chars: { T: [{ op: "sub", v: 1 }] } }],
    ["gen:wound+1", { wound: 1 }], ["gen:wound-1", { wound: -1 }]]);
  for (const step of ["hit", "wound"]) for (const g of E.genericModifiers(step)) {
    assert.equal(typeof g.label, "string");
    assert.equal(E.conditionStep(g.effect), step, g.id + " belongs to the " + step + " step");
  }
  assert.deepEqual(E.genericModifiers("save"), []);
});

test("changes to the number of attacks belong to the Attacks step", () => {
  assert.equal(E.conditionStep({ chars: { A: [{ op: "add", v: 1 }] } }), "attacks");
  assert.equal(E.conditionStep({ extraAttacks: 6 }), "attacks");
  assert.equal(E.conditionEffects([{ on: true, effect: { extraAttacks: 2 } }, { on: true, effect: { extraAttacks: 4 } }, { on: false, effect: { extraAttacks: 9 } }]).extraAttacks, 6);
  assert.deepEqual(E.genericModifiers("attacks").map((g) => g.id), ["gen:a+1", "gen:a-1", "gen:atk+1", "gen:atk-1"]);
});

test("a target's \"-1 to their Damage characteristic\" changes the attacker's Damage, switched on", () => {
  const t = "Attacks that target this unit get -1 to their Damage characteristic.";
  assert.deepEqual(E.ruleAttackEffect(t, "target").chars, { D: [{ op: "sub", v: 1 }] });
  assert.deepEqual(E.ruleAttackEffect("Its weapons get +1 to their Strength characteristic.").chars, { S: [{ op: "add", v: 1 }] });
  const c = E.attackConditions({ weapon: { name: "W", D: "D6" }, attacker: {}, target: {}, targetSheet: { abilities: [{ name: "Hard", summary: t }] } });
  const r = c.find((x) => x.source === "Hard");
  assert.deepEqual([r.on, r.step, r.effect.chars?.D], [true, "damage", [{ op: "sub", v: 1 }]]);
});

test("the Damage step offers +1 D and −1 D as generic modifiers", () => {
  assert.deepEqual(E.genericModifiers("damage").map((g) => [g.id, g.label, g.effect]), [
    ["gen:d+1", "+1 D", { chars: { D: [{ op: "add", v: 1 }] } }], ["gen:d-1", "−1 D", { chars: { D: [{ op: "sub", v: 1 }] } }]]);
});

/* ---------- a target rule that gives the Benefit of Cover feeds the one Cover condition ---------- */
const coverSheet = (summary) => ({ abilities: [{ kind: "datasheet", name: "Smoke Screen", summary }] });
const gun = { name: "Gun", BS: "4+", kw: [] };
test("a target rule that always gives the Benefit of Cover switches Cover on, once", () => {
  const c = E.attackConditions({ weapon: gun, attacker: {}, target: {}, targetSheet: coverSheet("Each time a ranged attack targets this unit, this unit has the Benefit of Cover against that attack.") });
  const covers = c.filter((x) => x.id === "cover" || /cover/i.test(x.label));
  assert.equal(covers.length, 1);
  assert.deepEqual([covers[0].id, covers[0].on, covers[0].effect], ["cover", true, { hitOn: 1 }]);
});
test("terrain cover and a rule giving cover still make one Cover condition", () => {
  const c = E.attackConditions({ weapon: gun, attacker: {}, target: {}, cover: true, targetSheet: coverSheet("Each time a ranged attack targets this unit, this unit has the Benefit of Cover against that attack.") });
  assert.equal(c.filter((x) => (x.effect?.hitOn || 0) > 0).length, 1);
});
test("a rule giving cover under a condition the engine can't check lists Cover off with that condition", () => {
  const c = E.attackConditions({ weapon: gun, attacker: {}, target: {}, targetSheet: coverSheet("While this unit is within 3\" of a smoke marker, it has the Benefit of Cover.") });
  const cover = c.find((x) => x.id === "cover");
  assert.ok(cover, "listed");
  assert.equal(cover.on, false);
  assert.ok(cover.when);
});
// A rule that denies cover switches off the condition with the id "cover" (attack-steps tests), whatever gave it.
test("a rule giving cover does nothing against a melee attack, and doesn't read rules that take cover away as giving it", () => {
  const ts = coverSheet("Each time a ranged attack targets this unit, this unit has the Benefit of Cover against that attack.");
  assert.ok(!E.attackConditions({ weapon: gun, attacker: {}, target: {}, targetSheet: ts, melee: true }).some((x) => x.id === "cover"));
  const lose = E.attackConditions({ weapon: gun, attacker: {}, target: {}, targetSheet: coverSheet("Enemy units within 6\" of this unit cannot have the Benefit of Cover.") });
  assert.ok(!lose.some((x) => x.id === "cover"));
});
test("a rule giving cover is read without \"the\" too", () => {
  const c = E.attackConditions({ weapon: gun, attacker: {}, target: {}, targetSheet: coverSheet("It (and units it hides) gets Benefit of Cover this phase.") });
  assert.ok(c.some((x) => x.id === "cover"));
});
test("a stratagem used on the target this phase that gives it cover switches Cover on", () => {
  const c = E.attackConditions({ weapon: gun, attacker: {}, target: {}, targetStratagems: [{ name: "Veil", summary: "It (and units it hides) gets Benefit of Cover this phase." }] });
  assert.ok(c.find((x) => x.id === "cover")?.on);
});
test("the attack card passes the stratagems used on the target's unit", () => {
  const src = appSource();
  assert.match(src, /targetStratagems: E\.stratagemsUsedOn\(st, E\.attachedGroup\(st, v\)\.map\(\(x\) => x\.id\), strats\(\) \|\| \[\]\)/);
});
