# Saves and Allocation Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** The attack card resolves saves and damage by core rules 05.03 and 05.04: allocation groups in a declared order, all save dice resolved lowest first against the current group, damage applied to the models those dice reach.

**Architecture:** A new pure engine module `js/engine/allocation.js` builds the groups, the Auto order and the order check, and resolves the save dice, damage dice and ignore-wounds dice into per-model hits. `attackSteps` uses it when the attack carries groups. The card draws the groups and resolved dice on the Save step, sets the order through the standard model picker, and applies the hits straight from the Damage step through the `attack` action.

**Tech Stack:** Plain ES modules, `node:test`, the existing engine and HUD.

**Spec:** `docs/superpowers/specs/2026-12-01-save-allocation-design.md`

## Global Constraints

- The engine (`js/engine/*.js`) stays pure: no DOM, no network. It runs unchanged in the browser and the MCP server.
- No content names in the public repo. Tests use neutral names (`test/names.test.js` holds the banned list).
- New engine exports go in `js/engine.js` and `test/fixtures/engine-exports.json` (sorted the way `Object.keys(E).sort()` sorts them).
- Rules text in code comments and docs is paraphrased, with every number kept.
- Commit subjects describe the change for the player, in one sentence.
- A target without the data for groups (no datasheet profile with Sv for every member) keeps today's flow: one save target and the casualty picker.

## Review Focus

1. **A target whose datasheet is missing or has no Sv:** the card falls back to today's flow without errors (test in Task 5).
2. **More failed saves than living models:** the rest of the dice are unallocated, nothing throws, and Apply destroys the unit (test in Task 2).
3. **Dice Damage with a group change midway:** the resolver asks for more damage dice only when it runs out, and unused dice are not counted as damage (test in Task 2).
4. **Dice changed after damage was rolled** (a re-roll, a tapped die, a changed order): the resolution recomputes from the same dice queues and the card shows the new result (test in Task 3).
5. **Precision on a character group that is already destroyed:** the normal order applies (test in Task 2).

---

### Task 1: Groups, Auto order and the order check

**Files:**
- Create: `js/engine/allocation.js`
- Modify: `js/engine.js`, `test/fixtures/engine-exports.json`
- Test: `test/allocation.test.js` (new)

**Interfaces:**
- Produces:
  - `allocationGroups(members: Unit[], sheetOf: (u) => Sheet|null) -> Group[] | null`. `Group = { id: string, label: string, character: boolean, W: number, Sv: number|null, invuln: number|null, models: [{ unit, mid, wounds, max }], wounded: boolean }`. Returns null when any living model's profile lacks Sv.
  - `autoOrder(groups: Group[]) -> string[]` (group ids).
  - `orderProblem(groups: Group[], order: string[]) -> string|null` (the first broken constraint, in words).
  - `canAppend(groups: Group[], chosen: string[], id: string) -> boolean`.

- [ ] **Step 1: Write the failing tests** in `test/allocation.test.js`.
  - `"each character model is a group of its own; other models group by W, Sv and InSv, across the attached units"`: a bodyguard unit with 3 models (W1 Sv3+) plus 2 models of another profile (W2 Sv2+ InSv4+), and an attached CHARACTER unit with 1 model. Expect 3 groups: two non-character groups and one character group, with `models.length` of [3, 2, 1].
  - `"slain models are left out, and a group with a model below its wounds is wounded"`.
  - `"a target without Sv on a profile has no groups"`: returns null.
  - `"Auto puts a wounded non-character group first, then the others from best save, then characters, wounded first"`: assert the exact id order.
  - `"the order check names the first broken constraint"`: a character before a non-character group returns a string containing "character"; an unwounded non-character group before a wounded one returns a string; a legal order returns null.
  - `"the picker may append only a group that keeps the order legal"`: `canAppend(groups, [], charId) === false`, `canAppend(groups, [], woundedId) === true`.

- [ ] **Step 2: Run** `node --test test/allocation.test.js`. Expected: FAIL (module not found).

- [ ] **Step 3: Implement** the four functions in `js/engine/allocation.js`. Get each model's profile with `modelProfile(sheetOf(u), m)` from `./datasheets.js` and its maximum with `maxWounds`. A unit is a character when its sheet's `keywords` include `CHARACTER` (case-insensitive). Group ids: `"c:" + unit + ":" + mid` for a character, `"g:" + W + "|" + Sv + "|" + (invuln ?? "-")` otherwise. Label: the distinct unit names in the group, joined with " + ". The best save for the Auto sort is `min(Sv, invuln)`, with ties kept in member order. `canAppend` is true when `orderProblem` finds nothing for `chosen + id + autoOrder(the rest)`. Export all four from `js/engine.js` and add them to the exports fixture.

