# Routed Moves Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** A move can go around walls and enemy units. The drag records the path, it is tidied to the fewest corners on release, and a readout shows the cost, the checks, the move type and any rule exceptions. The board and the AI measure moves the same way.

**Architecture:** A new engine module, `js/engine/routes.js`, holds the routes, the swept-base leg test, tidying, cost, move type and the full move check. The engine's `relocate` (the `move` action, used by the MCP server) and `recordMoves` (the log) call it. The board only records the raw path, draws the routes and the readout, and calls the engine.

**Tech Stack:** Plain ES modules (browser and Deno), `node:test`, esbuild for the MCP bundle, Playwright (headless checks only).

**Spec:** `docs/superpowers/specs/2026-12-03-moves-phases-targeting-design.md`, section "Part 3: Routed moves". Read the Why, Anti-goals and Constraints sections too.

## Global Constraints

- The rules are not enforced: every check is a warning, never a block. *(spec: Non-goals)*
- "A plain repositioning drag needs any extra step" is a failure. A drag with nothing in the way ends as one straight leg, as today.
- "The AI opponent measures or checks moves differently from the board" is a failure. Both call `E.moveCheck`.
- "Going back a phase rewinds or loses anything" is a failure. Routes survive a correction visit.
- No automatic pathfinding. Tidying only removes corners, and it uses only points on the drawn path.
- Game logic lives in `js/engine/*` and is exported through `js/engine.js`. The board (`index.html`, `js/hud.js`) only draws and collects input.
- No content names in arbyter (`test/names.test.js`, `test/no-content.test.js`). Tests use invented fixtures.
- Old saves without routes still load and measure as today: straight from the origin.
- Every `js/engine.js` or `server.ts` change rebuilds and commits `dist/battlefield-mcp.js` (`npm run build:mcp`, which `npm test` runs).
- Commit subjects describe the change for the player. Push to `main` only after the whole plan and the final review are done, and only with Mike's go-ahead. Release only when Mike asks.

## Decisions this plan makes (the spec leaves them to the builder)

- **Route data.** `u.routes` is one polyline per model, in board inches: `[[x, y, angle], ...]`. Each starts at the model's origin and ends at its current centre. `angle` is the footprint's heading at that point, for vehicles. A missing or wrong-length `u.routes` means "straight from the origin". `resetOrigin` deletes it. The upgrade's off-table cleanup list deletes it too.
- **Unit and model costs.** `u.moveCost` is the unit's cost from the last route tidy or move action. `recordMoves` logs it as the move's `distance` when it is set, and otherwise logs the straight line as today.
- **The sweep.** A leg is legal for a model when its base, shrunk by `SWEEP_INSET = 0.05` inches, swept from one end to the other, meets nothing the model may not cross:
  - The swept shape is the convex hull of the shrunk base at both ends. Bases are convex.
  - A leg whose two ends differ in angle is animated. It is split into steps of at most `SWEEP_TURN_STEP = 5` degrees, with the position interpolated linearly and the angle along the shorter way round. Each step is tested as above, so a hull's corners swinging out during a turn are caught. A leg with no turn is one step.
  - It is tested against each enemy base with `polyDistance(hull, base) < EPS`. Touching after the 0.05″ inset is therefore not passing through.
  - It is tested against `ctx.solid` the same way.
  - For dense walls, it is the shrunk base's outline points (`outlinePoints(poly, 0.25)`) plus the centre, each travelling the leg, tested with the existing `wallRuns`.
- **Tidying.** Tidying is a forward greedy over each model's path. From the last kept point, keep extending the leg while the leg to the next point stays legal. When it stops being legal, keep the previous point as a corner. Before tidying, raw drag points closer than 0.25″ to the previous kept one are dropped.
- **The drag clamp is unchanged.** It still stops a drag at the straight-line allowance. A route that costs more than the allowance is a readout warning, not a stop.
- **Move type override.** The readout's chip sets `u.moveKind`, using a new app action `move_type`. `resetOrigin` clears it. Without it, `E.moveType` derives the type from the game state. The log entry carries `kind`, and the log text uses it.
- **Exception tags.** Rules get a new tag group, `lifts`, of strings `"<check>"` or `"<check>:<moveType>"`. The checks that can be lifted are `pass_models`, `cross_dense`, `cross_solid` and `end_engaged`. Tags are derived from the text by `tagRule`. Ability rows in content may carry a 4th element, `{ lifts: [...] }`, for explicit tags.
- **Reminder ticks.** A rule whose lift has an unchecked condition (`ruleCondition(text).when` is not null) becomes a reminder. Ticking it applies the lift. The ticked rule names live in `u.moveTicks`, cleared by `resetOrigin`.
- **MCP input.**
  - A `move` op (and `propose_move`) takes `route: [[x, y], ...]`, the unit-centre corners between the start and the end.
  - Alternatively it takes `model_routes: [[[x, y], ...], ...]`, each model's corners, in model mode.
  - Unit corners are shifted per model by the model's offset from the unit's origin.

