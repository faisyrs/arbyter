// The AI's attacks resolve saves by allocation group too: the `attack` action with `saves` builds the target's groups
// from its datasheets, takes the Auto order and resolves the dice lowest first, as the app's attack card does.
import { test } from "node:test";
import assert from "node:assert/strict";
import * as E from "../js/engine.js";

const sheets = [
  { name: "Grunts", slug: "grunts", keywords: ["INFANTRY"], profiles: [{ name: "Grunt", W: "1", Sv: "5+", T: "3" }] },
  { name: "Herder", slug: "herder", keywords: ["INFANTRY", "CHARACTER"], profiles: [{ name: "Herder", W: "3", Sv: "3+", invuln: "4+", T: "3" }] },
];
const unit = (id, name, x, n, extra = {}) => ({ id, name, datasheet: name.toLowerCase(), side: "p2", x, y: 10, angle: 0, move: 6, bonus: 0, footprint: { kind: "base", w: 32, l: 32 }, locationState: "deployed",
  models: Array.from({ length: n }, (_, i) => ({ mid: i + 1, kind: name === "Grunts" ? "Grunt" : "Herder", x: i * 1.4, y: 0 })), ...extra });
const game = () => {
  E.useDatasheets(sheets);
  const s = E.upgradeState({ version: 2, board: { width: 44, height: 60 }, setup: { players: { p1: { role: "attacker" }, p2: { role: "defender" } } },
    units: [unit(1, "Grunts", 10, 3), unit(2, "Herder", 6, 1, { attachedTo: 1 })] });
  s.turn = { round: 2, active: "p1", first: "p1", phase: "shooting", started: true };
  return s;
};
const alive = (s, id) => s.units.find((u) => u.id === id).models.filter((m) => !m.slain).length;

test("an attack given its save dice resolves them lowest first by allocation group", () => {
  const r = E.apply(game(), { type: "attack", unit: 1, saves: [6, 1, 4, 2], ap: -1, damage: 1 });
  assert.deepEqual([alive(r.state, 1), alive(r.state, 2), r.state.units[1].models[0].wounds], [0, 1, 3]);
  assert.deepEqual(r.applied[0].saves.map((x) => [x.die, x.saved]), [[1, false], [2, false], [4, false], [6, true]]);
  assert.equal(r.state.log.at(-1).allocation.length, 3);
});

test("dice Damage needs its rolls, and says how many more", () => {
  assert.throws(() => E.apply(game(), { type: "attack", unit: 1, saves: [1, 2], ap: 0, damage: "D3", damage_rolls: [2] }), /1 more damage_rolls/);
  const r = E.apply(game(), { type: "attack", unit: 1, saves: [1, 2], ap: 0, damage: "D3", damage_rolls: [2, 3] });
  assert.equal(alive(r.state, 1), 1);
});

test("precision makes a character's group take the attacks first", () => {
  const r = E.apply(game(), { type: "attack", unit: 1, saves: [1], ap: 0, damage: 2, precision: true });
  assert.deepEqual([alive(r.state, 1), r.state.units[1].models[0].wounds], [3, 1]);
});

test("mortal wounds from critical wounds follow the saves", () => {
  const r = E.apply(game(), { type: "attack", unit: 1, saves: [], ap: 0, damage: 1, mortal: 2 });
  assert.equal(alive(r.state, 1), 1);
});

test("a target without datasheet saves asks for chunks instead", () => {
  const s = game(); E.useDatasheets([]);
  assert.throws(() => E.apply(s, { type: "attack", unit: 1, saves: [1], ap: 0, damage: 1 }), /chunks/);
});
