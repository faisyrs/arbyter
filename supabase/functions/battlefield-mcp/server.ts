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
const POINT = { type: "array", items: { type: "number" }, minItems: 2, maxItems: 2 };
/** A route corner: [x, y], or [x, y, angle] for the model's facing there. */
const CORNER = { type: "array", items: { type: "number" }, minItems: 2, maxItems: 3 };
const TARGET = { type: ["string", "number", "object"], description: "A unit (id or exact name), {objective: id or 1-based number}, {terrain: label such as A13 or F10}, or {x, y}" };
const HIDE_FROM = { type: ["array", "string"], items: UNIT, description: "Units none of whose models may see any of yours there, or \"enemies\" for every enemy unit" };
const ON_OBJECTIVE = { type: ["boolean", "string"], enum: [true, false, "either"], description: "true: some model on an objective; false: none on one; either (default): no condition" };

const INSTRUCTIONS = `${E.APP_NAME}: a tabletop emulator, not a rules engine. Coordinates are inches from the top-left of a 44x60 board.
Efficient opponent loop: (1) get_turn_brief(game_id, side) once per phase; (2) query rules only as needed (get_datasheet, get_stratagems with now=true, search_rules (e.g. {game_id, unit, event:['advance']} or {now:true}), measure, check_visibility, objective_control, get_applicable_scoring);
(3) stage ALL of your changes for the phase in ONE propose_changes call; (4) wait with get_events_since(game_id, since_revision, wait_seconds=25) until the player approves and acts.
Every result carries a short 'readme' with guidance for the current phase and your own notes; keep your plan with agent_notes (scoped notes are repeated when relevant).
The player usually approves or rejects in the app. They may instead say so to you, by voice or chat, while looking at the preview: then resolve that proposal with commit_move(proposal_id, approved, expected_revision). Call it only after the player has explicitly said approve (or yes, do it) or reject (or no) for that proposal in this conversation; never from silence, an assumption, or your own judgement that the move is good. Damage you suffer from the player's attacks is applied by the player in the app; you may propose damage you inflict.`;

const changeSchema = {
  type: "object",
  required: ["op"],
  properties: {
    op: { type: "string", enum: ["move", "location", "deploy", "fix_unit", "advance", "advance_reroll", "charge", "pile_in", "consolidate", "damage", "attack", "remove_models", "destroy", "restore", "effect", "score", "phase", "set", "stratagem", "secondary", "remove_slain", "cp"] },
    alone: { type: "boolean", description: "move/pile_in/consolidate: move only this member of a unit with attached leaders (by default the whole unit moves by the same amount)" },
    saves: { type: "array", items: { type: "integer" }, description: "attack (preferred): one save die per attack that wounded. The engine splits the target into allocation groups (one per CHARACTER model; others by W, Sv and InSv), takes them in the defender's usual order and resolves the dice lowest first against the current group (core rules 05.03-05.04). Needs ap and damage; mortal, damage_rolls, ignore_rolls, save_mod and precision as they apply. If dice are missing the change is refused with how many more it needs" },
    ap: { type: "integer", description: "attack with saves: the weapon's AP after modifiers (e.g. -1)" },
    mortal: { type: "integer", description: "attack with saves: mortal wounds from critical wounds (each of the weapon's Damage, one model each), after the saves" },
    damage_rolls: { type: "array", items: { type: "integer" }, description: "attack with saves: rolled Damage totals for a dice Damage (D3, D6+1), used in order per failed save, then per mortal wound" },
    ignore_rolls: { type: "array", items: { type: "integer" }, description: "attack with saves: D6s for the target's ignore-wounds ability, one per point of damage, used in order" },
    save_mod: { type: "integer", description: "attack with saves: modifier to the armour save rolls (+1 cover); an invulnerable save is never modified" },
    chunks: { type: "array", items: { type: "number" }, description: "attack (when the target has no datasheet saves): the damage of each failed save, then each mortal wound" },
    order: { type: "array", items: { type: "object" }, description: "attack: [{unit, mid}] models in the order they take the damage (a wounded model goes first; the bodyguard before its characters)" },
    attacker: { ...UNIT, description: "attack: the unit making the attack, so the log and the Attacks layer show who shot or fought whom" },
    weapon: { type: "string", description: "attack: the weapon's name, for the log" },
    melee: { type: "boolean", description: "attack: true for a melee attack (default false)" },
    precision: { type: "boolean", description: "attack: the weapon can pick out characters: with saves, the first character's group takes the attacks first; with chunks, a chosen character may take the damage first" },
    unit: UNIT,
    x: { type: "number" }, y: { type: "number" }, rotation: { type: "number" },
    route: { type: "array", items: CORNER, description: "move/pile_in/consolidate: the corners the unit's centre takes between its start and x/y, as [x, y] pairs ([x, y, angle] to face angle there, each model swinging round the unit's centre); each model follows them at its offset. The move is checked and costed along them (without, straight from the start; legs through enemy models or terrain a model may not cross are warnings)" },
    model_routes: { type: "array", items: { type: "array", items: CORNER }, description: "move/pile_in/consolidate: each model's own corners (in model order, as [x, y] or [x, y, angle] for the model's facing at that corner; without an angle it faces as the unit did at the start; an empty or missing list is a straight line), instead of route" },
    positions: { type: "array", items: { type: "object", properties: { unit: UNIT, mid: { type: "integer" }, x: { type: "number" }, y: { type: "number" } }, required: ["unit", "mid", "x", "y"] }, description: "fix_unit: where each model of the unit and its attached units stands, [{unit (id), mid (the model's number), x, y (its centre)}]: as a move (checked against the allowance and terrain), or, for a unit set up this phase, as setting it up again" },
    models: { type: "array", items: { type: "object" }, description: "deploy/move/pile_in/consolidate: per-model offsets [{x,y}] relative to unit centre" },
    action: { type: "string", description: "location: embark|disembark|reserves|drop in|quick arrival|deploy reserves (or the game's own names for them); deploy: deploy|reserves|embark" },
    transport_id: { type: "string" },
    roll: { type: "number", description: "advance/advance_reroll: the D6 (leave it out and the server rolls it; a roll you give is shown as the AI's dice); charge: 2D6 result" },
    reroll: { type: "boolean", description: "advance: true re-rolls the Advance roll once, through via" },
    via: { type: "string", description: "advance_reroll, or advance with reroll: one of the unit's own rules that re-roll Advance rolls (advance_rerolls in get_turn_brief), or stratagem (1 CP); left out, the unit's rule when it has exactly one. A roll is re-rolled once" },
    tidy: { type: "boolean", description: "move/pile_in/consolidate/location, default true: nudge the models off overlaps, terrain and illegal engagement, keeping your positions where legal" },
    dice: { type: "array", items: { type: "integer" }, description: "charge: the two dice (logged); roll is their sum" },
    target: { ...UNIT, description: "charge: the declared target (default: nearest enemy)" },
    name: { type: "string", description: "stratagem: its name; secondary: the mission card's name (as list_secondary_missions gives it)" },
    mode: { type: "string", enum: ["tactical", "fixed"], description: "secondary: how the card is held (fixed only for cards that allow it)" },
    done: { type: "boolean", description: "secondary: mark an active card achieved (true) or not (false)" },
    discard: { type: "boolean", description: "secondary: discard the card (true; it stays listed and can't be drawn again) or take the discard back (false)" }, cp: { type: "integer", description: "stratagem: CP cost" },
    wounds: { type: "integer", description: "damage: total wounds, or number of failed saves when damage is given" },
    remove_now: { type: "boolean", description: "damage: remove models brought to 0 wounds at once instead of marking them slain" },
    damage: { type: ["integer", "string"], description: "damage: D characteristic per failed save (no spill-over); attack with saves: the weapon's Damage, a number or dice like D3" },
    model: { type: "integer" }, count: { type: "integer" }, indexes: { type: "array", items: { type: "integer" } },
    model_ids: { type: "array", items: { type: "integer" }, description: "remove_models: the models' numbers (#n, from get_unit) to remove" },
    label: { type: "string" }, expires: { type: "string", enum: ["manual", "end_of_phase", "end_of_turn", "end_of_round", "start_of_your_command"] }, remove: { type: "boolean" }, mods: { type: "object" },
    side: SIDE, kind: { type: "string", enum: ["primary", "secondary", "cp"] }, delta: { type: "number" }, reason: { type: "string", description: "cp: why the CP changed" },
    rule: { type: "string", description: "cp: the rule that grants it" }, key: { type: "string", description: "cp: the offer's key from get_turn_brief (cp.offers); a key applies once" }, gain: { type: "boolean", description: "cp: true marks the change as CP gained (counts against the per-round cap); a negative change with gain and the key takes that gain back" },
    mission: { type: "string", description: "score: mission card name to mark a condition on the round score sheet" }, index: { type: "integer", description: "score: condition index on that card" }, vp: { type: "number", description: "score: VP per count for that condition" }, n: { type: "integer", description: "score: count (1 for yes/no conditions, 0 clears)" },
    to: { type: "string", description: "phase: 'next' or a phase name" }, round: { type: "integer" }, active: SIDE,
    fields: { type: "object", description: "set: {wounds, oc, keywords, datasheet, loadout, move}" },
    disembark: { type: "number", description: "disembark: max distance from transport (default 3)" }, enemy: { type: "number", description: "ingress (drop in/quick arrival/deploy reserves): must be MORE than this from enemies (default 8)" }, edge: { type: "number", description: "deploy reserves (walk on), and disembarking from a transport that walked on this turn: wholly within this of one battlefield edge (default 6)" }, engage: { type: "number", description: "disembark: must not be within this of enemies (engagement range, default 2)" },
  },
};

