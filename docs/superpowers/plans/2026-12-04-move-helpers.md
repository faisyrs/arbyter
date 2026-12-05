# Movement Helpers Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Engine helpers that plan full-length, legal moves and arrivals toward a goal under conditions, exposed to the
AI as `plan_move` / `plan_arrival`, and a route finder that routes a dragged model around obstacles in the app.

**Architecture:** A new engine module `js/engine/pathgrid.js` holds the grid over position and facing: obstacle raster,
open poses, a Dijkstra reach map per model, and route extraction straightened by `tidyPath`. A second module
`js/engine/plan.js` builds unit candidates nearest the target first, checks them against reach maps, conditions and the
existing checks, and assembles the answer. The MCP server wraps the two plan functions; the app calls a route-on-drop
helper from `window.finishRoute`.

**Tech Stack:** Plain ES modules (browser and Deno), `node:test`, esbuild bundle for the MCP.

**Spec:** `docs/superpowers/specs/2026-12-04-move-helpers-design.md`

## Global Constraints

- Engine code in `js/engine/` only: no DOM, no network (`test/engine-surface.test.js` enforces it). `Date.now()` is allowed.
- New public names are exported from `js/engine.js`, and `test/fixtures/engine-exports.json` is updated to match (sorted key list).
- No content names in the public repo (`test/names.test.js`). Arrival methods are the location actions the engine already uses: `"drop in"`, `"deploy reserves"`, `"disembark"` (the spec's "deep strike / walk on" are these).
- Grid: `STEP = 0.5` inches, `FACINGS = 24` (15° apart); a base with equal width and length (round) uses 1 facing.
- Turning costs no movement: only the centre of the model counts as moving. A route's cost is its centre's length, as `moveCost` measures.
- Distances from `RULESET`: arrivals more than `RULESET.reserves.enemyDistance` (8″) from enemies; edge band `RULESET.reserves.edgeBand` (6″); disembark `RULESET.disembark` (3″). Engagement is `ENGAGEMENT_RANGE`.
- Lowest charge roll from distance d is `Math.floor(d) + 1` (8.01″ → 9, 8″ → 9); above 12 it is `null` (can't reach).
- Final say on legality is always the existing checks (`legLegal`, `moveCheck`, `placementError`, `fixUnit`); the raster only prunes and may be conservative.
- No dice are rolled by any helper. No scores or rankings; the only ordering is distance to the named target.
- Time budget: `plan_move` / `plan_arrival` default `budgetMs = 2000`; app routing on drop `budgetMs = 150`. An answer that ran out of time has `complete: false` and never `fits: false`.
- Commits: subject describes the change for the player; trailers `Co-Authored-By: Claude Opus 5.5 <noreply@anthropic.com>` and `Claude-Session: https://claude.ai/code/session_01J4ZdVxrhGFUA8WQTyA2Meg`.
- `npm test` must pass at the end of every task (it rebuilds the MCP bundle; commit `dist/battlefield-mcp.js` and the server's `engine.js` copy when they change).

## Review Focus

1. A unit with attached leaders (`attachedUnits`) planned as one: every member's models must get routes and move together — Task 4 tests it.
2. A unit that starts engaged and plans a normal move: `moveCheck` flags it; the helper must answer `fits: false` with that reason rather than a placement — Task 4 tests it.
3. A target that is the unit itself or a unit not on the table: a clear error, not a crash — Task 6 harness test.
4. Board edges: candidates whose models would leave the 44×60 board are never answers — Task 4 tests a target in a corner.
5. FLY / keywords that lift `cross_solid` or `cross_dense`: the raster must not block what the lifted set allows — Task 1 tests it.

---

### Task 1: The grid and the route finder

**Files:**
- Create: `js/engine/pathgrid.js`
- Modify: `js/engine.js` (export), `test/fixtures/engine-exports.json`
- Test: `test/pathgrid.test.js`

**Interfaces:**
- Consumes: `legLegal(state, u, mi, a, b, ctx, lifted)`, `tidyPath(state, u, mi, path, ctx, lifted)`, `canCrossDense(u)`, `canCrossSolid(u)`, `modelDims(u, m)`, `modelPolygon(u, m, x, y, angle)`, `modelCenter(u, m)` (all existing).
- Produces:
  - `reachMap(state, u, mi, ctx, { lifted = new Set(), maxCost, bounds = null, deadline = Infinity }) -> ReachMap` where `ReachMap = { step, facings, x0, y0, cols, rows, cost: Float32Array /* Infinity = unreached */, complete: boolean, costAt(x, y, angle) -> number, routeTo(x, y, angle) -> [x, y, angle][] | null }`. `costAt` snaps to the nearest grid pose. `routeTo` returns the straightened route (via `tidyPath`, every leg confirmed by `legLegal`; a leg that fails after straightening keeps the grid corners of that stretch).
  - `findRoute(state, u, mi, goal /* [x, y, angle] */, ctx, opts) -> { route, cost } | { route: null, reason }` — `reachMap` with `maxCost: opts.maxCost ?? Infinity` then `routeTo(goal)`. `reason` is a sentence (see Step 1 tests).
  - `PATH_STEP = 0.5`, `PATH_FACINGS = 24`.

- [ ] **Step 1: Write the failing tests** in `test/pathgrid.test.js`, building states the way `test/placement-limits.test.js` does (`E.upgradeState`, `E.terrainContext(features)` with a solid wall feature, `E.resetOrigin`). Tests:
  - `"a round base goes around a solid wall"`: a 32 mm infantry model, a 6″ solid wall between start and goal; `findRoute` returns a route whose every leg passes `E.legLegal`, with cost greater than the straight distance and ≤ straight + 4.
  - `"a long hull turns to get through a gap"`: a 4″×2.8″ hull facing 0°, two solid walls leaving a 3.4″ gap whose axis is perpendicular to the hull's heading; the route exists, some corner's angle differs from the start by ≥ 60°, and cost equals the centre-path length (turning free): `assert.equal(round2(cost), round2(centreLength(route)))`.
  - `"a gap too narrow has a reason"`: the same with a 2.5″ gap; `route === null` and `reason` matches `/gap .* is 2\.\d″; the hull needs 2\.8″ at its narrowest/`.
  - `"a route longer than the allowance says how long the way round is"`: `maxCost: 6` where the way round is ≥ 9″; `reason` matches `/the way round is \d+(\.\d)?″, over the 6″ allowance/`.
  - `"friendly models are not obstacles, enemy bases are"`: a friendly unit on the straight line → cost equals the straight distance; an enemy unit there → cost greater.
  - `"a unit that may cross solid terrain is not blocked by it"`: the wall test with `lifted = new Set(["cross_solid"])` → straight cost.
- [ ] **Step 2: Run** `node --test test/pathgrid.test.js` — Expected: FAIL (`reachMap is not a function`).
- [ ] **Step 3: Implement `js/engine/pathgrid.js`.**
  - Raster: per query, rasterise into a `Uint8Array` at `STEP / 2` resolution every obstacle the model may not cross given `canCrossDense/canCrossSolid` and `lifted` (dense walls, solid pieces, enemy bases unless `pass_models` lifted, outside the board). A pose is open when the base polygon (inset by `SWEEP_INSET`) at that facing, stamped on the raster, meets no blocked cell. Precompute one stamp per facing.
  - Search: Dijkstra from the model's current pose; moves to the 8 neighbours at the same facing (cost = step length) and turns of ±1 facing in place (cost 0) when `legLegal` of that turn holds; stop at `maxCost` or `deadline` (`complete = false`). Bounds default to a box of `maxCost + model diagonal` around the start.
  - Narrow-gap reason: when the goal is unreached at any cost, run the search again with a round probe whose diameter is the base's smaller dimension; along the probe's route, the narrowest clearance (twice the distance from the centre to the nearest blocked cell) is the gap. Text: `` `the gap between ${a} and ${b} is ${g}″; the ${kind} needs ${w}″ at its narrowest` `` naming the two nearest obstacles (feature labels or unit names; "the board edge"). When reachable but over `maxCost`: `` `the way round is ${c}″, over the ${maxCost}″ allowance` ``.
- [ ] **Step 4: Run** `node --test test/pathgrid.test.js` — Expected: PASS. Then export from `js/engine.js`, update the exports fixture, and run `npm test` — Expected: all pass.
- [ ] **Step 5: Commit** — "Models can find their way around terrain and through gaps, turning where they must".

### Task 2: Targets, distances and conditions

**Files:**
- Create: `js/engine/plan.js`
- Modify: `js/engine.js`, `test/fixtures/engine-exports.json`
- Test: `test/plan-conditions.test.js`

**Interfaces:**
- Consumes: `unitDistance`, `modelPolygons`, `unitVisibility(ctx, attacker, target, opts)`, `objectivesFromFeatures`, `footprintTerrain`, `insidePoly`.
- Produces:
  - `planTarget(state, ref, features) -> Target` where `ref` is a unit id/name, `{ objective: n }`, `{ terrain: label }`, or `{ x, y }`; `Target = { kind: "friend" | "enemy" | "objective" | "terrain" | "point", name, ... }`. Unknown → throws `Error("Unknown target ...")`.
  - `targetDistance(placed /* unit with x, y, angle set */, target) -> { distance, reached }` per the spec's table: edge to edge from the nearest model; friend reached within 1″; enemy never reached; objective/terrain reached when a footprint overlaps the area; point reached when a footprint covers it.
  - `conditionFailures(state, ctx, placed, conds) -> string[]` — names of failing conditions (`"hide_from"`, `"must_see"`, `"on_objective"`, `"cover_from"`). `conds = { hide_from?: ids[] | "enemies", must_see?: { unit, at_least = 1, range? }, on_objective?: true | false | "either", cover_from?: unit }`.
  - `minCharge(distance) -> number | null`.

- [ ] **Step 1: Write the failing tests:** one per row of the spec's distance table; `minCharge(8.01) === 9`, `minCharge(8) === 9`, `minCharge(11.5) === 12`, `minCharge(12) === null`; `hide_from` passes behind a solid wall and fails in the open; `must_see` with `at_least: 2` fails when only one model sees; `on_objective: false` fails on the objective; `cover_from` matches `unitVisibility`'s per-attacker cover for a unit in a ruin.
- [ ] **Step 2: Run** `node --test test/plan-conditions.test.js` — Expected: FAIL.
- [ ] **Step 3: Implement** in `js/engine/plan.js`. `cover_from` passes when every attacking model that sees the unit sees it in cover (from `unitVisibility(...).models[i]`).
- [ ] **Step 4: Run** the test, then `npm test` — Expected: PASS.
- [ ] **Step 5: Commit** — "The engine can tell how far a unit is from a goal and whether it is hidden from, sees, or has cover from another unit".

### Task 3: Unit candidates

**Files:**
- Modify: `js/engine/plan.js`
- Test: `test/plan-move.test.js` (created here; Task 4 adds to it)

**Interfaces:**
- Consumes: Task 1 `reachMap`, Task 2 `targetDistance`, `fixUnit(state, id, ctx, { rulesOf, keep })`, `attachedUnits(state, u)`.
- Produces: `unitCandidates(state, u, target, { boxes, facings }) -> Iterator<{ x, y, angle, distance }>` — every grid square × every facing inside the union of the members' search boxes, sorted by `targetDistance` ascending, then by smallest turn from `u.angle`. And `placeCandidate(state, u, cand, ctx, rulesOf) -> { state, positions } | null`: the unit (and attached members) moved to the candidate keeping formation; `fixUnit` with every model kept; used as is when nothing needs fixing (`ok && !moved`); else accepted only when `ok` and no model shifts more than `RULESET.tidyMax`; else `fixUnit` without `keep` (free arrangement around the spot), accepted when `ok`; else `null`.

- [ ] **Step 1: Write the failing tests:** candidates for a unit 10″ from an objective come nearest first (`distance` non-decreasing over the first 50); a candidate overlapping a ruin wall is fixed within tidyMax; a 10-model unit next to a narrow building gets a free arrangement when the formation can't fit.
- [ ] **Step 2: Run** `node --test test/plan-move.test.js` — Expected: FAIL.
- [ ] **Step 3: Implement**; generate lazily (sort squares by a cheap bound first: centre distance minus unit radius) so early answers stop the search.
- [ ] **Step 4: Run** the test, then `npm test` — Expected: PASS.
- [ ] **Step 5: Commit** — "The engine can place a whole unit at a spot, keeping its formation where it fits".

### Task 4: `planMove`

**Files:**
- Modify: `js/engine/plan.js`, `js/engine.js`, `test/fixtures/engine-exports.json`
- Test: `test/plan-move.test.js`

**Interfaces:**
- Consumes: Tasks 1–3; `moveCheck`, `allowance(u)`, `RULESET`.
- Produces: `planMove(state, unitId, toward, ctx, { features = [], rulesOf = () => [], advanceRoll = null, advanceBonus = 0, conditions = {}, budgetMs = 2000 }) -> MoveAnswer`:

```js
{ fits: boolean, complete: boolean, reason?: string,
  placement?: { unit, x, y, rotation, model_routes /* [[x,y],...] per model, in model order, members included */ },
  distance_left?: number, reached?: boolean,
  limited_by?: [{ by: "allowance" | "terrain" | "models" | "hide_from" | "must_see" | "on_objective" | "cover_from", gain?: number }],
  advance?: [{ roll, distance_left }],   // only when advanceRoll is null
  min_advance?: number | null,
  min_charge?: number | null }          // only when the target is an enemy unit
```

  Algorithm: one `reachMap` per model (members included) with `maxCost = allowance + (advanceRoll ?? 6 + advanceBonus)` (6 only to fill the `advance` table); a candidate passes when, for the allowance in question, every model's `costAt` its candidate pose ≤ allowance, `conditionFailures` is empty, and `moveCheck` on the placed state has no issues. Routes come from `routeTo` only for the winner. `limited_by`: `allowance` when a candidate within reach of a larger allowance would be closer; `terrain` or `models` when nearer candidates (within the allowance) fail only because their placement overlaps terrain or another unit's bases, from the issue kinds `fixUnit` / `moveCheck` report; for each set condition, re-plan without it and add `{ by, gain }` when `gain ≥ 0.1`. `advance`: the plan per roll 1..6+bonus (each with conditions). Rolls are never rolled.

- [ ] **Step 1: Write the failing tests:**
  - `"a move uses the whole allowance toward the target"`: Move 6, open table, objective 10″ away → `distance_left ≈ 4` (±0.5), placement passes `moveCheck` when applied through `E.apply({ type: "move", ... })`.
  - `"hide_from limits the move and reports the gain"`: the closest hidden spot is 2″+ farther than the closest open one → `limited_by` contains `{ by: "hide_from", gain }` with `gain ≥ 2`.
  - `"the lowest Advance roll that reaches"`: target 9″ away, Move 6 → `min_advance === 3 or 4` per geometry (assert `advance.find(a => a.distance_left === 0).roll === min_advance`).
  - `"min_charge from 8.01″ is 9"`: toward an enemy unit placed so the closest legal end is 8.01″ → `min_charge === 9`.
  - `"an attached leader moves with its unit"` (Review Focus 1).
  - `"a unit that starts engaged gets fits: false with the reason"` (Review Focus 2).
  - `"a target in a board corner never puts models off the board"` (Review Focus 4).
  - `"out of time: complete false, never fits false"`: `budgetMs: 0`.
- [ ] **Step 2: Run** `node --test test/plan-move.test.js` — Expected: FAIL.
- [ ] **Step 3: Implement `planMove`.**
- [ ] **Step 4: Run** the test, then `npm test` — Expected: PASS.
- [ ] **Step 5: Commit** — "The engine plans a full-length move toward a goal, says what limited it, and the lowest Advance and charge rolls".

### Task 5: `planArrival`

**Files:**
- Modify: `js/engine/plan.js`, `js/engine.js`, `test/fixtures/engine-exports.json`
- Test: `test/plan-arrival.test.js`

**Interfaces:**
- Consumes: Tasks 2–3, `placementError(state, u, p, rule)`, `walkedOnThisTurn`, `RULESET`.
- Produces: `planArrival(state, unitId, method /* "drop in" | "deploy reserves" | "disembark" */, ctx, { features, rulesOf, near = null, sees = null, conditions = {}, budgetMs = 2000 }) -> ArrivalAnswer` — the `MoveAnswer` shape without `advance`/`min_advance`, `placement` in the form `propose_changes` takes for `location` (`{ unit, action: method, x, y, rotation }`). Throws `Error("plan_arrival needs near or sees")` when both are null. No routes: each candidate is checked with `placementError` using the same rule fields `actions.js` passes, plus `fixUnit` as in Task 3. Candidates span the whole board for `"drop in"`, the edge band for `"deploy reserves"`, and the 3″ around the transport for `"disembark"`.

- [ ] **Step 1: Write the failing tests:** a drop-in near an enemy ends more than 8″ from every enemy model and has `min_charge === 9` when the closest legal spot is between 8″ and 9″; a walk-on stays wholly within 6″ of an edge; a disembark from a transport that walked on this turn keeps both limits (reuse the fixtures of `test/placement-limits.test.js`); `sees` only orders by distance to that unit and the answer sees it; neither `near` nor `sees` throws.
- [ ] **Step 2: Run** `node --test test/plan-arrival.test.js` — Expected: FAIL.
- [ ] **Step 3: Implement `planArrival`.**
- [ ] **Step 4: Run** the test, then `npm test` — Expected: PASS.
- [ ] **Step 5: Commit** — "The engine plans where an arriving unit can be set up nearest a goal or with sight of a unit".

### Task 6: MCP tools and guidance

**Files:**
- Modify: `supabase/functions/battlefield-mcp/server.ts`, `js/engine/agent.js` (`PHASE_GUIDE.movement.yours`, `TOOL_GUIDE` if it lists tools), `MCP.md`
- Test: `test/mcp.harness.test.js`

**Interfaces:**
- Consumes: `planMove`, `planArrival`, the server's `loadGame`, `terrainFor`, `unitOf`, `rulesForUnit`.
- Produces: tools
  - `plan_move { game_id, unit, toward: UNIT | { objective } | { terrain } | { x, y }, advance_roll?, hide_from?: UNIT[] | "enemies", must_see?: { unit, at_least?, range? }, on_objective?: boolean | "either", cover_from?: UNIT }`
  - `plan_arrival { game_id, unit, method: "drop in" | "deploy reserves" | "disembark", near?, sees?, hide_from?, on_objective? }`
  Both read-only; the reply is the engine answer. The description says the placement can be passed to `propose_changes` unchanged, that no dice are rolled, and (movement guide) that an Advance is proposed on its own first, then `plan_move` with that roll.

- [ ] **Step 1: Write the failing harness tests:** `plan_move` toward an objective returns a placement that `propose_changes` accepts with no error; `plan_arrival` with `"drop in"` returns a placement more than 8″ from enemies; `plan_move` toward the unit itself or an off-table unit returns an error message (Review Focus 3).
- [ ] **Step 2: Run** `node --test test/mcp.harness.test.js` — Expected: FAIL.
- [ ] **Step 3: Implement** the tools; update `PHASE_GUIDE.movement.yours` to: use `plan_move` for every move and the whole allowance unless choosing otherwise; check `min_advance` for units that won't shoot or charge; to Advance, propose the Advance alone, then `plan_move` with its roll. Update `MCP.md` tool reference.
- [ ] **Step 4: Run** `npm test` — Expected: PASS (bundle rebuilt).
- [ ] **Step 5: Commit** — "The AI can ask for a full-length move toward a goal, or an arrival spot, under conditions such as staying hidden".

### Task 7: Routing on release in the app

**Files:**
- Modify: `js/engine/pathgrid.js`, `js/hud.js` (`window.finishRoute`), `js/engine.js`, `test/fixtures/engine-exports.json`
- Test: `test/route-drop.test.js`, plus a source check in the style of `test/auto-fix-app.test.js`

**Interfaces:**
- Consumes: Task 1 `reachMap`/`findRoute`, `routesOf`, `legLegal`, `allowance`.
- Produces: `routeDrop(state, u, ctx, { lifted, budgetMs = 150 }) -> Map<modelIndex, [x, y, angle][]>` — for each model whose route is exactly one leg (start → now) and that leg is not `legLegal`, a route from `findRoute` within `allowance(u)`; models with hand-placed corners, legal legs, or no route in time are left out.

- [ ] **Step 1: Write the failing tests:** a model dropped across a solid wall gets a multi-leg route with all legs legal; a model with an existing corner is untouched; a drop whose way round exceeds the allowance is untouched; `budgetMs: 0` returns an empty map. Source check: `finishRoute` calls `E.routeDrop` only when `!d.skipFix` and before `E.tidyRoutes`.
- [ ] **Step 2: Run** `node --test test/route-drop.test.js` — Expected: FAIL.
- [ ] **Step 3: Implement** `routeDrop`; in `window.finishRoute`, after `E.extendRoutes(u, r.paths)` and when `!d.skipFix`, replace the routes `routeDrop` returns, then continue as now.
- [ ] **Step 4: Run** `npm test` — Expected: PASS. Then serve the worktree (`python3 -m http.server`) and, in the offline sample board, drag a model across a wall: the route bends around it.
- [ ] **Step 5: Commit** — "A model dragged across terrain it can't cross is routed around it when you let go (Ctrl skips)".
