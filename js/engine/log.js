// Engine module: log. Part of the shared engine (no DOM, no network); js/engine.js is the public entry.
import { RULESET } from "../ruleset.js";
import { stateChange } from "./history.js";
import { catalog, findUnit, maxWounds, unitMembers, upgradeUnit } from "./datasheets.js";
import { EPS, modelCenter, round2, unitDistance } from "./geometry.js";
import { currentMoveCost, moveType } from "./routes.js";
import { PHASE_LABEL, PILE_IN, SIDES, addEffect, allowance, hasEffect, isOnTable, removeEffect, log, logEntry, resetOrigin, sideName, upgradeState } from "./state.js";
import { cpChange } from "./scoring.js";
import { ARRIVAL, canonicalArrival, label } from "./vocabulary.js";

/* ---------- the action log: moves, rolls, placements, stratagems ---------- */

const MOVE_VERB = { move: "moves", advance: "advances", fall_back: "falls back", charge: "charges", pile_in: "piles in", consolidate: "consolidates", surge: "surges", reactive: "makes a reactive move", other: "moves" };
const at = (u) => ({ x: round2(u.x), y: round2(u.y), angle: round2(u.angle ?? 0) });
const sameTurn = (e, t) => e.round === t.round && e.side === t.active && e.phase === t.phase;

/* One move entry per unit per phase and kind of move: written the first time the unit is seen away from its origin,
   then only its end point, distance and paths change, so however many saves and adjustments a move takes, the phase
   ends with one entry per moved unit, in the order they first moved. Its start is fixed when written: an origin reset
   mid-phase (a lost model, a cleared measurement) does not move it. Back at its start, the entry goes. Nothing is
   logged before the game starts; deployment is logged as placements.
   `paths` holds every model's way from its start to its end, keyed by the model's number (mid), so a model removed or
   returned later keeps its own path. Each point is [x, y, heading], the heading (0 to 360) being the unit's plus the
   model's own facing within it. */
export function recordMoves(state) {
  const t = state.turn;
  if (!t?.started || !Array.isArray(state.units)) return;
  state.log ??= [];
  for (const u of state.units) {
    if (u.locationState !== "deployed" || !u.origin) continue;
    const models = u.models || [];
    if (models.some((m) => !(Number(m.mid) > 0))) upgradeUnit(u);
    const mode = u.moveMode || "move", fix = !!t.visit; // during a correction visit, moves are logged as corrections
    const i = state.log.findIndex((e) => e.kind === "move" && String(e.unit) === String(u.id) && e.mode === mode && !!e.correction === fix && sameTurn(e, t));
    const e = i >= 0 ? state.log[i] : null;
    const from = e?.from || at(u.origin), had = new Map((e ? e.paths : []).map((p) => [p.mid, p.pts]));
    const ms = models.map((m) => modelCenter(u, m)), o = u.origin.models, aligned = o?.length === ms.length;
    const start = models.map((m, k) => had.get(m.mid)?.[0] ?? (aligned ? [o[k].x, o[k].y] : null));
    const straight = round2(ms.length && start.every(Boolean) ? Math.max(...ms.map((p, k) => Math.hypot(p.x - start[k][0], p.y - start[k][1]))) : Math.hypot(u.x - from.x, u.y - from.y));
    const cost = routeDistance(u, straight), routed = cost != null;
    const distance = routed ? cost : straight;
    const to = at(u), still = distance < 0.05 && Math.abs(to.angle - from.angle) < 0.5;
    // `moveKind` is the move's type (move, advance, fall_back...); the entry's own `kind` is "move".
    const moveKind = moveType(state, u);
    // Back where the move began: its entry goes, and with it the nudge that entry took in.
    if (e && still) { state.log.splice(i, 1); delete u.origin.nudged; continue; }
    if (still) continue;
    // This move so far, per model: its route, else straight from its origin (or from where it stands) to now.
    const now = models.map((m, k) => [ms[k].x, ms[k].y, heading(u.angle, m.angle)]);
    // A route point carries the unit's heading; the model's own facing is the origin's at the start, its current one after.
    const legs = models.map((m, k) => (routed ? u.routes[k].map((p, j) => [p[0], p[1], heading(p[2], j === 0 && aligned ? o[k].angle : m.angle)])
      : [aligned ? [o[k].x, o[k].y, heading(u.origin.angle, o[k].angle)] : now[k], now[k]]).map((p) => p.map(round2)));
    const nudged = !!u.origin.nudged;
    const mine = new Map(models.map((m, k) => [m.mid, joinPath(had.get(m.mid), legs[k], nudged)]));
    const paths = [...new Set([...had.keys(), ...mine.keys()])].sort((a, b) => a - b).map((mid) => ({ mid, pts: mine.get(mid) ?? had.get(mid) }));
    if (e) { Object.assign(e, { name: u.name, to, distance, moveKind, paths }); if (routed) e.routed = true; else delete e.routed; if (nudged) e.nudged = true; }
    else log(state, { kind: "move", unit: u.id, name: u.name, mode, moveKind, ...(routed ? { routed: true } : {}), ...(fix ? { correction: true } : {}), from, to, distance, paths });
  }
}

