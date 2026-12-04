// Saved history as keyframes plus per-save changes: E.stateChange, E.applyChange, E.stateAt, E.isKeyframe and the
// app's cache of recent revisions (E.historyCache).
import { test } from "node:test";
import assert from "node:assert/strict";
import * as E from "../js/engine.js";

const inf = (id, side, x, y, n = 5, extra = {}) => ({
  id, name: "U" + id, side, x, y, angle: 0, move: 6, bonus: 0, baseSize: 32, locationState: "deployed",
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
  E.addEffect(next, next.units[1], { label: "Pinned" });                             // an effect
  next.log.push({ kind: "dice", seq: 99, dice: [3] });                         // a new entry
  next.units = next.units.filter((u) => u.id !== 3);                           // a unit removed
  next.score.p1.cp = 4; delete next.obstacles;                                 // a key changed, a key removed
  next.log = next.log.filter((e) => e.kind !== "dice" || e.seq === 99);
  const c = E.stateChange(prior, next);
  assert.ok(c, "a change");
  assert.deepEqual(roundTrip(prior, c), JSON.parse(JSON.stringify(next)));
  assert.deepEqual(c.units.removed, [3]);
  assert.deepEqual(c.keys.removed, ["obstacles"]);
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
  // An undefined key is not part of the saved state.
  const und = { ...next, asOf: undefined };
  assert.deepEqual(E.stateChange(next, und).keys, { set: {}, removed: [] });
});

test("a save that moves one unit stores that unit only", () => {
  const prior = started([inf(1, "p1", 10, 10), inf(2, "p2", 10, 30), inf(3, "p2", 20, 30)]);
  const next = structuredClone(prior);
  next.units[2].x = 22;
  const c = E.stateChange(prior, next);
  assert.deepEqual(c.units.set.map((u) => u.id), [3]);
  assert.deepEqual([c.units.removed, c.keys, c.log], [[], { set: {}, removed: [] }, { set: [], removed: [] }]);
  assert.ok(JSON.stringify(c).length < JSON.stringify(next).length / 2);
});

// Rows as the database holds them: a keyframe carries the whole state in next_state, other rows only their change.
function saves(states, every = 20) {
  const rows = [];
  let since = null;
  states.forEach((s, i) => {
    if (i === 0) return;
    const key = E.isKeyframe(states[i - 1], s, since);
    rows.push(key ? { revision: i, keyframe: true, next_state: JSON.parse(JSON.stringify(s)) } : { revision: i, keyframe: false, change: JSON.parse(JSON.stringify(E.stateChange(states[i - 1], s))) });
    since = key ? 0 : since + 1;
  });
  return rows;
}
const fromKeyframe = (rows, r) => { const k = rows.filter((x) => x.revision <= r && x.keyframe).at(-1).revision; return rows.filter((x) => x.revision >= k && x.revision <= r); };

test("stateAt rebuilds a revision from its keyframe and the changes after it", () => {
  const states = [started([inf(1, "p1", 10, 10), inf(2, "p2", 10, 30)])];
  for (let i = 1; i < 30; i++) { const s = structuredClone(states.at(-1)); s.units[i % 2].x += 1; if (i === 12) s.turn.phase = "shooting"; states.push(s); }
  const rows = saves(states);
  assert.deepEqual(rows.filter((r) => r.keyframe).map((r) => r.revision), [1, 12], "the first save, then a phase change");
  for (const r of [1, 5, 11, 12, 29]) assert.deepEqual(E.stateAt(fromKeyframe(rows, r)), JSON.parse(JSON.stringify(states[r])), "revision " + r);
  assert.equal(fromKeyframe(rows, 11).length, 11);
  // Old rows (whole prior and next, no change) read as keyframes.
  assert.deepEqual(E.stateAt([{ revision: 7, prior_state: states[6], next_state: states[7] }]), states[7]);
  assert.throws(() => E.stateAt([{ revision: 3, change: rows[2].change }]), /keyframe/);
});

test("a save is a keyframe at a new phase or round, and every 20th save", () => {
  const a = started([inf(1, "p1", 10, 10)]), b = structuredClone(a);
  b.units[0].x = 11;
  assert.equal(E.isKeyframe(a, b, 0), false);
  assert.equal(E.isKeyframe(a, b, 18), false, "19 changes in a row");
  assert.equal(E.isKeyframe(a, b, 19), true, "the 20th is a keyframe");
  assert.equal(E.isKeyframe(a, b, null), true, "no keyframe yet");
  assert.equal(E.isKeyframe(null, b, 0), true);
  for (const [k, v] of [["phase", "shooting"], ["round", 2], ["active", "p2"], ["started", false]]) {
    const c = structuredClone(b); c.turn[k] = v;
    assert.equal(E.isKeyframe(a, c, 0), true, k);
  }
  assert.deepEqual(saves([a, ...Array.from({ length: 41 }, (_, i) => { const s = structuredClone(a); s.units[0].x = i; return s; })]).filter((r) => r.keyframe).map((r) => r.revision), [1, 21, 41]);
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
});

