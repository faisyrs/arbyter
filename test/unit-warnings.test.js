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