/** The distance a routed move has come: its route's cost, which counts only while the route is still about where the
    models are and the unit is not back where it started (straight: how far it is from there). null without one. */
function routeDistance(u, straight) {
  const cost = currentMoveCost(u);
  return cost != null && straight >= 0.05 && Array.isArray(u.routes) && u.routes.length === (u.models || []).length ? round2(cost) : null;
}
/** How far a unit is from where its move started: its farthest model from that model's start, else its centre. */
function fromOrigin(u) {
  const o = u.origin?.models, ms = (u.models || []).map((m) => modelCenter(u, m));
  if (o?.length === ms.length && ms.length) return round2(Math.max(...ms.map((p, k) => Math.hypot(p.x - o[k].x, p.y - o[k].y))));
  return u.origin ? round2(Math.hypot(u.x - u.origin.x, u.y - u.origin.y)) : 0;
}

/** A model's heading on the board, 0 to 360: its unit's plus its own facing within the unit. */
const heading = (unit, own) => ((((Number(unit) || 0) + (Number(own) || 0)) % 360) + 360) % 360;
const samePoint = (a, b) => Math.hypot(a[0] - b[0], a[1] - b[1]) < 0.05;
/* A model's path from its logged path so far and its current leg (which starts at the model's origin). The path keeps
   its start.
   - The leg starts at the path's start, or its origin was shifted by a correction nudge (the same move, moved with the
     nudge): the leg replaces everything after the start.
   - The leg starts at a later point of the path (a model returned where it stood, an origin reset at a recorded point):
     the path is kept up to that point and the leg continues it.
   - Otherwise the origin was reset somewhere the path never recorded (the model went on after the last record): the
     origin is a corner, and the leg continues from it.
   Repeated points are dropped, keeping at least a start and an end. */
function joinPath(path, leg, nudged) {
  let pts;
  if (!path?.length) pts = leg;
  else {
    const k = nudged ? 0 : path.findLastIndex((p) => samePoint(p, leg[0]));
    pts = k === 0 ? [path[0], ...leg.slice(1)] : k > 0 ? [...path.slice(0, k), ...leg] : [...path, ...leg];
  }
  pts = pts.filter((p, k) => k === 0 || !(samePoint(p, pts[k - 1]) && p[2] === pts[k - 1][2]));
  return pts.length > 1 ? pts : [pts[0], [...pts[0]]];
}

/** Advance roll: the bonus inches, the Advanced effect, and a log entry with the die. */
export function rollAdvance(state, u, roll, rolledBy) {
  u.bonus = Number(roll);
  addEffect(state, u, { label: "Advanced", expires: "end_of_turn" });
  return log(state, { kind: "advance", unit: u.id, name: u.name, dice: [Number(roll)], allowance: allowance(u), ...rolledByField(rolledBy) });
}

/** Who supplied an Advance die, when someone other than the player did: "server" (the MCP server rolled it) or "ai"
    (the AI player's own dice). Shown in the entry's text. */
const rolledByField = (by) => (by === "server" || by === "ai" ? { rolledBy: by } : {});
const ROLLED_BY = { server: " (server roll)", ai: " (AI's dice)" };

/** Re-roll the Advance (`via` is a rule's name, or "stratagem", which spends RULESET.rerollCp CP): the new roll replaces the
    old one in the bonus and a second re-roll of the same Advance is refused. The caller applies it to attached units too. */
export function rerollAdvance(state, u, roll, via, rolledBy) {
  if (!hasEffect(u, "Advanced")) throw Error("unit has not advanced");
  if (u.advanceRerolled) throw Error("an Advance roll can be re-rolled only once");
  const from = Number(u.bonus || 0);
  if (via === "stratagem") {
    const side = u.side, have = Number(state.score?.[side]?.cp || 0);
    if (have < RULESET.rerollCp) throw Error("Not enough CP: " + label("rerollStratagem") + " costs " + RULESET.rerollCp + ", " + sideName(state, side) + " has " + have);
    cpChange(state, side, -RULESET.rerollCp, { reason: label("rerollStratagem"), source: "stratagem" });
  }
  u.bonus = Number(roll); u.advanceRerolled = true;
  return log(state, { kind: "advance_reroll", unit: u.id, name: u.name, from, to: Number(roll), via: String(via ?? ""), allowance: allowance(u), ...rolledByField(rolledBy) });
}

/** Cancel the Advance: back to a normal move. The caller applies it to attached units too. */
export function cancelAdvance(state, u) {
  if (!hasEffect(u, "Advanced")) throw Error("unit has not advanced");
  removeEffect(state, u, "Advanced"); u.bonus = 0; delete u.advanceRerolled;
  return log(state, { kind: "advance_cancel", unit: u.id, name: u.name });
}

/** Charge roll: moves so far are logged, the charge is measured from here, and the roll, target and reach are logged.
    The target is the declared one, else the nearest enemy on the table. A charge succeeds when the roll exceeds the
    straight-line distance between the closest models, ignoring terrain, and at least one model can make a legal move
    that ends within engagement range of the target. `reachable` checks the first condition; the path is the player's.
    Only a unit whose roll reaches is Charged (it may then make its charge move, and counts as having charged). */
