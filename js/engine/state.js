// Engine module: state. Part of the shared engine (no DOM, no network); js/engine.js is the public entry.
import { RULESET } from "../ruleset.js";
import { attachedGroup, maxWounds, modelCarries, modelProfile, sheetOf, statNum, upgradeUnit } from "./datasheets.js";
import { applyFootprints, attachedUnits, modelCenter } from "./geometry.js";
import { label } from "./vocabulary.js";

// Grim Dark Battles shared engine. Pure functions, no DOM, no network.

/** The app's name as players see it, and its short form. */
export const APP_NAME = "Grim Dark Battles";
export const APP_SHORT = "GDB";
// Used by the browser (index.html, js/hud.js) and the MCP edge function (Deno).
// Coordinates are inches from the board's top-left corner. Angles in degrees.

export const ENGINE_VERSION = 2;

/** Engagement range (inches, horizontal). */
export const ENGAGEMENT_RANGE = RULESET.engagementRange;
export const PHASES = RULESET.phases;
export const PHASE_LABEL = { command: "Command", movement: "Movement", shooting: "Shooting", charge: "Charge", fight: "Fight", end: "End of turn" };
export const SIDES = ["p1", "p2"];
export const STATE_VERSION = 2;

/** A saved game this app can open: version 2. Anything else was saved by an older version and is refused. */
export function checkState(state) {
  if (!state || state.version !== STATE_VERSION) throw Error("This game was saved by an older version of the app and can't be opened.");
  return state;
}
/** One player's setup: { role: "attacker"|"defender", detachment, disposition }. */
export const playerSetup = (state, side) => ({ ...(state?.setup?.players?.[side] || {}) });
export function setPlayerSetup(state, side, patch) {
  state.setup ??= {}; state.setup.players ??= {};
  const cur = { ...(state.setup.players[side] || {}), ...patch };
  for (const k of Object.keys(cur)) if (cur[k] == null) delete cur[k];
  state.setup.players[side] = cur;
  return cur;
}
/* ---------- muster: the stage before deployment where each side brings its army and the map is settled ---------- */
/** True while the game is in Muster: it has a muster record that isn't done. */
export const musterActive = (state) => !!state?.setup?.muster && !state.setup.muster.done;
/** True once armies and the map are fixed: Muster is done, or (for a game with no muster record) deployment or the battle has begun. */
export function musterOver(state) {
  const setup = state?.setup || {};
  return setup.muster ? !!setup.muster.done : !!(setup.deploying || setup.deployed || state?.turn?.started);
}
/** The maps the two sides' dispositions allow: `pair` is [side p1's, side p2's] (null when either is missing) and
    `options` the ids of the catalogue maps stored for that pair in either order, by variant. */
export function musterMaps(state, maps = []) {
  const a = playerSetup(state, "p1").disposition, b = playerSetup(state, "p2").disposition;
  if (!a || !b) return { pair: null, options: [] };
  const hit = (m) => (m.disposition_a === a && m.disposition_b === b) || (m.disposition_a === b && m.disposition_b === a);
  const options = (maps || []).filter(hit).sort((x, y) => String(x.variant ?? "").localeCompare(String(y.variant ?? ""))).map((m) => m.id);
  return { pair: [a, b], options };
}
/** Where Muster stands, from the game alone: who has brought an army, the map chosen, and whether it can be finished. */
export function musterStatus(state, maps = []) {
  const armies = { p1: !!state?.rosters?.p1, p2: !!state?.rosters?.p2 };
  const map = state?.setup?.muster?.map ?? null;
  return { active: musterActive(state), armies, map, ...musterMaps(state, maps), ready: armies.p1 && armies.p2 && !!map };
}
/** The `setup.muster` of a new game: empty when the map comes from the lists, else the map is preset. */
export const newMuster = ({ mapId, preset } = {}) => (preset ? { map: { id: mapId ?? null, how: "preset" } } : {});
/** A new game's map choice, made when it is created: "lists" leaves the map to Muster (rolled from the two lists'
    dispositions, or picked when none fits); "" presets a plain board; any other value presets that catalogue map.
    Sets `setup.muster` and `map_id` on the state (changed in place) and returns it. */
