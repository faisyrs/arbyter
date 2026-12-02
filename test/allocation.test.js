// Allocation groups and save resolution (core rules 05.03 and 05.04): groups by W, Sv and InSv, one per character model,
// the allocation order and its constraints, and save rolls resolved lowest first against the current group.
import { test } from "node:test";
import assert from "node:assert/strict";
import * as E from "../js/engine.js";

const sheets = {
  guard: { name: "Guard", keywords: ["INFANTRY"], profiles: [{ name: "Trooper", W: "1", Sv: "3+" }, { name: "Elite", W: "2", Sv: "2+", invuln: "4+" }] },
  boss: { name: "Boss", keywords: ["INFANTRY", "CHARACTER"], profiles: [{ name: "Boss", W: "5", Sv: "2+", invuln: "4+" }] },
  bare: { name: "Bare", keywords: [], profiles: [{ name: "Bare", W: "1" }] },
};
const sheetOf = (u) => sheets[u.sheet] || null;
const model = (mid, kind, wounds, slain) => ({ mid, kind, wounds, ...(slain ? { slain: true } : {}) });
const guard = (models) => ({ id: "g", name: "Guard", sheet: "guard", models });
const boss = (wounds = 5) => ({ id: "b", name: "Boss", sheet: "boss", attachedTo: "g", models: [model(1, "Boss", wounds)] });

test("each character model is a group of its own; other models group by W, Sv and InSv, across the attached units", () => {
  const gs = E.allocationGroups([guard([model(1, "Trooper", 1), model(2, "Trooper", 1), model(3, "Trooper", 1), model(4, "Elite", 2), model(5, "Elite", 2)]), boss()], sheetOf);
  assert.deepEqual(gs.map((g) => [g.character, g.models.length, g.W, g.Sv, g.invuln]), [[false, 3, 1, 3, null], [false, 2, 2, 2, 4], [true, 1, 5, 2, 4]]);
  assert.deepEqual(gs[0].models[0], { unit: "g", mid: 1, wounds: 1, max: 1 });
});

test("slain models are left out, and a group with a model below its wounds is wounded", () => {
  const gs = E.allocationGroups([guard([model(1, "Trooper", 1, true), model(2, "Trooper", 1), model(4, "Elite", 1)]), boss(3)], sheetOf);
  assert.deepEqual(gs.map((g) => [g.models.length, g.wounded]), [[1, false], [1, true], [1, true]]);
});

test("a target without Sv on a profile has no groups", () => {
  assert.equal(E.allocationGroups([{ id: "x", name: "Bare", sheet: "bare", models: [model(1, "Bare", 1)] }], sheetOf), null);
  assert.equal(E.allocationGroups([guard([model(1, "Trooper", 1)])], () => null), null);
});

const ms = (unit, n) => Array.from({ length: n }, (_, i) => ({ unit, mid: i + 1 }));
test("Auto puts wounded non-character groups first, then the bodyguard's groups (biggest first), then attached units', then characters, wounded first", () => {
  const gs = [
    { id: "a", character: false, Sv: 3, wounded: false, models: ms("guard", 2) }, { id: "b", character: false, Sv: 7, wounded: false, models: ms("guard", 5) },
    { id: "c", character: true, Sv: 2, wounded: false, models: ms("boss", 1) }, { id: "h", character: false, Sv: 4, wounded: false, models: ms("herder", 1) },
    { id: "e", character: true, Sv: 3, wounded: true, models: ms("boss2", 1) }, { id: "w", character: false, Sv: 4, wounded: true, models: ms("herder", 1) }];
  assert.deepEqual(E.autoOrder(gs), ["w", "b", "a", "h", "e", "c"]);
});

test("the order check names the first broken constraint", () => {
  const gs = [{ id: "n", label: "Guard", character: false, wounded: false }, { id: "w", label: "Elite", character: false, wounded: true },
    { id: "c", label: "Boss", character: true, wounded: false }];
  assert.match(E.orderProblem(gs, ["w", "c", "n"]), /character/i);
  assert.ok(E.orderProblem(gs, ["n", "w", "c"]));
  assert.equal(E.orderProblem(gs, ["w", "n", "c"]), null);
});

test("the picker may append only a group that keeps the order legal", () => {
  const gs = [{ id: "n", label: "Guard", character: false, wounded: false }, { id: "w", label: "Elite", character: false, wounded: true },
    { id: "c", label: "Boss", character: true, wounded: false }];
  assert.equal(E.canAppend(gs, [], "c"), false);
  assert.equal(E.canAppend(gs, [], "n"), false);
  assert.equal(E.canAppend(gs, [], "w"), true);
  assert.equal(E.canAppend(gs, ["w"], "n"), true);
});

