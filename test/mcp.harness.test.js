// Runs the bundled MCP edge function in Node with a stubbed Deno runtime and PostgREST.
// Build first: npm run build:mcp
import { test } from "node:test";
import assert from "node:assert/strict";
import { pathToFileURL } from "node:url";

const inf = (id, side, x, y, n, extra = {}) => ({ id, name: extra.name || "U" + id, side, x, y, angle: 0, move: 6, bonus: 0, footprint: { kind: "base", w: 32, l: 32 }, locationState: "deployed", models: Array.from({ length: n }, (_, i) => ({ x: (i % 5) * 1.4, y: Math.floor(i / 5) * 1.4 })), ...extra });
const db = {
  game: { id: "g1", name: "Test", revision: 5, board_width: 44, board_height: 60, state: { version: 2, board: { width: 44, height: 60 }, map_id: "m1", rosters: { p1: { faction: "Marauders", units: [] }, p2: { faction: "Wardens", units: [] } }, setup: { players: { p1: { role: "attacker", disposition: "Take and Hold" }, p2: { role: "defender", disposition: "Purge the Foe" } } }, units: [inf(1, "p1", 10, 30, 10, { name: "Grunts", wounds: 1 }), inf(2, "p2", 30, 30, 5, { name: "Riflemen", wounds: 2 }), inf(3, "p1", 5, 50, 1, { name: "Truck", vehicle: true, diam: 4, transport: true, models: [{ x: 0, y: 0 }] }), inf(4, "p1", 0, 0, 5, { name: "Bosses", locationState: "reserves", wounds: 3 })] } },
  features: [
    { feature_id: "o1", feature_type: "central_objective", geometry: { type: "Point", coordinates: [20, 30] } },
    { feature_id: "r1", feature_type: "terrain_area", geometry: { type: "Polygon", coordinates: [[[18, 20], [22, 20], [22, 26], [18, 26], [18, 20]]] } },
    { feature_id: "z1", feature_type: "attacker_deployment", geometry: { type: "Polygon", coordinates: [[[0, 0], [14, 0], [14, 60], [0, 60], [0, 0]]] } },
  ],
  proposals: [], messages: [], events: [], eventReads: [], notes: [], rpc: [],
  datasheets: [{ edition: 11, faction: "marauders", slug: "Grunts", name: "Grunts", ranged: [{ name: "Sidearm", range: '12"' }], melee: [{ name: "Cleaver" }], abilities: [{ name: "Battle Cry", summary: "x" }], keywords: ["INFANTRY"] }],
};
import { readFileSync } from "node:fs";
import { loadFixture, stratRows } from "./fixtures/content.js";
import * as E from "../js/engine.js";
const E_reset = (u) => E.resetOrigin(u);
const STRATS = stratRows(loadFixture("stratagems"));
db.contentDocuments = ["rules", "abilities"].map((key) => ({ key, body: loadFixture(key) }));
db.game.state.setup.players.p1.detachment = "Test Horde";
db.datasheets[0].faction_keywords = ["MARAUDERS"];
// tabletop_commit, as the migration defines it: the game row takes the whole state; the history row keeps it only at a
// keyframe (the game's first save, or a save sent without a change), otherwise the change the caller sent. The first
// save keeps the state before it, unless that state is in Muster.
function commitStub(state, action, change) {
  const prior = db.game.state, rev = db.game.revision + 1, m = prior?.setup?.muster;
  const inMuster = !!m && typeof m === "object" && !m.done; // Muster has no history: a state in it is never kept as prior_state
  const key = !change || db.game.revision === 0;
  db.events.push({ revision: rev, action, created_at: new Date().toISOString(), prior_state: db.game.revision === 0 && !inMuster ? structuredClone(prior) : null,
    next_state: key ? structuredClone(state) : null, change: key ? null : structuredClone(change), keyframe: key,
    turn: state.turn ?? null, log_seq: typeof state.logSeq === "number" ? Math.floor(state.logSeq) : null, setup: state.setup ?? null });
  db.game.state = structuredClone(state); db.game.revision = rev;
  return rev;
}
let handler;
globalThis.Deno = { env: { get: (k) => ({ SUPABASE_URL: "https://x.supabase.co", SUPABASE_ANON_KEY: "anon" })[k] }, serve: (h) => { handler = h; } };
globalThis.fetch = async (url, init = {}) => {
  const u = new URL(url), p = u.pathname.replace("/rest/v1/", ""), q = u.searchParams, body = init.body ? JSON.parse(init.body) : null;
  const ok = (v, s = 200) => new Response(JSON.stringify(v), { status: s, headers: { "content-type": "application/json" } });
  if (p === "/auth/v1/user") return ok({ id: "u1" });
  if (p === "tabletop_games" && init.method === "POST") { db.created = body; return ok([{ id: "g-new", revision: 0, name: body.name }], 201); }
  if (p === "tabletop_games") return ok(q.get("select")?.startsWith("revision") && !q.get("select").includes("state") ? [{ revision: db.game.revision }] : [structuredClone(db.game)]);
  if (p === "battlefield_maps") return ok([{ id: "m1", status: "verified", board_width: 44, board_height: 60 }]);
  if (p === "battlefield_map_features") return ok(db.features);
  if (p === "terrain_catalogue") return db.placementsDown ? ok({ message: "down" }, 500) : ok(db.catalogue || []);
  if (p === "battlefield_map_placements") return db.placementsDown ? ok({ message: "down" }, 500) : ok(db.placements || []);
  if (p === "tabletop_proposals" && init.method === "POST") { const r = { id: "p" + (db.proposals.length + 1), status: "pending", proposed_by: "u1", ...body }; db.proposals.push(r); return ok([r], 201); }
  // tabletop_resolve_proposal, as the migration defines it, for the signed-in player "u1".
  if (p === "rpc/tabletop_resolve_proposal") {
    db.rpc.push(body);
    const fail = (message) => ok({ message }, 400);
    const pr = db.proposals.find((x) => x.id === body.p_proposal && x.proposed_by === "u1");
    if (!pr) return fail("Proposal not found");
    const want = body.p_approved ? "accepted" : "rejected", via = body.p_via ?? "app", expected = body.p_expected_revision ?? null;
    const out = (already) => ok({ proposal_id: pr.id, game_id: pr.game_id, status: pr.status, revision: pr.resolved_revision ?? null, resolved_via: pr.resolved_via ?? null, already_resolved: already });
    if (pr.status === want) return out(true);
    if (pr.status !== "pending") return fail("Proposal already " + pr.status + ", so it cannot be " + want);
    if (expected != null && expected !== db.game.revision) return fail("Stale: the game is at revision " + db.game.revision + ", not " + expected + ". Check what changed (get_events_since) and ask the player again");
    if (body.p_approved) {
      if (expected != null && pr.based_on_revision !== db.game.revision) return fail("Stale proposal: made at revision " + pr.based_on_revision + ", the game is now at revision " + db.game.revision + ". Propose again");
      if (pr.based_on_revision !== db.game.revision) return fail("Revision conflict: expected " + pr.based_on_revision + ", actual " + db.game.revision);
      const seq0 = Number(db.game.state.logSeq) || 0, st = structuredClone(pr.proposed_state);
      const mark = (log) => { for (const e of log || []) if (e.kind === "proposal" && Number(e.seq) > seq0) e.via = via; };
      mark(st.log);
      let change = body.p_change ? structuredClone(body.p_change) : null;
      if (change) {
        mark(change.p?.log?.s); mark(change.s?.log);
        if (!change.s?.log && (st.log || []).some((e) => e.kind === "proposal" && Number(e.seq) > seq0 && !(change.p?.log?.s || []).some((c) => c.seq === e.seq))) change = null;
      }
      commitStub(st, "proposal_accept", change);
    }
    Object.assign(pr, { status: want, resolved_via: via, resolved_revision: db.game.revision });
    return out(false);
  }
  if (p === "tabletop_proposals" && init.method === "PATCH") {
    const idq = (q.get("id") || "").replace("eq.", ""), hit = db.proposals.filter((x) => x.status === "pending" && (!idq || x.id === idq));
    for (const x of hit) Object.assign(x, body);
    return ok(hit.map((x) => ({ id: x.id })));
  }
  if (p === "tabletop_proposals" && q.get("id")) return ok(db.proposals.filter((x) => x.id === q.get("id").replace("eq.", "")).map((x) => structuredClone(x)));
  if (p === "tabletop_proposals") return ok(db.proposals.filter((x) => (q.get("status") === "eq.pending" ? x.status === "pending" : x.status !== "pending")));
  if (p === "tabletop_messages" && init.method === "POST") { db.messages.push(body); return ok([body], 201); }
  if (p === "tabletop_messages") return ok(db.messages);
  if (p === "rpc/tabletop_commit") {
    db.rpc.push(body);
    if (body.p_expected_revision !== db.game.revision) return ok({ message: "Revision conflict: expected " + body.p_expected_revision + ", actual " + db.game.revision }, 400);
    return ok(commitStub(body.p_state, body.p_action ?? "save", body.p_change ?? null));
  }
  if (p === "tabletop_events") {
    db.eventReads.push(q.toString());
    // PostgREST filters as the server and app use them.
    const num = (f) => Number(f.split(".")[1]);
    const conds = [];
    for (const [k, v] of q) {
      if (k === "revision") conds.push(v.startsWith("in.") ? (r) => v.slice(4, -1).split(",").map(Number).includes(r.revision) : ((op, n) => (r) => ({ gt: r.revision > n, gte: r.revision >= n, lt: r.revision < n, lte: r.revision <= n, eq: r.revision === n })[op])(v.split(".")[0], num(v)));
      if (k === "keyframe") conds.push((r) => r.keyframe === (v === "is.true"));
      if (k === "and") for (const part of v.slice(1, -1).split(",")) { const [, op, n] = part.split("."); conds.push((r) => ({ gt: r.revision > +n, gte: r.revision >= +n, lt: r.revision < +n, lte: r.revision <= +n })[op]); }
    }
    let rows = db.events.filter((r) => conds.every((c) => c(r))).sort((a, b) => a.revision - b.revision);
    if (q.get("order") === "revision.desc") rows.reverse();
    if (q.get("limit")) rows = rows.slice(0, Number(q.get("limit")));
    const cols = (q.get("select") || "").split(",").filter(Boolean);
    const pick = (r, c) => { const [as, path] = c.includes(":") ? c.split(":") : [c, c]; const [col, ...keys] = path.split("->"); return [as, keys.reduce((v, k) => v?.[k], r[col]) ?? null]; };
    return ok(rows.map((r) => (cols.length ? Object.fromEntries(cols.map((c) => pick(r, c))) : r)));
  }
  if (p === "stratagems") return ok(STRATS);
  if (p === "content_documents" && db.contentDown) return ok({ message: "down" }, 500);
  if (p === "content_documents") { const k = (q.get("key") || "").replace("eq.", ""); return ok(db.contentDocuments.filter((d) => d.key === k)); }
  if (p === "mission_matrix") return ok([["Take and Hold", "Purge the Foe"], ["Purge the Foe", "Take and Hold"]].map(([d, o]) => ({ disposition: d, opponent_disposition: o, mission_name: "Hold " + d, scoring: [{ timing: "end of turn", vp: 5, text: "Hold more" }, { timing: "your command phase", vp: 3, text: "Hold one" }] })));
  if (p === "mission_secondary_catalog") return ok([{ mission_name: "Overwhelming Force", fixed_available: false }, { mission_name: "Centre Ground", fixed_available: true }]);
  // The reach grids a plan_move keeps between calls, one row each.
  if (p === "tabletop_plan_grids") {
    db.planGrids ??= [];
    const id = q.get("plan_id")?.replace(/^eq\./, ""), before = q.get("created_at")?.replace(/^lt\./, ""), from = Number(q.get("idx")?.replace(/^gte\./, "") ?? 0);
    if (init.method === "POST") { for (const r of [].concat(body)) db.planGrids.push({ ...r, created_at: new Date().toISOString() }); return ok([], 201); }
    if (init.method === "DELETE") { db.planGrids = db.planGrids.filter((r) => !((id && r.plan_id === id && r.idx >= from) || (before && r.created_at < before))); return ok([]); }
    return ok(db.planGrids.filter((r) => r.plan_id === id).sort((a, b) => a.idx - b.idx).map(({ idx, data }) => ({ idx, data })));
  }
  if (p === "tabletop_agent_notes") {
    const idq = (q.get("id") || "").replace("eq.", "");
    if (init.method === "POST") { const r = { id: "n" + (db.notes.length + 1), side: null, phases: [], tools: [], units: [], turns: [], ...body }; db.notes.push(r); return ok([r], 201); }
    if (init.method === "PATCH") { const r = db.notes.find((n) => n.id === idq); if (r) Object.assign(r, body); return ok(r ? [r] : []); }
    if (init.method === "DELETE") { db.notes = db.notes.filter((n) => (idq ? n.id !== idq : false)); return ok([]); }
    return ok(db.notes);
  }
  if (p === "datasheets") return ok(!q.get("slug") && !q.get("name") ? db.datasheets : db.datasheets.filter((d) => (q.get("slug") || "").includes(d.slug) || (q.get("name") || "").toLowerCase().includes(d.name.toLowerCase())));
  return ok({ message: "unhandled " + p }, 404);
};
await import((new URL("../dist/battlefield-mcp.js", import.meta.url)).href);
let id = 0;
const call = async (name, args) => {
  const r = await handler(new Request("https://x/fn", { method: "POST", headers: { authorization: "Bearer t" }, body: JSON.stringify({ jsonrpc: "2.0", id: ++id, method: "tools/call", params: { name, arguments: args } }) }));
  const j = await r.json();
  if (j.error) return { error: j.error.message };
  const out = JSON.parse(j.result.content[0].text);
  lastReadme = out.readme;
  delete out.readme;
  return Array.isArray(out.items) && Object.keys(out).length === 1 ? out.items : out;
};
let lastReadme = null;

test("initialize advertises opponent instructions; tools/list has new tools", async () => {
  const r = await (await handler(new Request("https://x", { method: "POST", headers: { authorization: "Bearer t" }, body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "initialize" }) }))).json();
  assert.match(r.result.instructions, /get_turn_brief/);
  const t = await (await handler(new Request("https://x", { method: "POST", headers: { authorization: "Bearer t" }, body: JSON.stringify({ jsonrpc: "2.0", id: 2, method: "tools/list" }) }))).json();
  for (const n of ["get_turn_brief", "get_events_since", "propose_changes", "find_targets", "objective_control"]) assert.ok(t.result.tools.some((x) => x.name === n), n);
});

test("turn brief is compact and complete", async () => {
  const b = await call("get_turn_brief", { game_id: "g1", side: "p2" });
  assert.equal(b.turn.phase, "command");
  assert.equal(b.yours[0].name, "Riflemen");
  assert.ok("controller" in b.objectives[0]);
  assert.ok(b.threats[0].nearest[0].d > 10);
  assert.ok(JSON.stringify(b).length < 4000, "brief size " + JSON.stringify(b).length);
});

