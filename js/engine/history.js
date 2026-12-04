/* Saved history as keyframes and changes. Each save is a row in tabletop_events. A keyframe holds the whole state
   (next_state): a game's first save, and any save sent without a change. Every other row holds only what that save
   changed (change), as stateChange describes it. A revision's state is rebuilt from the nearest keyframe at or before
   it by applying the changes after it in order (stateAt).

   A change is a patch, field by field:
   - An object patch is { s: {key: value}, d: [key], p: {key: patch} }: keys set to a whole value, keys deleted, and
     keys whose value is patched in turn. Empty parts are left out; an unchanged state's change is {}.
   - A list patch is { k, s: [item], d: [key], p: {key: patch} } for a list whose items are matched by the field k:
     the game's units by id, its log by seq, and any list of models by mid. s holds items added (appended in order) or
     replaced whole, d the keys of items removed, p patches to items kept (by String(key)). A unit kept is always
     patched, so units' s holds only units added. Log entries are never patched: a changed entry is stored whole, so a
     revision's entries can be read from its change alone. The game's units and log are always list patches when
     they can be matched; elsewhere a patch is used only when it is shorter than the whole value.
   - Any other list, and any list whose order changed, is set whole.
   A saved change may also carry e: the events E.describeChanges gave for the save (see E.recordChange in log.js),
   which the AI's event feed reports. Applying a change ignores it. */

const json = (x) => (x === undefined ? undefined : JSON.parse(JSON.stringify(x)));
const isObj = (x) => x !== null && typeof x === "object" && !Array.isArray(x);
const size = (x) => JSON.stringify(x).length;

/** Deep equality of JSON values, ignoring the order of object keys. */
export function sameJson(a, b) {
  if (a === b) return true;
  if (Array.isArray(a)) return Array.isArray(b) && a.length === b.length && a.every((x, i) => sameJson(x, b[i]));
  if (!isObj(a) || !isObj(b)) return false;
  const ka = Object.keys(a), kb = Object.keys(b);
  return ka.length === kb.length && ka.every((k) => Object.hasOwn(b, k) && sameJson(a[k], b[k]));
}

// The field a list's items are matched by: units and log at the top of the state, mid for any list of models.
const TOP_KEYS = { units: "id", log: "seq" };
function listKey(top, k, a, b) {
  if (!Array.isArray(a) || !Array.isArray(b)) return null;
  if (top && TOP_KEYS[k]) return TOP_KEYS[k];
  return [...a, ...b].length && [...a, ...b].every((x) => isObj(x) && x.mid != null) ? "mid" : null;
}
const keyed = (list, k) => list.every((x) => isObj(x) && x[k] != null) && new Set(list.map((x) => String(x[k]))).size === list.length;
const prune = (p) => { for (const [k, v] of Object.entries(p)) if (k !== "k" && (Array.isArray(v) ? !v.length : !Object.keys(v).length)) delete p[k]; return p; };

function diffObject(a, b, top) {
  const p = { s: {}, d: [], p: {} };
  for (const k of new Set([...Object.keys(a), ...Object.keys(b)])) {
    if (!Object.hasOwn(b, k)) { p.d.push(k); continue; }
    if (!Object.hasOwn(a, k)) { p.s[k] = b[k]; continue; }
    if (sameJson(a[k], b[k])) continue;
    const lk = listKey(top, k, a[k], b[k]);
    const sub = isObj(a[k]) && isObj(b[k]) ? diffObject(a[k], b[k], false) : lk ? diffList(a[k], b[k], lk) : null;
    // The game's units and log are always patched when they can be, so a change names the units and entries it touches.
    if (sub && ((top && TOP_KEYS[k]) || size(sub) < size(b[k]))) p.p[k] = sub; else p.s[k] = b[k];
  }
  return prune(p);
}
// A list patch, or null when the lists can't be matched item by item or their order changed.
function diffList(a, b, k) {
  if (!keyed(a, k) || !keyed(b, k)) return null;
  const was = new Map(a.map((x) => [String(x[k]), x])), now = new Set(b.map((x) => String(x[k])));
  const p = { k, s: [], d: a.filter((x) => !now.has(String(x[k]))).map((x) => x[k]), p: {} };
  for (const x of b) {
    const o = was.get(String(x[k]));
    if (!o || k === "seq") { if (!sameJson(o, x)) p.s.push(x); continue; }
    if (sameJson(o, x)) continue;
    const sub = diffObject(o, x, false);
    // A unit kept is always patched (so s holds only units added); a model may be stored whole when that is shorter.
    if (k === "id" || size(sub) < size(x)) p.p[String(x[k])] = sub; else p.s.push(x);
  }
  prune(p);
  return sameJson(applyList(json(a), p), b) ? p : null;
}