export function rollCharge(state, u, dice, opts = {}) {
  recordMoves(state);
  // A charge roll is at most 12 after its modifiers.
  const roll = Math.min(RULESET.limits.charge.max, dice.reduce((a, b) => a + Number(b), 0) + (Number(opts.mod) || 0));
  resetOrigin(u, "charge"); u.bonus = roll - Number(u.move || 0);
  const foes = (state.units || []).filter((v) => v.side !== u.side && isOnTable(v));
  const tgt = opts.target != null ? findUnit(state, opts.target) : foes.map((v) => ({ v, d: unitDistance(u, v) })).sort((a, b) => a.d - b.d)[0]?.v;
  const distance = tgt ? round2(unitDistance(u, tgt)) : null, reachable = distance == null ? null : roll > distance + EPS;
  // A roll that falls short is a failed charge: the unit doesn't move and doesn't count as having charged.
  if (reachable !== false) addEffect(state, u, { label: "Charged", expires: "end_of_turn" });
  return log(state, { kind: "charge", unit: u.id, name: u.name, dice: dice.map(Number), roll, allowance: allowance(u), target: tgt?.name ?? null, targetId: tgt?.id ?? null, distance, reachable });
}

/** Pile in or consolidate (mode "pile_in" / "consolidate"): a fresh 3-inch move with its own log entry. */
export function startPileIn(state, u, mode = "pile_in") {
  recordMoves(state);
  resetOrigin(u, mode); u.bonus = PILE_IN - Number(u.move || 0);
}

/** Spend CP on a stratagem and log what was used, on which unit. */
export function useStratagem(state, side, strat, u) {
  upgradeState(state);
  // A modifier raises a stratagem's cost by at most 1, and the cost never falls below 0.
  const sc = state.score[side], cpFrom = Number(sc.cp || 0);
  const cp = Math.max(0, Number(strat.cp || 0) + Math.min(RULESET.limits.cpRise, Number(strat.cpChange) || 0));
  if (cp > cpFrom) throw Error("Not enough CP: " + strat.name + " costs " + cp + ", " + sideName(state, side) + " has " + cpFrom);
  cpChange(state, side, -cp, { reason: strat.name, source: "stratagem" });
  return log(state, { kind: "stratagem", side, turnSide: state.turn?.active ?? side, name: strat.name, cp, unit: u?.id ?? null, unitName: u?.name ?? null, cpFrom, cpTo: sc.cp });
}

const PLACE_ACTION = (from, to, u) =>
  to === "reserves" ? "reserves" : to === "embarked" ? "embark" : to === "undeployed" ? "undeploy"
  : from === "embarked" ? "disembark" : from === "undeployed" ? "deploy"
  : ["drop in", "quick arrival", "deploy reserves"].includes(canonicalArrival(u.arrivalMethod)) ? canonicalArrival(u.arrivalMethod) : "deploy reserves";

/* Called on the state about to be saved (or proposed), with the last saved state as prior. Logs moves, a placement
   for each unit whose location changed since prior, and, with opts.by, marks every entry added since prior as that
   actor's (an approved AI proposal: by "ai", with its note). Safe to call again with the same prior. */
export function recordSave(prior, next, opts = {}) {
  next.log ??= [];
  const since = Math.max(Number(prior?.logSeq) || 0, ...(prior?.log || []).map((e) => Number(e.seq) || 0));
  recordMoves(next);
  const before = new Map((prior?.units || []).map((u) => [String(u.id), u.locationState ?? "deployed"]));
  for (const u of next.units || []) {
    if (u.placing) continue; // mid-placement in the app: the saved state still has the unit where it was
    const from = before.get(String(u.id)), to = u.locationState ?? "deployed";
    const mine = (e) => e.kind === "placement" && String(e.unit) === String(u.id);
    if (from != null && from !== to && from !== "destroyed" && to !== "destroyed") {
      const action = PLACE_ACTION(from, to, u);
      const fields = { name: u.name, from, to, action, ...(to === "deployed" ? at(u) : {}), ...(to === "embarked" ? { transport: findUnit(next, u.transportId)?.name ?? null } : {}) };
      const done = next.log.find((e) => mine(e) && Number(e.seq) > since && e.from === from && e.to === to);
      if (done) Object.assign(done, fields); else log(next, { kind: "placement", unit: u.id, side: u.side, ...fields });
    } else if (to === "deployed" && !next.turn?.started) {
      const e = next.log.findLast?.(mine) ?? [...next.log].reverse().find(mine);
      if (e && e.to === "deployed" && (e.x !== round2(u.x) || e.y !== round2(u.y) || e.angle !== round2(u.angle ?? 0))) Object.assign(e, at(u));
    }
  }
  if (Array.isArray(opts.warnings)) noteWarnings(next, opts.warnings);
  if (opts.by) {
    for (const e of next.log) if (Number(e.seq) > since) e.by = opts.by;
    if (opts.note != null && !next.log.some((e) => e.kind === "proposal" && Number(e.seq) > since)) log(next, { kind: "proposal", by: opts.by, note: String(opts.note).slice(0, 500) });
  }
  return next;
}