test("batch proposal: phase, advance + move, damage, score; overrun rejected", async () => {
  const bad = await call("propose_changes", { game_id: "g1", changes: [{ op: "move", unit: "Grunts", x: 25, y: 30 }] });
  assert.match(bad.error, /over by/);
  const r = await call("propose_changes", { game_id: "g1", note: "Battle Cry", changes: [
    { op: "phase", to: "movement" }, { op: "advance", unit: "Grunts", roll: 4 }, { op: "move", unit: "Grunts", x: 19, y: 30 },
    { op: "damage", unit: "Riflemen", wounds: 3 }, { op: "score", side: "p1", kind: "primary", delta: 5, reason: "test" },
    { op: "location", unit: "Bosses", action: "drop in", x: 33, y: 30 },
  ] });
  assert.equal(r.error, undefined, r.error);
  const st = db.proposals.at(-1).proposed_state;
  assert.equal(st.turn.phase, "movement");
  assert.equal(st.units[0].x, 19);
  assert.equal(st.units[1].models.filter((m) => !m.slain).length, 4, "the casualty is marked slain, not yet removed");
  assert.equal(st.score.p1.primary, 5);
  assert.ok(r.warnings.some((w) => w.includes("Too close")), JSON.stringify(r.warnings));
});

test("measure, visibility, targets, objectives, coherency, datasheet, chat", async () => {
  const m = await call("measure", { game_id: "g1", from: "Grunts", to: "Riflemen", range: 18 });
  assert.ok(m.distance > 10 && m.distance < 20);
  const v = await call("check_visibility", { game_id: "g1", attacker: 1, target: 2 });
  assert.ok(v.targetModelsVisible >= 1);
  const t = await call("find_targets", { game_id: "g1", unit: "Grunts" });
  assert.equal(t.datasheet, "Grunts");
  assert.equal(t.targets[0].name, "Riflemen");
  const t0 = t.targets[0];
  assert.ok(/^\d+\/\d+$/.test(t0.canFire || "") || (t0.outOfRange && t0.distance > 12), JSON.stringify(t0));
  assert.ok(t.rules.includes("split fire"));
  assert.ok(v.models.every((m) => !("lines" in m)), "compact per-model output");
  const o = await call("objective_control", { game_id: "g1" });
  assert.equal(o.objectives.length, 1);
  const c = await call("check_coherency", { game_id: "g1" });
  assert.ok(Array.isArray(c.issues));
  const d = await call("get_datasheet", { game_id: "g1", unit: "Grunts" });
  assert.deepEqual(d.keywords, ["INFANTRY"]);
  assert.deepEqual(await call("send_message", { game_id: "g1", text: "Your move" }), { sent: true });
  const e = await call("get_events_since", { game_id: "g1", since_revision: 5, wait_seconds: 0 });
  assert.equal(e.changed, false);
});

test("tools that don't load the game still give the right deployment guidance", async () => {
  const saved = structuredClone(db.game);
  try {
    Object.assign(db.game.state.setup, { attacker: "p1", deploying: true });
    db.game.state.turn = { round: 1, phase: "command", active: "p1", started: false };
    db.game.state.units.forEach((u) => { u.locationState = "undeployed"; });
    await call("get_events_since", { game_id: "g1", since_revision: 5, wait_seconds: 0 });
    const text = lastReadme.join("\n");
    assert.doesNotMatch(text, /All units placed/);
    assert.match(text, /places next/);
  } finally { db.game = saved; }
});

test("during deployment a unit still to place or in reserves can be declared embarked in a transport not yet placed", async () => {
  const saved = structuredClone(db.game);
  try {
    Object.assign(db.game.state.setup, { attacker: "p1", deploying: true });
    db.game.state.turn = { round: 1, phase: "command", active: "p1", started: false };
    db.game.state.units.push(inf(90, "p1", 0, 0, 1, { name: "Gun Truck 1", vehicle: true, transport: true, locationState: "undeployed" }), inf(91, "p1", 0, 0, 10, { name: "Grunts 9", locationState: "reserves" }), inf(92, "p1", 0, 0, 1, { name: "Boss 9", locationState: "reserves", attachedTo: 91 }));
    // A transport in reserves is placed on the table while setting up, and a unit already on the table embarks in it.
    db.game.state.units.find((u) => u.id === 90).locationState = "reserves";
    const t = await call("propose_changes", { game_id: "g1", changes: [{ op: "deploy", unit: "Gun Truck 1", action: "deploy", x: 40, y: 50 }, { op: "location", unit: "Grunts", action: "embark", transport_id: "90" }] });
    assert.equal(t.status, "pending", JSON.stringify(t));
    assert.deepEqual(db.proposals.at(-1).proposed_state.units.filter((u) => u.id === 1 || u.id === 90).map((u) => u.locationState), ["embarked", "deployed"]);
    db.game.state.units.find((u) => u.id === 90).locationState = "undeployed";
    const r = await call("propose_changes", { game_id: "g1", changes: [{ op: "location", unit: "Grunts 9", action: "embark", transport_id: "90" }] });
    assert.equal(r.status, "pending", JSON.stringify(r));
    const staged = db.proposals.at(-1).proposed_state.units;
    assert.deepEqual(staged.filter((u) => u.id >= 91).map((u) => [u.locationState, u.transportId]), [["embarked", 90], ["embarked", 90]]);
  } finally { db.game = saved; db.proposals.length = 0; }
});

test("a game's datasheet correction is what the AI sees", async () => {
  const saved = structuredClone(db.game);
  try {
    const before = await call("get_datasheet", { game_id: "g1", unit: "Grunts" });
    assert.equal(before.ranged[0].range, '12"');
    db.game.state.datasheetFixes = [{ sheet: "Grunts", part: "ranged", name: "Sidearm", key: "range", value: '18"' }];
    const after = await call("get_datasheet", { game_id: "g1", unit: "Grunts" });
    assert.equal(after.ranged[0].range, '18"');
    db.game.state.datasheetFixes = [];
    assert.equal((await call("get_datasheet", { game_id: "g1", unit: "Grunts" })).ranged[0].range, '12"');
  } finally { db.game = saved; }
});

test("the server sizes models from the datasheet's base, as the app does", async () => {
  const saved = structuredClone(db.game), sheet = db.datasheets[0].base;
  try {
    db.datasheets[0].base = "32mm (Boss 40mm)";
    db.game.state.units[0].models[9].kind = "Boss Boss";
    const r = await call("get_unit", { game_id: "g1", unit: "Grunts" });
    assert.deepEqual(r.unit.footprint, { kind: "base", w: 32, l: 32 });
    assert.deepEqual(r.unit.models[9].footprint, { kind: "base", w: 40, l: 40 });
    // A saved game picks up a corrected datasheet size.
    db.game.state.units[0].footprint = { unknown: true };
    db.datasheets[0].base = "28mm";
    const again = await call("get_unit", { game_id: "g1", unit: "Grunts" });
    assert.deepEqual(again.unit.footprint, { kind: "base", w: 28, l: 28 });
  } finally { db.game = saved; db.datasheets[0].base = sheet; }
});

test("attached leaders deploy beside their unit and go into reserves with it", async () => {
  const saved = structuredClone(db.game);
  try {
    Object.assign(db.game.state.setup, { attacker: "p1", deploying: true });
    db.game.state.turn = { round: 1, phase: "command", active: "p1", started: false };
    db.game.state.units.push(inf(80, "p1", 0, 0, 5, { name: "Bikers", locationState: "undeployed" }), inf(81, "p1", 0, 0, 1, { name: "Big Boss", locationState: "undeployed", attachedTo: 80 }));
    await call("propose_changes", { game_id: "g1", changes: [{ op: "deploy", unit: "Bikers", action: "deploy", x: 6, y: 20, rotation: 0 }] });
    let st = db.proposals.at(-1).proposed_state.units;
    const boss = st.find((u) => u.id === 81), bikers = st.find((u) => u.id === 80);
    assert.equal(boss.locationState, "deployed");
    assert.ok(boss.x < bikers.x && Math.abs(boss.y - bikers.y) < 1e-9, "placed to the unit's left");
    await call("propose_changes", { game_id: "g1", changes: [{ op: "deploy", unit: "Bikers", action: "reserves" }] });
    st = db.proposals.at(-1).proposed_state.units;
    assert.deepEqual(st.filter((u) => u.id >= 80).map((u) => u.locationState), ["reserves", "reserves"]);
  } finally { db.game = saved; db.proposals.length = 0; }
});

test("while the players muster, the brief shows it and the AI cannot propose", async () => {
  const saved = structuredClone(db.game);
  try {
    db.game.state.setup.muster = {};
    db.proposals.length = 0;
    const b = await call("get_turn_brief", { game_id: "g1", side: "p2" });
    assert.equal(b.muster.ready, false);
    assert.match(lastReadme.join("\n"), /Muster/);
    const r = await call("propose_changes", { game_id: "g1", changes: [{ op: "move", unit: "Grunts", x: 11, y: 30 }] });
    assert.match(r.error, /Muster happens at the table: the players pick armies and the map in the app before deployment/);
    // The Muster refusal comes first, before any change is checked: an empty or a bad change, a single-unit proposal.
    for (const [tool, args] of [["propose_changes", { changes: [] }], ["propose_changes", { changes: [{ op: "move", unit: "Nobody", x: 1, y: 1 }] }],
      ["propose_move", { unit: "Nobody", x: 1, y: 1 }], ["propose_deployment", { unit: "Nobody", action: "deploy", x: 1, y: 1 }], ["propose_location", { unit: "Grunts", status: "reserves" }]]) {
      const e = await call(tool, { game_id: "g1", ...args });
      assert.match(e.error || "", /^Muster happens at the table/, tool + " " + JSON.stringify(args) + ": " + e.error);
    }
    assert.equal(db.proposals.length, 0);
  } finally { db.game = saved; }
});

test("a new proposal replaces the AI's earlier pending ones; withdraw_proposal cancels without proposing", async () => {
  db.proposals.length = 0;
  await call("propose_changes", { game_id: "g1", changes: [{ op: "move", unit: "Grunts", x: 11, y: 30 }] });
  await call("propose_changes", { game_id: "g1", changes: [{ op: "move", unit: "Grunts", x: 12, y: 30 }] });
  assert.deepEqual(db.proposals.map((x) => x.status), ["withdrawn", "pending"]);
  await call("propose_changes", { game_id: "g1", keep_pending: true, changes: [{ op: "move", unit: "Riflemen", x: 29, y: 30 }] });
  assert.deepEqual(db.proposals.map((x) => x.status), ["withdrawn", "pending", "pending"]);
  const r = await call("withdraw_proposal", { game_id: "g1" });
  assert.equal(r.withdrawn.length, 2);
  assert.ok(db.proposals.every((x) => x.status === "withdrawn"));
  db.proposals.length = 0;
});

test("during deployment a move has no movement budget but still checks the set-up", async () => {
  const saved = structuredClone(db.game);
  try {
    Object.assign(db.game.state.setup, { attacker: "p1", deploying: true });
    db.game.state.turn = { round: 1, phase: "command", active: "p1", started: false };
    db.game.state.units.push(inf(70, "p1", 3, 50, 1, { name: "Undeployed", locationState: "undeployed" })); // keeps deployment open
    const far = await call("propose_changes", { game_id: "g1", changes: [{ op: "move", unit: "Grunts", x: 8, y: 10 }] });
    assert.equal(far.status, "pending", JSON.stringify(far));
    assert.ok(!far.warnings.some((w) => /allowance/.test(w)), JSON.stringify(far.warnings));
    const near = await call("propose_changes", { game_id: "g1", changes: [{ op: "move", unit: "Grunts", x: 22, y: 30 }] });
    assert.ok(near.warnings.some((w) => /Too close to Riflemen/.test(w)), JSON.stringify(near.warnings));
    assert.ok(near.warnings.some((w) => /deployment zone/.test(w)), JSON.stringify(near.warnings));
  } finally { db.game = saved; db.proposals.length = 0; }
});

test("get_stratagems: unit + setup detachment, now, tags and keyword query", async () => {
  const r = await call("get_stratagems", { game_id: "g1", unit: "Grunts" });
  assert.equal(r.detachment, "Test Horde");
  assert.ok(r.stratagems.some((l) => l.startsWith("BRUTE RUSH")));
  assert.ok(!r.stratagems.some((l) => /LOOT IT|BATTERING CHARGE/.test(l)), "other detachments / ineligible core excluded");
  const now = await call("get_stratagems", { game_id: "g1", unit: "Grunts", now: true });
  assert.equal(now.phase, "command");
  assert.ok(now.stratagems.every((l) => /command|any/.test(l)), JSON.stringify(now.stratagems));
  const off = await call("get_stratagems", { game_id: "g1", side: "p1", detachment: "all", phase: "shooting", tags: ["offensive"], query: "AP" });
  assert.deepEqual(off.stratagems.map((l) => l.split(" (")[0]), ["SPEED SHOTS"]);
  const da = await call("get_stratagems", { game_id: "g1", side: "p2", turn: "opponents", phase: "shooting" });
  assert.ok(da.detachments.includes("Test Wing"));
  assert.ok(da.stratagems.every((l) => !/, yours;/.test(l)));
});

test("search_rules: unit abilities with full facts, weapon/army/detachment rules, tag filters", async () => {
  db.datasheets[0].slug = "Test-Gun-Truck"; db.datasheets[0].name = "Test Gun Truck"; db.datasheets[0].ranged = [{ name: "Boom Tube", range: '24"', kw: ["SKIP COVER"] }];
  const r = await call("search_rules", { side: "p1", unit: "Test Gun Truck", event: ["select_to_shoot"], turn: "yours", detachment: "Test Gunline" });
  const big = r.rules.find((l) => l.startsWith("Bigger Barrage"));
  assert.ok(big && /\+6 Attacks/.test(big), JSON.stringify(r.rules));
  assert.ok(r.rules.some((l) => l.startsWith("Skip Cover [weapon")), JSON.stringify(r.rules));
  assert.ok(r.rules.some((l) => l.startsWith("Hail of Lead [detachment")), JSON.stringify(r.rules));
  const adv = await call("search_rules", { game_id: "g1", side: "p1", event: ["advance"] });
  assert.ok(adv.rules.some((l) => l.startsWith("Battle Cry [army")), JSON.stringify(adv.rules));
  const riled = await call("search_rules", { side: "p1", unit: "Test Gun Truck", condition: ["roused"], kinds: ["datasheet"] });
  assert.deepEqual(riled.rules.map((l) => l.split(" [")[0]), ["Bigger Barrage"]);
});

