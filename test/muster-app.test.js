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

test("Muster done acts, saves, clears local undo, then opens the roll-off; unsaved, the game stays in Muster", async () => {
  const make = ({ refuse = false, saved = true, saving = false, online = true, conflict = false } = {}) => {
    const calls = [], game = { done: false };
    const env = {
      E: { musterOver: () => game.done }, gs: () => ({}), cloudGameId: "g1", saving, online: () => online, refuseMove: () => false,
      stateNow: () => "before", restoreSnap: (s) => { calls.push("restore " + s); game.done = false; }, clearLocalHistory: () => calls.push("clear undo"),
      act: (a) => { if (refuse) throw Error("both sides need an army"); game.done = true; calls.push(a.type); }, render: () => {},
      commit: async (kind, why) => { calls.push("commit " + kind + " " + why); if (conflict) game.done = false; return saved; },
      openDeployment: () => calls.push("roll-off"), toast: (m) => calls.push("toast " + m.split(":")[0].split(";")[0]),
    };
    const fn = new Function(...Object.keys(env), "let finishingMuster = false;\n" + sourceOf("async function finishMuster(") + "\nreturn finishMuster;")(...Object.values(env));
    return { fn, calls, game };
  };
  const ok = make(); await ok.fn();
  assert.deepEqual(ok.calls, ["muster_done", "commit save Muster done", "clear undo", "roll-off"]);
  const refused = make({ refuse: true }); await refused.fn();
  assert.deepEqual(refused.calls, ["toast both sides need an army"]);
  const unsaved = make({ saved: false }); await unsaved.fn();
  assert.deepEqual(unsaved.calls, ["muster_done", "commit save Muster done", "restore before", "toast Muster done wasn't saved"]);
  assert.equal(unsaved.game.done, false);
  // A conflict reloads the game from the cloud (still in Muster): nothing to put back over it.
  const conflict = make({ saved: false, conflict: true }); await conflict.fn();
  assert.deepEqual(conflict.calls, ["muster_done", "commit save Muster done"]);
  const busy = make({ saving: true }); await busy.fn();
  assert.deepEqual(busy.calls, ["toast A save is in progress"]);
  const offline = make({ online: false }); await offline.fn();
  assert.deepEqual(offline.calls, ["toast Muster done is saved to the cloud game"]);
});

test("the deployment sheet sends a game still in Muster back to Muster", () => {
  const body = sourceOf("function openDeployment(");
  assert.match(body.split("\n")[1], /musterActive\(gs\(\)\)\) return openMuster\(\)/);
});

test("a copied game with Muster keeps its own map, and a map roll lands only on the game it was rolled in", () => {
  assert.match(hud, /if \(lay\.value !== "lists" && !state\.setup\?\.muster\) \{ if \(lay\.value\) state\.map_id = lay\.value;/);
  const muster = sourceOf("function openMuster(");
  assert.match(muster, /gid = cloudGameId/);
  assert.match(muster, /if \(gid !== cloudGameId \|\| !E\.musterActive\(gs\(\)\)\) \{ rb\(\); return; \} setMap\(/);
  assert.match(muster, /act\(\{ type: "muster_clear_army", side: x \}\)/);
});