function applyObject(o, p) {
  for (const k of p.d || []) delete o[k];
  for (const [k, v] of Object.entries(p.s || {})) o[k] = json(v);
  for (const [k, sub] of Object.entries(p.p || {})) {
    if (sub.k) o[k] = applyList(Array.isArray(o[k]) ? o[k] : [], sub);
    else { if (!isObj(o[k])) o[k] = {}; applyObject(o[k], sub); }
  }
  return o;
}
function applyList(list, p) {
  const k = p.k, gone = new Set((p.d || []).map(String)), set = new Map((p.s || []).map((x) => [String(x[k]), x]));
  const out = list.filter((x) => !gone.has(String(x?.[k]))).map((x) => {
    const id = String(x[k]);
    if (set.has(id)) { const v = set.get(id); set.delete(id); return json(v); }
    return p.p?.[id] ? applyObject(x, p.p[id]) : x;
  });
  return [...out, ...[...set.values()].map(json)];
}

/** What changed from prior to next, or null when the change can't rebuild next exactly (then save a keyframe). */
export function stateChange(prior, next) {
  const a = json(prior), b = json(next);
  if (!isObj(a) || !isObj(b)) return null;
  const c = diffObject(a, b, true);
  return sameJson(applyObject(json(a), c), b) ? c : null;
}

/** The state after a change: stateChange(a, b) applied to a gives b. state is not changed. */
export function applyChange(state, change) {
  return applyObject(json(state) || {}, change || {});
}

/** The log entries a change adds or changes (whole entries). since: the highest log number before it, for a log that
    was set whole. */
export function changeEntries(change, since = 0) {
  if (change?.p?.log) return change.p.log.s || [];
  if (Array.isArray(change?.s?.log)) return change.s.log.filter((e) => !(Number(e?.seq) <= Number(since)));
  return [];
}

const isKeyRow = (r) => r?.next_state != null;
/** Each row's state, from the first keyframe in rows (or from start, the state before the first row). keep: the
    revisions to return (an iterable); without it, every row's. Only those are copied out. */
export function rebuildStates(rows, start, keep) {
  let s = start === undefined ? undefined : json(start);
  const out = [], wanted = keep == null ? null : new Set([...keep].map(Number));
  for (const r of rows || []) {
    if (isKeyRow(r)) s = json(r.next_state);
    else if (s === undefined) throw Error("History starts without a keyframe at revision " + r.revision);
    else if (r.change) applyObject(s, r.change);
    else throw Error("Revision " + r.revision + " has neither a state nor a change");
    if (!wanted || wanted.has(Number(r.revision))) out.push({ revision: Number(r.revision), state: json(s) });
  }
  return out;
}
/** The state at the last of rows: rows run from a keyframe to the wanted revision, in order. */
export function stateAt(rows) {
  let s;
  for (const r of rows || []) {
    if (isKeyRow(r)) s = json(r.next_state);
    else if (s === undefined) throw Error("History starts without a keyframe at revision " + r.revision);
    else if (r.change) applyObject(s, r.change);
    else throw Error("Revision " + r.revision + " has neither a state nor a change");
  }
  if (s === undefined) throw Error("No history rows given");
  return s;
}

/** A history row's revision, action, turn, highest log number and setup, from its own columns. */
export function historyPoint(r) {
  return { revision: Number(r.revision), action: r.action, turn: r.turn ?? null, logSeq: r.log_seq ?? null, setup: r.setup ?? null };
}

/* A history row's state before it, unless that state is in Muster (a muster record not done): Muster has no history,
   so nothing replays or undoes back into it. (The same test as the engine's musterActive, which sits above this file.) */
const priorOf = (row) => {
  const p = row?.prior_state, m = p?.setup?.muster;
  return p && !(m && typeof m === "object" && !m.done) ? p : null;
};

/* Reading a game's history through PostgREST. request(path) returns the parsed rows for a path under /rest/v1/ (the
   app's cloudRequest, the server's api). gid is the URL-encoded game id. */
