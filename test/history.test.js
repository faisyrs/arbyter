// Saved history as keyframes plus per-save changes: E.stateChange, E.applyChange, E.stateAt, what a change says
// (E.changeEntries, E.recordChange) and the app's memory of a game's history (E.historyCache).
import { test } from "node:test";
import assert from "node:assert/strict";
import * as E from "../js/engine.js";

const inf = (id, side, x, y, n = 5, extra = {}) => ({
  id, name: "U" + id, side, x, y, angle: 0, move: 6, bonus: 0, footprint: { kind: "base", w: 32, l: 32 }, locationState: "deployed",
  models: Array.from({ length: n }, (_, i) => ({ x: i * 1.4, y: 0 })), ...extra,
});
const game = (units, extra = {}) => E.upgradeState({ version: 2, board: { width: 44, height: 60 }, setup: { players: { p1: { role: "attacker" }, p2: { role: "defender" } } }, units, ...extra });
const started = (units) => { const s = game(units); s.turn = { round: 1, active: "p1", first: "p1", phase: "movement", started: true }; for (const u of s.units) E.resetOrigin(u); return s; };
const roundTrip = (s, c) => E.applyChange(structuredClone(s), JSON.parse(JSON.stringify(c)));

test("stateChange then applyChange rebuilds the next state exactly", () => {
  const prior = started([inf(1, "p1", 10, 10), inf(2, "p2", 10, 30), inf(3, "p2", 20, 30)]);
  prior.units[0].x = 12; E.recordMoves(prior);
  const next = structuredClone(prior);
  next.units[0].x = 16; E.recordMoves(next);                                   // a move, its log entry updated in place
  next.units[1].models[0].wounds = 0; next.units[1].models[0].slain = true;    // damage
  next.units[1].models.splice(2, 1);                                           // a model removed
  E.addEffect(next, next.units[1], { label: "Pinned" });                       // an effect
  next.log.push({ kind: "dice", seq: 99, dice: [3] });                         // a new entry
  next.units = next.units.filter((u) => u.id !== 3);                           // a unit removed
  next.score.p1.cp = 4; delete next.obstacles;                                 // a field changed, a key removed
  const c = E.stateChange(prior, next);
  assert.ok(c, "a change");
  assert.deepEqual(roundTrip(prior, c), JSON.parse(JSON.stringify(next)));
  assert.deepEqual(c.p.units.d, [3]);
  assert.deepEqual(c.d, ["obstacles"]);
  assert.deepEqual(c.p.units.p["2"].p.models.d, [3], "the removed model, by mid");
  // Units reordered, a log entry removed, an entry without seq: still exact.
  const odd = structuredClone(next); odd.units.reverse(); odd.log.splice(0, 1); odd.log.push({ kind: "note" });
  assert.deepEqual(roundTrip(next, E.stateChange(next, odd)), JSON.parse(JSON.stringify(odd)));
  // No units or log on one side; duplicate unit ids.
  const bare = { version: 2, board: { width: 44, height: 60 } };
  assert.deepEqual(roundTrip(bare, E.stateChange(bare, next)), JSON.parse(JSON.stringify(next)));
  assert.deepEqual(roundTrip(next, E.stateChange(next, bare)), bare);
  const dup = structuredClone(next); dup.units.push(structuredClone(dup.units[0]));
  assert.deepEqual(roundTrip(next, E.stateChange(next, dup)), JSON.parse(JSON.stringify(dup)));
  assert.deepEqual(roundTrip(dup, E.stateChange(dup, next)), JSON.parse(JSON.stringify(next)));
  // Undefined keys are not part of the saved state, and an unchanged state's change is empty.
  assert.deepEqual(E.stateChange(next, { ...next, asOf: undefined }), {});
  // applyChange leaves its input alone.
  const before = JSON.stringify(prior); E.applyChange(prior, c); assert.equal(JSON.stringify(prior), before);
});

test("a save that moves a unit stores only the fields that changed", () => {
  const prior = started([inf(1, "p1", 10, 10, 10, { keywords: ["INFANTRY", "BATTLELINE"], loadout: [{ name: "Rifle", count: 10 }] }), inf(2, "p2", 10, 30), inf(3, "p2", 20, 30)]);
  for (const m of prior.units[0].models) m.gear = ["Rifle", "Knife"];
  const next = structuredClone(prior);
  const u = next.units[0];
  u.x = 14; u.y = 12; for (const m of u.models) { m.x += 4; m.y += 2; }
  const c = E.stateChange(prior, next);
  assert.deepEqual(Object.keys(c.p.units.p), ["1"], "only the moved unit");
  assert.deepEqual(c.p.units.p["1"].s, { x: 14, y: 12 });
  assert.deepEqual(c.p.units.p["1"].p.models.p["1"], { s: { x: 4, y: 2 } }, "each model's new position only");
  assert.ok(JSON.stringify(c).length < 400, JSON.stringify(c).length + " bytes: " + JSON.stringify(c));
});