/* A unit's warnings are kept on the log entry of what it did this phase (its move, else its arrival), so they can be
   read after the phase ends: each save sets them from the table's warnings as they are then (unitWarnings rows), and
   clears them from an entry whose unit has none left. Entries of earlier phases are left as they were. */
const thisPhase = (e, t) => e.round === t.round && e.phase === t.phase && e.side === t.active && !e.stage;
function noteWarnings(state, rows) {
  const t = state.turn || {};
  if (!t.started) return;
  const linesFor = new Map();
  for (const r of rows)
    r.lines.forEach((line, i) => {
      const named = Object.keys(r.lineMids?.[i] || {});
      for (const id of named.length ? named : r.units.map(String)) {
        const list = linesFor.get(String(id)) ?? [];
        if (!list.includes(line)) list.push(line);
        linesFor.set(String(id), list);
      }
    });
  const done = new Set();
  for (const e of [...state.log].reverse()) {
    if (!(e.kind === "move" || (e.kind === "placement" && e.to === "deployed")) || !thisPhase(e, t) || done.has(String(e.unit))) continue;
    done.add(String(e.unit)); // the unit's latest entry this phase
    const lines = linesFor.get(String(e.unit));
    if (lines?.length) e.warnings = lines; else delete e.warnings;
  }
}

/** The warnings kept for unit `unitId` (and the units attached with it) from earlier phases of this battle round, oldest
    first: [{ round, side (the turn's), phase, lines }]. The current phase's are the table's own (unitWarnings). */
export function earlierWarnings(state, unitId) {
  const t = state.turn || {}, u = findUnit(state, unitId);
  if (!u || !t.started) return [];
  const ids = new Set(unitMembers(state, u).map((v) => String(v.id)).concat(String(u.id)));
  const out = [];
  for (const e of state.log || []) {
    if (!e.warnings?.length || !ids.has(String(e.unit)) || e.round !== t.round || thisPhase(e, t)) continue;
    const at = out.find((x) => x.round === e.round && x.side === e.side && x.phase === e.phase);
    if (at) { for (const l of e.warnings) if (!at.lines.includes(l)) at.lines.push(l); }
    else out.push({ round: e.round, side: e.side, phase: e.phase, lines: [...e.warnings] });
  }
  return out;
}

/** Log entries in next that prior lacks or that changed since (a move entry updated in place). */
export function revisionEntries(prior, next) {
  const seen = new Map((prior?.log || []).map((e) => [e.seq != null ? "#" + e.seq : JSON.stringify(e), JSON.stringify(e)]));
  return (next?.log || []).filter((e) => { const k = e.seq != null ? "#" + e.seq : JSON.stringify(e); return !seen.has(k) || seen.get(k) !== JSON.stringify(e); });
}

const inch = (n) => round2(Number(n) || 0) + "″";
const secondariesText = (c, state) => sideName(state, c.side) + " secondaries: " + (c.cards.length ? c.cards.map((x) => x.name + " (" + x.mode + ")" + (x.done ? " ✓" : "")).join(", ") : "none");
const PLACE_TEXT = { deploy: "deploys", reserves: "goes into reserves", embark: "embarks", disembark: "disembarks", undeploy: "is taken off the table", "deploy reserves": "arrives from reserves" };
const placeText = (action) => { const a = canonicalArrival(action), id = Object.keys(ARRIVAL).find((k) => ARRIVAL[k] === a); return id ? "arrives by " + label(id) : PLACE_TEXT[a]; };
/** When a log entry happened, for the game log: "Deployment", "Setup" or "R2 Grunts Shooting". */
export function entryMoment(e, state) {
  if (e.stage === "deployment") return "Deployment";
  if (e.stage === "setup") return "Setup";
  if (e.stage === "muster") return "Muster";
  return "R" + (e.round ?? "?") + " " + sideName(state, e.side) + " " + (PHASE_LABEL[e.phase] || e.phase || "");
}
/** entryMoment for a whole log. Entries written before stages were recorded are placed by position: everything up to
    the end of deployment (or, without one, before the first phase change) happened before the battle. */
export function logMoments(log, state) {
  const list = log || [];
  let end = list.findIndex((e) => e.kind === "deployment_end");
  if (end < 0) { const ph = list.findIndex((e) => e.kind === "phase"); end = ph >= 0 ? ph - 1 : state?.turn?.started ? -1 : list.length - 1; }
  const start = list.findIndex((e) => e.kind === "deployment_start");
  return list.map((e, i) => (e.stage || i > end ? entryMoment(e, state) : start >= 0 && i < start ? "Setup" : "Deployment"));
}

/* An attack as one line: each step's target number, dice (a re-rolled die as "1→5", a dropped one as "(5 dropped)")
   and result. */
