import "jsr:@supabase/functions-js/edge-runtime.d.ts";
// Battlefield MCP server: stateless JSON-RPC 2.0 over HTTP POST (protocol 2025-03-26).
// Auth: Supabase user access JWT (forwarded by the battlefield-oauth bridge). RLS scopes all data.
// All game-changing tools stage proposals; the player approves or rejects in the app, or says so in chat and the AI calls commit_move.
import * as E from "../../../js/engine.js";

const URL_BASE = Deno.env.get("SUPABASE_URL")!;
const PUBLIC_KEY = Deno.env.get("SUPABASE_ANON_KEY")!;
const DISPOSITIONS = ["Take and Hold", "Purge the Foe", "Disruption", "Reconnaissance", "Priority Assets"];
const SIDE = { type: "string", enum: ["p1", "p2"] };
const GAME = { type: "string", description: "Game UUID from list_games" };
const KEEP = { type: "boolean", description: "Keep your other pending proposals (default: this one replaces them)" };
const UNIT = { type: "string", description: "Unit id or exact name" };

const INSTRUCTIONS = `${E.APP_NAME}: a tabletop emulator, not a rules engine. Coordinates are inches from the top-left of a 44x60 board.
Efficient opponent loop: (1) get_turn_brief(game_id, side) once per phase; (2) query rules only as needed (get_datasheet, get_stratagems with now=true, search_rules (e.g. {game_id, unit, event:['advance']} or {now:true}), measure, check_visibility, objective_control, get_applicable_scoring);
(3) stage ALL of your changes for the phase in ONE propose_changes call; (4) wait with get_events_since(game_id, since_revision, wait_seconds=25) until the player approves and acts.
Every result carries a short 'readme' with guidance for the current phase and your own notes; keep your plan with agent_notes (scoped notes are repeated when relevant).
The player usually approves or rejects in the app. They may instead say so to you, by voice or chat, while looking at the preview: then resolve that proposal with commit_move(proposal_id, approved, expected_revision). Call it only after the player has explicitly said approve (or yes, do it) or reject (or no) for that proposal in this conversation; never from silence, an assumption, or your own judgement that the move is good. Damage you suffer from the player's attacks is applied by the player in the app; you may propose damage you inflict.`;

const changeSchema = {
  type: "object",
  required: ["op"],
  properties: {
    op: { type: "string", enum: ["move", "location", "deploy", "advance", "charge", "pile_in", "consolidate", "damage", "remove_models", "destroy", "restore", "effect", "score", "phase", "set", "stratagem", "secondary", "remove_slain"] },
    unit: UNIT,
    x: { type: "number" }, y: { type: "number" }, rotation: { type: "number" },
    models: { type: "array", items: { type: "object" }, description: "deploy/move/pile_in/consolidate: per-model offsets [{x,y}] relative to unit centre" },
    action: { type: "string", description: "location: embark|disembark|reserves|drop in|quick arrival|deploy reserves (or the game's own names for them); deploy: deploy|reserves|embark" },
    transport_id: { type: "string" },
    roll: { type: "number", description: "advance: D6 result; charge: 2D6 result" },
    dice: { type: "array", items: { type: "integer" }, description: "charge: the two dice (logged); roll is their sum" },
    target: { ...UNIT, description: "charge: the declared target (default: nearest enemy)" },
    name: { type: "string", description: "stratagem: its name; secondary: the mission card's name (as list_secondary_missions gives it)" },
    mode: { type: "string", enum: ["tactical", "fixed"], description: "secondary: how the card is held (fixed only for cards that allow it)" },
    done: { type: "boolean", description: "secondary: mark an active card achieved (true) or not (false)" },
    discard: { type: "boolean", description: "secondary: discard the card (true; it stays listed and can't be drawn again) or take the discard back (false)" }, cp: { type: "integer", description: "stratagem: CP cost" },
    wounds: { type: "integer", description: "damage: total wounds, or number of failed saves when damage is given" },
    remove_now: { type: "boolean", description: "damage: remove models brought to 0 wounds at once instead of marking them slain" },
    damage: { type: "integer", description: "damage: D characteristic per failed save (no spill-over)" },
    model: { type: "integer" }, count: { type: "integer" }, indexes: { type: "array", items: { type: "integer" } },
    model_ids: { type: "array", items: { type: "integer" }, description: "remove_models: the models' numbers (#n, from get_unit) to remove" },
    label: { type: "string" }, expires: { type: "string", enum: ["manual", "end_of_phase", "end_of_turn", "end_of_round", "start_of_your_command"] }, remove: { type: "boolean" }, mods: { type: "object" },
    side: SIDE, kind: { type: "string", enum: ["primary", "secondary", "cp"] }, delta: { type: "number" }, reason: { type: "string" },
    mission: { type: "string", description: "score: mission card name to mark a condition on the round score sheet" }, index: { type: "integer", description: "score: condition index on that card" }, vp: { type: "number", description: "score: VP per count for that condition" }, n: { type: "integer", description: "score: count (1 for yes/no conditions, 0 clears)" },
    to: { type: "string", description: "phase: 'next' or a phase name" }, round: { type: "integer" }, active: SIDE,
    fields: { type: "object", description: "set: {wounds, oc, keywords, datasheet, loadout, move}" },
    disembark: { type: "number", description: "disembark: max distance from transport (default 3)" }, enemy: { type: "number", description: "ingress (drop in/quick arrival/deploy reserves): must be MORE than this from enemies (default 8)" }, edge: { type: "number" }, engage: { type: "number", description: "disembark: must not be within this of enemies (engagement range, default 2)" },
  },
};

