// Opening a game while the board is read-only: the page's own loadGame (index.html) and the HUD's load wrapper, save
// and refused-save handling (js/hud.js), evaluated together with stubs for the network and the table.
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import * as E from "../js/engine.js";
import { rulesGate } from "../js/ui/rulesGate.js";

const hud = readFileSync(new URL("../js/hud.js", import.meta.url), "utf8");
const page = readFileSync(new URL("../index.html", import.meta.url), "utf8");
/** The source of one function (or assignment) from `start` to the brace that closes its body. */
function sourceOf(text, start) {
  const i = text.indexOf(start);
  assert.ok(i >= 0, "found " + start);
  let k = text.indexOf("(", i), depth = 0;
  for (let j = k; j < text.length; j++) {
    if (text[j] === "(") depth++;
    else if (text[j] === ")" && --depth === 0) { k = text.indexOf("{", j); break; }
  }
  for (let j = k; j < text.length; j++) {
    if (text[j] === "{") depth++;
    else if (text[j] === "}" && --depth === 0) return text.slice(i, j + 1);
  }
  throw Error("unclosed " + start);
}
const line = (text, start) => { const i = text.indexOf(start); assert.ok(i >= 0, "found " + start); return text.slice(i, text.indexOf("\n", i)); };

const tableOf = (name, x) => ({ version: 2, board: { width: 44, height: 60 }, name, units: [{ id: name + "1", name: name + " squad", x, y: 10, side: "p1" }] });

/** Game A is open with an unsaved change, its rules still loading; a save is refused. Opening game B releases the
    rules part-way through the load (once B's units are on the table). */
function world() {
  const A = tableOf("A", 5), B = tableOf("B", 30);
  const commits = [], ensureSeen = [], hooks = {};
  let release;
  const holder = { saveRefused() {} };
  const gate = rulesGate(() => new Promise((r) => { release = r; }), () => holder.saveRefused());
  gate.ensure();
  const stubs = {
    E, gate, commits, ensureSeen, hooks, A, B,
    cloudRequest: async (path, opts) => {
      await null;
      if (/rpc\/tabletop_muster_save/.test(path)) { commits.push({ muster: true, ...opts.body }); return 6; }
      if (/rpc\/tabletop_commit/.test(path)) { commits.push(opts.body); if (holder.commitGate) await holder.commitGate; return 99; }
      if (/tabletop_games\?id=eq\.B/.test(path)) return [{ id: "B", name: "Game B", revision: 9, state: structuredClone(B) }];
      throw Error("unexpected request " + path);
    },
    baseLoad: async (state) => { await null; holder.table = structuredClone(state); hooks.onTable?.(); await null; },
    holder,
  };
  const src = `
    let cloudSession = {}, cloudGameId = "A", cloudRevision = 5, proposalGame = "A", pendingPreviews = [], loadedMetadata = { journal: [] };
    let units = [], gameMapId = null, losTarget = null, sheetsRaw = null, replay = null, saving = false, history = [], savedRedo = null;
    holder.table = structuredClone(A);
    const savedStates = E.historyCache({ load: async () => [] });
    window.noteSaved = undefined;
    let proposalBaseline = JSON.stringify(A);
    holder.table.units[0].x = 7; // the unsaved change
    const online = () => !!(cloudSession && cloudGameId && cloudRevision !== null);
    const cloudState = () => holder.table;
    const gs = () => holder.table;
    const render = () => { if (online()) savedHist(); }; // the redraw reads the game's saved history (syncRedo)
    const moveRules = gate, refuseMove = () => !gate.ready;
    const toast = () => {}, applySheets = () => {}, loadSheets = async () => null, clearLocalHistory = () => {}, reloadLatest = async () => {};
    const $ = () => ({ value: "", textContent: "" });
    const confirm = () => true, cloudMessage = () => {}, localStorage = { setItem() {} };
    const location = { href: "https://example.test/" };
    function ensureMoveRules() { ensureSeen.push({ gid: cloudGameId, rev: cloudRevision, baseline: proposalBaseline, table: holder.table.name }); return gate.ensure(); }
    window.ensureMoveRules = ensureMoveRules;
    window.history = { replaceState() {} };
    window.beforeSave = () => {};
    ${line(hud, "const savedHist = ")}
    ${line(hud, "window.noteSaved = ")}
    ${sourceOf(hud, "window.saveChange = ")};
    ${sourceOf(hud, "function savedBaseline(")};
    ${sourceOf(hud, "window.saveGameState = async")};
    ${sourceOf(hud, "async function commit(")}
    ${hud.slice(hud.indexOf("let refusedSave = null;"), hud.indexOf("let refusedSave = null;") + 23)}
    ${sourceOf(hud, "function saveRefused(")}
    holder.saveRefused = saveRefused;
    ${sourceOf(hud, "window.cloudLoadState = async function")};
    const cloudLoadState = (s) => window.cloudLoadState(s);
    ${sourceOf(page, "async function loadGame(")}
    let commitTimer = null, commitPending = null, cpCheckTimer = null;
    return { commit, loadGame, saveRefused, get: () => ({ cloudGameId, cloudRevision, proposalBaseline, refusedSave }), set: (v) => { if ("cloudRevision" in v) cloudRevision = v.cloudRevision; } };`;
  const window = {};
  const api = new Function("window", ...Object.keys(stubs), src)(window, ...Object.values(stubs));
  return { ...api, window, stubs, release: (lib) => release(lib) };
}

