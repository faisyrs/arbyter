// Engine module: scoring. Part of the shared engine (no DOM, no network); js/engine.js is the public entry.
import { RULESET } from "../ruleset.js";
import { catalog, normName, vpTotal } from "./datasheets.js";
import { SIDES, log, moment, sideName, upgradeState } from "./state.js";
import { label } from "./vocabulary.js";

/* ---------- scoring ---------- */
// Per-round score sheet: score[side].sheet[round][key] = {n, vp, kind:'primary'|'secondary', mission, label, eob}
// Totals are always recomputed from the sheet (primary cap 45, secondary cap 45, battle-ready 10).
export const CAPS = { primary: 45, secondary: 45, painted: 10 };

export function conditionKey(kind, mission, index) { return (kind === "primary" ? "P|" : "S|") + mission + "|" + index; }
export const isCounter = (c) => !!(c.per_each || c.per);

export function setCondition(state, side, round, { kind, mission, index, vp, label, n, eob }) {
  upgradeState(state);
  const sc = state.score[side], r = String(round || state.turn.round);
  sc.sheet[r] ??= {};
  const key = conditionKey(kind, mission, index);
  const v = Math.max(0, Math.floor(Number(n) || 0));
  if (!v) delete sc.sheet[r][key];
  else sc.sheet[r][key] = { n: v, vp: Number(vp) || 0, kind, mission, label: label ? String(label).slice(0, 140) : undefined, eob: eob || undefined };
  recomputeScore(state, side);
  log(state, { kind: "score", side, score: kind, mission, n: v, round: Number(r) });
  return sc;
}

export function recomputeScore(state, side) {
  const sc = state.score[side];
  let p = 0, s2 = 0;
  for (const r of Object.keys(sc.sheet || {})) for (const e of Object.values(sc.sheet[r])) {
    const v = e.n * e.vp;
    if (e.kind === "primary") p += v; else s2 += v;
  }
  sc.primary = Math.max(0, Math.min(CAPS.primary, p));
  sc.secondary = Math.max(0, Math.min(CAPS.secondary, s2));
  return sc;
}

/* ---------- command points ---------- */
const CP_SOURCES = ["command", "rule", "discard", "stratagem", "manual"];

/** Command points a side has gained in a battle round (the current one by default), from the ledger. */
export function cpGained(state, side, round) {
  upgradeState(state);
  const r = Number(round ?? moment(state).round);
  return (state.score[side].cpLog || []).reduce((n, e) => (e.gain && Number(e.round) === r ? n + e.delta : n), 0);
}
/** The CP a side is still due from command phases in the battle round (the current one by default): during the round's
    first player turn, once the battle has started, the second command phase's CP is still to come. */
function cpStillDue(state, round) {
  const t = state?.turn || {}, at = t.visit?.from || t;
  const started = t.started || state?.setup?.deployed;
  return started && !at.over && at.active === at.first && Number(at.round) === Number(round ?? moment(state).round) ? RULESET.cpPerCommandPhase : 0;
}
/** Where a side stands against the per-round gain cap. held is the command-phase CP still due this round; room is what
    the side may still gain without passing the cap once that arrives. */
export function cpStatus(state, side) {
  const cap = RULESET.cpPerRoundCap, gained = cpGained(state, side), held = cpStillDue(state);
  return { cp: Number(state.score[side].cp || 0), gained, cap, held, room: Math.max(0, cap - gained - held) };
}
/** The one way CP changes. Appends a ledger row; a gain past the cap (counting the command-phase CP still held for this
    round) is allowed and reported as `over`, and its row is marked. The command phase's own CP never marks its row: the
    gain that went past the room is the one marked. */
export function cpChange(state, side, delta, { reason, source = "manual", rule, gain } = {}) {
  upgradeState(state);
  if (!SIDES.includes(side)) throw Error("Unknown side");
  if (!CP_SOURCES.includes(source)) throw Error("Unknown CP source " + source);
  const sc = state.score[side], d = Number(delta) || 0, m = moment(state);
  if (!d) { const st = cpStatus(state, side); return { ...st, over: st.gained + st.held > st.cap }; } // nothing changed: no row, no log
  sc.cp = Math.max(0, Number(sc.cp || 0) + d);
  sc.cpByRound[state.turn.round] = sc.cp;
  const row = { round: m.round, phase: m.phase, delta: d, reason: reason ? String(reason).slice(0, 120) : undefined, source, ...(rule ? { rule: String(rule).slice(0, 120) } : {}), gain: gain ?? d > 0 };
  sc.cpLog.push(row);
  if (sc.cpLog.length > 200) sc.cpLog.splice(0, sc.cpLog.length - 200);
  if (source !== "command" && source !== "stratagem") log(state, { kind: "score", side, score: "cp", delta: d, reason }); // those two have their own log lines
  const { cp, gained, cap, held } = cpStatus(state, side);
  const over = gained + held > cap;
  if (over && row.gain && d > 0 && source !== "command") row.over = true;
  return { cp, gained, cap, held, over };
}

