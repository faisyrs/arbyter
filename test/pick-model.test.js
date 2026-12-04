// In model mode a press on a unit moves one model, never the whole unit: the model nearest the press, wherever on the
// unit the press lands (near a base's edge, between two models, toward the long end of a hull).
import { test } from "node:test";
import assert from "node:assert/strict";
import { pickModel } from "../js/ui/pick.js";

const at = (pts) => ({ models: pts.map(([x, y]) => ({ x, y })) });
const world = (u, m) => ({ x: m.x, y: m.y }); // models already in table inches

test("a press anywhere on the unit picks the nearest model, never none", () => {
  const u = at([[10, 10], [13.5, 10], [17, 10]]);
  assert.equal(pickModel(u, { x: 10.1, y: 10 }, world), 0, "on a model");
  assert.equal(pickModel(u, { x: 12.1, y: 10.4 }, world), 1, "between two models, nearer the second");
  assert.equal(pickModel(u, { x: 18.6, y: 10 }, world), 2, "toward the long end of a hull, past half its width");
});

test("a unit with no models has nothing to pick", () => {
  assert.equal(pickModel({ models: [] }, { x: 0, y: 0 }, world), -1);
});

import { resetTarget } from "../js/ui/pick.js";

test("Back to start in Model mode acts on the model last pressed, by its number; in Unit mode on the whole unit", () => {
  const u = { id: 7, models: [{ mid: 1 }, { mid: 3 }, { mid: 4 }] };
  assert.deepEqual(resetTarget(false, { id: 7, mid: 3 }, u), { mi: -1 }, "Unit mode: the whole unit");
  assert.deepEqual(resetTarget(true, { id: 7, mid: 3 }, u), { mi: 1, mid: 3 }, "Model mode: model #3 (the second in the list)");
  assert.equal(resetTarget(true, { id: 8, mid: 3 }, u), null, "a model of another unit: nothing to reset here");
  assert.equal(resetTarget(true, null, u), null, "no model pressed yet");
  assert.equal(resetTarget(true, { id: 7, mid: 2 }, u), null, "that model is gone (a casualty)");
});