export function applyMapChoice(state, choice = "lists") {
  state.setup ??= {};
  const preset = choice !== "lists";
  state.setup.muster = newMuster({ mapId: preset ? choice || null : null, preset });
  if (preset && choice) state.map_id = choice; else delete state.map_id;
  return state;
}

export const OBJECTIVE_RANGE = RULESET.objectiveRange; // fallback only: inches from the marker edge when no terrain area holds the marker
export const OBJECTIVE_MARKER_MM = RULESET.objectiveMarkerMm;
export const PILE_IN = RULESET.pileIn;
/** The kinds of move "Move…" can start; each keys the unit's move entry in the log. */
export const MOVE_MODES = ["move", "advance", "fall_back", "charge", "pile_in", "consolidate", "surge", "reactive", "other"];
// Keywords that may move through solid terrain geometry.
export const CROSS_SOLID = ["INFANTRY", "SWARM", "BEAST", "BEASTS", "MONSTER", "MOBILE"];
/** Keywords that move through a dense terrain piece's walls (11th core rules). */
export const CROSS_DENSE = ["INFANTRY", "BEAST", "BEASTS", "SWARM", "MOBILE"];

const other = (side) => (side === "p1" ? "p2" : "p1");
export { other as otherSide };

/* ---------- state model v2 ---------- */

export const isOnTable = (u) => (u.locationState ?? "deployed") === "deployed";
export const isDestroyed = (u) => u.locationState === "destroyed";
export const unitKeywords = (u) => (u.keywords || []).map((k) => String(k).toUpperCase());

export function defaultTurn(setup = {}) {
  // Attacker goes first unless setup says otherwise.
  const first = setup.firstSide || (setup.players?.p2?.role === "attacker" ? "p2" : "p1");
  return { round: 1, active: first, first, phase: "command", started: false };
}

/** The 11th-edition dispositions an army list names (its primary-mission choice). */
export const DISPOSITIONS = ["Take and Hold", "Purge the Foe", "Disruption", "Reconnaissance", "Priority Assets"];
export const dispositionName = (t) => DISPOSITIONS.find((d) => d.toLowerCase() === String(t || "").trim().toLowerCase()) || null;

export function upgradeState(state) {
  const s = state || {};
  s.units ??= [];
  // Each side's disposition comes from its imported army list unless one was set in the game.
  for (const side of SIDES) {
    const d = dispositionName(s.rosters?.[side]?.mission);
    if (d && !s.setup?.players?.[side]?.disposition) setPlayerSetup(s, side, { disposition: d });
  }
  s.turn ??= defaultTurn(s.setup);
  s.score ??= {};
  for (const side of SIDES) {
    s.score[side] ??= {};
    const sc = s.score[side];
    sc.primary ??= 0;
    sc.secondary ??= 0;
    sc.cp ??= 0;
    sc.secondaries ??= []; // [{name, mode:'fixed'|'tactical', vp, done}]
    sc.history ??= []; // [{round, phase, kind, delta, reason}]
    sc.cpByRound ??= {};
    sc.cpLog ??= []; // [{round, phase, delta, reason, source, rule?, gain}]: every change to CP, newest last
    sc.sheet ??= {};
  }
  s.log ??= [];
  s.obstacles ??= []; // [{id, kind:'solid'|'low', polygon:[[x,y]...], label}]
  for (const u of s.units) upgradeUnit(u);
  s.engine = ENGINE_VERSION;
  return s;
}

/* ---------- movement origins ---------- */

// mode names the kind of move measured from here (move, charge, pile_in, consolidate); it keys the unit's log entry.
export const ROUTE_KEYS = ["routes", "moveCost", "moveCostAt", "moveKind", "moveTicks", "priorRoutes"];
export function resetOrigin(u, mode) {
  if (mode) u.moveMode = mode;
  u.origin = { x: u.x, y: u.y, angle: u.angle ?? 0, models: (u.models || []).map((m) => ({ ...modelCenter(u, m), angle: m.angle ?? 0 })) };
  u.spent = 0;
  u.trail = [];
  for (const k of ROUTE_KEYS) delete u[k];
  (u.models || []).forEach((m) => { m.spent = 0; });
}

