// Server polling that follows the player: at its own pace while they are using the tab, slower and slower the longer
// they are idle, and stopped after 5 minutes without input. The next input polls straight away and resumes the pace.

export const IDLE_GRACE_MS = 30 * 1000, IDLE_STOP_MS = 5 * 60 * 1000, MAX_DELAY_MS = 60 * 1000;

/** The delay before the next poll after idleMs without input (null: stopped). It doubles every 30 s idle, up to a minute. */
export function backoffDelay(base, idleMs) {
  if (idleMs >= IDLE_STOP_MS) return null;
  if (idleMs < IDLE_GRACE_MS) return base;
  const doublings = Math.floor((idleMs - IDLE_GRACE_MS) / IDLE_GRACE_MS) + 1;
  return Math.max(base, Math.min(MAX_DELAY_MS, base * 2 ** doublings));
}

/** Polls scheduled by idleness. active() records input; onWake(fn) runs fn when input comes after polling stopped. */
export function idlePoller({ now = () => Date.now(), setTimer = (f, ms) => setTimeout(f, ms), clearTimer = (h) => clearTimeout(h) } = {}) {
  let last = now();
  const jobs = new Set(), wakers = [];
  const plan = (j) => {
    if (j.timer != null) clearTimer(j.timer);
    j.timer = null;
    j.delay = backoffDelay(j.base, now() - last);
    if (j.delay != null) j.timer = setTimer(() => run(j), j.delay);
  };
  const run = async (j) => {
    j.timer = null;
    if (j.busy) return; // the poll in flight plans the next one when it finishes
    if (now() - last >= IDLE_STOP_MS) return; // went idle for 5 minutes while waiting: stay stopped
    j.busy = true;
    try { await j.fn(); } catch (e) { console.warn("poll failed", e); }
    j.busy = false;
    plan(j);
  };
  return {
    every(fn, base) { const j = { fn, base, timer: null, delay: base, busy: false }; jobs.add(j); plan(j); return j; },
    active() {
      const wasStopped = now() - last >= IDLE_STOP_MS;
      last = now();
      if (wasStopped) for (const w of wakers) { try { w(); } catch (e) { console.warn(e); } }
      for (const j of jobs) {
        if (j.busy) continue;
        if (j.timer == null) run(j); // stopped: poll now
        else if (j.delay > j.base) plan(j); // backed off: back to the normal pace
      }
    },
    onWake(fn) { wakers.push(fn); },
    idleFor: () => now() - last,
  };
}
