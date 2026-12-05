# Movement helpers

## Intent

The AI opponent plays timidly. It makes short moves it can easily prove legal, and it rarely Advances, even when the
unit won't shoot or charge. It talks in goals ("get to that ruin", "stay out of sight of the tanks"), but the MCP only
checks coordinates the AI has already chosen. The movement helpers turn a goal and its conditions into a legal placement
that uses the move's full allowance. They also say what stopped the unit getting closer.

The same engine pieces serve the player: a dragged model whose straight path is blocked gets a route around the
obstacle, instead of the player dragging it round every corner.

## Goals

- From a goal and conditions, the AI gets a legal, full-length move, or arrival placement, it can propose unchanged.
- The AI can see what an Advance would add before it declares one, as the lowest roll that reaches the goal.
- Long and oval bases find their way through gaps and around terrain, turning where they need to.
- The answers are facts the AI can reason with: how far the unit gets, which condition limited it, the lowest roll needed.

## Non-goals

- The AI acting without approval, and the clock that marks which side acts. That is the next project. It is noted at the
  end so this project doesn't make it harder.
- Pile-in, consolidation and charge moves.
- Area answers ("everywhere X could stand and see Y") as polygons for the app to draw. They come later; the same grid
  makes them cheap.
- Odds. The helpers give the lowest roll needed, never a probability.
- Moving several units together.

## Anti-goals

- **A helper that recommends.** No scores, no "best", no threat ratings. The only ordering is distance to the target
  the AI named. Conditions are named for what they test (`hide_from`), not for a judgement about them (`safe`).
- **A helper that rolls dice.** Rolls are inputs (`advance_roll: 4`) and outputs (`min_advance: 4`). Rolling stays in
  the actions that declare an Advance or a charge.
- **A placement the engine would flag.** A helper's answer must pass the same checks as the move itself: route legs,
  allowance, coherency, engagement and arrival limits. If no answer passes, the helper says so and why.

## Constraints

- Engine code lives in `js/engine/` and runs unchanged in the browser and in the MCP's Deno edge function. No DOM, no
  network.
- Legality comes from the existing checks: `legIssues` and `legLegal` (the base swept along a leg, inset by
  `SWEEP_INSET`, turns tested in `SWEEP_TURN_STEP` steps), `moveCheck`, `placementError`, coherency, and the
  `lifted` set of checks a unit's rules lift.
- Rule distances come from `RULESET`. The arrival distance from enemies is more than `RULESET.reserves.enemyDistance`
  (8″); the edge band is `RULESET.reserves.edgeBand` (6″); disembarking is `RULESET.disembark` (3″). Being on an
  objective is a model's footprint overlapping the objective's area, as `objective_control` counts it.
- A charge reaches when the roll exceeds the distance. The lowest charge roll from distance d is the next whole number
  above d (8.01″ needs 9). Over 12, it can't be reached.
- Turning costs no movement: only the centre of the model counts as moving. A model's cost is the length of its centre's route, as `moveCost` measures it now.
- Each helper call from the MCP stops at 1200 ms, inside the edge function's 2-second CPU limit.

## Approaches

- **A. A grid over position and facing, straightened afterwards.** *Chosen.* 0.5″ squares by 24 facings, 15° apart;
  round bases need only one. A square is open when the model's base at that spot and facing meets nothing it may not
  cross. A shortest-path search finds a route, and the existing `tidyPath` straightens it into exact legs the engine's
  own sweep checks. It reuses the checks the app already trusts. Its weakness: a gap less than about half a square
  wider than the base may be missed.
- **B. Exact geometry**: obstacles grown by the model's shape, and the shortest path between their corners. It's exact
  for shapes that don't turn, but a long hull turning in a gap needs a grown map per facing, so it costs as much as A
  with harder geometry. Kept as a later option for round bases.
- **C. Random sampling route planners.** The routes wobble, differ from run to run, and can miss narrow gaps. Dropped.

## How it works

### The search area

- **A move** searches only squares the unit could reach: a box around each model's start, as wide as its allowance.
  The allowance is Move, plus `advance_roll` when one is given, plus any bonuses the unit already has.
- **Finding the lowest Advance roll** searches with the largest possible roll, 6 plus any Advance bonus.
- **An arrival** (dropping in, walking on, disembarking) searches the whole legal area, but tests no routes: only a spot
  and a facing per placement, against `placementError` and the base-overlap checks. For walking on, the area is the edge
  band; for disembarking, the 3″ around the transport, intersected with the edge band when the transport walked on this
  turn (`walkedOnThisTurn`).