export function measureOrigin(u) {
  if (!u.origin || !Array.isArray(u.origin.models) || u.origin.models.length !== (u.models || []).length) resetOrigin(u);
  u.models.forEach((m, i) => {
    const p = modelCenter(u, m), o = u.origin.models[i];
    m.spent = Math.hypot(p.x - o.x, p.y - o.y);
  });
  u.spent = Math.max(0, ...u.models.map((m) => m.spent));
  return u.spent;
}

/** Movement allowance; null when the unit has no Move characteristic to measure against (Move "-", e.g. AIRCRAFT).
    During a correction visit it is what is left of the phase's move (visitSpent is the distance already logged). */
export const allowance = (u) => (u?.move == null || !Number.isFinite(Number(u.move)) ? null : Math.max(0, Number(u.move) + Number(u.bonus || 0) - Number(u.visitSpent || 0)));

/* ---------- casualties and wounds ---------- */

/* The moment actions are recorded at: the current turn, or state.asOf ({round, active, phase}) while the player records
   something that belonged earlier (VP scored at the end of the opponent's turn, say). asOf is the app's editing mode,
   never saved; entries recorded under it carry `late` (the turn they were actually added in), and history is not
   rewritten. */
export const moment = (state) => state?.asOf || state?.turn || {};
// Every entry gets a sequence number (state.logSeq), so the entries one save added can be told from earlier ones.
export function logEntry(state, entry) {
  state.log ??= [];
  state.logSeq = Math.max(Number(state.logSeq) || 0, ...state.log.map((e) => Number(e.seq) || 0)) + 1;
  const m = moment(state), t = state.turn || {};
  const late = state.asOf ? { late: { round: t.round, side: t.active, phase: t.phase } } : {};
  // Before the battle starts the turn still reads round 1, command phase: say setup or deployment instead.
  const stage = !state.asOf && !t.started ? { stage: musterActive(state) ? "muster" : state.setup?.deploying || state.setup?.deployed ? "deployment" : "setup" } : {};
  const e = { round: m.round, side: m.active, phase: m.phase, at: entry.at || null, ...late, ...stage, ...entry, seq: state.logSeq };
  state.log.push(e);
  return e;
}
export const log = logEntry;
/** What has attacked what in the current phase, from the log: one entry per attacker, target and kind (melee or not),
    in the order each pair first attacked, with the weapons fired (each named once) and the models slain. Attacks
    logged without an attacker are left out. */
export function attacksThisPhase(state) {
  const m = moment(state), out = new Map();
  for (const e of state.log || []) {
    if (e.kind !== "attack" || e.attacker == null || e.target == null) continue;
    if (e.round !== m.round || e.side !== m.active || e.phase !== m.phase) continue;
    const key = e.attacker + ">" + e.target + (e.melee ? ":melee" : "");
    const a = out.get(key) ?? { attacker: e.attacker, target: e.target, melee: !!e.melee, weapons: [], slain: 0 };
    if (e.weapon && !a.weapons.includes(e.weapon)) a.weapons.push(e.weapon);
    a.slain += Number(e.slain) || 0;
    out.set(key, a);
  }
  return [...out.values()];
}
/** Stratagems used on any of the units `ids` in the current phase, with their text from `catalog` (by name). */
export function stratagemsUsedOn(state, ids, catalog = []) {
  const t = state?.turn || {}, want = new Set((ids || []).map(String));
  return (state?.log || []).filter((e) => e.kind === "stratagem" && e.unit != null && want.has(String(e.unit)) && e.round === t.round && e.phase === t.phase && e.turnSide === t.active)
    .map((e) => { const c = (catalog || []).find((x) => x.name === e.name); return { name: e.name, summary: c?.summary || c?.text || "" }; });
}

/* ---------- effects ---------- */
// Effect: {id, label, kind:'buff'|'debuff'|'status', mods:{oc?, move?, hit?, wound?, save?, ...},
//          expires:'manual'|'end_of_phase'|'end_of_turn'|'end_of_round'|'start_of_your_command'|{round, phase, side}, from}

