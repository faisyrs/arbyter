// The movement phase's Reserves button opens the units that can come onto the table, with the buttons that place them.
import { test } from "node:test";
import assert from "node:assert/strict";
import { appSource } from "./app-source.js";

const body = (src, name) => {
  const at = src.indexOf("function " + name + "(");
  assert.ok(at >= 0, name + " exists");
  return src.slice(at, src.indexOf("\n}\n", at));
};

test("Reserves lists the active side's reserves and embarked units, each with its arrival buttons", () => {
  const src = appSource(), f = body(src, "openReserves");
  assert.match(f, /unitPicker\(/, "the same picker as the Units list");
  assert.match(f, /actions: arrivalButtons/, "each unit has the buttons that place it");
  assert.match(f, /u\.side === side/, "only the side whose turn it is");
  assert.match(f, /locationState === "reserves"/);
  assert.match(f, /locationState === "embarked"/);
  assert.match(f, /!lead\(u\)/, "attached leaders come with their unit");
  assert.doesNotMatch(f, /btn\("Select"/, "no Select-then-find-the-drawer step");
  assert.match(src, /btn\("Reserves", openReserves\)/, "the movement phase bar opens it");
});