test("a save refused while the rules load is not made into another game opened before they arrive", async () => {
  const w = world();
  await w.commit("score", "VP");
  assert.ok(w.get().refusedSave, "the save was refused and kept for later");
  w.stubs.hooks.onTable = () => w.release({ rules: [], abilities: {} }); // the rules arrive once B is on the table
  assert.equal(await w.loadGame("B"), true);
  await new Promise((r) => setTimeout(r, 0));
  assert.deepEqual(w.stubs.commits.map((c) => c.p_game), [], "nothing was saved: not B's table into game A");
  assert.equal(w.get().refusedSave, null, "loading a game drops the refused save");
  assert.ok(w.stubs.ensureSeen.length >= 1, "loading the game waits for its rules");
  const seen = w.stubs.ensureSeen.at(-1);
  assert.deepEqual([seen.gid, seen.rev, seen.table], ["B", 9, "B"], "the rules are awaited with B's ids over B's table");
  assert.equal(seen.baseline, JSON.stringify(w.stubs.B), "and B's saved state as the baseline");
  const edited = structuredClone(w.stubs.B); edited.units[0].x = 31;
  assert.ok(w.window.saveChange(edited), "B's saved state is still known, so its next save is a change, not a keyframe");
});

test("a refused save is made only into the game and revision it was refused at", () => {
  const w = world();
  return (async () => {
    await w.commit("score", "VP");
    const r = w.get().refusedSave;
    assert.equal(r.gid, "A"); assert.equal(r.rev, 5);
    w.set({ cloudRevision: 6 }); // the same game reloaded at a newer revision
    w.release({ rules: [], abilities: {} });
    await new Promise((res) => setTimeout(res, 0));
    assert.deepEqual(w.stubs.commits, [], "not saved over the newer revision");
    assert.equal(w.get().refusedSave, null);
  })();
});

test("a refused save is made once the rules come in, at the game and revision it was refused at", async () => {
  const w = world();
  await w.commit("score", "VP");
  w.release({ rules: [], abilities: {} });
  await new Promise((res) => setTimeout(res, 0));
  assert.deepEqual(w.stubs.commits.map((c) => [c.p_game, c.p_expected_revision, c.p_action]), [["A", 5, "score"]]);
});

test("every path that puts a different table up waits for the rules after the game's ids are set", () => {
  const load = sourceOf(page, "async function loadGame(");
  assert.doesNotMatch(sourceOf(hud, "window.cloudLoadState = async function"), /ensureMoveRules/, "the load wrapper doesn't wait (the ids are not set yet)");
  assert.ok(load.indexOf("ensureMoveRules") > load.indexOf("proposalBaseline="), "loadGame waits after the baseline is set");
  assert.ok(load.indexOf("ensureMoveRules") > load.indexOf("cloudGameId=id"), "and after the game's id is set");
  assert.match(page, /await cloudLoadState\(obj\);[^\n]{0,40}ensureMoveRules/, "the page's JSON import waits too");
  assert.match(hud, /await cloudLoadState\(obj\);[^\n]{0,40}ensureMoveRules/, "the HUD's file import waits too");
});

