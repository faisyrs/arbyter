# Moving Follows the Phase Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Units drag only when the phase allows it; "Move…" starts any other move; swiping the turn button changes phase; going back is a correction visit that rewinds nothing and returns straight to where it came from.

**Architecture:** Three engine pieces, all pure and shared with the MCP server:
- `canDragUnit` decides whether a unit may be dragged.
- A `move_start` action begins a typed move with its own allowance.
- Correction visits are state on `turn.visit`. They are entered and left through the existing `phase` action, and they log nudges as correction moves.

On the board, the inline page asks `window.canDrag` before starting a drag. The HUD adds the "Move…" picker, the swipe, wheel and key handling on the turn button, and a bar that shows the visit.

**Tech Stack:** Vanilla ES modules, node:test, canvas 2D. No new dependencies.

**Spec:** `docs/superpowers/specs/2026-12-03-moves-phases-targeting-design.md`, Part 2.

## Global Constraints

- Game logic lives in the engine (`js/engine/*`, exported through `js/engine.js`). Engine modules use no DOM or network. New exports go into `test/fixtures/engine-exports.json` (sorted, one-space indent).
- Engine behaviour is tested in `test/engine.test.js`; app wiring is tested by source assertions through `test/app-source.js`.
- If `npm run build:mcp` changes `dist/battlefield-mcp.js`, commit the new bundle. `MCP.md` stays accurate.
- No content names in the repo (`test/names.test.js`).
- Going back is never undo: nothing is rewound, nothing asks for confirmation.
- Returning from a visit runs no start-of-phase steps: no coherency prompt, no objectives page, no CP, nothing expires, no rule prompts.
- A hold on any unit still opens the unit menu, in every phase.
- `npm test` passes before every commit. Commit subjects describe the change for the player.

## Review Focus

1. **A visit that starts while the game is over.** Going back clears `turn.over`, so the turn button shows the phase. This is the same defect as the turn-sheet bug just fixed. Covered by a Task 3 test.
2. **Going back again during a visit.** `visit.from` keeps the original phase, and the saved origins are the ones from before the first step back. Covered by a Task 3 test.
3. **Advancing during a visit.** `phase` with `to: "next"` (the Next button, the MCP, a swipe right) returns to `visit.from`. It doesn't step through the phases in between, gain CP or expire effects. Covered by a Task 3 test.
4. **A move started from "Move…" ends at the phase change.** `extraMove` and the typed mode clear when the phase changes, so the unit can't be dragged in the next gated phase. Covered by a Task 2 test.
5. **A saved game from before this change** (no `visit`, no `extraMove`, no `visitSpent`) loads and plays. Covered by a Task 3 test that applies a `phase` return to a state without `visit` and expects nothing to change.

---

### Task 1: The engine says which units may be dragged

**Files:**
- Modify: `js/engine/state.js` (new export), `js/engine.js`, `test/fixtures/engine-exports.json`
- Test: `test/engine.test.js`

**Interfaces:**
- Produces: `canDragUnit(state, unit) -> boolean`, in this order:
  1. The battle hasn't started (`!state.turn?.started`): true.
  2. `unit.extraMove` (set by `move_start`, Task 2): true.
  3. Otherwise by `state.turn.phase`:
     - `movement`: `unit.side === turn.active`;
     - `charge`: `hasEffect(unit, "Charged")`;
     - `fight`: true;
     - `command` and `shooting`: false.

- [ ] **Step 1: Write the failing test** `"canDragUnit: drags follow the phase"`. Use `game([inf(1,"p1",10,10), inf(2,"p2",30,30)])`, then:
  - not started: both true;
  - `turn = {round:1, active:"p1", first:"p1", phase:"movement", started:true}`: unit 1 true, unit 2 false;
  - shooting and command: both false;
  - charge: false until unit 1 gets `E.addEffect(s, u1, {label:"Charged", expires:"end_of_turn"})`, then unit 1 true and unit 2 false;
  - fight: both true;
  - shooting with `u2.extraMove = true`: unit 2 true.