const tools: any[] = [
  { name: "list_games", description: "List your battlefield games", inputSchema: { type: "object", properties: {}, additionalProperties: false } },
  { name: "get_turn_brief", description: "ONE compact call per phase: turn, score, CP, both armies (positions, models, wounds, effects), objective control, nearest enemies, deployment/reserve status and phase prompts. Use instead of get_battlefield.", inputSchema: { type: "object", properties: { game_id: GAME, side: { ...SIDE, description: "Your side (perspective for threats)" } }, required: ["game_id"] } },
  { name: "get_events_since", description: "What changed since a revision (moves, casualties, phase, score, chat, proposal results). wait_seconds (max 25) long-polls until something changes, so you don't need to be told the player acted.", inputSchema: { type: "object", properties: { game_id: GAME, since_revision: { type: "integer" }, wait_seconds: { type: "integer", minimum: 0, maximum: 25 } }, required: ["game_id", "since_revision"] } },
  { name: "propose_changes", description: "Stage a batch of changes as ONE atomic proposal for player approval; it replaces your earlier pending proposals, so to revise one just propose again. Each change is validated against the state after the previous ones (movement allowance, overlaps, terrain, coherency, placement distances); warnings are returned, hard errors reject the batch. Ops: move, location, deploy, advance(roll), charge(roll, or dice; optional target), pile_in and consolidate (3″ allowance; optional x/y/rotation/models apply the move in the same change), damage, remove_models, destroy, restore, effect, score, phase, set, stratagem (side, name, cp, optional unit: spends the CP and logs it), secondary (side, name, mode tactical|fixed to draw/choose a card; done true|false; discard true|false; remove to put a card back that was picked by mistake), remove_slain (unit, or side: removes models your damage marked slain; do it at the end of the attacking unit's activation unless they fight on death). damage marks models brought to 0 wounds as slain rather than removing them (remove_now: true removes at once).", inputSchema: { type: "object", properties: { game_id: GAME, keep_pending: KEEP, changes: { type: "array", minItems: 1, maxItems: 40, items: changeSchema }, note: { type: "string" }, allow_overrun: { type: "boolean", description: "Allow moves beyond allowance (warn instead of reject)" } }, required: ["game_id", "changes"] } },
  { name: "measure", description: "Edge-to-edge distance between two units, and per-model counts within an optional range", inputSchema: { type: "object", properties: { game_id: GAME, from: UNIT, to: UNIT, range: { type: "number" } }, required: ["game_id", "from", "to"] } },
  { name: "check_visibility", description: "2D line-of-sight aid: which attacker models can see target models (ruin footprints and solid terrain block), cover, distance. Optionally restrict to weapon range.", inputSchema: { type: "object", properties: { game_id: GAME, attacker: UNIT, target: UNIT, range: { type: "number" } }, required: ["game_id", "attacker", "target"] } },
  { name: "find_targets", description: "For one of your units: every enemy unit with distance, how many of your models can fire at it (per-model line of sight), how many models can fire each EQUIPPED weapon (per imported loadout; in range + visible), and how many shoot into cover. Fast shooting/charge planning.", inputSchema: { type: "object", properties: { game_id: GAME, unit: UNIT, max_distance: { type: "number" } }, required: ["game_id", "unit"] } },
  { name: "objective_control", description: "Objective control (11th): OC of every model whose footprint overlaps the objective terrain area (shaken = 0)", inputSchema: { type: "object", properties: { game_id: GAME }, required: ["game_id"] } },
  { name: "check_coherency", description: "Unit coherency issues (2″ neighbours, 8″ spread), optionally for one side", inputSchema: { type: "object", properties: { game_id: GAME, side: SIDE }, required: ["game_id"] } },
  { name: "get_datasheet", description: "Compact datasheet (profiles, weapons, ability names+summaries, keywords). Look up by name or by a unit in a game.", inputSchema: { type: "object", properties: { name: { type: "string" }, game_id: GAME, unit: UNIT, faction: { type: "string" } } } },
  { name: "search_datasheets", description: "Find datasheets by partial name or keyword", inputSchema: { type: "object", properties: { query: { type: "string" }, faction: { type: "string" } }, required: ["query"] } },
  { name: "search_rules", description: "Find rules that apply to a unit or side, filtered by tags. Sources: the unit's (and attached units') abilities, weapon abilities from its weapons, army rules, the detachment rule (from game setup or 'detachment') and stratagems. Tags: event (" + Object.keys(E.RULE_VOCAB.events).join("|") + "), condition (" + Object.keys(E.RULE_VOCAB.conditions).join("|") + "), affects (" + Object.keys(E.RULE_VOCAB.affects).join("|") + "), plus any tags the game's content defines; a tag can also be given by the game's own name for it (results show that name); phase, turn (yours|opponents from that unit's side). now=true uses the current phase/turn. query matches words in name/text. Returns one line per rule with its full summary and tags.", inputSchema: { type: "object", properties: { game_id: GAME, unit: UNIT, side: SIDE, detachment: { type: "string" }, event: { type: "array", items: { type: "string" } }, condition: { type: "array", items: { type: "string" } }, affects: { type: "array", items: { type: "string" } }, phase: { type: "string", enum: ["command", "movement", "shooting", "charge", "fight"] }, turn: { type: "string", enum: ["yours", "opponents"] }, now: { type: "boolean" }, query: { type: "string" }, kinds: { type: "array", items: { type: "string", enum: ["ability", "datasheet", "core", "weapon", "army", "detachment", "stratagem", "damaged", "transport", "leader", "wargear"] } }, limit: { type: "integer", minimum: 1, maximum: 80 } } } },
  { name: "get_roster", description: "The army list imported for a side: the official app export text verbatim (raw) plus the parsed units (points, models, wargear counts, enhancement, warlord, attached groups) and the game unit each is linked to. Per-model loadouts are on the game units (get_unit shows them grouped). raw=false omits the text.", inputSchema: { type: "object", properties: { game_id: GAME, side: SIDE, raw: { type: "boolean" } }, required: ["game_id", "side"] } },
  { name: "agent_notes", description: "Your own persistent notes for a game (plan, strategy, reminders). Matching notes are repeated in the `readme` of every relevant tool result, so you keep your plan in view. action: list (default) | add | update | remove | clear. Scope a note with phases (command|movement|shooting|charge|fight|deployment), tools (tool names or groups: move, shoot, plan, rules), units (names) and turns (yours|opponents); an empty scope means always. Notes don't change the game and need no approval.", inputSchema: { type: "object", properties: { game_id: GAME, action: { type: "string", enum: ["list", "add", "update", "remove", "clear"] }, id: { type: "string" }, side: SIDE, text: { type: "string" }, phases: { type: "array", items: { type: "string" } }, tools: { type: "array", items: { type: "string" } }, units: { type: "array", items: { type: "string" } }, turns: { type: "array", items: { type: "string", enum: ["yours", "opponents"] } } }, required: ["game_id"] } },
  { name: "get_stratagems", description: "Stratagems usable by a unit or side, filtered. Defaults to the side's detachment from game setup (each player's detachment) plus Core; detachment='all' lists every detachment. Filters: phase (command|movement|shooting|charge|fight), turn (yours|opponents — 'either' strats always included), now=true (current phase and turn for that side), tags (offensive|defensive|utility, any-of), query (words matched in name/when/target/effect, e.g. 'AP', 'mortal', 'reserves'). One line each: name, CP, detachment, phases, turn, tags, WHEN, TARGET, effect.", inputSchema: { type: "object", properties: { game_id: GAME, unit: UNIT, side: SIDE, faction: { type: "string", description: "the content's faction key, e.g. from get_datasheet" }, detachment: { type: "string" }, phase: { type: "string", enum: ["command", "movement", "shooting", "charge", "fight"] }, turn: { type: "string", enum: ["yours", "opponents"] }, now: { type: "boolean" }, tags: { type: "array", items: { type: "string", enum: ["offensive", "defensive", "utility"] } }, query: { type: "string" }, limit: { type: "integer", minimum: 1, maximum: 100 } } } },
  { name: "send_message", description: "Post a chat message to the game table (shown to the player)", inputSchema: { type: "object", properties: { game_id: GAME, text: { type: "string" }, side: SIDE }, required: ["game_id", "text"] } },
  { name: "get_battlefield", description: "Full saved game state (large). Prefer get_turn_brief. include_map adds terrain/objective geometry.", inputSchema: { type: "object", properties: { game_id: GAME, include_map: { type: "boolean" } }, required: ["game_id"] } },
  { name: "get_unit", description: "Full record for one unit", inputSchema: { type: "object", properties: { game_id: GAME, unit: UNIT }, required: ["game_id", "unit"] } },
  { name: "propose_move", description: "Stage one unit move (prefer propose_changes for several).", inputSchema: { type: "object", properties: { game_id: GAME, keep_pending: KEEP, unit: UNIT, x: { type: "number" }, y: { type: "number" }, rotation: { type: "number" }, note: { type: "string" } }, required: ["game_id", "unit", "x", "y"] } },
  { name: "propose_location", description: "Stage embark, disembark, reserves, drop in, quick arrival or deploy reserves.", inputSchema: { type: "object", properties: { game_id: GAME, keep_pending: KEEP, unit: UNIT, action: { type: "string", enum: ["embark", "disembark", "reserves", "drop in", "quick arrival", "deploy reserves"] }, transport_id: { type: "string" }, x: { type: "number" }, y: { type: "number" }, disembark: { type: "number" }, enemy: { type: "number" }, edge: { type: "number" } }, required: ["game_id", "unit", "action"] } },
  { name: "propose_deployment", description: "Stage initial deployment (deploy/reserves/embark) for an undeployed unit.", inputSchema: { type: "object", properties: { game_id: GAME, keep_pending: KEEP, unit: UNIT, action: { type: "string", enum: ["deploy", "reserves", "embark"] }, x: { type: "number" }, y: { type: "number" }, rotation: { type: "number" }, models: { type: "array", items: { type: "object" } }, transport_id: { type: "string" } }, required: ["game_id", "unit", "action"] } },
  { name: "withdraw_proposal", description: "Take back your pending proposal(s) so the player no longer sees them: one by proposal_id, or all of yours in the game. A new proposal already replaces your earlier pending ones (unless keep_pending), so use this only to cancel without proposing again.", inputSchema: { type: "object", properties: { game_id: GAME, proposal_id: { type: "string" } }, required: ["game_id"] } },
  { name: "commit_move", description: "Resolve your pending proposal the way the player said in this conversation: approved=true commits it to the game, approved=false rejects it. Call it ONLY after the player explicitly says approve or reject for this proposal; never from silence or your own judgement. expected_revision is the game revision you last saw (based_on_revision from the proposal, or revision from get_events_since / get_turn_brief): if the game has moved on, or an approval is for a proposal made before the latest revision, nothing changes and the error says what to do. Resolving a proposal again the same way returns the earlier outcome (already_resolved); the other way is refused.", inputSchema: { type: "object", properties: { proposal_id: { type: "string" }, approved: { type: "boolean", description: "true: the player said approve; false: the player said reject" }, expected_revision: { type: "integer", description: "The game revision you believe is current" } }, required: ["proposal_id", "approved", "expected_revision"] } },
  { name: "create_game", description: "Create a new game on a verified map with undeployed units", inputSchema: { type: "object", properties: { name: { type: "string" }, map_id: { type: "string" }, units: { type: "array", items: { type: "object", required: ["id", "name", "side", "move", "models"] } }, setup: { type: "object" } }, required: ["name", "map_id", "units", "setup"] } },
  { name: "list_maps", description: "List verified battlefield layouts", inputSchema: { type: "object", properties: {} } },
  { name: "get_map", description: "Map geometry: terrain, objectives, deployment zones (inches from top-left)", inputSchema: { type: "object", properties: { map_id: { type: "string" } }, required: ["map_id"] } },
  { name: "get_mission_reference", description: "Edition 11 primary mission matrix and secondary index; optional dispositions filter", inputSchema: { type: "object", properties: { disposition: { type: "string", enum: DISPOSITIONS }, opponent_disposition: { type: "string", enum: DISPOSITIONS } } } },
  { name: "get_mission_matchup", description: "Both players' primary mission names from dispositions", inputSchema: { type: "object", properties: { disposition: { type: "string", enum: DISPOSITIONS }, opponent_disposition: { type: "string", enum: DISPOSITIONS } }, required: ["disposition", "opponent_disposition"] } },
  { name: "get_mission_rules", description: "Scoring and source for a named mission", inputSchema: { type: "object", properties: { name: { type: "string" }, type: { type: "string", enum: ["primary", "secondary"] } }, required: ["name", "type"] } },
  { name: "list_secondary_missions", description: "Secondary names and scoring availability", inputSchema: { type: "object", properties: { mode: { type: "string", enum: ["fixed", "tactical"] } } } },
  { name: "get_applicable_scoring", description: "Scoring conditions relevant now. With game_id, dispositions/round/turn/phase/secondaries are read from the game.", inputSchema: { type: "object", properties: { game_id: GAME, side: SIDE, disposition: { type: "string", enum: DISPOSITIONS }, opponent_disposition: { type: "string", enum: DISPOSITIONS }, active_secondaries: { type: "array", items: { type: "object", properties: { name: { type: "string" }, mode: { type: "string", enum: ["fixed", "tactical"] } } } }, battle_round: { type: "integer" }, active_turn: { type: "string", enum: ["self", "opponent"] }, phase: { type: "string" }, scope: { type: "string", enum: ["current_phase", "remaining_turn", "current_turn", "all_phases"] } } } },
];