// Rows as the database holds them: the first save is a keyframe with the whole state; others hold only their change.
function saves(states) {
  return states.slice(1).map((s, i) => (i === 0
    ? { revision: 1, keyframe: true, prior_state: JSON.parse(JSON.stringify(states[0])), next_state: JSON.parse(JSON.stringify(s)) }
    : { revision: i + 1, keyframe: false, change: JSON.parse(JSON.stringify(E.stateChange(states[i], s))) }));
}
const fromKeyframe = (rows, r) => { const k = rows.filter((x) => x.revision <= r && x.keyframe).at(-1).revision; return rows.filter((x) => x.revision >= k && x.revision <= r); };

test("stateAt rebuilds a revision from its keyframe and the changes after it", () => {
  const states = [started([inf(1, "p1", 10, 10), inf(2, "p2", 10, 30)])];
  for (let i = 1; i < 30; i++) { const s = structuredClone(states.at(-1)); s.units[i % 2].x += 1; if (i === 12) s.turn.phase = "shooting"; states.push(s); }
  const rows = saves(states);
  assert.deepEqual(rows.filter((r) => r.keyframe).map((r) => r.revision), [1], "only the first save holds a whole state");
  for (const r of [1, 5, 11, 12, 29]) assert.deepEqual(E.stateAt(fromKeyframe(rows, r)), JSON.parse(JSON.stringify(states[r])), "revision " + r);
  // A later keyframe (a save sent without a change) starts a new run.
  rows[19] = { revision: 20, keyframe: true, next_state: JSON.parse(JSON.stringify(states[20])) };
  assert.deepEqual(E.stateAt(fromKeyframe(rows, 25)), JSON.parse(JSON.stringify(states[25])));
  assert.equal(fromKeyframe(rows, 25).length, 6);
  // A game's first save (the states before and after it) reads as a keyframe.
  assert.deepEqual(E.stateAt([{ revision: 1, keyframe: true, prior_state: states[0], next_state: states[1] }]), states[1]);
  assert.throws(() => E.stateAt([{ revision: 3, change: rows[2].change }]), /keyframe/);
});

test("undo three saves back restores that save's log, though a move entry was updated in place since", () => {
  const s0 = started([inf(1, "p1", 10, 10), inf(2, "p2", 10, 30)]);
  const states = [s0];
  for (let i = 1; i <= 5; i++) { const s = structuredClone(states.at(-1)); s.units[0].x = 10 + i; E.recordMoves(s); states.push(s); }
  const rows = saves(states);
  const move = (s) => s.log.find((e) => e.kind === "move");
  assert.equal(move(states[5]).seq, move(states[2]).seq, "one entry, updated in place");
  // Undo of revision 3 saves the state before it: revision 2's, whose move entry ends at x 12.
  const back = E.stateAt(fromKeyframe(rows, 2));
  assert.deepEqual(back, JSON.parse(JSON.stringify(states[2])));
  assert.equal(move(back).distance, 2);
  assert.equal(move(E.stateAt(fromKeyframe(rows, 5))).distance, 5);
  // The updated entry is stored whole in each change, so the change alone gives the revision's entries.
  assert.deepEqual(E.changeEntries(rows[3].change).map((e) => [e.kind, e.distance]), [["move", 4]]);
});

test("an undo that removed entries is undone by redo", () => {
  const s1 = started([inf(1, "p1", 10, 10)]);
  const s2 = structuredClone(s1); E.useStratagem(s2, "p1", { name: "Careen", cp: 0 }, s2.units[0]); s2.log.push({ kind: "dice", seq: 50, dice: [6] });
  // Revision 3 undoes revision 2 (saves s1 again); revision 4 redoes it (saves s2 again).
  const states = [s1, s1, s2, structuredClone(s1), structuredClone(s2)];
  const rows = saves(states);
  assert.equal(rows[2].change.p.log.d.length, 2, "the undo removes both entries");
  assert.deepEqual(E.stateAt(fromKeyframe(rows, 3)), JSON.parse(JSON.stringify(s1)));
  assert.deepEqual(E.stateAt(fromKeyframe(rows, 4)), JSON.parse(JSON.stringify(s2)));
  assert.deepEqual(E.changeEntries(rows[3].change).map((e) => e.kind), ["stratagem", "dice"]);
});