- [ ] **Step 4: Run** `node --test test/allocation.test.js test/engine-surface.test.js`. Expected: PASS.

- [ ] **Step 5: Commit** with "The engine splits a target unit into allocation groups and checks an allocation order by the core rules".

### Task 2: Resolving the saves into hits

**Files:**
- Modify: `js/engine/allocation.js`, `js/engine.js`, `test/fixtures/engine-exports.json`
- Test: `test/allocation.test.js`

**Interfaces:**
- Consumes: `Group`, `autoOrder` (Task 1); `modifyCharacteristic`, `rollExpr`/`diceFixed` from `./attack.js`.
- Produces: `resolveSaves(r) -> Resolution`.
  - `r = { groups, order, precision: id|null, saves: number[], pen: number, saveMod: number, set: number|null, adj: number, damage: string, dChanges: [{op, v}], dev: number, damageDice: number[], ignoreOn: number|null, ignoreDice: number[] }`.
  - `Resolution = { rows: [{ index, die, group, unit, mid, need, invuln, saved, damage, ignored, lost }], mortal: [{ group, unit, mid, damage, ignored, lost }], hits: [{ unit, mid, damage }], slain: [{ unit, mid }], unsaved: number, pending: { damage: number, ignore: number } | null, usedDamage: number, usedIgnore: number }`.
  - A row with `group: null` is a die left over once every model is destroyed.

- [ ] **Step 1: Write the failing tests.**
  - `"dice resolve lowest first against the current group, which moves on when its last model is destroyed"`: the worked example from 05.04. Group E has 2 models (W1, Sv2+, InSv4+), group D has 5 models (W1, Sv3+, InSv5+), and group F is a character. Use AP -1 (`pen: 1`), D1, and saves [1, 1, 3, 4, 6]. Expect: both 1s go to E and fail, destroying it; the 3 goes to D and fails (3 - 1 = 2 < 3); the 4 goes to D and is saved (4 - 1 = 3 reaches 3+); the 6 is saved. `hits.length === 3` and `slain.length === 3`.
  - `"an unmodified roll that reaches the invulnerable save is saved whatever the AP"`: with Sv3+, InSv4+ and `pen: 3`, a 4 is saved.
  - `"a 1 always fails"`.
  - `"a typed save target applies to every group"`: `set: 6`.
  - `"each failed save's damage goes to one model; the excess is lost"`: D3 fixed against W2 models gives `lost: 2`, and the next failure goes to the next model.
  - `"mortal wounds go to the current group after the saves, at most one model each"`.
  - `"dice Damage asks for more dice only when it runs out"`: D6 damage with `damageDice: [2]` and 2 failures returns `pending.damage >= 1`, `usedDamage === 1` and one hit.
  - `"ignore-wounds dice are used one per point of damage"`: with `ignoreOn: 5` and `ignoreDice: [5, 1]`, a 2-damage hit loses 1.
  - `"dice beyond the last living model are left over"`: 5 failed saves against 2 models leave 3 rows with `group: null`.
  - `"precision makes a living character's group current; a destroyed one leaves the normal order"`.

- [ ] **Step 2: Run** `node --test test/allocation.test.js`. Expected: FAIL (`resolveSaves` is not a function).

- [ ] **Step 3: Implement `resolveSaves`.** Work on a copy of the groups' model wounds. Sort dice indexes by value, ascending and stable. The current group is the precision group while it has a living model, else the first group in `order` with one. Within a group, a wounded model takes a failed save first, else the first living model.

  The armour need is `Sv + pen - saveMod + adj`; Sv 7 or null means no armour save. `set`, when given, replaces the armour need for every group. A die is saved when it is not 1 and it reaches the armour need, or the group's `invuln`.

  The damage per failure is `diceFixed(damage)` when fixed, else the next `damageDice` value. It is then changed with `modifyCharacteristic(v, dChanges, { min: 1 })`. Ignore-wounds dice are consumed one per point when `ignoreOn` is set; each die at or above `ignoreOn` removes a point. When a queue runs out, stop and set `pending`:
  - for damage, the failures still to come against the current group if it stayed current, plus the remaining mortal wounds, and at least 1;
  - for ignore-wounds, the points of the allocation that ran out.

  Each mortal wound comes after all dice are resolved, with the weapon's damage and no save. Each is one allocation to one model.