const headers = { "Content-Type": "application/json", "MCP-Protocol-Version": "2025-03-26", "Access-Control-Allow-Origin": "*", "Access-Control-Allow-Headers": "authorization,content-type,mcp-protocol-version,accept", "Access-Control-Allow-Methods": "POST,GET,OPTIONS" };
const j = (v: unknown, status = 200) => new Response(JSON.stringify(v), { status, headers });
const result = (v: unknown) => ({ content: [{ type: "text", text: JSON.stringify(v) }] });
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

Deno.serve(async (req) => {
  if (req.method === "OPTIONS") return j({});
  if (req.method === "GET") return j({ name: "grim-dark-battles-mcp", status: "ready", version: "0.2.0" });
  if (req.method !== "POST") return j({ error: "Method not allowed" }, 405);
  const auth = req.headers.get("authorization") || "";
  if (!auth.startsWith("Bearer ")) return j({ error: "Bearer user access token required" }, 401);
  const api = async (path: string, init: RequestInit = {}) => {
    const r = await fetch(URL_BASE + "/rest/v1/" + path, { ...init, headers: { apikey: PUBLIC_KEY, authorization: auth, "content-type": "application/json", prefer: "return=representation", ...(init.headers || {}) } });
    const raw = await r.text();
    let data; try { data = JSON.parse(raw); } catch { data = raw; }
    if (!r.ok) throw Error("Database " + r.status + ": " + (typeof data === "object" ? data.message || JSON.stringify(data) : data));
    return data;
  };
  const msg = await req.json().catch(() => null);
  if (!msg || msg.jsonrpc !== "2.0") return j({ jsonrpc: "2.0", id: msg?.id ?? null, error: { code: -32600, message: "Invalid JSON-RPC" } }, 400);
  // Tool results built with result() get a `readme` (guidance + the agent's matching notes) added in finish().
  const reply = (r: any) => (r && r.__payload !== undefined ? finish(r.__payload) : j({ jsonrpc: "2.0", id: msg.id, result: r }));
  const err = (e: unknown) => j({ jsonrpc: "2.0", id: msg.id, error: { code: -32000, message: String(e instanceof Error ? e.message : e) } });
  if (msg.method?.startsWith("notifications/")) return new Response(null, { status: 202 });
  if (msg.method === "initialize") return reply({ protocolVersion: "2025-03-26", capabilities: { tools: { listChanged: false } }, serverInfo: { name: "grim-dark-battles", version: "0.2.0" }, instructions: INSTRUCTIONS });
  if (msg.method === "ping") return reply({});
  if (msg.method === "tools/list") return reply({ tools });
  if (msg.method !== "tools/call") return err("Unsupported method");
  const name = msg.params?.name, a = msg.params?.arguments || {};
  const result = (v: unknown) => ({ __payload: v });
  let ctxGame: any = null;

  /* ---------- helpers ---------- */
  const mapCache = new Map<string, any>();
  const getMap = async (mapId: string) => {
    if (!mapId) return null;
    if (mapCache.has(mapId)) return mapCache.get(mapId);
    const key = encodeURIComponent(mapId);
    const maps = await api("battlefield_maps?id=eq." + key + "&select=*");
    if (maps.length !== 1) throw Error("Map not found");
    const features = await api("battlefield_map_features?map_id=eq." + key + "&select=feature_id,feature_type,geometry&limit=2000");
    const m = { map: maps[0], features };
    mapCache.set(mapId, m);
    return m;
  };
  const loadGame = async (id: string) => {
    if (!id) throw Error("game_id required");
    const rows = await api("tabletop_games?id=eq." + encodeURIComponent(id) + "&select=id,name,revision,state,board_width,board_height");
    if (rows.length !== 1) throw Error("Game not found or access denied");
    const g = rows[0];
    g.state.board ??= { width: Number(g.board_width), height: Number(g.board_height) };
    E.checkState(g.state);
    E.upgradeState(g.state);
    ctxGame = g;
    // Fill W/OC/keywords and footprints from datasheets so damage, objective control and distances are right even
    // before the app has done it. Footprints follow the datasheet every time, so a corrected size reaches saved games
    // (a size the player set on the unit is kept).
    if (g.state.units.length) {
      const sheets = await allSheets();
      E.useDatasheets(sheets); // models' stats are looked up in these (E.modelView, E.maxWounds)
      for (const u of g.state.units) E.applyDatasheet(u, E.matchDatasheet(u, sheets));
      for (const u of g.state.units) if (E.isOnTable(u) && u.models?.length === 1) E.recentreUnit(u); // a lone model is the unit: report its position
    }
    return g;
  };
  const loadNotes = async (gid: string) => api("tabletop_agent_notes?game_id=eq." + encodeURIComponent(gid) + "&select=id,side,text,phases,tools,units,turns,updated_at&order=created_at.asc").catch(() => []);
  const finish = async (v: any) => {
    let readme: string[] = [];
    try {
      const gid = a.game_id || v?.game_id;
      let state = ctxGame?.state || null;
      // Deployment guidance needs the units (who has placed what), not just the turn and setup.
      if (!state && gid) { const rows = await api("tabletop_games?id=eq." + encodeURIComponent(gid) + "&select=state"); if (rows[0]?.state) state = E.upgradeState(rows[0].state); }
      const notes = gid ? (name === "agent_notes" ? v.notes || [] : await loadNotes(gid)) : [];
      const find = (ref: any) => (ctxGame && ref != null ? ctxGame.state.units.find((u: any) => String(u.id) === String(ref) || u.name === ref) : null);
      const refs = [a.unit, a.attacker, a.target, a.unit_id, ...(Array.isArray(a.changes) ? a.changes.map((c: any) => c.unit) : [])].filter((x) => x != null);
      const touched = refs.map(find).filter(Boolean);
      const side = a.side || (a.attacker != null ? find(a.attacker)?.side : null) || touched[0]?.side || notes.find((n: any) => n.side)?.side || null;
      readme = E.buildReadme({ tool: name, state, side, notes, units: [...touched.map((u: any) => u.name), ...refs.filter((r) => typeof r === "string")] });
    } catch { /* guidance is best-effort */ }
    const body = Array.isArray(v) ? { items: v, readme } : v && typeof v === "object" ? { ...v, readme } : { value: v, readme };
    return j({ jsonrpc: "2.0", id: msg.id, result: { content: [{ type: "text", text: JSON.stringify(body) }] } });
  };
  let sheetRows: any[] | null = null;
  const allSheets = async () => sheetRows ??= await api("datasheets?edition=eq.11&select=faction,slug,name,base,profiles,ranged,melee,keywords,faction_keywords&limit=1000").catch(() => []);
  // Content documents (army/detachment rules and the core glossary; unit abilities), read from the database. A missing
  // row or a failed read gives an empty document, so tools still answer without those rules.
  const EMPTY_DOC: Record<string, any> = { rules: { factions: {}, detachments: {}, core: [] }, abilities: { units: {} } };
  const docs = new Map<string, any>();
  const contentDoc = async (key: "rules" | "abilities") => {
    if (!docs.has(key)) docs.set(key, await api("content_documents?key=eq." + key + "&select=body&limit=1").then((r: any[]) => r?.[0]?.body).catch(() => null) || EMPTY_DOC[key]);
    return docs.get(key);
  };
  let stratRows: any[] | null = null;
  const allStrats = async () => stratRows ??= await api("stratagems?edition=eq.11&select=faction,detachment,name,cp,phases,turn,target_any,target_none,tags,when_text,target_text,summary&limit=2000").catch(() => []);
  const unitOf = (state: any, ref: any) => { const u = E.findUnit(state, ref); if (!u) throw Error("Unit not found: " + ref); return u; };
  const sheetCache = new Map<string, any>();
  const datasheetFor = async (u: any) => {
    const key = u.datasheet || String(u.name || "").replace(/\s*(\d+|×\s*\d+|x\s*\d+|—.*)$/i, "").trim();
    if (sheetCache.has(key)) return sheetCache.get(key);
    let rows = await api("datasheets?edition=eq.11&slug=eq." + encodeURIComponent(key) + "&limit=1").catch(() => []);
    if (!rows.length) rows = await api("datasheets?edition=eq.11&name=ilike." + encodeURIComponent(key) + "&limit=1").catch(() => []);
    if (!rows.length) rows = await api("datasheets?edition=eq.11&name=ilike." + encodeURIComponent("*" + key.split(" ").slice(0, 2).join(" ") + "*") + "&limit=1").catch(() => []);
    const ds = rows[0] || null;
    sheetCache.set(key, ds);
    return ds;
  };
  const compactSheet = (d: any) => d && ({
    name: d.name, faction: d.faction, base: d.base, source: d.source_url,
    profiles: d.profiles, ranged: d.ranged, melee: d.melee,
    abilities: (d.abilities || []).map((x: any) => x.summary ? x.name + ": " + x.summary : x.name),
    keywords: d.keywords, leader_of: d.leader_of?.length ? d.leader_of : undefined, points: d.points,
  });
  const parseRange = (r: any) => { const n = parseFloat(String(r ?? "").replace(/[^0-9.]/g, "")); return Number.isFinite(n) ? n : null; };
  const terrainFor = async (state: any) => { const m = state.map_id ? await getMap(state.map_id) : null; return { m, ctx: E.terrainContext(m?.features || [], state.obstacles) }; };
  // Take back the AI's pending proposals in a game (all of them, or one), so the player only sees what still stands.
  const withdraw = async (gameId: string, id?: string) =>
    api("tabletop_proposals?game_id=eq." + encodeURIComponent(gameId) + "&status=eq.pending" + (id ? "&id=eq." + encodeURIComponent(id) : "") + "&select=id", { method: "PATCH", body: JSON.stringify({ status: "withdrawn" }) }).catch(() => []);
  const propose = async (game: any, next: any, note: string) => {
    // A new proposal revises the AI's earlier ones: they are withdrawn unless the AI asked to keep them.
    if (!a.keep_pending) await withdraw(game.id);
    // Log the AI's moves and placements, mark every entry it added as the AI's, and keep its note with them.
    E.recordSave(game.state, next, { by: "ai", note: String(note || "AI proposal").split(" · ⚠")[0] });
    const p = await api("tabletop_proposals", { method: "POST", body: JSON.stringify({ game_id: game.id, based_on_revision: game.revision, proposed_state: next, note: String(note || "AI proposal").slice(0, 500) }) });
    return p[0];
  };

  let secondaryCards: any[] | null = null;
  const secondaryCatalog = async () => (secondaryCards ??= await api("mission_secondary_catalog?edition=eq.11&select=mission_name,fixed_available"));
  /** Apply a list of changes to state (mutates). Returns {warnings, applied}. Throws on hard errors. */
  const applyChanges = async (state: any, changes: any[], opts: any = {}) => {
    const warnings: string[] = [], applied: any[] = [];
    const { m, ctx } = await terrainFor(state);
    const touched = new Set<string>();
    /** Move a deployed unit to x/y (and optional per-model offsets), counting it against its current allowance. */
    const relocate = (u: any, c: any, op: string, fail: (t: string) => never) => {
      if (u.locationState !== "deployed") fail("unit is off-board; use location");
      if (!Number.isFinite(c.x) || !Number.isFinite(c.y)) fail("x and y required");
      if (!u.origin || u.origin.models?.length !== u.models.length) E.resetOrigin(u);
      const angle = c.rotation ?? u.angle ?? 0;
      for (const t of E.terrainMoveIssues(ctx, u, c.x, c.y, angle)) warnings.push(u.name + ": " + t);
      u.x = c.x; u.y = c.y; u.angle = angle;
      if (Array.isArray(c.models)) { if (c.models.length !== u.models.length) fail("models length mismatch"); u.models.forEach((mm: any, k: number) => { if (Number.isFinite(c.models[k].x)) mm.x = c.models[k].x; if (Number.isFinite(c.models[k].y)) mm.y = c.models[k].y; }); }
      // During deployment a unit is repositioned, not moved: no movement budget, but it must still be a legal set-up.
      const deploying = op === "move" && E.deploymentStatus(state).active;
      const used = deploying ? 0 : E.measureOrigin(u), allow = E.allowance(u);
      if (deploying) {
        const role = E.sideRole(state.setup, u.side), zone = m && role ? E.deploymentZone(m.features, role) : null;
        for (const t of E.deploymentIssues(state, u, zone, { coherent: false })) warnings.push(u.name + ": " + t);
        E.resetOrigin(u);
      } else if (allow != null && used > allow + 1e-6) { /* no allowance (Move "-", e.g. AIRCRAFT): no check */ const t = u.name + " moves " + used.toFixed(2) + "″ > allowance " + allow.toFixed(2) + "″"; if (opts.allow_overrun) warnings.push(t); else fail(t); }
      if (u.vehicle) u.trail = [[u.origin.x, u.origin.y], [u.x, u.y]];
      const W = Number(state.board.width), H = Number(state.board.height);
      if (E.modelPolygons(u).flat().some(([x, y]: number[]) => x < 0 || x > W || y < 0 || y > H)) fail("model off the battlefield");
      for (const v of state.units) if (v.id !== u.id && E.isOnTable(v)) for (const pa of E.modelPolygons(u)) for (const pb of E.modelPolygons(v)) if (E.polyDistance(pa, pb) < E.EPS) { warnings.push(u.name + " overlaps " + v.name); break; }
      for (const v of state.units) if (v.side !== u.side && E.isOnTable(v) && E.unitDistance(u, v) < E.ENGAGEMENT_RANGE && state.turn.phase === "movement") warnings.push(u.name + " ends within " + E.ENGAGEMENT_RANGE + "″ of " + v.name + " (engagement range)");
      touched.add(E.rootOf(state, u));
      applied.push({ op, unit: u.name, moved: E.round2(used), allowance: allow == null ? "no limit" : E.round2(allow) });
    };
    for (const [i, c] of changes.entries()) {
      const where = "#" + (i + 1) + " " + c.op + (c.unit != null ? " " + c.unit : "");
      const fail = (t: string) => { throw Error(where + ": " + t); };
      const u = c.unit != null ? unitOf(state, c.unit) : null;
      switch (c.op) {
        case "move": if (!u) fail("unit required"); relocate(u, c, "move", fail); break;
        case "pile_in": case "consolidate": {
          if (!u) fail("unit required");
          if (u.locationState !== "deployed") fail("unit is off-board");
          E.startPileIn(state, u, c.op);
          if (c.x != null || c.y != null || c.rotation != null || Array.isArray(c.models)) relocate(u, { ...c, x: c.x ?? u.x, y: c.y ?? u.y }, c.op, fail);
          else applied.push({ op: c.op, unit: u.name, allowance: E.allowance(u) });
          break;
        }
        case "advance": if (!u) fail("unit required"); if (!(c.roll >= 1 && c.roll <= 6)) fail("roll 1-6 required"); E.rollAdvance(state, u, c.roll); applied.push({ op: "advance", unit: u.name, allowance: E.allowance(u) }); break;
        case "charge": {
          if (!u) fail("unit required");
          const dice = Array.isArray(c.dice) && c.dice.length === 2 ? c.dice.map(Number) : null, roll = dice ? dice[0] + dice[1] : Number(c.roll);
          if (!(roll >= 2 && roll <= 12) || (dice && dice.some((d: number) => !(d >= 1 && d <= 6)))) fail("roll 2-12 (or dice: two D6) required");
          if (c.target != null && !E.findUnit(state, c.target)) fail("charge target not found: " + c.target);
          const e = E.rollCharge(state, u, dice || [roll], { target: c.target });
          applied.push({ op: "charge", unit: u.name, allowance: E.allowance(u), target: e.target, distance: e.distance, reachable: e.reachable });
          break;
        }
        case "location":
        case "deploy": {
          if (!u) fail("unit required");
          const action = E.canonicalArrival(c.action); // the content's name for an arrival works too
          const st = u.locationState;
          // While setting up, a unit in reserves or already on the table can be placed (again) too.
          const settingUp = E.deploymentStatus(state).active;
          if (c.op === "deploy" && st !== "undeployed" && !(settingUp && ["reserves", "deployed"].includes(st))) fail("unit is not undeployed");
          if (action === "embark") {
            const v = unitOf(state, c.transport_id);
            if (u.vehicle || v.id === u.id || v.side !== u.side || !(v.transport || E.unitKeywords(v).includes("TRANSPORT"))) fail("invalid transport");
            // During deployment, passengers are declared before anything is placed: the unit may be still to place or in
            // reserves, and the transport still to place, in reserves or on the table. Attached leaders ride along.
            const deploying = E.deploymentStatus(state).active;
            if (deploying) {
              if (!["undeployed", "reserves", "deployed"].includes(st)) fail("unit must be on the table, still to place or in reserves");
              if (!["undeployed", "reserves", "deployed"].includes(v.locationState)) fail("transport must be on the table, still to place or in reserves");
            } else if (c.op === "location" && (st !== "deployed" || v.locationState !== "deployed")) fail("unit and transport must be on the table");
            for (const w of state.units.filter((w: any) => w.id === u.id || (w.attachedTo === u.id && w.side === u.side && w.locationState === st))) { w.locationState = "embarked"; w.transportId = v.id; }
          } else if (action === "reserves") {
            if (!["deployed", "undeployed"].includes(st)) fail("unit must be on the table or undeployed");
            for (const w of [u, ...E.attachedUnits(state, u, st)]) { w.locationState = "reserves"; delete w.transportId; } // attached leaders go too
          }
          else if (["deploy", "disembark", "drop in", "quick arrival", "deploy reserves"].includes(action)) {
            const need = action === "deploy" ? "undeployed" : action === "disembark" ? "embarked" : "reserves";
            if (st !== need && !(action === "deploy" && settingUp && ["reserves", "deployed"].includes(st))) fail("unit must be " + need);
            if (!Number.isFinite(c.x) || !Number.isFinite(c.y)) fail("x and y required");
            if (Array.isArray(c.models)) { if (c.models.length !== u.models.length) fail("models length mismatch"); u.models = u.models.map((mm: any, k: number) => ({ ...mm, x: c.models[k].x, y: c.models[k].y })); }
            const p = { x: c.x, y: c.y, angle: c.rotation ?? u.angle ?? 0 };
            // Attached leaders and support characters arrive with their unit, side by side to its left.
            const riders = E.attachedPositions(state, { ...u, models: u.models }, p, st);
            for (const [w, q] of [[u, p], ...riders.map((r: any) => [r.unit, r])] as any[]) {
              if (action === "deploy") {
                const role = E.sideRole(state.setup, w.side), zone = m && role ? E.deploymentZone(m.features, role) : null;
                const ww = E.whollyWithin(w, zone, q.x, q.y, q.angle);
                if (ww === false) warnings.push(w.name + " is not wholly within the " + role + " deployment zone");
                if (ww === null && w === u) warnings.push("Deployment zone unavailable; verify manually");
                const e = E.placementError(state, w, q, { action: "deploy", enemy: -1 });
                if (e) warnings.push(w.name + ": " + e);
              } else {
                const e = E.placementError(state, w, q, { action, disembark: c.disembark ?? 3, enemy: c.enemy ?? 8, edge: c.edge ?? 6, engage: c.engage ?? E.ENGAGEMENT_RANGE });
                if (e) warnings.push(w.name + ": " + e);
              }
              for (const t of E.terrainMoveIssues(ctx, { ...w, keywords: ["INFANTRY"] }, q.x, q.y, q.angle)) if (t.includes("end")) warnings.push(w.name + ": " + t);
              w.x = q.x; w.y = q.y; w.angle = q.angle; w.locationState = "deployed"; w.arrivalMethod = action; delete w.transportId; delete w.needsEmergencyDisembark;
              if (w !== u) { E.resetOrigin(w); applied.push({ op: c.op, unit: w.name, action, status: "deployed", attachedTo: u.name, x: E.round2(q.x), y: E.round2(q.y) }); }
            }
          } else fail("unknown action " + action);
          E.resetOrigin(u);
          applied.push({ op: c.op, unit: u.name, action, status: u.locationState });
          break;
        }
        // Attacks resolve together: models brought to 0 wounds are marked slain and stay until removed (remove_slain,
        // or the player removes them; changing phase removes any left). remove_now: true removes them at once.
        case "damage": { if (!u) fail("unit required"); const r = E.applyWounds(state, u, c.wounds, { damage: c.damage, model: c.model, defer: !c.remove_now }); applied.push({ op: "damage", unit: u.name, ...r }); break; }
        case "remove_slain": {
          const list = u ? [u] : state.units.filter((v: any) => v.models?.some((m: any) => m.slain) && (!c.side || v.side === c.side));
          for (const v of list) applied.push({ op: "remove_slain", unit: v.name, removed: E.removeSlain(state, v).length, destroyed: v.locationState === "destroyed" });
          break;
        }
        case "remove_models": { if (!u) fail("unit required"); const out = Array.isArray(c.model_ids) ? E.removeModelsById(state, u, c.model_ids) : Array.isArray(c.indexes) ? E.removeModels(state, u, c.indexes) : E.removeModelCount(state, u, c.count ?? 1); applied.push({ op: "remove_models", unit: u.name, removed: out.length, remaining: u.models.length }); break; }
        case "destroy": if (!u) fail("unit required"); E.destroyUnit(state, u, { by: c.reason }); applied.push({ op: "destroy", unit: u.name }); break;
        case "restore": if (!u) fail("unit required"); E.restoreUnit(state, u); applied.push({ op: "restore", unit: u.name }); break;
        case "effect": if (!u) fail("unit required"); if (!c.label) fail("label required"); if (c.remove) E.removeEffect(state, u, c.label); else E.addEffect(state, u, { label: c.label, expires: c.expires, mods: c.mods, note: c.reason }); applied.push({ op: "effect", unit: u.name, label: c.label, removed: !!c.remove }); break;
        case "score": {
          if (c.mission) {
            const sc = E.setCondition(state, c.side, c.round || state.turn.round, { kind: c.kind === "secondary" ? "secondary" : "primary", mission: c.mission, index: c.index ?? 0, vp: c.vp, n: c.n ?? 1, label: c.reason });
            applied.push({ op: "score", side: c.side, mission: c.mission, primary: sc.primary, secondary: sc.secondary, total: E.vpTotal(sc) });
          } else applied.push({ op: "score", ...E.addVP(state, c.side, c.kind || "primary", c.delta, c.reason) });
          break;
        }
        case "phase": { if (c.to === "next" || (!c.to && !c.phase && c.round == null)) { const r = E.advancePhase(state); applied.push({ op: "phase", to: r.to, prompts: r.prompts }); } else { E.setPhase(state, { round: c.round, active: c.active, phase: c.to || c.phase }); applied.push({ op: "phase", to: { ...state.turn } }); } break; }
        case "stratagem": {
          if (!c.side || !c.name || !(Number(c.cp) >= 0)) fail("side, name and cp required");
          const e = E.useStratagem(state, c.side, { name: String(c.name), cp: Number(c.cp) }, u || undefined);
          applied.push({ op: "stratagem", side: c.side, name: e.name, unit: e.unitName, cp: e.cpTo });
          break;
        }
        case "secondary": {
          // Draw or choose a card, mark it done, or discard it (remove). Names and fixed use come from the mission catalog.
          if (!c.side) fail("side required");
          const cat = await secondaryCatalog();
          const card = cat.find((x: any) => String(x.mission_name).toLowerCase() === String(c.name || "").trim().toLowerCase());
          if (!card) fail("unknown secondary mission: " + c.name + " (see list_secondary_missions)");
          if (!c.remove && c.mode === "fixed" && !card.fixed_available) fail(card.mission_name + " can't be held as a fixed mission");
          const e = E.setSecondary(state, c.side, { name: card.mission_name, mode: c.mode, done: c.done, discard: c.discard, remove: c.remove });
          applied.push({ op: "secondary", side: c.side, name: card.mission_name, action: e?.action || "unchanged", active: state.score[c.side].secondaries.map((x: any) => x.name + (x.done ? " ✓" : "")) });
          break;
        }
        case "set": {
          if (!u) fail("unit required");
          const f = c.fields || {};
          for (const k of ["wounds", "oc", "move", "datasheet", "keywords", "loadout"]) if (f[k] !== undefined) u[k] = f[k];
          if (f.wounds) { u.override = { ...(u.override || {}), W: Number(f.wounds) }; u.models.forEach((mm: any) => { if (mm.wounds == null || mm.wounds > f.wounds) mm.wounds = Number(f.wounds); }); }
          applied.push({ op: "set", unit: u.name, fields: Object.keys(f) });
          break;
        }
        default: fail("unknown op");
      }
    }
    for (const r of touched) { const u = state.units.find((v: any) => String(v.id) === r); if (u) { const c = E.coherency(state, u); if (!c.ok) warnings.push(u.name + " coherency: " + c.issues.join("; ")); } }
    return { warnings: [...new Set(warnings)], applied };
  };

  const brief = async (game: any, side?: string) => {
    const s = game.state, { m } = await terrainFor(s);
    const objectives = E.objectivesFromFeatures(m?.features || []);
    const oc = objectives.length ? E.objectiveControl(s, objectives) : null;
    const pending = await api("tabletop_proposals?game_id=eq." + game.id + "&status=eq.pending&select=id,note,based_on_revision&order=created_at.asc").catch(() => []);
    const me = side || s.turn.active;
    const army = (sd: string) => s.units.filter((u: any) => u.side === sd && u.locationState !== "destroyed").map((u: any) => E.unitSummary(u));
    return {
      game: game.name, revision: game.revision, map: s.map_id || null, setup: s.setup,
      turn: { ...s.turn, yourTurn: s.turn.active === me }, you: me, armies: Object.fromEntries(E.SIDES.map((x) => [x, E.sideName(s, x)])),
      deployment: (() => { const d = E.deploymentStatus(s); if (!d.active) return undefined; const nm = (id: any) => s.units.find((u: any) => u.id === id)?.name; return { attacker: d.attacker, defender: d.defender, next: d.next, yourTurnToPlace: d.next === me, done: d.done, placements: d.placed, remaining: Object.fromEntries(E.SIDES.map((x) => [x, d.remaining[x].map(nm)])), inReserves: Object.fromEntries(E.SIDES.map((x) => [x, d.reserves[x].map(nm)])) }; })(),
      score: Object.fromEntries(E.SIDES.map((x) => [x, { vp: E.vpTotal(s.score[x]), primary: s.score[x].primary, secondary: s.score[x].secondary, cp: s.score[x].cp, secondaries: s.score[x].secondaries }])),
      prompts: E.phasePrompts(s),
      yours: army(me), enemy: army(E.otherSide(me)),
      destroyed: s.units.filter((u: any) => u.locationState === "destroyed").map((u: any) => u.side + ":" + u.name),
      objectives: oc?.objectives.map((o: any) => ({ id: o.id, kind: o.kind, x: o.x, y: o.y, controller: o.controller, oc: o.oc })),
      threats: E.threatMap(s, me, 2),
      pendingProposals: pending.map((p: any) => ({ id: p.id, note: p.note, stale: Number(p.based_on_revision) !== Number(game.revision) })),
      recent: (s.log || []).slice(-8).map((l: any) => [l.kind, l.name || "", l.label || l.amount || l.delta || ""].filter((x) => x !== "").join(" ")),
    };
  };

  try {
    E.setVocabulary((await contentDoc("rules")).vocabulary); // names and keyword effects come from the content
    if (a.side != null && !E.SIDES.includes(a.side)) throw Error("side must be " + E.SIDES.join(" or ") + ", not " + a.side);
    for (const c of Array.isArray(a.changes) ? a.changes : []) if (c && c.side != null && !E.SIDES.includes(c.side)) throw Error("side must be " + E.SIDES.join(" or ") + ", not " + c.side);
    switch (name) {
      case "list_games": return reply(result(await api("tabletop_games?select=id,name,revision,turn_number,active_side,phase,updated_at&order=updated_at.desc&limit=100")));
      case "get_turn_brief": return reply(result(await brief(await loadGame(a.game_id), a.side)));
      case "get_events_since": {
        const since = Math.floor(Number(a.since_revision) || 0), deadline = Date.now() + Math.min(25, Math.max(0, Number(a.wait_seconds) || 0)) * 1000;
        const gid = encodeURIComponent(String(a.game_id));
        let events: any[] = [], messages: any[] = [], resolved: any[] = [], head: any;
        const since_ts = await api("tabletop_events?game_id=eq." + gid + "&revision=eq." + since + "&select=created_at").then((r: any) => r[0]?.created_at).catch(() => null);
        while (true) {
          head = (await api("tabletop_games?id=eq." + gid + "&select=revision,updated_at"))[0];
          if (!head) throw Error("Game not found or access denied");
          const msgQ = "tabletop_messages?game_id=eq." + gid + "&select=id,author,side,body,created_at&order=id.asc&limit=30" + (since_ts ? "&created_at=gt." + encodeURIComponent(since_ts) : "");
          messages = await api(msgQ).catch(() => []);
          if (Number(head.revision) > since || messages.some((x: any) => x.author !== "ai") || Date.now() >= deadline) break;
          await sleep(2000);
        }
        if (Number(head.revision) > since) {
          const rows = await api("tabletop_events?game_id=eq." + gid + "&revision=gt." + since + "&select=revision,action,created_at,prior_state,next_state&order=revision.asc&limit=20");
          // An undo saves an earlier state again; a redo re-applies one. Say so, so the AI knows a change was taken back.
          const took = (r: any) => r.action === "undo" ? "The player took back the last change (undo); the changes below reverse it." : r.action === "redo" ? "The player re-applied a change they had undone (redo)." : undefined;
          events = rows.map((r: any) => ({ revision: r.revision, action: r.action, at: r.created_at, note: took(r), log: E.revisionEntries(r.prior_state, r.next_state).slice(-20).map((e: any) => E.entryText(e, r.next_state)), changes: E.describeChanges(r.prior_state, r.next_state).slice(0, 40) }));
          resolved = await api("tabletop_proposals?game_id=eq." + gid + "&status=neq.pending&based_on_revision=gte." + since + "&select=id,status,note,resolved_via&order=created_at.desc&limit=10").catch(() => []);
        }
        return reply(result({ revision: Number(head.revision), changed: Number(head.revision) > since, events, proposals: resolved, messages: messages.map((x: any) => ({ from: x.author + (x.side ? ":" + x.side : ""), text: x.body, at: x.created_at })) }));
      }
      case "propose_changes": {
        const game = await loadGame(a.game_id);
        if (!Array.isArray(a.changes) || !a.changes.length) throw Error("changes required");
        const next = structuredClone(game.state);
        const r = await applyChanges(next, a.changes, { allow_overrun: !!a.allow_overrun });
        const note = (a.note ? a.note + " · " : "") + r.applied.map((x: any) => x.op + (x.unit ? " " + x.unit : "")).join(", ") + (r.warnings.length ? " · ⚠ " + r.warnings.join("; ") : "");
        const p = await propose(game, next, note);
        return reply(result({ proposal_id: p.id, status: "pending", based_on_revision: game.revision, applied: r.applied, warnings: r.warnings, next: "The player approves or rejects in the app, or tells you (then commit_move with expected_revision=" + game.revision + "). Otherwise call get_events_since(since_revision=" + game.revision + ", wait_seconds=25)." }));
      }
      case "withdraw_proposal": {
        if (!a.game_id) throw Error("game_id required");
        const rows = await withdraw(String(a.game_id), a.proposal_id ? String(a.proposal_id) : undefined);
        return reply(result({ withdrawn: (rows || []).map((r: any) => r.id) }));
      }
      case "propose_move": case "propose_location": case "propose_deployment": {
        const game = await loadGame(a.game_id);
        const change = name === "propose_move" ? { op: "move", unit: a.unit, x: a.x, y: a.y, rotation: a.rotation } : { op: name === "propose_location" ? "location" : "deploy", ...a };
        const next = structuredClone(game.state);
        const r = await applyChanges(next, [change], { allow_overrun: false });
        if (name === "propose_deployment") {
          const d = E.deploymentStatus(game.state), u = unitOf(game.state, a.unit);
          if (d.active && d.next && u && u.side !== d.next) r.warnings.push("Not " + E.sideName(game.state, u.side) + "'s turn to place: " + E.sideName(game.state, d.next) + " places next");
        }
        const p = await propose(game, next, (a.note || name.replace("propose_", "")) + (r.warnings.length ? " · ⚠ " + r.warnings.join("; ") : ""));
        return reply(result({ proposal_id: p.id, status: "pending", based_on_revision: game.revision, applied: r.applied, warning: r.warnings.join("; ") || undefined }));
      }
      case "measure": {
        const g = await loadGame(a.game_id), f = unitOf(g.state, a.from), t = unitOf(g.state, a.to);
        if (!E.isOnTable(f) || !E.isOnTable(t)) throw Error("Both units must be on the table");
        const r = E.modelsInRange(f, t, a.range);
        return reply(result({ from: f.name, to: t.name, distance: E.round2(E.unitDistance(f, t)), range: a.range ?? null, modelsInRange: r.count, models: r.total <= 12 ? r.models.map((x: any) => x.distance) : undefined }));
      }
      case "check_visibility": {
        const g = await loadGame(a.game_id), { ctx } = await terrainFor(g.state);
        const atk = unitOf(g.state, a.attacker), ds = await datasheetFor(atk);
        const weapons = E.equippedProfiles(ds, atk, "ranged").map((w: any) => ({ name: w.name, range: parseRange(w.range) })).filter((w: any) => w.range);
        const v: any = E.unitVisibility(ctx, atk, unitOf(g.state, a.target), { range: a.range, weapons });
        v.models = v.models.map((m: any) => ({ model: m.model, sees: m.sees, distance: m.distance, cover: m.cover || undefined }));
        return reply(result(v));
      }
      case "find_targets": {
        const g = await loadGame(a.game_id), u = unitOf(g.state, a.unit), { ctx } = await terrainFor(g.state);
        if (!E.isOnTable(u)) throw Error("Unit is not on the table");
        const ds = await datasheetFor(u);
        const weapons = E.equippedProfiles(ds, u, "ranged").map((w: any) => ({ name: w.name, range: parseRange(w.range) })).filter((w: any) => w.range);
        const enemies = g.state.units.filter((v: any) => v.side !== u.side && E.isOnTable(v));
        const out = enemies.map((v: any) => {
          const d = E.unitDistance(u, v);
          if (a.max_distance && d > a.max_distance) return null;
          const vis = E.unitVisibility(ctx, u, v, { weapons, range: weapons.length ? Math.max(...weapons.map((w: any) => w.range)) : undefined });
          if (!vis.visible) return { id: v.id, name: v.name, distance: E.round2(d), notVisible: true, chargeable: d <= 12 || undefined };
          if (!vis.attackersEligible) return { id: v.id, name: v.name, distance: E.round2(d), outOfRange: true, seesModels: vis.targetModelsVisible + "/" + vis.targetModelsTotal, chargeable: d <= 12 || undefined };
          return { id: v.id, name: v.name, distance: E.round2(d), canFire: vis.attackersEligible + "/" + vis.attackersTotal, vsCover: vis.attackersWithCover || undefined, seesModels: vis.targetModelsVisible + "/" + vis.targetModelsTotal,
            weapons: Object.fromEntries(vis.weapons.filter((w: any) => w.models).map((w: any) => [w.name, w.models])), chargeable: d <= 12 || undefined };
        }).filter(Boolean).sort((x: any, y: any) => x.distance - y.distance);
        // The rules that change this unit's ranged attacks now (its own, attached units', army, detachment, stratagems used on it this phase).
        const group = E.attachedGroup(g.state, u), others = group.filter((x: any) => x.id !== u.id);
        const groupSheets = (await Promise.all(others.map(async (x: any) => ({ sheet: await datasheetFor(x), leading: x.attachedTo != null })))).filter((x: any) => x.sheet);
        const faction = ds ? E.stratFaction(ds) : E.sideFaction(g.state, u.side);
        const det = E.playerSetup(g.state, u.side).detachment || null;
        const RULES = await contentDoc("rules");
        const armyRules = [...E.detachmentList(det).map((dn: string) => RULES?.detachments?.[faction]?.[dn]).filter(Boolean), ...(RULES?.factions?.[faction]?.army || [])];
        const conds = E.attackConditions({ weapon: {}, attacker: u, target: {}, attackerSheet: ds, melee: false, attackerRules: armyRules, groupSheets,
          stratagems: E.stratagemsUsedOn(g.state, group.map((x: any) => x.id), await allStrats()), turn: g.state.turn?.started ? g.state.turn : null });
        const attack_rules = conds.map((c: any) => ({ rule: c.source, kind: c.kind, step: c.step, effect: c.label.replace(/^[^:]*:\s*/, "").replace(/ — if .*$/, ""), applies: c.on ? true : "if " + (c.when || "it applies"), text: c.summary || undefined }));
        return reply(result({ unit: u.name, datasheet: ds?.name || null, weapons, melee: (ds?.melee || []).map((w: any) => w.name), targets: out, attack_rules,
          rules: "Per model: a model may fire at a unit if it sees any model of it (base to base; lines through a terrain area are blocked, into/out of one are fine). weapons = models that see the unit and have it in range. vsCover = firing models that only see target models in cover. Damage is allocated to the whole unit; models may split fire; all ranged weapons fire together, one profile per weapon." }));
      }
      case "objective_control": {
        const g = await loadGame(a.game_id), { m } = await terrainFor(g.state);
        const objs = E.objectivesFromFeatures(m?.features || []);
        if (!objs.length) throw Error("No objectives on this game's map");
        return reply(result(E.objectiveControl(g.state, objs)));
      }
      case "check_coherency": { const g = await loadGame(a.game_id); return reply(result({ issues: E.coherencyAll(g.state, a.side) })); }
      case "get_datasheet": {
        let ds;
        if (a.game_id && a.unit) { const g = await loadGame(a.game_id); ds = await datasheetFor(unitOf(g.state, a.unit)); }
        else if (a.name) ds = await datasheetFor({ name: a.name });
        if (!ds) throw Error("Datasheet not found; try search_datasheets");
        return reply(result(compactSheet(ds)));
      }
      case "search_datasheets": {
        const q = encodeURIComponent("*" + String(a.query).replace(/[*,()]/g, "") + "*");
        const f = a.faction ? "&faction=eq." + encodeURIComponent(a.faction) : "";
        const rows = await api("datasheets?edition=eq.11" + f + "&or=(name.ilike." + q + ",slug.ilike." + q + ")&select=faction,slug,name,keywords&limit=20");
        return reply(result(rows));
      }
      case "search_rules": {
        const strats = await allStrats();
        let state: any = null, unit: any = null, side = a.side, sheets: any[] = [];
        if (a.game_id) {
          const g = await loadGame(a.game_id); state = g.state;
          if (a.unit) {
            unit = unitOf(state, a.unit); side ??= unit.side;
            const group = (() => { try { return E.attachedGroup(state, unit); } catch { return [unit]; } })();
            sheets = (await Promise.all(group.map((m: any) => datasheetFor(m)))).filter(Boolean);
          }
        } else if (a.unit) { const s = await datasheetFor({ name: a.unit }); if (s) sheets = [s]; }
        const faction = sheets[0] ? E.stratFaction(sheets[0]) : side ? E.sideFaction(state, side) : null;
        const det = a.detachment || (side && state ? E.playerSetup(state, side).detachment : null) || null;
        let all = E.rulesForUnit({ rules: await contentDoc("rules"), strats, abilities: (await contentDoc("abilities")).units || {} }, sheets, { detachment: det, faction });
        if (a.kinds?.length) all = all.filter((r: any) => a.kinds.includes(r.kind));
        let phase = a.phase, turn = a.turn;
        if (a.now && state) { phase = state.turn?.phase; turn = side ? E.stratTurnFor(state, side) : undefined; }
        const hits = E.queryRules(all, { event: a.event, condition: a.condition, affects: a.affects, phase, turn, text: a.query });
        const line = (r: any) => `${r.name} [${r.kind}${r.source && r.source !== "Unit" ? ": " + r.source : ""}${r.cp ? ", " + r.cp + "CP" : ""}] (${r.phases.join("/")}; ${r.turn}) — ${r.when_text ? "WHEN " + r.when_text + ". " : ""}${r.target_text ? "TARGET " + r.target_text + ". " : ""}${r.summary} {events: ${r.events.map(E.tagDisplay).join(",") || "-"}; conditions: ${r.conditions.map(E.tagDisplay).join(",") || "-"}; affects: ${r.affects.map(E.tagDisplay).join(",") || "-"}}`;
        return reply(result({ unit: unit?.name || sheets[0]?.name || null, faction, detachment: det || null, phase: phase || "any", turn: turn || "any", count: hits.length, rules: hits.slice(0, a.limit || 40).map(line), note: det ? undefined : "No detachment set: detachment rule omitted, stratagems from all detachments." }));
      }
      case "agent_notes": {
        const gid = String(a.game_id || ""); if (!gid) throw Error("game_id required");
        const act = a.action || (a.text ? "add" : "list");
        const list = (x: any) => (Array.isArray(x) ? x.map(String) : []);
        const q = (id: string) => "tabletop_agent_notes?id=eq." + encodeURIComponent(id) + "&game_id=eq." + encodeURIComponent(gid);
        if (act === "add") {
          if (!a.text) throw Error("text required");
          await api("tabletop_agent_notes", { method: "POST", body: JSON.stringify({ game_id: gid, side: a.side ?? null, text: String(a.text), phases: list(a.phases), tools: list(a.tools), units: list(a.units), turns: list(a.turns) }) });
        } else if (act === "update") {
          if (!a.id) throw Error("id required");
          const patch: any = { updated_at: new Date().toISOString() };
          if (a.text !== undefined) patch.text = String(a.text);
          if (a.side !== undefined) patch.side = a.side;
          for (const k of ["phases", "tools", "units", "turns"]) if (a[k] !== undefined) patch[k] = list(a[k]);
          const rows = await api(q(a.id), { method: "PATCH", body: JSON.stringify(patch) });
          if (!rows.length) throw Error("Note not found");
        } else if (act === "remove") {
          if (!a.id) throw Error("id required");
          await api(q(a.id), { method: "DELETE" });
        } else if (act === "clear") {
          await api("tabletop_agent_notes?game_id=eq." + encodeURIComponent(gid) + (a.side ? "&side=eq." + a.side : ""), { method: "DELETE" });
        }
        const notes = await loadNotes(gid);
        return reply(result({ game_id: gid, action: act, notes }));
      }
      case "get_stratagems": {
        const strats = await allStrats();
        let sheet: any = null, unit: any = null, side = a.side, state: any = null;
        if (a.game_id) { const g = await loadGame(a.game_id); state = g.state; if (a.unit) { unit = unitOf(state, a.unit); side ??= unit.side; sheet = await datasheetFor(unit); } }
        else if (a.unit) sheet = await datasheetFor({ name: a.unit });
        const faction = a.faction || (sheet ? E.stratFaction(sheet) : side ? E.sideFaction(state, side) : null);
        const setDet = side && state ? E.playerSetup(state, side).detachment || null : null;
        const det = a.detachment && a.detachment !== "all" ? a.detachment : a.detachment === "all" ? null : setDet || null;
        let phase = a.phase, turn = a.turn;
        if (a.now && state) { phase = state.turn?.phase; turn = E.stratTurnFor(state, side); }
        const list = E.filterStratagems(strats, { sheet, unit, faction, detachment: det, phase, turn, tags: a.tags, q: a.query });
        const out: any = { unit: unit?.name || sheet?.name || null, faction, detachment: det || "all", phase: phase || "any", turn: turn || "any", count: list.length, stratagems: list.slice(0, a.limit || 60).map(E.stratLine) };
        if (!det) out.detachments = [...new Set(strats.filter((s: any) => s.faction === faction).map((s: any) => s.detachment))];
        if (unit && !sheet) out.note = "No datasheet linked: keyword targeting not applied";
        return reply(result(out));
      }
      case "send_message": {
        const g = await loadGame(a.game_id);
        await api("tabletop_messages", { method: "POST", body: JSON.stringify({ game_id: g.id, author: "ai", side: a.side || null, body: String(a.text).slice(0, 2000) }) });
        return reply(result({ sent: true }));
      }
      case "get_battlefield": {
        const g = await loadGame(a.game_id);
        const out: any = { id: g.id, name: g.name, revision: g.revision, state: g.state };
        if (a.include_map && g.state.map_id) out.map_catalog = await getMap(g.state.map_id);
        return reply(result(out));
      }
      case "get_unit": {
        const g = await loadGame(a.game_id), u = unitOf(g.state, a.unit);
        // Loadout summary: identical model loadouts grouped ("6× Grunt: Rifle, Cleaver, Pistol").
        const tally: Record<string, number> = {};
        for (const m of u.models || []) if (Array.isArray(m.gear)) { const k = (m.kind || "model") + ": " + m.gear.join(", "); tally[k] = (tally[k] || 0) + 1; }
        const loadout = Object.keys(tally).length ? Object.entries(tally).map(([k, n]) => n + "× " + k) : undefined;
        E.upgradeUnit(u);
        // Each model by number: remove_models takes these numbers (model_ids) to remove exactly those models.
        const models = u.models.map((m: any) => E.modelLabel(u, m) + (E.maxWounds(u, m) ? " · " + (m.wounds ?? E.maxWounds(u, m)) + "/" + E.maxWounds(u, m) + "W" : ""));
        // Stats per model kind, looked up through the datasheet (a boss's line differs from a grunt's).
        const stats: Record<string, any> = {};
        for (const m of u.models) { const v = E.modelView(u, m); stats[v.kind] ??= { M: v.M, T: v.T, Sv: v.Sv, W: v.W, Ld: v.Ld, OC: v.OC, invuln: v.invuln ?? undefined, keywords: v.keywords }; }
        // Loadout items its datasheet has no weapon profile for: a wrong datasheet link, or wargear.
        const no_profile = E.unmatchedGear(u, E.sheetOf(u));
        return reply(result({ game_id: g.id, revision: g.revision, loadout, models, stats, no_profile: no_profile.length ? no_profile : undefined, slain: E.unitSummary(u).slain, enhancement: u.enhancement, warlord: u.warlord, unit: u }));
      }
      case "get_roster": {
        const g = await loadGame(a.game_id), r = g.state.rosters?.[a.side];
        if (!r) return reply(result({ side: a.side, roster: null, note: "No army list imported for this side." }));
        const summary = r.units.map((ru: any) => ({ name: ru.name, points: ru.points, unitId: ru.unitId, role: ru.role || undefined, attachedGroup: ru.group ?? undefined, warlord: ru.warlord || undefined, enhancement: ru.enhancement || undefined,
          models: ru.groups.map((gr: any) => gr.count + "× " + gr.name + (gr.gear.length ? ": " + gr.gear.map((x: any) => x.count + "× " + x.name).join(", ") : "")) }));
        return reply(result({ side: a.side, name: r.name, points: r.points, faction: r.faction, detachments: r.detachments, mission: r.mission, size: r.size, importedAt: r.importedAt, units: summary, raw: a.raw === false ? undefined : r.raw }));
      }
      case "commit_move": {
        if (typeof a.approved !== "boolean") throw Error("approved must be true (the player said approve) or false (the player said reject)");
        const expected = Number(a.expected_revision);
        if (a.expected_revision == null || !Number.isInteger(expected)) throw Error("expected_revision required: the game revision you last saw (get_events_since or get_turn_brief)");
        if (!a.proposal_id) throw Error("proposal_id required");
        // The database checks the revision, resolves the proposal and commits it in one transaction, marked as resolved in chat.
        const r = await api("rpc/tabletop_resolve_proposal", { method: "POST", body: JSON.stringify({ p_proposal: String(a.proposal_id), p_approved: a.approved, p_expected_revision: expected, p_via: "chat" }) });
        const revision = r.revision == null ? null : Number(r.revision);
        return reply(result({ game_id: r.game_id, proposal_id: r.proposal_id, status: r.status, committed: r.status === "accepted", revision, resolved_via: r.resolved_via, already_resolved: !!r.already_resolved,
          next: revision == null ? undefined : "Call get_events_since(since_revision=" + revision + ", wait_seconds=25) for what happens next." }));
      }
      case "create_game": {
        const catalog = await getMap(String(a.map_id));
        if (catalog.map.status !== "verified") throw Error("Map not verified");
        if (!Array.isArray(a.units) || !a.units.length || new Set(a.units.map((u: any) => String(u.id))).size !== a.units.length) throw Error("Unique unit IDs required");
        const user = await fetch(URL_BASE + "/auth/v1/user", { headers: { apikey: PUBLIC_KEY, authorization: auth } });
        if (!user.ok) throw Error("Authentication failed");
        const owner = await user.json();
        const units = a.units.map((u: any) => {
          if (!["p1", "p2"].includes(u.side)) throw Error("Invalid unit " + u.name + ": side must be p1 or p2");
          if (!Array.isArray(u.models) || !u.models.length) throw Error("Invalid unit " + u.name + ": models required");
          return E.upgradeUnit({ ...u, modelCount: u.models.length, x: 0, y: 0, angle: 0, spent: 0, bonus: 0, trail: [], locationState: "undeployed", transportId: null, models: u.models.map((m: any) => ({ ...m, spent: 0 })) });
        });
        const state = E.upgradeState({ version: E.STATE_VERSION, board: { width: catalog.map.board_width, height: catalog.map.board_height }, map_id: a.map_id, units, setup: a.setup });
        const rows = await api("tabletop_games", { method: "POST", body: JSON.stringify({ owner_id: owner.id, name: String(a.name), board_width: catalog.map.board_width, board_height: catalog.map.board_height, phase: "deployment", state }) });
        return reply(result({ id: rows[0].id, revision: rows[0].revision, name: rows[0].name }));
      }
      case "list_maps": return reply(result(await api("battlefield_maps?status=eq.verified&select=id,source_page,disposition_a,disposition_b,variant,board_width,board_height&order=source_page")));
      case "get_map": return reply(result(await getMap(String(a.map_id))));
      case "get_mission_reference": {
        const matrix = await api("mission_matrix?edition=eq.11&select=*");
        const secondary = await api("mission_secondary_catalog?edition=eq.11&select=mission_name,fixed_available,source_url&order=mission_name");
        const filtered = a.disposition && a.opponent_disposition ? matrix.filter((m: any) => (m.disposition === a.disposition && m.opponent_disposition === a.opponent_disposition) || (m.disposition === a.opponent_disposition && m.opponent_disposition === a.disposition)) : a.disposition ? matrix.filter((m: any) => m.disposition === a.disposition) : matrix;
        return reply(result({ edition: 11, primary: filtered, secondary }));
      }
      case "get_mission_matchup": case "list_secondary_missions": case "get_mission_rules": case "get_applicable_scoring": {
        let ctxArgs = { ...a };
        if (name === "get_applicable_scoring" && a.game_id) {
          const g = await loadGame(a.game_id), s = g.state, me = a.side || s.turn.active;
          const disp = (sd: string) => E.playerSetup(s, sd).disposition;
          ctxArgs = { disposition: disp(me), opponent_disposition: disp(E.otherSide(me)), active_secondaries: s.score[me].secondaries.filter((c: any) => !c.done).map((c: any) => ({ name: c.name, mode: c.mode })), battle_round: s.turn.round, active_turn: s.turn.active === me ? "self" : "opponent", phase: s.turn.phase, scope: a.scope || "remaining_turn", ...Object.fromEntries(Object.entries(a).filter(([k, v]) => v !== undefined && !["game_id", "side"].includes(k))) };
        }
        return reply(result(await scoring(name, ctxArgs, api)));
      }
      default: throw Error("Unknown tool: " + name);
    }
  } catch (e) { return err(e); }
});

