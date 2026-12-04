import { test } from "node:test";
import assert from "node:assert/strict";
import * as E from "../js/engine.js";

// Invented names only (test/names.test.js).
const inf = (id, side, x, y, n = 3, extra = {}) => ({
  id, name: "Squad " + id, side, x, y, angle: 0, move: 6, bonus: 0, footprint: { kind: "base", w: 25.4, l: 25.4 }, locationState: "deployed",
  keywords: ["INFANTRY"], models: Array.from({ length: n }, (_, i) => ({ x: i * 1.5, y: 0 })), ...extra,
});
const game = (units, extra = {}) => E.upgradeState({ version: 2, board: { width: 44, height: 60 }, setup: { players: { p1: { role: "attacker" }, p2: { role: "defender" } } },
  turn: { started: true, round: 1, active: "p1", phase: "movement" }, units, ...extra });
const ctx = () => E.terrainContext([]);
const opts = (extra = {}) => ({ ctx: ctx(), rulesOf: () => [], zoneOf: () => null, ...extra });

test("coherency is reported for both armies, with the stray models by number", () => {
  const a = inf(1, "p1", 10, 10), b = inf(2, "p2", 10, 40);
  a.models[2].x = 8; // #3 stands off on its own
  b.models[0].x = -5; // #1 stands off on its own
  const s = game([a, b]);
  const c = E.coherency(s, a);
  assert.deepEqual(c.stray.map((x) => [x.unit, x.mid]), [[1, 3]]);
  assert.ok(c.stray[0].nearest > 2);
  const rows = E.unitWarnings(s, opts()).filter((r) => r.kind === "coherency");
  assert.deepEqual(rows.map((r) => [r.side, r.unit, r.severity, r.mids]), [["p1", "Squad 1", "problem", { 1: [3] }], ["p2", "Squad 2", "problem", { 2: [1] }]]);
  assert.match(rows[0].text, /Squad 1 model #3 \(nearest \d+\.\d\d″\)/);
});

test("a stray model keeps its number after an earlier model is removed", () => {
  const a = inf(1, "p1", 10, 10, 5);
  a.models[4].x = 14; // #5 off on its own
  const s = game([a]);
  E.removeModelsById(s, a, [1]);
  a.models[1].x = 10; // #3, now second in the list, strays too; #2 and #4 stay together
  const c = E.coherency(s, a);
  assert.deepEqual(c.stray.map((x) => x.mid), [3, 5]);
  assert.match(c.issues[0], /Squad 1 model #3 /);
  assert.doesNotMatch(c.issues[0], /model #2 /);
  assert.deepEqual(E.unitWarnings(s, opts())[0].mids, { 1: [3, 5] });
});

test("an attached unit gives one row naming both members, bodyguard first", () => {
  const body = inf(40, "p1", 10, 10, 3, { name: "Crew 2" }), lead = inf(41, "p1", 10, 10, 1, { attachedTo: 40, name: "Boss 2" });
  lead.models[0].x = 9; // the leader stands off on its own
  const s = game([lead, body]);
  const rows = E.unitWarnings(s, opts());
  assert.equal(rows.length, 1, JSON.stringify(rows));
  assert.equal(rows[0].unit, "Crew 2 + Boss 2");
  assert.deepEqual(rows[0].units, [40, 41]);
  assert.deepEqual(rows[0].mids, { 41: [1] });
  assert.match(rows[0].text, /Boss 2 model #1/);
});

test("a stray leader under a bodyguard listed first names only the leader's model", () => {
  const body = inf(40, "p1", 10, 10, 3, { name: "Crew 2" }), lead = inf(41, "p1", 10, 10, 1, { attachedTo: 40, name: "Boss 2" });
  lead.models[0].x = 9;
  const rows = E.unitWarnings(game([body, lead]), opts());
  assert.equal(rows.length, 1, JSON.stringify(rows));
  assert.deepEqual(rows[0].mids, { 41: [1] }, "the bodyguard is not flagged as a whole");
});

test("a unit too spread out with no model on its own names every member as a whole", () => {
  // A chain of 8 models 1.5″ apart: each has a neighbour within 2″, but the ends are more than 8″ apart.
  const body = inf(50, "p1", 5, 10, 7, { name: "Crew 3" }), lead = inf(51, "p1", 5, 10, 1, { attachedTo: 50, name: "Boss 3" });
  lead.models[0].x = 7 * 1.5;
  const rows = E.unitWarnings(game([body, lead]), opts());
  assert.equal(rows.length, 1, JSON.stringify(rows));
  assert.match(rows[0].text, /Models more than/);
  assert.deepEqual(rows[0].mids, { 50: [], 51: [] });
});

test("a unit moved over its allowance this phase gives a move row", () => {
  const a = inf(1, "p1", 10, 10);
  const s = game([a]);
  E.resetOrigin(a);
  a.x += 10;
  const rows = E.unitWarnings(s, opts());
  assert.deepEqual(rows.map((r) => [r.kind, r.severity, r.unit]), [["move", "problem", "Squad 1"]]);
  assert.match(rows[0].text, /over the 6″ allowance/);
  assert.deepEqual(E.unitWarnings(s, opts({ ctx: null })), [], "no move rows without the terrain context");
});

test("a move through an enemy names the model by its number", () => {
  const a = inf(1, "p1", 10, 10, 2), foe = inf(2, "p2", 14, 10, 1);
  a.models[1].x = 1.2;
  const s = game([a, foe]);
  E.removeModelsById(s, a, [1]); // the survivor is #2
  a.models[0].x = 0;
  E.resetOrigin(a);
  a.x += 5.5;
  const rows = E.unitWarnings(s, opts()).filter((r) => r.kind === "move");
  assert.equal(rows.length, 1, JSON.stringify(rows));
  assert.deepEqual(rows[0].mids, { 1: [2] });
  assert.match(rows[0].text, /model #2/);
  assert.match(rows[0].text, /passes through Squad 2/);
  assert.doesNotMatch(rows[0].text, /\(model \d/, "no model positions left in the text");
});

test("a placed unit outside its zone during deployment gives a deployment row; an empty dedicated transport a caution", () => {
  const a = inf(1, "p1", 30, 30), t = inf(2, "p1", 5, 5, 1, { keywords: ["VEHICLE", "TRANSPORT", "DEDICATED TRANSPORT"], name: "Carrier 1" });
  const s = game([a, t], { turn: { round: 1, active: "p1", phase: "command" } });
  s.setup.deploying = true;
  const zone = [[0, 0], [44, 0], [44, 12], [0, 12], [0, 0]];
  const rows = E.unitWarnings(s, opts({ zoneOf: (u) => (u.side === "p1" ? zone : null) }));
  assert.deepEqual(rows.map((r) => [r.kind, r.unit, r.severity]), [["deployment", "Squad 1", "problem"], ["deployment", "Carrier 1", "caution"]]);
  assert.match(rows[0].text, /not wholly within its deployment zone/);
  assert.deepEqual(rows[0].mids, { 1: [1, 2, 3] }, "the models outside the zone");
  assert.match(rows[1].text, /no unit embarked/);
});

test("a clean table has no warnings", () => {
  const a = inf(1, "p1", 10, 10), b = inf(2, "p2", 10, 40);
  const s = game([a, b]);
  E.resetOrigin(a);
  a.x += 3;
  assert.deepEqual(E.unitWarnings(s, opts()), []);
});

test("placement checks pass over far-off units but still catch overlaps, too-close enemies and engagement", () => {
  const rule = { action: "drop in", enemy: 9 };
  const mine = inf(1, "p1", 10, 10, 1), friend = inf(2, "p1", 30, 10, 1), enemy = inf(3, "p2", 10, 40, 1);
  const s = game([mine, friend, enemy]);
  const at = (x, y) => E.placementError(s, mine, { x, y, angle: 0 }, rule);
  assert.equal(at(10, 10), null, "far from everything");
  assert.match(at(30.5, 10), /^Models overlap Squad 2/);
  assert.equal(at(30 - 1.02, 10), null, "bases just apart do not overlap");
  // 9″ between edges straight on is too close; edges more than 9″ apart diagonally (boxes nearer than 9″) are not.
  assert.match(at(10, 40 - 1 - 9), /^Too close to Squad 3/);
  const diag = 10.3 / Math.SQRT2; // edges 9.3″ apart, boxes about 8.9″
  assert.equal(at(10 - diag, 40 - diag), null, "a diagonal gap over 9″ is far enough");
  // Disembarking: within engagement range of an enemy.
  const ride = inf(4, "p1", 0, 0, 1, { locationState: "embarked", transportId: 2 });
  const s2 = game([ride, friend, inf(5, "p2", 33, 10, 1)]);
  assert.match(E.placementError(s2, ride, { x: 31.5, y: 10, angle: 0 }, { action: "disembark", disembark: 3, engage: 2 }), /^Within engagement range \(2″\) of Squad 5/);
});

test("each line names its own models: a unit-wide line merged with a model's line still names the member as a whole", () => {
  const a = inf(1, "p1", 10, 10, 2), foe = inf(2, "p2", 14, 10, 1);
  const s = game([a, foe]);
  E.resetOrigin(a);
  a.models[1].x = 1.5;
  a.x += 9; // over the 6″ allowance, and model #2 runs through the enemy
  a.routes = [[[10, 10, 0], [19, 10, 0]], [[11.5, 13, 0], [20.5, 10, 0]]];
  const r = E.unitWarnings(s, opts()).find((x) => x.kind === "move");
  assert.ok(r, "a move row");
  assert.equal(r.lineMids.length, r.lines.length);
  assert.equal(r.lineSeverity.length, r.lines.length);
  const over = r.lines.findIndex((l) => /allowance/.test(l)), through = r.lines.findIndex((l) => /passes through/.test(l));
  assert.ok(over >= 0 && through >= 0, JSON.stringify(r.lines));
  assert.deepEqual(r.lineMids[over], { 1: [] }, "the allowance is about the unit as a whole");
  assert.ok(r.lineMids[through][1].length > 0, "the pass-through names its models");
  assert.deepEqual(r.mids[1], r.lineMids[through][1], "the row's mids are every model a line names");
});

test("a line's severity is its own: a caution in a row with a problem stays a caution", () => {
  const a = inf(1, "p1", 10, 10, 1);
  const s = game([a]);
  E.resetOrigin(a);
  a.x += 10; // over the allowance (a problem) and ends in light terrain (a caution)
  const ctx = E.terrainContext([{ feature_id: "l", feature_type: "light", catalogue_id: "piece-t", geometry: { type: "Polygon", coordinates: [[[18, 8], [22, 8], [22, 12], [18, 12], [18, 8]]] } }]);
  const r = E.unitWarnings(s, opts({ ctx })).find((x) => x.kind === "move");
  assert.ok(r, "a move row");
  assert.equal(r.severity, "problem");
  const ends = r.lines.findIndex((l) => /ends|terrain/i.test(l) && !/allowance/.test(l)), over = r.lines.findIndex((l) => /allowance/.test(l));
  assert.ok(ends >= 0, JSON.stringify(r.lines));
  assert.equal(r.lineSeverity[ends], "caution");
  assert.equal(r.lineSeverity[over], "problem");
});
