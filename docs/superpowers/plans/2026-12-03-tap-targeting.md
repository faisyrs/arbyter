# Tap Targeting and Engagement Highlight Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Pick shooting targets with single taps instead of a double-tap, and highlight the enemy units within 2″ of the selected unit, live while it is dragged.

**Architecture:** The engine gains `engagedUnits(state, unit)`, which returns the enemy units within engagement range. A new pure module `js/ui/targeting.js` decides what each tap means (`tapTarget`), so the tap rules can be tested without a DOM. `js/hud.js` swaps its double-tap and hold-to-multi-pick flow for that reducer, and draws the highlight.

**Tech Stack:** Vanilla ES modules, node:test, canvas 2D. No new dependencies.

**Spec:** `docs/superpowers/specs/2026-12-03-moves-phases-targeting-design.md`, Part 1.

## Global Constraints

- Game logic lives in the engine (`js/engine/*`, exported through `js/engine.js`). Engine modules use no DOM or network (`test/engine-surface.test.js`).
- A new engine export is added to `test/fixtures/engine-exports.json`.
- Engagement range is `ENGAGEMENT_RANGE` (2″), measured edge to edge, as `meleeReach` already does.
- No content names in the public repo (`test/names.test.js`). Test units use generic names (`U1`).
- A hold on any unit still opens the unit menu. A tap on empty board pans and keeps the targets.
- The Fight attack dialog doesn't change.
- `npm test` passes before every commit.
- Commit subjects describe the change for the player, in a sentence.

## Review Focus

1. **Attached units (leader with bodyguard).** A tap on any member of an enemy group targets the whole group (`repOf`). A tap on a member of the attacker's own group is a tap on the attacker, not a switch to a friendly unit. Covered by Task 2 (reducer: same-group tap) and Task 1 (an engaged leader counts for its group).
2. **A target destroyed or removed while chosen.** It drops out of the list, and the bar never shows "?". Covered in Task 3 (source test for `liveTargets`).
3. **The phase changes while targets are chosen.** The attacker and the targets clear, as `syncShootPhase` does today. Covered in Task 3.
4. **Units off the table** (reserves, embarked, destroyed). They are never highlighted and never engaged. Covered in Task 1.
5. **Tapping the attacker again.** Nothing changes: it neither clears the targets nor shoots. Covered in Task 2.

---

### Task 1: The engine finds the enemy units within engagement range

**Files:**
- Modify: `js/engine/board.js` (new export)
- Modify: `js/engine.js` (export it)
- Modify: `test/fixtures/engine-exports.json`
- Test: `test/engine.test.js`

**Interfaces:**
- Consumes: `attachedGroup(state, u)` (`js/engine/datasheets.js`), `meleeReach(a, b).engaged` (`js/engine/geometry.js`), `isOnTable(u)`.
- Produces: `engagedUnits(state, unit) -> string[]`. These are the ids of every on-table enemy unit (each member of an attached enemy group listed separately) that has any model within `ENGAGEMENT_RANGE` of any model of any on-table member of `unit`'s attached group. They are ordered as in `state.units`. A unit that isn't on the table gets `[]`.

- [ ] **Step 1: Write the failing test** `"engagedUnits: enemy units within 2 inches of any model of the unit or its attached group"` in `test/engine.test.js`. Use the file's `inf` and `game` helpers (32 mm bases, about 1.26″ across). Lay out:
  - unit 1 (p1) at (10, 10);
  - enemy 2 (p2) with a base edge 1.9″ from unit 1's nearest base edge;
  - enemy 3 (p2) at a 2.1″ edge gap;
  - friendly 4 (p1) at a 1″ gap;
  - enemy 5 (p2) at a 1″ gap with `locationState: "reserves"`.

  Assert `E.engagedUnits(s, s.units[0])` deep-equals `["2"]` (ids as the helper gives them; compare with `String`).

  Then attach a leader 6 (p1, the same way the attached-unit tests in `test/attached.test.js` do) placed 1″ from enemy 3. Assert `engagedUnits` for unit 1 now includes `"3"`, and the result for unit 6 is the same.

  Finally, set unit 1's `locationState` to `"reserves"` and assert `[]`.
