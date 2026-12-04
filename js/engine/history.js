/* Saved history as keyframes and changes. Each save is a row in tabletop_events: a keyframe holds the whole state
   (next_state); any other row holds only what that save changed (change), as stateChange describes it. A revision's
   state is rebuilt from the nearest keyframe at or before it and the changes after it (stateAt), never from the start
   of the game. Rows saved before changes were stored hold whole states, so they read as keyframes.
   A change is { units: { set, removed }, keys: { set, removed }, log: { set, removed } }: whole units that differ
   (matched by id), top-level keys that differ, and log entries added, changed or removed (matched by seq). */

const json = (x) => (x === undefined ? undefined : JSON.parse(JSON.stringify(x)));
const isObj = (x) => x !== null && typeof x === "object" && !Array.isArray(x);

/** Deep equality of JSON values, ignoring the order of object keys. */
export function sameJson(a, b) {
  if (a === b) return true;
  if (Array.isArray(a)) return Array.isArray(b) && a.length === b.length && a.every((x, i) => sameJson(x, b[i]));
  if (!isObj(a) || !isObj(b)) return false;
  const ka = Object.keys(a), kb = Object.keys(b);
  return ka.length === kb.length && ka.every((k) => Object.hasOwn(b, k) && sameJson(a[k], b[k]));
}

// A list matched by a key (units by id, log entries by seq) when every item has one and no two share it.
const keyed = (list, key) => Array.isArray(list) && list.every((x) => isObj(x) && x[key] != null) && new Set(list.map((x) => String(x[key]))).size === list.length;
function listChange(a, b, key) {
  const was = new Map(a.map((x) => [String(x[key]), x])), now = new Set(b.map((x) => String(x[key])));
  return { set: b.filter((x) => !sameJson(was.get(String(x[key])), x)), removed: a.filter((x) => !now.has(String(x[key]))).map((x) => x[key]) };
}
function applyList(list, c, key) {
  const gone = new Set((c?.removed || []).map(String)), set = new Map((c?.set || []).map((x) => [String(x[key]), x]));
  const out = (list || []).filter((x) => !gone.has(String(x[key]))).map((x) => {
    const k = String(x[key]), v = set.get(k);
    if (!v) return x;
    set.delete(k);
    return json(v);
  });
  return [...out, ...[...set.values()].map(json)];
}

/** What changed from prior to next, or null when the change can't rebuild next exactly (then save a keyframe). */
export function stateChange(prior, next) {
  const a = json(prior), b = json(next);
  if (!isObj(a) || !isObj(b)) return null;
  const c = { units: { set: [], removed: [] }, keys: { set: {}, removed: [] }, log: { set: [], removed: [] } };
  const lists = { units: "id", log: "seq" }, byKey = new Set();
  for (const [k, id] of Object.entries(lists)) if (keyed(a[k], id) && keyed(b[k], id)) { c[k] = listChange(a[k], b[k], id); byKey.add(k); }
  for (const k of new Set([...Object.keys(a), ...Object.keys(b)])) {
    if (byKey.has(k)) continue;
    if (!Object.hasOwn(b, k)) c.keys.removed.push(k);
    else if (!sameJson(a[k], b[k])) c.keys.set[k] = b[k];
  }
  // A list whose order changed (or that can't be matched by key) is stored whole instead.
  for (const k of byKey) if (!sameJson(applyList(a[k], c[k], lists[k]), b[k])) { c.keys.set[k] = b[k]; c[k] = { set: [], removed: [] }; }
  return sameJson(applyChange(a, c), b) ? c : null;
}

/** The state after a change: stateChange(a, b) applied to a gives b. */
export function applyChange(state, change) {
  const s = json(state) || {};
  if (change?.units?.set?.length || change?.units?.removed?.length) s.units = applyList(s.units, change.units, "id");
  if (change?.log?.set?.length || change?.log?.removed?.length) s.log = applyList(s.log, change.log, "seq");
  for (const [k, v] of Object.entries(change?.keys?.set || {})) s[k] = json(v);
  for (const k of change?.keys?.removed || []) delete s[k];
  return s;
}

