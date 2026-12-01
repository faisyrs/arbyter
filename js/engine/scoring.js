// Engine module: scoring. Part of the shared engine (no DOM, no network); js/engine.js is the public entry.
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

/** Manual adjustment (also used by the MCP 'score' op without a mission). */
export function addVP(state, side, kind, delta, reason) {
  upgradeState(state);
  if (!SIDES.includes(side)) throw Error("Unknown side");
  if (!["primary", "secondary", "cp"].includes(kind)) throw Error("kind must be primary, secondary or cp");
  const sc = state.score[side];
  if (kind === "cp") {
    sc.cp = Math.max(0, Number(sc.cp || 0) + Number(delta || 0));
    sc.cpByRound[state.turn.round] = sc.cp;
  } else {
    const r = String(moment(state).round);
    sc.sheet[r] ??= {};
    const key = (kind === "primary" ? "P|" : "S|") + "Adjustment|0";
    const cur = sc.sheet[r][key]?.n || 0;
    // adjustments are stored as n × 1 VP and may be negative in total
    const n = cur + Number(delta || 0);
    if (!n) delete sc.sheet[r][key]; else sc.sheet[r][key] = { n, vp: 1, kind, mission: "Adjustment" };
    recomputeScore(state, side);
  }
  sc.history.push({ round: moment(state).round, phase: moment(state).phase, kind, delta: Number(delta), reason: reason ? String(reason).slice(0, 120) : undefined });
  if (sc.history.length > 200) sc.history.shift();
  log(state, { kind: "score", side, score: kind, delta: Number(delta), reason });
  return { side, primary: sc.primary, secondary: sc.secondary, cp: sc.cp, total: vpTotal(sc) };
}

export function setPainted(state, side, on) { upgradeState(state); state.score[side].painted = !!on; return state.score[side]; }

/* One secondary mission card: draw or choose it (new name), mark it done or not (done), or discard it (remove).
   Logged, so the AI and replay see which cards a player had. */
export function setSecondary(state, side, c) {
  upgradeState(state);
  if (!SIDES.includes(side)) throw Error("Unknown side");
  const list = state.score[side].secondaries, name = String(c?.name || "").trim();
  if (!name) throw Error("Secondary name required");
  const i = list.findIndex((x) => x.name.toLowerCase() === name.toLowerCase());
  const entry = (action, card) => log(state, { kind: "secondary", side, name: card.name, mode: card.mode, action });
  if (c.remove) { // put back: chosen by mistake, as if never drawn
    if (i < 0) throw Error(name + " isn't an active secondary for " + sideName(state, side));
    const [gone] = list.splice(i, 1);
    return entry("remove", gone);
  }
  if (c.discard != null) { // discarded cards stay listed (they can't be drawn again)
    if (i < 0) throw Error(name + " isn't an active secondary for " + sideName(state, side));
    if (!!c.discard === !!list[i].discarded) return null;
    if (c.discard) list[i].discarded = true; else delete list[i].discarded;
    return entry(c.discard ? "discard" : "undiscard", list[i]);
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