/** Common effects; `key` names a mechanic the engine checks, and its label comes from the vocabulary. */
export const quickEffects = () => [
  { label: "Advanced", kind: "status", expires: "end_of_turn" },
  { label: "Fell back", kind: "status", expires: "end_of_turn" },
  { label: "Remained stationary", kind: "status", expires: "end_of_turn" },
  { key: "shaken", label: label("shaken"), kind: "debuff", mods: { oc: 0 }, expires: "start_of_your_command" },
  { label: "Charged", kind: "status", expires: "end_of_turn" },
  { label: "Fights first", kind: "buff", expires: "end_of_turn" },
  { label: "Shot", kind: "status", expires: "end_of_phase" },
  { label: "Fought", kind: "status", expires: "end_of_phase" },
  { key: "hardToHit", label: label("hardToHit") + " / -1 to hit", kind: "buff", mods: { hit: -1 }, expires: "end_of_phase" },
  { label: "Cover +1 save", kind: "buff", mods: { save: 1 }, expires: "end_of_phase" },
];

let effectSeq = 0;
export function addEffect(state, u, effect) {
  upgradeUnit(u);
  const e = {
    id: effect.id || "e" + Date.now().toString(36) + (effectSeq++).toString(36),
    ...(effect.key ? { key: effect.key } : {}),
    label: String(effect.label || "Effect").slice(0, 60),
    kind: effect.kind || "status",
    mods: effect.mods || undefined,
    expires: effect.expires || "end_of_turn",
    side: u.side,
    round: state.turn?.round,
    phase: state.turn?.phase,
    owner: state.turn?.active,
    note: effect.note ? String(effect.note).slice(0, 200) : undefined,
  };
  u.effects = u.effects.filter((x) => x.label !== e.label);
  u.effects.push(e);
  log(state, { kind: "effect", unit: u.id, name: u.name, label: e.label });
  return e;
}

export function removeEffect(state, u, idOrLabel) {
  const before = u.effects?.length || 0;
  u.effects = (u.effects || []).filter((e) => e.id !== idOrLabel && e.label !== idOrLabel);
  return before - u.effects.length;
}

/** Whether a unit has an effect, by its mechanic key ("shaken") or its label. */
export const hasEffect = (u, name) => {
  const names = [String(name).toLowerCase(), String(label(name)).toLowerCase()];
  return (u.effects || []).some((e) => e.key === name || names.includes(String(e.label).toLowerCase()));
};

export function expireEffects(state, moment) {
  // moment: {type:'phase_end'|'turn_end'|'round_end'|'command_start', side, round, phase}
  const expired = [];
  for (const u of state.units) {
    u.effects = (u.effects || []).filter((e) => {
      const x = e.expires;
      let gone = false;
      if (x === "end_of_phase") gone = moment.type === "phase_end" || moment.type === "turn_end";
      else if (x === "end_of_turn") gone = moment.type === "turn_end";
      else if (x === "end_of_round") gone = moment.type === "round_end";
      else if (x === "start_of_your_command") gone = moment.type === "command_start" && moment.side === u.side;
      else if (x && typeof x === "object") gone = (moment.round > x.round) || (moment.round === x.round && x.phase && PHASES.indexOf(moment.phase) > PHASES.indexOf(x.phase) && (!x.side || x.side === moment.side));
      if (gone) { expired.push({ unit: u.name, label: e.label }); if (e.label === "Advanced") delete u.advanceRerolled; }
      return !gone;
    });
  }
  return expired;
}

/** Whether a drag on the board may move this unit now. Before the battle anything goes; a move started with
    "Move…" (extraMove) drags in any phase; otherwise Movement drags the active side, Charge the units that
    declared a charge, Fight either side, and Command and Shooting nothing. */
export function canDragUnit(state, unit) {
  const t = state?.turn;
  if (!t?.started) return true;
  if (unit?.extraMove) return true;
  switch (t.phase) {
    case "movement": return unit.side === t.active;
    case "charge": return hasEffect(unit, "Charged");
    case "fight": return true;
    default: return false;
  }
}