test("the score panel's manual adjustment, command points, painted box and first-turn button change nothing while locked", () => {
  const calls = [];
  const setAdj = new Function("E", "st", "side", "round", "commitSoon", "rebuild", "refuseMove", sourceOf(hud, "const setAdj = ") + ";\nreturn setAdj;")(
    { setCondition: () => calls.push("set") }, {}, "p1", 1, () => calls.push("save"), () => calls.push("rebuild"), () => true);
  setAdj("primary", 2);
  assert.deepEqual(calls, [], "a refused adjustment neither changes the score nor saves");
  // Command points (the Objectives row and the CP panel) change through cpStep, which refuses first.
  assert.match(hud, /btn\("−", \(\) => cpStep\(side, -1, rebuild\)/, "CP −");
  assert.match(hud, /btn\("\+", \(\) => cpStep\(side, 1, rebuild\)/, "CP +");
  const acts = [];
  const cpStep = new Function("refuseMove", "snap", "act", "history", "toast", "commitSoon", sourceOf(hud, "function cpStep(") + ";\nreturn cpStep;")(
    () => true, () => acts.push("snap"), () => acts.push("act"), [], () => {}, () => acts.push("save"));
  cpStep("p1", 1);
  assert.deepEqual(acts, [], "a refused CP change neither snaps, acts nor saves");
  assert.match(hud, /pb\.onchange = \(\) => \{ if \(refuseMove\(\)\) \{ pb\.checked = !!sc\.painted; return; \}/, "the painted box goes back as it was");
  assert.match(hud, /btn\("First: " \+ SIDE_NAME\[t\.first\], \(\) => \{ if \(refuseMove\(\)\) return;/, "first turn");
});

test("a save says whether it saved, and Save now reports a refused save as not saved", async () => {
  const w = world();
  assert.equal(await w.commit("save", "Saved"), false, "refused while the rules load");
  w.release({ rules: [], abilities: {} });
  await new Promise((r) => setTimeout(r, 0)); // the refused save is made now
  w.stubs.holder.table.units[0].x = 9;
  assert.equal(await w.commit("save", "Saved"), true, "saved");
  const now = hud.slice(hud.indexOf('btn("Save now"'), hud.indexOf("\n", hud.indexOf('btn("Save now"')));
  assert.match(now, /const saved = await commit\("save", "Saved"\)/);
  assert.match(now, /saved \? "Saved \(revision " \+ cloudRevision \+ "\)\." : /, "the revision is reported only after a save");
});

/** index.html's pollProposals with the game at `head` on the server and the table at revision 5. */
async function poll(head, { edited = false } = {}) {
  const paths = [], loaded = [];
  const saved = tableOf("A", 5), table = structuredClone(saved);
  if (edited) table.units[0].x = 6;
  const stubs = {
    window: { replayActive: () => false, editingProposal: () => false, noteSaved() {} },
    cloudSession: {}, cloudGameId: "A", cloudRevision: 5, pendingPreviews: [], proposalGame: "A", proposalBaseline: JSON.stringify(saved),
    proposalBusy: false, drag: null, placement: null, proposalUI() {}, render() {}, $: () => ({}),
    cloudState: () => table,
    cloudLoadState: async (s) => { loaded.push(s); },
    cloudRequest: async (path) => {
      paths.push(path);
      if (path.startsWith("/rest/v1/tabletop_games")) return [{ revision: head, ...(/select=revision,state/.test(path) ? { state: tableOf("A", 8) } : {}) }];
      return [];
    },
  };
  const f = new Function(...Object.keys(stubs), sourceOf(page, "async function pollProposals(") + ";\nreturn [pollProposals, () => cloudRevision];")(...Object.values(stubs));
  await f[0]();
  return { games: paths.filter((p) => p.startsWith("/rest/v1/tabletop_games")), loaded, revision: f[1]() };
}

test("polling for the AI's proposals reads the game's state only when its revision changed", async () => {
  const same = await poll(5);
  assert.equal(same.games.length, 1);
  assert.match(same.games[0], /select=revision$/, "an unchanged game: only its revision is read");
  const moved = await poll(6);
  assert.deepEqual(moved.games.map((p) => p.replace(/.*select=/, "")), ["revision", "revision,state"], "a newer revision: its state is read");
  assert.equal(moved.loaded.length, 1); assert.equal(moved.revision, 6);
  const edited = await poll(6, { edited: true });
  assert.deepEqual(edited.games.map((p) => p.replace(/.*select=/, "")), ["revision"], "unsaved edits on the table: the newer state isn't read (or loaded)");
  assert.equal(edited.loaded.length, 0);
});

test("local undo snapshots are capped by their total size, keeping the newest", () => {
  const run = (sizes) => {
    const history = [];
    let k = 0;
    const scope = { window: { replayActive: () => false }, history, stateNow: () => String(k++ % 10).repeat(sizes.shift()) };
    const f = new Function(...Object.keys(scope), page.match(/const SNAP_CHARS=[^;]+;/)?.[0] + "\nlet future=[];\n" + sourceOf(page, "function snap(") + ";\nreturn snap;")(...Object.values(scope));
    while (sizes.length) f();
    return history;
  };
  const many = run(Array(40).fill(1e6));
  assert.ok(many.reduce((n, s) => n + s.length, 0) <= Number(page.match(/const SNAP_CHARS=([^;]+);/)[1]), "within the cap");
  assert.ok(many.length >= 2 && many.at(-1)[0] === "9", "the newest are kept");
  assert.equal(run([3e7]).length, 1, "one snapshot larger than the cap is still kept, so the last change can be undone");
  assert.equal(run(Array(130).fill(10)).length, 120, "small snapshots: at most 120");
});

test("approving a stale AI proposal in the app saves it as a change from the game it was rebased onto", async () => {
  const then = tableOf("A", 5); then.log = [];
  const now = structuredClone(then); now.units.push({ id: "A2", name: "A other", x: 20, y: 20, side: "p2" }); now.log = [{ seq: 1, kind: "note", text: "player" }];
  const proposed = structuredClone(then); proposed.units[0].x = 9; proposed.log = [{ seq: 1, kind: "proposal", text: "AI" }];
  const patches = [];
  const scope = {
    E, cloudGameId: "A", toast() {}, window: {},
    savedHist: () => ({ state: async () => structuredClone(then) }),
    cloudRequest: async (path, opts) => { if (opts?.method === "PATCH") { patches.push(opts.body); return []; } return [{ revision: 7, state: structuredClone(now) }]; },
  };
  const rebase = new Function(...Object.keys(scope), sourceOf(hud, "window.rebaseStaleProposal = async function") + ";\nreturn window.rebaseStaleProposal;")(...Object.values(scope));
  const p = { id: "p1", based_on_revision: 5, proposed_state: proposed };
  const rebased = await rebase(p);
  assert.equal(rebased.revision, 7, "the revision it was rebased onto");
  assert.equal(patches[0].based_on_revision, 7);
  const approval = new Function("E", "cloudRevision", "window", sourceOf(hud, "window.approvalChange = ") + ";\nreturn window.approvalChange;")(E, 5, { saveChange: () => null });
  const { change, revision } = approval(p, rebased);
  assert.ok(change, "a change, not a keyframe");
  assert.equal(revision, 7, "checked against the revision it was rebased onto");
  assert.deepEqual(E.applyChange(now, change), JSON.parse(JSON.stringify(rebased.state)), "the change takes the game it was rebased onto to the rebased proposal");
  assert.match(sourceOf(page, "function proposalUI("), /window\.approvalChange\?\.\(p,rebased\)/, "the approve button saves what approvalChange gives");
});

test("a save still in flight when another game opens leaves the new game's revision, baseline and history alone", async () => {
  const w = world();
  w.release({ rules: [], abilities: {} });
  await new Promise((r) => setTimeout(r, 0));
  let finish;
  w.stubs.holder.commitGate = new Promise((r) => { finish = r; });
  const saving = w.commit("score");
  await new Promise((r) => setTimeout(r, 0));
  await w.loadGame("B");
  finish();
  assert.equal(await saving, true, "A's save was made");
  assert.equal(w.stubs.commits.at(-1).p_game, "A");
  const g = w.get();
  assert.deepEqual([g.cloudGameId, g.cloudRevision], ["B", 9], "B keeps its own revision");
  assert.equal(g.proposalBaseline, JSON.stringify(w.stubs.B), "and its own saved baseline");
  const edited = structuredClone(w.stubs.B); edited.units[0].x = 31;
  assert.ok(w.window.saveChange(edited), "and its history");
});

test("loading another state onto the table cancels a save that was about to be made", () => {
  const wrap = sourceOf(hud, "window.cloudLoadState = async function");
  assert.match(wrap, /clearTimeout\(commitTimer\); commitPending = null;/);
});

test("Redo's check for unsaved edits doesn't serialise the game on every redraw", () => {
  let reads = 0;
  const history = ["s0"], b = { disabled: false };
  const scope = {
    $: (id) => (id === "redo" ? b : null), online: () => true, cloudRevision: 4, savedRedo: { at: 4, n: 1 }, savedHist: () => ({ rowsAt: () => null }),
    E: {}, eventRows: null, redoFetch: null, undoing: false, cloudGameId: "A", history, future: [], drag: null,
    stateNow: () => { reads++; return "s1"; },
  };
  const src = "let redoEdits = null;\n" + sourceOf(hud, "function unsavedEdits(") + "\n" + sourceOf(hud, "function syncRedo(") + ";\nreturn [syncRedo, (d) => { drag = d; }];";
  const [sync, setDrag] = new Function(...Object.keys(scope), src)(...Object.values(scope));
  for (let i = 0; i < 10; i++) sync();
  assert.equal(reads, 1, "worked out once for the same snapshots");
  assert.equal(b.disabled, true, "unsaved edits: no saved redo");
  setDrag({ type: "move" }); for (let i = 0; i < 10; i++) sync();
  assert.equal(reads, 1, "not during a drag");
  history.push("s2"); setDrag(null); sync();
  assert.equal(reads, 2, "again once the snapshots change");
});

test("a save in Muster goes to tabletop_muster_save; the save that ends Muster is a keyframe", async () => {
  const w = world();
  w.release({ rules: [], abilities: {} }); await new Promise((r) => setTimeout(r, 0)); // the rules are in
  w.stubs.holder.table.setup = { muster: { p1: {} } };
  assert.equal(await w.commit("save"), true);
  const [m] = w.stubs.commits;
  assert.equal(m.muster, true);
  assert.deepEqual(Object.keys(m).sort(), ["muster", "p_expected_revision", "p_game", "p_state"]);
  assert.equal(w.get().cloudRevision, 6);
  w.stubs.holder.table.setup = { muster: { p1: {}, done: true } };
  assert.equal(await w.commit("save"), true);
  const k = w.stubs.commits[1];
  assert.equal(k.muster, undefined);
  assert.deepEqual([k.p_action, k.p_change], ["save", null]);
});

/** cpCheckSoon (js/hud.js) with stubs: its timer is run by hand. */
function cpCheck({ baseline, table, isOnline = true }) {
  const calls = [], timers = [];
  const stubs = {
    setTimeout: (fn) => (timers.push(fn), timers.length), saving: false, commitPending: null, drag: null, placement: null,
    online: () => isOnline, proposalBaseline: baseline, cloudState: () => table, gs: () => ({}), E: { SIDES: ["p1", "p2"] },
    cpCanApply: () => true, cpSplit: () => ({ auto: [{ key: "1/p1/Rule" }] }),
    snap: () => calls.push("snap"), applyCommandCp: () => (calls.push("apply"), "+1 CP: Rule (P1)"),
    commit: async (a, why) => calls.push("commit " + why), history: { pop: () => calls.push("pop") },
  };
  const cpCheckSoon = new Function(...Object.keys(stubs), "let cpCheckTimer = null;\n" + sourceOf(hud, "function cpCheckSoon(") + "\nreturn cpCheckSoon;")(...Object.values(stubs));
  return { calls, run: async () => { cpCheckSoon(); assert.equal(timers.length, 1, "one timer"); await timers[0](); } };
}

test("a command phase's certain CP rules are added and saved on a table as saved, never with unsaved edits", async () => {
  const table = { units: [{ id: "a", x: 1 }] };
  const dirty = cpCheck({ baseline: JSON.stringify({ units: [{ id: "a", x: 2 }] }), table });
  await dirty.run();
  assert.deepEqual(dirty.calls, [], "unsaved edits (or a load part-way): nothing is added or saved");
  const clean = cpCheck({ baseline: JSON.stringify(table), table });
  await clean.run();
  assert.deepEqual(clean.calls, ["snap", "apply", "commit +1 CP: Rule (P1)"]);
});

test("an occasion undone in one game is still added on its own in another", () => {
  const src = sourceOf(hud, "function cpSplit(");
  const at = hud.indexOf("const cpAutoDone = new Set();"), decl = hud.slice(at, hud.indexOf("\nfunction cpOffers(", at));
  const make = (gid) => new Function("E", "splitCpOffers", "cpOffers", "cpCanApply", "cloudGameId", decl + "\n" + src + "\nreturn { cpSplit, cpAutoDone, cpAutoKey };")(
    E, (offers) => ({ auto: offers, buttons: [], reminders: [] }), () => [{ key: "1/p1/Rule", auto: true }], () => true, gid);
  const a = make("A");
  a.cpAutoDone.add(a.cpAutoKey("1/p1/Rule"));
  const st = { score: { p1: { cpLog: [] } }, turn: { round: 1 } };
  assert.equal(a.cpSplit(st, "p1").buttons.length, 1, "undone in game A: offered as a button");
  const shared = a.cpAutoDone;
  const b = new Function("E", "splitCpOffers", "cpOffers", "cpCanApply", "cloudGameId", "cpAutoDone", decl.replace(/^const cpAutoDone = new Set\(\);[^\n]*\n/, "") + "\n" + src + "\nreturn { cpSplit };")(
    E, (offers) => ({ auto: offers, buttons: [], reminders: [] }), () => [{ key: "1/p1/Rule", auto: true }], () => true, "B", shared);
  assert.equal(b.cpSplit(st, "p1").auto.length, 1, "game B: the same occasion is added on its own");
});
