import { test } from "node:test";
import assert from "node:assert/strict";
import * as E from "../js/engine.js";

const unit = (id, side, x, y, models, extra = {}) => ({ id, name: "U" + id, side, x, y, angle: 0, move: 6, bonus: 0, baseSize: 32, locationState: "deployed", models, ...extra });
const sheet = { name: "Squad", ranged: [{ name: "Mortar", range: '24"', A: "D6+3", BS: "3+", S: "5", AP: "-1", D: "1" }, { name: "Pistol", range: '12"', A: "1" }], melee: [{ name: "Blade", range: "Melee", A: "2" }] };
const sheetOf = () => sheet;
const ctx = E.terrainContext([]);
// Model 1 carries two Mortars, model 2 one Mortar and a Pistol.
const shooter = () => unit(1, "p1", 10, 10, [{ mid: 1, x: 0, y: 0, gear: ["Mortar", "Mortar", "Blade"] }, { mid: 2, x: 1.5, y: 0, gear: ["Mortar", "Pistol", "Blade"] }]);
const foe = (id, x, y) => unit(id, "p2", x, y, [{ mid: 1, x: 0, y: 0 }]);

test("each model gets one label per weapon it carries", () => {
  const labels = E.weaponLabels({ group: [shooter()], targets: [foe(5, 20, 10)], melee: false, ctx, sheetOf });
  const mortars = labels.filter((l) => l.weapon === "Mortar");
  assert.equal(mortars.length, 3);
  assert.equal(labels.length, 4);
  assert.equal(mortars.filter((l) => l.mid === 1).length, 2);
  assert.equal(new Set(labels.map((l) => l.id)).size, labels.length);
  assert.equal(mortars[0].attacks, "D6+3");
  assert.equal(labels.filter((l) => l.weapon === "Pistol").length, 1);
});

test("a label is refused on a target its model can't reach, with the reason", () => {
  const near = foe(5, 20, 10), far = foe(6, 50, 10);
  const wall = E.terrainContext([], [{ kind: "solid", polygon: [[24, 0], [26, 0], [26, 60], [44, 60], [44, 0]] }]);
  const mk = (c, t, melee = false) => E.weaponLabels({ group: [shooter()], targets: t, melee, ctx: c, sheetOf });
  const a = mk(ctx, [near, far]).find((l) => l.weapon === "Mortar");
  assert.equal(a.reach[5].ok, true);
  assert.equal(a.reach[5].reason, null);
  assert.equal(a.reach[6].ok, false);
  assert.match(a.reach[6].reason, /range/);
  const blocked = E.terrainContext([], [{ kind: "solid", polygon: [[14, 0], [16, 0], [16, 60], [14, 60]] }]);
  const b = mk(blocked, [foe(7, 20, 10)]).find((l) => l.weapon === "Mortar");
  assert.equal(b.reach[7].ok, false);
  assert.match(b.reach[7].reason, /see/);
  const c = mk(ctx, [near], true).find((l) => l.weapon === "Blade");
  assert.equal(c.reach[5].ok, false);
  assert.match(c.reach[5].reason, /engaged/);
  const d = mk(ctx, [foe(8, 12.2, 10)], true).find((l) => l.weapon === "Blade");
  assert.equal(d.reach[8].ok, true);
});

test("a fire query counts the placed labels' models and shots for one weapon and target", () => {
  const t = foe(5, 30, 10), t2 = foe(6, 11, 14);
  const labels = E.weaponLabels({ group: [shooter()], targets: [t, t2], melee: false, ctx, sheetOf });
  const mortars = labels.filter((l) => l.weapon === "Mortar");
  const placed = { [mortars[0].id]: 5, [mortars[1].id]: 5, [mortars[2].id]: 6, [labels.find((l) => l.weapon === "Pistol").id]: 5 };
  const q = E.fireQuery(labels, placed, 5, "Mortar");
  assert.deepEqual({ shots: q.shots, models: q.models }, { shots: 2, models: 1 });
  assert.equal(q.halfShots, 0);
  assert.equal(q.coverShots, 0);
  assert.deepEqual(E.fireQuery(labels, placed, 6, "Mortar"), { shots: 1, models: 1, halfShots: 1, coverShots: 0 });
  assert.deepEqual(E.fireQuery(labels, {}, 5, "Mortar"), { shots: 0, models: 0, halfShots: 0, coverShots: 0 });
});

test("a destroyed target's labels go back to No target", () => {
  const t = foe(5, 20, 10), t2 = foe(6, 25, 10);
  const labels = E.weaponLabels({ group: [shooter()], targets: [t, t2], melee: false, ctx, sheetOf });
  const placed = { [labels[0].id]: 5, [labels[1].id]: 6, [labels[2].id]: null };
  t.models = [];
  const out = E.unplaceDestroyed(placed, labels, [t, t2]);
  assert.equal(out[labels[0].id], null);
  assert.equal(out[labels[1].id], 6);
  assert.equal(out[labels[2].id], null);
  t2.locationState = "destroyed";
  assert.equal(E.unplaceDestroyed(out, labels, [t, t2])[labels[1].id], null);
});

// A leader attached to a bodyguard is one target unit: reach to any of its members counts.
const members = (map) => (t) => map[t.id] || [t];

test("a model engaged only with the attached leader may fight the unit", () => {
  const guard = foe(5, 30, 10), leader = foe(6, 11.2, 10); // the leader stands next to model 1 only
  const labels = E.weaponLabels({ group: [shooter()], targets: [guard], melee: true, ctx, sheetOf, membersOf: members({ 5: [guard, leader] }) });
  const blades = labels.filter((l) => l.weapon === "Blade");
  assert.equal(blades.find((l) => l.mid === 1).reach[5].ok, true);
  assert.equal(E.weaponLabels({ group: [shooter()], targets: [guard], melee: true, ctx, sheetOf }).find((l) => l.weapon === "Blade").reach[5].ok, false);
});

test("a model that sees only the attached leader may shoot the unit", () => {
  // A wall hides the bodyguard (beyond x 24); the leader stands in the open.
  const wall = E.terrainContext([], [{ kind: "solid", polygon: [[22, 0], [23, 0], [23, 60], [22, 60]] }]);
  const guard = foe(5, 30, 10), leader = foe(6, 14, 20);
  const labels = E.weaponLabels({ group: [shooter()], targets: [guard], melee: false, ctx: wall, sheetOf, membersOf: members({ 5: [guard, leader] }) });
  const r = labels.find((l) => l.weapon === "Mortar").reach[5];
  assert.equal(r.ok, true);
  assert.equal(r.half, true); // the leader is within half of 24"
  assert.equal(E.weaponLabels({ group: [shooter()], targets: [guard], melee: false, ctx: wall, sheetOf }).find((l) => l.weapon === "Mortar").reach[5].ok, false);
});

test("a target unit is destroyed only when none of its members has a model left", () => {
  const guard = foe(5, 20, 10), leader = foe(6, 22, 10);
  const of = members({ 5: [guard, leader] });
  const labels = E.weaponLabels({ group: [shooter()], targets: [guard], melee: false, ctx, sheetOf, membersOf: of });
  const placed = { [labels[0].id]: 5 };
  guard.models = [];
  assert.equal(E.unplaceDestroyed(placed, labels, [guard], of)[labels[0].id], 5);
  leader.locationState = "destroyed";
  assert.equal(E.unplaceDestroyed(placed, labels, [guard], of)[labels[0].id], null);
});