### The route finder (engine)

`findRoute(state, unit, mi, goal, ctx, { lifted, maxCost })` finds model `mi`'s route to a goal pose `[x, y, angle]`,
or to the nearest open pose in a set of goal squares.

- **Open squares:** for each facing, rasterise once per query every obstacle the model may not cross, given its
  keywords and `lifted`: dense and solid walls, enemy bases (friendly models are not obstacles), the board edge. Then
  test each square by stamping the base at that facing on the raster. A square is open when the stamp meets nothing.
- **Steps:** a step moves to one of the 8 neighbouring squares at the same facing, costing its length. Or it turns
  one facing (15°) in place for no cost, when the sweep of the turn is clear.
- **Search:** A\* by the centre's distance travelled, bounded by `maxCost`.
- **Straightening:** the grid route goes through `tidyPath`, then every leg is checked with `legLegal`. When
  straightening makes a leg illegal (a grid approximation), the unstraightened corners are kept for that stretch. The
  result is a normal route of `[x, y, angle]` corners, so the app already draws, costs and checks it.
- **Reachable squares:** the same search, run as Dijkstra to `maxCost` with no goal, gives every square the model can
  reach and its cost. The helpers use this.

### Moving a unit

For a whole unit, the helpers place the unit, not each model separately:

1. **Candidate spots** are the squares in the search area. Each is a unit position (its centre and facing) with the
   models in their current formation, moved and turned to match. All 24 facings are tried at each square, so a unit
   can turn to fit a gap or an objective. The spot the unit stands on is a candidate too, on the grid or not.
   *(my call)*
2. Candidates are tried **nearest to the target first**, measured edge to edge from the placed unit to the target, as
   `measure` does. Among spots that reach the target, the one where no model moves far comes first: the least move
   that satisfies the conditions leaves the most movement for adjustments (Mike, 2026-12-05). Other ties go to the
   smallest turn from the unit's current facing. The first that passes everything is the answer, so most queries stop
   early.
