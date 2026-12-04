// The Muster stage: both sides bring an army and the map is settled before deployment; then both are locked.
import { test } from "node:test";
import assert from "node:assert/strict";
import * as E from "../js/engine.js";

const base = (muster = {}, extra = {}) => E.upgradeState({ version: E.STATE_VERSION, board: { width: 44, height: 60 }, units: [], setup: { muster }, ...extra });
const rosters = { p1: { name: "Alpha", mission: "Take and Hold" }, p2: { name: "Bravo", mission: "Take and Hold" } };
const row = (id, a, b, variant) => ({ id, disposition_a: a, disposition_b: b, variant });
const disp = (s, a, b) => { E.setPlayerSetup(s, "p1", { disposition: a }); E.setPlayerSetup(s, "p2", { disposition: b }); return s; };

test("musterActive follows setup.muster, and deployment is not pending during it", () => {
  assert.equal(E.musterActive(base({})), true);
  assert.equal(E.musterActive(base({ done: true })), false);
  const none = base(); delete none.setup.muster;
  assert.equal(E.musterActive(none), false);
  const u = { id: 1, name: "U1", side: "p1", locationState: "undeployed", models: [{ x: 0, y: 0 }] };
  assert.equal(E.deploymentStatus(base({}, { units: [u] })).pending, false);
  assert.equal(E.deploymentStatus(base({ done: true }, { units: [u] })).pending, true);
});

test("musterMaps finds the maps for the pair in either order, by variant", () => {
  const maps = [row("m-c", "Take and Hold", "Disruption", "C"), row("m-a", "Take and Hold", "Disruption", "A"), row("m-b", "Take and Hold", "Disruption", "B"), row("m-x", "Purge the Foe", "Purge the Foe", "A")];
  const s = disp(base(), "Disruption", "Take and Hold");
  assert.deepEqual(E.musterMaps(s, maps), { pair: ["Disruption", "Take and Hold"], options: ["m-a", "m-b", "m-c"] });
  assert.deepEqual(E.musterMaps(disp(base(), "Take and Hold", "Disruption"), maps).options, ["m-a", "m-b", "m-c"]);
  assert.deepEqual(E.musterMaps(disp(base(), "Purge the Foe", "Purge the Foe"), maps).options, ["m-x"]);
  assert.deepEqual(E.musterMaps(disp(base(), "Reconnaissance", "Disruption"), maps), { pair: ["Reconnaissance", "Disruption"], options: [] });
  const one = base(); E.setPlayerSetup(one, "p1", { disposition: "Disruption" });
  assert.deepEqual(E.musterMaps(one, maps), { pair: null, options: [] });
});

test("muster_map records a rolled map and refuses a roll that doesn't give it or a preset map", () => {
  const options = ["m-a", "m-b", "m-c"];
  const r = E.apply(base(), { type: "muster_map", map_id: "m-b", how: "rolled", roll: 2, options });
  assert.equal(r.state.map_id, "m-b");
  assert.deepEqual(r.state.setup.muster.map, { id: "m-b", how: "rolled", roll: 2, options });
  assert.throws(() => E.apply(base(), { type: "muster_map", map_id: "m-c", how: "rolled", roll: 2, options }));
  const picked = E.apply(r.state, { type: "muster_map", map_id: null, how: "picked" }).state;
  assert.equal(picked.map_id, undefined);
  assert.deepEqual(picked.setup.muster.map, { id: null, how: "picked" });
  const preset = base(E.newMuster({ mapId: "x", preset: true }));
  assert.deepEqual(preset.setup.muster, { map: { id: "x", how: "preset" } });
  assert.throws(() => E.apply(preset, { type: "muster_map", map_id: "m-a", how: "picked" }));
  assert.throws(() => E.apply(base({ done: true }), { type: "muster_map", map_id: "m-a", how: "picked" }));
});

test("musterStatus reports armies, map and readiness from the state alone", () => {
  const s = base({ map: { id: "m-a", how: "picked" } }, { rosters: { p1: rosters.p1 } });
  const st = E.musterStatus(s, []);
  assert.deepEqual(st.armies, { p1: true, p2: false });
  assert.equal(st.ready, false);
  assert.deepEqual(st.map, { id: "m-a", how: "picked" });
  s.rosters.p2 = rosters.p2;
  assert.equal(E.musterStatus(s, []).ready, true);
  assert.equal(E.musterStatus(s, []).active, true);
});

test("muster_done needs both armies and a map, then logs the muster", () => {
  assert.throws(() => E.apply(base({ map: { id: "m-a", how: "picked" } }, { rosters: { p1: rosters.p1 } }), { type: "muster_done" }));
  assert.throws(() => E.apply(base({}, { rosters }), { type: "muster_done" }));
  const s = E.apply(base({ map: { id: "m-a", how: "picked" } }, { rosters }), { type: "muster_done" }).state;
  assert.equal(s.setup.muster.done, true);
  const last = s.log.at(-1);
  assert.equal(last.kind, "muster");
  assert.equal(last.stage, "muster");
  assert.deepEqual(last.armies, { p1: "Alpha", p2: "Bravo" });
  assert.equal(E.entryMoment(last, s), "Muster");
});