## Review Focus

1. **A unit dragged a second time in the same phase after a save/reload.** The route should extend from where it stopped, not restart. Pinned in Task 2: `extendRoutes` after JSON round-trip.
2. **A correction visit and its return.** The route and its cost should come back, shifted by any correction nudge. Pinned in Task 2: visit round-trip test.
3. **A model removed mid-phase (casualty) so `u.routes.length !== u.models.length`.** It should fall back to straight measurement without throwing. Pinned in Task 2: mismatched-length test.
4. **An enemy base exactly touching the leg, or a model sliding along a wall face.** It should not be flagged. Pinned in Task 1: touching tests.
5. **A 20-model unit dragged with many raw points.** It should not freeze the board. Pinned in Task 2: a timing assertion (tidy of 20 models × 200 points under 250 ms), plus the readout memo in Task 5.

---

### Task 1: The swept-base leg test

**Files:**
- Create: `js/engine/routes.js`
- Modify: `js/engine.js` (export), `js/engine/geometry.js` (export `wallRuns`, `pieceList`, `bboxHit` for routes.js; no behaviour change)
- Test: `test/routes.test.js` (new). Reuse the `inf`, `game`, `sq`, `poly` helper shapes from `test/engine.test.js` by copying them into the new file.

**Interfaces:**
- Produces: `SWEEP_INSET = 0.05`, `SWEEP_TURN_STEP = 5` (degrees).
- Produces: `legIssues(state, u, mi, a, b, ctx, lifted = new Set()) -> Array<{check: "pass_models"|"cross_dense"|"cross_solid", leg?: number, model: number, text: string, against?: string}>`.
  - `a` and `b` are `[x, y, angle]`; `mi` is the model index.
  - Enemy bases come from the units of the other side that are on the table, slain models excluded.
  - A check is skipped when `lifted` has it. It is also skipped when the unit may cross: `canCrossDense(u)` for `cross_dense`, `canCrossSolid(u)` for `cross_solid`.
- Produces: `legLegal(state, u, mi, a, b, ctx, lifted) -> boolean`, which is `legIssues(...).length === 0`.

- [ ] **Step 1: Write the failing tests**