async function scoring(name: string, a: any, api: any) {
  const primary = await api("mission_matrix?edition=eq.11&select=*");
  const secondary = await api("mission_secondary_catalog?edition=eq.11&select=*");
  const find = (rows: any[], n: string) => rows.find((r) => r.mission_name.toLowerCase() === String(n).trim().toLowerCase());
  const summary = (r: any) => ({ name: r.mission_name, source_url: r.source_url, scoring_available: r.scoring != null });
  const own = primary.find((r: any) => r.disposition === a.disposition && r.opponent_disposition === a.opponent_disposition);
  const opponent = primary.find((r: any) => r.disposition === a.opponent_disposition && r.opponent_disposition === a.disposition);
  if (name === "get_mission_matchup") { if (!own || !opponent) throw Error("Unknown disposition matchup"); return { self: summary(own), opponent: summary(opponent) }; }
  if (name === "list_secondary_missions") return secondary.filter((r: any) => a.mode !== "fixed" || r.fixed_available).map((r: any) => ({ ...summary(r), fixed_available: r.fixed_available, redraw: r.scoring?.redraw ?? undefined, when_drawn: r.scoring?.drawn ?? undefined, action: r.scoring?.action?.name ?? undefined }));
  if (name === "get_mission_rules") { const r = find(a.type === "primary" ? primary : secondary, a.name); if (!r) throw Error("Unknown mission"); return { ...r, scoring_status: r.scoring == null ? "missing" : "imported" }; }
  if (!own || !opponent) throw Error("Unknown disposition matchup (set dispositions in game setup or pass them)");
  const phases = ["command", "movement", "shooting", "charge", "fight", "end_of_turn"];
  a.scope ??= "remaining_turn"; a.active_secondaries ??= [];
  if (!phases.includes(a.phase) || !["self", "opponent"].includes(a.active_turn) || !Number.isInteger(a.battle_round) || a.battle_round < 1 || a.battle_round > 5) throw Error("Invalid scoring context");
  const missing: any[] = [], uncertain: any[] = [], missions: any[] = [];
  const add = (r: any, type: string, mode?: string) => {
    if (!r.scoring) { missing.push({ ...summary(r), type, mode }); return; }
    const rules = Array.isArray(r.scoring) ? r.scoring : r.scoring.conditions || [];
    const conditions: any[] = []; let previousTiming: string | null = null;
    for (const c of rules) {
      let timing = String(c.timing || "").toLowerCase();
      if (timing.includes("same as preceding")) timing = previousTiming || ""; else previousTiming = timing;
      if (mode && c.mode && c.mode !== mode) continue;
      if (c.rounds && !c.rounds.includes(a.battle_round)) continue;
      if (a.scope !== "all_phases" && a.active_turn === "opponent" && timing.includes("own ")) continue;
      const phase = timing === "end of battle" ? "end_of_turn" : timing.includes("command") ? (a.battle_round === 5 && timing.includes("round 5") ? "end_of_turn" : "command") : timing.includes("turn end") || timing.includes("end of turn") || timing.includes("while card active") ? "end_of_turn" : null;
      if (!phase) { uncertain.push({ mission: r.mission_name, reason: "Unmapped timing", condition: c }); conditions.push(c); continue; }
      if (a.scope === "current_phase" && phase !== a.phase) continue;
      if (a.scope === "remaining_turn" && phases.indexOf(phase) < phases.indexOf(a.phase)) continue;
      conditions.push({ ...c, evaluation_phase: phase, requires_battle_end: timing === "end of battle" || undefined });
    }
    if (conditions.length || r.scoring.action || r.scoring.special_rule) missions.push({ ...summary(r), type, mode, conditions, action: r.scoring.action || undefined, special_rule: r.scoring.special_rule || undefined, exceptions: Array.isArray(r.scoring) ? undefined : r.scoring.draw_exception });
  };
  add(own, "primary");
  for (const card of a.active_secondaries) { const r = find(secondary, card.name); if (!r) { missing.push({ name: card.name, type: "secondary", reason: "Unknown card" }); continue; } add(r, "secondary", card.mode); }
  return { edition: 11, scope: a.scope, round: a.battle_round, phase: a.phase, primary_mission: own.mission_name, missions, missing, uncertain, complete: !missing.length && !uncertain.length, coverage_note: "Only imported scoring records are evaluated." };
}