test("after Muster the armies and the map are locked", () => {
  const s = E.apply(base({ map: { id: "m-a", how: "picked" } }, { rosters }), { type: "muster_done" }).state;
  const locked = /Muster is over/;
  assert.throws(() => E.apply(s, { type: "roster_import", side: "p1", parsed: {}, plan: [] }), locked);
  assert.throws(() => E.apply(s, { type: "layout", map_id: "m-b" }), locked);
  assert.throws(() => E.apply(s, { type: "player_setup", side: "p1", detachment: "D" }), locked);
  assert.throws(() => E.apply(s, { type: "player_setup", side: "p1", disposition: "Disruption" }), locked);
  assert.throws(() => E.apply(s, { type: "player_setup", side: "p1", name: "Z" }), locked);
  assert.equal(E.apply(s, { type: "player_setup", side: "p1", role: "attacker" }).state.setup.players.p1.role, "attacker");
  const old = base(); delete old.setup.muster; old.setup.deploying = true;
  assert.throws(() => E.apply(old, { type: "layout", map_id: "m-b" }), locked);
  const mid = base();
  assert.equal(E.apply(mid, { type: "player_setup", side: "p1", detachment: "D" }).state.setup.players.p1.detachment, "D");
});

test("a new game keeping armies opens Muster; keeping deployment keeps the finished Muster and its map", () => {
  const map = { id: "m-a", how: "rolled", roll: 1, options: ["m-a"] };
  const s = base({ done: true, map }, { rosters, map_id: "m-a" });
  const a = E.newGameState(s, { keep: "armies" });
  assert.deepEqual(a.setup.muster, {});
  assert.deepEqual(a.rosters, rosters);
  const d = E.newGameState(s, { keep: "deployment" });
  assert.deepEqual(d.setup.muster, { done: true, map }, "the Muster record goes with the deployment");
  assert.equal(d.map_id, "m-a");
  assert.equal(E.musterActive(d), false);
  assert.equal(E.musterOver(d), true, "armies and the map stay fixed in the copy");
  const old = base(); delete old.setup.muster;
  assert.equal(E.newGameState(old, { keep: "deployment" }).setup.muster, undefined, "a game without Muster gets none");
  assert.equal(E.newGameState(base({ map }, { rosters }), { keep: "deployment" }).setup.muster, undefined, "a Muster not finished isn't copied beside a deployment");
});

test("deployment and the battle can't start while Muster is active", () => {
  const s = base({ map: { id: "m-a", how: "picked" } }, { rosters });
  const first = /Finish Muster first: both armies and the map are needed before deployment/;
  assert.throws(() => E.apply(s, { type: "start_deployment", attacker: "p1" }), first);
  assert.throws(() => E.apply(s, { type: "finish_deployment", firstSide: "p1" }), first);
  assert.throws(() => E.apply(s, { type: "phase", to: "next" }), first);
  const done = E.apply(s, { type: "muster_done" }).state;
  assert.doesNotThrow(() => E.apply(done, { type: "start_deployment", attacker: "p1" }));
});

test("the muster log entry reads as a sentence", () => {
  const mk = (map) => { const s = base({ map }, { rosters }); const r = E.apply(s, { type: "muster_done" }).state; return E.entryText(r.log.at(-1), r); };
  assert.equal(mk({ id: "m-b", how: "rolled", roll: 2, options: ["m-a", "m-b", "m-c"] }), "Muster: Alpha vs Bravo · map m-b (rolled 2)");
  assert.equal(mk({ id: null, how: "picked" }), "Muster: Alpha vs Bravo · map plain board (picked)");
  assert.equal(mk({ id: "m-a", how: "preset" }), "Muster: Alpha vs Bravo · map m-a (preset)");
});

test("applyMapChoice sets a new game's Muster from the map chosen when it is created", () => {
  const fresh = () => ({ version: E.STATE_VERSION, board: { width: 44, height: 60 }, units: [], map_id: "old" });
  const lists = E.applyMapChoice(fresh(), "lists");
  assert.deepEqual(lists.setup.muster, {});
  assert.equal(lists.map_id, undefined);
  assert.equal(E.musterActive(lists), true);
  assert.equal(E.musterStatus(lists, []).map, null);
  const plain = E.applyMapChoice(fresh(), "");
  assert.deepEqual(plain.setup.muster, { map: { id: null, how: "preset" } });
  assert.equal(plain.map_id, undefined);
  assert.ok(E.musterStatus(plain, []).map, "a preset plain board counts as a chosen map");
  const map = E.applyMapChoice(fresh(), "m-a");
  assert.deepEqual(map.setup.muster, { map: { id: "m-a", how: "preset" } });
  assert.equal(map.map_id, "m-a");
  assert.throws(() => E.apply(E.upgradeState(map), { type: "muster_map", map_id: "m-b", how: "picked" }), /preset/);
  // Same armies, from the start: the new game's Muster takes the choice too, and its rosters stay.
  const again = E.applyMapChoice(E.newGameState({ ...fresh(), rosters, setup: { muster: { done: true, map: { id: "old", how: "picked" } } } }, { keep: "armies" }), "lists");
  assert.deepEqual(again.setup.muster, {});
  assert.equal(again.map_id, undefined);
  assert.equal(E.musterStatus(again, []).armies.p1, true);
});