```js
test("a leg through an enemy base is flagged; touching or passing beside it is not", () => {
  const me = inf(1, "p1", 5, 10, 1, { diam: 1 }), foe = inf(2, "p2", 10, 10, 1, { diam: 1 });
  const s = game([me, foe]), ctx = E.terrainContext([]);
  assert.deepEqual(E.legIssues(s, me, 0, [5, 10, 0], [15, 10, 0], ctx).map((i) => i.check), ["pass_models"]);
  assert.deepEqual(E.legIssues(s, me, 0, [5, 9, 0], [15, 9, 0], ctx), [], "bases exactly touching (1″ apart, 1″ bases)");
  assert.deepEqual(E.legIssues(s, me, 0, [5, 8, 0], [15, 8, 0], ctx), []);
  assert.deepEqual(E.legIssues(s, me, 0, [5, 10, 0], [15, 10, 0], ctx, new Set(["pass_models"])), [], "lifted");
});
test("a vehicle's leg across a dense wall or solid terrain is flagged; infantry's is not", () => {
  const ctx = E.terrainContext(lowAndFloor, [{ kind: "solid", polygon: sq(30, 0, 31, 20) }]);
  const tank = inf(1, "p1", 5, 12.5, 1, { vehicle: true, keywords: ["VEHICLE"] }), boy = inf(2, "p1", 5, 12.5, 1, { keywords: ["INFANTRY"] });
  const s = game([tank, boy]);
  assert.ok(E.legIssues(s, tank, 0, [5, 12.5, 0], [20, 12.5, 0], ctx).some((i) => i.check === "cross_dense"));
  assert.ok(E.legIssues(s, tank, 0, [25, 5, 0], [36, 5, 0], ctx).some((i) => i.check === "cross_solid"));
  assert.deepEqual(E.legIssues(s, boy, 0, [5, 12.5, 0], [20, 12.5, 0], ctx), []);
});
test("a vehicle turning on the spot is caught by a wall its corner swings through, not by one the turn clears", () => {
  // A 2x6 hull at (10,10) turning 0 -> 90 degrees: its corners sweep a circle of radius ~3.16.
  // A wall on the diagonal at ~3" from the centre lies outside the start and end footprints' hull but inside that circle.
  const near = E.terrainContext([], [{ kind: "solid", polygon: sq(12.0, 12.0, 12.6, 12.6) }]);
  const far = E.terrainContext([], [{ kind: "solid", polygon: sq(12.6, 12.6, 13.2, 13.2) }]);
  const tank = inf(1, "p1", 10, 10, 1, { vehicle: true, widthMm: 50.8, lengthMm: 152.4, models: [{ x: 0, y: 0 }] });
  assert.ok(E.legIssues(game([tank]), tank, 0, [10, 10, 0], [10, 10, 90], near).some((i) => i.check === "cross_solid"));
  assert.deepEqual(E.legIssues(game([tank]), tank, 0, [10, 10, 0], [10, 10, 90], far), []);
});
test("a base sliding along a wall face is not crossing it", () => {
  const ctx = E.terrainContext([], [{ kind: "solid", polygon: sq(10, 0, 11, 20) }]);
  const tank = inf(1, "p1", 9, 2, 1, { vehicle: true, diam: 2, models: [{ x: 0, y: 0 }] }); // radius 1: its edge on x = 10
  assert.deepEqual(E.legIssues(game([tank]), tank, 0, [9, 2, 0], [9, 18, 0], ctx), []);
});
```

- [ ] **Step 2: Run and see them fail**

Run: `node --test test/routes.test.js`
Expected: FAIL, `E.legIssues is not a function`.

- [ ] **Step 3: Implement `legIssues` and `legLegal` in `js/engine/routes.js`, as the Decisions section describes**

Use `modelPolygon` for the model's footprint at a point and angle. To shrink the base, scale the polygon about its centre so that its smallest half-width drops by `SWEEP_INSET`. `text` reads:
- "leg {k+1} passes through {enemy unit name}";
- "leg {k+1} crosses a dense wall";
- "leg {k+1} crosses solid terrain".

The caller fills in the leg number `k` (Task 2).

- [ ] **Step 4: Run and see them pass, then the whole suite**

Run: `node --test test/routes.test.js && npm test`
Expected: all pass. The count is 472 plus the new tests.

- [ ] **Step 5: Commit**

`git commit -m "The engine can tell whether a model's base, moving along one leg, passes through an enemy base, a dense wall or solid terrain"`

### Task 2: Routes, tidying and cost

**Files:**
- Modify: `js/engine/routes.js`, `js/engine.js`.
- Modify: `js/engine/state.js`:
  - `resetOrigin` deletes `routes`, `moveCost`, `moveKind` and `moveTicks`;
  - the off-table cleanup list (line ~490) gets the same four;
  - `visitPhase` saves `routes` and `moveCost`, and `returnFromVisit` restores them, with each point shifted by the model's correction delta, as `origin.models` is.
- Modify: `js/engine/log.js`: `recordMoves` logs `u.moveCost` as `distance` when it is a number.
- Test: `test/routes.test.js`.

**Interfaces:**
- Consumes: `legLegal` (Task 1).
- Produces:
  - `routesOf(u) -> Array<Array<[x,y,angle]>>`: `u.routes` when its length matches `u.models`; otherwise a straight `[origin, now]` per model.
  - `extendRoutes(u, paths: Array<Array<[x,y,angle]>>) -> void`: appends each model's raw points to `routesOf(u)`, then stores `u.routes`.
    - In Model mode, the models that didn't move get an empty path, so their routes are unchanged.
    - Every route's last point is then set to the model's current centre.
  - `tidyPath(state, u, mi, path, ctx, lifted) -> path`.
  - `tidyRoutes(state, u, ctx, lifted = new Set()) -> void`: tidies each model and sets `u.routes` and `u.moveCost`.
  - `moveCost(state, u, ctx, lifted) -> { cost, models: Array<{cost, used: "straight"|"route", legs: number}> }`.
  - A model's cost is the straight line from its start when `legLegal` holds for that line. Otherwise it is the sum of its route's leg lengths. The unit's cost is the maximum over its models, rounded with `round2`.

