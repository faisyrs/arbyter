// Muster in the app (js/hud.js): the map label the phase bar and the Muster sheet show, and finishing Muster, evaluated
// from the page's own source with stubs for the table.
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";

const hud = readFileSync(new URL("../js/hud.js", import.meta.url), "utf8");
/** One top-level line or function of hud.js, from `start` to the first line that closes it at column 0. */
function sourceOf(start) {
  const i = hud.indexOf(start);
  assert.ok(i >= 0, "found " + start);
  if (start.startsWith("const ")) return hud.slice(i, hud.indexOf("\n", i));
  return hud.slice(i, hud.indexOf("\n}\n", i) + 2);
}

test("the Muster map label reads a map record: to choose, a plain board, or the map's dispositions", () => {
  const label = new Function("mapList", "activeCatalogMap", sourceOf("const mapLabel =") + "\n" + sourceOf("function musterMapLabel(") + "\nreturn musterMapLabel;");
  const row = { id: "m-a", disposition_a: "Take and Hold", disposition_b: "Disruption", variant: "A" };
  assert.equal(label(null, null)(null), "map to choose");
  assert.equal(label(null, null)({ id: null, how: "preset" }), "Plain board");
  assert.equal(label([row], null)({ id: "m-a", how: "rolled", roll: 1 }), "Take and Hold / Disruption A");
  // After a reload the catalogue list isn't loaded yet; the map on the board names it.
  assert.equal(label(null, { map: row })({ id: "m-a", how: "picked" }), "Take and Hold / Disruption A");
});

test("Muster done acts, saves, then opens the roll-off; a refused finish saves nothing", async () => {
  const make = (refuse) => {
    const calls = [];
    const fn = new Function("snap", "act", "render", "commit", "openDeployment", "toast", sourceOf("async function finishMuster(") + "\nreturn finishMuster;")(
      () => calls.push("snap"), (a) => { if (refuse) throw Error("both sides need an army"); calls.push(a.type); }, () => calls.push("render"),
      async (kind, why) => calls.push("commit " + kind + " " + why), () => calls.push("roll-off"), (m) => calls.push("toast " + m));
    return { fn, calls };
  };
  const ok = make(false); await ok.fn();
  assert.deepEqual(ok.calls, ["snap", "muster_done", "render", "commit save Muster done", "roll-off"]);
  const no = make(true); await no.fn();
  assert.deepEqual(no.calls, ["snap", "toast both sides need an army"]);
});

test("the deployment sheet sends a game still in Muster back to Muster", () => {
  const body = sourceOf("function openDeployment(");
  assert.match(body.split("\n")[1], /musterActive\(gs\(\)\)\) return openMuster\(\)/);
});
