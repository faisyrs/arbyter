// The rules a board needs before it takes moves (they lift a move's checks). They load as part of loading a game, and
// of opening the offline board. Until they are in, the board is locked: it shows "Loading rules…" and refuses moves. A
// failed load shows its error and keeps the board read-only until a retry succeeds. One load runs at a time.
export function rulesGate(load, onChange = () => {}) {
  let status = "loading", error = null, lib = null, pending = null;
  // What the board does with a change (redraw, banner) never stops or wedges the load.
  const changed = () => { try { onChange(); } catch (e) { console.warn("rules gate", e); } };
  function ensure(fresh = false) {
    if (status === "ready" && !fresh) return Promise.resolve(lib);
    return (pending ??= (async () => {
      try {
        status = "loading"; error = null; changed();
        try { lib = await load(); status = "ready"; }
        catch (e) { lib = null; status = "failed"; error = e; }
      } finally { pending = null; }
      changed();
      return lib;
    })());
  }
  const notice = () => (status === "ready" ? null : status === "failed" ? "Couldn't load the rules: " + (error?.message || String(error)) : "Loading rules…");
  return {
    ensure,
    retry: () => ensure(true),
    get ready() { return status === "ready"; },
    get status() { return status; },
    get lib() { return lib; },
    notice,
    /** Throws the notice while the board is locked. */
    refuse() { const n = notice(); if (n) throw Error(n); },
  };
}