- [ ] **Step 1: Write the failing tests**

```js
test("a drag with nothing in the way tidies to one straight leg", () => {
  const me = inf(1, "p1", 5, 10, 1); const s = game([me]); E.resetOrigin(me);
  me.x = 11; E.extendRoutes(me, [[[6, 10.5, 0], [8, 11, 0], [11, 10, 0]]]);
  E.tidyRoutes(s, me, E.terrainContext([]));
  assert.deepEqual(me.routes[0].map(([x, y]) => [x, y]), [[5, 10], [11, 10]]);
  assert.equal(me.moveCost, 6);
});
test("a route around an enemy keeps the corner it needs and costs what was drawn", () => {
  const me = inf(1, "p1", 5, 10, 1, { diam: 1 }), foe = inf(2, "p2", 10, 10, 1, { diam: 2 });
  const s = game([me, foe]); E.resetOrigin(me); me.x = 15;
  E.extendRoutes(me, [[[10, 13, 0], [15, 10, 0]]]);
  E.tidyRoutes(s, me, E.terrainContext([]));
  assert.equal(me.routes[0].length, 3, "start, corner, end");
  assert.equal(me.moveCost, E.round2(2 * Math.hypot(5, 3)));
  assert.equal(E.moveCost(s, me, E.terrainContext([])).models[0].used, "route");
});
test("dragging again extends the route, and drawing back removes corners", () => {
  const me = inf(1, "p1", 5, 10, 1, { diam: 1 }), foe = inf(2, "p2", 10, 10, 1, { diam: 2 });
  const s = game([me, foe]), ctx = E.terrainContext([]); E.resetOrigin(me);
  me.x = 10; me.y = 13; E.extendRoutes(me, [[[10, 13, 0]]]); E.tidyRoutes(s, me, ctx);
  const saved = JSON.parse(JSON.stringify(me)); // a save and reload in between
  saved.x = 5; saved.y = 12; E.extendRoutes(saved, [[[5, 12, 0]]]); E.tidyRoutes(s, saved, ctx);
  assert.deepEqual(saved.routes[0].map(([x, y]) => [x, y]), [[5, 10], [5, 12]]);
});
test("routes with the wrong number of models measure straight", () => {
  const me = inf(1, "p1", 5, 10, 2); E.resetOrigin(me); me.routes = [[[5, 10, 0], [6, 10, 0]]];
  assert.equal(E.routesOf(me).length, 2);
});
test("a correction visit keeps routes and their cost", () => { /* visitGame(): draw a route, visitPhase back, returnFromVisit; routes and moveCost are as before */ });
test("tidying 20 models of 200 raw points each takes under 250 ms", () => { /* time E.tidyRoutes on a 20-model unit near three enemy units */ });
```

Write the visit and timing tests out in full. Use the existing `visitGame` and `started` helper patterns from `test/engine.test.js`.

- [ ] **Step 2: Run and see them fail**

Run: `node --test test/routes.test.js`
Expected: FAIL on the new tests.

- [ ] **Step 3: Implement the Interfaces above, the state.js and log.js changes, and the exports**

- [ ] **Step 4: Run the suite**

Run: `npm test`
Expected: all pass. The existing `recordMoves` and visit tests are unchanged.

- [ ] **Step 5: Commit**

`git commit -m "A move remembers each model's route; it is tidied to the fewest corners that keep every leg clear, and costs the straight line when that is clear, otherwise the route"`

### Task 3: Move type, the full check, and rule exceptions

**Files:**
- Modify: `js/engine/routes.js`.
- Modify: `js/engine/rules.js`:
  - `tagRule` derives `lifts`;
  - `rulesForUnit` keeps the 4th element of an ability row (`{ lifts }`) and merges it.