- [ ] **Step 2:** Run `node --test --test-name-pattern=canDragUnit test/engine.test.js`. Expected: FAIL (`E.canDragUnit is not a function`).
- [ ] **Step 3:** Implement and export it.
- [ ] **Step 4:** Run `npm test`. Expected: all pass.
- [ ] **Step 5: Commit** "The engine says which units can be dragged in each phase".

### Task 2: "Move…" starts a typed move with its own allowance

**Files:**
- Modify: `js/engine/actions.js` (`move_start` in `ACTION_TYPES` and its case), `js/engine/state.js` (`advancePhase` and `setPhase` clear `extraMove`), `js/engine/log.js` (`MOVE_VERB`)
- Test: `test/engine.test.js`

**Interfaces:**
- Produces: the action `{ type: "move_start", unit, mode, allowance? }`.
  - `mode` is one of `MOVE_MODES = ["move","advance","fall_back","charge","pile_in","consolidate","surge","reactive","other"]`, exported from `js/engine/state.js`. Anything else fails with `"mode must be one of …"`.
  - For each member of the unit's attached group (`mates(u)`): `resetOrigin(v, mode)`, `v.extraMove = true`, and `v.bonus = (allowance ?? v.move) - v.move`.
  - The unit must be deployed; otherwise it fails with `"unit is off-board"`.
  - Applied: `{ op: "move_start", unit: name, mode, allowance: E.allowance(u) }`.
- `advancePhase` and `setPhase` delete `u.extraMove` wherever they already reset origins.
- `MOVE_VERB` gains: `advance: "advances"`, `fall_back: "falls back"`, `surge: "surges"`, `reactive: "makes a reactive move"`, `other: "moves"`.

- [ ] **Step 1: Write the failing tests.**
  - `"move_start: a reactive move in another phase, measured from where the unit stands"`. Shooting phase, started; apply `{type:"move_start", unit:1, mode:"reactive", allowance:3}`. Assert:
    - `canDragUnit` is true for unit 1 and false for unit 2;
    - `E.allowance(u1) === 3`;
    - after moving unit 1 by 2″ and calling `E.recordMoves(s)`, the last log entry's `mode` is `"reactive"`, and `E.entryText` of it contains `"makes a reactive move"`.
  - `"move_start: a bad mode fails, and the extra move ends with the phase"`:
    - `mode:"fly"` throws, matching `/mode must be one of/`;
    - after `E.apply(s, {type:"phase", to:"next"})`, `extraMove` is gone and `canDragUnit` follows the new phase.
- [ ] **Step 2:** Run `node --test --test-name-pattern=move_start test/engine.test.js`. Expected: FAIL (unknown action type).
- [ ] **Step 3:** Implement it, following the `pile_in` case's pattern. Validation goes in `validateAction`, if that is where the other types are checked.
- [ ] **Step 4:** Run `npm test`. Expected: all pass.
- [ ] **Step 5: Commit** "Any unit can start a move of a chosen type, in any phase, with its own allowance".

### Task 3: Correction visits in the engine