- [ ] **Step 4: Run** `node --test test/allocation.test.js`. Expected: PASS.

- [ ] **Step 5: Commit** with "The engine resolves save rolls lowest first against the current allocation group and works out which models take the damage".

### Task 3: The attack steps use the groups

**Files:**
- Modify: `js/engine/steps.js`
- Test: `test/attack-steps.test.js`

**Interfaces:**
- Consumes: `resolveSaves`, `Group` (Tasks 1-2).
- Produces: `attackSteps(a)` also accepts `a.alloc = { groups, order, precision }` and `a.dice.ignoreDice: number[]`. When `a.alloc` and `a.weapon` are both given:
  - `save.groups`: `[{ ...group, need, invuln }]` in order.
  - `save.resolution`: a `Resolution`.
  - `save.rows`: the miss and hit rows taken from the resolution.
  - `save.need`: the first group's need, for the line.
  - `save.decided.n = resolution.unsaved`.
  - `damage.hits`, `damage.pending`, `damage.perWound` (each hit's damage), `damage.dealt` (the sum of `lost`) and `damage.ignored`.
  - Without `a.alloc`, every field keeps its current meaning.

- [ ] **Step 1: Write the failing tests.**
  - `"with groups, the save step resolves each die against its group and the damage step lists the hits"`: use the 05.04 example from Task 2, run through `attackSteps` with `over: { saveRolls: 5 }` and `dice.save`.
  - `"changing a save die after the damage was rolled recomputes the hits from the same damage dice"`: two calls that differ in one save die give different `damage.hits`, and both consume `dice.damage` from the start.
  - `"without groups the save step is unchanged"`: the existing single-target case still gives the same `save.need` and `decided`.

- [ ] **Step 2: Run** `node --test test/attack-steps.test.js`. Expected: the new tests FAIL.

- [ ] **Step 3: Implement.** In the save section of `attackSteps`, when `a.alloc?.groups?.length && w`, call `resolveSaves` with:
  - `saves`: the kept save dice;
  - `pen`: the modified AP already computed there;
  - `saveMod: Number(eff.save) || 0`;
  - `set: set.save ?? null`, `adj: adj.save ?? 0`;
  - `damage: w.D`, `dChanges: chars.D`, `dev: wound.decided.n`;
  - `damageDice`: the `dice.damage` totals;
  - `ignoreOn: a.ignoreOn`, `ignoreDice: dice.ignoreDice || []`.

  Fill the fields in the Interfaces block from its result. Keep the dropped-dice and short-count handling from `keep()`.

- [ ] **Step 4: Run** `npm test`. Expected: all pass.

- [ ] **Step 5: Commit** with "Attack steps resolve saves per allocation group when the target's groups are known".

### Task 4: The attack action applies exact hits

**Files:**
- Modify: `js/engine/actions.js` (the `attack` case)
- Test: `test/engine.test.js`

**Interfaces:**
- Produces: the `attack` action accepts `hits: [{ unit, mid, damage }]`. Each is applied in order to exactly that model, with the excess lost and a slain model skipped. `chunks` and `order` still work when `hits` is absent. The log entry gets `allocation: hits`.

- [ ] **Step 1: Write the failing test** `"an attack with exact hits damages exactly those models, in order"`. Use a bodyguard and an attached character: hits on the character model and on bodyguard model 2 land there, ignoring the bodyguard-first rule (the order was already decided). The result's `slainModels` lists the destroyed ones.
- [ ] **Step 2: Run** `node --test test/engine.test.js`. Expected: FAIL.
- [ ] **Step 3: Implement** the `hits` branch. Use `applyWounds(state, v, 1, { damage, defer: true, model: index })` for each hit. Skip a hit whose unit or model can't be found, or whose model is slain.
- [ ] **Step 4: Run** `npm test`. Expected: all pass.
- [ ] **Step 5: Commit** with "An attack can be applied as exact hits on named models".

### Task 5: The Save step shows the groups and the order picker

**Files:**
- Modify: `js/hud.js`: `attackInput`, `stepParts` (the save key), `targetLine`, and `pickBar`/`togglePick` (a new `picking.order` mode).

**Interfaces:**
- Consumes: `allocationGroups`, `autoOrder`, `canAppend`, `orderProblem` (Task 1); `save.groups`, `save.resolution` (Task 3).
- Produces: `A.alloc = { order: string[], auto: boolean, precision: id|null }`, set when the card opens. `attackInput` passes `alloc: { groups, order, precision }` with the groups rebuilt each draw from `membersOf(target)` and `sheetFor`. When there are no groups, `alloc` is left out.

- [ ] **Step 1: Write the failing test** in `test/attack-steps.test.js`, the source-check style already used there: `hud.js` passes `alloc:` in `attackInput` and has the picker mode `picking.order`. Also add an engine test, `"a target unit without a datasheet gives no groups, so the card keeps one save target"`, which pins the fallback through `allocationGroups(members, () => null) === null`.
- [ ] **Step 2: Run** `node --test test/attack-steps.test.js`. Expected: FAIL.
- [ ] **Step 3: Implement the Save step.**
  - **Group list:** one row per group in order: the number, the label, the living model count, W, its need ("Sv 3+ → 4+ · InSv 5+", or "InSv 5+ (ignores AP)" when the invulnerable save is better) and the wounds lost.
  - **Order buttons:** "Auto ✓" while the order is Auto, else "Auto". "Change order" closes the card and opens the picker in `picking.order` mode.
  - **The picker:** the head reads "Tap models in the order their groups take attacks". Tapping a model appends its group, and a model whose group can't be appended is disabled (`canAppend`). An Auto button restores `autoOrder`. "◂ Attack" fills any groups not yet tapped from Auto, stores the order and reopens the card.
  - **The dice:** after the roll, they appear sorted low to high, each tagged with its group's number and ✓ or ✗. Dice with no group left read "no models left".
  - **Precision:** when the weapon has it (`A.setup.rules.precision`), each character group's row gets a "Precision" switch. Turning one on sets `A.alloc.precision` to that group and turns off any other.
- [ ] **Step 4: Run** `npm test`. Expected: all pass. Then check it in the browser, on the scratch site with `battlefieldHud` exposing the attack functions, using a two-group target. Expected:
  - the groups list in Auto order;
  - "Change order" lets you pick the order legally;
  - the dice show their groups.
- [ ] **Step 5: Commit** with "The Save step lists the target's allocation groups in order, with an Auto order and the model picker to change it, and shows which group each save die reached".

### Task 6: The Damage step applies the result directly

**Files:**
- Modify: `js/hud.js`: `attackCalc`, `attackRoll` (damage and ignore dice when groups are used), `damageParts`, `attackLog`, and a new `applyHits(A)` replacing `allocateAttack` when groups are used.
- Modify: `MCP.md`: the attack sequence section.

**Interfaces:**
- Consumes: `damage.hits`, `damage.pending` (Task 3); the `hits` action (Task 4).
- Produces: none.

- [ ] **Step 1: Write the failing test** (source check): `hud.js` calls `act({ type: "attack"` with `hits:` in `applyHits`.
- [ ] **Step 2: Run** it. Expected: FAIL.
- [ ] **Step 3: Implement.**
  - **The rows:** one per hit, "Group 2 · <unit> <model label> takes 2 → slain", followed by the mortal-wound rows.
  - **The dice buttons:** while `pending.damage`, the button reads "Roll N damage" and appends N `rollExpr(A.damage)` totals to `A.dmg`. While `pending.ignore`, "Roll N ignore-wounds" appends to `A.ignoreDice`.
  - **The main button:** "Apply: N damage, M slain ▸", disabled while anything is pending. It runs `applyHits(A)`: one `act({ type: "attack", unit, hits, entry })`, the commit text, and the cinema finale as `applyAllocation` does today.
  - **The log:** the entry gains `allocation` (the resolution's rows: die, group label, saved, unit, mid, damage).
  - **No groups:** the existing `allocateAttack` path stays.
  - **Docs:** update `MCP.md` to describe the per-group resolution.
- [ ] **Step 4: Run** `npm test`. Expected: all pass. Browser check: with a two-group target and D1, Apply removes exactly the models shown. With a D3 weapon, "Roll N damage" appears and asks again after a group change.
- [ ] **Step 5: Commit** with "The Damage step shows which model takes each failed save and applies exactly that, with no second picker".
