// Idle tabs back off on server communication and stop polling after 5 minutes without input.
import { test } from "node:test";
import assert from "node:assert/strict";
import { backoffDelay, idlePoller, IDLE_STOP_MS } from "../js/ui/idle.js";

test("polling runs at its pace while the player is active, slows down the longer they are idle, and stops at 5 minutes", () => {
  assert.equal(IDLE_STOP_MS, 5 * 60 * 1000);
  assert.equal(backoffDelay(2500, 0), 2500);
  assert.equal(backoffDelay(2500, 29_000), 2500, "a short pause changes nothing");
  assert.equal(backoffDelay(2500, 31_000), 5000);
  assert.equal(backoffDelay(2500, 61_000), 10_000);
  assert.ok(backoffDelay(2500, 200_000) <= 60_000, "never slower than once a minute before stopping");
  assert.equal(backoffDelay(6000, 4 * 60_000), 60_000);
  assert.equal(backoffDelay(2500, IDLE_STOP_MS), null);
  for (let t = 0; t < IDLE_STOP_MS; t += 7000) assert.ok(backoffDelay(2500, t) >= backoffDelay(2500, Math.max(0, t - 7000)), "delays only grow while idle");
});

// A fake clock: timers fire in order as time advances.
function clock() {
  let t = 0, timers = [], id = 0;
  return {
    now: () => t,
    setTimer: (fn, ms) => { const h = ++id; timers.push({ h, at: t + ms, fn }); return h; },
    clearTimer: (h) => { timers = timers.filter((x) => x.h !== h); },
    async advance(ms) {
      const end = t + ms;
      for (;;) {
        timers.sort((a, b) => a.at - b.at);
        const next = timers[0];
        if (!next || next.at > end) break;
        timers.shift(); t = next.at; await next.fn(); await Promise.resolve();
      }
      t = end;
    },
    pending: () => timers.length,
  };
}

test("an idle tab polls less and less, stops after 5 minutes, and picks up at once with a wake-up call when the player is back", async () => {
  const c = clock(), calls = [], woke = [];
  const p = idlePoller(c);
  p.onWake(() => woke.push(c.now()));
  p.every(() => calls.push(c.now()), 2500);
  await c.advance(30_000);
  const active = calls.length;
  assert.equal(active, 12, "every 2.5 s while active");
  await c.advance(30_000);
  assert.ok(calls.length - active <= 7, "fewer calls in the next 30 s: " + (calls.length - active));
  await c.advance(IDLE_STOP_MS);
  const atStop = calls.length;
  assert.ok(calls.at(-1) < IDLE_STOP_MS, "nothing runs once idle for 5 minutes");
  assert.equal(c.pending(), 0, "no timer left running");
  await c.advance(60 * 60_000);
  assert.equal(calls.length, atStop, "still nothing an hour later");
  p.active();
  await c.advance(0);
  assert.equal(calls.length, atStop + 1, "input polls straight away");
  assert.equal(woke.length, 1, "and wakes the live connection");
  await c.advance(10_000);
  assert.equal(calls.length, atStop + 5, "then back to every 2.5 s");
});

test("input while backed off brings polling back to its pace without waiting out the long delay, and never overlaps a poll", async () => {
  const c = clock(), calls = [];
  let inFlight = 0, overlap = false;
  const p = idlePoller(c);
  p.every(async () => { inFlight++; if (inFlight > 1) overlap = true; calls.push(c.now()); await c.advance(0); inFlight--; }, 2500);
  await c.advance(4 * 60_000); // backed off to a minute
  const n = calls.length;
  p.active(); p.active();
  await c.advance(2600);
  assert.equal(calls.length, n + 1, "the next poll comes at the normal pace");
  assert.equal(overlap, false);
});