export const rolled = (dice, re, drop) => {
  const was = new Map((re || []).map(([i, v]) => [i, v])), gone = new Set(drop || []);
  return "[" + (dice || []).map((d, i) => { const t = was.has(i) ? was.get(i) + "→" + d : d; return gone.has(i) ? "(" + t + " dropped)" : t; }).join(", ") + "]";
};
function attackText(e, nm) {
  const parts = [], need = (n, on) => (n ?? on) == null ? "" : (n ?? on) + "+ "; // the AI's attacks have no target number
  if (e.autoHit) parts.push("automatic, " + (e.hitCount ?? e.attacks ?? 0) + " hits");
  else if (e.hits?.length) {
    const extra = [e.hitExtra ? e.hitExtra + " extra" : null, e.autoWounds ? e.autoWounds + " auto-wounding" : null].filter(Boolean);
    parts.push("hit " + need(e.hitNeed, e.hitOn) + rolled(e.hits, e.hitRe, e.hitDrop) + " = " + (e.hitCount ?? 0) + " hits" + (extra.length ? " (" + extra.join(", ") + ")" : ""));
  } else if (e.attacks != null) parts.push(e.attacks + " attacks");
  if (e.wounds?.length) parts.push("wound " + need(e.woundNeed, e.woundOn) + rolled(e.wounds, e.woundRe, e.woundDrop) + " = " + (e.woundCount ?? 0) + " wounds" + (e.dev ? ", " + e.dev + " as mortal wounds" : ""));
  if (e.saves?.length) parts.push("save " + need(e.saveNeed, e.saveOn) + rolled(e.saves, e.saveRe, e.saveDrop) + " = " + (e.failed ?? 0) + " failed");
  else if (e.failed) parts.push("no save, " + e.failed + " failed");
  if (e.dmgDice?.length) parts.push("damage " + rolled(e.dmgDice));
  if (e.ignoreDice?.length) parts.push(label("ignoreWounds") + " " + e.ignoreOn + "+ " + rolled(e.ignoreDice));
  const dmg = (e.damage || []).reduce((a, b) => a + b, 0);
  if (dmg) parts.push(dmg + " damage");
  if (e.mortal) parts.push(e.mortal + " mortal");
  if (!dmg && !e.mortal) parts.push("no damage");
  else if (e.slain != null) parts.push(e.slain + " slain" + (e.wiped ? ", unit wiped out" : ""));
  return (e.attacker != null ? nm(e.attacker) + " · " : "") + (e.weapon || "Attack") + " → " + nm(e.target) + ": " + parts.join("; ");
}
/* Dice rolled with no purpose the app knows: plain D6/2D6/D3, or a batch against a target number. */
function diceText(e) {
  const d = e.dice || [];
  if (e.d3) return "D3 = " + Math.ceil(d[0] / 2);
  if (e.need) return d.length + " rolled, " + e.need + "+ " + rolled(d) + " = " + d.filter((x) => x >= e.need).length + " successes";
  return d.length === 1 ? "D6 = " + d[0] : d.join(" + ") + " = " + d.reduce((a, b) => a + b, 0);
}

