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
  const make = ({ refuse = false, saved = true, saving = false, online = true, conflict = false, switchGame = false } = {}) => {
    const calls = [], game = { done: false };
    let open = null;
    const env = {
      E: { musterOver: () => game.done }, gs: () => ({}), saving, online: () => online, refuseMove: () => false,
      stateNow: () => "before", restoreSnap: (s) => { calls.push("restore " + s); game.done = false; }, clearLocalHistory: () => calls.push("clear undo"),
      act: (a) => { if (refuse) throw Error("both sides need an army"); game.done = true; calls.push(a.type); }, render: () => {},
      commit: async (kind, why) => { calls.push("commit " + kind + " " + why); if (conflict) game.done = false; if (switchGame) open("g2"); return saved; },
      openDeployment: () => calls.push("roll-off"), toast: (m) => calls.push("toast " + m.split(":")[0].split(";")[0]),
    };
    const made = new Function(...Object.keys(env), "let finishingMuster = false, cloudGameId = 'g1';\n" + sourceOf("async function finishMuster(") + "\nreturn { finishMuster, open: (g) => { cloudGameId = g; } };")(...Object.values(env));
    open = made.open;
    return { fn: made.finishMuster, calls, game };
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
  // Another game opened while Muster done saved: its table gets no roll-off, and its undo stays.
  const moved = make({ switchGame: true }); await moved.fn();
  assert.deepEqual(moved.calls, ["muster_done", "commit save Muster done"]);
  const busy = make({ saving: true }); await busy.fn();
  assert.deepEqual(busy.calls, ["toast A save is in progress"]);
  const offline = make({ online: false }); await offline.fn();
  assert.deepEqual(offline.calls, ["toast Muster done is saved to the cloud game"]);
});

test("the deployment sheet sends a game still in Muster back to Muster", () => {
  const body = sourceOf("function openDeployment(");
  assert.match(body.split("\n")[1], /musterActive\(gs\(\)\)\) return openMuster\(\)/);
});

test("a copied game keeps its own map, and a map roll lands only on the game it was rolled in", () => {
  // Same armies and deployment, and Copy the units on this table, take no Layout: the select is off for them.
  assert.match(hud, /else state = copy\.checked \? cloudState\(\) : E\.newGameState\(await deploymentEndState\(\), \{ keep: "deployment" \}\);/);
  assert.doesNotMatch(hud, /state\.map_id = lay\.value/);
  assert.match(hud, /const kept = deployed\.checked \|\| copy\.checked; lay\.disabled = kept;/);
  const muster = sourceOf("function openMuster(");
  assert.match(muster, /gid = cloudGameId/);
  assert.match(muster, /if \(gid !== cloudGameId \|\| !E\.musterActive\(gs\(\)\)\) \{ rb\(\); return; \} setMap\(/);
  assert.match(muster, /act\(\{ type: "muster_clear_army", side: x \}\)/);
});

test("saved undo makes no request during Muster, and doesn't step back into Muster from the first save after it", async () => {
  const E = await import("../js/engine.js");
  const game = (muster) => ({ version: 2, board: { width: 44, height: 60 }, units: [], log: [], setup: { muster } });
  const make = ({ table, rows, hasStart }) => {
    const calls = [];
    const env = {
      E, online: () => true, toast: (m) => calls.push("toast " + m), gs: () => table, savedBaseline: () => table,
      cloudRevision: rows.at(-1)?.revision ?? 0, cloudGameId: "g1", cloudState: () => table, proposalBaseline: JSON.stringify(table), confirm: () => true,
      savedHist: () => h, eventRows: async () => { calls.push("rows"); return rows; },
      reader: { hasStart: async () => { calls.push("hasStart"); return hasStart; } }, reloadLatest: async () => calls.push("reload"),
      selected: null, units: [], savedRedo: null, rings: false, losTarget: null, render: () => {}, $: () => ({}),
      cloudLoadState: async () => calls.push("load"),
      window: { saveChange: () => null, saveGameState: async (g, base, st, kind) => { calls.push("save " + kind); return base + 1; }, noteSaved: () => {} },
    };
    const h = E.historyCache({ load: async (rev) => [{ revision: rev, keyframe: true, next_state: game({ done: true }) }] });
    const src = "let undoing = false;\n" + sourceOf("const inMuster =") + "\n" + sourceOf("const musterNoHistory =") + "\n" + sourceOf("async function savedStep(") + "\nreturn savedStep;";
    return { fn: new Function(...Object.keys(env), src)(...Object.values(env)), calls };
  };
  const during = make({ table: game({}), rows: [], hasStart: true }); await during.fn("undo");
  assert.deepEqual(during.calls, ["toast Muster has no history yet: undo and replay start at deployment."], "no request in Muster");
  const first = make({ table: game({ done: true }), rows: [{ revision: 1, action: "save" }], hasStart: false }); await first.fn("undo");
  assert.deepEqual(first.calls, ["rows", "hasStart", "toast Nothing earlier to undo."], "nothing saved back into Muster");
  const copy = make({ table: game({ done: true }), rows: [{ revision: 1, action: "save" }], hasStart: true }); await copy.fn("undo");
  assert.ok(copy.calls.includes("save undo"), "a game with a real start undoes its first save: " + copy.calls.join(", "));
});

test("a rolled map dropped in Muster comes off the board, so the next save doesn't keep it", async () => {
  const E = await import("../js/engine.js");
  const st = E.upgradeState({ version: 2, board: { width: 44, height: 60 }, units: [], rosters: { p1: { name: "A" }, p2: { name: "B" } }, map_id: "m-b",
    setup: { muster: { map: { id: "m-b", how: "rolled", roll: 2, options: ["m-a", "m-b"] } }, players: { p1: { disposition: "Take and Hold" }, p2: { disposition: "Take and Hold" } } } });
  const run = (action) => {
    const units = [], loadedMetadata = structuredClone(st);
    const src = "let activeCatalogMap = { map: { id: 'm-b' } };\n" + sourceOf("function act(") + "\nact(" + JSON.stringify(action) + ");\nreturn activeCatalogMap;";
    return new Function("E", "moveRules", "gs", "world", "units", "loadedMetadata", "applySheets", "refuseMove", "lockedError", src)(E, { ready: true }, () => loadedMetadata, () => ({}), units, loadedMetadata, () => {}, () => {}, () => Error("locked"));
  };
  assert.equal(run({ type: "player_setup", side: "p2", disposition: "Disruption" }), null);
  assert.deepEqual(run({ type: "player_setup", side: "p2", name: "Zed" }), { map: { id: "m-b" } });
});

test("the turn button reads Muster while the players muster", async () => {
  const E = await import("../js/engine.js");
  const el = (tag, attrs, ...kids) => kids.flat().map((k) => (typeof k === "string" ? k : k?.text ?? "")).join("");
  const top = (st) => {
    let shown = "";
    const turnBtn = { replaceChildren: (...k) => { shown = k.map((x) => (typeof x === "string" ? x : x)).join(""); } }, scoreBtn = { replaceChildren: () => {} };
    new Function("E", "gs", "turnBtn", "scoreBtn", "el", "SIDE_COLOR", "SIDE_SHORT", sourceOf("function updateTop(") + "\nupdateTop();")(E, () => E.upgradeState(st), turnBtn, scoreBtn, el, {}, { p1: "P1", p2: "P2" });
    return shown;
  };
  const st = (muster) => ({ version: 2, board: { width: 44, height: 60 }, units: [], setup: { muster } });
  assert.equal(top(st({})), "Muster");
  assert.match(top(st({ done: true, map: { id: null, how: "preset" } })), /^R1 · /);
});