/** Contextual reminders for the current phase (used by UI and MCP). */
export function phasePrompts(state) {
  if (musterActive(state)) return []; // nothing to do at the table until Muster is done
  const t = state.turn, p = [];
  const mine = state.units.filter((u) => u.side === t.active);
  if (t.phase === "command") {
    p.push("Gain CP (applied automatically).");
    if (mine.some((u) => hasEffect(u, "shaken") || belowHalf(u))) p.push(label("nerveTest") + "s for units below half strength.");
    p.push("Score command-phase primary/secondary conditions.");
  }
  if (t.phase === "movement") {
    if (t.round >= RULESET.reserves.fromRound && mine.some((u) => u.locationState === "reserves")) p.push("Reserves may arrive at the end of this phase.");
    if (mine.some((u) => u.needsEmergencyDisembark)) p.push("Emergency disembark pending.");
  }
  if (t.phase === "shooting") p.push("Select targets; check range and visibility.");
  if (t.phase === "charge") p.push("Declare charges and roll 2D6.");
  if (t.phase === "fight") p.push("Pile in 3″, fight, consolidate 3″.");
  if (t.phase === "end") {
    p.push("Score end-of-turn objectives (and, at the end of the battle round, end-of-round ones).");
    p.push("You may discard secondary missions: 1 CP each, within the 3-per-round cap.");
    p.push(t.active !== t.first && t.round >= RULESET.rounds ? "Then end the battle." : "Then pass the turn to " + sideName(state, other(t.active)) + ".");
  }
  return p;
}

export function belowHalf(u) {
  const start = (u.models?.length || 0) + (u.casualties?.length || 0);
  return start > 1 ? u.models.length * 2 < start : u.models.length === 1 && !!maxWounds(u, u.models[0]) && u.models[0].wounds * 2 < maxWounds(u, u.models[0]);
}

/* ---------- army names (from imported lists or set by hand; nothing faction-specific in the UI) ---------- */
const PLAYER_NAME = { p1: "Player 1", p2: "Player 2" };
const armyName = (state, side) => { const r = state?.rosters?.[side]; return state?.setup?.names?.[side] || r?.subfaction || r?.faction || null; };
/** The army's name, "Player N" without one, and "Player N (name)" when both armies have the same name. */
export function sideName(state, side) {
  const n = armyName(state, side), o = armyName(state, side === "p1" ? "p2" : "p1");
  if (!n) return PLAYER_NAME[side] || String(side ?? "");
  return o && o.toLowerCase() === n.toLowerCase() ? PLAYER_NAME[side] + " (" + n + ")" : n;
}
export function sideShort(state, side) {
  // No army name, or both armies share it: the player slot ("P1"), never part of "Player 1 (name)".
  const mine = armyName(state, side), theirs = armyName(state, side === "p1" ? "p2" : "p1");
  if (!mine || (theirs && theirs.toLowerCase() === mine.toLowerCase())) return side.toUpperCase();
  const n = String(sideName(state, side)).trim(), words = n.split(/\s+/).filter(Boolean);
  const s = words.length > 1 ? words.map((w) => w[0]).join("") : n.slice(0, 4);
  const other = SIDES.find((x) => x !== side);
  const o = other && String(sideName(state, other)).trim();
  // Same initials for both armies (e.g. two lists of the same faction): fall back to the first word.
  return (o && (o.split(/\s+/).length > 1 ? o.split(/\s+/).map((w) => w[0]).join("") : o.slice(0, 4)).toUpperCase() === s.toUpperCase() ? (words[0] || side).slice(0, 6) : s).toUpperCase();
}

/* ---------- deployment: roll-off, attacker/defender, alternating placements ----------
 * The roll-off winner chooses attacker or defender; the defender places first, then players alternate one unit at a
 * time (a unit with its attached leaders/support counts once; embarked units go with their transport). A TITANIC unit
 * counts as two placements, so its player skips their next turn. When one player has nothing left, the other places
 * the rest. The next deployer is derived from the table itself, so it stays right however units get placed (by hand,
 * by an agent proposal, undo, or a reload). */
const deployRoots = (state, side) => (state.units || []).filter((u) => u.side === side && !(u.attachedTo != null && (state.units || []).some((v) => v.id === u.attachedTo && v.side === u.side)));
/** Transports a side could declare units embarked in during deployment: on the table, still to place, or in reserves. */
export const deployTransports = (state, side) => (state.units || []).filter((u) => u.side === side
  && ["deployed", "undeployed", "reserves"].includes(u.locationState ?? "deployed")
  && (u.transport || unitKeywords(u).includes("TRANSPORT")));