- Modify: `js/engine/geometry.js`: split the end-position part of `terrainMoveIssues` into an exported `endTerrainIssues(ctx, u, x, y, angle)`. `terrainMoveIssues` stays exported and behaves the same.
- Test: `test/routes.test.js`, and `test/engine.test.js` for the tags.

**Interfaces:**
- Consumes: `routesOf`, `moveCost` and `legIssues` (Tasks 1 and 2).
- Produces:
  - `MOVE_KINDS = ["move", "advance", "fall_back", "charge", "pile_in", "consolidate", "surge", "other"]`.
  - `moveType(state, u) -> kind`:
    1. `u.moveKind` when it is set.
    2. Otherwise, `u.moveMode` when it is set and isn't `"move"`.
    3. Otherwise, in the movement phase:
       - `"advance"` when the unit has the Advanced effect;
       - `"fall_back"` when its origin's model positions were within `ENGAGEMENT_RANGE` of an enemy;
       - otherwise `"move"`.
    4. In the charge phase, `"charge"` when the unit has the Charged effect.
    5. Otherwise, `"move"`.
- Produces: `moveLifts(rules, kind, ticks = []) -> { lifted: Set<check>, applied: [{rule, check}], reminders: [{rule, check, when}] }`.
  - A rule applies when its `lifts` tag names the check with no type, or with this `kind`.
  - Using `ruleCondition`, a rule with a non-null `when` is a reminder unless its name is in `ticks`.
- Produces: `moveCheck(state, u, ctx, { rules = [] } = {})`. It returns:

  ```text
  { kind, allowance, cost, left, used: "straight"|"route", legs, models:[...], issues:[{check, model, leg?, text}], applied, reminders }
  ```

  - `issues` holds the leg issues of every model's route legs, numbered.
  - It adds `end_engaged` for kinds `move`, `advance` and `fall_back`: "model {i+1} ends within 2″ of {name}".
  - It adds `end_terrain` from `endTerrainIssues`.
  - It adds `allowance` when cost exceeds allowance: "{cost}″ is over the {allowance}″ allowance".
  - Lifted checks are left out.

- [ ] **Step 1: Write the failing tests**

```js
test("move type follows the game state, and an override wins", () => { /* movement: move; Advanced effect: advance; origin 1″ from an enemy: fall_back; charge phase + Charged: charge; u.moveKind = "surge": surge */ });
test("the full check lists each problem once, with its leg and model", () => { /* a route through an enemy base that ends 1″ from another: one pass_models (leg 1, model 1) and one end_engaged; a charge kind has no end_engaged */ });
test("a rule that lets the unit move through models on a charge lifts that check for charges only", () => {
  const r = E.tagRule({ name: "Barge", summary: "When this unit makes a charge move it can move through models." });
  assert.deepEqual(r.lifts, ["pass_models:charge"]);
  assert.equal(E.moveLifts([r], "charge").lifted.has("pass_models"), true);
  assert.equal(E.moveLifts([r], "move").lifted.has("pass_models"), false);
});
test("a lift with a condition the engine can't check is a reminder until ticked", () => {
  const r = E.tagRule({ name: "Sneak", summary: "If this unit is within range of an objective, it can move through models." });
  assert.equal(E.moveLifts([r], "move").reminders.length, 1);
  assert.equal(E.moveLifts([r], "move", ["Sneak"]).lifted.has("pass_models"), true);
});
test("an ability row's explicit lifts are merged", () => { /* rulesForUnit with abilities {x: [["A","unit","text",{lifts:["cross_dense"]}]]} gives lifts including cross_dense */ });
```

- [ ] **Step 2: Run and see them fail**

Run: `node --test test/routes.test.js test/engine.test.js`
Expected: FAIL on the new tests.

- [ ] **Step 3: Implement the Interfaces, the tag derivation, and `endTerrainIssues`**

The tag derivation patterns:
- `pass_models`: `/move(?:s|d)? (?:horizontally )?through (?:enemy )?models/i`.
- `cross_dense` and `cross_solid`: `/move(?:s|d)? (?:horizontally )?through (?:terrain|walls|ruins)|as if (?:they|it) were not there/i`.

The move type comes from the same sentence:
- `charge move` gives `:charge`;
- `fall(s|ing)? back` gives `:fall_back`;
- `advance` gives `:advance`;
- `normal move` gives `:move`;
- `pile in` gives `:pile_in`;
- `consolidat` gives `:consolidate`.

