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

test("Auto puts a wounded non-character group first, then the others from best save, then characters, wounded first", () => {
  const gs = [
    { id: "a", character: false, Sv: 4, invuln: null, wounded: false }, { id: "b", character: false, Sv: 3, invuln: 5, wounded: false },
    { id: "c", character: true, Sv: 2, invuln: null, wounded: false }, { id: "d", character: false, Sv: 5, invuln: null, wounded: true },
    { id: "e", character: true, Sv: 3, invuln: null, wounded: true }];
  assert.deepEqual(E.autoOrder(gs), ["d", "b", "a", "e", "c"]);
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