/* ---------- resolving the save rolls ---------- */
const grp = (id, n, W, Sv, invuln = null, x = {}) => ({ id, label: id, character: false, W, Sv, invuln, wounded: false,
  models: Array.from({ length: n }, (_, i) => ({ unit: id, mid: i + 1, wounds: W, max: W })), ...x });
const base05 = () => ({ groups: [grp("E", 2, 1, 2, 4), grp("D", 5, 1, 3, 5), grp("F", 1, 3, 2, 4, { character: true })], order: ["E", "D", "F"], precision: null,
  saves: [6, 3, 1, 4, 1], pen: 1, saveMod: 0, set: null, adj: 0, damage: "1", dChanges: [], dev: 0, damageDice: [], ignoreOn: null, ignoreDice: [] });

test("dice resolve lowest first against the current group, which moves on when its last model is destroyed", () => {
  const r = E.resolveSaves(base05());
  assert.deepEqual(r.rows.map((x) => [x.die, x.group, x.saved]), [[1, "E", false], [1, "E", false], [3, "D", false], [4, "D", true], [6, "D", true]]);
  assert.deepEqual([r.hits.length, r.slain.length, r.unsaved, r.pending], [3, 3, 3, null]);
  assert.deepEqual(r.rows.map((x) => x.index), [2, 4, 1, 3, 0]); // each row keeps its die's place in the roll
});

test("an unmodified roll that reaches the invulnerable save is saved whatever the AP", () => {
  const r = E.resolveSaves({ ...base05(), groups: [grp("A", 2, 1, 3, 4)], order: ["A"], saves: [4], pen: 3 });
  assert.equal(r.rows[0].saved, true);
});

test("a 1 always fails", () => {
  const r = E.resolveSaves({ ...base05(), groups: [grp("A", 2, 1, 2, 2)], order: ["A"], saves: [1], pen: 0, saveMod: 2 });
  assert.equal(r.rows[0].saved, false);
});

test("a typed save target sets every group's armour save; an invulnerable save still counts", () => {
  const r = E.resolveSaves({ ...base05(), saves: [5, 3], set: 6 });
  assert.deepEqual(r.rows.map((x) => [x.die, x.saved]), [[3, false], [5, true]]);
});

test("each failed save's damage goes to one model; the excess is lost", () => {
  const r = E.resolveSaves({ ...base05(), groups: [grp("A", 3, 2, 6)], order: ["A"], saves: [1, 2], pen: 0, damage: "3" });
  assert.deepEqual(r.rows.map((x) => [x.mid, x.damage, x.lost]), [[1, 3, 2], [2, 3, 2]]);
  assert.deepEqual(r.hits, [{ unit: "A", mid: 1, damage: 2 }, { unit: "A", mid: 2, damage: 2 }]);
});

test("mortal wounds go to the current group after the saves, at most one model each", () => {
  const r = E.resolveSaves({ ...base05(), groups: [grp("A", 1, 2, 3), grp("B", 3, 1, 3)], order: ["A", "B"], saves: [6], pen: 0, damage: "3", dev: 2 });
  assert.deepEqual(r.mortal.map((x) => [x.group, x.mid, x.lost]), [["A", 1, 2], ["B", 1, 1]]);
});

test("dice Damage asks for more dice only when it runs out", () => {
  const r = E.resolveSaves({ ...base05(), groups: [grp("A", 3, 3, 6)], order: ["A"], saves: [1, 2], pen: 0, damage: "D6", damageDice: [2] });
  assert.equal(r.usedDamage, 1);
  assert.equal(r.hits.length, 1);
  assert.ok(r.pending?.damage >= 1);
  const done = E.resolveSaves({ ...base05(), groups: [grp("A", 3, 3, 6)], order: ["A"], saves: [1, 2], pen: 0, damage: "D6", damageDice: [2, 4, 6] });
  assert.deepEqual([done.usedDamage, done.pending, done.hits.length], [2, null, 2]);
});

test("ignore-wounds dice are used one per point of damage", () => {
  const r = E.resolveSaves({ ...base05(), groups: [grp("A", 1, 3, 6)], order: ["A"], saves: [1], pen: 0, damage: "2", ignoreOn: 5, ignoreDice: [5, 1] });
  assert.deepEqual([r.rows[0].ignored, r.rows[0].lost, r.usedIgnore, r.pending], [1, 1, 2, null]);
  const short = E.resolveSaves({ ...base05(), groups: [grp("A", 1, 3, 6)], order: ["A"], saves: [1], pen: 0, damage: "2", ignoreOn: 5, ignoreDice: [5] });
  assert.equal(short.pending?.ignore, 1);
});

test("dice beyond the last living model are left over", () => {
  const r = E.resolveSaves({ ...base05(), groups: [grp("A", 2, 1, 6)], order: ["A"], saves: [1, 1, 1, 2, 2], pen: 0 });
  assert.deepEqual(r.rows.map((x) => x.group), ["A", "A", null, null, null]);
  assert.deepEqual([r.slain.length, r.hits.length], [2, 2]);
});