const isKeyRow = (r) => r?.next_state != null;
/** Each row's state, from the first keyframe in rows (or from start, the state before the first row). */
export function rebuildStates(rows, start) {
  let s = start === undefined ? undefined : json(start);
  const out = [];
  for (const r of rows || []) {
    if (isKeyRow(r)) s = json(r.next_state);
    else if (s === undefined) throw Error("History starts without a keyframe at revision " + r.revision);
    else if (r.change) s = applyChange(s, r.change);
    else throw Error("Revision " + r.revision + " has neither a state nor a change");
    out.push({ revision: Number(r.revision), state: s });
  }
  return out;
}
/** The state at the last of rows: rows run from a keyframe to the wanted revision, in order. */
export function stateAt(rows) {
  const all = rebuildStates(rows);
  if (!all.length) throw Error("No history rows given");
  return all.at(-1).state;
}

/* When a save is a keyframe. tabletop_commit applies the same rule in the database (and the test harness's stub). */
export const KEYFRAME_EVERY = 20;
const turnKey = (s) => ["round", "active", "phase", "started"].map((k) => (s?.turn?.[k] == null ? null : String(s.turn[k]))).join("|");
/** True when next starts a new phase or round, or when it is the KEYFRAME_EVERY-th save since the last keyframe.
    sinceKey: the saves stored as changes since the last keyframe (null when there is no keyframe yet). */
export function isKeyframe(prior, next, sinceKey) {
  return !prior || sinceKey == null || turnKey(prior) !== turnKey(next) || sinceKey >= KEYFRAME_EVERY - 1;
}

/** The earliest revision to keep in memory: the start of the phases-th phase before the latest one. points:
    { revision, turn }. */
export function keepFrom(points, phases = 8) {
  const list = [...(points || [])].sort((x, y) => y.revision - x.revision);
  if (!list.length) return 0;
  let n = 0, floor = list[0].revision;
  for (let i = 1; i < list.length; i++) {
    if (turnKey(list[i]) !== turnKey(list[i - 1]) && ++n > phases) break;
    floor = list[i].revision;
  }
  return floor;
}

/** A history row's turn, highest log number and setup: from its own columns, else from its saved state (old rows,
    selected as kturn, klogSeq and ksetup). */
export function historyPoint(r) {
  const pick = (a, b) => (a !== undefined && a !== null ? a : b ?? null);
  return { revision: Number(r.revision), action: r.action, turn: pick(r.turn, r.kturn), logSeq: pick(r.log_seq, r.klogSeq), setup: pick(r.setup, r.ksetup) };
}

/* The app's memory of one game's saved history: the exact state saved at each recent revision, back to the start of
   the phases-th phase before the latest save, and the list of revisions and their actions while it is known to be
   complete. load(revision) fetches the rows from the nearest keyframe at or before revision up to it. */
export function historyCache({ load, phases = 8 }) {
  let states = new Map(), rows = null, rowsRev = null;
  const h = {
    game: null,
    reset(game) { h.game = game; states = new Map(); rows = null; rowsRev = null; },
    has: (rev) => states.has(Number(rev)),
    peek: (rev) => (states.has(Number(rev)) ? json(states.get(Number(rev))) : null),
    /** Record the state saved at rev (action: the save that made it, when it was just made here). */
    put(rev, state, action) {
      rev = Number(rev);
      states.set(rev, json(state));
      if (rows && action && rowsRev === rev - 1) { rows.push({ revision: rev, action }); rowsRev = rev; }
      else if (rowsRev !== rev) { rows = null; rowsRev = null; }
      if (action) h.trim();
    },
    setRows(list, atRevision) { rows = list.map((r) => ({ revision: Number(r.revision), action: r.action })); rowsRev = atRevision ?? rows.at(-1)?.revision ?? 0; return h.rowsAt(rowsRev); },
    /** The revision list, when it is known to end at rev. */
    rowsAt: (rev) => (rows && rowsRev === Number(rev) ? rows.map((r) => ({ ...r })) : null),
    trim() {
      const from = keepFrom([...states].map(([revision, s]) => ({ revision, turn: s?.turn })), phases);
      for (const rev of states.keys()) if (rev < from) states.delete(rev);
    },
    /** The state saved at rev: from memory, else rebuilt from its keyframe (the rebuilt states are kept). */
    async state(rev) {
      rev = Number(rev);
      if (!states.has(rev)) {
        const game = h.game, built = rebuildStates(await load(rev));
        if (h.game !== game) throw Error("The game changed while its history was loading");
        for (const x of built) if (!states.has(x.revision)) states.set(x.revision, x.state);
        if (!states.has(rev)) throw Error("Revision " + rev + " is missing from the saved history");
      }
      return h.peek(rev);
    },
  };
  return h;
}