- [ ] **Step 2: Run it to make sure it fails.**
  Run: `node --test --test-name-pattern=engagedUnits test/engine.test.js`
  Expected: FAIL with `E.engagedUnits is not a function`.
- [ ] **Step 3: Implement `engagedUnits(state, unit)` in `js/engine/board.js`.** Export it from `js/engine.js` (the board.js line) and add `"engagedUnits"` to `test/fixtures/engine-exports.json` in sorted order. Use `meleeReach(m, v).engaged` for each member `m` and enemy `v`.
- [ ] **Step 4: Run the tests.**
  Run: `npm test`
  Expected: all pass.
- [ ] **Step 5: Commit.**
  ```bash
  git add js/engine/board.js js/engine.js test/fixtures/engine-exports.json test/engine.test.js
  git commit -m "The engine lists the enemy units within engagement range of a unit and its attached leaders"
  ```

### Task 2: What a tap means while choosing targets

**Files:**
- Create: `js/ui/targeting.js`
- Test: `test/targeting.test.js`

**Interfaces:**
- Produces: `tapTarget(sel, tap) -> { sel, action }`, a pure function with no imports.
  - `sel` is `{ attacker: string | null, targets: string[] }`. Ids are already group representatives: the caller maps a hit through `repOf`.
  - `tap` is `{ id: string, friendly: boolean, eligible: boolean }`.
    - `friendly`: on the attacker's side. With no attacker, the caller passes "on the active side".
    - `eligible`: the attacker can target it. It's ignored for friendly taps.
  - `action` is one of `"attacker" | "add" | "remove" | "shoot" | "refuse" | "inspect" | "none"`.
  - The returned `sel` is a new object (the input is never mutated). On `"shoot"`, `"refuse"`, `"inspect"` and `"none"` it is equal in value to the input.

The rules, in order:

| sel.attacker | tap | result |
|---|---|---|
| null | friendly | attacker = id, targets [] → `"attacker"` |
| null | enemy | unchanged → `"inspect"` |
| set | id = attacker | unchanged → `"none"` |
| set | friendly | attacker = id, targets [] → `"attacker"` |
| set | enemy, not eligible | unchanged → `"refuse"` |
| set | enemy = last target | unchanged → `"shoot"` |
| set | enemy, earlier target | removed → `"remove"` |
| set | enemy, new | appended → `"add"` |

- [ ] **Step 1: Write the failing tests** in `test/targeting.test.js`. Import `{ tapTarget }` from `../js/ui/targeting.js`. Name each test after a row of the table and assert both `action` and `sel`. Include:
  - The spec's sequence, as one test, `"A then B, B again shoots, A removes, friendly restarts"`:
    - from `{attacker:"1", targets:[]}`: tap 2 → `add` `["2"]`;
    - tap 3 → `add` `["2","3"]`;
    - tap 3 → `shoot` `["2","3"]`;
    - tap 2 → `remove` `["3"]`;
    - tap friendly 4 → `attacker` `{attacker:"4", targets:[]}`.
  - `"one target: tapping it again shoots"`: from `["2"]`, tap 2 → `shoot`, and targets stay `["2"]`.
  - `"tapping the attacker changes nothing"`: action `none`.
  - `"an ineligible enemy is refused and not added"`.
  - `"no attacker: an enemy tap only inspects"`.
  - `"the input is not mutated"`: freeze the input with `Object.freeze` (and freeze its targets array) and call every action.
- [ ] **Step 2: Run them to make sure they fail.**
  Run: `node --test test/targeting.test.js`
  Expected: FAIL (module not found).