test("muster_clear_army takes one side's army away during Muster, so another can be brought", () => {
  const u = (id, side) => ({ id, name: "U" + id, side, locationState: "undeployed", models: [{ x: 0, y: 0 }] });
  const s = base({ map: { id: "m-a", how: "picked" } }, { units: [u(1, "p1"), u(2, "p2"), u(3, "p1")], rosters: structuredClone(rosters) });
  E.setPlayerSetup(s, "p1", { detachment: "Det", disposition: "Take and Hold", role: "attacker" });
  const r = E.apply(s, { type: "muster_clear_army", side: "p1" });
  assert.deepEqual(r.applied[0].removed, [1, 3]);
  assert.deepEqual(r.state.units.map((x) => x.id), [2]);
  assert.equal(r.state.rosters.p1, undefined);
  assert.equal(r.state.rosters.p2.name, "Bravo");
  assert.deepEqual(E.playerSetup(r.state, "p1"), { role: "attacker" });
  assert.deepEqual(r.state.setup.muster.map, { id: "m-a", how: "picked" }, "the map stays");
  assert.equal(E.musterStatus(r.state, []).armies.p1, false);
  assert.throws(() => E.apply(base({ done: true }, { rosters: structuredClone(rosters) }), { type: "muster_clear_army", side: "p1" }), /during Muster/);
  const none = base(); delete none.setup.muster;
  assert.throws(() => E.apply(none, { type: "muster_clear_army", side: "p1" }), /during Muster/);
  assert.throws(() => E.apply(s, { type: "muster_clear_army", side: "p3" }));
});

test("a rolled map goes when a side's disposition changes during Muster, so it is rolled again; preset and picked maps stay", () => {
  const rolled = { id: "m-b", how: "rolled", roll: 2, options: ["m-a", "m-b", "m-c"] };
  const mk = (map) => { const s = disp(base({ map: structuredClone(map) }, { rosters: structuredClone(rosters), map_id: map.id ?? undefined }), "Take and Hold", "Take and Hold"); return s; };
  const parsed = (mission) => ({ name: "Charlie", faction: "F", detachments: [], units: [], mission });
  const paths = {
    "muster_clear_army": { type: "muster_clear_army", side: "p1" },
    "player_setup disposition": { type: "player_setup", side: "p2", disposition: "Disruption" },
    "roster_import": { type: "roster_import", side: "p2", parsed: parsed("Purge the Foe"), plan: [] },
  };
  for (const [name, action] of Object.entries(paths)) {
    const r = E.apply(mk(rolled), action).state;
    assert.equal(r.setup.muster.map, undefined, name + " drops the rolled map");
    assert.equal(r.map_id, undefined, name + " takes the map off the board");
    assert.equal(E.musterStatus(r, []).ready, false, name + ": Muster can't finish on the old roll");
    for (const kept of [{ id: "m-a", how: "picked" }, { id: "m-a", how: "preset" }]) {
      const k = E.apply(mk(kept), action).state;
      assert.deepEqual(k.setup.muster.map, kept, name + " keeps a " + kept.how + " map");
      assert.equal(k.map_id, "m-a");
    }
  }
  // A change that leaves both dispositions as they were keeps the roll.
  const same = E.apply(mk(rolled), { type: "player_setup", side: "p2", disposition: "Take and Hold" }).state;
  assert.deepEqual(same.setup.muster.map, rolled);
  assert.equal(E.apply(mk(rolled), { type: "player_setup", side: "p1", detachment: "D" }).state.setup.muster.map.how, "rolled");
  const sameList = E.apply(mk(rolled), { type: "roster_import", side: "p2", parsed: parsed("Take and Hold"), plan: [] }).state;
  assert.deepEqual(sameList.setup.muster.map, rolled);
});

test("while the players muster, the AI's brief has no phase prompts and its readme says only to wait", () => {
  const s = E.upgradeState({ version: E.STATE_VERSION, board: { width: 44, height: 60 }, units: [], setup: { muster: {} } });
  assert.deepEqual(E.phasePrompts(s), []);
  const lines = E.buildReadme({ state: s, side: "p2", tool: "get_turn_brief" });
  assert.equal(lines.length, 1, JSON.stringify(lines));
  assert.match(lines[0], /^Muster · /);
  const done = E.upgradeState({ version: E.STATE_VERSION, board: { width: 44, height: 60 }, units: [], setup: { muster: { done: true } } });
  assert.ok(E.phasePrompts(done).length > 0, "prompts come back once Muster is done");
});