test("an undo that removed entries is undone by redo", () => {
  const s1 = started([inf(1, "p1", 10, 10)]);
  const s2 = structuredClone(s1); E.useStratagem(s2, "p1", { name: "Careen", cp: 0 }, s2.units[0]); s2.log.push({ kind: "dice", seq: 50, dice: [6] });
  // Revision 3 undoes revision 2 (saves s1 again); revision 4 redoes it (saves s2 again).
  const states = [s1, s1, s2, structuredClone(s1), structuredClone(s2)];
  const rows = saves(states);
  assert.equal(rows[2].change.log.removed.length, 2, "the undo removes both entries");
  assert.deepEqual(E.stateAt(fromKeyframe(rows, 3)), JSON.parse(JSON.stringify(s1)));
  assert.deepEqual(E.stateAt(fromKeyframe(rows, 4)), JSON.parse(JSON.stringify(s2)));
});

test("the cache keeps revisions back to the start of the 8th phase before the current one", () => {
  const pts = [];
  const phases = ["command", "movement", "shooting", "charge", "fight"];
  let rev = 0;
  for (let p = 0; p < 12; p++) for (let k = 0; k < 3; k++) pts.push({ revision: ++rev, turn: { round: 1 + Math.floor(p / 10), active: p % 10 < 5 ? "p1" : "p2", phase: phases[p % 5], started: true } });
  // 12 phases of 3 saves: the current phase is the 12th (revisions 34-36); the 8th before it is the 4th (10-12).
  assert.equal(E.keepFrom(pts, 8), 10);
  assert.equal(E.keepFrom(pts.slice(0, 6), 8), 1, "fewer phases than that: keep all");
});

test("undo within the last 8 phases makes no network request", async () => {
  const loads = [];
  const h = E.historyCache({ load: async (r) => { loads.push(r); throw Error("no network in this test"); } });
  h.reset("g1");
  const s = started([inf(1, "p1", 10, 10), inf(2, "p2", 10, 30)]);
  h.put(0, s);
  h.setRows([]);
  const phases = ["command", "movement", "shooting", "charge", "fight"];
  let rev = 0, cur = s;
  for (let p = 0; p < 10; p++) for (let k = 0; k < 4; k++) {
    cur = structuredClone(cur); cur.turn.phase = phases[p % 5]; cur.turn.active = p % 10 < 5 ? "p1" : "p2"; cur.units[0].x += 0.5;
    h.put(++rev, cur, "save");
  }
  assert.deepEqual(h.rowsAt(rev).map((r) => r.action), Array(40).fill("save"), "the revision list is known without fetching it");
  // Undo the latest save: the state before it, and redo's state, come from memory.
  assert.equal((await h.state(rev - 1)).units[0].x, cur.units[0].x - 0.5);
  assert.equal((await h.state(rev)).units[0].x, cur.units[0].x);
  // 10 phases of 4 saves: the current one is the 10th, the 8th before it the 2nd (revisions 5-8). Revision 4 is
  // further back, so it is fetched.
  assert.ok(h.has(5) && !h.has(4));
  await assert.rejects(h.state(4), /no network/);
  assert.deepEqual(loads, [4]);
  // A state from the cache is a copy: changing it leaves the cache alone.
  (await h.state(rev)).units[0].x = -1;
  assert.equal(h.peek(rev).units[0].x, cur.units[0].x);
  // A save by someone else (a revision missing from the list) makes the list unknown, so it is fetched again.
  h.put(rev + 2, cur);
  assert.equal(h.rowsAt(rev + 2), null);
  h.reset("g2");
  assert.equal(h.peek(rev), null);
});

test("states fetched from a keyframe are cached, so a second undo there needs no request", async () => {
  const states = [started([inf(1, "p1", 10, 10)])];
  for (let i = 1; i < 8; i++) { const s = structuredClone(states.at(-1)); s.units[0].x += 1; states.push(s); }
  const rows = saves(states);
  const loads = [];
  const h = E.historyCache({ load: async (r) => { loads.push(r); return fromKeyframe(rows, r); } });
  h.reset("g1");
  assert.deepEqual(await h.state(6), JSON.parse(JSON.stringify(states[6])));
  assert.deepEqual(await h.state(4), JSON.parse(JSON.stringify(states[4])));
  assert.deepEqual(loads, [6]);
});

test("historyPoint reads turn, log number and setup from new rows and from old ones", () => {
  assert.deepEqual(E.historyPoint({ revision: "4", action: "save", turn: { round: 2 }, log_seq: 9, setup: { deploying: true } }),
    { revision: 4, action: "save", turn: { round: 2 }, logSeq: 9, setup: { deploying: true } });
  assert.deepEqual(E.historyPoint({ revision: 3, action: "move", kturn: { round: 1 }, klogSeq: 5, ksetup: null }),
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
    assert.ok(!("units" in c.keys.set) && !("log" in c.keys.set), a.type + ": " + Object.keys(c.keys.set));
    if (!E.isKeyframe(saved, next, 0)) assert.ok(c.units.set.length <= 2, a.type + " stores " + c.units.set.length + " units"); // a new phase is a keyframe anyway
    saved = JSON.parse(JSON.stringify(next));
  }
});
