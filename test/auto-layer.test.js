// The Unit warnings layer switches itself on while there are warnings and back to the player's setting when they clear.
import { test } from "node:test";
import assert from "node:assert/strict";
import { autoLayer, autoLayerState } from "../js/ui/autoLayer.js";

test("warnings appearing turn the layer on, remembering it was off; clearing turns it back off", () => {
  let s = autoLayerState(null, false);
  assert.deepEqual(s, { on: false, auto: false, prior: null });
  s = autoLayer(s, { hasWarnings: true });
  assert.deepEqual(s, { on: true, auto: true, prior: false });
  s = autoLayer(s, { hasWarnings: true });
  assert.deepEqual(s, { on: true, auto: true, prior: false }, "more warnings change nothing");
  s = autoLayer(s, { hasWarnings: false });
  assert.deepEqual(s, { on: false, auto: false, prior: null });
});

test("a layer the player left on stays on after the warnings clear", () => {
  let s = autoLayer(autoLayerState(null, true), { hasWarnings: true });
  assert.deepEqual(s, { on: true, auto: true, prior: true });
  s = autoLayer(s, { hasWarnings: false });
  assert.deepEqual(s, { on: true, auto: false, prior: null });
});

test("the player's toggle while it is auto-on holds until the warnings clear, then the remembered setting returns", () => {
  let s = autoLayer(autoLayerState(null, false), { hasWarnings: true });
  s = autoLayer(s, { hasWarnings: true, userToggled: true });
  assert.equal(s.on, false, "turned off by the player");
  for (let i = 0; i < 3; i++) s = autoLayer(s, { hasWarnings: true });
  assert.equal(s.on, false, "stays off while the warnings remain");
  s = autoLayer(s, { hasWarnings: false });
  assert.deepEqual(s, { on: false, auto: false, prior: null });

  // Left on before: the player hides it during warnings, and it comes back on once they clear.
  s = autoLayer(autoLayerState(null, true), { hasWarnings: true });
  s = autoLayer(s, { hasWarnings: true, userToggled: true });
  assert.equal(s.on, false);
  s = autoLayer(s, { hasWarnings: false });
  assert.equal(s.on, true);
});

test("a toggle with no warnings is the player's setting", () => {
  let s = autoLayer(autoLayerState(null, false), { userToggled: true });
  assert.deepEqual(s, { on: true, auto: false, prior: null });
  s = autoLayer(s, {});
  assert.deepEqual(s, { on: true, auto: false, prior: null });
  s = autoLayer(s, { userToggled: true });
  assert.deepEqual(s, { on: false, auto: false, prior: null });
});

test("a toggle in the same step as warnings first appear still holds, and clearing restores the setting before", () => {
  let s = autoLayer(autoLayerState(null, true), { hasWarnings: true, userToggled: true });
  assert.deepEqual(s, { on: false, auto: true, prior: true });
  s = autoLayer(s, { hasWarnings: true });
  assert.equal(s.on, false);
  assert.equal(autoLayer(s, { hasWarnings: false }).on, true);
});

test("a saved state is read back as it was, and junk reads as off", () => {
  assert.deepEqual(autoLayerState({ on: true, auto: true, prior: false }), { on: true, auto: true, prior: false });
  assert.deepEqual(autoLayerState({ on: true, auto: false, prior: true }), { on: true, auto: false, prior: null });
  assert.deepEqual(autoLayerState("x", false), { on: false, auto: false, prior: null });
  // A saved auto-on with no warnings on reload goes back to the remembered setting.
  assert.equal(autoLayer({ on: true, auto: true, prior: false }, { hasWarnings: false }).on, false);
});
