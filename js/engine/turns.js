// Engine module: turns. Part of the shared engine (no DOM, no network); js/engine.js is the public entry.
import { RULESET } from "../ruleset.js";
import { centresOf, clamp, modelCenter } from "./geometry.js";
import { PHASES, PILE_IN, ROUTE_KEYS, SIDES, defaultTurn, expireEffects, isOnTable, log, measureOrigin, otherSide as other, phasePrompts, resetOrigin, upgradeState } from "./state.js";
import { cpRule, removeSlain, sideCpRules, warlordHas } from "./rules.js";
import { cpChange, cpStatus } from "./scoring.js";
import { recordMoves } from "./log.js";

/* ---------- turn structure ---------- */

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
  // The battle opens in round 1's first command phase, which gives each side its command-phase CP (once: finishing
  // deployment again gives no more).
  for (const s of SIDES) if (!(state.score[s].cpLog || []).some((r) => r.source === "command" && Number(r.round) === 1))
    cpChange(state, s, RULESET.cpPerCommandPhase, { reason: "command phase", source: "command" });
  log(state, { kind: "deployment_end", first: firstSide, rolloff: rolloff || null });
  return state.turn;
}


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
  if (gameOver) { t.over = true; t.phase = PHASES.at(-1); } // a finished game stays in the last End of turn
  if (t.phase === "command" && !gameOver) {
    expired.push(...expireEffects(state, { type: "command_start", side: t.active, round: t.round }));
    if (opts.autoCP !== false) for (const s of SIDES) cpChange(state, s, RULESET.cpPerCommandPhase, { reason: "command phase", source: "command" });
  }
  for (const s of SIDES) state.score[s].cpByRound[t.round] = state.score[s].cp;
  // Each phase starts with fresh movement origins; modifiers (advance, charge) clear.
  for (const u of state.units) { u.bonus = 0; delete u.moveMode; delete u.extraMove; if (u.locationState === "deployed") resetOrigin(u); }
  t.started = true;
  delete t.set; // reached by advancing, not by setting the marker
  log(state, { kind: "phase", from, to: { round: t.round, active: t.active, phase: t.phase }, expired: expired.length });
  return { from, to: { ...t }, turnEnded, roundEnded, gameOver, expired, prompts: phasePrompts(state) };
}

/** The army's extra-CP rules for the current command phase: [{ rule, cp, key, auto, reason }]. Round-start rules come
    in the round's first command phase, your-command rules in this side's own one, and rules timed otherwise are offered
    in every command phase. auto: the rule applies for certain (no condition, or its Warlord condition holds). key names
    the occasion (round/active/rule); an offer whose key the side has applied (score.cpRulesApplied) is left out. Only a
    command phase reached by advancing has offers: not a correction visit, nor a turn marker set by hand (turn.set).
    Automatic offers fit within the side's room under the cap (cpStatus); one that doesn't is offered, not added. */
export function commandCpOffers(state, side, lib, sheetsOf) {
  const t = state?.turn;
  // Round 1's first command phase is played straight after deployment, before the turn marker has started.
  if (!t || !(t.started || state.setup?.deployed) || t.phase !== "command" || t.visit || t.set || t.over) return [];
  const done = new Set(state.score?.[side]?.cpRulesApplied || []), out = [];
  // Automatic offers share the room left under the per-round cap, in order; one that doesn't fit is offered instead.
  let room = state.score?.[side] ? cpStatus(state, side).room : Infinity;
  for (const r of sideCpRules(state, side, lib, sheetsOf)) {
    const c = cpRule(r);
    if (!c) continue;
    if (c.when === "round_start" && t.active !== t.first) continue;
    if (c.when === "your_command" && t.active !== side) continue;
    const key = t.round + "/" + t.active + "/" + r.name;
    if (done.has(key)) continue;
    let auto = false, reason;
    if (c.when === "other") reason = "Its timing isn't a command phase or the start of the battle round: check when it applies";
    else if (c.condition === null) { auto = true; reason = c.when === "round_start" ? "Start of the battle round" : "Your Command phase"; }
    else if (c.condition === "warlord_has") {
      auto = warlordHas(state, side, r.name, lib, sheetsOf);
      reason = auto ? "Your Warlord has " + r.name : "Only if your Warlord has " + r.name + ", and it doesn't seem to";
    } else reason = "Only if: " + c.condition;
    if (auto && c.cp > room) { auto = false; reason = "Over the " + RULESET.cpPerRoundCap + "-per-round cap: take it only if a rule allows it (" + reason + ")"; }
    else if (auto) room -= c.cp;
    out.push({ rule: { name: r.name, source: r.source, kind: r.kind, summary: c.text }, cp: c.cp, when: c.when, condition: c.condition, key, auto, reason });
  }
  return out;
}

export function setPhase(state, { round, active, phase }) {
  upgradeState(state);
  recordMoves(state);
  if (round != null) state.turn.round = clamp(Math.floor(round), 1, 5);
  if (active && SIDES.includes(active)) state.turn.active = active;
  if (phase && PHASES.includes(phase)) state.turn.phase = phase;
  delete state.turn.visit; // setting the turn outright ends any correction visit
  state.turn.set = true; // a marker set by hand is a correction, not the start of a phase: no CP, no command-phase offers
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
    // The route of the move made in that phase is on the log entry, keyed by model number. It is shown (u.priorRoutes,
    // one per model in the unit's order, display only) while the models are where they ended.
    if (e?.routed && Number.isFinite(e.distance)) {
      const now = centresOf(u), by = new Map(e.paths.map((p) => [p.mid, p.pts])), routes = u.models.map((m) => by.get(m.mid));
      if (routes.every((r, k) => r?.length && Math.hypot(r[r.length - 1][0] - now[k][0], r[r.length - 1][1] - now[k][1]) < 0.05)) {
        u.priorRoutes = structuredClone(routes);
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
      // A nudge to a unit whose move in this phase is still open: that entry takes in the correction (see recordMoves).
      // A later origin reset clears the mark.
      const open = (state.log || []).some((e) => e.kind === "move" && !e.correction && String(e.unit) === String(u.id) && e.mode === (sv.moveMode || "move")
        && e.round === t.round && e.side === t.active && e.phase === t.phase);
      if (open && now.some((p, k) => p[0] !== sv.at[k][0] || p[1] !== sv.at[k][1])) o.nudged = true;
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
