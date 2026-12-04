// Every change to a game is an action applied by the engine: apply(state, action, world) → { state, events, warnings }.
import { test } from "node:test";
import assert from "node:assert/strict";
import * as E from "../js/engine.js";

const inf = (id, side, x, y, n = 5, extra = {}) => ({
  id, name: "U" + id, side, x, y, angle: 0, move: 6, bonus: 0, footprint: { kind: "base", w: 32, l: 32 }, locationState: "deployed",
  models: Array.from({ length: n }, (_, i) => ({ x: i * 1.4, y: 0 })), ...extra,
});
const started = (units) => {
  const s = E.upgradeState({ version: 2, board: { width: 44, height: 60 }, setup: { players: { p1: { role: "attacker" }, p2: { role: "defender" } } }, units });
  s.turn = { round: 2, active: "p1", first: "p1", phase: "movement", started: true };
  for (const u of s.units) E.resetOrigin(u);
  return s;
};
// The same game still in Muster, when armies, names and the map can change.
const mustering = (s) => { const t = structuredClone(s); t.setup.muster = {}; return t; };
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

test("the field name op (the AI's changes use it) is accepted for type", () => {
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

test("an action on a state without a journal (a game the AI created) works", () => {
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
  r = E.apply(mustering(s), { type: "player_setup", side: "p2", detachment: "Test Wing", name: "Blue" });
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
  assert.equal(E.apply(mustering(s), { type: "layout", map_id: "m7" }).state.map_id, "m7");
  const g = E.recordAction(structuredClone(s), { type: "move", unit: 1, x: 12, y: 10 }, "player");
  assert.deepEqual(g.journal.map((j) => j.action.type), ["move"]);
});

test("review fixes: the journal never blocks a proposal, roster import works on plain ids without touching its input, no map clears the layout", () => {
  const base = started([inf(1, "p1", 10, 10)]), cur = structuredClone(base), prop = structuredClone(base);
  base.journal = [{ action: { type: "move" } }]; cur.journal = [{ action: { type: "dice" } }]; prop.journal = [{ action: { type: "effect" } }];
  prop.units[0].x = 12;
  assert.equal(E.rebaseProposal(base, prop, cur).conflicts, undefined);

  E.useDatasheets([{ slug: "Test-Grunts", name: "Test Grunts", base: "32mm", profiles: [{ M: '6"', W: "1" }] }]);
  const s = deepFreeze(mustering(started([inf(1, "p1", 10, 10, 2)])));
  const action = deepFreeze({ type: "roster_import", side: "p1", parsed: { name: "L", faction: "Grunts", detachments: [], units: [{ name: "Test Grunts" }, { name: "Missing" }] }, create: false,
    plan: [{ index: 0, roster: { name: "Test Grunts" }, loadout: [{ kind: "Grunt", gear: ["Rifle"] }, { kind: "Grunt", gear: ["Rifle"] }], unit: 1, sheet: "Test-Grunts" },
           { index: 1, roster: { name: "Missing" }, loadout: [], unit: null, sheet: null }] });
  const r = E.apply(s, action);
  assert.equal(r.state.units[0].datasheet, "Test-Grunts");
  assert.deepEqual(r.state.units[0].models.map((m) => m.gear), [["Rifle"], ["Rifle"]]);
  assert.deepEqual([r.applied[0].linked, r.applied[0].skipped], [1, ["Missing"]]);
  E.useDatasheets([]);

  const m = E.apply(E.apply(mustering(started([inf(1, "p1", 10, 10)])), { type: "layout", map_id: "m7" }).state, { type: "layout", map_id: null });
  assert.equal("map_id" in m.state, false);
});

test("the battle can't start with nothing on the table: advancing the phase is refused, and the turn is unchanged", () => {
  const empty = E.upgradeState({ version: 2, board: { width: 44, height: 60 }, units: [] });
  assert.throws(() => E.apply(empty, { type: "phase", to: "next" }), /Nothing is on the table yet/);
  const one = E.upgradeState({ version: 2, board: { width: 44, height: 60 }, units: [inf(1, "p1", 10, 10)] });
  assert.equal(E.apply(one, { type: "phase", to: "next" }).state.turn.started, true, "with a unit on the table it advances as before");
});

test("a move with corners around an enemy is checked along the corners and costs the route", () => {
  const s = started([inf(1, "p1", 10, 10, 1), inf(2, "p2", 12, 10, 1)]);
  const around = E.apply(s, { type: "move", unit: "U1", x: 14, y: 10, route: [[12, 12]] });
  assert.ok(!around.warnings.some((w) => /passes through/.test(w)), JSON.stringify(around.warnings));
  assert.equal(around.applied[0].moved, E.round2(2 * Math.hypot(2, 2)));
  assert.equal(around.state.units[0].routes[0].length, 3, "the given corner is kept as given");
  const straight = E.apply(s, { type: "move", unit: "U1", x: 14, y: 10 });
  assert.ok(straight.warnings.some((w) => /^U1: passes through U2 \(model 1, leg 1\)$/.test(w)), JSON.stringify(straight.warnings));
});

test("model_routes give each model its own corners; unit corners shift by the model's offset", () => {
  const s = started([inf(1, "p1", 10, 10, 2), inf(2, "p2", 13, 10, 1)]);
  const r = E.apply(s, { type: "move", unit: "U1", x: 15, y: 10, route: [[11, 12], [13, 12]] }, {}, { allow_overrun: true });
  const u = r.state.units[0];
  assert.deepEqual(u.routes[1].slice(0, 2).map((p) => p.map(E.round2)), [[11.4, 10, 0], [12.4, 12, 0]], "model 2 starts 1.4 right of the unit centre");
  const per = E.apply(s, { type: "move", unit: "U1", x: 15, y: 10, model_routes: [[[11, 12]]] }, {}, { allow_overrun: true });
  assert.equal(per.state.units[0].routes[0].length, 3);
  assert.equal(per.state.units[0].routes[1].length, 2, "a model with no list goes straight");
  assert.throws(() => E.apply(s, { type: "move", unit: "U1", x: 15, y: 10, route: [["a", 1]] }), /route is a list/);
});

test("a move costing more than the allowance by its route fails unless allow_overrun", () => {
  const s = started([inf(1, "p1", 10, 10, 1), inf(2, "p2", 13, 10, 1)]);
  const a = { type: "move", unit: "U1", x: 16, y: 10, route: [[13, 14]] };
  assert.throws(() => E.apply(s, a), /moves 10\.00″ > allowance 6\.00″/);
  const r = E.apply(s, a, {}, { allow_overrun: true });
  assert.ok(r.warnings.some((w) => /U1 moves 10\.00″ > allowance/.test(w)), JSON.stringify(r.warnings));
  assert.equal(r.applied[0].moved, 10);
});

test("move_type sets the unit's move type, and rejects an unknown one", () => {
  const s = started([inf(1, "p1", 10, 10, 1)]);
  const r = E.apply(s, { type: "move_type", unit: "U1", kind: "advance" });
  assert.equal(E.moveType(r.state, r.state.units[0]), "advance");
  assert.throws(() => E.apply(s, { type: "move_type", unit: "U1", kind: "teleport" }), /kind must be one of/);
  assert.ok(!E.AGENT_ACTIONS.includes("move_type") && E.ACTION_TYPES.includes("move_type"));
});

test("a move's rules come from world.rules", () => {
  const s = started([inf(1, "p1", 10, 10, 1), inf(2, "p2", 12, 10, 1)]);
  const rules = () => [{ name: "Fleet", lifts: ["pass_models"], summary: "", text: "" }];
  const r = E.apply(s, { type: "move", unit: "U1", x: 14, y: 10 }, { rules });
  assert.ok(!r.warnings.some((w) => /passes through/.test(w)), JSON.stringify(r.warnings));
});

test("a deployment move onto solid or low terrain warns, and costs nothing", () => {
  const ctx = E.terrainContext([], [{ kind: "solid", polygon: [[15, 0], [17, 0], [17, 20], [15, 20]] }, { kind: "low", polygon: [[30, 30], [32, 30], [32, 32], [30, 32]] }]);
  const d = E.upgradeState({ version: 2, board: { width: 44, height: 60 }, units: [inf(1, "p1", 10, 10, 1), inf(2, "p1", 0, 0, 1, { locationState: "undeployed" })] });
  const s = E.apply(d, { type: "start_deployment", attacker: "p1" }).state;
  assert.ok(E.deploymentStatus(s).active);
  const r = E.apply(s, { type: "move", unit: "U1", x: 16, y: 10 }, { terrain: ctx });
  assert.ok(r.warnings.some((w) => /^U1: .*solid/.test(w)), JSON.stringify(r.warnings));
  assert.equal(r.applied[0].moved, 0);
  assert.ok(E.apply(s, { type: "move", unit: "U1", x: 31, y: 31 }, { terrain: ctx }).warnings.some((w) => /^U1: .*low/.test(w)));
});

test("a later move of the same unit in the phase continues its route", () => {
  const s = started([inf(1, "p1", 10, 10, 1), inf(2, "p2", 12, 10, 1)]);
  const one = E.apply(s, { type: "move", unit: "U1", x: 14, y: 10, route: [[12, 12]] });
  const two = E.apply(one.state, { type: "move", unit: "U1", x: 14, y: 8 }, {}, { allow_overrun: true });
  assert.ok(!two.warnings.some((w) => /passes through/.test(w)), JSON.stringify(two.warnings));
  assert.equal(two.applied[0].moved, E.round2(2 * Math.hypot(2, 2) + 2));
  const three = E.apply(one.state, { type: "move", unit: "U1", x: 14, y: 8, route: [[14, 9]] }, {}, { allow_overrun: true });
  assert.equal(three.state.units[0].routes[0].length, 5, "corners are appended to the route so far, untidied");
});

test("attached members follow the lead's corners, each shifted by its own start", () => {
  const s = started([inf(1, "p1", 10, 10, 1), inf(2, "p1", 10, 14, 1, { attachedTo: 1 }), inf(3, "p2", 12, 10, 1), inf(4, "p2", 12, 14, 1)]);
  const around = E.apply(s, { type: "move", unit: "U1", x: 14, y: 10, route: [[12, 12]] });
  assert.ok(!around.warnings.some((w) => /passes through/.test(w)), JSON.stringify(around.warnings));
  assert.deepEqual(around.applied.map((a) => a.moved), [5.66, 5.66], JSON.stringify(around.applied));
  assert.deepEqual(around.state.units[1].routes[0].map((p) => p.map(E.round2)), [[10, 14, 0], [12, 16, 0], [14, 14, 0]]);
  const straight = E.apply(s, { type: "move", unit: "U1", x: 14, y: 10 });
  assert.equal(straight.warnings.filter((w) => /passes through/.test(w)).length, 2, JSON.stringify(straight.warnings));
});

const centreOf = (u, i) => E.modelCenter(u, u.models[i]);
const moved3 = () => {
  const s = started([inf(1, "p1", 10, 10, 3, { angle: 20 }), inf(2, "p2", 30, 30, 1)]);
  const r = E.apply(s, { type: "move", unit: "U1", x: 14, y: 12, rotation: 50, route: [[12, 14]] });
  return { s, state: r.state };
};

test("back to start returns the unit and its members to their origin and clears the route", () => {
  const { state } = moved3(), u0 = state.units[0], o = structuredClone(u0.origin);
  assert.ok(u0.routes, "the move left a route");
  const r = E.apply(state, { type: "move_reset", unit: "U1" });
  const u = r.state.units[0];
  u.origin.models.forEach((w, i) => { const c = centreOf(u, i); assert.ok(Math.abs(c.x - o.models[i].x) < 1e-9 && Math.abs(c.y - o.models[i].y) < 1e-9, "model " + i); });
  assert.ok(Math.abs(u.x - o.x) < 1e-9 && Math.abs(u.y - o.y) < 1e-9 && u.angle === o.angle);
  assert.equal(u.routes, undefined);
  assert.equal(u.moveCost, undefined);
  const mine = (st) => (st.log || []).filter((e) => e.kind === "move" && String(e.unit) === String(u.id));
  const moved = structuredClone(state); E.recordMoves(moved);
  assert.equal(mine(moved).length, 1, "the move was logged");
  const after = E.apply(moved, { type: "move_reset", unit: "U1" }).state; E.recordMoves(after);
  assert.equal(mine(after).length, 0, "no move entry once it is back");
  // a member of the unit on the table goes back too
  const s2 = started([inf(1, "p1", 10, 10, 2), inf(3, "p1", 14, 10, 1, { attachedTo: 1 })]);
  const m = E.apply(s2, { type: "move", unit: "U1", x: 13, y: 10 }).state;
  assert.notEqual(m.units[1].x, 14);
  const back = E.apply(m, { type: "move_reset", unit: "U1" }).state;
  assert.equal(back.units[0].x, 10); assert.equal(back.units[1].x, 14);
});

test("back to start for one model leaves the others where they are", () => {
  const { state } = moved3(), before = state.units[0];
  const r = E.apply(state, { type: "move_reset", unit: "U1", model: 0 }), u = r.state.units[0], o = u.origin.models[0];
  const c0 = centreOf(u, 0);
  assert.ok(Math.abs(c0.x - o.x) < 1e-9 && Math.abs(c0.y - o.y) < 1e-9);
  for (const i of [1, 2]) { const a = centreOf(before, i), b = centreOf(u, i); assert.ok(Math.abs(a.x - b.x) < 1e-9 && Math.abs(a.y - b.y) < 1e-9, "model " + i); }
  assert.equal(u.routes[0].length, 1, "its route is just the origin point");
  assert.throws(() => E.apply(state, { type: "move_reset", unit: "U1", model: 9 }), /model out of range/);
});

test("back to start after a save and reload", () => {
  const { state } = moved3();
  const reloaded = E.upgradeState(JSON.parse(JSON.stringify(state)));
  const u = E.apply(reloaded, { type: "move_reset", unit: "U1" }).state.units[0], o = u.origin;
  o.models.forEach((w, i) => { const c = centreOf(u, i); assert.ok(Math.abs(c.x - w.x) < 1e-9 && Math.abs(c.y - w.y) < 1e-9); });
  assert.equal(u.angle, o.angle); assert.equal(u.routes, undefined);
});

test("back to start fails when the unit has no origin", () => {
  const s = started([inf(1, "p1", 10, 10, 1)]); delete s.units[0].origin;
  assert.throws(() => E.apply(s, { type: "move_reset", unit: "U1" }), /no move to undo/);
  assert.ok(!E.AGENT_ACTIONS.includes("move_reset") && E.ACTION_TYPES.includes("move_reset"));
});

const worldHeading = (u, i) => ((u.models[i].angle ?? 0) + (u.angle ?? 0));
const wrapDiff = (a, b) => Math.abs((((a - b) % 360) + 540) % 360 - 180);
const turnedVehicle = () => {
  const s = started([inf(1, "p1", 10, 10, 3, { angle: 10 })]);
  s.units[0].models.forEach((m, i) => { m.angle = 15 * i; }); E.resetOrigin(s.units[0]);
  return s;
};

test("back to start for one model restores its world heading after the unit turned", () => {
  const s = turnedVehicle(), u0 = s.units[0], o = u0.origin;
  const r = E.apply(s, { type: "move", unit: "U1", x: 12, y: 10, rotation: 40 }).state;
  const back = E.apply(r, { type: "move_reset", unit: "U1", model: 1 }).state.units[0], c = centreOf(back, 1);
  assert.ok(Math.abs(c.x - o.models[1].x) < 1e-9 && Math.abs(c.y - o.models[1].y) < 1e-9);
  assert.ok(wrapDiff(worldHeading(back, 1), o.models[1].angle + o.angle) < 1e-9, "world heading " + worldHeading(back, 1));
});

test("back to start for a turned vehicle unit restores each model's angle", () => {
  const s = turnedVehicle(), o = s.units[0].origin;
  const r = E.apply(s, { type: "move", unit: "U1", x: 12, y: 10, rotation: 40 }).state;
  const back = E.apply(r, { type: "move_reset", unit: "U1" }).state.units[0];
  assert.equal(back.angle, o.angle);
  back.models.forEach((m, i) => assert.ok(wrapDiff(m.angle, o.models[i].angle) < 1e-9, "model " + i));
});

test("a move with an empty route is tidied like a move with none", () => {
  const s = started([inf(1, "p1", 10, 10, 1, { move: 20 })]);
  const one = E.apply(s, { type: "move", unit: "U1", x: 14, y: 10, route: [[12, 13]] }).state;
  const none = E.apply(one, { type: "move", unit: "U1", x: 16, y: 10 }, {}, { allow_overrun: true });
  assert.equal(none.state.units[0].routes[0].length, 2, "nothing is in the way, so the route tidies to one leg");
  for (const empty of [{ route: [] }, { model_routes: [] }, { model_routes: [[]] }]) {
    const r = E.apply(one, { type: "move", unit: "U1", x: 16, y: 10, ...empty }, {}, { allow_overrun: true });
    assert.deepEqual(r.state.units[0].routes, none.state.units[0].routes, JSON.stringify(empty));
    assert.deepEqual(r.applied, none.applied);
  }
});

test("the AI's warnings name both dense walls a leg crosses", () => {
  const sq = (x0, x1) => ({ feature_id: "w" + x0, feature_type: "dense", catalogue_id: "piece-t", geometry: { type: "Polygon", coordinates: [[[x0, 0], [x1, 0], [x1, 20], [x0, 20], [x0, 0]]] } });
  const s = started([inf(1, "p1", 10, 10, 1, { vehicle: true, keywords: ["VEHICLE"], move: 12 })]);
  const r = E.apply(s, { type: "move", unit: "U1", x: 20, y: 10 }, { terrain: E.terrainContext([sq(13, 14), sq(16, 17)]) });
  assert.ok(r.warnings.some((w) => /^U1: crosses 2 dense walls \(model 1, leg 1\)$/.test(w)), JSON.stringify(r.warnings));
});

test("a move works out its cost once", () => {
  // Every sweep of a vehicle's leg reads the terrain's solid pieces once, and so does the end-of-move terrain test.
  const ctx = E.terrainContext([]), solid = ctx.solid;
  let reads = 0;
  Object.defineProperty(ctx, "solid", { get() { reads++; return solid; } });
  const s = started([inf(1, "p1", 10, 10, 1, { vehicle: true, move: 12 })]);
  E.apply(s, { type: "move", unit: "U1", x: 16, y: 10 }, { terrain: ctx });
  assert.equal(reads, 3, "one sweep to tidy the route, one to cost it, one end-of-move terrain test");
  reads = 0;
  E.apply(s, { type: "move", unit: "U1", x: 16, y: 10, route: [[13, 12]] }, { terrain: ctx });
  assert.equal(reads, 2, "with corners: the straight line (clear, so it is the cost), the end-of-move terrain test");
});
