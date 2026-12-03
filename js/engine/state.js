// Engine module: state. Part of the shared engine (no DOM, no network); js/engine.js is the public entry.
import { RULESET } from "../ruleset.js";
import { maxWounds, upgradeUnit } from "./datasheets.js";
import { attachedUnits, modelCenter } from "./geometry.js";
import { centresOf } from "./routes.js";
import { recordMoves } from "./log.js";
import { removeSlain } from "./rules.js";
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
export const PHASE_LABEL = { command: "Command", movement: "Movement", shooting: "Shooting", charge: "Charge", fight: "Fight" };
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
export const OBJECTIVE_RANGE = RULESET.objectiveRange; // fallback only: inches from the marker edge when no terrain area holds the marker
export const OBJECTIVE_MARKER_MM = RULESET.objectiveMarkerMm;
export const PILE_IN = RULESET.pileIn;
/** The kinds of move "Move…" can start; each keys the unit's move entry in the log. */
export const MOVE_MODES = ["move", "advance", "fall_back", "charge", "pile_in", "consolidate", "surge", "reactive", "other"];
export const EPS = 0.005;
// Keywords that may move through solid terrain geometry.
export const CROSS_SOLID = ["INFANTRY", "SWARM", "BEAST", "BEASTS", "MONSTER", "MOBILE"];
/** Keywords that move through a dense terrain piece's walls (11th core rules). */
export const CROSS_DENSE = ["INFANTRY", "BEAST", "BEASTS", "SWARM", "MOBILE"];

export const clamp = (n, a, b) => Math.max(a, Math.min(b, n));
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
  if (!PHASES.includes(s.turn.phase)) s.turn.phase = "command";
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
    if (!sc.sheet) {
      sc.sheet = {};
      // carry any pre-sheet totals forward as round-1 adjustments
      if (sc.primary) sc.sheet["1"] = { ...(sc.sheet["1"] || {}), "P|Adjustment|0": { n: Number(sc.primary), vp: 1, kind: "primary", mission: "Adjustment" } };
      if (sc.secondary) sc.sheet["1"] = { ...(sc.sheet["1"] || {}), "S|Adjustment|0": { n: Number(sc.secondary), vp: 1, kind: "secondary", mission: "Adjustment" } };
    }
  }
  s.log ??= [];
  s.obstacles ??= []; // [{id, kind:'solid'|'low', polygon:[[x,y]...], label}]
  for (const u of s.units) upgradeUnit(u);
  s.engine = ENGINE_VERSION;
  return s;
}

/* ---------- movement origins ---------- */

// mode names the kind of move measured from here (move, charge, pile_in, consolidate); it keys the unit's log entry.
const ROUTE_KEYS = ["routes", "moveCost", "moveCostAt", "moveKind", "moveTicks", "priorRoutes"];
export function resetOrigin(u, mode) {
  if (mode) u.moveMode = mode;
  u.origin = { x: u.x, y: u.y, angle: u.angle ?? 0, models: (u.models || []).map((m) => ({ ...modelCenter(u, m), angle: m.angle ?? 0 })) };
  u.spent = 0;
  u.trail = [];
  delete u.lastMove;
  for (const k of ROUTE_KEYS) delete u[k];
  (u.models || []).forEach((m) => { m.spent = 0; delete m.lastMove; });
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
  const stage = !state.asOf && !t.started ? { stage: state.setup?.deploying || state.setup?.deployed ? "deployment" : "setup" } : {};
  const e = { round: m.round, side: m.active, phase: m.phase, at: entry.at || null, ...late, ...stage, ...entry, seq: state.logSeq };
  state.log.push(e);
  if (state.log.length > 300) state.log.splice(0, state.log.length - 300);
  return e;
}
export const log = logEntry;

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

function expireEffects(state, moment) {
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
      if (gone) expired.push({ unit: u.name, label: e.label });
      return !gone;
    });
  }
  return expired;
}

/* ---------- turn structure ---------- */

