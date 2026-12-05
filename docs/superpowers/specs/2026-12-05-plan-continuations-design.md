# Plans that continue across calls

## Intent

A plan_move or plan_arrival that runs out of time hands back a token. Calling again with the token carries the search
on from where it stopped, so a hard plan finishes over a few calls instead of stopping at "best found so far". Each
call to the edge function has 2 seconds of CPU, and a freshly booted worker (every call gets one) runs the search about
twice as slowly as a warm machine, so a plan has about 1 second per call.

## Decided (Mike: "Yes" to this design, 2026-12-05)

- **The token.** An answer with `complete: false` carries `continue`, an opaque string. `plan_move {game_id, continue}`
  or `plan_arrival {game_id, continue}` resumes; the other arguments come from the token. At most 3 continuations, so 4
  calls in all; the fourth answer carries no token.
- **Stale tokens.** A token is for one game at one revision. If the game has changed since, the call is refused: "the
  game has changed since this plan began: plan again".
- **Safety.** The token only steers a read-only search. Whatever it says, propose_changes checks every placement in
  full, so a token the AI alters can't make an illegal move pass.
- **Arrivals.** The token alone carries the search: arrivals need no route maps, so a call that resumes rebuilds what it
  needs cheaply and skips the spots already ruled out.
- **Moves.** Most of a move plan's time is the reach grid of each model (the cheapest way to every pose within reach).
  Grids finished in one call are kept in a table, `tabletop_plan_cache`, owned by the player (row-level security as
  every app table), keyed by a random id that the token names, and deleted when the plan completes or after an hour.
- **Order of work in a move plan.** As it was: every grid as far as the largest allowance planned, then the searches.
  (Building small grids first for an earlier main answer would change answers near the edge of the plain allowance,
  and with continuations the answer comes at the end either way.)

## How the engine resumes

planMove and planArrival take `resume` (what an earlier call returned as `progress`) and return `progress` when they
stop short. A plan runs the same steps in the same order every time for the same game and arguments, so progress is a
log: each finished search step's outcome (the spot it found, or none, and what it passed over), and for the step that
was cut short, the distance it had searched to. A resumed plan replays the finished steps from the log, without
searching, and carries the cut-short step on from its distance. A spot found earlier is placed again from its
coordinates, which is cheap.

Where a search stopped is a bookmark, not just a distance: many spots lie at the same distance (all those held back to
the same limit, such as more than 8″ from an enemy), so it is the distance and how many spots at that distance were
done. A spot that needs its models rearranged (Fix Unit) can take longer than one call, so the bookmark also says how
far that rearrangement got (kept in place or free, and the outline growth it had reached), and the next call carries
it on there. A spot that stops two calls running without getting further is passed over; the answer then says how
many (`unchecked`) and can't be complete. Fix Unit gives up a growth that has gone 12 rounds without fewer problems:
failing tries were most of a plan's time, and this halves the cost of one.

A walk-on's thorough search (every nearer formation that needs rearranging) is where an arrival's time goes, and most
of those formations stand too near an enemy for any rearrangement to save. Before it runs, a tighter lower bound is
worked out: the nearest any one model's base, at any facing, can stand clear of every enemy and every other unit's
base, inside the edge band or the transport's reach. When no formation nearer than the answer can beat that, the
thorough search is not run. The bound is computed under the same clock, carried on across calls, and kept with the
progress. It looks at one base at a time, so where a lone base fits but the formation doesn't (a crowded corner), the
thorough search still runs and may use up the continuations: the answer is then the best found.

For moves, `progress` also lists the finished grids, as data the server stores (`reachMap` can be rebuilt from its
arrays without searching again).

## Guidance for the AI

"`complete: false` with `continue`: call the same tool again with `{game_id, continue}` (at most 3 times), or use the
best placement given. Without `continue`, the plan can't go further."

## Non-goals

- Making a single call faster (separate work, in issue #8).
- Plans that continue in the app: the app runs the engine without the 2-second limit.