export const placementCost = (u) => (unitKeywords(u).includes("TITANIC") ? 2 : 1);
export function deploymentStatus(state) {
  const setup = state?.setup || {};
  const roleOf = (s) => setup.players?.[s]?.role;
  const attacker = setup.attacker || SIDES.find((s) => roleOf(s) === "attacker") || null;
  const defender = attacker ? other(attacker) : null;
  const remaining = {}, placed = {}, reserves = {}, emptyTransports = {};
  for (const s of SIDES) {
    const roots = deployRoots(state, s);
    remaining[s] = roots.filter((u) => (u.locationState ?? "deployed") === "undeployed").map((u) => u.id);
    // A DEDICATED TRANSPORT must start the battle with a unit embarked in it.
    emptyTransports[s] = (state.units || []).filter((t) => t.side === s && unitKeywords(t).includes("DEDICATED TRANSPORT") && t.locationState !== "destroyed"
      && !(state.units || []).some((v) => v.locationState === "embarked" && String(v.transportId) === String(t.id))).map((t) => t.id);
    // A leader or support character left behind when its unit was placed still has to be placed.
    for (const r of roots.filter((u) => (u.locationState ?? "deployed") !== "undeployed"))
      for (const v of attachedUnits(state, r, "undeployed")) remaining[s].push(v.id);
    reserves[s] = roots.filter((u) => u.locationState === "reserves").map((u) => u.id);
    placed[s] = roots.filter((u) => (u.locationState ?? "deployed") === "deployed").reduce((n, u) => n + placementCost(u), 0);
  }
  const active = !!setup.deploying && !state?.turn?.started;
  // A new game with units still to place and no roles yet: deployment hasn't been set up.
  // (Also catches games that were advanced into round 1 without deploying.)
  const pending = !active && !musterActive(state) && !setup.deployed && !setup.deploying && (state?.turn?.round ?? 1) === 1 && !attacker && SIDES.some((s) => remaining[s].length);
  let next = null;
  if (defender) {
    const left = SIDES.filter((s) => remaining[s].length);
    if (left.length === 1) next = left[0];
    else if (left.length === 2) next = placed[attacker] < placed[defender] ? attacker : defender; // ties: defender (who started)
  }
  return { active, pending, attacker, defender, next, remaining, placed, reserves, emptyTransports, done: !!defender && !remaining.p1.length && !remaining.p2.length, firstTurn: setup.firstSide || null };
}
/** The side whose deployment zone or territory a map feature is ("attacker_deployment" -> the attacker), or null before roles are set. */
export function zoneSide(state, featureType) {
  const role = /^(attacker|defender)_/.exec(featureType || "")?.[1];
  if (!role) return null;
  const { attacker, defender } = deploymentStatus(state);
  return role === "attacker" ? attacker : defender;
}
/** A new game from this one: the same table and armies, with every turn, score and log entry reset. Removed models
    and destroyed units come back with full wounds and no effects. keep: "armies" puts every unit back to be deployed
    (roles and the roll-off go too); keep: "deployment" keeps where the units stand and who is attacker, ready for the
    roll for the first turn, and the map and Muster record. Give it the game as it stood at the end of deployment to replay
    that deployment.
    Returns a new state; the input is not changed. */