const tools: any[] = [
  { name: "list_games", description: "List your battlefield games", inputSchema: { type: "object", properties: {}, additionalProperties: false } },
  { name: "get_turn_brief", description: "ONE compact call per phase: turn, score, CP, both armies (positions, models, wounds, effects), CP against the per-round cap with the CP your rules offer now and cost rules to remember (cp), objective control, nearest enemies, deployment/reserve status and phase prompts. Use instead of get_battlefield.", inputSchema: { type: "object", properties: { game_id: GAME, side: { ...SIDE, description: "Your side (perspective for threats)" } }, required: ["game_id"] } },
  { name: "get_events_since", description: "What changed since a revision (moves, casualties, phase, score, chat, proposal results). wait_seconds (max 25) long-polls until something changes, so you don't need to be told the player acted.", inputSchema: { type: "object", properties: { game_id: GAME, since_revision: { type: "integer" }, wait_seconds: { type: "integer", minimum: 0, maximum: 25 } }, required: ["game_id", "since_revision"] } },
  { name: "propose_changes", description: "Stage a batch of changes as ONE atomic proposal for player approval; it replaces your earlier pending proposals, so to revise one just propose again. Each change is validated against the state after the previous ones (movement allowance, overlaps, terrain, coherency, placement distances); warnings are returned, hard errors reject the batch. Moves, pile-ins, consolidations and arrivals are then tidied (models nudged off overlaps, terrain and illegal engagement, your positions kept where legal; tidied lists the units) unless the change says tidy: false. Ops: fix_unit (unit, positions: rearrange the models of a unit and its attached units, checked as a move, or as a set-up for a unit that arrived this phase; plan_arrival gives one), cp (side, delta, reason; optional rule and key from get_turn_brief cp.offers, gain: true for a gain: a change to CP, e.g. a rule that grants CP), move (a unit with attached leaders moves as one: move any member and the rest follow; alone: true moves one member), location, deploy, advance (roll; left out, the server rolls; reroll: true re-rolls it once), advance_reroll (unit, via; re-rolls an Advance already made), charge(roll, or dice; optional target), pile_in and consolidate (3″ allowance; optional x/y/rotation/models apply the move in the same change), damage, attack (unit, chunks, optional order/precision: damage a unit by the rules, the bodyguard before its characters), remove_models, destroy, restore, effect, score, phase, set, stratagem (side, name, cp, optional unit: spends the CP and logs it), secondary (side, name, mode tactical|fixed to draw/choose a card; done true|false; discard true|false; remove to put a card back that was picked by mistake), remove_slain (unit, or side: removes models your damage marked slain; do it at the end of the attacking unit's activation unless they fight on death). damage marks models brought to 0 wounds as slain rather than removing them (remove_now: true removes at once).", inputSchema: { type: "object", properties: { game_id: GAME, keep_pending: KEEP, changes: { type: "array", minItems: 1, maxItems: 40, items: changeSchema }, note: { type: "string" }, allow_overrun: { type: "boolean", description: "Allow moves beyond allowance (warn instead of reject)" } }, required: ["game_id", "changes"] } },
  { name: "plan_move", description: "Read-only: the move that takes a unit (with its attached units) nearest a target with the whole of its allowance, meeting optional conditions; nothing is proposed and no dice are rolled. Answer: fits (true; false only when the whole search proved nothing fits, with the reason; null when nothing was found in time), complete (false: out of time, the answer is the best found), distance_left (inches, exact to within 0.5″), reached, limited_by ([{by, gain?}]: allowance, terrain, models, or a condition with the inches dropping it would gain), placement, min_charge (toward an enemy unit: the lowest charge roll from there), and without advance_roll advance ([{roll, distance_left}], rising rolls up to the first that reaches) and min_advance (that lowest roll; 0 when the move reaches without one, with no table). placement.moves are move changes, one per member: pass them to propose_changes unchanged. advance_roll plans the move after an Advance of that roll: propose the Advance alone first and wait until the player approves it (get_events_since), then plan_move with its roll and propose the moves. A unit that has Advanced is planned with the roll it made (another advance_roll is refused); one that has already moved this phase goes on from where it stands with what is left of its allowance. Plans read the saved game, not pending proposals. complete false with continue: call again with {game_id, continue} to carry the search on (up to 3 times; the game must not have changed), or take the placement as it is. unchecked: spots too slow to check, passed over. The reach grids a plan made are kept for its next call for an hour.", inputSchema: { type: "object", properties: { game_id: GAME, continue: { type: "string", description: "The continue token of an answer cut short: carries that plan on (the other arguments are the plan's own and are left out)" }, unit: UNIT, toward: TARGET, advance_roll: { type: "integer", minimum: 1, maximum: 6 }, hide_from: HIDE_FROM, must_see: { type: "object", properties: { unit: UNIT, at_least: { type: "integer", minimum: 1 }, range: { type: "number" } }, required: ["unit"], description: "At least at_least (default 1) of your models see a model of that unit (within range when given)" }, on_objective: ON_OBJECTIVE, cover_from: { ...UNIT, description: "Every model of that unit that sees yours there sees them in cover" } }, required: ["game_id"] } },
  { name: "plan_arrival", description: "Read-only: where a unit (with its attached units) can be set up by an arrival nearest a target (near), or nearest a unit it must see (sees), meeting optional conditions (give near, sees or both); nothing is proposed and no dice are rolled. method: drop in (more than 8″ from enemies), deploy reserves (walking on, wholly within 6″ of a battlefield edge) or disembark (within 3″ of its transport). Answer: fits, complete, distance_left, reached, limited_by (terrain, models, edge_band, transport, or a condition with its gain), min_charge, as plan_move. placement.changes are the location change (and a fix_unit for a unit whose models had to be rearranged): pass them to propose_changes unchanged. complete false with continue: call again with {game_id, continue}, as plan_move.", inputSchema: { type: "object", properties: { game_id: GAME, continue: { type: "string", description: "The continue token of an answer cut short: carries that plan on (the other arguments are the plan's own and are left out)" }, unit: UNIT, method: { type: "string", enum: ["drop in", "deploy reserves", "disembark"] }, near: TARGET, sees: { ...UNIT, description: "A unit at least one of yours must see from there" }, hide_from: HIDE_FROM, on_objective: ON_OBJECTIVE }, required: ["game_id"] } },
  { name: "measure", description: "Edge-to-edge distance between two units, and per-model counts within an optional range", inputSchema: { type: "object", properties: { game_id: GAME, from: UNIT, to: UNIT, range: { type: "number" } }, required: ["game_id", "from", "to"] } },
  { name: "check_visibility", description: "2D line-of-sight aid: which attacker models can see target models (ruin footprints and solid terrain block), cover, distance. Optionally restrict to weapon range.", inputSchema: { type: "object", properties: { game_id: GAME, attacker: UNIT, target: UNIT, range: { type: "number" } }, required: ["game_id", "attacker", "target"] } },
  { name: "find_targets", description: "For one of your units: every enemy unit with distance, how many of your models can fire at it (per-model line of sight), how many models can fire each EQUIPPED weapon (per imported loadout; in range + visible), and how many shoot into cover. Fast shooting/charge planning.", inputSchema: { type: "object", properties: { game_id: GAME, unit: UNIT, max_distance: { type: "number" } }, required: ["game_id", "unit"] } },
  { name: "objective_control", description: "Objective control (11th): OC of every model whose footprint overlaps the objective terrain area (shaken = 0)", inputSchema: { type: "object", properties: { game_id: GAME }, required: ["game_id"] } },
  { name: "check_coherency", description: "Unit coherency issues (a model more than 2″ from the rest of its unit, models more than 8″ apart), optionally for one side", inputSchema: { type: "object", properties: { game_id: GAME, side: SIDE }, required: ["game_id"] } },
  { name: "get_datasheet", description: "Compact datasheet (profiles, weapons, ability names+summaries, keywords). Look up by name or by a unit in a game.", inputSchema: { type: "object", properties: { name: { type: "string" }, game_id: GAME, unit: UNIT, faction: { type: "string" } } } },
  { name: "search_datasheets", description: "Find datasheets by partial name or keyword", inputSchema: { type: "object", properties: { query: { type: "string" }, faction: { type: "string" } }, required: ["query"] } },
  { name: "search_rules", description: "Find rules that apply to a unit or side, filtered by tags. Sources: the unit's (and attached units') abilities, weapon abilities from its weapons, army rules, the detachment rule (from game setup or 'detachment') and stratagems. Tags: event (" + Object.keys(E.RULE_VOCAB.events).join("|") + "), condition (" + Object.keys(E.RULE_VOCAB.conditions).join("|") + "), affects (" + Object.keys(E.RULE_VOCAB.affects).join("|") + "), plus any tags the game's content defines; a tag can also be given by the game's own name for it (results show that name); phase, turn (yours|opponents from that unit's side). now=true uses the current phase/turn. query matches words in name/text. Returns one line per rule with its full summary and tags.", inputSchema: { type: "object", properties: { game_id: GAME, unit: UNIT, side: SIDE, detachment: { type: "string" }, event: { type: "array", items: { type: "string" } }, condition: { type: "array", items: { type: "string" } }, affects: { type: "array", items: { type: "string" } }, phase: { type: "string", enum: ["command", "movement", "shooting", "charge", "fight", "end"] }, turn: { type: "string", enum: ["yours", "opponents"] }, now: { type: "boolean" }, query: { type: "string" }, kinds: { type: "array", items: { type: "string", enum: ["ability", "datasheet", "core", "weapon", "army", "detachment", "stratagem", "damaged", "transport", "leader", "wargear"] } }, limit: { type: "integer", minimum: 1, maximum: 80 } } } },
  { name: "get_roster", description: "The army list imported for a side: the official app export text verbatim (raw) plus the parsed units (points, models, wargear counts, enhancement, warlord, attached groups) and the game unit each is linked to. Per-model loadouts are on the game units (get_unit shows them grouped). raw=false omits the text.", inputSchema: { type: "object", properties: { game_id: GAME, side: SIDE, raw: { type: "boolean" } }, required: ["game_id", "side"] } },
  { name: "agent_notes", description: "Your own persistent notes for a game (plan, strategy, reminders). Matching notes are repeated in the `readme` of every relevant tool result, so you keep your plan in view. action: list (default) | add | update | remove | clear. Scope a note with phases (command|movement|shooting|charge|fight|end|deployment), tools (tool names or groups: move, shoot, plan, rules), units (names) and turns (yours|opponents); an empty scope means always. Notes don't change the game and need no approval.", inputSchema: { type: "object", properties: { game_id: GAME, action: { type: "string", enum: ["list", "add", "update", "remove", "clear"] }, id: { type: "string" }, side: SIDE, text: { type: "string" }, phases: { type: "array", items: { type: "string" } }, tools: { type: "array", items: { type: "string" } }, units: { type: "array", items: { type: "string" } }, turns: { type: "array", items: { type: "string", enum: ["yours", "opponents"] } } }, required: ["game_id"] } },
  { name: "get_stratagems", description: "Stratagems usable by a unit or side, filtered. Defaults to the side's detachment from game setup (each player's detachment) plus Core; detachment='all' lists every detachment. Filters: phase (command|movement|shooting|charge|fight|end), turn (yours|opponents — 'either' strats always included), now=true (current phase and turn for that side), tags (offensive|defensive|utility, any-of), query (words matched in name/when/target/effect, e.g. 'AP', 'mortal', 'reserves'). One line each: name, CP, detachment, phases, turn, tags, WHEN, TARGET, effect.", inputSchema: { type: "object", properties: { game_id: GAME, unit: UNIT, side: SIDE, faction: { type: "string", description: "the content's faction key, e.g. from get_datasheet" }, detachment: { type: "string" }, phase: { type: "string", enum: ["command", "movement", "shooting", "charge", "fight", "end"] }, turn: { type: "string", enum: ["yours", "opponents"] }, now: { type: "boolean" }, tags: { type: "array", items: { type: "string", enum: ["offensive", "defensive", "utility"] } }, query: { type: "string" }, limit: { type: "integer", minimum: 1, maximum: 100 } } } },
  { name: "send_message", description: "Post a chat message to the game table (shown to the player)", inputSchema: { type: "object", properties: { game_id: GAME, text: { type: "string" }, side: SIDE }, required: ["game_id", "text"] } },
  { name: "get_battlefield", description: "Saved game state (large), with only the last 20 log entries. Prefer get_turn_brief. include_map adds terrain/objective geometry.", inputSchema: { type: "object", properties: { game_id: GAME, include_map: { type: "boolean" } }, required: ["game_id"] } },
  { name: "get_unit", description: "Full record for one unit", inputSchema: { type: "object", properties: { game_id: GAME, unit: UNIT }, required: ["game_id", "unit"] } },
  { name: "propose_move", description: "Stage one unit move (prefer propose_changes for several).", inputSchema: { type: "object", properties: { game_id: GAME, keep_pending: KEEP, unit: UNIT, x: { type: "number" }, y: { type: "number" }, rotation: { type: "number" }, route: { type: "array", items: CORNER, description: "corners the unit's centre takes between its start and x/y, as [x, y] pairs ([x, y, angle] to face angle there)" }, model_routes: { type: "array", items: { type: "array", items: CORNER }, description: "each model's own corners ([x, y], or [x, y, angle] for its facing there), instead of route" }, tidy: { type: "boolean", description: "default true: nudge the models off overlaps, terrain and illegal engagement, keeping your positions where legal" }, note: { type: "string" } }, required: ["game_id", "unit", "x", "y"] } },
  { name: "propose_location", description: "Stage embark, disembark, reserves, drop in, quick arrival or deploy reserves.", inputSchema: { type: "object", properties: { game_id: GAME, keep_pending: KEEP, unit: UNIT, action: { type: "string", enum: ["embark", "disembark", "reserves", "drop in", "quick arrival", "deploy reserves"] }, transport_id: { type: "string" }, x: { type: "number" }, y: { type: "number" }, disembark: { type: "number" }, enemy: { type: "number" }, edge: { type: "number" } }, required: ["game_id", "unit", "action"] } },
  { name: "propose_deployment", description: "Stage initial deployment (deploy/reserves/embark) for an undeployed unit.", inputSchema: { type: "object", properties: { game_id: GAME, keep_pending: KEEP, unit: UNIT, action: { type: "string", enum: ["deploy", "reserves", "embark"] }, x: { type: "number" }, y: { type: "number" }, rotation: { type: "number" }, models: { type: "array", items: { type: "object" } }, transport_id: { type: "string" } }, required: ["game_id", "unit", "action"] } },
  { name: "withdraw_proposal", description: "Take back your pending proposal(s) so the player no longer sees them: one by proposal_id, or all of yours in the game. A new proposal already replaces your earlier pending ones (unless keep_pending), so use this only to cancel without proposing again.", inputSchema: { type: "object", properties: { game_id: GAME, proposal_id: { type: "string" } }, required: ["game_id"] } },
  { name: "commit_move", description: "Resolve your pending proposal the way the player said in this conversation: approved=true commits it to the game, approved=false rejects it. Call it ONLY after the player explicitly says approve or reject for this proposal; never from silence or your own judgement. expected_revision is the game revision you last saw (based_on_revision from the proposal, or revision from get_events_since / get_turn_brief): if the game has moved on, or an approval is for a proposal made before the latest revision, nothing changes and the error says what to do. Resolving a proposal again the same way returns the earlier outcome (already_resolved); the other way is refused.", inputSchema: { type: "object", properties: { proposal_id: { type: "string" }, approved: { type: "boolean", description: "true: the player said approve; false: the player said reject" }, expected_revision: { type: "integer", description: "The game revision you believe is current" } }, required: ["proposal_id", "approved", "expected_revision"] } },
  { name: "create_game", description: "Create a new game on a verified map with undeployed units; it starts at deployment, with no Muster", inputSchema: { type: "object", properties: { name: { type: "string" }, map_id: { type: "string" }, units: { type: "array", items: { type: "object", required: ["id", "name", "side", "move", "models"] } }, setup: { type: "object" } }, required: ["name", "map_id", "units", "setup"] } },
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
// CPU per call: the edge function's limit, and what a plan may use of it (the rest is for reading the game and answering).
// A freshly booted worker is charged more CPU than the plan's own running time (its compiler and memory clean-up run
// alongside): a 1.5 s plan was stopped at the limit, and a 1.2 s one once, so a plan has at most 1 s.
const CPU_LIMIT_MS = 2000, PLAN_MARGIN_MS = 300, PLAN_MIN_MS = 200, PLAN_MAX_MS = 1000;
// A plan that runs out of time can be carried on this many times, with a token that names where it got to.
const PLAN_CONTINUATIONS = 3;
const planToken = (t: unknown) => btoa(String.fromCharCode(...new TextEncoder().encode(JSON.stringify(t)))).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
// A reach grid as text: its numbers as JSON, then its typed arrays (and, for a search cut short, the search's own),
// widest first so each stays aligned, gzipped, as base64.
const b64 = (bytes: Uint8Array) => { let out = ""; for (let i = 0; i < bytes.length; i += 0x8000) out += String.fromCharCode(...bytes.subarray(i, i + 0x8000)); return btoa(out); };
const unb64 = (text: string) => Uint8Array.from(atob(text), (c) => c.charCodeAt(0));
const pipe = async (bytes: Uint8Array, stream: any) => new Uint8Array(await new Response(new Blob([bytes]).stream().pipeThrough(stream)).arrayBuffer());
const TYPED: Record<string, any> = { Float64Array, Int32Array, Uint8Array };
const gridToText = async (grid: any) => {
  const arrays: [string, any][] = [], meta: any = {};
  const walk = (o: any, path: string) => {
    for (const [k, v] of Object.entries(o)) {
      if (ArrayBuffer.isView(v)) arrays.push([path + k, v]); else if (v && typeof v === "object") walk(v, path + k + ".");
      else if (!path) meta[k] = v;
    }
  };
  walk(grid, "");
  arrays.sort((a, b) => b[1].BYTES_PER_ELEMENT - a[1].BYTES_PER_ELEMENT);
  const bytes = new Uint8Array(arrays.reduce((t, [, v]) => t + v.byteLength, 0));
  let at = 0;
  meta.arrays = arrays.map(([name, v]) => { bytes.set(new Uint8Array(v.buffer, v.byteOffset, v.byteLength), at); at += v.byteLength; return [name, v.constructor.name, v.length]; });
  return JSON.stringify(meta) + "\n" + b64(await pipe(bytes, new CompressionStream("gzip")));
};
const gridFromText = async (text: string) => {
  const cut = text.indexOf("\n"), { arrays, ...grid } = JSON.parse(text.slice(0, cut));
  const bytes = await pipe(unb64(text.slice(cut + 1)), new DecompressionStream("gzip")), buf = bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength);
  let at = 0;
  for (const [name, type, n] of arrays) {
    const T = TYPED[type], v = new T(buf, at, n), keys = name.split(".");
    at += n * T.BYTES_PER_ELEMENT;
    let o = grid;
    for (const k of keys.slice(0, -1)) o = o[k] ??= {};
    o[keys.at(-1)] = v;
  }
  return grid;
};
const readPlanToken = (token: string, tool: string, game: string) => {
  let t: any;
  try { t = JSON.parse(new TextDecoder().decode(Uint8Array.from(atob(String(token).replace(/-/g, "+").replace(/_/g, "/")), (c) => c.charCodeAt(0)))); } catch { t = null; }
  if (!t || t.v !== 1 || t.tool !== tool || t.game !== game || !t.p) throw Error("This continue token is not from " + tool + " in this game");
  return t;
};