**Files:**
- Modify: `js/engine/state.js` (new exports `visitPhase`, `returnFromVisit`; `advancePhase` returns during a visit), `js/engine/actions.js` (the `phase` case), `js/engine/log.js` (`recordMoves`, `entryText`), `js/engine/agent.js` (`buildReadme`), `MCP.md` (game state model: `turn.visit`; the `phase` action's `visit` and `return`), `test/fixtures/engine-exports.json`
- Test: `test/engine.test.js`

**Interfaces:**
- Produces:
  - `visitPhase(state, { round, active, phase }) -> state.turn`:
    1. Run `recordMoves`.
    2. If there's no `turn.visit` yet, set `turn.visit = { from: {round, active, phase}, saved: { [unitId]: { origin, moveMode, bonus } } }` for every deployed unit. Clone the origins with `structuredClone`.
    3. Delete `turn.over`, and set round, active and phase as `setPhase` does.
    4. For every deployed unit, reset its origin with the move mode of its latest log entry in the visited phase (`kind:"move"`, same unit, round, side and phase, without `correction`), and set `u.visitSpent` to that entry's `distance` (0 if there is none). Restore `u.bonus`:
       - Movement: the die of that turn's `advance` entry for the unit, if any;
       - Charge: the roll of its `charge` entry minus `move`;
       - Fight: `PILE_IN - move`;
       - otherwise 0.
    5. Log `{ kind: "visit", to: {...turn} }`.
  - `returnFromVisit(state) -> state.turn`:
    1. Without a visit, return the turn unchanged.
    2. Run `recordMoves`, set the turn to `visit.from`, and restore each saved unit's `origin`, `moveMode` and `bonus`.
    3. Delete `visitSpent` from every unit, and delete `turn.visit`.
    4. Log `{ kind: "visit_end", to: {...turn} }`.
    5. Don't call `expireEffects`, change CP or call `phasePrompts`.
  - `advancePhase(state)` calls `returnFromVisit` when `turn.visit` is set, and returns `{ from, to, turnEnded: false, roundEnded: false, gameOver: false, expired: [], prompts: [], returned: true }`.
  - The `phase` action:
    - `{ type:"phase", visit:true, round, active, to }` calls `visitPhase`;
    - `{ type:"phase", return:true }` calls `returnFromVisit`;
    - `to:"next"` goes through `advancePhase`, as now.
  - `recordMoves` during a visit uses separate entries marked `correction: true`, matched by unit, mode and turn. It never edits the original entry. The distance is from the origin set when the visit began.
  - `entryText` of a correction: `"<name> adjusted <distance>″ (correction)"`.
  - `buildReadme`, during a visit, adds: `"Correction visit: the player went back to <Phase> to adjust the board; it returns to <Round/side/Phase of visit.from> next. Moves logged as corrections are adjustments, not new moves."`

- [ ] **Step 1: Write the failing tests.**
  - `"visit: going back rewinds nothing and keeps the phase's move distance"`:
    - Movement for p1, started. Move unit 1 by 5.8″ (straight down: change `u.y`), then advance to shooting and to charge.
    - Apply `{type:"phase", visit:true, round:1, active:"p1", to:"movement"}`. Assert: the phase is `"movement"`; `turn.visit.from.phase === "charge"`; `u1.visitSpent` is close to 5.8; unit 1's position is unchanged.
    - Nudge 0.2″ and apply `{type:"phase", to:"next"}`. Assert:
      - the phase is `"charge"` again, `turn.visit` is undefined and CP is unchanged;
      - the log has an entry `{kind:"move", correction:true}` for unit 1 with a distance close to 0.2, and its `entryText` matches `/adjusted 0\.2″ \(correction\)/`;
      - the original move entry's distance is still close to 5.8.
  - `"visit: going back twice keeps where it came from; a finished game reopens"`:
    - From the fight phase with `turn.over = true`, visit shooting, then visit movement.
    - Assert `visit.from.phase === "fight"` and `turn.over` is undefined.
    - Return. Assert the phase is fight and `u.origin` deep-equals the origin saved before the first visit.
  - `"return without a visit changes nothing"`: a deep copy of the state before equals the state after `{type:"phase", return:true}`, ignoring the log.
  - `"readme names a correction visit"`: `E.buildReadme({state:s, side:"p2"}).join("\n")` matches `/Correction visit: .*Movement/` during a visit, and doesn't match it afterwards.
- [ ] **Step 2:** Run `node --test --test-name-pattern="visit|readme names" test/engine.test.js`. Expected: FAIL.
- [ ] **Step 3:** Implement it, export `visitPhase` and `returnFromVisit`, and add them to the fixture. Update `MCP.md`.
- [ ] **Step 4:** Run `npm test`. Expected: all pass. Commit `dist/battlefield-mcp.js` if it changed.
- [ ] **Step 5: Commit** "Going back a phase is a correction visit: nothing is rewound, nudges are logged as corrections, and the game returns straight to where it was".

### Task 4: The board drags by phase, and "Move…" lives in the unit menu

**Files:**
- Modify: `index.html`
  - In the canvas `pointerdown` handler, where it does `const u=selectNearest(p);if(!u){drag={type:'pan',…};return}`: when `u && window.canDrag?.(u)===false`, set `selected=u.id`, start a pan instead of a move, and keep the 550 ms hold timer, which opens `showContext(u)` if the pointer moved 8 px or less.
  - In the readouts, `u.move+u.bonus-u.spent` becomes `u.move+u.bonus-u.spent-(u.visitSpent||0)`, in all three places, including the drag clamp.
  - Add `<button data-act="move" hidden>Move…</button>` to `#unitContext .contextButtons`. Show it from `showContext` when `window.canShoot?.()` is true (the battle has started).
- Modify: `js/hud.js`
  - `window.canDrag = (u) => E.canDragUnit(gs(), u)`.
  - A "Move…" handler opens a small sheet with:
    - a `<select>` of `E.MOVE_MODES`, labelled Normal, Advance, Fall Back, Charge, Pile In, Consolidate, Surge, Reactive, Other;
    - a number field for the inches, defaulting to the unit's Move (3 for Pile In and Consolidate);
    - a Start button: `snap(); act({type:"move_start", unit:u.id, mode, allowance}); commit("save", u.name + ": " + label + " move")`.
- Test: `test/weapons-tab.test.js` (source assertions)

- [ ] **Step 1: Write the failing source assertions** `"drags follow the phase; Move… starts any other move"`:
  - `index.html` matches `/window\.canDrag\?\.\(u\)===false/`, `/data-act="move"/` and `/u\.visitSpent\|\|0/`;
  - the hud matches `/window\.canDrag = \(u\) => E\.canDragUnit\(gs\(\), u\)/` and `/type: "move_start"/`.
- [ ] **Step 2:** Run `node --test test/weapons-tab.test.js`. Expected: FAIL.
- [ ] **Step 3:** Implement it.
- [ ] **Step 4:** Run `npm test`. Expected: all pass.
- [ ] **Step 5: Check it in Mike's signed-in test game** on the main preview (Claude in Chrome), after pushing to main. Check each of these:
  - in Shooting, a drag on a unit pans and the unit stays put;
  - a hold opens the menu, with "Move…";
  - "Move…" (Reactive, 3″) lets the unit be dragged, and the readout shows 3″;
  - in Movement, only the active side's units drag.
- [ ] **Step 6: Commit** "Units drag only when the phase lets them; Move… in the unit menu starts any other move".

### Task 5: Swipe the turn button; the bar shows a correction visit

**Files:**
- Modify: `js/hud.js`
  - **`prevPhase`:** no `confirm`. It applies `{type:"phase", visit:true, round, active, to}` to `prevPosition(t)` and commits `"Back to <pos> (correction)"`.
  - **`nextPhase`** during a visit: apply `{type:"phase", to:"next"}`. The engine returns. Commit `"Returned to <pos>"`, and skip the coherency prompt, the objectives page and `phaseRules`.
  - **Turn button (`turnBtn`) gestures:**
    - a horizontal swipe of at least 40 px, more across than up or down, calls `nextPhase` (right) or `prevPhase` (left);
    - a tap still opens the log;
    - `wheel` over the button: `deltaY > 0` → next, `< 0` → back, at most once every 400 ms; call `preventDefault`;
    - keys `]` (next) and `[` (back), when no input, select or textarea has focus and no dialog is open.
  - **Phase bar during a visit:** the next button reads `"Return to " + PHASE_LABEL[visit.from.phase] + " ▸"`, and a tag before the nav reads `"Correcting " + PHASE_LABEL[t.phase]`.
  - **Turn button text during a visit:** gains `" (correcting)"`.
- Test: `test/weapons-tab.test.js` (source assertions)

- [ ] **Step 1: Write the failing source assertions** `"swipe, wheel and keys change phase; going back is a visit"`. The hud:
  - matches `/visit: true/`, `/"Correcting " \+/`, `/"Return to " \+/`, `/turnBtn\.addEventListener\("wheel"/` and `/e\.key === "\]"/`;
  - doesn't match `/confirm\("Go back to/`.
- [ ] **Step 2:** Run `node --test test/weapons-tab.test.js`. Expected: FAIL.
- [ ] **Step 3:** Implement it.
- [ ] **Step 4:** Run `npm test`. Expected: all pass.
- [ ] **Step 5: Check it in Mike's test game** on the main preview:
  - **Swipe and wheel:** a swipe or wheel on the turn button changes phase.
  - **Visit and nudge:** going back from Charge to Movement shows "Correcting Movement · Return to Charge ▸". A unit's readout shows its remaining allowance. Nudge it.
  - **Return:** return lands in Charge with no objectives page or prompts. The log shows "adjusted … (correction)".
- [ ] **Step 6: Commit** "Swipe or scroll the turn button to change phase; going back is a correction visit with a Return button".

### Task 6: Rotate while dragging (wheel, or a second finger)

**Files:**
- Modify: `index.html`
  - **`rotateDuringDrag(deg)`** (new, beside `applyRotation`): rotates the dragged thing about where it is now.
    - In model mode, the model's `angle` turns by `deg`.
    - Otherwise the unit, and every unit in `drag.group`, turns about the centre of all their models. Each unit uses `applyRotation(v, {x, y, angle, cx, cy}, v.angle + deg)`. If any unit would go over its allowance, all of them are put back, and it returns false.
    - Afterwards the drag is rebased: `drag.from`, the group's `x`/`y` and `drag.modelStart` take the new positions, `drag.pointerStart` becomes `drag.lastP` (the primary pointer's last board point), and `drag.rotated = true`.
  - **Wheel:** when `drag?.type==='move'`, the canvas `wheel` handler calls `rotateDuringDrag((e.shiftKey?1:15)*Math.sign(e.deltaY))` instead of zooming.
  - **Second finger:** in `pointerdown`, when a second pointer lands during a `move` drag, the drag doesn't end and no pinch starts. Instead it sets `drag.twist = {id, angle}`, where `angle` is the angle of the line between the two fingers.
    - `pointermove` from either finger while `drag.twist` is set turns the unit by the change in that angle. No translation happens.
    - Lifting the second finger clears `twist` and rebases `pointerStart`, so the drag carries on.
    - Lifting the first finger ends the drag as usual.
  - **Primary pointer:** `drag.pid` records it. Only that pointer translates the unit.
  - **Logging:** a drag that only rotated still logs a move (`drag.rotated`).
- Test: `test/weapons-tab.test.js` (source assertions)

- [ ] **Step 1: Write the failing source assertions** `"wheel and a second finger rotate during a drag"`. `index.html` matches:
  - `/function rotateDuringDrag\(/`;
  - `/e\.shiftKey\?1:15/`;
  - `/drag\.twist=/`;
  - `/drag\.rotated/`.
- [ ] **Step 2:** Run `node --test test/weapons-tab.test.js`. Expected: FAIL.
- [ ] **Step 3:** Implement it.
- [ ] **Step 4:** Run `npm test`. Expected: all pass.
- [ ] **Step 5: Headless check (Playwright).** Turning the wheel during a mouse drag turns the unit and doesn't zoom. With no drag, the wheel still zooms. A touch drag plus a second finger twisted 30° turns the unit about 30°. The drag then carries on.
- [ ] **Step 6: Commit** "Turn a unit while dragging it: scroll the wheel (Shift for 1°) or twist with a second finger".
