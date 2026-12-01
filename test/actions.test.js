// Every change to a game is an action applied by the engine: apply(state, action, world) → { state, events, warnings }.
import { test } from "node:test";
import assert from "node:assert/strict";
import * as E from "../js/engine.js";

const inf = (id, side, x, y, n = 5, extra = {}) => ({
  id, name: "U" + id, side, x, y, angle: 0, move: 6, bonus: 0, baseSize: 32, locationState: "deployed",
  models: Array.from({ length: n }, (_, i) => ({ x: i * 1.4, y: 0 })), ...extra,
});
const started = (units) => {
  const s = E.upgradeState({ version: 2, board: { width: 44, height: 60 }, setup: { players: { p1: { role: "attacker" }, p2: { role: "defender" } } }, units });
  s.turn = { round: 2, active: "p1", first: "p1", phase: "movement", started: true };
  for (const u of s.units) E.resetOrigin(u);
  return s;
};
const deepFreeze = (o) => { if (o && typeof o === "object" && !Object.isFrozen(o)) { Object.freeze(o); for (const v of Object.values(o)) deepFreeze(v); } return o; };

test("apply moves a unit and returns the new state, the log entries it added, and warnings", () => {
  const s = started([inf(1, "p1", 10, 10), inf(2, "p2", 30, 30)]);
  const r = E.apply(s, { type: "move", unit: "U1", x: 14, y: 10 });
  assert.equal(r.state.units[0].x, 14);
  assert.equal(s.units[0].x, 10, "the input is untouched");
  assert.deepEqual(r.warnings, []);
  assert.ok(Array.isArray(r.events));
});

test("apply never mutates its input, for every kind of action", () => {
  const s = deepFreeze(started([inf(1, "p1", 10, 10), inf(2, "p2", 14, 10, 5, { wounds: 1 })]));
  const actions = [
    { type: "move", unit: "U1", x: 12, y: 10 }, { type: "advance", unit: "U1", roll: 3 }, { type: "charge", unit: "U1", dice: [3, 4] },
    { type: "damage", unit: "U2", wounds: 2, damage: 1 }, { type: "effect", unit: "U1", label: "Charged" },
    { type: "phase", to: "next" }, { type: "score", side: "p1", kind: "primary", delta: 3 },
    { type: "stratagem", side: "p1", name: "X", cp: 0 }, { type: "destroy", unit: "U2" }, { type: "set", unit: "U1", fields: { oc: 2 } },
  ];
  for (const a of actions) assert.doesNotThrow(() => E.apply(s, a), a.type);
});

test("the legacy field name op is accepted for type", () => {
  const s = started([inf(1, "p1", 10, 10)]);
  assert.equal(E.apply(s, { op: "move", unit: "U1", x: 13, y: 10 }).state.units[0].x, 13);
});