When no type is found, there is no suffix.

- [ ] **Step 4: Run the suite**

Run: `npm test`
Expected: all pass. The existing `terrainMoveIssues` tests are unchanged.

- [ ] **Step 5: Commit**

`git commit -m "A move is checked as a whole: its type comes from the game, each leg and end spot is checked, and a unit's rules lift the checks they allow, as applied rules or as reminders to tick"`

### Task 4: Actions, the log and the AI

**Files:**
- Modify: `js/engine/actions.js`:
  - `relocate` builds routes from `c.route` or `c.model_routes`, or uses a straight line;
  - it calls `tidyRoutes` only when no corners were given, and keeps given corners as they are;
  - it calls `moveCheck` with `world.rules?.(u) ?? []`;
  - it pushes each issue's text as a warning (prefixed with the unit name), replacing today's terrain and engagement warning lines;
  - it uses `moveCheck(...).cost` for the allowance fail and the overrun warning;
  - add the `move_type` action (`{unit, kind}`, kind from `MOVE_KINDS`) to `ACTION_TYPES`, not to `AGENT_ACTIONS`.
- Modify: `js/engine/log.js`:
  - `recordMoves` writes `kind: moveType(state, u)` and `routed: true` when the cost came from a route;
  - the move line uses the `kind` verb, and adds "(route)" when routed.
- Modify: `supabase/functions/battlefield-mcp/server.ts`:
  - the `propose_move` schema and the `propose_changes` change items get `route` and `model_routes` (arrays of `[x, y]` pairs);
  - it passes them through, and passes `world.rules` built from the same rules library `find_targets` uses.
- Modify: `MCP.md`, in the move op and the event feed sections.
- Test: `test/actions.test.js`, `test/mcp.harness.test.js`.

**Interfaces:**
- Consumes: `moveCheck`, `tidyRoutes`, `moveType` and `MOVE_KINDS` (Tasks 2 and 3).
- Produces: move actions accept `route?: [[x,y],...]` and `model_routes?: [[[x,y],...],...]`.
- Produces: the log's move entries carry `kind` and `routed?`.
- Produces: `world.rules?: (u) => rule[]`, optional everywhere.

- [ ] **Step 1: Write the failing tests**
  - In `actions.test.js`, "a move with corners around an enemy is checked along the corners and costs the route":
    - with the route `[[10, 13]]`, the move has no `passes through` warning and `applied[0].moved` equals the route length;
    - the same move without the route has a "passes through" warning.
  - In `actions.test.js`, "a move costing more than the allowance by its route fails unless allow_overrun".
  - In `mcp.harness.test.js`, "propose_move with route returns the route's issues, and the event feed reports the move's cost and type":
    - the feed line contains "moves" (or "advances" when the Advanced effect is set) and the route cost.

- [ ] **Step 2: Run and see them fail**

Run: `node --test test/actions.test.js test/mcp.harness.test.js`
Expected: FAIL on the new tests.

- [ ] **Step 3: Implement the Interfaces above**

Update any existing assertion whose warning text changed to the new wording, and list each one in the commit body.

- [ ] **Step 4: Run the suite**

Run: `npm test`
Expected: all pass, and `dist/battlefield-mcp.js` is rebuilt.

- [ ] **Step 5: Commit the source and the rebuilt bundle**

`git commit -m "The AI can move a unit along corners; its moves are measured and checked exactly as the board's, and the event feed gives each move's cost and type"`

### Task 5: Back to start

"Back to start" returns a unit, or one model, to where its current move began, with its route cleared. It works whatever was moved since. Undo only reaches the most recent change.

"Where its current move began" is the unit's origin. In the Movement phase, that is its start-of-turn position. After a charge roll, or a Pile In or Consolidate, it is where that move began. *(builder's call: the origin is what the readout and the log measure from, so going back to it makes the move cost 0 and removes its log entry.)*