Deno.serve(async (req) => {
  if (req.method === "OPTIONS") return j({});
  if (req.method === "GET") return j({ name: "grim-dark-battles-mcp", status: "ready", version: "0.2.0" });
  if (req.method !== "POST") return j({ error: "Method not allowed" }, 405);
  const auth = req.headers.get("authorization") || "";
  if (!auth.startsWith("Bearer ")) return j({ error: "Bearer user access token required" }, 401);
  // The edge function may spend 2 s of CPU per call; waiting on the database doesn't count. This call's CPU so far is
  // its time less the time spent waiting (one wait at a time, however many requests are in flight).
  const started = performance.now();
  let waited = 0, waiting = 0, waitFrom = 0;
  const wait = async <T>(p: Promise<T>): Promise<T> => {
    if (waiting++ === 0) waitFrom = performance.now();
    try { return await p; } finally { if (--waiting === 0) waited += performance.now() - waitFrom; }
  };
  const cpuSoFar = () => performance.now() - started - waited - (waiting ? performance.now() - waitFrom : 0);
  const api = async (path: string, init: RequestInit = {}) => {
    const r = await wait(fetch(URL_BASE + "/rest/v1/" + path, { ...init, headers: { apikey: PUBLIC_KEY, authorization: auth, "content-type": "application/json", prefer: "return=representation", ...(init.headers || {}) } }));
    const raw = await wait(r.text());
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
    const traced = await api("battlefield_map_features?map_id=eq." + key + "&select=feature_id,feature_type,geometry&limit=2000");
    // Terrain placed from the catalogue; the traced outlines stand if the catalogue or placements can't be read.
    let features = traced;
    try {
      const [catalogue, placements] = await Promise.all([api("terrain_catalogue?select=*"), api("battlefield_map_placements?map_id=eq." + key + "&select=*&limit=2000")]);
      features = E.placeTerrain(catalogue, placements, traced);
    } catch (e) { console.warn("terrain placements unavailable for " + mapId + "; using traced terrain:", (e as Error).message); features = traced; }
    // terrain_ids: the names the board's Terrain IDs layer shows (A13 = area logical-13, F10 = piece layer-10).
    const m = { map: maps[0], features, terrain_ids: E.terrainLabels(features).map((t: any) => ({ ...t, x: Math.round(t.x * 10) / 10, y: Math.round(t.y * 10) / 10 })) };
    mapCache.set(mapId, m);
    return m;
  };
  const loadGame = async (id: string) => {
    if (!id) throw Error("game_id required");
    const rows = await api("tabletop_games?id=eq." + encodeURIComponent(id) + "&select=id,name,revision,state");
    if (rows.length !== 1) throw Error("Game not found or access denied");
    const g = rows[0];
    E.checkState(g.state);
    E.upgradeState(g.state);
    ctxGame = g;
    // Fill W/OC/keywords and footprints from datasheets so damage, objective control and distances are right even
    // before the app has done it. Footprints follow the datasheet every time, so a corrected size reaches saved games
    // (a size the player set on the unit is kept).
    if (g.state.units.length) {
      const sheets = E.correctSheets(await allSheets(), g.state.datasheetFixes); // this game's corrections laid over the catalog
      E.useDatasheets(sheets); // models' stats are looked up in these (E.modelView, E.maxWounds)
      for (const u of g.state.units) E.applyDatasheet(u, E.matchDatasheet(u, sheets));
      for (const u of g.state.units) if (E.isOnTable(u) && u.models?.length === 1) E.recentreUnit(u); // a lone model is the unit: report its position
    }
    return g;
  };
  const loadNotes = async (gid: string) => api("tabletop_agent_notes?game_id=eq." + encodeURIComponent(gid) + "&select=id,side,text,phases,tools,units,turns,updated_at&order=created_at.asc").catch(() => []);
  let briefWarnings: any[] = []; // set by the brief, read by the readme it is wrapped in
  let proposedState: any = null; // the game as the AI's proposal leaves it: its readme is for the phase it ends in
  const finish = async (v: any) => {
    let readme: string[] = [];
    try {
      const gid = a.game_id || v?.game_id;
      let state = proposedState || ctxGame?.state || null;
      // Deployment guidance needs the units (who has placed what), not just the turn and setup.
      if (!state && gid) { const rows = await api("tabletop_games?id=eq." + encodeURIComponent(gid) + "&select=state"); if (rows[0]?.state) state = E.upgradeState(rows[0].state); }
      const notes = gid ? (name === "agent_notes" ? v.notes || [] : await loadNotes(gid)) : [];
      const find = (ref: any) => (ctxGame && ref != null ? ctxGame.state.units.find((u: any) => String(u.id) === String(ref) || u.name === ref) : null);
      const refs = [a.unit, a.attacker, a.target, a.unit_id, ...(Array.isArray(a.changes) ? a.changes.map((c: any) => c.unit) : [])].filter((x) => x != null);
      const touched = refs.map(find).filter(Boolean);
      const side = a.side || (a.attacker != null ? find(a.attacker)?.side : null) || touched[0]?.side || notes.find((n: any) => n.side)?.side || null;
      let cpOffers: any[] = [];
      if (state && side && ["get_turn_brief", "propose_changes"].includes(name)) cpOffers = (await cpOffersFor(state, side).catch(() => [])).filter((o: any) => !o.auto);
      readme = E.buildReadme({ tool: name, state, side, notes, cpOffers, warnings: name === "get_turn_brief" ? briefWarnings : [], units: [...touched.map((u: any) => u.name), ...refs.filter((r) => typeof r === "string")] });
    } catch { /* guidance is best-effort */ }
    const body = Array.isArray(v) ? { items: v, readme } : v && typeof v === "object" ? { ...v, readme } : { value: v, readme };
    return j({ jsonrpc: "2.0", id: msg.id, result: { content: [{ type: "text", text: JSON.stringify(body) }] } });
  };
  let sheetRows: any[] | null = null;
  const allSheets = async () => sheetRows ??= await api("datasheets?edition=eq.11&select=faction,slug,name,base,profiles,ranged,melee,keywords,faction_keywords&limit=1000").catch(() => []);
  // Content documents (army/detachment rules and the core glossary; unit abilities), read from the database. A read that
  // finds no row is an empty document (there is no such content); a read that fails is an error the tool reports, never
  // an empty library, since a tool would then answer without rules that apply.
  const RULES_FREE = new Set(["list_games", "list_maps", "get_map", "create_game", "send_message", "agent_notes", "withdraw_proposal", "list_secondary_missions"]);
  const EMPTY_DOC: Record<string, any> = { rules: { factions: {}, detachments: {}, core: [] }, abilities: { units: {} } };
  const docs = new Map<string, any>();
  const contentDoc = async (key: "rules" | "abilities") => {
    if (!docs.has(key)) {
      let rows: any[];
      try { rows = await api("content_documents?key=eq." + key + "&select=body&limit=1"); } catch { throw Error("Rules didn't load; try again"); }
      docs.set(key, rows?.[0]?.body || EMPTY_DOC[key]);
    }
    return docs.get(key);
  };
  let stratRows: any[] | null = null;
  const allStrats = async () => stratRows ??= await api("stratagems?edition=eq.11&select=faction,detachment,name,cp,phases,turn,target_any,target_none,tags,when_text,target_text,summary&limit=2000").catch(() => []);
  const unitOf = (state: any, ref: any) => { const u = E.findUnit(state, ref); if (!u) throw Error("Unit not found: " + ref); return u; };
  const sheetCache = new Map<string, any>();
  const datasheetFor = async (u: any) => {
    const key = u.datasheet || String(u.name || "").replace(/\s*(\d+|×\s*\d+|x\s*\d+|—.*)$/i, "").trim();
    const fixed = (d: any) => (d ? E.correctSheets([d], ctxGame?.state?.datasheetFixes)[0] : d);
    if (sheetCache.has(key)) return fixed(sheetCache.get(key));
    let rows = await api("datasheets?edition=eq.11&slug=eq." + encodeURIComponent(key) + "&limit=1").catch(() => []);
    if (!rows.length) rows = await api("datasheets?edition=eq.11&name=ilike." + encodeURIComponent(key) + "&limit=1").catch(() => []);
    if (!rows.length) rows = await api("datasheets?edition=eq.11&name=ilike." + encodeURIComponent("*" + key.split(" ").slice(0, 2).join(" ") + "*") + "&limit=1").catch(() => []);
    const ds = rows[0] || null;
    sheetCache.set(key, ds);
    return fixed(ds);
  };
  /** Every rule that applies to a unit (its own and its attached units', army, detachment), tagged: what search_rules lists. */
  const rulesForUnit = async (state: any, u: any) => {
    const group = (() => { try { return E.attachedGroup(state, u); } catch { return [u]; } })();
    const sheets = (await Promise.all(group.map((x: any) => datasheetFor(x)))).filter(Boolean);
    const faction = sheets[0] ? E.stratFaction(sheets[0]) : E.sideFaction(state, u.side);
    const detachment = E.playerSetup(state, u.side).detachment || null;
    return E.rulesForUnit({ rules: await contentDoc("rules"), strats: [], abilities: (await contentDoc("abilities")).units || {} }, sheets, { detachment, faction });
  };
  /** A side's rules library and sheet lookup for the CP rules (read once per request): the datasheets of its units are read first, since the lookup is synchronous. */
  const cpLibs = new Map<string, Promise<any>>();
  const cpLibFor = (state: any, side: string) => {
    if (!cpLibs.has(side)) cpLibs.set(side, (async () => {
      // Every unit of the side, destroyed ones too: a later state in the same request may have one back (sideCpRules skips the destroyed).
      const units = state.units.filter((u: any) => u.side === side);
      const sheets = new Map(await Promise.all(units.map(async (u: any) => [u.id, [await datasheetFor(u)].filter(Boolean)] as [any, any[]])));
      return { lib: { rules: await contentDoc("rules"), abilities: (await contentDoc("abilities")).units || {} }, sheetsOf: (u: any) => sheets.get(u.id) || [] };
    })());
    return cpLibs.get(side)!;
  };
  const cpOffersFor = async (state: any, side: string) => {
    if (state?.turn?.phase !== "command") return [];
    const { lib, sheetsOf } = await cpLibFor(state, side);
    return E.commandCpOffers(state, side, lib, sheetsOf);
  };
  /** The cp changes an advance into a command phase carries: what both armies' rules surely grant (the app adds the same).
      A scratch copy follows the batch, each change applied once, to see which advances enter a command phase. */
  const withCommandCp = async (state: any, changes: any[], opts: any) => {
    const out = [...changes];
    if (!out.some((c) => E.isPhaseAdvance(c))) return out;
    const probe = structuredClone(state);
    let done = 0;
    for (let i = 0; i < out.length; i++) {
      if (!E.isPhaseAdvance(out[i])) continue;
      await applyChanges(probe, out.slice(done, i + 1), opts);
      done = i + 1;
      if (probe.turn?.phase !== "command") continue;
      const extra: any[] = [];
      for (const side of E.SIDES) for (const o of await cpOffersFor(probe, side)) if (o.auto) extra.push({ op: "cp", side, delta: o.cp, reason: o.rule.name, source: "rule", rule: o.rule.name, key: o.key });
      if (extra.length) { await applyChanges(probe, extra, opts); out.splice(i + 1, 0, ...extra); i += extra.length; done = i + 1; }
    }
    return out;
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
  // The AI proposes nothing while the players muster; checked before any change is, so this is the refusal it gets.
  const notInMuster = (game: any) => { if (E.musterActive(game.state)) throw Error("Muster happens at the table: the players pick armies and the map in the app before deployment"); return game; };
  const propose = async (game: any, next: any, note: string) => {
    notInMuster(game);
    // A new proposal revises the AI's earlier ones: they are withdrawn unless the AI asked to keep them.
    if (!a.keep_pending) await withdraw(game.id);
    // Log the AI's moves and placements, mark every entry it added as the AI's, and keep its note with them. Each unit's
    // warnings go on its entry for this phase, so they can be read once the phase is over (left as they were when the
    // warnings can't be worked out).
    let rows: any;
    try { const { m, ctx } = await terrainFor(next); rows = await tableWarnings(next, m, ctx); } catch (e) { console.warn("warnings", e); }
    E.recordSave(game.state, next, { by: "ai", note: String(note || "AI proposal").split(" · ⚠")[0], warnings: rows });
    proposedState = next;
    const p = await api("tabletop_proposals", { method: "POST", body: JSON.stringify({ game_id: game.id, based_on_revision: game.revision, proposed_state: next, note: String(note || "AI proposal").slice(0, 500) }) });
    return p[0];
  };

  let secondaryCards: any[] | null = null;
  const secondaryCatalog = async () => (secondaryCards ??= await api("mission_secondary_catalog?edition=eq.11&select=mission_name,fixed_available"));
  /** The proposal note's part for the units the tidy nudged. */
  const tidiedNote = (t: any[]) => (t.length ? " · tidied " + t.map((x: any) => x.unit + " (" + x.nudged + " nudged)").join(", ") : "");
  const opOf = (c: any) => c?.type ?? c?.op;
  /** A D6 the AI can't fish for: the same for the same game, revision, unit, kind of roll and occurrence in the batch
      (FNV-1a of those), so proposing again on the same revision rolls the same. */
  const serverD6 = (key: string) => {
    let h = 0x811c9dc5;
    for (let i = 0; i < key.length; i++) { h ^= key.charCodeAt(i); h = Math.imul(h, 0x01000193); }
    return 1 + ((h >>> 0) % 6);
  };
  /** The changes with their Advance dice settled, before anything applies, so each change records its die and who
      supplied it (rolledBy: "server" when the server rolled it, "ai" when the AI gave `roll`). An advance with
      `reroll: true` is followed by its re-roll. A re-roll's `via` must be "stratagem" (1 CP) or the name of one of the
      unit's own rules that re-roll Advance rolls; left out, it is that rule when the unit has exactly one. A unit
      advances at most once in a batch, and not at all when it has already advanced in the state the proposal is based
      on, so a later proposal can't roll fresh dice for it. `seed` is the game and the revision the proposal is based on. The AI's own
      rolledBy is ignored. */
  const resolveRolls = async (state: any, input: any[], seed: string) => {
    const seen = new Map<string, number>(), advanced = new Set<string>();
    const out: any[] = [];
    for (const [i, c0] of input.entries()) {
      const op = opOf(c0);
      if (op !== "advance" && op !== "advance_reroll") { out.push(c0); continue; }
      const where = "#" + (i + 1) + " " + op + (c0?.unit != null ? " " + c0.unit : "") + ": ";
      const u = E.findUnit(state, c0?.unit);
      const uid = String(u?.id ?? c0?.unit);
      const die = (kind: string) => { const n = seen.get(uid + kind) ?? 0; seen.set(uid + kind, n + 1); return serverD6([seed, uid, kind, n].join("|")); };
      const via = async (given: any) => {
        const own = u ? E.advanceRerollRules(await rulesForUnit(state, u)).map((r: any) => String(r.name)) : [];
        const names = [...new Set(own)], unitName = u?.name ?? String(c0?.unit);
        if (given != null && given !== "") {
          if (String(given) === "stratagem" || names.includes(String(given))) return String(given);
          throw Error(where + String(given) + " is not a rule of " + unitName + " that re-rolls Advance rolls" + (names.length ? " (its rules: " + names.join(", ") + ")" : "") + "; use via: stratagem (1 CP)");
        }
        if (names.length === 1) return names[0];
        if (!names.length) throw Error(where + unitName + " has no rule that re-rolls Advance rolls; use via: stratagem (1 CP)");
        throw Error(where + unitName + " has several rules that re-roll Advance rolls: name one in via (" + names.join(", ") + "), or stratagem (1 CP)");
      };
      const { rolledBy: _ignored, ...c } = c0;
      if (c.roll == null) { c.roll = die(op); c.rolledBy = "server"; } else c.rolledBy = "ai";
      if (op === "advance_reroll") { c.via = await via(c.via); out.push(c); continue; }
      if (u && E.hasEffect(u, "Advanced")) throw Error(where + u.name + " has already advanced this turn; use advance_reroll (once) to re-roll");
      if (advanced.has(uid)) throw Error(where + "a unit advances once in a proposal");
      advanced.add(uid);
      const { reroll, via: rv, ...adv } = c;
      out.push(adv);
      if (reroll === true) out.push({ op: "advance_reroll", unit: c.unit, roll: die("advance_reroll"), rolledBy: "server", via: await via(rv) });
    }
    return out;
  };

  /** Apply changes (engine actions) to a game state in place, with the map, terrain and catalogs the engine needs.
      Each unit moved, piled in, consolidated or arriving is then tidied
      (E.tidyUnit, unless the change says tidy: false) before the next phase change, keeping every model where the AI
      put it where that is legal; only a full solution is applied, as the AI's fix_unit.
      Returns { warnings, applied, tidied: [{ unit, nudged }] }. Throws on hard errors. */
  const applyChanges = async (state: any, input: any[], opts: any = {}) => {
    const { m, ctx } = await terrainFor(state);
    for (const [i, c] of input.entries()) { const t = opOf(c); if (!E.AGENT_ACTIONS.includes(t)) throw Error("#" + (i + 1) + " " + t + (c?.unit != null ? " " + c.unit : "") + ": unknown op"); }
    const changes = input; // propose_changes settles the Advance dice first (resolveRolls)
    const needsCatalog = changes.some((c: any) => opOf(c) === "secondary");
    const TIDIED = ["move", "pile_in", "consolidate", "location"];
    // The rules that lift a move's checks come from the same library find_targets and search_rules read, as the board's would.
    const moving = new Set<any>();
    for (const c of changes) if ((TIDIED.includes(opOf(c)) || opOf(c) === "fix_unit") && c.unit != null) { const u = E.findUnit(state, c.unit); if (u) for (const v of E.unitMembers(state, u)) moving.add(v.id); }
    const ruleMap = new Map<any, any[]>();
    for (const id of moving) ruleMap.set(id, await rulesForUnit(state, E.findUnit(state, id)));
    const world = { map: m, terrain: ctx, secondaries: needsCatalog ? await secondaryCatalog() : undefined, rules: (u: any) => ruleMap.get(u.id) ?? [] };
    // A proposal's journal is the AI's changes in it, on top of the saved state. The changes apply in segments, each
    // ending at a phase change, so a unit is tidied in the phase it moved in.
    let next = E.startJournal(state), warnings: string[] = [];
    const applied: any[] = [], tidied: any[] = [];
    const zoneOf = (u: any) => { const role = E.sideRole(next.setup, u.side); return role && m?.features ? E.deploymentZone(m.features, role) : null; };
    // An error names its change by its place in the whole list, not in its segment.
    const applyFrom = (at: number, list: any[]) => {
      try { return E.applyAll(next, list, world, { by: "ai", ...opts }); }
      catch (e) { const msg = String((e as Error)?.message ?? e); throw Error(msg.replace(/^#(\d+) /, (_: string, n: string) => "#" + (Number(n) + at) + " ")); }
    };
    for (let i = 0; i < changes.length;) {
      let j = i;
      while (j < changes.length && opOf(changes[j]) !== "phase") j++;
      const seg = changes.slice(i, j); // the changes up to the next phase change, which follows them
      const r = applyFrom(i, seg);
      next = r.state; warnings.push(...r.warnings); applied.push(...r.applied);
      // Each unit once, as its last change in the segment says (tidy: false there leaves it as given).
      const last = new Map<string, any>();
      for (const c of seg) {
        if (!TIDIED.includes(opOf(c)) || c.unit == null) continue;
        const u = E.findUnit(next, c.unit);
        if (!u || u.locationState !== "deployed") continue;
        const root = E.unitMembers(next, u)[0];
        last.delete(String(root.id)); last.set(String(root.id), { c, root });
      }
      for (const { c, root } of last.values()) {
        if (c.tidy === false) continue;
        const members = E.unitMembers(next, root);
        // A move over its allowance stands only because the AI allowed the overrun: a tidy would pull it back.
        if (members.some((v: any) => { const al = E.allowance(v); return al != null && Number(v.moveCost) > al + 1e-6; })) continue;
        const keep = new Set<string>(members.flatMap((v: any) => (v.models || []).map((mm: any, k: number) => v.id + ":" + (mm?.mid ?? k + 1))));
        const t = E.tidyUnit(next, root.id, ctx, { rulesOf: (v: any) => ruleMap.get(v.id) ?? [], zoneOf, keep });
        if (!t) continue;
        let f: any;
        try { f = E.applyAll(next, [{ type: "fix_unit", unit: root.id, positions: t.positions }], world, { by: "ai" }); }
        catch (e) { warnings.push(members.map((v: any) => v.name).join(" + ") + ": not tidied (" + String((e as Error)?.message ?? e) + "); positions as given"); continue; }
        next = f.state;
        tidied.push({ unit: members.map((v: any) => v.name).join(" + "), nudged: t.nudged });
        // A full solution leaves the unit with no overlaps and in coherency: those warnings from before the tidy no longer
        // hold. Its other lines stay (a tidy leaves a leg it didn't make alone). A name another unit on the table shares
        // can't tell whose line it is, so those stay too.
        const named = (n: string) => next.units.filter((v: any) => v.name === n && E.isOnTable(v)).length === 1;
        const names = members.map((v: any) => String(v.name)).filter(named);
        warnings = warnings.filter((w: string) => !names.some((n) => w.startsWith(n + " overlaps ") || w.startsWith(n + " coherency") || w.endsWith(" overlaps " + n)));
      }
      if (j < changes.length) { const r2 = applyFrom(j, [changes[j]]); next = r2.state; warnings.push(...r2.warnings); applied.push(...r2.applied); }
      i = j + 1;
    }
    for (const k of Object.keys(state)) delete state[k];
    Object.assign(state, next);
    return { warnings, applied, tidied };
  };

  // Every unit's warnings, both sides. The move rows need the map and the units' rules; when either fails to load the
  // coherency and deployment rows still stand. When the warnings can't be worked out at all there are none, and the
  // brief stands.
  const warningsFor = async (s: any, m: any, ctx: any) => {
    try { return await tableWarnings(s, m, ctx); } catch (e) { console.warn("warnings", e); return []; }
  };
  const tableWarnings = async (s: any, m: any, ctx: any) => {
    const zoneOf = (u: any) => { const role = E.sideRole(s.setup, u.side); return role && m?.features ? E.deploymentZone(m.features, role) : null; };
    const ruleMap = new Map<any, any[]>(), failed = new Set<any>();
    if (m) await Promise.all(s.units.filter((u: any) => u.locationState !== "destroyed" && E.awayFromStart(u)).map(async (u: any) => {
      try { ruleMap.set(u.id, await rulesForUnit(s, u)); } catch { failed.add(u.id); } // this unit's move can't be checked: no move row for it
    }));
    const rows = E.unitWarnings(s, { ctx: m ? ctx : null, rulesOf: (u: any) => ruleMap.get(u.id) ?? [], zoneOf });
    return rows.filter((r: any) => r.kind !== "move" || !r.units.some((id: any) => failed.has(id)));
  };

  const brief = async (game: any, side?: string) => {
    const s = game.state, { m, ctx } = await terrainFor(s);
    const warnings = briefWarnings = await warningsFor(s, m, ctx);
    const objectives = E.objectivesFromFeatures(m?.features || []);
    const oc = objectives.length ? E.objectiveControl(s, objectives) : null;
    const pending = await api("tabletop_proposals?game_id=eq." + game.id + "&status=eq.pending&select=id,note,based_on_revision&order=created_at.asc").catch(() => []);
    const me = side || s.turn.active;
    // A leader and its bodyguard are one unit: listed once, under the bodyguard, with the leaders as `attached`.
    const army = (sd: string) => s.units.filter((u: any) => u.side === sd && u.locationState !== "destroyed" && E.unitMembers(s, u)[0]?.id === u.id).map((u: any) => {
      const sum: any = E.unitSummary(u), rest = E.unitMembers(s, u).filter((v: any) => v.id !== u.id);
      if (rest.length) { sum.unit = [u, ...rest].map((v: any) => v.name).join(" + "); sum.attached = rest.map((v: any) => E.unitSummary(v)); }
      return sum;
    });
    // In your Movement phase each of your units lists the rules that let it re-roll an Advance roll, when it has any.
    const withAdvanceRerolls = async (list: any[]) => {
      if (s.turn?.phase !== "movement" || s.turn?.active !== me) return list;
      await Promise.all(list.map(async (sum: any) => {
        try {
          const names = E.advanceRerollRules(await rulesForUnit(s, E.findUnit(s, sum.id))).map((r: any) => r.name);
          if (names.length) sum.advance_rerolls = [...new Set(names)];
        } catch { /* rules didn't load: nothing listed */ }
      }));
      return list;
    };
    return {
      game: game.name, revision: game.revision, map: s.map_id || null, setup: s.setup,
      turn: { ...s.turn, yourTurn: s.turn.active === me }, you: me, armies: Object.fromEntries(E.SIDES.map((x) => [x, E.sideName(s, x)])),
      muster: (() => { if (!E.musterActive(s)) return undefined; const m = E.musterStatus(s, []); return { armies: m.armies, map: m.map, ready: m.ready }; })(),
      deployment: (() => { const d = E.deploymentStatus(s); if (!d.active) return undefined; const nm = (id: any) => s.units.find((u: any) => u.id === id)?.name; return { attacker: d.attacker, defender: d.defender, next: d.next, yourTurnToPlace: d.next === me, done: d.done, placements: d.placed, remaining: Object.fromEntries(E.SIDES.map((x) => [x, d.remaining[x].map(nm)])), inReserves: Object.fromEntries(E.SIDES.map((x) => [x, d.reserves[x].map(nm)])) }; })(),
      score: Object.fromEntries(E.SIDES.map((x) => [x, { vp: E.vpTotal(s.score[x]), primary: s.score[x].primary, secondary: s.score[x].secondary, cp: s.score[x].cp, secondaries: s.score[x].secondaries }])),
      cp: await (async () => {
        const numbers = Object.fromEntries(E.SIDES.map((x) => { const c = E.cpStatus(s, x); return [x, { cp: c.cp, gained: c.gained, cap: c.cap, held: c.held, room: c.room }]; }));
        try {
          const { lib, sheetsOf } = await cpLibFor(s, me);
          const offers = await cpOffersFor(s, me);
          return {
            ...numbers,
            offers: offers.map((o: any) => ({ rule: o.rule.name, source: o.rule.source, cp: o.cp, key: o.key, auto: o.auto, reason: o.reason, ...(o.when ? { when: o.when } : {}) })),
            // Rules that change stratagem costs, this army's and the opponent's (marked): reminders, nothing is enforced.
            costReminders: (await Promise.all(E.SIDES.map(async (x: string) => {
              const l = x === me ? { lib, sheetsOf } : await cpLibFor(s, x);
              return E.sideCpRules(s, x, l.lib, l.sheetsOf).map((r: any) => ({ r, c: E.cpCostRule(r) })).filter((y: any) => y.c)
                .map((y: any) => ({ rule: y.r.name, source: y.r.source, text: y.c.text, ...(x === me ? {} : { side: x, opponent: true }) }));
            }))).flat(),
          };
        } catch { return { ...numbers, offers: [], costReminders: [] }; } // rules or datasheets didn't load: the numbers still stand
      })(),
      warnings,
      prompts: E.phasePrompts(s),
      yours: await withAdvanceRerolls(army(me)), enemy: army(E.otherSide(me)),
      destroyed: s.units.filter((u: any) => u.locationState === "destroyed").map((u: any) => u.side + ":" + u.name),
      objectives: oc?.objectives.map((o: any) => ({ id: o.id, kind: o.kind, x: o.x, y: o.y, controller: o.controller, oc: o.oc })),
      threats: E.threatMap(s, me, 2),
      pendingProposals: pending.map((p: any) => ({ id: p.id, note: p.note, stale: Number(p.based_on_revision) !== Number(game.revision) })),
      recent: (s.log || []).slice(-8).map((l: any) => [l.kind, l.name || "", l.label || l.amount || l.delta || ""].filter((x) => x !== "").join(" ")),
    };
  };

  try {
    // Names and keyword effects come from the rules content. Tools that touch no rule don't read it, so they still work
    // when it can't be read; every other tool reads it first and reports a failed read.
    if (name === "get_turn_brief") { try { E.setVocabulary((await contentDoc("rules")).vocabulary); } catch { /* the brief answers without rules; its cp then carries only the numbers */ } }
    else if (!RULES_FREE.has(name)) E.setVocabulary((await contentDoc("rules")).vocabulary);
    if (a.side != null && !E.SIDES.includes(a.side)) throw Error("side must be " + E.SIDES.join(" or ") + ", not " + a.side);
    for (const c of Array.isArray(a.changes) ? a.changes : []) if (c && c.side != null && !E.SIDES.includes(c.side)) throw Error("side must be " + E.SIDES.join(" or ") + ", not " + c.side);
    switch (name) {
      case "list_games": return reply(result(await api("tabletop_games?select=id,name,revision,turn_number,active_side,phase,updated_at&order=updated_at.desc&limit=100")));
      case "get_turn_brief": return reply(result(await brief(await loadGame(a.game_id), a.side)));
      case "get_events_since": {
        const since = Math.floor(Number(a.since_revision) || 0), deadline = Date.now() + Math.min(25, Math.max(0, Number(a.wait_seconds) || 0)) * 1000;
        const gid = encodeURIComponent(String(a.game_id));
        let events: any[] = [], messages: any[] = [], resolved: any[] = [], head: any;
        const sinceRow = await api("tabletop_events?game_id=eq." + gid + "&revision=eq." + since + "&select=created_at,log_seq,turn").then((r: any) => r[0]).catch(() => null);
        const since_ts = sinceRow?.created_at;
        while (true) {
          head = (await api("tabletop_games?id=eq." + gid + "&select=revision,updated_at"))[0];
          if (!head) throw Error("Game not found or access denied");
          const msgQ = "tabletop_messages?game_id=eq." + gid + "&select=id,author,side,body,created_at&order=id.asc&limit=30" + (since_ts ? "&created_at=gt." + encodeURIComponent(since_ts) : "");
          messages = await api(msgQ).catch(() => []);
          if (Number(head.revision) > since || messages.some((x: any) => x.author !== "ai") || Date.now() >= deadline) break;
          await sleep(2000);
        }
        if (Number(head.revision) > since) {
          const rows = await api("tabletop_events?game_id=eq." + gid + "&revision=gt." + since + "&select=revision,action,created_at,change,prior_state,next_state,log_seq,turn,setup&order=revision.asc&limit=20");
          // Most rows hold only their change: its log part gives the entries the revision added or changed (the game as it
          // is now names the units), and its e the events describeChanges gave when it was saved. A game's first save holds
          // the states before and after it, which are compared (unless the state before is in Muster, which has no
          // history); any other keyframe reports its phase change.
          const now = rows.some((r: any) => !r.next_state) ? (await api("tabletop_games?id=eq." + gid + "&select=state"))[0]?.state : null;
          let seq = Number(sinceRow?.log_seq) || 0, turn = sinceRow?.turn ?? null;
          const phaseOnly = (r: any) => E.describeChanges({ turn: turn || {} }, { turn: r.turn ?? {}, setup: r.setup });
          // An undo saves an earlier state again; a redo re-applies one. Say so, so the AI knows a change was taken back.
          // An undo's log lines are the entries it puts back as they were before, so they are marked "restored: ", not new.
          const took = (r: any) => r.action === "undo" ? "The player took back the last change (undo); the changes below reverse it, and log lines marked restored are entries put back as they were." : r.action === "redo" ? "The player re-applied a change they had undone (redo)." : undefined;
          events = rows.map((r: any) => {
            let entries: any[], changes: any[], names: any;
            if (r.prior_state && r.next_state && !E.musterActive(r.prior_state)) { entries = E.revisionEntries(r.prior_state, r.next_state); changes = E.describeChanges(r.prior_state, r.next_state); names = r.next_state; }
            else if (r.next_state) { entries = (r.next_state.log || []).filter((e: any) => !(Number(e.seq) <= seq)); changes = phaseOnly(r); names = r.next_state; }
            else { entries = E.changeEntries(r.change, seq); changes = Array.isArray(r.change?.e) ? r.change.e : phaseOnly(r); names = now; }
            seq = Number(r.log_seq) || seq;
            turn = r.turn;
            return { revision: r.revision, action: r.action, at: r.created_at, note: took(r), log: entries.slice(-20).map((e: any) => (r.action === "undo" ? "restored: " : "") + E.entryText(e, names)), changes: changes.slice(0, 40) };
          });
          resolved = await api("tabletop_proposals?game_id=eq." + gid + "&status=neq.pending&based_on_revision=gte." + since + "&select=id,status,note,resolved_via&order=created_at.desc&limit=10").catch(() => []);
        }
        return reply(result({ revision: Number(head.revision), changed: Number(head.revision) > since, events, proposals: resolved, messages: messages.map((x: any) => ({ from: x.author + (x.side ? ":" + x.side : ""), text: x.body, at: x.created_at })) }));
      }
      case "propose_changes": {
        const game = notInMuster(await loadGame(a.game_id));
        if (!Array.isArray(a.changes) || !a.changes.length) throw Error("changes required");
        const next = structuredClone(game.state);
        // An advance into a command phase also carries the CP the army rules surely grant, as the app would add it.
        // The dice are rolled once, so the command-phase probe and the proposal see the same rolls.
        const opts = { allow_overrun: !!a.allow_overrun };
        const changes = await resolveRolls(game.state, a.changes, game.id + "|" + game.revision);
        const r = await applyChanges(next, await withCommandCp(game.state, changes, opts), opts);
        const rolled = (x: any) => (x.roll != null && x.rolledBy ? ": " + x.roll + (x.rolledBy === "server" ? " (server roll)" : " (AI's dice)") : "");
        const note = (a.note ? a.note + " · " : "") + r.applied.map((x: any) => x.op + (x.unit ? " " + x.unit : "") + rolled(x)).join(", ") + tidiedNote(r.tidied) + (r.warnings.length ? " · ⚠ " + r.warnings.join("; ") : "");
        const p = await propose(game, next, note);
        return reply(result({ proposal_id: p.id, status: "pending", based_on_revision: game.revision, applied: r.applied, tidied: r.tidied, warnings: r.warnings, next: "The player approves or rejects in the app, or tells you (then commit_move with expected_revision=" + game.revision + "). Otherwise call get_events_since(since_revision=" + game.revision + ", wait_seconds=25)." }));
      }
      case "withdraw_proposal": {
        if (!a.game_id) throw Error("game_id required");
        const rows = await withdraw(String(a.game_id), a.proposal_id ? String(a.proposal_id) : undefined);
        return reply(result({ withdrawn: (rows || []).map((r: any) => r.id) }));
      }
      case "propose_move": case "propose_location": case "propose_deployment": {
        const game = notInMuster(await loadGame(a.game_id));
        const change = name === "propose_move" ? { op: "move", unit: a.unit, x: a.x, y: a.y, rotation: a.rotation, route: a.route, model_routes: a.model_routes, tidy: a.tidy } : { op: name === "propose_location" ? "location" : "deploy", ...a };
        const next = structuredClone(game.state);
        const r = await applyChanges(next, [change], { allow_overrun: false });
        if (name === "propose_deployment") {
          const d = E.deploymentStatus(game.state), u = unitOf(game.state, a.unit);
          if (d.active && d.next && u && u.side !== d.next) r.warnings.push("Not " + E.sideName(game.state, u.side) + "'s turn to place: " + E.sideName(game.state, d.next) + " places next");
        }
        const p = await propose(game, next, (a.note || name.replace("propose_", "")) + tidiedNote(r.tidied) + (r.warnings.length ? " · ⚠ " + r.warnings.join("; ") : ""));
        return reply(result({ proposal_id: p.id, status: "pending", based_on_revision: game.revision, applied: r.applied, tidied: r.tidied, warning: r.warnings.join("; ") || undefined }));
      }
      case "plan_move": case "plan_arrival": {
        // A plan cut short hands back a token; called with it, the plan carries on with the arguments it began with.
        const t = a.continue != null ? readPlanToken(a.continue, name, a.game_id) : null;
        const args: any = t ? { ...t.args, game_id: a.game_id } : a;
        if (!t && (args.unit == null || (name === "plan_move" ? args.toward == null : args.method == null))) throw Error(name === "plan_move" ? "plan_move needs unit and toward, or continue" : "plan_arrival needs unit and method, or continue");
        const g = await loadGame(args.game_id);
        if (t && g.revision !== t.rev) throw Error("The game has changed since this plan began: plan again without continue");
        const s = g.state, u = unitOf(s, args.unit), { m, ctx } = await terrainFor(s);
        const idOf = (r: any) => unitOf(s, r).id;
        const target = (t: any) => (t == null || typeof t === "object" ? t : idOf(t));
        const conditions: any = {};
        if (args.hide_from != null) conditions.hide_from = args.hide_from === "enemies" ? "enemies" : (Array.isArray(args.hide_from) ? args.hide_from : [args.hide_from]).map(idOf);
        if (args.must_see != null) conditions.must_see = { ...args.must_see, unit: idOf(args.must_see.unit) };
        if (args.on_objective === true || args.on_objective === false) conditions.on_objective = args.on_objective;
        if (args.cover_from != null) conditions.cover_from = idOf(args.cover_from);
        // The rules that lift a check, for the unit and every unit attached with it, read before the synchronous plan.
        const group = E.attachedGroup(s, u);
        const ruleMap = new Map<any, any[]>();
        for (const v of group) ruleMap.set(String(v.id), await rulesForUnit(s, v));
        // A continued move plan rebuilds the reach grids its earlier calls kept.
        let resume: any = t ? t.p : null;
        if (t?.grids) {
          const rows = await api("tabletop_plan_grids?plan_id=eq." + encodeURIComponent(t.plan) + "&select=idx,data&order=idx");
          if (rows.length !== t.grids) throw Error("This plan's saved grids are gone (kept for an hour): plan again without continue");
          resume = { ...resume, grids: await Promise.all(rows.map((r: any) => gridFromText(r.data))) };
        }
        // The plan gets the CPU the call has left, short of the limit by PLAN_MARGIN_MS for the answer.
        // (The MCP harness sets __PLAN_MAX_MS to plan in thin slices, to try continuing.)
        const most = (globalThis as any).__PLAN_MAX_MS ?? PLAN_MAX_MS;
        const before = cpuSoFar(), budgetMs = Math.round(Math.min(most, Math.max(Math.min(PLAN_MIN_MS, most), CPU_LIMIT_MS - PLAN_MARGIN_MS - before)));
        const opts = { features: m?.features || [], rulesOf: (v: any) => ruleMap.get(String(v.id)) ?? [], conditions, budgetMs };
        const plan: any = name === "plan_move"
          ? E.planMove(s, u.id, target(args.toward), ctx, { ...opts, advanceRoll: args.advance_roll ?? null, resume })
          : E.planArrival(s, u.id, args.method, ctx, { ...opts, resume, near: target(args.near), sees: args.sees == null ? null : idOf(args.sees) });
        console.log(`${name}: ${Math.round(before)} ms CPU before planning, ${budgetMs} ms to plan, ${Math.round(cpuSoFar())} ms after`);
        // Changes as propose_changes takes them: op for the engine's type.
        const asOp = (list: any[]) => list.map(({ type, ...c }: any) => ({ op: type, ...c }));
        if (plan.placement?.moves) plan.placement.moves = asOp(plan.placement.moves);
        if (plan.placement?.changes) plan.placement.changes = asOp(plan.placement.changes);
        // Cut short: a token to carry it on, and any reach grids it made kept for that call. Grids no plan can use are
        // deleted: this plan's once it is done, and anyone's older than an hour.
        const n = t?.n ?? 0, more = plan.progress && n < PLAN_CONTINUATIONS, planId = t?.plan ?? crypto.randomUUID();
        const made = (more && plan.progress.grids) || [], kept = more ? plan.progress.gridsFrom ?? 0 : 0;
        // A grid left unfinished last time is replaced by the one carried on from it.
        if (made.length && t?.grids > kept) await api("tabletop_plan_grids?plan_id=eq." + encodeURIComponent(planId) + "&idx=gte." + kept, { method: "DELETE", headers: { prefer: "return=minimal" } });
        if (made.length) await api("tabletop_plan_grids", { method: "POST", headers: { prefer: "return=minimal" }, body: JSON.stringify(await Promise.all(made.map(async (gr: any, k: number) => ({ plan_id: planId, idx: kept + k, data: await gridToText(gr) })))) });
        if (!more && t?.plan) await api("tabletop_plan_grids?plan_id=eq." + encodeURIComponent(t.plan), { method: "DELETE", headers: { prefer: "return=minimal" } }).catch((e: Error) => console.warn("plan grids not deleted (they expire):", e.message));
        if (made.length) await api("tabletop_plan_grids?created_at=lt." + encodeURIComponent(new Date(Date.now() - 3600e3).toISOString()), { method: "DELETE", headers: { prefer: "return=minimal" } }).catch((e: Error) => console.warn("plan grids not deleted (they expire):", e.message));
        if (more) {
          const { game_id: _g, continue: _c, ...rest } = args, { grids: _gr, gridsFrom: _f, ...p } = plan.progress;
          plan.continue = planToken({ v: 1, tool: name, game: args.game_id, rev: g.revision, args: rest, n: n + 1, p, plan: planId, grids: made.length ? kept + made.length : t?.grids ?? 0 });
        }
        delete plan.progress;
        return reply(result({ unit: u.name, ...plan }));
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
        const groupSheets = (await Promise.all(others.map(async (x: any) => ({ sheet: await datasheetFor(x), leading: E.isLeading(g.state, x) })))).filter((x: any) => x.sheet);
        const faction = ds ? E.stratFaction(ds) : E.sideFaction(g.state, u.side);
        const det = E.playerSetup(g.state, u.side).detachment || null;
        const RULES = await contentDoc("rules");
        const armyRules = RULES?.factions?.[faction]?.army || [], detachmentRules = E.detachmentList(det).map((dn: string) => RULES?.detachments?.[faction]?.[dn]).filter(Boolean);
        const conds = E.attackConditions({ weapon: {}, attacker: u, attackerLeading: E.isLeading(g.state, u), target: {}, attackerSheet: ds, melee: false, attackerRules: armyRules, detachmentRules, groupSheets,
          stratagems: E.stratagemsUsedOn(g.state, group.map((x: any) => x.id), await allStrats()), turn: g.state.turn?.started ? g.state.turn : null });
        const attack_rules = conds.map((c: any) => ({ rule: c.source, kind: c.kind, step: c.step, effect: Object.keys(c.effect || {}).length ? c.label.replace(/^[^:]*:\s*/, "").replace(/ — if .*$/, "") : "reminder: the engine can't apply this; read the text", applies: c.on ? true : "if " + (c.when || "it applies"), text: c.summary || undefined }));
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
        // The log is the game's whole history and only grows: send its last entries (get_events_since reads the rest).
        const log = Array.isArray(g.state.log) ? g.state.log : [];
        const out: any = { id: g.id, name: g.name, revision: g.revision, state: { ...g.state, log: log.slice(-20) }, log_entries: log.length,
          log_note: "state.log holds the last " + Math.min(20, log.length) + " of " + log.length + " log entries; get_events_since describes each revision's entries" };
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
        // An approval sends what the proposal changes from the saved game, so the history stores that and not a whole copy
        // (the database refuses it unless the proposal is based on the game's current revision, which is the base here).
        let change = null;
        if (a.approved) {
          const [pr] = await api("tabletop_proposals?id=eq." + encodeURIComponent(String(a.proposal_id)) + "&select=game_id,based_on_revision,proposed_state");
          const [g] = pr ? await api("tabletop_games?id=eq." + encodeURIComponent(String(pr.game_id)) + "&select=revision,state") : [];
          if (pr && g && Number(pr.based_on_revision) === Number(g.revision) && Number(g.revision) === expected) change = E.recordChange(g.state, pr.proposed_state);
        }
        const r = await api("rpc/tabletop_resolve_proposal", { method: "POST", body: JSON.stringify({ p_proposal: String(a.proposal_id), p_approved: a.approved, p_expected_revision: expected, p_via: "chat", p_change: change ?? null }) });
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
        const { muster: _muster, ...setup } = a.setup || {}; // a game made here has no Muster: it starts at deployment
        const state = E.upgradeState({ version: E.STATE_VERSION, board: { width: catalog.map.board_width, height: catalog.map.board_height }, map_id: a.map_id, units, setup });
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
  if (a.phase === "end") a.phase = "end_of_turn"; // the game's End of turn phase is where end-of-turn conditions score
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