test("search_rules and find_targets still answer, with no army rules, when the content documents are missing", async () => {
  const saved = db.contentDocuments; db.contentDocuments = [];
  try {
    const adv = await call("search_rules", { game_id: "g1", side: "p1", event: ["advance"] });
    assert.ok(!adv.rules.some((l) => / \[army/.test(l)), JSON.stringify(adv.rules));
    const t = await call("find_targets", { game_id: "g1", unit: "Grunts" });
    assert.ok(t && !t.error, JSON.stringify(t));
  } finally { db.contentDocuments = saved; }
});

test("get_roster returns the export verbatim; find_targets counts only equipped weapons", async () => {
  const { readFileSync } = await import("node:fs");
  const raw = readFileSync(new URL("./fixtures/marauders-app.txt", import.meta.url), "utf8");
  db.game.state.rosters = { p1: { raw, name: "Meta Marauders", points: 2000, faction: "Marauders", detachments: ["Test Swarm"], units: [{ name: "Grunts", points: 85, groups: [{ name: "Grunt", count: 9, gear: [{ name: "Rifle", count: 6 }] }], unitId: 1 }] } };
  const r = await call("get_roster", { game_id: "g1", side: "p1" });
  assert.equal(r.raw, raw);
  assert.deepEqual(r.units[0].models, ["9× Grunt: 6× Rifle"]);
  const none = await call("get_roster", { game_id: "g1", side: "p2" });
  assert.equal(none.roster, null);
});

test("readme on every result: status, phase guidance, next step; agent notes scoped by tool/phase/unit/turn", async () => {
  await call("get_turn_brief", { game_id: "g1", side: "p1" });
  assert.match(lastReadme[0], /Round 1 · Marauders turn · Command · you are Marauders \(your turn\)/);
  assert.ok(lastReadme.some((l) => /^Command phase:/.test(l)));
  assert.ok(lastReadme.some((l) => /^Next: query only what you need/.test(l)));
  assert.ok(lastReadme.some((l) => /agent_notes/.test(l)), "tip shown while there are no notes");
  const a = await call("agent_notes", { game_id: "g1", side: "p1", text: "Strategy: push the top flank", tools: ["move"] });
  assert.equal(a.notes.length, 1);
  await call("agent_notes", { game_id: "g1", side: "p1", text: "Grunts: stay near the Truck", units: ["Grunts"] });
  await call("agent_notes", { game_id: "g1", side: "p1", text: "Opponent's turn: keep 1CP for defence", turns: ["opponents"] });
  // movement-scoped note shows on move tools only
  const savedTurn = db.game.state.turn;
  db.game.state.turn = { round: 1, active: "p1", first: "p1", phase: "movement" };
  const pc = await call("propose_changes", { game_id: "g1", changes: [{ op: "move", unit: "Grunts", x: 12, y: 30 }] });
  assert.ok(!pc.error, JSON.stringify(pc));
  assert.ok(lastReadme.includes("📌 Strategy: push the top flank"), JSON.stringify(lastReadme));
  assert.ok(lastReadme.includes("📌 Grunts: stay near the Truck"), "unit-scoped note shows when the call involves that unit");
  assert.ok(!lastReadme.some((l) => /keep 1CP/.test(l)), "turn-scoped note hidden in our own turn");
  assert.ok(lastReadme.some((l) => /^Next: tell the player/.test(l)));
  await call("find_targets", { game_id: "g1", unit: "Riflemen" });
  assert.ok(!lastReadme.some((l) => /top flank/.test(l)), "move note not shown for shooting tools");
  assert.ok(lastReadme.some((l) => /keep 1CP/.test(l)), "Riflemen are DA: it's the opponent's turn for them? side comes from the unit");
  // update and remove
  const id = a.notes[0].id;
  const u = await call("agent_notes", { game_id: "g1", action: "update", id, text: "Strategy: switch to the bottom flank" });
  assert.equal(u.notes.find((n) => n.id === id).text, "Strategy: switch to the bottom flank");
  const r = await call("agent_notes", { game_id: "g1", action: "remove", id });
  assert.equal(r.notes.length, 2);
  const g = await call("list_games", {});
  assert.ok(Array.isArray(g), "array results are unwrapped by the helper; readme rides alongside");
  assert.ok(Array.isArray(lastReadme));
  db.game.state.turn = savedTurn;
  if (savedTurn === undefined) delete db.game.state.turn;
});

test("pile_in / consolidate apply positions with the 3″ allowance; plain pile_in only sets the allowance", async () => {
  const savedTurn = db.game.state.turn;
  db.game.state.turn = { round: 2, active: "p1", first: "p1", phase: "fight" };
  const grunts = () => db.proposals.at(-1).proposed_state.units.find((u) => u.name === "Grunts");
  const p = await call("propose_changes", { game_id: "g1", changes: [{ op: "pile_in", unit: "Grunts", x: 12, y: 30.5 }] });
  assert.equal(p.error, undefined, p.error);
  assert.deepEqual([grunts().x, grunts().y], [12, 30.5], "unit position persisted");
  assert.deepEqual(p.applied, [{ op: "pile_in", unit: "Grunts", moved: 2.06, allowance: 3 }]);
  const far = await call("propose_changes", { game_id: "g1", changes: [{ op: "pile_in", unit: "Grunts", x: 14, y: 30 }] });
  assert.match(far.error, /over by .*\(Move 3″/);
  const offsets = db.game.state.units[0].models.map((m) => ({ x: m.x, y: m.y }));
  offsets[0] = { x: -1.5, y: -2.2 }; // 2.66″ away: more than 2″ from every other model
  const c = await call("propose_changes", { game_id: "g1", changes: [{ op: "consolidate", unit: "Grunts", models: offsets, tidy: false }] });
  assert.equal(c.error, undefined, c.error);
  assert.deepEqual([grunts().x, grunts().y, grunts().models[0].x], [10, 30, -1.5], "per-model offsets persisted, unit centre kept");
  assert.equal(c.applied[0].op, "consolidate");
  assert.ok(c.warnings.some((w) => /^Grunts coherency: More than 2″ from the rest of the unit/.test(w)), JSON.stringify(c.warnings));
  const plain = await call("propose_changes", { game_id: "g1", changes: [{ op: "pile_in", unit: "Grunts" }] });
  assert.deepEqual(plain.applied, [{ op: "pile_in", unit: "Grunts", allowance: 3 }]);
  assert.deepEqual([grunts().x, grunts().y], [10, 30]);
  const enemy = db.game.state.units[1], enemyX = enemy.x;
  enemy.x = 17.9; // Riflemen' nearest model 0.04″ beyond the Grunts' after a 1″ pile in
  const close = await call("propose_changes", { game_id: "g1", changes: [{ op: "pile_in", unit: "Grunts", x: 11, y: 30 }] });
  enemy.x = enemyX;
  assert.equal(close.error, undefined, close.error);
  assert.equal(grunts().x, 11, "pile in into engagement range persists");
  assert.ok(!close.warnings.some((w) => /overlaps|engagement/.test(w)), JSON.stringify(close.warnings));
  const off = await call("propose_changes", { game_id: "g1", changes: [{ op: "pile_in", unit: "Bosses", x: 5, y: 5 }] });
  assert.match(off.error, /off-board/);
  db.game.state.turn = savedTurn;
  if (savedTurn === undefined) delete db.game.state.turn;
});

test("a proposal logs the AI's move, rolls, placement and stratagem, marked as the AI's, with its note", async () => {
  const savedTurn = db.game.state.turn, savedCp = db.game.state.score;
  db.game.state.turn = { round: 2, active: "p1", first: "p1", phase: "movement", started: true };
  db.game.state.score = { p1: { cp: 2 }, p2: { cp: 0 } };
  const r = await call("propose_changes", { game_id: "g1", note: "Grunts forward", changes: [
    { op: "advance", unit: "Grunts", roll: 3 }, { op: "move", unit: "Grunts", x: 18, y: 30 },
    { op: "location", unit: "Bosses", action: "Drop In", x: 33, y: 48 }, // the content's name for the arrival
    { op: "stratagem", side: "p1", name: "Careen", cp: 1, unit: "Grunts" },
    { op: "phase", to: "next" }, { op: "charge", unit: "Grunts", dice: [2, 5] },
  ] });
  assert.equal(r.error, undefined, r.error);
  assert.match(lastReadme[0], /· Shooting ·/, "the readme is for the phase the proposal ends in: " + lastReadme[0]);
  const log = db.proposals.at(-1).proposed_state.log;
  const by = (k) => log.filter((e) => e.kind === k);
  assert.deepEqual(by("move").map((e) => [e.name, e.distance, e.phase]), [["Grunts", 8, "movement"]]);
  assert.deepEqual(by("placement").map((e) => [e.name, e.action]), [["Bosses", "drop in"]]);
  assert.deepEqual(by("stratagem").map((e) => [e.name, e.cpTo]), [["Careen", 1]]);
  assert.deepEqual(by("charge").map((e) => [e.roll, e.dice, e.target]), [[7, [2, 5], "Riflemen"]]);
  const ch = r.applied.find((x) => x.op === "charge");
  assert.match(ch.path, /not checked/, "the result says reachable ignores the path: " + JSON.stringify(ch));
  assert.match(E.entryText(by("charge")[0], db.proposals.at(-1).proposed_state), /path not checked|short/);
  assert.ok(log.every((e) => e.by === "ai"), JSON.stringify(log.map((e) => [e.kind, e.by])));
  assert.equal(by("proposal")[0].note.startsWith("Grunts forward"), true);
  const bad = await call("propose_changes", { game_id: "g1", changes: [{ op: "stratagem", side: "p1", name: "Big", cp: 5 }] });
  assert.match(bad.error, /Not enough CP/);
  db.game.state.turn = savedTurn; db.game.state.score = savedCp;
  if (savedTurn === undefined) delete db.game.state.turn;
  if (savedCp === undefined) delete db.game.state.score;
});

test("get_unit numbers each model and remove_models takes those numbers", async () => {
  const u = await call("get_unit", { game_id: "g1", unit: "Riflemen" });
  assert.equal(u.error, undefined, u.error);
  assert.equal(u.models.length, 5);
  assert.match(u.models[3], /^#4 Riflemen model · 2\/2W$/);
  const r = await call("propose_changes", { game_id: "g1", changes: [{ op: "remove_models", unit: "Riflemen", model_ids: [2, 4] }] });
  assert.equal(r.error, undefined, r.error);
  const v = db.proposals.at(-1).proposed_state.units.find((x) => x.name === "Riflemen");
  assert.deepEqual(v.models.map((m) => m.mid), [1, 3, 5]);
  const bad = await call("propose_changes", { game_id: "g1", changes: [{ op: "remove_models", unit: "Riflemen", model_ids: [9] }] });
  assert.match(bad.error, /No model #9/);
});

test("the AI records its own secondary missions, checked against the catalog, and the approval shows them", async () => {
  const r = await call("propose_changes", { game_id: "g1", changes: [
    { op: "secondary", side: "p2", name: "overwhelming force", mode: "tactical" }, { op: "secondary", side: "p2", name: "Centre Ground", mode: "fixed" },
  ] });
  assert.equal(r.error, undefined, r.error);
  const st = db.proposals.at(-1).proposed_state;
  assert.deepEqual(st.score.p2.secondaries.map((c) => [c.name, c.mode]), [["Overwhelming Force", "tactical"], ["Centre Ground", "fixed"]]);
  assert.deepEqual(st.log.filter((e) => e.kind === "secondary").map((e) => [e.action, e.by]), [["draw", "ai"], ["choose", "ai"]]);
  const bad = await call("propose_changes", { game_id: "g1", changes: [{ op: "secondary", side: "p2", name: "Made Up" }] });
  assert.match(bad.error, /unknown secondary mission/);
  const fixed = await call("propose_changes", { game_id: "g1", changes: [{ op: "secondary", side: "p2", name: "Overwhelming Force", mode: "fixed" }] });
  assert.match(fixed.error, /can't be held as a fixed mission/);
});

test("a discard the AI proposes says the CP it earned, or why none", async () => {
  const turn = structuredClone(db.game.state.turn);
  try {
    const draw = { op: "secondary", side: "p2", name: "Overwhelming Force", mode: "tactical" }, discard = { op: "secondary", side: "p2", name: "Overwhelming Force", discard: true };
    db.game.state.turn = { round: 3, active: "p2", first: "p1", phase: "movement", started: true };
    const early = await call("propose_changes", { game_id: "g1", changes: [draw, discard] });
    assert.equal(early.error, undefined, early.error);
    assert.deepEqual([early.applied[1].cp, early.applied[1].notEndOfTurn], [0, true]);
    db.game.state.turn = { round: 3, active: "p2", first: "p1", phase: "end", started: true };
    const end = await call("propose_changes", { game_id: "g1", changes: [draw, discard] });
    assert.equal(end.error, undefined, end.error);
    assert.equal(end.applied[1].cp, 1); assert.equal(end.applied[1].notEndOfTurn, undefined);
  } finally { db.game.state.turn = turn; }
});

test("commit_move resolves the proposal the player approved or rejected in chat, once, at the revision they saw", async () => {
  const saved = structuredClone(db.game);
  try {
    db.proposals.length = 0; db.rpc.length = 0;
    const tool = (await (await handler(new Request("https://x", { method: "POST", headers: { authorization: "Bearer t" }, body: JSON.stringify({ jsonrpc: "2.0", id: 9, method: "tools/list" }) }))).json()).result.tools.find((t) => t.name === "commit_move");
    assert.deepEqual(tool.inputSchema.required, ["proposal_id", "approved", "expected_revision"]);
    assert.match(tool.description, /ONLY after the player explicitly says approve or reject/);
    const init = await (await handler(new Request("https://x", { method: "POST", headers: { authorization: "Bearer t" }, body: JSON.stringify({ jsonrpc: "2.0", id: 10, method: "initialize" }) }))).json();
    assert.match(init.result.instructions, /never from silence/);

    // Approve: committed at the next revision, marked as resolved in chat, with the proposal's log entry marked too.
    const a = await call("propose_changes", { game_id: "g1", note: "Grunts up", changes: [{ op: "move", unit: "Grunts", x: 12, y: 30 }] });
    assert.equal(a.error, undefined, a.error);
    const missing = await call("commit_move", { proposal_id: a.proposal_id, approved: true });
    assert.match(missing.error, /expected_revision required/);
    const ok1 = await call("commit_move", { proposal_id: a.proposal_id, approved: true, expected_revision: 5 });
    assert.equal(ok1.error, undefined, ok1.error);
    assert.deepEqual([ok1.status, ok1.committed, ok1.revision, ok1.resolved_via, ok1.already_resolved], ["accepted", true, 6, "chat", false]);
    const { p_change, ...sent } = db.rpc.at(-1);
    assert.deepEqual(sent, { p_proposal: a.proposal_id, p_approved: true, p_expected_revision: 5, p_via: "chat" });
    assert.ok(p_change?.p?.units, "the approval sends what the proposal changes");
    assert.equal(db.game.state.units[0].x, 12);
    const entry = db.game.state.log.find((e) => e.kind === "proposal");
    assert.equal(entry.via, "chat");
    assert.match((await import("../js/engine.js")).entryText(entry, db.game.state), /^AI proposal approved in chat: Grunts up/);

    // The same approval again returns the earlier outcome and changes nothing; rejecting it now is refused.
    const again = await call("commit_move", { proposal_id: a.proposal_id, approved: true, expected_revision: 6 });
    assert.deepEqual([again.status, again.revision, again.already_resolved], ["accepted", 6, true]);
    assert.equal(db.game.revision, 6);
    const flip = await call("commit_move", { proposal_id: a.proposal_id, approved: false, expected_revision: 6 });
    assert.match(flip.error, /already accepted, so it cannot be rejected/);

    // Reject: nothing changes on the table; a second rejection is a no-op, approving it afterwards is refused.
    const b = await call("propose_changes", { game_id: "g1", changes: [{ op: "move", unit: "Grunts", x: 14, y: 30 }] });
    const rej = await call("commit_move", { proposal_id: b.proposal_id, approved: false, expected_revision: 6 });
    assert.deepEqual([rej.status, rej.committed, rej.revision, rej.already_resolved], ["rejected", false, 6, false]);
    assert.equal(db.game.state.units[0].x, 12);
    assert.equal((await call("commit_move", { proposal_id: b.proposal_id, approved: false, expected_revision: 6 })).already_resolved, true);
    assert.match((await call("commit_move", { proposal_id: b.proposal_id, approved: true, expected_revision: 6 })).error, /already rejected, so it cannot be accepted/);

    // Stale: the AI's revision is not the game's, or the proposal was made before the latest revision.
    const c = await call("propose_changes", { game_id: "g1", changes: [{ op: "move", unit: "Grunts", x: 13, y: 30 }] });
    assert.match((await call("commit_move", { proposal_id: c.proposal_id, approved: true, expected_revision: 5 })).error, /Stale: the game is at revision 6, not 5/);
    db.game.revision = 7; // the player saved a change in the app
    assert.match((await call("commit_move", { proposal_id: c.proposal_id, approved: true, expected_revision: 7 })).error, /Stale proposal: made at revision 6.*Propose again/);
    assert.equal(db.proposals.find((x) => x.id === c.proposal_id).status, "pending");
    assert.equal(db.game.state.units[0].x, 12);

    // Someone else's proposal, or one that does not exist, is not found; approved must be a boolean.
    db.proposals.push({ id: "other", game_id: "g1", proposed_by: "u2", status: "pending", based_on_revision: 7, proposed_state: structuredClone(db.game.state) });
    assert.match((await call("commit_move", { proposal_id: "other", approved: true, expected_revision: 7 })).error, /Proposal not found/);
    assert.match((await call("commit_move", { proposal_id: "nope", approved: false, expected_revision: 7 })).error, /Proposal not found/);
    assert.match((await call("commit_move", { proposal_id: c.proposal_id, approved: "yes", expected_revision: 7 })).error, /approved must be true/);
  } finally { db.game = saved; db.proposals.length = 0; }
});

test("AI damage marks models slain; remove_slain removes them", async () => {
  const r = await call("propose_changes", { game_id: "g1", changes: [{ op: "damage", unit: "Riflemen", wounds: 2, damage: 2 }, { op: "remove_slain", unit: "Riflemen" }] });
  assert.equal(r.error, undefined, r.error);
  assert.equal(r.applied[0].slain, 2); assert.equal(r.applied[0].removed, 0);
  assert.equal(r.applied[1].removed, 2);
  const kept = await call("propose_changes", { game_id: "g1", changes: [{ op: "damage", unit: "Riflemen", wounds: 1, damage: 2 }] });
  const v = db.proposals.at(-1).proposed_state.units.find((x) => x.name === "Riflemen");
  assert.deepEqual([v.models.length, v.models.filter((m) => m.slain).length], [5, 1], "marked, still on the table");
});

test("find_targets lists the rules that change the unit's attacks now, applied or 'if' reminders", async () => {
  const sheets = db.datasheets, turn = db.game.state.turn;
  const sheet = { edition: 11, faction: "marauders", faction_keywords: ["MARAUDERS"], slug: "Grunts", name: "Grunts", ranged: [{ name: "Sidearm", range: '12"' }], melee: [], keywords: ["INFANTRY"], abilities: [] };
  db.datasheets = [sheet];
  sheet.abilities = [{ name: "Rolling Armory", summary: "In your Shooting phase, this unit's ranged attacks can re-roll hit rolls of 1." },
    { name: "Scrapper Riggers", summary: "While this unit is within range of an objective marker you control, its ranged attacks get +1 to hit." }];
  db.game.state.turn = { round: 1, active: "p1", first: "p1", phase: "shooting", started: true };
  try {
    const t = await call("find_targets", { game_id: "g1", unit: "Grunts" });
    const ma = t.attack_rules.find((r) => r.rule === "Rolling Armory");
    assert.deepEqual([ma.step, ma.effect, ma.applies], ["hit", "re-roll hit rolls of 1", true], JSON.stringify(t.attack_rules));
    assert.match(t.attack_rules.find((r) => r.rule === "Scrapper Riggers").applies, /^if .*objective marker/);
  } finally { db.datasheets = sheets; db.game.state.turn = turn; }
});

test("find_targets lists a characteristic change on its step, and a D6 table as one reminder per row", async () => {
  const sheets = db.datasheets, turn = db.game.state.turn;
  const sheet = { edition: 11, faction: "marauders", faction_keywords: ["MARAUDERS"], slug: "Grunts", name: "Grunts", ranged: [{ name: "Sidearm", range: '12"' }], melee: [], keywords: ["INFANTRY"],
    abilities: [{ name: "Heavy Rounds", summary: "This unit's ranged weapons have +1 Strength." },
      { name: "Lucky Dial", summary: "When this unit is selected to shoot, roll one D6: 1-3 +1 Attacks; 4-6 +1 Damage." }] };
  db.datasheets = [sheet];
  db.game.state.turn = { round: 1, active: "p1", first: "p1", phase: "shooting", started: true };
  try {
    const t = await call("find_targets", { game_id: "g1", unit: "Grunts" });
    const hr = t.attack_rules.find((r) => r.rule === "Heavy Rounds");
    assert.deepEqual([hr.step, hr.effect, hr.applies], ["wound", "+1 S", true], JSON.stringify(t.attack_rules));
    assert.deepEqual(t.attack_rules.filter((r) => r.rule === "Lucky Dial").map((r) => [r.step, r.effect, r.applies]),
      [["attacks", "+1 A", "if the D6 roll gives 1-3"], ["damage", "+1 D", "if the D6 roll gives 4-6"]]);
  } finally { db.datasheets = sheets; db.game.state.turn = turn; }
});

test("get_events_since gives an attack's dice and steps, also when it did no damage", async () => {
  const saved = structuredClone(db.game), events = db.events;
  const prior = structuredClone(db.game.state), next = structuredClone(db.game.state);
  next.log = [...(next.log || []), { kind: "attack", seq: 999, attacker: 2, target: 1, weapon: "Service rifle", attacks: 2, hitNeed: 3, hits: [1, 2], hitRe: [[0, 1]], hitCount: 0, damage: [], mortal: 0, slain: 0 }];
  db.game.revision = 6;
  db.events = changeRows(prior, next, "damage", "2026-11-30T00:00:00Z");
  try {
    const e = await call("get_events_since", { game_id: "g1", since_revision: 5, wait_seconds: 0 });
    const line = e.events[0].log.find((l) => l.includes("Service rifle"));
    assert.match(line, /hit 3\+ \[1→1, 2\] = 0 hits; no damage/, JSON.stringify(e.events[0]));
  } finally { db.game = saved; db.events = events; }
});

test("propose_move with route returns the route's issues, and the event feed reports the move's cost and type", async () => {
  const saved = structuredClone(db.game);
  const st = db.game.state;
  st.turn = { round: 1, active: "p1", first: "p1", phase: "movement", started: true };
  st.units.push(inf(5, "p2", 10, 50, 1, { name: "Blocker" }));
  Object.assign(st.units.find((u) => u.name === "Truck"), { move: 14, diam: 2 });
  for (const u of st.units) E_reset(u);
  try {
    const bare = await call("propose_move", { game_id: "g1", unit: "Truck", x: 15, y: 50 });
    assert.match(bare.warning || "", /Truck: passes through Blocker \(model 1, leg 1\)/, JSON.stringify(bare));
    const r = await call("propose_move", { game_id: "g1", unit: "Truck", x: 15, y: 50, route: [[10, 54]] });
    assert.equal(r.error, undefined, r.error);
    assert.ok(!/passes through/.test(r.warning || ""), JSON.stringify(r));
    assert.equal(r.applied[0].moved, 12.81, JSON.stringify(r.applied));
    const next = db.proposals.at(-1).proposed_state;
    const entry = next.log.find((e) => e.kind === "move");
    assert.deepEqual([entry.distance, entry.routed, entry.moveKind], [12.81, true, "move"], JSON.stringify(entry));
    db.game.revision = 6;
    db.events = changeRows(saved.state, next, "propose", "2026-12-01T00:00:00Z");
    const e = await call("get_events_since", { game_id: "g1", since_revision: 5, wait_seconds: 0 });
    assert.ok(e.events[0].log.some((l) => /Truck moves 12\.81″ \(route\)/.test(l)), JSON.stringify(e.events[0].log));
    next.units.find((u) => u.name === "Truck").moveKind = "advance";
    assert.match(E.entryText({ ...entry, moveKind: "advance" }, next), /advances 12\.81″ \(route\)/);
  } finally { db.game = saved; db.events = []; db.proposals.length = 0; }
});

test("AI tools take p1/p2 only, refuse games saved by an older version, and save version 2", async () => {
  const bad = await call("get_turn_brief", { game_id: "g1", side: "marauder" });
  assert.match(bad.error || "", /side must be p1 or p2/);
  const saved = db.game;
  try {
    db.game = { ...structuredClone(saved), state: { ...structuredClone(saved.state), version: 1 } };
    const old = await call("get_turn_brief", { game_id: "g1", side: "p1" });
    assert.match(old.error || "", /older version of the app/);
  } finally { db.game = saved; }
  const r = await call("propose_changes", { game_id: "g1", changes: [{ op: "move", unit: "Grunts", x: 11, y: 30 }] });
  assert.equal(r.status, "pending", JSON.stringify(r));
  assert.equal(db.proposals.at(-1).proposed_state.version, 2);
  db.proposals.length = 0;
});

test("a proposal change with an old side name gets the p1/p2 message, not a TypeError", async () => {
  const r = await call("propose_changes", { game_id: "g1", changes: [{ op: "stratagem", side: "red", name: "X", cp: 1 }] });
  assert.match(r.error || JSON.stringify(r), /side must be p1 or p2/);
  db.proposals.length = 0;
});

test("rule tags are shown by the content's name and found by either name", async () => {
  for (const tag of ["Steady Check", "nerve_test"]) {
    const r = await call("search_rules", { game_id: "g1", side: "p1", event: [tag] });
    const line = r.rules.find((l) => l.startsWith("Steady Ranks"));
    assert.ok(line && /events: [^;]*steady_check/.test(line), tag + ": " + JSON.stringify(r.rules));
  }
});

test("a proposal's state records the actions that produced it, as the AI's", async () => {
  const r = await call("propose_changes", { game_id: "g1", changes: [{ op: "effect", unit: "Grunts", label: "Charged" }] });
  assert.equal(r.error, undefined, r.error);
  const j = db.proposals.at(-1).proposed_state.journal;
  assert.deepEqual(j.map((x) => [x.action.type, x.action.label, x.by]), [["effect", "Charged", "ai"]]);
  db.proposals.length = 0;
});

test("the AI proposes only the changes it has always had; app-only actions are refused", async () => {
  const r = await call("propose_changes", { game_id: "g1", changes: [{ op: "layout", map_id: "m2" }] });
  assert.match(r.error || "", /unknown op/);
  db.proposals.length = 0;
});

test("a leader and its bodyguard are one unit for the AI: listed once, moved together, damaged bodyguard first", async () => {
  const before = db.game.state.units.length;
  try {
    db.game.state.units.push(inf(70, "p2", 30, 40, 3, { name: "Guard", wounds: 1 }), inf(71, "p2", 27, 40, 1, { name: "Chief", attachedTo: 70, wounds: 3 }));
    const b = await call("get_turn_brief", { game_id: "g1", side: "p2" });
    const mine = b.yours.filter((u) => u.id === 70 || u.id === 71);
    assert.deepEqual(mine.map((u) => u.id), [70], "the leader is not listed on its own");
    assert.equal(mine[0].unit, "Guard + Chief");
    assert.deepEqual(mine[0].attached.map((u) => u.id), [71]);
    db.proposals.length = 0;
    await call("propose_changes", { game_id: "g1", side: "p2", changes: [{ op: "attack", unit: "Chief", chunks: [1, 1] }] });
    const st = db.proposals.at(-1).proposed_state.units;
    assert.equal(st.find((u) => u.id === 70).models.filter((m) => m.slain).length, 2);
    assert.equal(st.find((u) => u.id === 71).models[0].wounds ?? 3, 3);
  } finally {
    db.game.state.units.length = before;
    db.proposals.length = 0;
  }
});

test("the AI's attack with save dice is resolved by allocation group; without datasheet saves it asks for chunks", async () => {
  const none = await call("propose_changes", { game_id: "g1", changes: [{ op: "attack", unit: "Riflemen", saves: [1], ap: 0, damage: 1 }] });
  assert.match(none.error, /chunks/);
  db.datasheets.push({ edition: 11, faction: "wardens", slug: "Riflemen", name: "Riflemen", profiles: [{ name: "Rifleman", W: "1", Sv: "4+", T: "3" }], keywords: ["INFANTRY"] });
  try {
    const r = await call("propose_changes", { game_id: "g1", changes: [{ op: "attack", unit: "Riflemen", saves: [1, 4, 6, 3], ap: -1, damage: 1 }] });
    assert.equal(r.error, undefined, r.error);
    assert.deepEqual(r.applied[0].saves.map((x) => [x.die, x.saved]), [[1, false], [3, false], [4, false], [6, true]]);
    assert.equal(db.proposals.at(-1).proposed_state.units[1].models.filter((m) => m.slain).length, 3);
    // Named attacker and weapon: the log line reads like the app's, and the Attacks layer draws it.
    const named = await call("propose_changes", { game_id: "g1", changes: [{ op: "attack", unit: "Riflemen", attacker: "Grunts", weapon: "Rifle", saves: [1, 6], ap: 0, damage: 1 }] });
    assert.equal(named.error, undefined, named.error);
    const st = db.proposals.at(-1).proposed_state, e = st.log.findLast((x) => x.kind === "attack");
    assert.deepEqual([e.kind, e.attacker, e.target, e.weapon, e.melee, e.slain], ["attack", 1, 2, "Rifle", false, 1]);
    assert.deepEqual([e.saves, e.failed, e.damage], [[1, 6], 1, [1]]);
    assert.deepEqual(E.attacksThisPhase(st).map((a) => [a.attacker, a.target, a.weapons]), [[1, 2, ["Rifle"]]]);
    assert.match(E.entryText(e, st), /^AI: Grunts · Rifle → Riflemen: save \[1, 6\] = 1 failed; 1 damage; 1 slain$/);
    const bad = await call("propose_changes", { game_id: "g1", changes: [{ op: "attack", unit: "Riflemen", attacker: "Nobody", saves: [1], ap: 0, damage: 1 }] });
    assert.match(bad.error, /Nobody/);
  } finally { db.datasheets.pop(); }
});

test("get_map places catalogue pieces over the traced outlines, and falls back to the traced map when placements fail", async () => {
  db.features.push({ feature_id: "layer-9", feature_type: "dense", geometry: { type: "Polygon", coordinates: [[[19, 21], [21, 21], [21, 23], [19, 23], [19, 21]]] } });
  db.catalogue = [{ id: "piece-x", kind: "piece", feature_type: "dense", outline: [[-1, -1], [1, -1], [1, 1], [-1, 1]], parts: { floor: [[[-1, -1], [0, -1], [0, 1], [-1, 1]]], low: [] } }];
  db.placements = [{ map_id: "m1", placement_id: "pl-1", catalogue_id: "piece-x", x: 20, y: 22, angle: 0, mirrored: false, source_feature_id: "layer-9", fit_error: 0.1 }];
  try {
    const m = await call("get_map", { map_id: "m1" });
    assert.equal(m.features.some((f) => f.feature_id === "layer-9"), false);
    assert.equal(m.features.find((f) => f.feature_id === "pl-1").feature_type, "dense");
    assert.equal(m.features.filter((f) => f.feature_type === "piece_floor").length, 1);
    // The board's Terrain IDs layer names terrain the same way: the AI can resolve "F9" or "A3" from here.
    assert.deepEqual(m.terrain_ids.find((t) => t.id === "pl-1"), { id: "pl-1", label: "pl-1", kind: "piece", x: 20, y: 22 });
    db.placementsDown = true;
    const t = await call("get_map", { map_id: "m1" });
    assert.ok(t.features.some((f) => f.feature_id === "layer-9"));
    assert.equal(t.terrain_ids.find((x) => x.id === "layer-9").label, "F9");
    assert.equal(t.features.some((f) => f.feature_type === "piece_floor"), false);
  } finally {
    db.features.pop(); db.catalogue = []; db.placements = []; db.placementsDown = false;
  }
});

// Revision 5 as a keyframe holding prior, then revision 6 as the change to next, as tabletop_commit stores them.
const changeRows = (prior, next, action, at) => [
  { revision: 5, action: "save", keyframe: true, next_state: prior, change: null, turn: prior.turn ?? null, log_seq: prior.logSeq ?? null, setup: prior.setup ?? null },
  { revision: 6, action, created_at: at, keyframe: false, next_state: null, change: E.recordChange(prior, next), turn: next.turn ?? null, log_seq: next.logSeq ?? null, setup: next.setup ?? null }];

// A game saved through tabletop_commit as the app saves it: each save sends its change, so only keyframes hold states.
async function savedGame(steps, startWith) {
  const start = startWith ? structuredClone(startWith) : E.upgradeState(structuredClone(db.game.state));
  if (!startWith) { start.turn = { round: 1, active: "p1", first: "p1", phase: "movement", started: true }; start.logSeq = 0; }
  Object.assign(db.game, { revision: 0, state: structuredClone(start) });
  db.events = [];
  let cur = start;
  for (const step of steps) {
    const next = structuredClone(cur); step(next);
    const r = await fetch("https://x.supabase.co/rest/v1/rpc/tabletop_commit", { method: "POST", body: JSON.stringify({ p_game: "g1", p_expected_revision: db.game.revision, p_state: next, p_action: "save", p_change: E.recordChange(cur, next) }) });
    assert.equal(r.status, 200, await r.clone().text());
    cur = next;
  }
  return cur;
}
const dice = (n) => (s) => { s.logSeq += 1; s.log = [...(s.log || []), { kind: "dice", seq: s.logSeq, dice: [n] }]; };

test("get_events_since lists each revision's log entries from its change", async () => {
  const saved = structuredClone(db.game), events = db.events;
  try {
    await savedGame([dice(1), dice(2), (s) => { s.units[0].x = 11; }, dice(4), dice(5)]);
    assert.deepEqual(db.events.map((r) => r.keyframe), [true, false, false, false, false], "only the first save holds the state");
    assert.equal(db.events[3].next_state, null);
    db.eventReads.length = 0;
    const e = await call("get_events_since", { game_id: "g1", since_revision: 3, wait_seconds: 0 });
    assert.deepEqual(e.events.map((x) => [x.revision, x.log]), [[4, ["Dice: D6 = 4"]], [5, ["Dice: D6 = 5"]]], JSON.stringify(e));
    assert.ok(!db.eventReads.some((r) => /keyframe|next_state%2C|prior_state%2C/.test(r) && !/revision=gt/.test(r)), "no keyframe read: " + db.eventReads.join(" | "));
    const all = await call("get_events_since", { game_id: "g1", since_revision: 0, wait_seconds: 0 });
    assert.deepEqual(all.events.map((x) => x.log.length), [1, 1, 0, 1, 1]);
    assert.ok(all.events[2].changes.some((c) => c.type === "moved" && c.unit === "Grunts"), JSON.stringify(all.events[2]));
  } finally { db.game = saved; db.events = events; }
});

test("an approved proposal saved as a change rebuilds to the game's state, its entry marked where it was approved", async () => {
  const saved = structuredClone(db.game), events = db.events;
  try {
    await savedGame([dice(1)]);
    const r = await call("propose_changes", { game_id: "g1", note: "Edge", changes: [{ op: "move", unit: "Grunts", x: 11, y: 30 }] });
    assert.equal(r.status, "pending", JSON.stringify(r));
    const p = db.proposals.at(-1);
    const change = E.stateChange(db.game.state, p.proposed_state);
    const res = await fetch("https://x.supabase.co/rest/v1/rpc/tabletop_resolve_proposal", { method: "POST", body: JSON.stringify({ p_proposal: p.id, p_approved: true, p_via: "app", p_change: change }) });
    assert.equal(res.status, 200);
    const last = db.events.at(-1);
    assert.equal(last.keyframe, false, "stored as a change");
    const rebuilt = E.stateAt(db.events.filter((x) => x.revision >= 1));
    assert.deepEqual(rebuilt, db.game.state);
    assert.equal(rebuilt.log.find((x) => x.kind === "proposal").via, "app");
  } finally { db.game = saved; db.events = events; db.proposals.length = 0; }
});

test("get_events_since reports the same events for a game saved as changes as for one saved whole", async () => {
  const saved = structuredClone(db.game), events = db.events;
  const start = E.upgradeState(structuredClone(db.game.state));
  start.turn = { round: 1, active: "p1", first: "p1", phase: "movement", started: true }; start.logSeq = 0;
  const steps = [
    (s) => { s.units[0].x = 14; s.units[0].y = 31; },                                   // a move
    (s) => { s.units[1].models.splice(0, 2); },                                            // casualties
    (s) => { s.units[1].models[0].wounds = 1; },                                           // wounds
    (s) => { s.score.p1.primary = 5; s.score.p2.secondaries = [{ name: "Centre Ground", mode: "fixed" }]; }, // score, secondaries
    (s) => { s.units[2].locationState = "reserves"; E.addEffect(s, s.units[0], { label: "Pinned" }); },     // location, effect
    (s) => { s.turn = { ...s.turn, round: 2, active: "p2", phase: "command" }; dice(6)(s); },              // a new turn
    (s) => { s.units = s.units.filter((u) => u.name !== "Bosses"); },                                       // a unit removed
  ];
  try {
    await savedGame(steps, start);
    assert.ok(db.events.slice(1).every((r) => !r.keyframe), "saved as changes");
    const asChanges = await call("get_events_since", { game_id: "g1", since_revision: 0, wait_seconds: 0 });
    // Each revision reads as a comparison of the states before and after it would.
    const states = [db.events[0].next_state];
    for (const r of db.events.slice(1)) states.push(E.applyChange(states.at(-1), r.change));
    const whole = { events: states.map((st, i) => ({ changes: E.describeChanges(i ? states[i - 1] : start, st), log: E.revisionEntries(i ? states[i - 1] : start, st).map((x) => E.entryText(x, st)) })) };
    assert.deepEqual(asChanges.events.map((e) => [e.log, e.changes]), whole.events.map((e) => [e.log, e.changes]));
    assert.deepEqual(whole.events.map((e) => e.changes.map((c) => c.type)), [["moved"], ["models"], ["wounds"], ["score", "secondaries"], ["effects", "location"], ["phase"], ["removed"]]);
    assert.match(asChanges.events[5].changes[0].text, /Round 2/);
    assert.equal(whole.events[6].changes[0].unit, "Bosses");
  } finally { db.game = saved; db.events = events; }
});

test("an approval in chat saves what the proposal changes, not a whole copy", async () => {
  const saved = structuredClone(db.game), events = db.events;
  try {
    await savedGame([dice(1)]);
    const r = await call("propose_changes", { game_id: "g1", note: "Edge", changes: [{ op: "move", unit: "Grunts", x: 11, y: 30 }] });
    const done = await call("commit_move", { game_id: "g1", proposal_id: r.proposal_id, approved: true, expected_revision: db.game.revision });
    assert.equal(done.committed, true, JSON.stringify(done));
    const last = db.events.at(-1);
    assert.equal(last.keyframe, false, "stored as a change");
    assert.deepEqual(E.stateAt(db.events), db.game.state);
    assert.equal(db.game.state.log.find((x) => x.kind === "proposal").via, "chat");
    const e = await call("get_events_since", { game_id: "g1", since_revision: 1, wait_seconds: 0 });
    assert.ok(e.events[0].changes.some((c) => c.type === "moved" && c.unit === "Grunts"), JSON.stringify(e.events[0]));
  } finally { db.game = saved; db.events = events; db.proposals.length = 0; }
});

test("a change row with no events, or malformed ones, reports only its phase change", async () => {
  const saved = structuredClone(db.game), events = db.events;
  try {
    await savedGame([(s) => { s.units[0].x = 11; }, (s) => { s.units[0].x = 12; }, (s) => { s.units[0].x = 13; s.turn = { ...s.turn, phase: "shooting" }; }, (s) => { s.units[0].x = 14; }]);
    delete db.events[1].change.e; db.events[2].change.e = "not a list"; db.events[3].change.e = { type: "moved" };
    const e = await call("get_events_since", { game_id: "g1", since_revision: 1, wait_seconds: 0 });
    assert.equal(e.error, undefined, e.error);
    assert.deepEqual(e.events.map((x) => x.changes.map((c) => c.type)), [[], ["phase"], []]);
    assert.match(e.events[1].changes[0].text, /Shooting/);
  } finally { db.game = saved; db.events = events; }
});

test("a failed read of the rules is an error the tool reports, never an empty library; no row is no content", async () => {
  const docs = db.contentDocuments;
  try {
    db.contentDown = true;
    const r = await call("search_rules", { game_id: "g1", unit: "U1" });
    assert.equal(r.error, "Rules didn't load; try again");
    db.contentDown = false;
    db.contentDocuments = [];
    const empty = await call("search_rules", { game_id: "g1", q: "anything" });
    assert.equal(empty.error, undefined, "a read that finds no row answers from an empty document");
    db.contentDocuments = docs;
    const back = await call("search_rules", { game_id: "g1", q: "anything" });
    assert.equal(back.error, undefined, "the next call reads again");
  } finally { db.contentDown = false; db.contentDocuments = docs; }
});

test("a failed rules read fails only the tools that use rules", async () => {
  try {
    db.contentDown = true;
    const games = await call("list_games", {});
    assert.equal(games.error, undefined, JSON.stringify(games));
    assert.ok(Array.isArray(games));
    assert.equal((await call("search_rules", { game_id: "g1", q: "anything" })).error, "Rules didn't load; try again");
  } finally { db.contentDown = false; }
});

test("get_battlefield sends the last 20 log entries, saying how many there are", async () => {
  const saved = structuredClone(db.game);
  try {
    db.game.state.log = Array.from({ length: 30 }, (_, i) => ({ kind: "dice", seq: i + 1, dice: [1] }));
    const b = await call("get_battlefield", { game_id: "g1" });
    assert.deepEqual(b.state.log.map((e) => e.seq), Array.from({ length: 20 }, (_, i) => i + 11), "the last 20");
    assert.equal(b.log_entries, 30);
    assert.match(b.log_note, /last 20 of 30/);
    assert.equal(db.game.state.log.length, 30, "the saved game is unchanged");
  } finally { db.game = saved; }
});

test("get_events_since marks the entries an undo restores as restored, not as new", async () => {
  const saved = structuredClone(db.game), events = db.events;
  try {
    const cur = await savedGame([dice(1), (s) => { s.log[0].dice = [6]; }]);
    const back = structuredClone(cur); back.log[0].dice = [1];
    const r = await fetch("https://x.supabase.co/rest/v1/rpc/tabletop_commit", { method: "POST", body: JSON.stringify({ p_game: "g1", p_expected_revision: db.game.revision, p_state: back, p_action: "undo", p_change: E.recordChange(cur, back) }) });
    assert.equal(r.status, 200);
    const e = await call("get_events_since", { game_id: "g1", since_revision: 2, wait_seconds: 0 });
    assert.deepEqual(e.events.map((x) => [x.action, x.log]), [["undo", ["restored: Dice: D6 = 1"]]], JSON.stringify(e));
  } finally { db.game = saved; db.events = events; }
});

test("create_game makes a game that starts at deployment, with no Muster", async () => {
  const r = await call("create_game", { name: "AI game", map_id: "m1", setup: { muster: {}, players: { p1: { disposition: "Take and Hold" } } },
    units: [{ id: 1, name: "Grunts", side: "p1", move: 6, models: [{ x: 0, y: 0 }] }] });
  assert.equal(r.id, "g-new");
  assert.equal(db.created.state.setup.muster, undefined, "no Muster stage");
  assert.equal(db.created.state.setup.players.p1.disposition, "Take and Hold");
  assert.equal(db.created.state.map_id, "m1");
});

test("get_events_since doesn't compare a first save with a Muster state kept before it", async () => {
  const saved = structuredClone(db.game), events = db.events;
  try {
    const done = structuredClone(db.game.state);
    done.setup.muster = { done: true, map: { id: "m1", how: "preset" } };
    const muster = structuredClone(done);
    muster.setup.muster = { map: { id: "m1", how: "preset" } };
    muster.units.push({ ...structuredClone(done.units[0]), id: 999, name: "Ghost" }); // taken off before Muster ended
    db.game.state = done; db.game.revision = 1;
    db.events = [{ revision: 1, action: "save", created_at: new Date().toISOString(), prior_state: muster, next_state: done, change: null, keyframe: true, turn: done.turn ?? null, log_seq: null, setup: done.setup }];
    const e = await call("get_events_since", { game_id: "g1", since_revision: 0, wait_seconds: 0 });
    assert.equal(e.events.length, 1);
    assert.ok(!e.events[0].changes.some((c) => c.unit === "Ghost"), "nothing read back from Muster: " + JSON.stringify(e.events[0].changes));
  } finally { db.game = saved; db.events = events; }
});

test("get_applicable_scoring in End of turn scores the end-of-turn conditions", async () => {
  const r = await call("get_applicable_scoring", { disposition: "Take and Hold", opponent_disposition: "Purge the Foe", battle_round: 2, active_turn: "self", phase: "end", scope: "current_phase" });
  assert.equal(r.error, undefined, r.error);
  assert.deepEqual(r.missions[0].conditions.map((c) => c.evaluation_phase), ["end_of_turn"]);
  const savedTurn = db.game.state.turn, savedSetup = db.game.state.setup;
  db.game.state.turn = { round: 2, active: "p1", first: "p1", phase: "end", started: true };
  db.game.state.setup = { ...savedSetup, players: { p1: { disposition: "Take and Hold" }, p2: { disposition: "Purge the Foe" } } };
  const g = await call("get_applicable_scoring", { game_id: "g1", side: "p1", scope: "current_phase" });
  db.game.state.turn = savedTurn; db.game.state.setup = savedSetup;
  assert.equal(g.error, undefined, g.error);
  assert.deepEqual(g.missions[0].conditions.map((c) => c.evaluation_phase), ["end_of_turn"]);
});

test("the rule and stratagem filters accept the End of turn phase", async () => {
  const t = await (await handler(new Request("https://x", { method: "POST", headers: { authorization: "Bearer t" }, body: JSON.stringify({ jsonrpc: "2.0", id: 3, method: "tools/list" }) }))).json();
  for (const n of ["search_rules", "get_stratagems"]) assert.ok(t.result.tools.find((x) => x.name === n).inputSchema.properties.phase.enum.includes("end"), n);
  assert.match(t.result.tools.find((x) => x.name === "agent_notes").description, /\|end\b/, "notes can be scoped to End of turn");
  const r = await call("get_stratagems", { side: "p1", phase: "end" });
  assert.equal(r.error, undefined, r.error);
});

/* ---------- Command Points ---------- */
// The army's rules with CP in them, added to the content for the length of one test.
const withCpRules = async (fn) => {
  const saved = db.contentDocuments, rules = structuredClone(db.contentDocuments.find((d) => d.key === "rules").body);
  rules.factions.marauders.army.push(
    { name: "Drum Roll", summary: "Gain 1CP at the start of each battle round." },
    { name: "Hail Mary", summary: "While you control the middle objective, gain 1CP at the start of each battle round." },
    { name: "Thrift", summary: "Your first stratagem each phase costs 1CP less." });
  rules.factions.wardens.army.push({ name: "Drum Roll", summary: "Gain 1CP at the start of each battle round." },
    { name: "Toll Gate", summary: "Your opponent's stratagems cost 1CP more." });
  db.contentDocuments = [{ key: "rules", body: rules }, db.contentDocuments.find((d) => d.key === "abilities")];
  const turn = structuredClone(db.game.state.turn), state = structuredClone(db.game.state);
  db.game.state.rosters = { p1: { faction: "Marauders", units: [] }, p2: { faction: "Wardens", units: [] } }; // earlier tests leave their own
  try { await fn(); } finally { db.contentDocuments = saved; db.game.state = state; db.game.state.turn = turn; }
};

test("the brief shows each side's CP against the cap, the CP its rules offer at the command phase and the cost rules", async () => {
  await withCpRules(async () => {
    db.game.state.turn = { round: 1, active: "p1", first: "p1", phase: "command", started: true };
    const b = await call("get_turn_brief", { game_id: "g1", side: "p1" });
    assert.equal(b.error, undefined, b.error);
    // held: the command-phase CP the round still owes; room: what the cap leaves for other gains now.
    for (const x of ["p1", "p2"]) assert.deepEqual(Object.keys(b.cp[x]).sort(), ["cap", "cp", "gained", "held", "room"]);
    assert.equal(b.cp.p1.held, 1, "the round's first turn holds 1 for the opponent's command phase");
    assert.equal(b.cp.p1.cap, 3);
    const drum = b.cp.offers.find((o) => o.rule === "Drum Roll"), hail = b.cp.offers.find((o) => o.rule === "Hail Mary");
    assert.deepEqual([drum.cp, drum.auto, drum.key], [1, true, "1/p1/Drum Roll"]);
    assert.equal(hail.auto, false); assert.match(hail.reason, /middle objective/);
    assert.ok(b.cp.costReminders.some((r) => r.rule === "Thrift" && /1CP less/.test(r.text)), JSON.stringify(b.cp.costReminders));
    assert.ok(lastReadme.some((l) => /^CP rules to consider: Hail Mary \+1 CP \(.*middle objective.*\)/.test(l) && /op:'cp'/.test(l) && !/Drum Roll/.test(l)), JSON.stringify(lastReadme));
    db.game.state.turn.phase = "movement";
    const m = await call("get_turn_brief", { game_id: "g1", side: "p1" });
    assert.deepEqual(m.cp.offers, [], "offers come only at a command phase");
    assert.ok(!lastReadme.some((l) => /CP rules to consider/.test(l)));
  });
});

test("the brief's cost reminders cover both armies, the opponent's marked", async () => {
  await withCpRules(async () => {
    db.game.state.turn = { round: 1, active: "p1", first: "p1", phase: "movement", started: true };
    const b = await call("get_turn_brief", { game_id: "g1", side: "p1" });
    assert.equal(b.error, undefined, b.error);
    const mine = b.cp.costReminders.find((r) => r.rule === "Thrift"), theirs = b.cp.costReminders.find((r) => r.rule === "Toll Gate");
    assert.ok(mine && !mine.opponent, JSON.stringify(b.cp.costReminders));
    assert.ok(theirs, JSON.stringify(b.cp.costReminders)); assert.equal(theirs.opponent, true); assert.equal(theirs.side, "p2");
  });
});

test("a unit destroyed when the CP rules are first read still has its rules once it is back", async () => {
  await withCpRules(async () => {
    const rules = db.contentDocuments.find((d) => d.key === "rules").body;
    rules.factions.marauders.army = rules.factions.marauders.army.filter((r) => r.name !== "Drum Roll"); // leave room under the cap
    const abilities = structuredClone(db.contentDocuments.find((d) => d.key === "abilities").body);
    abilities.units["Test-Gun-Truck"] = [...(abilities.units["Test-Gun-Truck"] || []), ["Scavenge", "datasheet", "At the start of your Command phase, gain 1CP."]];
    db.contentDocuments = [db.contentDocuments.find((d) => d.key === "rules"), { key: "abilities", body: abilities }];
    db.game.state.units.find((u) => u.name === "Truck").locationState = "destroyed";
    db.game.state.turn = { round: 1, active: "p1", first: "p1", phase: "end", started: true };
    const next = { op: "phase", to: "next" };
    // Into p2's command phase (the rules are read with the Truck destroyed), the Truck back, then on to round 2's first command phase.
    const r = await call("propose_changes", { game_id: "g1", changes: [next, { op: "restore", unit: "Truck" }, next, next, next, next, next, next] });
    assert.equal(r.error, undefined, r.error);
    const st = db.proposals.at(-1).proposed_state;
    assert.deepEqual([st.turn.round, st.turn.active, st.turn.phase], [2, "p1", "command"]);
    assert.ok(r.applied.some((x) => x.op === "cp" && x.side === "p1" && x.key === "2/p1/Scavenge"), JSON.stringify(r.applied.filter((x) => x.op === "cp")));
  });
});

test("a cp change is proposed with its reason and key, and a key applies once", async () => {
  await withCpRules(async () => {
    db.game.state.turn = { round: 1, active: "p1", first: "p1", phase: "command", started: true };
    const base = E.upgradeState(structuredClone(db.game.state)).score;
    const ch = { op: "cp", side: "p1", delta: 1, reason: "Hail Mary", rule: "Hail Mary", key: "1/p1/Hail Mary" };
    const r = await call("propose_changes", { game_id: "g1", changes: [ch] });
    assert.equal(r.error, undefined, r.error);
    const st = db.proposals.at(-1).proposed_state;
    assert.deepEqual(st.score.p1.cpRulesApplied, ["1/p1/Hail Mary"]);
    assert.equal(st.score.p1.cp, base.p1.cp + 1);
    assert.match((await call("propose_changes", { game_id: "g1", changes: [ch, ch] })).error, /already applied/);
    db.game.state = structuredClone(st);
    assert.match((await call("propose_changes", { game_id: "g1", changes: [ch] })).error, /already applied/);
  });
});

test("an AI advance into a command phase carries the CP its rules surely grant, for both sides", async () => {
  await withCpRules(async () => {
    db.game.state.turn = { round: 1, active: "p2", first: "p1", phase: "end", started: true };
    const base = E.upgradeState(structuredClone(db.game.state)).score;
    const r = await call("propose_changes", { game_id: "g1", changes: [{ op: "phase", to: "next" }] });
    assert.equal(r.error, undefined, r.error);
    const st = db.proposals.at(-1).proposed_state;
    assert.equal(st.turn.phase, "command"); assert.equal(st.turn.round, 2);
    for (const x of ["p1", "p2"]) {
      assert.deepEqual(st.score[x].cpRulesApplied, ["2/p1/Drum Roll"], x);
      assert.equal(st.score[x].cp, base[x].cp + 2, x + ": the command phase's 1 and the rule's 1");
    }
    assert.ok(r.applied.filter((x) => x.op === "cp").length === 2);
    // Advancing within a round with no round-start rule adds nothing extra.
    db.game.state.turn = { round: 1, active: "p1", first: "p1", phase: "end", started: true };
    const q = await call("propose_changes", { game_id: "g1", changes: [{ op: "phase", to: "next" }] });
    assert.equal(q.error, undefined, q.error);
    assert.deepEqual(db.proposals.at(-1).proposed_state.score.p1.cpRulesApplied || [], []);
  });
});

test("a batch with an overrun move and an advance is checked with the same allow_overrun, each change applied once", async () => {
  await withCpRules(async () => {
    db.game.state.turn = { round: 1, active: "p1", first: "p1", phase: "movement", started: true };
    const changes = [{ op: "move", unit: "Grunts", x: 25, y: 30 }, { op: "phase", to: "next" }];
    assert.match((await call("propose_changes", { game_id: "g1", changes })).error, /over by/);
    const r = await call("propose_changes", { game_id: "g1", changes, allow_overrun: true });
    assert.equal(r.error, undefined, r.error);
    assert.equal(db.proposals.at(-1).proposed_state.turn.phase, "shooting");
    assert.equal(r.applied.filter((x) => x.op === "cp").length, 0);
  });
});

test("the brief still answers when the rules or datasheets don't load: cp keeps the numbers, no offers", async () => {
  await withCpRules(async () => {
    db.game.state.turn = { round: 1, active: "p1", first: "p1", phase: "command", started: true };
    try {
      db.contentDown = true;
      const b = await call("get_turn_brief", { game_id: "g1", side: "p1" });
      assert.equal(b.error, undefined, b.error);
      assert.equal(b.cp.p1.cap, 3);
      assert.deepEqual([b.cp.offers, b.cp.costReminders], [[], []]);
      assert.equal(b.turn.phase, "command");
    } finally { db.contentDown = false; }
  });
});

test("the brief lists every unit's current warnings with the models concerned, and the readme names the AI's own", async () => {
  const saved = structuredClone(db.game);
  try {
    db.game.state.turn = { round: 1, active: "p1", first: "p1", phase: "movement", started: true };
    db.game.state.units[0].models[0] = { x: -6, y: 0 }; // a Grunts model cut off from the rest
    const b = await call("get_turn_brief", { game_id: "g1", side: "p1" });
    assert.equal(b.error, undefined, b.error);
    const row = b.warnings.find((w) => w.kind === "coherency" && w.units.includes(1));
    assert.ok(row, JSON.stringify(b.warnings));
    assert.equal(row.side, "p1"); assert.equal(row.unit, "Grunts"); assert.equal(row.severity, "problem");
    assert.deepEqual(row.mids[1], [1]);
    assert.ok(lastReadme.some((l) => /^Your units with warnings: Grunts \(/.test(l)), JSON.stringify(lastReadme));
    await call("get_turn_brief", { game_id: "g1", side: "p2" });
    assert.ok(!lastReadme.some((l) => /units with warnings/.test(l)), "the opponent's warnings are in the brief, not in this side's readme");
    db.game.state.units[0].models[0] = { x: 0, y: 0 };
    const ok = await call("get_turn_brief", { game_id: "g1", side: "p1" });
    assert.deepEqual(ok.warnings.filter((w) => w.units.includes(1)), []);
  } finally { db.game = saved; }
});

test("the brief's warnings include a move row for a unit over its allowance, and without a map only the coherency rows remain", async () => {
  const saved = structuredClone(db.game);
  try {
    db.game.state.turn = { round: 1, active: "p1", first: "p1", phase: "movement", started: true };
    const g = db.game.state.units[0];
    g.origin = { angle: 0, models: g.models.map((m) => ({ x: g.x + m.x - 10, y: g.y + m.y })) }; // it started 10″ back: 6″ allowance
    g.models[0] = { x: -6, y: 0 };
    const b = await call("get_turn_brief", { game_id: "g1", side: "p1" });
    assert.equal(b.error, undefined, b.error);
    const mv = b.warnings.find((w) => w.kind === "move" && w.units.includes(1));
    assert.ok(mv, JSON.stringify(b.warnings));
    assert.equal(mv.severity, "problem"); assert.match(mv.text, /allowance/);
    db.game.state.map_id = null;
    const nm = await call("get_turn_brief", { game_id: "g1", side: "p1" });
    assert.equal(nm.error, undefined, nm.error);
    assert.ok(nm.warnings.some((w) => w.kind === "coherency" && w.units.includes(1)), JSON.stringify(nm.warnings));
    assert.deepEqual(nm.warnings.filter((w) => w.kind === "move"), []);
  } finally { db.game = saved; }
});

test("the readme lists at most three of the AI's units with warnings", async () => {
  const lines = E.buildReadme({ tool: "get_turn_brief", side: "p1", warnings: [1, 2, 3, 4, 5].map((i) => ({ side: "p1", unit: "U" + i, text: "x" })) });
  assert.ok(lines.includes("Your units with warnings: U1 (x); U2 (x); U3 (x) and 2 more"), JSON.stringify(lines));
});

test("the brief stands when the table's warnings can't be worked out: they are empty", async () => {
  const saved = structuredClone(db.game);
  try {
    db.game.state.turn = { round: 1, active: "p1", first: "p1", phase: "movement", started: true };
    // A start position with a broken model: checking the unit's move fails.
    db.game.state.units.push(inf(9, "p2", 40, 55, 1, { name: "Wreck", origin: { angle: 0, models: [null] } }));
    const b = await call("get_turn_brief", { game_id: "g1", side: "p1" });
    assert.equal(b.error, undefined, b.error);
    assert.deepEqual(b.warnings, []);
    assert.equal(b.turn.phase, "movement");
  } finally { db.game = saved; }
});

/** A movement phase of the p1 turn, every unit's move starting where it stands; the game is put back afterwards. */
const inMovement = async (fn, setup = () => {}) => {
  const saved = structuredClone(db.game), savedDocs = db.contentDocuments;
  db.game.state.turn = { round: 2, active: "p1", first: "p1", phase: "movement", started: true };
  db.game.state.score = { p1: { cp: 2 }, p2: { cp: 0 } };
  setup(db.game.state);
  for (const u of db.game.state.units) E_reset(u);
  try { await fn(); } finally { db.game = saved; db.contentDocuments = savedDocs; db.proposals.length = 0; }
};
const overlapping = (st, a, b) => E.modelPolygons(st.units.find((u) => u.name === a)).some((pa) => E.modelPolygons(st.units.find((u) => u.name === b)).some((pb) => E.polyDistance(pa, pb) < 1e-6));
// The Grunts move 1″ right; their model #6 (row two, first) then lands 0.16″ onto a friendly crate.
const withCrate = (st) => st.units.push(inf(6, "p1", 11, 32.5, 1, { name: "Crate" }));

test("propose_move tidies an overlapping model and reports tidied", async () => {
  await inMovement(async () => {
    const r = await call("propose_move", { game_id: "g1", unit: "Grunts", x: 11, y: 30 });
    assert.equal(r.error, undefined, r.error);
    assert.equal(r.tidied?.length, 1, JSON.stringify(r));
    assert.equal(r.tidied[0].unit, "Grunts");
    assert.ok(r.tidied[0].nudged >= 1, JSON.stringify(r.tidied));
    const st = db.proposals.at(-1).proposed_state;
    assert.ok(!overlapping(st, "Grunts", "Crate"), "the overlap is gone");
    assert.equal(st.units.find((u) => u.name === "Crate").x, 11, "the other unit never moves");
    assert.ok(!/overlaps/.test(r.warning || ""), "no stale overlap warning: " + r.warning);
    assert.ok(st.journal.some((j) => j.action.type === "fix_unit" && j.by === "ai"), "the tidy is journaled as the AI's");
    assert.match(db.proposals.at(-1).note, /tidied Grunts/);
  }, withCrate);
});

test("tidy:false proposes the positions as given", async () => {
  await inMovement(async () => {
    const r = await call("propose_changes", { game_id: "g1", changes: [{ op: "move", unit: "Grunts", x: 11, y: 30, tidy: false }] });
    assert.equal(r.error, undefined, r.error);
    assert.deepEqual(r.tidied, []);
    const st = db.proposals.at(-1).proposed_state;
    assert.ok(overlapping(st, "Grunts", "Crate"), "the overlap stays");
    assert.ok(r.warnings.some((w) => /Grunts overlaps Crate/.test(w)), JSON.stringify(r.warnings));
    const m = await call("propose_move", { game_id: "g1", unit: "Grunts", x: 11, y: 30, tidy: false });
    assert.deepEqual(m.tidied, []);
    const twice = await call("propose_changes", { game_id: "g1", changes: [{ op: "move", unit: "Grunts", x: 10.5, y: 30 }, { op: "move", unit: "Grunts", x: 11, y: 30, tidy: false }] });
    assert.deepEqual(twice.tidied, [], "the unit's last change decides");
  }, withCrate);
});

test("an advance without a roll gets a server roll from 1 to 6", async () => {
  await inMovement(async () => {
    const rolls = new Set();
    for (let k = 0; k < 12; k++) {
      db.game.revision = 5 + k; // a roll is fixed per revision: each one rolls afresh
      const r = await call("propose_changes", { game_id: "g1", changes: [{ op: "advance", unit: "Grunts" }] });
      assert.equal(r.error, undefined, r.error);
      const st = db.proposals.at(-1).proposed_state, e = st.log.find((x) => x.kind === "advance");
      const roll = e.dice[0];
      assert.ok(Number.isInteger(roll) && roll >= 1 && roll <= 6, String(roll));
      assert.equal(st.journal.find((j) => j.action.type === "advance").action.roll, roll, "the roll is recorded in the change");
      assert.equal(st.units[0].bonus, roll);
      rolls.add(roll);
    }
    assert.ok(rolls.size > 1, "the rolls vary");
  });
});

test("advance_reroll through propose_changes logs both rolls", async () => {
  await inMovement(async () => {
    const r = await call("propose_changes", { game_id: "g1", changes: [{ op: "advance", unit: "Grunts", roll: 1 }, { op: "advance_reroll", unit: "Grunts", via: "stratagem" }] });
    assert.equal(r.error, undefined, r.error);
    const st = db.proposals.at(-1).proposed_state, e = st.log.find((x) => x.kind === "advance_reroll");
    assert.equal(e.from, 1);
    assert.ok(e.to >= 1 && e.to <= 6, String(e.to));
    assert.equal(st.score.p1.cp, 1, "the stratagem re-roll costs 1 CP");
    // reroll on the advance itself: the unit's rule when it has one (the army rule Battle Cry), otherwise the 1 CP stratagem.
    const a = await call("propose_changes", { game_id: "g1", changes: [{ op: "advance", unit: "Grunts", reroll: true }] });
    assert.equal(a.error, undefined, a.error);
    const s2 = db.proposals.at(-1).proposed_state;
    assert.equal(s2.log.filter((x) => x.kind === "advance").length, 1);
    const rr = s2.log.find((x) => x.kind === "advance_reroll");
    assert.equal(rr.via, "Battle Cry");
    assert.equal(s2.score.p1.cp, 2, "a rule's re-roll is free");
  });
});

test("the movement brief lists advance_rerolls for a unit with such a rule", async () => {
  await inMovement(async () => {
    const b = await call("get_turn_brief", { game_id: "g1", side: "p1" });
    assert.equal(b.error, undefined, b.error);
    assert.deepEqual(b.yours.find((u) => u.name === "Grunts").advance_rerolls, ["Battle Cry"], "the army rule re-rolls Advance rolls");
    assert.equal(b.enemy.find((u) => u.name === "Riflemen").advance_rerolls, undefined, "only your own units");
    db.game.state.turn.phase = "shooting";
    const s = await call("get_turn_brief", { game_id: "g1", side: "p1" });
    assert.equal(s.yours.find((u) => u.name === "Grunts").advance_rerolls, undefined, "only in the Movement phase");
    db.game.state.turn.phase = "movement";
    const rules = structuredClone(db.contentDocuments.find((d) => d.key === "rules").body);
    rules.factions.marauders.army = rules.factions.marauders.army.filter((r) => !/Advance/.test(r.summary));
    db.contentDocuments = [{ key: "rules", body: rules }, db.contentDocuments.find((d) => d.key === "abilities")];
    const none = await call("get_turn_brief", { game_id: "g1", side: "p1" });
    assert.equal(none.yours.find((u) => u.name === "Grunts").advance_rerolls, undefined, "nothing listed without such a rule");
    // Without such a rule, a re-roll must say it pays the 1 CP stratagem.
    const refused = await call("propose_changes", { game_id: "g1", changes: [{ op: "advance", unit: "Grunts", reroll: true }] });
    assert.match(refused.error, /^#1 advance Grunts: Grunts has no rule that re-rolls Advance rolls; use via: stratagem \(1 CP\)/);
    const a = await call("propose_changes", { game_id: "g1", changes: [{ op: "advance", unit: "Grunts", reroll: true, via: "stratagem" }] });
    assert.equal(a.error, undefined, a.error);
    const st = db.proposals.at(-1).proposed_state;
    assert.equal(st.log.find((x) => x.kind === "advance_reroll").via, "stratagem");
    assert.equal(st.score.p1.cp, 1);
  });
});

test("a move over its allowance warns by how much", async () => {
  await inMovement(async () => {
    const bad = await call("propose_move", { game_id: "g1", unit: "Grunts", x: 20, y: 30 });
    assert.match(bad.error, /over by 4″ \(Move 6″, used 10″\)/);
    const r = await call("propose_changes", { game_id: "g1", allow_overrun: true, changes: [{ op: "move", unit: "Grunts", x: 20, y: 30 }] });
    assert.equal(r.error, undefined, r.error);
    assert.ok(r.warnings.some((w) => /^Grunts moves over by 4″ \(Move 6″, used 10″\)/.test(w)), JSON.stringify(r.warnings));
    assert.equal(db.proposals.at(-1).proposed_state.units[0].x, 20, "an overrun the AI allowed is not pulled back by the tidy");
  });
});

test("a move whose tidy has no full solution is proposed exactly as given, with its warnings", async () => {
  await inMovement(async () => {
    const r = await call("propose_move", { game_id: "g1", unit: "Scout", x: 25.5, y: 50 });
    assert.equal(r.error, undefined, r.error);
    assert.deepEqual(r.tidied, []);
    const st = db.proposals.at(-1).proposed_state, u = st.units.find((v) => v.name === "Scout");
    assert.deepEqual([u.x, u.y, u.models[0].x, u.models[0].y], [25.5, 50, 0, 0]);
    assert.match(r.warning, /Scout overlaps Crate0/);
    assert.ok(!st.journal.some((j) => j.action.type === "fix_unit"));
  }, (st) => {
    // A 1″ move inside a closed ring of crates: no way out within the allowance.
    st.units.push(inf(7, "p1", 25, 50, 1, { name: "Scout", move: 1 }));
    for (let k = 0; k < 12; k++) st.units.push(inf(20 + k, "p1", 25 + Math.cos(k * Math.PI / 6) * 1.1, 50 + Math.sin(k * Math.PI / 6) * 1.1, 1, { name: "Crate" + k }));
  });
});

test("a move followed by a phase change is tidied in its own phase; the dice are rolled once for the command-phase probe", async () => {
  await inMovement(async () => {
    const r = await call("propose_changes", { game_id: "g1", changes: [{ op: "move", unit: "Grunts", x: 11, y: 30 }, { op: "phase", to: "next" }, { op: "phase", to: "next" }] });
    assert.equal(r.error, undefined, r.error);
    assert.equal(r.tidied.length, 1, JSON.stringify(r.tidied));
    const st = db.proposals.at(-1).proposed_state;
    assert.equal(st.turn.phase, "charge");
    assert.ok(!overlapping(st, "Grunts", "Crate"));
    assert.deepEqual(st.log.filter((e) => e.kind === "move" && e.name === "Grunts").map((e) => e.phase), ["movement"], JSON.stringify(st.log.filter((e) => e.kind === "move")));
    const fix = st.journal.findIndex((j) => j.action.type === "fix_unit"), phase = st.journal.findIndex((j) => j.action.type === "phase");
    assert.ok(fix > 0 && fix < phase, "the tidy comes before the phase change");
    const bad = await call("propose_changes", { game_id: "g1", changes: [{ op: "phase", to: "next" }, { op: "move", unit: "Nobody", x: 1, y: 1 }] });
    assert.match(bad.error, /^#2 move Nobody/, "an error names its place in the whole list");
  }, withCrate);
  await withCpRules(async () => {
    db.game.state.turn = { round: 1, active: "p2", first: "p1", phase: "end", started: true };
    db.game.state.units.push(inf(8, "p2", 30, 45, 1, { name: "Runner" }));
    for (const u of db.game.state.units) E_reset(u);
    // Into p1's command phase: the probe that works out the CP sees the same advance roll as the proposal.
    const r = await call("propose_changes", { game_id: "g1", changes: [{ op: "phase", to: "next" }, { op: "phase", to: "next" }, { op: "advance", unit: "Runner" }, { op: "move", unit: "Runner", x: 36.5, y: 45 }] });
    assert.equal(r.error, undefined, r.error);
    const st = db.proposals.at(-1).proposed_state;
    assert.equal(st.log.filter((e) => e.kind === "advance").length, 1);
    assert.ok(r.applied.some((x) => x.op === "cp"), JSON.stringify(r.applied));
  });
});

test("an Advance re-roll is the unit's own rule or the stratagem, never a rule it doesn't have", async () => {
  await inMovement(async () => {
    const n0 = db.proposals.length;
    const bad = await call("propose_changes", { game_id: "g1", changes: [{ op: "advance", unit: "Grunts", roll: 1 }, { op: "advance_reroll", unit: "Grunts", via: "Made Up Gift" }] });
    assert.match(bad.error, /^#2 advance_reroll Grunts: Made Up Gift is not a rule of Grunts that re-rolls Advance rolls \(its rules: Battle Cry\); use via: stratagem \(1 CP\)/);
    assert.equal(db.proposals.length, n0, "nothing proposed");
    // via left out: the unit's one such rule, free.
    const r = await call("propose_changes", { game_id: "g1", changes: [{ op: "advance", unit: "Grunts", roll: 1 }, { op: "advance_reroll", unit: "Grunts" }] });
    assert.equal(r.error, undefined, r.error);
    const st = db.proposals.at(-1).proposed_state;
    assert.equal(st.log.find((x) => x.kind === "advance_reroll").via, "Battle Cry");
    assert.equal(st.score.p1.cp, 2);
    const twice = await call("propose_changes", { game_id: "g1", changes: [{ op: "advance", unit: "Grunts" }, { op: "advance", unit: "Grunts" }] });
    assert.match(twice.error, /^#2 advance Grunts: a unit advances once in a proposal/);
  });
});

test("a unit that has already advanced can't advance again in a later proposal for fresh dice", async () => {
  await inMovement(async () => {
    db.game.state = E.apply(db.game.state, { type: "advance", unit: "Grunts", roll: 2 }).state;
    db.game.revision += 1; // the player approved an earlier proposal: a new revision, so the server's dice would be fresh
    const n0 = db.proposals.length;
    for (const change of [{ op: "advance", unit: "Grunts" }, { op: "advance", unit: "Grunts", roll: 6 }, { op: "advance", unit: "Grunts", reroll: true }]) {
      const r = await call("propose_changes", { game_id: "g1", changes: [change] });
      assert.match(r.error ?? "", /^#1 advance Grunts: Grunts has already advanced this turn; use advance_reroll \(once\) to re-roll/, JSON.stringify(change));
    }
    assert.equal(db.proposals.length, n0, "nothing proposed");
    const rr = await call("propose_changes", { game_id: "g1", changes: [{ op: "advance_reroll", unit: "Grunts" }] });
    assert.equal(rr.error, undefined, rr.error);
    assert.equal(db.proposals.at(-1).proposed_state.log.filter((x) => x.kind === "advance_reroll").length, 1);
  });
});

test("server dice are the same when the AI proposes again on the same revision, and say who rolled them", async () => {
  await inMovement(async () => {
    const roll = async () => {
      const r = await call("propose_changes", { game_id: "g1", changes: [{ op: "advance", unit: "Grunts", reroll: true }] });
      assert.equal(r.error, undefined, r.error);
      const log = db.proposals.at(-1).proposed_state.log;
      return [log.find((x) => x.kind === "advance").dice[0], log.find((x) => x.kind === "advance_reroll").to, r, db.proposals.at(-1)];
    };
    const [a1, b1, r1, p1] = await roll(), [a2, b2] = await roll();
    assert.deepEqual([a2, b2], [a1, b1], "no fishing for a better roll");
    const log = p1.proposed_state.log, adv = log.find((x) => x.kind === "advance");
    assert.equal(adv.rolledBy, "server");
    assert.match(E.entryText(adv), /\(server roll\)$/);
    assert.equal(log.find((x) => x.kind === "advance_reroll").rolledBy, "server");
    assert.ok(p1.note.includes("advance Grunts: " + a1 + " (server roll)"), p1.note);
    assert.ok(p1.note.includes("advance_reroll Grunts: " + b1 + " (server roll)"), p1.note);
    assert.equal(r1.applied[0].rolledBy, "server");
    // The AI's own dice are marked as such, and it can't claim them as the server's.
    const own = await call("propose_changes", { game_id: "g1", changes: [{ op: "advance", unit: "Grunts", roll: 6, rolledBy: "server" }] });
    assert.equal(own.error, undefined, own.error);
    const p = db.proposals.at(-1), e = p.proposed_state.log.find((x) => x.kind === "advance");
    assert.equal(e.rolledBy, "ai");
    assert.match(E.entryText(e), /\(AI's dice\)$/);
    assert.ok(p.note.includes("advance Grunts: 6 (AI's dice)"), p.note);
    // Another revision rolls afresh (the seed is the game and revision).
    const seen = new Set([a1]);
    for (let k = 1; k <= 8; k++) { db.game.revision = 5 + k; seen.add((await roll())[0]); }
    assert.ok(seen.size > 1, "rolls vary across revisions");
  });
});

/* ---------- plan_move and plan_arrival ---------- */

/** Every model's centre in a state, by "<unit id>:<model index>", for the units named. */
const centresOf = (st, ids) => st.units.filter((u) => ids.includes(u.id)).flatMap((u) => u.models.map((m, i) => [u.id + ":" + i, E.modelCenter(u, m)]));
const sameCentres = (a, b) => a.length === b.length && a.every(([k, c], i) => b[i][0] === k && Math.hypot(b[i][1].x - c.x, b[i][1].y - c.y) < 0.01);

test("plan_move toward an objective gives moves propose_changes takes as they are, with no warnings", async () => {
  await inMovement(async () => {
    const before = JSON.stringify(db.game.state);
    const plan = await call("plan_move", { game_id: "g1", unit: "Grunts", toward: { objective: 1 } });
    assert.equal(plan.error, undefined, plan.error);
    assert.equal(plan.fits, true, JSON.stringify(plan));
    assert.equal(plan.complete, true);
    assert.equal(JSON.stringify(db.game.state), before, "planning changes nothing");
    assert.equal(db.proposals.length, 0, "planning proposes nothing");
    assert.ok(plan.placement.moves.every((m) => m.op === "move" && m.alone === true && Array.isArray(m.model_routes)), JSON.stringify(plan.placement.moves));
    const r = await call("propose_changes", { game_id: "g1", changes: plan.placement.moves });
    assert.equal(r.error, undefined, r.error);
    assert.deepEqual(r.warnings, []);
    assert.deepEqual(r.tidied, []);
    const st = db.proposals.at(-1).proposed_state, ids = plan.placement.moves.map((m) => m.unit);
    const planned = E.applyAll(db.game.state, plan.placement.moves.map(({ op, ...c }) => ({ type: op, ...c }))).state;
    assert.ok(sameCentres(centresOf(st, ids), centresOf(planned, ids)), "every model stands where the plan puts it");
    assert.match(lastReadme.join(" "), /plan_move/, "the movement guide names plan_move");
    assert.match(lastReadme.join(" "), /Plans read the saved game, not your pending proposal/, "and says what plans don't see");
  });
});

test("plan_move for a unit with a leader beside it gives moves propose_changes takes with no warnings", async () => {
  await inMovement(async () => {
    const plan = await call("plan_move", { game_id: "g1", unit: "Gunners", toward: { x: 15, y: 40 } });
    assert.equal(plan.fits, true, JSON.stringify(plan));
    assert.equal(plan.placement.moves.length, 2, "one move per member");
    const r = await call("propose_changes", { game_id: "g1", changes: plan.placement.moves });
    assert.equal(r.error, undefined, r.error);
    assert.deepEqual(r.warnings, []);
  }, (st) => st.units.push(
    inf(11, "p1", 20, 40, 3, { name: "Gunners", models: [-1.4, 0, 1.4].map((x) => ({ x, y: 0 })) }),
    inf(12, "p1", 17.2, 40, 1, { name: "Gunboss", attachedTo: 11, models: [{ x: 0, y: 0 }] })));
});

test("plan_arrival for a drop-in gives a placement more than 8″ from enemies that propose_changes takes as it is", async () => {
  await inMovement(async () => {
    const plan = await call("plan_arrival", { game_id: "g1", unit: "Bosses", method: "drop in", near: "Riflemen" });
    assert.equal(plan.error, undefined, plan.error);
    assert.equal(plan.fits, true, JSON.stringify(plan));
    assert.deepEqual(plan.placement.changes.map((c) => c.op), ["location"]);
    assert.ok(plan.min_charge >= 9, "more than 8″ away: " + plan.min_charge);
    const r = await call("propose_changes", { game_id: "g1", changes: plan.placement.changes });
    assert.equal(r.error, undefined, r.error);
    assert.deepEqual(r.warnings, []);
    assert.deepEqual(r.tidied, []);
    const st = db.proposals.at(-1).proposed_state, u = st.units.find((v) => v.name === "Bosses");
    assert.equal(u.locationState, "deployed");
    assert.ok(E.unitDistance(u, st.units.find((v) => v.name === "Riflemen")) > 8, "more than 8″ from the enemy");
  });
});

test("plan_arrival for a unit with a leader whose models had to be rearranged is proposed with no warnings", async () => {
  await inMovement(async () => {
    const plan = await call("plan_arrival", { game_id: "g1", unit: "Bosses", method: "drop in", near: "Riflemen" });
    assert.equal(plan.fits, true, JSON.stringify(plan));
    assert.deepEqual(plan.placement.changes.map((c) => c.op), ["location", "fix_unit"], "the unit and its leader are rearranged");
    const r = await call("propose_changes", { game_id: "g1", changes: plan.placement.changes });
    assert.equal(r.error, undefined, r.error);
    assert.deepEqual(r.warnings, []);
  }, (st) => {
    const b = st.units.find((v) => v.name === "Bosses");
    b.models = Array.from({ length: 10 }, (_, i) => ({ x: (i - 4.5) * 1.4, y: 0 }));
    st.units.push(inf(7, "p1", 0, 0, 1, { name: "Chief", locationState: "reserves", attachedTo: 4, models: [{ x: 0, y: 0 }] }), inf(8, "p2", 10, 15, 5, { name: "Pickets" }));
  });
});

test("a plan_arrival cut short carries on with its continue token, at most 3 times, and only in the game as it was", async () => {
  const setup = (st) => {
    Object.assign(st.units.find((v) => v.name === "Truck"), { x: 22, y: 45, diam: undefined, footprint: { kind: "hull", w: 101.6, l: 71.12 } });
    const b = st.units.find((v) => v.name === "Bosses");
    Object.assign(b, { locationState: "embarked", transportId: 3, models: Array.from({ length: 10 }, (_, i) => ({ x: (i - 4.5) * 1.4, y: 0 })) });
  };
  const args = { game_id: "g1", unit: "Bosses", method: "disembark", near: { x: 40, y: 45 } };
  const savedMax = globalThis.__PLAN_MAX_MS;
  try {
    await inMovement(async () => {
      // The plan with all the time it needs, then the same plan a slice at a time: three quarters of that each call.
      globalThis.__PLAN_MAX_MS = 60000;
      const t = Date.now(), whole = await call("plan_arrival", args), ms = Date.now() - t;
      assert.equal(whole.complete, true, JSON.stringify(whole));
      globalThis.__PLAN_MAX_MS = Math.ceil(ms * 0.75);
      const first = await call("plan_arrival", args);
      assert.equal(first.complete, false, JSON.stringify(first));
      assert.equal(typeof first.continue, "string");
      // Another tool, another game, or a changed game: refused.
      assert.match((await call("plan_move", { game_id: "g1", continue: first.continue })).error, /not from plan_move/);
      assert.match((await call("plan_arrival", { game_id: "g2", continue: first.continue })).error, /not from plan_arrival|Game not found/);
      let plan = first, calls = 1;
      while (plan.continue && calls < 10) { plan = await call("plan_arrival", { game_id: "g1", continue: plan.continue }); calls++; }
      assert.ok(calls <= 4, "the first call and at most 3 continuations");
      assert.ok(calls >= 2, "cut short at least once");
      assert.equal(plan.complete, true, JSON.stringify(plan));
      assert.ok(Math.abs(plan.distance_left - whole.distance_left) < 1e-9, `${plan.distance_left} vs ${whole.distance_left}`);
      db.game.revision++;
      assert.match((await call("plan_arrival", { game_id: "g1", continue: first.continue })).error, /changed since this plan began/);
    }, setup);
  } finally { globalThis.__PLAN_MAX_MS = savedMax; }
});

test("a plan_move cut short carries on with its continue token, its reach grids kept between calls and deleted when done", async () => {
  const args = { game_id: "g1", unit: "Grunts", toward: { x: 30, y: 12 } };
  const savedMax = globalThis.__PLAN_MAX_MS;
  try {
    await inMovement(async () => {
      globalThis.__PLAN_MAX_MS = 60000;
      const t = Date.now(), whole = await call("plan_move", args), ms = Date.now() - t;
      assert.equal(whole.complete, true, JSON.stringify(whole));
      // A slice small enough to cut the first call short (the call's own time includes reading the game).
      let plan;
      for (const f of [0.6, 0.45, 0.3, 0.2]) {
        globalThis.__PLAN_MAX_MS = Math.ceil(ms * f);
        db.planGrids = [];
        plan = await call("plan_move", args);
        if (plan.continue) break;
      }
      let calls = 1, keptMost = 0;
      assert.equal(typeof plan.continue, "string", JSON.stringify(plan));
      while (plan.continue && calls < 10) {
        keptMost = Math.max(keptMost, db.planGrids?.length ?? 0);
        plan = await call("plan_move", { game_id: "g1", continue: plan.continue });
        calls++;
      }
      assert.ok(calls >= 2 && calls <= 4, `${calls} calls`);
      assert.ok(keptMost > 0, "grids were kept between calls");
      assert.equal(plan.complete, true, JSON.stringify(plan));
      assert.equal(plan.distance_left, whole.distance_left);
      assert.deepEqual(plan.placement.moves, whole.placement.moves, "the same moves as in one go");
      assert.deepEqual(plan.advance, whole.advance);
      assert.equal(db.planGrids.length, 0, "the plan's grids are deleted once it is done");
    });
  } finally { globalThis.__PLAN_MAX_MS = savedMax; db.planGrids = []; }
});

test("plan_move and plan_arrival plan with the CPU the call has left inside the edge function's 2-second limit, and the docs say so", async () => {
  const { readFileSync } = await import("node:fs");
  const server = readFileSync(new URL("../supabase/functions/battlefield-mcp/server.ts", import.meta.url), "utf8");
  const k = Object.fromEntries([...server.matchAll(/(CPU_LIMIT_MS|PLAN_MARGIN_MS|PLAN_MIN_MS|PLAN_MAX_MS) = (\d+)/g)].map((m) => [m[1], Number(m[2])]));
  assert.equal(k.CPU_LIMIT_MS, 2000);
  assert.ok(k.PLAN_MAX_MS + k.PLAN_MARGIN_MS <= k.CPU_LIMIT_MS, "a plan on a fresh call stays inside the limit");
  assert.ok(k.PLAN_MIN_MS < k.PLAN_MAX_MS);
  assert.equal([...server.matchAll(/budgetMs: \d+/g)].length, 0, "no fixed budget");
  const docs = readFileSync(new URL("../MCP.md", import.meta.url), "utf8");
  assert.match(docs, /each search has the CPU time the call has left/);
  assert.doesNotMatch(docs, /5 seconds|1\.2 seconds/);
});

/** A plan, carried on with its continue tokens until it completes or has none. */
const planned = async (tool, args) => {
  let plan = await call(tool, args), calls = 1;
  while (plan.continue) { plan = await call(tool, { game_id: args.game_id, continue: plan.continue }); calls++; }
  return { ...plan, calls };
};
test("plan_arrival for a disembark with a leader whose models had to be rearranged is proposed with no warnings", async () => {
  await inMovement(async () => {
    const plan = await planned("plan_arrival", { game_id: "g1", unit: "Bosses", method: "disembark", near: { x: 40, y: 45 } });
    assert.equal(plan.fits, true, JSON.stringify(plan));
    assert.deepEqual(plan.placement.changes.map((c) => c.op), ["location", "fix_unit"], "the unit and its leader are rearranged");
    const r = await call("propose_changes", { game_id: "g1", changes: plan.placement.changes });
    assert.equal(r.error, undefined, r.error);
    assert.deepEqual(r.warnings, []);
  }, (st) => {
    Object.assign(st.units.find((v) => v.name === "Truck"), { x: 22, y: 45, diam: undefined, footprint: { kind: "hull", w: 101.6, l: 71.12 } });
    const b = st.units.find((v) => v.name === "Bosses");
    Object.assign(b, { locationState: "embarked", transportId: 3, models: Array.from({ length: 10 }, (_, i) => ({ x: (i - 4.5) * 1.4, y: 0 })) });
    st.units.push(inf(7, "p1", 0, 0, 1, { name: "Chief", locationState: "embarked", transportId: 3, attachedTo: 4, models: [{ x: 0, y: 0 }] }));
  });
});

test("plan_move refuses a target that is the unit itself, an unknown unit or one off the table, and a unit off the table", async () => {
  await inMovement(async () => {
    assert.match((await call("plan_move", { game_id: "g1", unit: "Grunts", toward: "Grunts" })).error, /toward itself/);
    assert.match((await call("plan_move", { game_id: "g1", unit: "Grunts", toward: "Bosses" })).error, /Bosses is not on the table/);
    assert.match((await call("plan_move", { game_id: "g1", unit: "Grunts", toward: "Nobody" })).error, /Nobody/);
    assert.match((await call("plan_move", { game_id: "g1", unit: "Bosses", toward: { objective: 1 } })).error, /Bosses is not on the table/);
    assert.match((await call("plan_move", { game_id: "g1", unit: "Grunts", toward: { objective: 1 }, hide_from: ["Nobody"] })).error, /Unit not found: Nobody/);
    assert.match((await call("plan_arrival", { game_id: "g1", unit: "Bosses", method: "walk on", near: "Riflemen" })).error, /method/);
  });
});

test("a hull that turns through a gap, planned by plan_move, is proposed with no warnings", async () => {
  const features = db.features;
  db.features = [...features, ...[[0, 39.5, 20, 40.5], [23.4, 39.5, 44, 40.5]].map((b, i) => ({ feature_id: "wall" + i, feature_type: "solid", geometry: { type: "Polygon", coordinates: [[[b[0], b[1]], [b[2], b[1]], [b[2], b[3]], [b[0], b[3]], [b[0], b[1]]]] } }))];
  try {
    await inMovement(async () => {
      const plan = await call("plan_move", { game_id: "g1", unit: "Tank", toward: { x: 21.7, y: 46 } });
      assert.equal(plan.fits, true, JSON.stringify(plan));
      assert.ok(plan.placement.model_routes[0].some((p) => p.length === 3 && Math.abs(((p[2] % 360) + 360) % 360 - 0) >= 60 && Math.abs(((p[2] % 360) + 360) % 360 - 360) >= 60), JSON.stringify(plan.placement.model_routes));
      const r = await call("propose_changes", { game_id: "g1", changes: plan.placement.moves });
      assert.equal(r.error, undefined, r.error);
      assert.deepEqual(r.warnings, []);
      assert.ok(db.proposals.at(-1).proposed_state.units.find((v) => v.name === "Tank").y > 41, "through the gap");
    }, (st) => st.units.push(inf(8, "p1", 21.7, 35, 1, { name: "Tank", vehicle: true, keywords: ["VEHICLE"], move: 12, footprint: { kind: "hull", w: 101.6, l: 71.12 }, models: [{ x: 0, y: 0 }] })));
  } finally { db.features = features; }
});

test("to Advance: propose the Advance alone, have it approved, then plan_move with its roll and propose the moves", async () => {
  const events = db.events.slice();
  await inMovement(async () => {
    const adv = await call("propose_changes", { game_id: "g1", changes: [{ op: "advance", unit: "Grunts" }] });
    assert.equal(adv.error, undefined, adv.error);
    const roll = adv.applied.find((x) => x.op === "advance").roll;
    const ok = await call("commit_move", { proposal_id: adv.proposal_id, approved: true, expected_revision: adv.based_on_revision });
    assert.equal(ok.error, undefined, ok.error);
    const plan = await call("plan_move", { game_id: "g1", unit: "Grunts", toward: { x: 30, y: 45 }, advance_roll: roll });
    assert.equal(plan.fits, true, JSON.stringify(plan));
    const r = await call("propose_changes", { game_id: "g1", changes: plan.placement.moves });
    assert.equal(r.error, undefined, r.error);
    assert.deepEqual(r.warnings, []);
    assert.ok(r.applied.find((x) => x.op === "move").moved > 6, "the move uses the Advance: " + JSON.stringify(r.applied));
  }).finally(() => { db.events = events; });
});

test("plan_move for a unit that has Advanced plans with its recorded roll and refuses another", async () => {
  await inMovement(async () => {
    db.game.state = E.apply(db.game.state, { type: "advance", unit: "Grunts", roll: 2 }).state;
    const plan = await call("plan_move", { game_id: "g1", unit: "Grunts", toward: { x: 30, y: 45 } });
    assert.equal(plan.error, undefined, plan.error);
    assert.equal(plan.fits, true, JSON.stringify(plan));
    assert.equal(plan.advance, undefined, "no Advance table");
    assert.equal(plan.min_advance, undefined);
    const same = await call("plan_move", { game_id: "g1", unit: "Grunts", toward: { x: 30, y: 45 }, advance_roll: 2 });
    assert.equal(same.distance_left, plan.distance_left);
    assert.match((await call("plan_move", { game_id: "g1", unit: "Grunts", toward: { x: 30, y: 45 }, advance_roll: 5 })).error, /Grunts has Advanced with a roll of 2, not 5/);
    const r = await call("propose_changes", { game_id: "g1", changes: plan.placement.moves });
    assert.equal(r.error, undefined, r.error);
    assert.deepEqual(r.warnings, []);
    assert.ok(r.applied.find((x) => x.op === "move").moved > 6, "the move uses the Advance: " + JSON.stringify(r.applied));
  });
});

test("propose_changes takes a fix_unit, checked like a move", async () => {
  await inMovement(async () => {
    const u = db.game.state.units.find((v) => v.name === "Grunts");
    const positions = u.models.map((m, i) => { const c = E.modelCenter(u, m); return { unit: u.id, mid: i + 1, x: c.x + 2, y: c.y }; });
    const r = await call("propose_changes", { game_id: "g1", changes: [{ op: "fix_unit", unit: "Grunts", positions }] });
    assert.equal(r.error, undefined, r.error);
    assert.deepEqual(r.warnings, []);
    assert.ok(r.applied.some((x) => x.op === "fix_unit"));
    const far = positions.map((p) => ({ ...p, x: p.x + 10 }));
    assert.match((await call("propose_changes", { game_id: "g1", changes: [{ op: "fix_unit", unit: "Grunts", positions: far }] })).error, /over by/);
  });
});