**Files:**
- Modify: `js/engine/state.js`. `resetOrigin` also stores each model's own angle on its `origin.models` entry, as `angle: m.angle ?? 0`.
- Modify: `index.html`. The inline `resetOrigin` gets the same change.
- Modify: `js/engine/actions.js`. Add a `move_reset` action, `{ unit, model? }`, to `ACTION_TYPES` (not `AGENT_ACTIONS`).
  - **Without `model`:** the unit's `x`, `y` and `angle` come from `u.origin`. Each model's local offset is set so that its world centre equals `u.origin.models[i]`, using the inverse of the origin angle. Each model's `angle` comes from the origin entry when it has one. `routes` and `moveCost` are deleted. Every other member of the unit on the table (`mates(u)`) is reset the same way.
  - **With `model` (an index):** only that model's offset and angle are restored. Its route becomes `[origin point]`, and `moveCost` is recomputed.
  - It fails with "no move to undo" when the unit has no origin.
- Modify: `js/hud.js`.
  - `window.resetToStart(u, mi = -1)` calls `snap()`, then acts `move_reset`, then commits "{name} back to start".
  - Hold menu: a **Back to start** item, shown when the unit (or, in Model mode, the held model) is away from its origin. In Model mode the menu acts on the model under the finger.
  - Key: **Backspace** acts on the model or unit under the mouse (`hover`), or else on the selected unit. Model mode acts on the hovered model only.
  - The key is ignored in the same cases as the `[` and `]` keys: in fields, with a dialog open, or with Ctrl, Meta or Alt held. It calls `preventDefault`.
- Modify: `index.html`. A new `data-act="reset"` button in `#unitContext`, after Undo. `showContext` hides it when nothing moved.
- Test: `test/actions.test.js` and `test/weapons-tab.test.js`.

**Interfaces:**
- Consumes: `routesOf`, `moveCost` and `tidyRoutes` (Task 2).
- Produces: the `move_reset` action, and `window.resetToStart(u, mi)`.

- [ ] **Step 1: Write the failing tests**
  - In `actions.test.js`, "back to start returns the unit and its members to their origin and clears the route":
    - move a 3-model unit with a route and a turn of 30°, then apply `move_reset`;
    - each model centre equals its origin entry (within 1e-9), the angle equals the origin angle, `routes` is undefined, and `recordMoves` leaves no move entry for it.
  - In `actions.test.js`, "back to start for one model leaves the others where they are":
    - move models 0 and 1, then reset model 0;
    - model 0 is at its origin, and model 1 is unchanged.
  - In `actions.test.js`, "back to start after a save and reload":
    - JSON round-trip the state between the move and the reset;
    - the result is the same.
  - In `weapons-tab.test.js`, "Back to start is in the hold menu and on Backspace": `index.html` has `data-act="reset"`, and hud.js has a keydown branch for `"Backspace"` that calls `resetToStart`.

- [ ] **Step 2: Run and see them fail**

Run: `node --test test/actions.test.js test/weapons-tab.test.js`
Expected: FAIL on the new tests.

- [ ] **Step 3: Implement the Interfaces and changes above**

- [ ] **Step 4: Run the suite, then a headless check**

Run: `npm test`
Expected: all pass.

Then run a headless check:
1. Drag a unit, then drag a second unit.
2. Hover the first unit and press Backspace.
3. Expect the first unit back at its start and the second unit untouched. Undo should bring the first unit's move back.

- [ ] **Step 5: Commit**

`git commit -m "Back to start, in the hold menu or with Backspace, returns a unit or a model to where its move began, whatever was moved since"`

### Task 6: The board: drawing, tidying and the readout

**Files:**
- Modify: `index.html`, in the drag handlers.
  - On drag start, set `drag.raw = []` (per model in the dragged units).
  - On each move frame, push each model's centre and angle when it is ≥0.1″ from that model's last raw point. This includes points from Shift and wheel turns.
  - On pointerup of a move that moved, call `window.finishRoute?.(drag)` before `recordGesture`.
