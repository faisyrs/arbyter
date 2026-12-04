// The rules a board needs before it takes moves (they lift a move's checks). They load as part of loading a game, and
// of opening the offline board. Until they are in, the board is locked: it shows "Loading rules…" and refuses moves. A
// failed load shows its error and keeps the board read-only until a retry succeeds. One load runs at a time.
export function rulesGate(load, changed = () => {}) {
  let status = "loading", error = null, lib = null, pending = null;
  function ensure(fresh = false) {
    if (status === "ready" && !fresh) return Promise.resolve(lib);
    return (pending ??= (async () => {
      status = "loading"; error = null; changed();
      try { lib = await load(); status = "ready"; }
      catch (e) { lib = null; status = "failed"; error = e; }
      pending = null; changed();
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