export function newGameState(state, { keep = "armies" } = {}) {
  const s = structuredClone(state);
  const deployment = keep === "deployment";
  for (const k of ["log", "logSeq", "journal", "asOf", "score", "turn"]) delete s[k];
  const names = s.setup?.names, players = s.setup?.players || {};
  s.setup = {};
  // Keeping armies musters again; keeping the deployment keeps a finished Muster (with its map), so the copy stays fixed.
  if (!deployment) s.setup.muster = newMuster({});
  else if (musterOver(state) && state.setup?.muster) s.setup.muster = structuredClone(state.setup.muster);
  if (names && Object.keys(names).length) s.setup.names = names;
  if (deployment) {
    if (state.setup?.attacker) s.setup.attacker = state.setup.attacker;
    s.setup.deploying = true;
  }
  s.setup.players = Object.fromEntries(Object.entries(players).map(([side, p]) => {
    const { role, ...rest } = p || {};
    return [side, deployment && role ? { ...rest, role } : rest];
  }));
  for (const u of s.units || []) {
    if (u.locationState === "destroyed") u.locationState = u.destroyedFrom || "deployed";
    u.models = [...(u.models || []), ...(u.casualties || [])].map((m) => {
      const { removedRound, removedPhase, slain, spent, ...rest } = m;
      return { ...rest, wounds: maxWounds(u, m) || Number(u.wounds) || Number(m.wounds) || 1 };
    });
    u.modelCount = u.models.length;
    u.casualties = [];
    u.effects = [];
    for (const k of ["destroyedFrom", "destroyedRound", "needsEmergencyDisembark", "origin", "spent", "trail", "moveMode", "extraMove", "visitSpent", ...ROUTE_KEYS]) delete u[k];
    u.bonus = 0;
    if (!deployment) { u.locationState = "undeployed"; delete u.transportId; }
  }
  upgradeState(s);
  s.journal = [];
  if (deployment) for (const u of s.units) if (isOnTable(u)) resetOrigin(u);
  return s;
}
export function rollOff(rng = Math.random) {
  for (;;) { const a = 1 + Math.floor(rng() * 6), b = 1 + Math.floor(rng() * 6); if (a !== b) return { p1: a, p2: b, winner: a > b ? "p1" : "p2" }; }
}
/** Start deployment after the roll-off: the winner chose who is the attacker. Who goes first is rolled after deployment. */
export function startDeployment(state, { attacker, rolloff } = {}) {
  if (!SIDES.includes(attacker)) throw Error("attacker must be one of " + SIDES.join(", "));
  upgradeState(state);
  const setup = (state.setup ??= {});
  setup.attacker = attacker;
  for (const sd of SIDES) setPlayerSetup(state, sd, { role: sd === attacker ? "attacker" : "defender" });
  delete setup.firstSide; delete setup.deployed;
  if (rolloff) setup.rolloff = rolloff;
  setup.deploying = true;
  state.turn = defaultTurn(setup);
  log(state, { kind: "deployment_start", attacker, rolloff: rolloff || null });
  return deploymentStatus(state);
}
/* ---------- models and rosters in a game ---------- */

/** Everything about one model: datasheet line, keywords and equipped weapons, plus its current state. */
export function modelView(u, m, sheet = sheetOf(u)) {
  const p = modelProfile(sheet, m) || {}, ov = u.override || {};
  const stat = (k) => statNum(ov[k] ?? p[k]);
  const weapons = [...(sheet?.ranged || []), ...(sheet?.melee || [])].filter((w) => modelCarries(m, w.name));
  return {
    unit: u.id, unitName: u.name, side: u.side, mid: m.mid, kind: m.kind || u.name, datasheet: sheet?.slug ?? u.datasheet ?? null,
    M: stat("M"), T: stat("T"), Sv: stat("Sv"), W: maxWounds(u, m, sheet), Ld: stat("Ld"), OC: stat("OC"), invuln: stat("invuln"),
    keywords: (ov.keywords || sheet?.keywords || u.keywords || []).map((k) => String(k).toUpperCase()),
    factionKeywords: sheet?.faction_keywords || [],
    weapons, gear: m.gear || null,
    wounds: m.wounds ?? maxWounds(u, m, sheet), effects: (u.effects || []).map((e) => e.label),
    shaken: hasEffect(u, "shaken"), status: u.locationState ?? "deployed",
    at: (u.locationState ?? "deployed") === "deployed" ? modelCenter(u, m) : null,
  };
}
/** The models of a unit with the units attached to it (a leader with its bodyguard), each with its own datasheet. */
export function groupModels(state, u) {
  return attachedGroup(state, u).flatMap((v) => (v.models || []).map((m) => modelView(v, m)));
}
/** Give the models with these numbers this gear (replacing what they had); logged. Fixes an import by hand. */
export function setModelGear(state, u, mids, gear) {
  upgradeUnit(u);
  const list = [...new Set((gear || []).map((g) => String(g).trim()).filter(Boolean))];
  const ms = [...new Set((mids || []).map(Number))].map((id) => u.models.find((m) => m.mid === id) || (() => { throw Error("No model #" + id + " in " + u.name); })());
  for (const m of ms) m.gear = [...list];
  log(state, { kind: "gear", unit: u.id, name: u.name, models: ms.map((m) => m.mid), gear: list });
  return ms;
}

