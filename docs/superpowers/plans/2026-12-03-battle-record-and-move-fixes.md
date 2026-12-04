# Battle Record and Move Fixes Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Every game keeps one complete, compact battle record from which a later renderer can animate the whole
battle (every model's path, every attack and its casualties), saved history stores only what changed, and the
deferred small issues from routed moves are fixed.

**Architecture:** The game log becomes the battle record: uncapped, kept once in the game row, with move entries
that carry every model's full path keyed by model id. Saved revisions stop copying the game twice: `prior_state`
is a full copy only at each phase change (a keyframe); every other save stores just the units, settings and log
entries it changed. One engine function rebuilds any revision from its keyframe, and every reader uses it. The engine files are layered first, so the rest builds on them; the small fixes are grouped by area.

**Tech Stack:** Vanilla JS engine shared by browser and Deno MCP server; Supabase Postgres (plpgsql, RLS);
`node --test` via `npm test`.

**Spec:** None written separately. The requirements are Mike's words in the session of 2026-12-03 and the review
ledger of the routed-moves plan (`docs/superpowers/plans/2026-12-03-routed-moves.md`, deferred minors). Quoted
where they bind:
- "I would like to save the move information because I want to eventually create a renderer that will animate an
  entire battle from beginning to end over the course of a minute or two. I'd like to see all the units moving
  simultaneously and then shooting and the results happening etc"
- History: "store changes only": drop the duplicate before-copy and stop storing the log inside every snapshot;
  undo after a save keeps working.
- Address every deferred minor except slow drags (150-600 ms on 20-model units) and walls thinner than 0.25".

## Global Constraints

- The engine (`js/engine/*.js`) stays pure: no DOM, no network; it runs unchanged in browser and Deno.
- Coordinates are inches from the board's top-left; angles in degrees; numbers in the record are rounded to 2
  decimals (`round2`), as today.
- Existing games are test games (Mike, 2026-12-03): no conversion or cleanup of old data. Readers use an old
  history row as it is where that costs nothing (a row with `log` inside `next_state`); anything that would need
  real work to support old data is skipped, and a game that breaks is deleted (Mike runs the DELETE).
- Every DB change is a new file under `supabase/migrations/`. Applying a migration changes production: ask Mike
  first. Any DELETE or DROP is run by Mike in the SQL editor, never through the connector.
- The MCP bundle (`dist/battlefield-mcp.js`) is rebuilt and committed whenever the engine or `server.ts` changes;
  the MCP release (pin + deploy) happens only when Mike says so.
- Commit subjects describe the change for the player, in a sentence. No content names in the public repo.
- Undo after a save, branching from a revision, the in-app replay, proposal rebase, and the AI's
  `get_events_since` all keep working on new history rows.

## Review Focus

1. Undo several saves back: the restored state's log is the log as it was at that save, not today's log cut
   short (in-place edits to a move entry after that save must not leak back).
2. A move entry updated in place over several saves (the same phase's move extended): the record holds its final
   form, and the per-revision log changes replay to the same final log.
3. A model slain mid-phase after it moved, then revived, then two more slain: the move entry's paths stay attached
   to the right models (by id), and the dead model's path is kept (it moved, then died).
4. A very long game (1,000+ log entries): loading, saving and the AI's turn brief stay fast; nothing sends the
   whole log to the AI unasked.
5. An undo that removes log entries (back before an attack): the record loses those entries, and redo puts them
   back.

---

### Task 1: Engine files import in one direction

Mike: "Clean code is easier to maintain and less likely to be used improperly." Today 8 pairs of engine files
import each other (state with geometry, datasheets, log, routes and rules; rules with attack, log and datasheets;
datasheets with geometry). Behaviour does not change.

**Files:** `js/engine/*.js` (move functions between files), `js/engine.js` (re-exports unchanged), new
`test/engine-layers.test.js`.

**Interfaces:** the engine's public exports (`test/fixtures/engine-exports.json`) stay exactly the same.

- [ ] **Step 1: Failing test** — read every `js/engine/*.js`, build the graph of `from "./x.js"` imports, and
  assert it has no cycle; the message names each cycle found.
- [ ] **Step 2: Watch it fail** (lists today's cycles).
- [ ] **Step 3: Refactor** into layers, each importing only from layers below it:
  1. `vocabulary`, `terrain`, `corrections` (no engine imports)
  2. `geometry` (shapes and distances; takes what it needs as arguments, no game state)
  3. `datasheets`
  4. `state` (the game state model, origins, effects, `logEntry`)
  5. `rules`, `attack`, `allocation`, `steps`
  6. `routes`
  7. `log` (the move record, saves), `board`, `firing`, `scoring`, `agent`
  8. `actions`
  Move each function to the lowest layer whose imports it needs; where a lower file calls up (state calling
  routes or log), the caller moves up or takes the function as an argument.
- [ ] **Step 4: Pass** — the layer test and the whole suite; the exports fixture is unchanged.
- [ ] **Step 5: Commit** — "Engine files depend on each other in one direction only, with a test that keeps it so".
- Run this task first (Mike): every later task then builds on the layered files. Later tasks name
  functions by name; where one moved, find it by name.

### Task 2: The battle record in the engine

Make `state.log` the complete record of the battle.

**Files:**
- Modify: `js/engine/state.js` (`logEntry` cap; visit restore near line 319)
- Modify: `js/engine/log.js` (`recordMoves`; event line for `move`)
- Modify: `js/engine/rules.js` (`removeModels`, `reviveModel`)
- Modify: `MCP.md` (game state model: the move entry)
- Test: `test/engine.test.js`, `test/routes.test.js`

**Interfaces:**
- Produces: move entries of shape
  `{kind:"move", unit, name, mode, moveKind, routed?, correction?, from, to, distance, paths:[{mid, pts:[[x,y,angle],...]}]}`.
  `pts` runs from the model's start to its end, at least 2 points; a straight move has 2. `angle` is the model's
  heading at that point (the unit heading for unit routes; the model's own for a lone model move). Replaces
  `fromModels` and `routes`.
- Old move entries (`fromModels`/`routes`) are not converted; code that reads paths skips an entry without them.

- [ ] **Step 1: Write the failing tests**

```js
test("the log keeps every entry: no cap", () => {
  const s = gameAt("movement"); for (let i = 0; i < 450; i++) E.logEntry(s, { kind: "dice", dice: [3] });
  assert.equal(s.log.length, 450);
});
test("a move entry carries every model's path by model id, straight or routed", () => {
  // squad of 3 dragged straight 4": three paths of 2 points, mids 1..3, ends at the models' centres
  // same squad routed round a wall: paths equal u.routes, keyed by mid
});
test("a model slain after moving keeps its path; a revive then two kills keeps paths on the right models", () => {
  // move 5 models, kill mid 2, revive mid 2, kill mids 4 and 5: paths still has mids 1..5, each unchanged
});
test("a correction line names its move type and route", () => {
  // "X adjusted 3.2″ (advance, route, correction)"
});
```

- [ ] **Step 2: Run them and watch them fail** — `npm test` → the four tests fail.
- [ ] **Step 3: Implement**
  - `logEntry`: remove the 300-entry cap.
  - `recordMoves`: write `paths` for every model (live and slain), matched by `mid`; while the phase's entry is
    updated in place, a model's path keeps its start and takes its current route (or its current centre and
    heading as the second point). Remove `fromModels`/`routes` from new entries.
  - `removeModels`/`reviveModel`: stop splicing entry arrays; paths are keyed by mid (fixes ledger F2).
  - Visit restore (state.js ~319) reads `paths`.
  - Event line: corrections carry the move type when it isn't a plain move, and "route" when routed (T4c).
- [ ] **Step 4: Run the tests and watch them pass** — `npm test` → all pass.
- [ ] **Step 5: Commit** — "The game log keeps the whole battle: every move records each model's full path, a
  slain or revived model keeps its own, and the log is no longer cut at 300 entries"

### Task 3: Saved history stores only what changed

Mike: store changes, keep snapshots in the app so undo/redo is fast, and never need an inverse for every
operation or a replay from the start. Design: a keyframe at a game's first save, then field-level changes, rebuilt
by one engine function.

**Files:**
- Create: `supabase/migrations/20261204_tabletop_history_changes.sql`
- Create: `js/engine/history.js` (exported through `js/engine.js`)
- Modify: `js/engine/log.js` (`recordChange`), `js/hud.js` (undo/redo `savedStep`, proposal rebase, end of
  deployment, replay loader, branch), `index.html` (saves, loads, approvals)
- Modify: `supabase/functions/battlefield-mcp/server.ts` (`get_events_since`, `commit_move`)
- Modify: `MCP.md`, `AGENTS.md` (history model, one paragraph each)
- Test: `test/history.test.js` (engine), `test/mcp.harness.test.js` (stubbed PostgREST)

**Interfaces:**
- A save's change, `E.stateChange(prior, next)`: a nested patch, field by field. An object patch is
  `{s, d, p}` (keys set whole, keys deleted, keys patched); a list patch `{k, s, d, p}` matches items by `k`
  (units by id, log by seq, models by mid). Log entries are stored whole; other lists, and lists whose order
  changed, are set whole. A moved unit stores only its new positions. null when the patch can't rebuild `next`
  exactly (the save becomes a keyframe).
- `E.applyChange(state, change)` gives the next state exactly (deep-equal).
- `E.recordChange(prior, next)`: the change a save sends, carrying in `e` the events `E.describeChanges` gives,
  which the AI's event feed reports.
- `tabletop_events` gains `change`, `keyframe`, `turn`, `log_seq` and `setup`. A keyframe row stores the full
  state in `next_state`; other rows store only `change`. A save is a keyframe only when there is no exact base:
  a game's first save (which also keeps `prior_state`, revision 0) and any save sent without a change.
- `tabletop_commit(p_game, p_expected_revision, p_state, p_action, p_change jsonb default null)` and
  `tabletop_resolve_proposal(..., p_change)`: the caller sends the full state for the game row and the change.
  The app and `commit_move` both send one.
- `E.stateAt(rows)`: the state at the last row, from the nearest keyframe and the changes after it.
- `tabletop_branch` takes the state the app rebuilt (`p_state`) instead of reading history itself.
- `E.historyCache`: the app holds the open game's history in memory (keyframe plus change rows, and the last few
  rebuilt states); a reach back before the game was opened fetches the missing rows once.
- `get_events_since` reads each revision's log entries from its change (`E.changeEntries`) and its events from
  the change's `e`; it reads no keyframe.
- Old history rows (full `prior_state`/`next_state`, no `change`) read as keyframes; nothing is converted.

- [x] **Step 1: Failing tests** (`test/history.test.js`, harness: entries and events from changes, parity with
  whole rows, chat approvals stored as changes).
- [x] **Step 2: Watch them fail.**
- [x] **Step 3: Engine** `history.js` (`stateChange`, `applyChange`, `stateAt`, `rebuildStates`, `historyCache`,
  `changeEntries`, `historyPoint`) and `log.js` (`recordChange`).
- [x] **Step 4: Migration** (columns, `tabletop_commit`, `tabletop_resolve_proposal`, `tabletop_branch`).
- [x] **Step 5: Readers and the in-memory history** (hud.js, index.html, server.ts).
- [x] **Step 6: Pass**; `npm test` green; commit.
- [ ] **Step 7: Apply the migration** (the owner authorised the controller to apply, push and deploy).

### Task 4: Rule tagging reads movement rules correctly

**Files:** Modify `js/engine/rules.js` (`tagRule`, `liftsFromText`, `LIFT_CHECKS`, `NEGATED`),
`js/engine/routes.js` (`moveLifts`, `startedEngaged`, `moveCost`, `routesOf`), `js/hud.js` (`updateReadout`
reminder boxes), `server.ts`/`MCP.md` where `reminders` are listed. Test: `test/routes.test.js`.

**Interfaces:** `moveLifts(...).reminders` becomes `[{rule, checks:[...], when}]`, one per rule.

- [ ] **Step 1: Failing tests** (each through `E.tagRule` / `moveLifts`):
  - T3b: `{name:"Advance Guard", summary:"This unit can move through enemy models."}` → `pass_models` with no
    move type.
  - T3c: "When this unit makes a charge move, this applies. It can move through models." → `pass_models:charge`.
  - T3g: "is unable to move through", "never moves through", "does not move through" → no lift.
  - T3f: "can end a Normal move within engagement range" → `end_engaged:move`.
  - T3d: one conditional "move through terrain as if it were not there" → one reminder with checks
    `["cross_dense","cross_solid"]`.
  - T3e: a legacy origin without an angle gives the same start heading in `routesOf`, `startedEngaged` and
    `moveCost`.
- [ ] **Step 2: Watch them fail.** **Step 3: Implement** — name joined as its own sentence (`". "`), here and in
  `moveLifts`; types carried from an earlier sentence of the same text when the lifting sentence has none; the
  wider negation list; the `end_engaged` pattern; reminders grouped by rule (the readout shows one box per rule,
  labelled with its lifts joined); one `originAngle(u)` helper. **Step 4: Pass.** **Step 5: Commit** — "Movement
  rules are read more carefully: ..." (name the fixes for the player).

### Task 5: The move action and its warnings

**Files:** Modify `js/engine/actions.js` (`relocate`, `modelCorners`, warnings), `js/engine/routes.js`
(`legIssues` dense label, `moveCheck` text), `js/hud.js` (`issueLines`), `MCP.md` (route paragraph rewrapped
to the file's width; empty list wording). Test: `test/actions.test.js`, `test/routes.test.js`.

- [ ] **Step 1: Failing tests:**
  - T4b: `move` with `route: []` tidies exactly like a move with no `route`.
  - T6l: one leg crossing two dense walls gives two AI warning lines (or one line saying "2 dense walls").
  - T6j: issue lines name the models: "passes through Squad A (model 3, leg 2)"; models 1-3 on leg 2 read
    "models 1–3, leg 2".
  - T6k: a piece with id 2 and the third id-less piece get different `against` labels.
  - T4a: `relocate` computes the move cost once (spy on `moveCost` call count via the exported function).
  - Map markers (Mike): every leg issue carries `at: [x, y]`, the point where the model first touches the thing it
    runs into (at the first sweep step that touches, the point of that wall, solid, enemy base or board edge
    nearest the model's base); a leg into two walls has two. With the Movement paths layer on, `drawRouteRings` draws a small red warning mark at each `at` (shape:
    a filled red circle with a white "!" about 0.35" across, drawn over the models). Test: a leg into a wall whose
    face is at x=30 has `at[0]` within 0.25" of 30, and `at[1]` on the leg's line.
- [ ] **Steps 2-4:** fail, implement, pass. **Step 5: Commit** — "The AI's move warnings name each wall and
  model, ..."

### Task 6: Board fixes

**Files:** Modify `index.html` (pointerdown pan long-press; pointerup for rotate drags; pointercancel),
`js/hud.js` (Backspace handler; menu Back to start; `primeMoveRules`; `checkKey`; `tidyRoute`; readout CSS and
position; `routeView` drag-time cost label; card warning label; `recordGesture`). Test:
`test/weapons-tab.test.js` (evaluate handlers with stubs, as the existing `resetOrigin` test does).

- [ ] **Step 1: Failing tests** for each:
  - T5a: a touch long-press on a model opens the menu with that model's index.
  - T5b/T5c/T5d: Backspace during replay does nothing and doesn't swallow the key; Backspace or the menu's Back to
    start on a unit the player can't drag does nothing; Model mode with no hover does nothing; with hover resets
    that model; Unit mode resets the selected unit.
  - T6b/T6c (Mike: fix the startup order, don't patch around it): move rules load as part of loading a game.
    `loadGame` awaits the rules library; until it is in, the board shows "Loading rules…" and accepts no
    moves; a failed load shows the error with a Retry button and the board stays read-only. `liftsFor` never
    answers without rules. Tests: a move attempted before rules load is refused with the loading notice; a
    failed load shows Retry and a retry that succeeds unlocks the board.
  - T6d: the check is redone when an enemy model moves within its unit, a piece of terrain is edited, or a rule's
    lifts change.
  - T6e: a rotate drag and a cancelled drag both end the route at the model's present pose.
  - T6f: Tidy route first extends the route to where the models are.
  - T6a: while dragging, the cost reads "about N″" (exact once released and tidied). Ruling: tidying during the
    drag would slow drags further, which Mike excluded from this plan.
  - T6g/T6h: the readout sits above the offline banner when both show; its buttons are at least 32px high (44px
    on touch screens).
  - T6i: a unit that hasn't moved but stands somewhere it can't shows "stands on ..." rather than a move problem.
  - F1: a board drag's journal action carries `route` / `model_routes` like an MCP move.
- [ ] **Steps 2-4:** fail, implement, pass. **Step 5: Commit** (one per coherent group is fine).

### Task 7: Test gaps

**Files:** `test/routes.test.js`.

- [ ] **Step 1: Add** (these pin current behaviour; any that fail are bugs to fix in `routes.js`):
  - T1b: the vehicle dense and solid legs with `new Set(["cross_dense"])` / `new Set(["cross_solid"])` → `[]`.
  - T1c: a keyword-less unit and an INFANTRY unit cross a solid (INFANTRY is in `CROSS_SOLID`) → `[]`; a VEHICLE
    without lifts → a `cross_solid` issue.
  - T1d: one leg through two enemy units → two `pass_models` issues, against each.
  - T2c: `tidyPath` drops points under 0.25" apart; `extendRoutes` replaces an end point within 0.25".
  - T2d: a vehicle drags, turns 90°, drags again: route points carry each heading, tidy keeps the turn a wall
    needs, and a turn that swings through a wall is flagged.
- [ ] **Step 2: Run** `npm test` → all pass (or fix and note). **Step 3: Commit.**

### Task 8: No code for data saved by older versions

Mike: "Any code that rewrites old entries is just accumulated noise in the code. I don't care about the old games.
They can be deleted." Every saved game is deleted (Mike runs the DELETE in
`supabase/migrations/20261204_tabletop_history_drop_old.sql`), so code that exists only to read, convert or repair
data written by an earlier version of the app goes.

**Files:** `js/engine/*.js` (`upgradeState` and the `upgrade*` helpers, legacy branches in `recordMoves`/`joinPath`
for entries without `paths`, history readers' old-row branches), `js/hud.js`, `index.html`, `server.ts`, `MCP.md`,
tests that exercise removed paths.

- [ ] **Step 1: List** every legacy path (grep for legacy, old, older, upgrade, saved before, pre-, fallback for a
  missing field written by every current save) with what writes the shape it handles; keep any branch a current save
  can still produce, and normalisation of input that arrives from outside a save (an imported army list, an AI
  proposal) — those are not old data.
- [ ] **Step 2: Remove** the rest, with the tests that only covered them. History readers assume every row has the
  new columns (`keyframe`, `change`, `turn`, `log_seq`, `setup`).
- [ ] **Step 3:** `npm test` green; commit — "Code that read games saved by earlier versions is gone".

### Rulings in this plan (no change made)

- T2a: a correction visit's nudge doesn't recompute the stored cost on return; the live readout recomputes it, and a
  translated route has the same length.
- T2b: tidy keeps an illegal drawn leg as drawn; the move costs what was drawn and the check flags it.
- T2e: an empty drag keeps the old end as a corner; it is where the model stood, and tidy removes it when unneeded.
- T1e and T3a: already fixed.
- Not in scope: slow drags; walls thinner than 0.25".

### Final step

Whole-branch review, then fast-forward main and push. Ask Mike before applying the migration and before the MCP
release. Old games are not converted; one that breaks is deleted by Mike.