test("precision makes a living character's group current; a destroyed one leaves the normal order", () => {
  const r = E.resolveSaves({ ...base05(), saves: [1], precision: "F" });
  assert.equal(r.rows[0].group, "F");
  const gone = base05(); gone.groups[2].models = [];
  assert.equal(E.resolveSaves({ ...gone, saves: [1], precision: "F" }).rows[0].group, "E");
});

/* ---------- final review fixes ---------- */
test("while damage dice are still to roll, every save die is still sorted and the failed ones counted", () => {
  const r = E.resolveSaves({ ...base05(), groups: [grp("A", 5, 1, 4)], order: ["A"], saves: [1, 2, 5, 6, 1], pen: 0, damage: "D3" });
  assert.deepEqual(r.rows.map((x) => [x.die, x.saved, x.waiting ?? false]), [[1, false, true], [1, false, true], [2, false, true], [5, true, false], [6, true, false]]);
  assert.deepEqual([r.unsaved, r.pending.damage], [3, 3]);
});

test("ignore-wounds dice are asked for all at once", () => {
  const r = E.resolveSaves({ ...base05(), groups: [grp("A", 10, 1, 7)], order: ["A"], saves: Array(10).fill(2), pen: 0, damage: "1", ignoreOn: 5 });
  assert.equal(r.pending.ignore, 10);
});

test("an invulnerable save is never modified: one harder, one easier and save bonuses change only the armour save", () => {
  const at = (adj, die, saveMod = 0) => E.resolveSaves({ ...base05(), groups: [grp("A", 2, 1, 3, 4)], order: ["A"], saves: [die], pen: 3, adj, saveMod }).rows[0].saved;
  assert.deepEqual([at(1, 4), at(-1, 3), at(0, 3, 2)], [true, false, false]);
});

test("a group's save target stays between 2+ and no save", () => {
  const r = E.resolveSaves({ ...base05(), saves: [], pen: 0, saveMod: 2 });
  assert.equal(r.needs.E, 2);
  assert.equal(E.resolveSaves({ ...base05(), saves: [], pen: 6 }).needs.D, 7);
});

test("damage changes keep the Damage limit the steps pass in", () => {
  const r = E.resolveSaves({ ...base05(), groups: [grp("A", 1, 9, 6)], order: ["A"], saves: [1], pen: 0, damage: "2", dChanges: [{ op: "sub", v: 5 }], dLimit: { min: 1 } });
  assert.equal(r.rows[0].damage, 1);
  const r3 = E.resolveSaves({ ...base05(), groups: [grp("A", 1, 9, 6)], order: ["A"], saves: [1], pen: 0, damage: "2", dChanges: [{ op: "sub", v: 5 }], dLimit: { min: 3 } });
  assert.equal(r3.rows[0].damage, 3);
});

test("within a group, the target player's preferred models take the damage, in that order", () => {
  const r = E.resolveSaves({ ...base05(), groups: [grp("A", 4, 1, 6)], order: ["A"], saves: [1, 2], pen: 0, prefer: [{ unit: "A", mid: 3 }, { unit: "A", mid: 1 }] });
  assert.deepEqual(r.slain.map((x) => x.mid), [3, 1]);
  const none = E.resolveSaves({ ...base05(), groups: [grp("A", 4, 1, 6)], order: ["A"], saves: [1, 2], pen: 0 });
  assert.deepEqual(none.slain.map((x) => x.mid), [1, 2]); // without a choice, the first models
});

test("a wounded model still takes the damage first, whatever the preference", () => {
  const g = grp("A", 3, 2, 6); g.models[1].wounds = 1;
  const r = E.resolveSaves({ ...base05(), groups: [g], order: ["A"], saves: [1, 2], pen: 0, prefer: [{ unit: "A", mid: 3 }] });
  assert.deepEqual(r.hits.map((h) => h.mid), [2, 3]);
});

test("with no save possible, every wound still goes through the allocation groups", () => {
  const s = E.attackSteps({ attacks: 2, autoHit: false, bs: 2, woundOn: 2, critWoundOn: 6, saveOn: 7, damage: "1", ignoreOn: null, conds: [], set: {}, adj: {}, over: {},
    dice: { hit: [6, 6], wound: [6, 6] }, drop: {}, alloc: { groups: [grp("A", 3, 1, 6)], order: ["A"], precision: null, prefer: [] },
    weapon: { A: 2, S: 4, AP: -4, D: 1, instances: 1 }, target: { T: 4, Sv: 6, invuln: null } });
  assert.ok(s.save.resolution, "resolved against the groups");
  assert.deepEqual([s.save.resolution.slain.length, s.damage.hits.length], [2, 2]);
});