export function historyReader(request) {
  /** Rows from revision from to to, a page at a time (PostgREST returns at most 1000 rows per request). */
  const rows = async (gid, from, to, select = "revision,keyframe,change,next_state") => {
    const out = [];
    for (let k = from; k <= to; k += 1000) out.push(...await request("tabletop_events?game_id=eq." + gid + "&and=(revision.gte." + k + ",revision.lte." + Math.min(to, k + 999) + ")&select=" + select + "&order=revision.asc"));
    return out;
  };
  const first = async (gid) => (await request("tabletop_events?game_id=eq." + gid + "&select=prior_state,next_state&order=revision.asc&limit=1"))[0];
  /** The state before the first save (revision 0): kept with the first save; when it keeps none, or keeps a state in
      Muster (whose saves aren't history), the first save's own state; with no saves, the game's state. */
  const start = async (gid) => {
    const row = await first(gid);
    return row ? priorOf(row) ?? row.next_state : (await request("tabletop_games?id=eq." + gid + "&select=state"))[0]?.state;
  };
  /** Whether the game's history keeps a state before its first save, one an undo of that save can go back to. */
  const hasStart = async (gid) => !!priorOf(await first(gid));
  /** historyCache's load: rows from `from` when given, else from the nearest keyframe at or before rev, up to upTo. */
  const load = async (gid, rev, upTo, from) => {
    if (rev <= 0) return [{ revision: 0, next_state: await start(gid) }];
    const to = Math.max(rev, upTo ?? rev);
    if (from != null) return rows(gid, from, to);
    const [key] = await request("tabletop_events?game_id=eq." + gid + "&revision=lte." + rev + "&keyframe=is.true&select=revision&order=revision.desc&limit=1");
    if (!key) throw Error("No saved state at or before revision " + rev);
    return rows(gid, Number(key.revision), to);
  };
  return { rows, start, hasStart, load };
}

/* The app's memory of one game's saved history: each known revision as a whole state (a keyframe) or as its change,
   the last few states it rebuilt, and the list of revisions and their actions while it is known to be complete.
   A state is rebuilt from memory when its revision and every one back to a keyframe are known; otherwise
   load(revision, upTo, from) fetches the rows from `from` (when memory can rebuild the revision before it), else from
   the nearest keyframe at or before revision, up to upTo, once. */
export function historyCache({ load, recent = 4 }) {
  let rows = new Map(), memo = new Map(), list = null, listRev = null;
  const remember = (rev, s) => { memo.delete(rev); memo.set(rev, s); while (memo.size > recent) memo.delete(memo.keys().next().value); };
  const build = (rev) => {
    const changes = [];
    let base = null;
    for (let r = rev; ; r--) {
      if (memo.has(r)) { base = memo.get(r); break; }
      const row = rows.get(r);
      if (!row) return null;
      if (row.state) { base = row.state; break; }
      changes.push(row.change);
    }
    const s = json(base);
    for (const c of changes.reverse()) applyObject(s, c);
    remember(rev, s);
    return s;
  };
  const h = {
    game: null,
    reset(game) { h.game = game; rows = new Map(); memo = new Map(); list = null; listRev = null; },
    /** Whether rev's row is held (as a state or a change). */
    has: (rev) => rows.has(Number(rev)),
    /** The state saved at rev if memory can rebuild it, else null. Never fetches. */
    peek(rev) { const s = build(Number(rev)); return s ? json(s) : null; },
    /** Record the state saved at rev. change: what it changed from rev - 1, when this app saved it; without one the
        state is kept whole. action: the save that made it, when it was just made here. */
    put(rev, state, action, change) {
      rev = Number(rev);
      rows.set(rev, change && rows.has(rev - 1) ? { change: json(change) } : { state: json(state) });
      remember(rev, json(state));
      if (list && action && listRev === rev - 1) { list.push({ revision: rev, action }); listRev = rev; }
      else if (listRev !== rev) { list = null; listRev = null; }
    },
    setRows(all, atRevision) { list = all.map((r) => ({ revision: Number(r.revision), action: r.action })); listRev = atRevision ?? list.at(-1)?.revision ?? 0; return h.rowsAt(listRev); },
    /** The revision list, when it is known to end at rev. */
    rowsAt: (rev) => (list && listRev === Number(rev) ? list.map((r) => ({ ...r })) : null),
    /** The state saved at rev: rebuilt from memory, else after one fetch of the rows back to its keyframe. */
    async state(rev) {
      rev = Number(rev);
      let s = build(rev);
      if (!s) {
        // Fetch only what memory lacks: from just after the newest revision below rev it can rebuild (else from the
        // nearest keyframe), up to just below the lowest revision above rev it holds.
        const game = h.game, held = [...rows.keys()], above = held.filter((r) => r > rev);
        const from = held.filter((r) => r < rev).sort((x, y) => y - x).find((r) => build(r));
        const got = await load(rev, above.length ? Math.min(...above) - 1 : rev, from == null ? undefined : from + 1);
        if (h.game !== game) throw Error("The game changed while its history was loading");
        for (const r of got || []) if (!rows.has(Number(r.revision))) rows.set(Number(r.revision), isKeyRow(r) ? { state: json(r.next_state) } : { change: json(r.change) });
        s = build(rev);
        if (!s) throw Error("Revision " + rev + " is missing from the saved history");
      }
      return json(s);
    },
  };
  return h;
}