3. **Each candidate** is checked with `fixUnit` with every model kept in place. A candidate with nothing to fix is
   used as it is. One that needs a fix is used only when the fix is a full solution within `RULESET.tidyMax`, as
   `tidyUnit` decides. (`tidyUnit` returns null both for "nothing to fix" and for "no small fix", so the helper reads
   `fixUnit`'s result to tell the two apart.) Models are matched to the candidate's spots nearest-first. Each model must reach its spot within the
   allowance by `findRoute`. The unit must pass every condition (below), and `moveCheck` must find no issue.
4. **If the formation can't fit** anywhere near the goal, the same is tried with `fixUnit` arranging the models around
   the candidate spot instead of keeping the formation. *(builder's call: the order of these two attempts)*

### Conditions

Every condition takes the unit as a whole, with a quantifier where the rules need one.

| Condition | Passes when |
|---|---|
| `hide_from: [units] \| "enemies"` | no model of the unit is visible to any model of those units |
| `must_see: unit, at_least: N (default 1), range: inches?` | at least N models can see a model of that unit (within range when given) |
| `on_objective: true \| false \| "either"` (default `either`) | some model's footprint overlaps an objective area (true), or none does (false) |
| `cover_from: unit` | for every model of that unit that can see the unit, the unit has cover, by the same per-attacker rule `firing.js` uses for shooting |

Visibility and cover use the existing `modelVisibility` / `unitVisibility`, so the answers match `check_visibility`.
Conditions test the other units where they stand now. Where an enemy could go next is the AI's to work out, for example
by calling `plan_move` for that enemy unit. *(my call)*

### Distance to each kind of target

Every distance is edge to edge from the nearest model of the placed unit, as `measure` does. Candidates are ordered by
the same distance. *(my call)*

| `toward` / `near` | Reached (`distance_left` 0) when |
|---|---|
| a friendly unit | a model is within 1″ of it |
| an enemy unit | never by a normal move or arrival: they end outside engagement range, so the helper gets as close as that allows and reports the distance left |
| an objective | a model's footprint overlaps its area |
| a terrain piece | a model's footprint overlaps the piece's area |
| a point | a model's footprint covers the point |

### What every answer contains

- `placement`: model positions and routes, in the form `propose_changes` takes for a move or arrival.
- `distance_left`: edge-to-edge distance from the placed unit to the target. 0 means it reached (touching, inside the
  area, or on the objective).
- `limited_by`: what stopped it getting closer. That's `allowance`, terrain, models in the way, or a named condition.
  For each condition that limited it, the gain from dropping that condition ("without hide_from the transport: 2.5″ closer").
- `advance`: for a move planned without an Advance roll, `distance_left` for each roll in ascending order, each with
  every condition holding, stopping at the first roll that reaches (that roll is `min_advance`); when none reaches, every
  roll from 1 to 6 (plus any Advance bonus), and `min_advance` is null. When the plain move already reaches, the table is
  left out and `min_advance` is 0; for a unit that has already Advanced, both are left out and the move is planned with
  the roll it made. Each roll is planned separately, because a larger roll isn't always better once conditions apply.
  *(my call)*
- Answers are exact to within 0.5″ (the planning grid). From the MCP each search has a budget of 1200 ms, inside the
  edge function's 2-second CPU limit.
- `min_charge`: the lowest charge roll from the placement to the target when the target is an enemy unit, or "can't
  reach" over 12.
- `complete`: false when the time budget ran out before every candidate was tried. The answer is then the closest
  placement found so far. An incomplete search never says `fits: false`. It says no placement was found in time.
  *(my call)*
- `fits`: false with a reason in words when no placement exists. For a model that can't get through, that includes the
  narrowest gap on the way and the width the base needs ("the gap between the ruin and the wall is 3.1″; the hull needs
  3.8″ at its narrowest").

## The helpers

### For the AI (MCP)

Both are read-only. They change nothing and the AI proposes the placement as now.

- **`plan_move(game_id, unit, toward, { advance_roll, hide_from, must_see, on_objective, cover_from })`**
  - `toward` is a unit, an objective, a terrain piece, or a point.
  - Without `advance_roll`, it's a normal move and `min_advance` is reported. With it, the allowance includes the roll.
- **`plan_arrival(game_id, unit, method, { near, sees, hide_from, on_objective })`**
  - `method` is `deep_strike`, `walk_on` or `disembark`.
  - `near` is a target to get as close to as possible. `sees` is a unit to have line of sight to, the same as
    `must_see`. One of the two is required. With only `sees`, candidates are ordered by distance to that unit.
    *(my call)*
  - It reports `min_charge` when `near` is an enemy unit.

**The Advance in the meantime.** Until the AI acts without approval, an Advance is proposed on its own: the server rolls
and records it, and the player approves. The AI then calls `plan_move` with that roll and proposes the move. That's two
approvals per advancing unit. The next project removes them.

**Guidance:** the turn brief's movement guidance tells the AI to use `plan_move` for every move, to use the whole
allowance unless it chooses not to, and to check `min_advance` for units that won't shoot or charge this turn.

### For the player (app)

- **Routing on release.** When a dragged model's straight leg from its start is illegal, the route finder routes it
  around the obstacle to where it was dropped, and the route is drawn as now. Holding Ctrl skips it, as with tidying.
  *(my calls below)*
  - It applies to every model the drag moved, in unit mode as well as model mode.
  - It runs only when the model's route is one straight leg. Corners the player placed by hand are left alone.
  - If no route exists within the allowance, the drop stays as made, and the warnings show why.
  - It runs in the browser with a time limit of about 150 ms. When that runs out, the drop stays as made.
- No "Move toward…" menu in the app in this project. Dragging plus routing covers
  the player. The menu can reuse `plan_move` later.

## Ready for the next project

- The helpers are pure engine functions over a state. When the AI acts directly, the same calls produce the moves it
  applies.
- The Advance roll is an input, so "declare and roll, then plan" works unchanged once declaring no longer needs approval.

## Left to the builder

- Grid resolution and facings, from 0.5″ and 24 as the starting values. Finer near narrow gaps if it's cheap.
- How rasterising and stamping are done, within the two-second budget. The raster only prunes the search: `legLegal`
  and the other existing checks have the final say on every route and placement, so the raster can be conservative.
- The wording of `limited_by` and `fits` reasons, as long as they name the units, terrain and numbers involved.
- Test cases, with at least: a long hull that has to turn to get through a gap; a gap too narrow, with the reason; a
  move limited by `hide_from`, with the gain from dropping it; the lowest Advance roll; the lowest charge from 8.01″ is 9;
  a drop-in more than 8″ from every enemy; a disembark from a transport that walked on this turn keeping to both
  limits.