/** One line describing a log entry, for captions and the game log. */
export function entryText(e, state) {
  const nm = (id, fallback) => findUnit(state || {}, id)?.name ?? fallback ?? "a unit";
  const side = (s) => sideName(state, s);
  const pre = e.by === "ai" && e.kind !== "proposal" ? "AI: " : "";
  const t = (() => {
    switch (e.kind) {
      case "move": return e.correction ? e.name + " adjusted " + inch(e.distance) + " (" + [e.moveKind && e.moveKind !== "move" ? e.moveKind.replace(/_/g, " ") : null, e.routed ? "route" : null, "correction"].filter(Boolean).join(", ") + ")" : e.name + " " + (MOVE_VERB[e.moveKind] || MOVE_VERB[e.mode] || "moves") + " " + inch(e.distance) + (e.routed ? " (route)" : "");
      case "visit": return "Back to " + (PHASE_LABEL[e.to?.phase] || e.to?.phase) + " to correct the board";
      case "visit_end": return "Returned to Round " + e.to?.round + " · " + side(e.to?.active) + " · " + (PHASE_LABEL[e.to?.phase] || e.to?.phase);
      case "advance": return e.name + " advances +" + inch(e.dice?.[0]) + " (allowance " + inch(e.allowance) + ")" + (ROLLED_BY[e.rolledBy] ?? "");
      case "advance_reroll": return e.name + " re-rolls its Advance (" + e.via + "): " + e.from + " → " + e.to + "″" + (ROLLED_BY[e.rolledBy] ?? "");
      case "advance_cancel": return e.name + " cancels its Advance";
      case "charge": return e.name + " charge roll " + e.roll + " (" + (e.dice || []).join("+") + ")" + (e.target ? " at " + e.target + " " + inch(e.distance) + (e.reachable ? ", roll beats the distance (path not checked)" : ", short") : "");
      case "placement": return e.name + " " + (placeText(e.action) || e.action) + (e.action === "embark" && e.transport ? " in " + e.transport : "");
      case "stratagem": return side(e.side) + " use " + e.name + " (" + e.cp + "CP)" + (e.unitName ? " on " + e.unitName : "") + " · CP " + e.cpFrom + "→" + e.cpTo;
      case "attack": return attackText(e, nm);
      case "dice": return "Dice: " + diceText(e);
      case "nerve": return e.name + " " + label("nerveTest").toLowerCase() + " " + (e.dice || []).join(" + ") + " = " + (e.dice || []).reduce((a, b) => a + b, 0) + (e.ld != null ? " vs Ld " + e.ld + "+: " + (e.passed ? "passed" : label("shaken").toLowerCase()) : " (no Leadership on file)");
      case "damage": return e.name + " takes " + e.amount + " damage" + (e.removed ? ", " + e.removed + " model(s) removed" : "") + (e.destroyed ? ", destroyed" : "");
      case "casualties": return e.name + ": " + e.removed + " model(s) removed" + (e.models?.length ? ": " + e.models.join(", ") : "");
      case "destroyed": return e.name + " destroyed";
      case "revive": return e.name + ": a model is back";
      case "restored": return e.name + " back on the table";
      case "effect": return e.name + ": " + e.label;
      case "phase": case "phase_set": return "Round " + e.to?.round + " · " + side(e.to?.active) + " · " + (PHASE_LABEL[e.to?.phase] || e.to?.phase);
      case "score": return side(e.side) + " " + (e.mission ? "score " + e.mission : (e.score === "cp" ? "CP" : e.score) + " " + (e.delta > 0 ? "+" : "") + e.delta) + (e.reason ? " (" + e.reason + ")" : "");
      case "muster": return "Muster: " + (e.armies?.p1 ?? side("p1")) + " vs " + (e.armies?.p2 ?? side("p2")) + " · map " + (e.map?.id ?? "plain board") + " (" + (e.map?.how === "rolled" ? "rolled " + e.map.roll : e.map?.how || "picked") + ")";
      case "deployment_start": return "Deployment starts · attacker " + side(e.attacker);
      case "deployment_end": return "Deployment done · " + side(e.first) + " go first";
      case "datasheet_fix": { const sh = catalog.find((x) => x.slug === e.sheet)?.name || e.sheet; return sh + " " + e.name + ": " + e.key + (e.value == null ? " correction removed" : " " + (e.was ?? "–") + " → " + e.value); }
      case "gear": return e.name + ": " + (e.models || []).map((n) => "#" + n).join(", ") + " now carry " + ((e.gear || []).join(", ") || "nothing");
      case "secondary": return side(e.side) + " " + ({ remove: "put back", undiscard: "take back the discard of" }[e.action] || e.action) + " " + e.name + (e.action === "draw" || e.action === "choose" ? " (" + e.mode + ")" : "");
      case "proposal": return "AI proposal approved" + (e.modified ? " with the player's changes" : "") + (e.via === "chat" ? " in chat" : "") + (e.note ? ": " + e.note : "");
      default: return e.kind + (e.name ? " " + e.name : "");
    }
  })();
  return pre + t + (e.late ? " (added later)" : "");
}

/** Caption lines for one step of a replay: the entries the revision added, else what changed between the states. */
export function stepCaption(prior, next) {
  const lines = revisionEntries(prior, next).map((e) => entryText(e, next));
  if (lines.length) return lines;
  return describeChanges(prior, next).map((c) =>
    c.type === "moved" ? c.unit + " moved " + inch(c.distance)
    : c.type === "location" ? c.unit + ": " + c.from + " → " + c.to
    : c.type === "models" ? c.unit + ": " + c.from + " → " + c.to + " models"
    : c.type === "wounds" ? c.unit + ": wounds " + c.from + " → " + c.to
    : c.type === "effects" ? c.unit + ": " + (c.effects.join(", ") || "no effects")
    : c.type === "score" ? sideName(next, c.side) + " " + c.kind + " " + c.from + " → " + c.to
    : c.type === "added" ? c.unit + " added"
    : c.type === "removed" ? c.unit + " removed"
    : c.type === "secondaries" ? secondariesText(c, state)
    : c.text || c.type);
}

/* Rolling back to a point in the game. points: the game's effective revisions in order, each
   { revision, logSeq, turn, setup } (logSeq is the highest log entry number in that revision's state). */
/** The game as of log entry seq: the last save before a later entry was added (null if it isn't saved yet). */
export function revisionForEntry(points, seq) {
  seq = Number(seq);
  if (!(seq > 0)) return null;
  const n = (p) => Number(p.logSeq) || 0;
  const same = points.filter((p) => n(p) === seq);
  if (same.length) return same.at(-1).revision;
  return points.find((p) => n(p) > seq)?.revision ?? null;
}
/** The first save at a turn and phase ({round, active, phase}), or at the start of deployment ("deployment"). */
export function revisionForTurn(points, t) {
  const hit = t === "deployment" ? (p) => !!p.setup?.deploying
    : (p) => p.turn?.started && Number(p.turn.round) === Number(t.round) && p.turn.active === t.active && p.turn.phase === t.phase;
  return points.find(hit)?.revision ?? null;
}

/* ---------- compact summaries (for MCP / AI opponents) ---------- */