/** Advance to the next phase. Ends turns and rounds automatically. Returns a summary. */
export function advancePhase(state, opts = {}) {
  upgradeState(state);
  if (state.turn?.visit) { // Next during a correction visit goes straight back: nothing expires, no CP, no prompts
    const t0 = state.turn, from = { round: t0.round, active: t0.active, phase: t0.phase };
    returnFromVisit(state);
    return { from, to: { ...state.turn }, turnEnded: false, roundEnded: false, gameOver: false, expired: [], prompts: [], returned: true };
  }
  recordMoves(state); // moves not yet saved are logged before this phase's origins go
  for (const u of state.units) if (u.models?.some((m) => m.slain)) removeSlain(state, u); // casualties still marked go now
  const t = state.turn;
  const from = { round: t.round, active: t.active, phase: t.phase };
  const expired = [];
  const i = PHASES.indexOf(t.phase);
  expired.push(...expireEffects(state, { type: "phase_end", side: t.active, round: t.round, phase: t.phase }));
  let turnEnded = false, roundEnded = false, gameOver = false;
  if (i < PHASES.length - 1) {
    t.phase = PHASES[i + 1];
  } else {
    turnEnded = true;
    expired.push(...expireEffects(state, { type: "turn_end", side: t.active, round: t.round, phase: t.phase }));
    if (t.active === t.first) {
      t.active = other(t.active);
    } else {
      roundEnded = true;
      expired.push(...expireEffects(state, { type: "round_end", side: t.active, round: t.round }));
      if (t.round >= (opts.maxRounds || RULESET.rounds)) gameOver = true;
      else { t.round += 1; t.active = t.first; }
    }
    t.phase = "command";
  }
  if (gameOver) { t.over = true; t.phase = "fight"; }
  if (t.phase === "command" && !gameOver) {
    expired.push(...expireEffects(state, { type: "command_start", side: t.active, round: t.round }));
    if (opts.autoCP !== false) for (const s of SIDES) state.score[s].cp = Number(state.score[s].cp || 0) + 1;
  }
  for (const s of SIDES) state.score[s].cpByRound[t.round] = state.score[s].cp;
  // Each phase starts with fresh movement origins; modifiers (advance, charge) clear.
  for (const u of state.units) { u.bonus = 0; delete u.moveMode; delete u.extraMove; if (u.locationState === "deployed") resetOrigin(u); }
  t.started = true;
  log(state, { kind: "phase", from, to: { round: t.round, active: t.active, phase: t.phase }, expired: expired.length });
  return { from, to: { ...t }, turnEnded, roundEnded, gameOver, expired, prompts: phasePrompts(state) };
}

export function setPhase(state, { round, active, phase }) {
  upgradeState(state);
  recordMoves(state);
  if (round != null) state.turn.round = clamp(Math.floor(round), 1, 5);
  if (active && SIDES.includes(active)) state.turn.active = active;
  if (phase && PHASES.includes(phase)) state.turn.phase = phase;
  delete state.turn.visit; // setting the turn outright ends any correction visit
  for (const u of state.units) { u.bonus = 0; delete u.moveMode; delete u.extraMove; delete u.visitSpent; if (u.locationState === "deployed") resetOrigin(u); }
  log(state, { kind: "phase_set", to: { ...state.turn } });
  return state.turn;
}

/* ---------- correction visits ---------- */

const centres = (u) => (u.models || []).map((m) => { const p = modelCenter(u, m); return [p.x, p.y]; });

/** Go back to an earlier phase to correct the board. Nothing is rewound: units stay where they are, and the game is
    really in that phase (anything it allows works). turn.visit remembers the phase it came from (the first one, when
    going back again) and each unit's origin there. Each unit's move in the visited phase continues: u.visitSpent is
    the distance logged for it, and its allowance (advance, charge roll, pile in) is restored, so a nudge shares it. */
export function visitPhase(state, { round, active, phase }) {
  upgradeState(state);
  recordMoves(state);
  const t = state.turn;
  if (!t.visit) {
    const saved = {};
    for (const u of state.units) if (u.locationState === "deployed") {
      saved[u.id] = { origin: u.origin ? structuredClone(u.origin) : null, moveMode: u.moveMode ?? null, routes: u.routes ? structuredClone(u.routes) : null, moveCost: u.moveCost ?? null, moveCostAt: u.moveCostAt ?? null, moveKind: u.moveKind ?? null, moveTicks: u.moveTicks ? [...u.moveTicks] : null, bonus: u.bonus ?? 0, extraMove: !!u.extraMove, at: centres(u), x: u.x, y: u.y };
    }
    t.visit = { from: { round: t.round, active: t.active, phase: t.phase, ...(t.over ? { over: true } : {}) }, saved };
  }
  delete t.over;
  if (round != null) t.round = clamp(Math.floor(round), 1, 5);
  if (active && SIDES.includes(active)) t.active = active;
  if (phase && PHASES.includes(phase)) t.phase = phase;
  const here = (e) => e.round === t.round && e.side === t.active && e.phase === t.phase;
  for (const u of state.units) {
    delete u.extraMove; delete u.visitSpent; u.bonus = 0; delete u.moveMode;
    if (u.locationState !== "deployed") continue;
    const mine = (e) => String(e.unit) === String(u.id) && here(e);
    const e = (state.log || []).findLast((x) => x.kind === "move" && !x.correction && mine(x));
    resetOrigin(u, e?.mode);
    if (e?.moveKind) u.moveKind = e.moveKind;
    // The move made in that phase: its routes were stored on the log entry, and are shown (u.priorRoutes, display only) while the models are where they ended.
    if (e?.routes?.length === u.models.length && Number.isFinite(e.distance)) {
      const now = centresOf(u);
      if (e.routes.every((r, k) => Math.hypot(r[r.length - 1][0] - now[k][0], r[r.length - 1][1] - now[k][1]) < 0.05)) {
        u.priorRoutes = structuredClone(e.routes);
      }
    }
    u.visitSpent = Number(e?.distance) || 0;
    if (t.phase === "movement") { const a = (state.log || []).findLast((x) => x.kind === "advance" && mine(x)); if (a) u.bonus = Number(a.dice?.[0]) || 0; }
    else if (t.phase === "charge") { const c = (state.log || []).findLast((x) => x.kind === "charge" && mine(x)); if (c) u.bonus = Number(c.roll) - Number(u.move || 0); }
    else if (t.phase === "fight") u.bonus = PILE_IN - Number(u.move || 0);
  }
  log(state, { kind: "visit", to: { round: t.round, active: t.active, phase: t.phase } });
  return t;
}