test("applyAll keeps the order and is all-or-nothing", () => {
  const s = started([inf(1, "p1", 10, 10), inf(2, "p2", 30, 30)]);
  const r = E.applyAll(s, [{ type: "move", unit: "U1", x: 12, y: 10 }, { type: "move", unit: "U1", x: 14, y: 10 }]);
  assert.equal(r.state.units[0].x, 14);
  assert.equal(r.applied.length, 2);
  assert.throws(() => E.applyAll(s, [{ type: "move", unit: "U1", x: 12, y: 10 }, { type: "effect", unit: "U1", label: "Charged" }, { type: "move", unit: "Nobody", x: 1, y: 1 }]), /^Error: #3 move Nobody/);
  assert.equal(s.units[0].x, 10, "a failed batch changes nothing");
});

test("an action that needs the world works without one where it can, and says so where it can't", () => {
  const s = started([inf(1, "p1", 10, 10)]);
  assert.doesNotThrow(() => E.apply(s, { type: "move", unit: "U1", x: 12, y: 10 }, {}));
  assert.throws(() => E.apply(s, { type: "secondary", side: "p1", name: "Hold Ground" }, {}), /secondary mission catalog/);
  const world = { secondaries: [{ mission_name: "Hold Ground", fixed_available: true }] };
  assert.deepEqual(E.apply(s, { type: "secondary", side: "p1", name: "Hold Ground" }, world).state.score.p1.secondaries.map((x) => x.name), ["Hold Ground"]);
});

test("validateAction names what is wrong; ACTION_TYPES lists the vocabulary", () => {
  assert.equal(E.validateAction({ type: "move", unit: "U1", x: 1, y: 1 }), null);
  assert.match(E.validateAction({ type: "teleport" }), /unknown action/);
  assert.match(E.validateAction(null), /object/);
  for (const t of ["move", "damage", "phase", "secondary", "set"]) assert.ok(E.ACTION_TYPES.includes(t), t);
});

test("an action on a state saved before journals works", () => {
  const s = started([inf(1, "p1", 10, 10)]);
  delete s.journal;
  assert.doesNotThrow(() => E.apply(s, { type: "move", unit: "U1", x: 12, y: 10 }));
});

test("each applied action is recorded in the state's journal, with who and when", () => {
  const s = started([inf(1, "p1", 10, 10)]);
  const r = E.applyAll(s, [{ type: "move", unit: "U1", x: 12, y: 10 }, { op: "effect", unit: "U1", label: "Charged" }], {}, { by: "ai", at: "2026-12-01T00:00:00Z" });
  assert.deepEqual(r.state.journal.map((j) => [j.action.type, j.by, j.at]), [["move", "ai", "2026-12-01T00:00:00Z"], ["effect", "ai", "2026-12-01T00:00:00Z"]]);
  assert.equal(r.state.journal[1].action.op, undefined, "stored under its canonical field name");
  assert.equal(E.apply(r.state, { type: "move", unit: "U1", x: 13, y: 10 }).state.journal.length, 3, "a journal grows until it is started again");
  assert.deepEqual(E.startJournal(r.state).journal, []);
  assert.equal(r.state.journal.length, 2, "startJournal doesn't change its input");
});

test("app actions: effects by key or id, revived models, wound overrides, nerve tests, player setup", () => {
  const s = started([inf(1, "p1", 10, 10, 3, { wounds: 2 }), inf(2, "p2", 30, 30)]);
  const fx = E.quickEffects().find((q) => q.key === "shaken");
  let r = E.apply(s, { type: "effect", unit: "U1", ...fx });
  const e = r.state.units[0].effects[0];
  assert.equal(e.key, "shaken"); assert.equal(e.kind, "debuff"); assert.deepEqual(e.mods, { oc: 0 });
  r = E.apply(r.state, { type: "effect", unit: "U1", id: e.id, remove: true });
  assert.deepEqual(r.state.units[0].effects, []);
  r = E.apply(s, { type: "damage", unit: "U1", wounds: 2, remove_now: true });
  assert.equal(r.state.units[0].models.length, 2);
  r = E.apply(r.state, { type: "revive_model", unit: "U1" });
  assert.equal(r.state.units[0].models.length, 3);
  r = E.apply(s, { type: "unit_edit", unit: "U1", wounds_override: 3 });
  assert.equal(r.state.units[0].override.W, 3);
  r = E.apply(r.state, { type: "unit_edit", unit: "U1", wounds_override: null });
  assert.equal(r.state.units[0].override, undefined);
  r = E.apply(s, { type: "nerve_test", unit: "U1", dice: [1, 2], ld: 7 });
  assert.equal(r.applied[0].passed, false); assert.ok(E.hasEffect(r.state.units[0], "shaken"));
  assert.ok(r.events.some((x) => x.kind === "nerve"), JSON.stringify(r.events.map((x) => x.kind)));
  r = E.apply(r.state, { type: "nerve_test", unit: "U1", dice: [4, 4], ld: 7 });
  assert.equal(E.hasEffect(r.state.units[0], "shaken"), false);
  r = E.apply(s, { type: "player_setup", side: "p2", detachment: "Test Wing", name: "Blue" });
  assert.equal(E.playerSetup(r.state, "p2").detachment, "Test Wing"); assert.equal(E.sideName(r.state, "p2"), "Blue");
  r = E.apply(s, { type: "phase", to: "next" });
  assert.ok(Array.isArray(r.applied[0].expired));
  r = E.apply(s, { type: "charge", unit: "U1", dice: [3, 4] });
  assert.equal(r.applied[0].roll, 7);
});

test("app actions: attacks, dice, setup declarations, deployment, unit edits, terrain, layout, recorded gestures", () => {
  const s = started([inf(1, "p1", 10, 10, 3, { wounds: 2 }), inf(2, "p2", 30, 30, 3, { wounds: 1 })]);
  let r = E.apply(s, { type: "attack", unit: "U2", chunks: [1, 1], order: [], entry: { kind: "attack", attacker: 1, target: 2, weapon: "W" } });
  assert.equal(r.applied[0].slain, 2);
  assert.equal(r.state.units[1].models.filter((m) => m.slain).length, 2, "marked slain, removed after the activation");
  const last = r.events.find((e) => e.kind === "attack");
  assert.equal(last.slain, 2); assert.equal(last.weapon, "W");
  r = E.apply(s, { type: "attack", unit: "U2", chunks: [], entry: { kind: "attack", target: 2, weapon: "W" } });
  assert.equal(r.events.find((e) => e.kind === "attack").slain, 0, "an attack with no damage is logged");
  r = E.apply(s, { type: "dice", dice: [3, 5] });
  assert.equal(r.events.at(-1).kind, "dice");
  const d = E.upgradeState({ version: 2, board: { width: 44, height: 60 }, units: [inf(1, "p1", 0, 0, 2, { locationState: "undeployed" }), inf(2, "p1", 0, 0, 1, { locationState: "undeployed", transport: true, vehicle: true })] });
  r = E.apply(d, { type: "declare", unit: "U1", status: "reserves" });
  assert.equal(r.state.units[0].locationState, "reserves");
  r = E.apply(r.state, { type: "declare", unit: "U1", status: "undeployed" });
  r = E.apply(r.state, { type: "declare", unit: "U1", status: "embarked", transport: 2 });
  assert.deepEqual([r.state.units[0].locationState, r.state.units[0].transportId], ["embarked", 2]);
  r = E.apply(d, { type: "start_deployment", attacker: "p2" });
  assert.equal(E.playerSetup(r.state, "p2").role, "attacker");
  r = E.apply(r.state, { type: "finish_deployment", firstSide: "p1" });
  assert.equal(r.state.setup.deployed, true);
  r = E.apply(s, { type: "unit_edit", unit: "U1", footprint: { kind: "base", w: 40, l: 40 }, datasheet: "Test-Grunts" });
  assert.deepEqual([r.state.units[0].footprint.w, r.state.units[0].datasheet], [40, "Test-Grunts"]);
  r = E.apply(s, { type: "terrain", add: { kind: "solid", polygon: [[0, 0], [1, 0], [1, 1]] } });
  assert.equal(r.state.obstacles.length, 1);
  r = E.apply(r.state, { type: "terrain", remove: "last" });
  assert.equal(r.state.obstacles.length, 0);
  assert.equal(E.apply(s, { type: "layout", map_id: "m7" }).state.map_id, "m7");
  const g = E.recordAction(structuredClone(s), { type: "move", unit: 1, x: 12, y: 10 }, "player");
  assert.deepEqual(g.journal.map((j) => j.action.type), ["move"]);
});

test("review fixes: the journal never blocks a proposal, roster import works on plain ids without touching its input, no map clears the layout", () => {
  const base = started([inf(1, "p1", 10, 10)]), cur = structuredClone(base), prop = structuredClone(base);
  base.journal = [{ action: { type: "move" } }]; cur.journal = [{ action: { type: "dice" } }]; prop.journal = [{ action: { type: "effect" } }];
  prop.units[0].x = 12;
  assert.equal(E.rebaseProposal(base, prop, cur).conflicts, undefined);

  E.useDatasheets([{ slug: "Test-Grunts", name: "Test Grunts", base: "32mm", profiles: [{ M: '6"', W: "1" }] }]);
  const s = deepFreeze(started([inf(1, "p1", 10, 10, 2)]));
  const action = deepFreeze({ type: "roster_import", side: "p1", parsed: { name: "L", faction: "Grunts", detachments: [], units: [{ name: "Test Grunts" }, { name: "Missing" }] }, create: false,
    plan: [{ index: 0, roster: { name: "Test Grunts" }, loadout: [{ kind: "Grunt", gear: ["Rifle"] }, { kind: "Grunt", gear: ["Rifle"] }], unit: 1, sheet: "Test-Grunts" },
           { index: 1, roster: { name: "Missing" }, loadout: [], unit: null, sheet: null }] });
  const r = E.apply(s, action);
  assert.equal(r.state.units[0].datasheet, "Test-Grunts");
  assert.deepEqual(r.state.units[0].models.map((m) => m.gear), [["Rifle"], ["Rifle"]]);
  assert.deepEqual([r.applied[0].linked, r.applied[0].skipped], [1, ["Missing"]]);
  E.useDatasheets([]);

  const m = E.apply(E.apply(started([inf(1, "p1", 10, 10)]), { type: "layout", map_id: "m7" }).state, { type: "layout", map_id: null });
  assert.equal("map_id" in m.state, false);
});

test("the battle can't start with nothing on the table: advancing the phase is refused, and the turn is unchanged", () => {
  const empty = E.upgradeState({ version: 2, board: { width: 44, height: 60 }, units: [] });
  assert.throws(() => E.apply(empty, { type: "phase", to: "next" }), /Nothing is on the table yet/);
  const one = E.upgradeState({ version: 2, board: { width: 44, height: 60 }, units: [inf(1, "p1", 10, 10)] });
  assert.equal(E.apply(one, { type: "phase", to: "next" }).state.turn.started, true, "with a unit on the table it advances as before");
});