test("a recorded change carries what describeChanges says about the save, and still rebuilds the state", () => {
  const a = started([inf(1, "p1", 10, 10), inf(2, "p2", 10, 30), inf(3, "p2", 30, 30)]);
  const b = structuredClone(a);
  b.units[0].x = 14; b.units[1].locationState = "reserves"; b.units[2].models.splice(0, 2); b.score.p1.primary = 5; b.turn.phase = "shooting";
  const c = E.recordChange(a, b);
  assert.deepEqual(c.e, E.describeChanges(a, b));
  assert.deepEqual(c.e.map((x) => x.type), ["phase", "score", "moved", "location", "models"]);
  assert.deepEqual(E.applyChange(a, c), JSON.parse(JSON.stringify(b)));
  assert.equal(E.recordChange(a, structuredClone(a)).e, undefined, "nothing to say");
});

test("the app's memory rebuilds recent revisions without a network request", async () => {
  const loads = [];
  const h = E.historyCache({ load: async (r, upTo) => { loads.push([r, upTo]); throw Error("no network in this test"); } });
  h.reset("g1");
  let cur = started([inf(1, "p1", 10, 10), inf(2, "p2", 10, 30)]);
  h.put(0, cur);
  h.setRows([]);
  const all = [cur];
  for (let rev = 1; rev <= 60; rev++) {
    const next = structuredClone(cur); next.turn.phase = ["command", "movement", "shooting", "charge", "fight"][Math.floor(rev / 4) % 5]; next.units[rev % 2].x += 0.5;
    h.put(rev, next, "save", E.stateChange(h.peek(rev - 1), next));
    all.push(next); cur = next;
  }
  assert.deepEqual(h.rowsAt(60).map((r) => r.action), Array(60).fill("save"), "the revision list is known without fetching it");
  // Every revision saved in this session, however far back, is rebuilt from memory.
  for (const r of [59, 30, 1, 0, 60]) assert.deepEqual(await h.state(r), JSON.parse(JSON.stringify(all[r])), "revision " + r);
  assert.deepEqual(loads, []);
  // A state from memory is a copy.
  (await h.state(60)).units[0].x = -1;
  assert.equal(h.peek(60).units[0].x, cur.units[0].x);
  // A save by someone else (a revision missing from the list) makes the list unknown, so it is fetched again.
  h.put(62, cur);
  assert.equal(h.rowsAt(62), null);
  h.reset("g2");
  assert.equal(h.peek(60), null);
});

test("reaching back before the game was opened fetches the rows once, then rebuilds from memory", async () => {
  const states = [started([inf(1, "p1", 10, 10)])];
  for (let i = 1; i < 12; i++) { const s = structuredClone(states.at(-1)); s.units[0].x += 1; states.push(s); }
  const rows = saves(states);
  const loads = [];
  const h = E.historyCache({ load: async (r, upTo, from) => { loads.push([r, upTo, from]); return fromKeyframe(rows, upTo).filter((x) => x.revision >= (from ?? 1)); } });
  h.reset("g1");
  h.put(11, states[11]); // the game as loaded
  assert.deepEqual(await h.state(6), JSON.parse(JSON.stringify(states[6])));
  assert.deepEqual(loads, [[6, 10, undefined]], "from the keyframe up to the loaded revision");
  for (const r of [1, 3, 9, 10, 11]) assert.deepEqual(await h.state(r), JSON.parse(JSON.stringify(states[r])), "revision " + r);
  assert.equal(loads.length, 1);
});

test("a reach back starts after the newest state memory holds below it", async () => {
  const states = [started([inf(1, "p1", 10, 10)])];
  for (let i = 1; i < 12; i++) { const s = structuredClone(states.at(-1)); s.units[0].x += 1; states.push(s); }
  const rows = saves(states);
  const loads = [];
  const h = E.historyCache({ load: async (r, upTo, from) => { loads.push([r, upTo, from]); return rows.filter((x) => x.revision >= from && x.revision <= upTo); } });
  h.reset("g1");
  h.put(4, states[4]); h.put(11, states[11]);
  assert.deepEqual(await h.state(8), JSON.parse(JSON.stringify(states[8])));
  assert.deepEqual(loads, [[8, 10, 5]], "only revisions 5 to 10");
});

test("historyPoint reads turn, log number and setup from a row's columns", () => {
  assert.deepEqual(E.historyPoint({ revision: "4", action: "save", turn: { round: 2 }, log_seq: 9, setup: { deploying: true } }),
    { revision: 4, action: "save", turn: { round: 2 }, logSeq: 9, setup: { deploying: true } });
  assert.deepEqual(E.historyPoint({ revision: 3, action: "move", turn: { round: 1 }, log_seq: 5, setup: null }),
    { revision: 3, action: "move", turn: { round: 1 }, logSeq: 5, setup: null });
});