- [ ] **Step 3: Implement `tapTarget` in `js/ui/targeting.js`,** with a header comment saying what the module decides.
- [ ] **Step 4: Run the tests.**
  Run: `npm test`
  Expected: all pass.
- [ ] **Step 5: Commit.**
  ```bash
  git add js/ui/targeting.js test/targeting.test.js
  git commit -m "Tap rules for choosing shooting targets: add, remove, shoot on a second tap, switch attacker"
  ```

### Task 3: The board uses single taps for shooting

**Files:**
- Modify: `js/hud.js`: the shooting flow (`targeting`, `enterTargeting`, `finishTargeting`, `targetBar`, the capture `pointerdown`/`pointerup` handlers, the Escape handler, and `drawTargeting`).
- Modify: `index.html`: add a `Shoot…` button to `#unitContext .contextButtons` (`data-act="shoot"`, hidden until the battle starts). Handle it in hud.js with its own listener.
- Modify: `test/weapons-tab.test.js` and `test/attack-steps.test.js`. Replace the assertions about the double-tap (`enterTargeting(hit)`, `if (!reopenWeapons(repOf(hit))) enterTargeting(hit)`) with assertions on the new flow.
- Test: `test/weapons-tab.test.js` (source assertions through `appSource()`)

**Interfaces:**
- Consumes: `tapTarget` (Task 2); `reopenWeapons(u)` (`js/card/weapons.js`, returns null if the unit hasn't fired this phase); the existing `eligibleTargets(u)`, `visTo(u, v)`, `repOf`, `openWeapons`.
- Produces (the card module and tests rely on these names):
  - `enterTargeting(u)` still exists and makes `u` the attacker with no targets.
  - `finishTargeting(true)` still shoots: it sets `shooter` and opens the card.
  - `targeting` keeps `{ id, eligible, picks }`. The `multi` flag and the hold-to-pick timer go away.

Behaviour, from the spec:
- **Shooting phase:** a tap on a unit, with nothing being targeted, goes through `tapTarget`.
  - `friendly` = the unit's side is the active side when there's no attacker, otherwise the attacker's side.
  - `eligible` = `targeting.eligible.has(id)`.
  - `"attacker"` calls `enterTargeting`.
  - `"add"` and `"remove"` update `targeting.picks` and redraw.
  - `"shoot"` calls `finishTargeting(true)`.
  - `"inspect"` selects the unit, as a plain tap does today.
- **Refusal:** shows a toast giving the reason, worked out with `visTo(attacker, target)`:
  - `"<target> isn't visible to <attacker>"` when `!visible`;
  - otherwise `"<target> is out of range of <attacker>'s weapons"`.
- **A unit that has already fired this phase,** tapped as an attacker: show its previous targets (`shooter.targets`, kept per unit for the phase). A tap on one of them calls `reopenWeapons` instead of shoot or remove.
- **Outside the Shooting phase,** taps don't target. `Shoot…` in the hold menu calls `enterTargeting(u)` in any phase once the battle has started (for Overwatch and abilities). Taps then go through `tapTarget` until the attacker shoots, Escape is pressed, or the phase changes.
- **Hold:** a hold (550 ms) on any unit opens the unit menu, as now. The tap isn't applied.
- **Taps vs pans:** a pointer that moves more than 8 px is a pan, not a tap. Empty-board taps pan and keep the targets.
- **The target bar** reads `🎯 <attacker> → <targets>` (or "tap a target"). It has buttons `Shoot (k)` (primary, only when k > 0) and `✕` (clears the attacker and targets), plus the snap-shot warnings.
- **Escape** clears the attacker and targets.
- **Dropped targets:** targets that are no longer on the table drop out (`liveTargets`) before the bar is drawn and before shooting.
- **Phase change:** `syncShootPhase` clears everything on a phase change, as now.

- [ ] **Step 1: Write the failing source assertions** in `test/weapons-tab.test.js`, as `test("shooting uses single taps through tapTarget", ...)`:
  - `src` matches `/from "\.\/ui\/targeting\.js"/` and `/tapTarget\(/`;
  - `src` doesn't match `/lastTap/`, `/targeting\.multi/`;
  - `src` matches `/isn't visible to/` and `/out of range of/`;
  - `src` matches `/function liveTargets\(/`;
  - `index.html` matches `/data-act="shoot"/`.

  Update the two old double-tap assertions so they assert `enterTargeting(` is still called from the card (`enterTargeting\(W\.attacker\)` stays).
- [ ] **Step 2: Run them to make sure they fail.**
  Run: `node --test test/weapons-tab.test.js test/attack-steps.test.js`
  Expected: FAIL on the new assertions.
- [ ] **Step 3: Rewrite the shooting flow in `js/hud.js` and add the `Shoot…` button,** as described above.
- [ ] **Step 4: Run the tests.**
  Run: `npm test`
  Expected: all pass.
- [ ] **Step 5: Check it in a browser.** Serve the worktree (`python3 -m http.server` from its root) and load a saved local game in the Shooting phase. Check each of these on a touch-emulated viewport (DevTools device mode) and with a mouse:
  - the spec's tap sequence;
  - one target, tapped twice, opens the card;
  - an out-of-sight enemy gives its toast and isn't added;
  - a hold opens the menu;
  - a pan keeps the targets;
  - Escape clears them;
  - `Shoot…` from the hold menu works in the Movement phase.
- [ ] **Step 6: Commit.**
  ```bash
  git add js/hud.js index.html test/weapons-tab.test.js test/attack-steps.test.js
  git commit -m "In the Shooting phase, tap your unit then tap targets; tap the last target again to shoot (no double-tap)"
  ```

### Task 4: Enemies within 2″ of the selected unit are highlighted

**Files:**
- Modify: `js/hud.js`: a new `drawEngaged()` called from the same render hook as `drawTargeting()` (the `try { drawTargeting(); }` call), before it.
- Test: `test/weapons-tab.test.js` (source assertion), or a new `test/engaged.test.js` using `appSource()`

**Interfaces:**
- Consumes: `E.engagedUnits(state, unit)` (Task 1); `selected`, `units`, `gs()`, `E.modelPolygons`, `pathRings`.

Behaviour:
- **When it shows:** with a unit selected and on the table, in any phase (deployment included), each unit returned by `E.engagedUnits(gs(), selUnit())` gets an orange ring (`#ff9f40`, 3 px, dashed `[6, 4]`) around each of its models.
- **Always current:** it is recalculated on every render, so it follows a drag, including a charge move, as the models move. This holds in model mode too, because the whole unit is used.
- **No cost when unused:** with nothing selected, it draws nothing and calls nothing.

- [ ] **Step 1: Write the failing source assertion** `"the selected unit's engaged enemies are ringed on every render"`:
  - `src` matches `/function drawEngaged\(/` and `/E\.engagedUnits\(/`;
  - `src` matches `/drawEngaged\(\)[\s\S]{0,200}drawTargeting\(\)/`.
- [ ] **Step 2: Run it to make sure it fails.**
  Run: `node --test test/engaged.test.js` (or the file you chose)
  Expected: FAIL.
- [ ] **Step 3: Implement `drawEngaged()` in `js/hud.js`.**
- [ ] **Step 4: Run the tests.**
  Run: `npm test`
  Expected: all pass.
- [ ] **Step 5: Check it in a browser.**
  - Select a unit 1.5″ from an enemy: the enemy is ringed.
  - Drag the unit away until the gap passes 2″: the ring goes during the drag.
  - Drag it back in: the ring returns.
  - Repeat with a declared charge in the Charge phase, and in model mode.
- [ ] **Step 6: Commit.**
  ```bash
  git add js/hud.js test/engaged.test.js
  git commit -m "Enemy units within 2 inches of the selected unit are ringed, updating live while it moves"
  ```