/** End a correction visit: back to the phase it came from, with no start-of-phase steps (nothing expires, no CP, no
    prompts). Each unit's origin there is restored, shifted by however far a correction moved it, so a nudge never
    counts as a move in the later phase. Without a visit, nothing changes. */
export function returnFromVisit(state) {
  const t = state.turn, v = t?.visit;
  if (!v) return t;
  recordMoves(state);
  t.round = v.from.round; t.active = v.from.active; t.phase = v.from.phase;
  if (v.from.over) t.over = true;
  for (const u of state.units) {
    delete u.visitSpent; delete u.extraMove; u.bonus = 0; delete u.moveMode;
    if (u.locationState !== "deployed") continue;
    const sv = v.saved?.[u.id];
    if (!sv?.origin) { resetOrigin(u); continue; }
    const o = structuredClone(sv.origin), now = centres(u);
    if (now.length === sv.at.length && o.models?.length === now.length) {
      o.models = o.models.map((p, k) => { const dx = now[k][0] - sv.at[k][0], dy = now[k][1] - sv.at[k][1]; return dx || dy ? { ...p, x: p.x + dx, y: p.y + dy } : p; });
      if (u.x !== sv.x || u.y !== sv.y) { o.x += u.x - sv.x; o.y += u.y - sv.y; }
    }
    u.origin = o;
    for (const k of ROUTE_KEYS) delete u[k];
    if (sv.routes?.length === now.length && sv.at.length === now.length) {
      u.routes = sv.routes.map((r, k) => { const dx = now[k][0] - sv.at[k][0], dy = now[k][1] - sv.at[k][1]; return r.map((p) => [p[0] + dx, p[1] + dy, ...p.slice(2)]); });
      if (sv.moveCost != null) u.moveCost = sv.moveCost;
      if (sv.moveCost != null && sv.moveCostAt) u.moveCostAt = sv.moveCostAt.map((p, k) => [p[0] + now[k][0] - sv.at[k][0], p[1] + now[k][1] - sv.at[k][1]]);
    }
    if (sv.moveKind) u.moveKind = sv.moveKind;
    if (sv.moveTicks) u.moveTicks = [...sv.moveTicks];
    if (sv.moveMode) u.moveMode = sv.moveMode;
    u.bonus = sv.bonus;
    if (sv.extraMove) u.extraMove = true;
    measureOrigin(u);
  }
  delete t.visit;
  log(state, { kind: "visit_end", to: { round: t.round, active: t.active, phase: t.phase } });
  return t;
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
  if (t.phase === "fight") p.push("Pile in 3″, fight, consolidate 3″. End of turn scoring next.");
  if (t.phase === "fight") p.push("End-of-turn scoring happens when you end this phase.");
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
  const pending = !active && !setup.deployed && !setup.deploying && (state?.turn?.round ?? 1) === 1 && !attacker && SIDES.some((s) => remaining[s].length);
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
    roll for the first turn. Give it the game as it stood at the end of deployment to replay that deployment.
    Returns a new state; the input is not changed. */
export function newGameState(state, { keep = "armies" } = {}) {
  const s = structuredClone(state);
  const deployment = keep === "deployment";
  for (const k of ["log", "logSeq", "journal", "asOf", "score", "turn"]) delete s[k];
  const names = s.setup?.names, players = s.setup?.players || {};
  s.setup = {};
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
      const { removedRound, removedPhase, slain, spent, lastMove, ...rest } = m;
      return { ...rest, wounds: maxWounds(u, m) || Number(u.wounds) || Number(m.wounds) || 1 };
    });
    u.modelCount = u.models.length;
    u.casualties = [];
    u.effects = [];
    for (const k of ["destroyedFrom", "destroyedRound", "needsEmergencyDisembark", "origin", "spent", "trail", "lastMove", "moveMode", "extraMove", "visitSpent", ...ROUTE_KEYS]) delete u[k];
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
/** End deployment; the winner of the first-turn roll-off (highest D6) takes the first turn. */
export function finishDeployment(state, { firstSide, rolloff } = {}) {
  if (!SIDES.includes(firstSide)) throw Error("firstSide must be one of " + SIDES.join(", "));
  upgradeState(state);
  const setup = (state.setup ??= {});
  setup.deploying = false; setup.deployed = true; setup.firstSide = firstSide;
  // Setting up isn't moving: every unit starts the battle with its full movement.
  for (const u of state.units || []) if (isOnTable(u)) resetOrigin(u);
  if (rolloff) setup.firstTurnRolloff = rolloff;
  state.turn = defaultTurn(setup);
  log(state, { kind: "deployment_end", first: firstSide, rolloff: rolloff || null });
  return state.turn;
}