test("saves made through actions store units and log entries one by one, never whole lists", () => {
  let saved = started([inf(1, "p1", 10, 10), inf(2, "p2", 10, 30), inf(3, "p1", 20, 10), inf(4, "p2", 20, 30)]);
  const steps = [
    { type: "move", unit: "U1", x: 13, y: 10 }, { type: "move", unit: "U3", x: 23, y: 12 }, { type: "move", unit: "U1", x: 14, y: 11 },
    { type: "damage", unit: "U2", wounds: 2 }, { type: "score", side: "p1", kind: "primary", delta: 3, reason: "hold" }, { type: "phase", to: "next" },
    { type: "move", unit: "U2", x: 12, y: 28 },
  ];
  for (const a of steps) {
    const next = E.apply(structuredClone(saved), a, {}, { allow_overrun: true }).state;
    E.recordSave(saved, next);
    const c = E.stateChange(saved, next);
    assert.ok(c, a.type);
    assert.ok(!("units" in (c.s || {})) && !("log" in (c.s || {})), a.type + ": " + Object.keys(c.s || {}));
    assert.ok((c.p.units?.s || []).length === 0, a.type + " stores whole units");
    if (a.type === "move") assert.ok(JSON.stringify(c).length < 1500, a.type + " " + JSON.stringify(c).length + " bytes");
    saved = JSON.parse(JSON.stringify(next));
  }
});

test("the history reader fetches from `from` when memory can rebuild the revision before it, else from the keyframe", async () => {
  const paths = [];
  const r = E.historyReader(async (p) => { paths.push(p); return p.includes("keyframe=is.true") ? [{ revision: 3 }] : p.includes("prior_state") ? [{ prior_state: { units: [] } }] : []; });
  await r.load("g", 8, 10, 5);
  assert.deepEqual(paths, ["tabletop_events?game_id=eq.g&and=(revision.gte.5,revision.lte.10)&select=revision,keyframe,change,next_state&order=revision.asc"], "no keyframe query");
  paths.length = 0;
  await r.load("g", 8, 8);
  assert.match(paths[0], /revision=lte\.8&keyframe=is\.true/);
  assert.match(paths[1], /and=\(revision\.gte\.3,revision\.lte\.8\)/);
  paths.length = 0;
  assert.deepEqual(await r.load("g", 0, 4), [{ revision: 0, next_state: { units: [] } }]);
  // Long ranges are read a page (1000 rows) at a time.
  paths.length = 0;
  await r.rows("g", 1, 2500);
  assert.deepEqual(paths.map((p) => p.match(/gte\.(\d+),revision\.lte\.(\d+)/).slice(1).join("-")), ["1-1000", "1001-2000", "2001-2500"]);
});

test("the app's history memory loads through the reader, passing on where to start", async () => {
  const { appSource } = await import("./app-source.js");
  assert.match(appSource(), /E\.historyCache\(\{ load: \(rev, upTo, from\) => reader\.load\(encodeURIComponent\(cloudGameId\), rev, upTo, from\) \}\)/);
});

test("describeChanges reports a unit removed, named from the state before", () => {
  const a = started([inf(1, "p1", 10, 10), inf(2, "p2", 10, 30)]), b = structuredClone(a);
  b.units = b.units.filter((u) => u.id !== 2);
  assert.deepEqual(E.describeChanges(a, b), [{ type: "removed", unit: "U2", id: 2 }]);
  assert.deepEqual(E.stepCaption(a, b), ["U2 removed"]);
});

test("rebuildStates copies out only the revisions asked for, rebuilding the rest in passing", () => {
  const s0 = { a: 1, log: [] }, rows = [{ revision: 1, next_state: s0 }];
  let s = s0;
  for (let r = 2; r <= 6; r++) { const n = { ...s, a: r }; rows.push({ revision: r, change: E.stateChange(s, n) }); s = n; }
  assert.deepEqual(E.rebuildStates(rows).map((x) => x.revision), [1, 2, 3, 4, 5, 6], "every revision when none is named");
  const some = E.rebuildStates(rows, undefined, [2, 5]);
  assert.deepEqual(some.map((x) => [x.revision, x.state.a]), [[2, 2], [5, 5]]);
  some[0].state.a = 99;
  assert.equal(some[1].state.a, 5, "each is its own copy");
});