/**
 * Apply a plan: write loadouts onto linked units (and optionally create the unmatched ones, undeployed), set attachments
 * for new units, record enhancement/warlord, store the list (raw text verbatim + parsed) in state.rosters[side] and the
 * detachments in setup. Returns { linked, created, skipped }.
 */
export function applyRoster(state, side, parsed, plan, opts = {}) {
  const res = { linked: [], created: [], skipped: [] };
  let nextId = Math.max(0, ...(state.units || []).map((u) => Number(u.id) || 0)) + 1;
  const nameCount = {};
  const byIndex = {};
  for (const p of plan) {
    const ru = p.roster;
    let u = p.unit;
    if (p.skip) { res.skipped.push(ru.name); continue; }
    if (!u && opts.create && p.sheet) {
      const same = plan.filter((q) => q.roster.name === ru.name).length;
      const used = new Set(state.units.map((x) => x.name));
      do nameCount[ru.name] = (nameCount[ru.name] || 0) + 1; while (same > 1 && used.has(ru.name + " " + nameCount[ru.name]));
      const prof = p.sheet.profiles?.[0] || {};
      let nm = same > 1 ? ru.name + " " + nameCount[ru.name] : ru.name;
      for (let k = 2; used.has(nm); k++) nm = ru.name + " " + k;
      u = { id: nextId++, name: nm, side, x: 22, y: 30, angle: 0, move: Number.isFinite(parseFloat(prof.M)) ? parseFloat(prof.M) : null, bonus: 0, spent: 0,
        vehicle: /VEHICLE|MONSTER/.test((p.sheet.keywords || []).join(" ")), locationState: "undeployed", datasheet: p.sheet.slug,
        models: p.loadout.map(() => ({ x: 0, y: 0, spent: 0 })), trail: [] };
      state.units.push(u); res.created.push(u);
    } else if (!u) { res.skipped.push(ru.name); continue; }
    else res.linked.push(u);
    if (p.sheet) u.datasheet = p.sheet.slug;
    const models = [...(u.models || []), ...(u.casualties || [])];
    p.loadout.forEach((lo, i) => { if (models[i]) { models[i].gear = [...lo.gear]; models[i].kind = lo.kind; } });
    if (p.sheet) applyFootprints(u, p.sheet);
    if (ru.enhancement) u.enhancement = ru.enhancement; else delete u.enhancement;
    if (ru.warlord) u.warlord = true; else delete u.warlord;
    u.rosterIndex = p.index;
    byIndex[p.index] = u;
  }
  // Attached units: leader/support → bodyguard, for units created here (existing attachments are left alone).
  for (const p of plan) {
    const ru = p.roster, u = byIndex[p.index];
    if (!u || ru.group == null || !["support", "leader"].includes(ru.role) || !res.created.includes(u)) continue;
    const bg = plan.find((q) => q.roster.group === ru.group && q.roster.role === "bodyguard");
    if (bg && byIndex[bg.index]) u.attachedTo = byIndex[bg.index].id;
  }
  state.rosters ??= {};
  state.rosters[side] = {
    raw: parsed.raw, name: parsed.name, points: parsed.points, faction: parsed.faction, subfaction: parsed.subfaction, detachments: parsed.detachments, mission: parsed.mission,
    size: parsed.size, meta: parsed.meta, importedAt: new Date().toISOString(),
    units: parsed.units.map((ru, i) => ({ ...ru, unitId: byIndex[i]?.id ?? null })),
  };
  if (parsed.detachments.length) setPlayerSetup(state, side, { detachment: parsed.detachments.join(", ") });
  const disposition = dispositionName(parsed.mission);
  if (disposition) setPlayerSetup(state, side, { disposition });
  return res;
}