- Modify: `js/hud.js`.
  - `window.finishRoute(drag)`: calls `E.extendRoutes` and `E.tidyRoutes` on each dragged unit, with the lifts from `moveLifts`.
  - `window.drawRoutes(ctx2d)`, called from `render` before the markers:
    - every route of the selected unit, and of any unit moved this phase, faintly (alpha 0.45);
    - legs in the side's tint (`DOT[u.side]`), with corners as 0.15″ dots;
    - legs with an issue in red `#ff5252`, and a red ring at a flagged model's end spot;
    - `drag.raw` as a dotted trail while dragging.
  - `#moveReadout`: a small panel above the turn button, shown while the selected unit has `u.origin` and a cost of 0.05″ or more, or while dragging.
    - The first line is "{name} · {Kind label} {allowance}″ · used {cost}″ ({straight | route, N legs}) · {left}″ left".
    - Then one "! {text}" line per issue, and one "✓ {rule} lifts {check}" line per applied rule.
    - Then one line with a tick box per reminder; ticking it sets `u.moveTicks`.
    - Then the **Tidy route** button (calls `tidyRoutes`) and a **Back to start** button (calls `resetToStart`).
    - Then the type chip: a select of `MOVE_KINDS` labels. Changing it acts `{type: "move_type"}`.
  - The readout memoises `moveCheck` on a key built from the unit's positions, routes, kind and ticks.
  - The unit card's terrain ⚠ line (hud.js ~935) shows `moveCheck` issues instead of `terrainMoveIssues`.
- Test: `test/weapons-tab.test.js` source assertions, plus a headless Playwright check (scratchpad script, not committed).

**Interfaces:**
- Consumes: `extendRoutes`, `tidyRoutes`, `moveCheck`, `moveLifts`, `MOVE_KINDS` and the `move_type` action (Tasks 2–4); `resetToStart` (Task 5) for the readout's **Back to start** button. `rulesForUnit` is already used by the attack card in hud.js.

- [ ] **Step 1: Write the failing source tests**
  - "a drag records its path and is tidied on release": `appSource()` matches `drag.raw` in the pointermove handler and `finishRoute` before `recordGesture` in pointerup.
  - "the move readout shows cost, issues, Tidy route and the type chip": hud.js contains `moveReadout`, `Tidy route`, `E.moveCheck` and `type: "move_type"`.

- [ ] **Step 2: Run and see them fail**

Run: `node --test test/weapons-tab.test.js`
Expected: FAIL on the new tests.

- [ ] **Step 3: Implement the board changes above**

- [ ] **Step 4: Run the suite, then the headless check**

Run: `npm test`
Expected: all pass.

Then serve the worktree and run a scratchpad Playwright script on the offline board. Use the setup in `.../scratchpad/p2/check.mjs`, lines 1–22. It checks four things:
1. A straight drag leaves one leg and no readout issue.
2. A drag curving around an enemy unit leaves a corner. The readout reads "route, 2 legs".
3. Dragging again back along the path removes the corner.
4. Dragging through an enemy base turns the leg red and adds a "passes through" line.

Screenshot each step. Expected: all four hold.

- [ ] **Step 5: Commit**

`git commit -m "Dragging a unit draws its route: it is tidied on release, corners show as dots, a problem leg turns red, and a readout gives the cost, the problems, the move type and the rules that apply"`

### Task 7: Content tags (private gdb-data)

**Files:**
- Modify: `~/personal/gdb-data/content/abilities.json`, and `rules.json` or `stratagems.json` if needed.
- Test: a one-off node script in the scratchpad that loads the content with arbyter's engine and prints every rule with `lifts`.

- [ ] **Step 1: List the candidates**

Run the scratchpad script over every ability, army rule, detachment rule and stratagem of the two current armies. Print the ones whose text mentions moving through models or terrain, and the `lifts` that `tagRule` derives.

Expected: the one known ability (moving through models on a charge) shows `["pass_models:charge"]`.

- [ ] **Step 2: Add explicit tags where derivation misses or is wrong**

For abilities, add a 4th element, `{ "lifts": [...] }`. For rules and stratagems, add a `lifts` field. FLY, `CROSS_DENSE` and `CROSS_SOLID` stay keyword rules and get no tags.

- [ ] **Step 3: Re-run the script**

Expected: every candidate has the intended `lifts`.

- [ ] **Step 4: Commit in gdb-data**

`git commit -m "Tag the rules that let units move through models or terrain"`

### Task 8: Docs and wrap-up

**Files:**
- Modify: the spec's Part 3, adding the builder's calls from the "Decisions" section above as *(builder's call)* notes.
- Modify: `AGENTS.md`, if the layout list needs `js/engine/routes.js`.

- [ ] **Step 1: Make the doc edits**

- [ ] **Step 2: Run the suite one last time**

Run: `npm test`
Expected: all pass.

- [ ] **Step 3: Commit**

`git commit -m "Docs: routed moves"`