export function unitSummary(u, opts = {}) {
  const slain = (u.models || []).filter((m) => m.slain).length, alive = (u.models?.length || 0) - slain, lost = u.casualties?.length || 0;
  const s = {
    id: u.id, name: u.name, side: u.side, status: u.locationState,
    models: alive + "/" + (alive + slain + lost),
  };
  // Slain models wait on the table to be removed; they don't fight back, score or hold anything.
  if (slain) { s.slain = slain; if (!alive) s.allSlain = true; }
  if (u.locationState === "deployed") { s.x = round2(u.x); s.y = round2(u.y); if (u.vehicle && u.angle) s.angle = round2(u.angle); }
  if (u.wounds) {
    const hurt = (u.models || []).filter((m) => !m.slain && m.wounds < maxWounds(u, m)).map((m) => m.wounds);
    s.W = u.wounds;
    if (hurt.length) s.wounded = hurt;
  }
  s.move = allowance(u) == null ? "no limit" : round2(allowance(u));
  if (u.spent && u.locationState === "deployed") s.moved = round2(u.spent);
  if (u.attachedTo != null) s.attachedTo = u.attachedTo;
  if (u.transportId != null && u.locationState === "embarked") s.in = u.transportId;
  if (u.effects?.length) s.effects = u.effects.map((e) => e.label);
  if (u.datasheet) s.datasheet = u.datasheet;
  if (opts.loadout && u.loadout?.length) s.loadout = u.loadout;
  if (u.needsEmergencyDisembark) s.emergencyDisembark = true;
  return s;
}

/** Nearest enemy units for each friendly unit (edge-to-edge). */
export function threatMap(state, side, limit = 3) {
  const mine = state.units.filter((u) => u.side === side && isOnTable(u));
  const theirs = state.units.filter((u) => u.side !== side && isOnTable(u));
  return mine.map((u) => ({
    id: u.id, name: u.name,
    nearest: theirs.map((v) => ({ id: v.id, name: v.name, d: round2(unitDistance(u, v)) })).sort((a, b) => a.d - b.d).slice(0, limit),
  }));
}

/* ---------- diffs between states (events feed) ---------- */

/* A game's saved history once undos and redos are applied. Each `undo` revision reverts the latest effective
   revision (it saved that revision's prior state again); each `redo` re-applies the latest undone one. Any other
   save ends the chance to redo. Undo next reverts effective.at(-1); redo next re-applies redoable.at(-1). */
export function savedHistory(events) {
  const effective = [], redoable = [];
  for (const e of events || []) {
    if (e.action === "undo") { if (effective.length) redoable.push(effective.pop()); }
    else if (e.action === "redo") { if (redoable.length) effective.push(redoable.pop()); }
    else { effective.push(Number(e.revision)); redoable.length = 0; }
  }
  return { effective, redoable };
}

/* Which revision a saved undo ("undo") or redo ("redo") applies to, given the game's events and the revision the
   table shows. The list must end at that revision: if it doesn't, the game moved on (or the list was cut short), and
   acting on it would write over a newer change. noStart: the history keeps no state before its first row (the game
   was in Muster then), so that row can't be undone. */
export function savedStepTarget(events, kind, baseRevision, { noStart = false } = {}) {
  const last = events?.length ? Number(events.at(-1).revision) : 0;
  if (last !== Number(baseRevision)) return { error: "stale" };
  const h = savedHistory(events), revision = kind === "undo" ? h.effective.at(-1) : h.redoable.at(-1);
  // A history whose first row is past revision 1, or that keeps no state before it, starts at a keyframe with nothing
  // before it (the saves before it were Muster saves, kept without history): there is nothing to go back to.
  if (kind === "undo" && revision != null && revision === Number(events[0].revision) && (revision > 1 || noStart)) return { error: "nothing" };
  return revision == null ? { error: "nothing" } : { revision };
}

/** The change a save stores (E.stateChange), carrying in e what describeChanges says about the save, so the AI's
    event feed can report it without the state before. null when no exact change exists (save a keyframe). */