/** Manual adjustment (also used by the MCP 'score' op without a mission). */
export function addVP(state, side, kind, delta, reason) {
  upgradeState(state);
  if (!SIDES.includes(side)) throw Error("Unknown side");
  if (!["primary", "secondary", "cp"].includes(kind)) throw Error("kind must be primary, secondary or cp");
  const sc = state.score[side];
  let cpResult = {};
  if (kind === "cp") {
    cpResult = cpChange(state, side, Number(delta || 0), { reason, source: "manual" }); // logs its own score entry
  } else {
    const r = String(moment(state).round);
    sc.sheet[r] ??= {};
    const key = (kind === "primary" ? "P|" : "S|") + "Adjustment|0";
    const cur = sc.sheet[r][key]?.n || 0;
    // adjustments are stored as n × 1 VP and may be negative in total
    const n = cur + Number(delta || 0);
    if (!n) delete sc.sheet[r][key]; else sc.sheet[r][key] = { n, vp: 1, kind, mission: "Adjustment" };
    recomputeScore(state, side);
    log(state, { kind: "score", side, score: kind, delta: Number(delta), reason });
  }
  sc.history.push({ round: moment(state).round, phase: moment(state).phase, kind, delta: Number(delta), reason: reason ? String(reason).slice(0, 120) : undefined });
  if (sc.history.length > 200) sc.history.shift();
  return { side, primary: sc.primary, secondary: sc.secondary, cp: sc.cp, total: vpTotal(sc), ...(kind === "cp" ? { gained: cpResult.gained, cap: cpResult.cap, over: cpResult.over } : {}) };
}

export function setPainted(state, side, on) { upgradeState(state); state.score[side].painted = !!on; return state.score[side]; }

/** The CP a secondary discarded now would gain for a side: { cp, why }. 1 in the side's own End of turn while the cap
    has room; otherwise 0, why "notEndOfTurn" (the CP is for discarding at the end of your turn) or "capped". */
export function discardCpNow(state, side) {
  upgradeState(state);
  const m = moment(state);
  if (m.phase !== "end" || m.active !== side) return { cp: 0, why: "notEndOfTurn" };
  return cpStatus(state, side).room >= 1 ? { cp: 1, why: null } : { cp: 0, why: "capped" };
}
/** A discarded card's CP goes back: in the round it was gained it lowers that round's gained; in a later round it is a
    plain -1. */
function returnDiscardCp(state, side, card) {
  if (card.cpGained) {
    const same = card.cpRound == null || Number(card.cpRound) === Number(moment(state).round);
    cpChange(state, side, -card.cpGained, { reason: card.name, source: "discard", gain: same });
  }
  delete card.cpGained; delete card.cpRound;
}

/* One secondary mission card: draw or choose it (new name), mark it done or not (done), or discard it (remove).
   Logged, so the AI and replay see which cards a player had. */