test("a history that starts at a keyframe after revision 1 (Muster saves aren't kept) rebuilds and reads from there", async () => {
  const a = started([inf(1, "p1", 10, 10), inf(2, "p2", 10, 30)]), b = structuredClone(a);
  b.units[0].x = 14;
  const rows = [{ revision: 5, action: "save", keyframe: true, next_state: a }, { revision: 6, action: "move", keyframe: false, change: E.stateChange(a, b) }];
  const got = E.rebuildStates(rows, undefined);
  assert.deepEqual(got.map((x) => x.revision), [5, 6]);
  assert.deepEqual(got[0].state, JSON.parse(JSON.stringify(a)));
  assert.equal(got[1].state.units[0].x, 14);
  assert.deepEqual(E.stateAt(rows), JSON.parse(JSON.stringify(b)));
  assert.deepEqual(E.savedHistory(rows).effective, [5, 6]);
  // The state before the first save is that first row's own state when it keeps no prior state.
  const r = E.historyReader(async (p) => p.startsWith("tabletop_events") ? [{ prior_state: null, next_state: a }] : []);
  assert.deepEqual(await r.start("g"), a);
  const r2 = E.historyReader(async () => [{ prior_state: { units: [] }, next_state: a }]);
  assert.deepEqual(await r2.start("g"), { units: [] });
});

test("every app save goes through the Muster-aware saveGameState; saved history is closed during Muster", async () => {
  const { appSource } = await import("./app-source.js");
  const { readFileSync } = await import("node:fs");
  const hud = appSource(), page = readFileSync(new URL("../index.html", import.meta.url), "utf8");
  for (const [name, src] of [["hud.js", hud], ["index.html", page]]) {
    const direct = (src.match(/rpc\/tabletop_commit/g) || []).length;
    assert.equal(direct, name === "hud.js" ? 1 : 0, name + " calls tabletop_commit directly " + direct + " times");
  }
  assert.equal((page.match(/window\.saveGameState\(/g) || []).length, 2, "both Save buttons");
  assert.match(hud, /rpc\/tabletop_muster_save/);
  assert.match(hud, /p_change: E\.musterActive\(savedBaseline\(\)\) \? null/);
  assert.equal((hud.match(/musterNoHistory\(\)\) return/g) || []).length, 3, "undo/redo, roll back, replay");
});

test("the first saved revision after Muster can't be undone, but later ones can", () => {
  const ev = (...r) => r.map(([revision, action]) => ({ revision, action }));
  assert.deepEqual(E.savedStepTarget(ev([5, "save"]), "undo", 5), { error: "nothing" });
  assert.deepEqual(E.savedStepTarget(ev([5, "save"], [6, "move"]), "undo", 6), { revision: 6 });
  assert.deepEqual(E.savedStepTarget(ev([5, "save"], [6, "move"], [7, "undo"], [8, "undo"]), "undo", 8), { error: "nothing" });
  assert.deepEqual(E.savedStepTarget(ev([5, "save"], [6, "move"], [7, "undo"], [8, "undo"]), "redo", 8), { revision: 5 });
  assert.deepEqual(E.savedStepTarget(ev([1, "save"]), "undo", 1), { revision: 1 }, "a game with no Muster saves still undoes revision 1");
});

test("a game whose Muster ended at its first save replays from that save, and its first save can't be undone", async () => {
  const done = started([inf(1, "p1", 10, 10), inf(2, "p2", 10, 30)]);
  done.setup.muster = { done: true, map: { id: null, how: "preset" } };
  const inMuster = structuredClone(done); inMuster.setup.muster = { map: { id: null, how: "preset" } }; delete inMuster.turn;
  // Rows saved before the commit stopped keeping a Muster state as revision 1's prior state, and rows saved after.
  for (const prior of [inMuster, null]) {
    const r = E.historyReader(async (p) => p.startsWith("tabletop_events") ? [{ prior_state: prior, next_state: done }] : []);
    assert.deepEqual(await r.start("g"), done, "the replay starts at the first save, not in Muster");
    assert.equal(await r.hasStart("g"), false, "no state before the first save");
  }
  const ev = [{ revision: 1, action: "save" }];
  assert.deepEqual(E.savedStepTarget(ev, "undo", 1, { noStart: true }), { error: "nothing" });
  assert.deepEqual(E.savedStepTarget([...ev, { revision: 2, action: "move" }], "undo", 2, { noStart: true }), { revision: 2 });
  // A copy of a deployment carries a finished Muster from the start: the state before its first save is real.
  const copy = E.historyReader(async () => [{ prior_state: done, next_state: done }]);
  assert.equal(await copy.hasStart("g"), true);
  assert.deepEqual(E.savedStepTarget(ev, "undo", 1, { noStart: false }), { revision: 1 });
});