export function recordChange(prior, next) {
  const c = stateChange(prior, next);
  if (!c) return null;
  const e = describeChanges(prior, next);
  if (e.length) c.e = e;
  return c;
}
export function describeChanges(prev, next) {
  const out = [];
  if (!prev || !next) return out;
  const pt = prev.turn || {}, nt = next.turn || {};
  if (pt.round !== nt.round || pt.active !== nt.active || pt.phase !== nt.phase)
    out.push({ type: "phase", text: "Round " + nt.round + " · " + sideName(next, nt.active) + " · " + (PHASE_LABEL[nt.phase] || nt.phase) });
  for (const s of SIDES) {
    const a = prev.score?.[s] || {}, b = next.score?.[s] || {};
    for (const k of ["primary", "secondary", "cp"]) if (Number(a[k] || 0) !== Number(b[k] || 0)) out.push({ type: "score", side: s, kind: k, from: Number(a[k] || 0), to: Number(b[k] || 0) });
    const cards = (x) => (x.secondaries || []).map((c) => ({ name: c.name, mode: c.mode, done: !!c.done }));
    if (JSON.stringify(cards(a)) !== JSON.stringify(cards(b))) out.push({ type: "secondaries", side: s, cards: cards(b) });
  }
  const pu = new Map((prev.units || []).map((u) => [String(u.id), u]));
  for (const u of next.units || []) {
    const o = pu.get(String(u.id));
    if (!o) { out.push({ type: "added", unit: u.name }); continue; }
    if (o.locationState !== u.locationState) out.push({ type: "location", unit: u.name, id: u.id, from: o.locationState, to: u.locationState });
    else if (u.locationState === "deployed" && (Math.abs(o.x - u.x) > 0.01 || Math.abs(o.y - u.y) > 0.01 || (o.angle || 0) !== (u.angle || 0)))
      // A routed move's distance is its route's cost this phase, as its log entry gives it.
      out.push({ type: "moved", unit: u.name, id: u.id, from: [round2(o.x), round2(o.y)], to: [round2(u.x), round2(u.y)], distance: routeDistance(u, fromOrigin(u)) ?? round2(Math.hypot(o.x - u.x, o.y - u.y)) });
    const om = o.models?.length || 0, nm = u.models?.length || 0;
    if (om !== nm) out.push({ type: "models", unit: u.name, id: u.id, from: om, to: nm });
    const ow = (o.models || []).reduce((s, m) => s + (m.wounds || 0), 0), nw = (u.models || []).reduce((s, m) => s + (m.wounds || 0), 0);
    if (om === nm && ow !== nw) out.push({ type: "wounds", unit: u.name, id: u.id, from: ow, to: nw });
    const oe = (o.effects || []).map((e) => e.label).sort().join("|"), ne = (u.effects || []).map((e) => e.label).sort().join("|");
    if (oe !== ne) out.push({ type: "effects", unit: u.name, id: u.id, effects: (u.effects || []).map((e) => e.label) });
  }
  const kept = new Set((next.units || []).map((u) => String(u.id)));
  for (const u of prev.units || []) if (!kept.has(String(u.id))) out.push({ type: "removed", unit: u.name, id: u.id });
  return out;
}

/** Re-apply a proposal made against `base` onto `current` (the game moved on since). Takes from the proposal every unit
 *  and every other game field it changed, and appends the log entries it added. Returns { state } or, when the game
 *  changed something the proposal also changes, { conflicts: [names] }. Sizes filled in from datasheets don't count. */
export function rebaseProposal(base, proposed, current) {
  const plain = (u) => { if (!u) return "null"; const v = structuredClone(u); delete v.footprint; for (const m of v.models || []) delete m.footprint; return JSON.stringify(v); };
  const byId = (st) => new Map((st?.units || []).map((u) => [String(u.id), u]));
  const b = byId(base), c = byId(current), out = structuredClone(current), conflicts = [];
  for (const pu of proposed.units || []) {
    const id = String(pu.id), bu = b.get(id);
    if (plain(bu) === plain(pu)) continue;               // the proposal didn't touch this unit
    if (plain(bu) !== plain(c.get(id))) { conflicts.push(pu.name); continue; }
    const k = out.units.findIndex((u) => String(u.id) === id);
    if (k < 0) out.units.push(structuredClone(pu)); else out.units[k] = structuredClone(pu);
  }
  for (const key of Object.keys(proposed)) {
    if (["units", "log", "logSeq", "journal"].includes(key)) continue; // the journal is each revision's own record
    const pb = JSON.stringify(base?.[key]), pp = JSON.stringify(proposed[key]);
    if (pb === pp) continue;
    if (pb !== JSON.stringify(current?.[key])) { conflicts.push(key); continue; }
    out[key] = structuredClone(proposed[key]);
  }
  if (conflicts.length) return { conflicts };
  const since = Math.max(Number(base?.logSeq) || 0, ...(base?.log || []).map((e) => Number(e.seq) || 0));
  for (const e of (proposed.log || []).filter((e) => Number(e.seq) > since)) logEntry(out, { ...e, seq: undefined });
  return { state: out };
}

/** Plain-language lines for the parts of a proposal the board can't show: going into reserves or a transport,
 *  score, phase and effects. Moves and arrivals on the table are left out (the board draws them). */
export function offTableChanges(prev, next) {
  const name = (id) => (next?.units || []).find((u) => String(u.id) === String(id))?.name;
  const where = (u, st) => (st === "embarked" ? "embarked in " + (name(u?.transportId) || "a transport") : st === "undeployed" ? "still to place" : st);
  const byName = new Map((next?.units || []).map((u) => [u.name, u]));
  const out = [];
  for (const c of describeChanges(prev, next)) {
    if (c.type === "moved" || (c.type === "location" && c.to === "deployed")) continue;
    if (c.type === "location") out.push(c.unit + ": " + where(null, c.from) + " → " + where(byName.get(c.unit), c.to));
    else if (c.type === "score") out.push(sideName(next, c.side) + " " + c.kind + " " + c.from + " → " + c.to);
    else if (c.type === "effects") out.push(c.unit + ": effects " + (c.effects.length ? c.effects.join(", ") : "cleared"));
    else if (c.type === "secondaries") out.push(secondariesText(c, next));
    else if (c.type === "models") out.push(c.unit + ": models " + c.from + " → " + c.to);
    else if (c.type === "wounds") out.push(c.unit + ": wounds " + c.from + " → " + c.to);
    else if (c.type === "phase" || c.type === "added") out.push(c.text || c.unit + " added");
    else if (c.type === "removed") out.push(c.unit + " removed");
  }
  return out;
}