export function setSecondary(state, side, c) {
  upgradeState(state);
  if (!SIDES.includes(side)) throw Error("Unknown side");
  const list = state.score[side].secondaries, name = String(c?.name || "").trim();
  if (!name) throw Error("Secondary name required");
  const i = list.findIndex((x) => x.name.toLowerCase() === name.toLowerCase());
  const entry = (action, card) => log(state, { kind: "secondary", side, name: card.name, mode: card.mode, action });
  if (c.remove) { // put back: chosen by mistake, as if never drawn (a discard's CP goes back with it)
    if (i < 0) throw Error(name + " isn't an active secondary for " + sideName(state, side));
    const [gone] = list.splice(i, 1);
    returnDiscardCp(state, side, gone);
    return entry("remove", gone);
  }
  if (c.discard != null) { // discarded cards stay listed (they can't be drawn again)
    if (i < 0) throw Error(name + " isn't an active secondary for " + sideName(state, side));
    if (!!c.discard === !!list[i].discarded) return null;
    const card = list[i], now = discardCpNow(state, side);
    if (c.discard) {
      card.discarded = true;
      if (now.cp) { cpChange(state, side, now.cp, { reason: card.name, source: "discard" }); card.cpRound = Number(moment(state).round); }
      card.cpGained = now.cp;
    } else {
      delete card.discarded;
      returnDiscardCp(state, side, card);
    }
    const e = entry(c.discard ? "discard" : "undiscard", card);
    if (c.discard) { e.cp = now.cp; if (now.why === "capped") e.capped = true; if (now.why === "notEndOfTurn") e.notEndOfTurn = true; }
    return e;
  }
  if (i >= 0) {
    if (c.done == null || !!c.done === !!list[i].done) return null;
    list[i].done = !!c.done;
    // The round (and whose turn) it scored in: now, or an earlier round the player picks.
    if (c.done) { const t = moment(state); list[i].doneRound = Number(c.round ?? t.round) || null; list[i].doneSide = c.round != null ? side : t.active ?? side; }
    else { delete list[i].doneRound; delete list[i].doneSide; }
    return entry(c.done ? "complete" : "reopen", list[i]);
  }
  const card = { name, mode: c.mode === "fixed" ? "fixed" : "tactical", vp: Number(c.vp || 0), done: !!c.done };
  list.push(card);
  return entry(card.mode === "fixed" ? "choose" : "draw", card);
}
/** Draw a tactical secondary at random from the cards this side doesn't hold (held, scored or discarded). In the
    first battle round a card that must be redrawn then (catalog scoring.redraw "must_round1") goes back and another is
    drawn; one that can be redrawn ("can_round1") is drawn with canRedraw. Returns {name, canRedraw, redrawn} or null. */
export function drawSecondary(state, side, catalog, rng = Math.random) {
  upgradeState(state);
  const held = new Set(state.score[side].secondaries.map((c) => normName(c.name)));
  let pool = (catalog || []).filter((c) => !held.has(normName(c.mission_name)));
  const round1 = Number(moment(state).round) === 1, redrawn = [];
  for (;;) {
    if (!pool.length) return null;
    const card = pool[Math.min(pool.length - 1, Math.floor(rng() * pool.length))];
    if (round1 && card.scoring?.redraw === "must_round1" && pool.length > 1) { redrawn.push(card.mission_name); pool = pool.filter((c) => c !== card); continue; }
    setSecondary(state, side, { name: card.mission_name, mode: "tactical" });
    return { name: card.mission_name, canRedraw: round1 && card.scoring?.redraw === "can_round1", redrawn };
  }
}
export function setSecondaries(state, side, cards) {
  upgradeState(state);
  state.score[side].secondaries = (cards || []).slice(0, 6).map((c) => ({ name: String(c.name), mode: c.mode === "fixed" ? "fixed" : "tactical", vp: Number(c.vp || 0), done: !!c.done }));
  return state.score[side].secondaries;
}

/** Round-by-round summary rows for one side (like a mission scoresheet). */
export function scoreSummary(state, side, rounds = 5) {
  upgradeState(state);
  const sc = state.score[side];
  const rows = new Map();
  const row = (kind, label) => { const k = kind + "|" + label; if (!rows.has(k)) rows.set(k, { kind, label, cells: Array(rounds).fill(null), total: 0 }); return rows.get(k); };
  for (let r = 1; r <= rounds; r++) for (const e of Object.values(sc.sheet?.[r] || {})) {
    const rw = row(e.kind, e.eob ? "End of Battle" : e.mission);
    rw.cells[r - 1] = (rw.cells[r - 1] || 0) + e.n * e.vp;
    rw.total += e.n * e.vp;
  }
  const order = (x) => (x.kind === "primary" ? 0 : 1) * 1000 + (x.label === "End of Battle" ? 500 : 0) + (x.label === "Adjustment" ? 900 : 0);
  const list = [...rows.values()].sort((a, b) => order(a) - order(b) || a.label.localeCompare(b.label));
  for (const c of sc.secondaries || []) if (!list.some((x) => x.kind === "secondary" && x.label === c.name)) list.push({ kind: "secondary", label: c.name, cells: Array(rounds).fill(null), total: 0 });
  const cp = Array.from({ length: rounds }, (_, i) => (sc.cpByRound?.[i + 1] ?? null));
  return { side, primary: sc.primary, secondary: sc.secondary, painted: sc.painted ? CAPS.painted : 0, total: vpTotal(sc), caps: CAPS, rows: list, cp };
}

