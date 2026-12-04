import { test } from "node:test";
import assert from "node:assert/strict";
import { RULESET, clampPm1 } from "../js/ruleset.js";
import * as E from "../js/engine.js";

test("the ruleset's numbers live in one place, and the engine uses them", () => {
  assert.deepEqual(RULESET.phases, ["command", "movement", "shooting", "charge", "fight", "end"]);
  assert.equal(RULESET.rounds, 5);
  assert.equal(E.PHASES, RULESET.phases);
  assert.equal(E.ENGAGEMENT_RANGE, RULESET.engagementRange);
  assert.equal(E.PILE_IN, RULESET.pileIn);
  assert.equal(E.OBJECTIVE_RANGE, RULESET.objectiveRange);
});

test("clampPm1: a stat_pm1 modifier is capped at plus or minus 1", () => {
  assert.equal(clampPm1(-3), -1);
  assert.equal(clampPm1(2), 1);
  assert.equal(clampPm1(0), 0);
  assert.equal(clampPm1(undefined), 0);
});
