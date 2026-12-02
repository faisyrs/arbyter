# Attack Card Tabs Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** One attack card that starts on a Weapons tab (drag weapons onto targets), then decluttered Hit and Wound tabs that show only the datasheet start number, the modifiers with "+ others", the d6 dice and the next button, with datasheet corrections by long press.

**Architecture:** Pure engine helpers (datasheet corrections, weapon labels and fire queries, generic modifiers, unrolled dice) in `js/engine/`, each tested; the card in `js/hud.js` is rebuilt on them. The Save and Damage tabs, allocation, the log and the AI stay as they are. "Update database" goes through a new guarded database function.

**Tech Stack:** Plain ES modules, `node:test`, Supabase (Postgres function + RLS), the existing HUD.

**Spec:** `docs/superpowers/specs/2026-12-01-attack-card-tabs-design.md`

## Global Constraints

- The engine (`js/engine/*.js`) stays pure: no DOM, no network.
- No content names in the public repo (`test/names.test.js`); tests use neutral names.
- New card code goes in `js/card/` modules (Task 0), not in `js/hud.js`.
- New engine exports go in `js/engine.js` and `test/fixtures/engine-exports.json` (sorted as `Object.keys(E).sort()`).
- Nothing on the card is typed over; no − / + buttons on the Hit and Wound tabs.
- "+1 BS" makes BS one better (4+ → 3+); "+1 to hit" adds one to the roll; "+1 S" one stronger; "+1 T" one tougher.
- Hit-roll and wound-roll modifiers count at most ±1 in total; BS changes are not capped; targets stay 2+ to 6+.
- The Save and Damage tabs keep today's controls.
- Commit subjects describe the change for the player in one sentence.
- Releasing: merge to main, `npm test`, push main and `main:release`; when the bundle changes, pin and deploy the MCP function (`index.ts` only, verify_jwt on) and commit the pin.

## Review Focus

1. **Mixed loadouts** (one model with two of a weapon, another with one): one label per weapon per model, the header shows the total ("Mortar ×3"), and the attack count is right (Task 5 test).
2. **A label dropped on a target its model can't reach**: refused with the reason (out of range, not visible, not engaged) (Task 5 test).
3. **A datasheet correction on a sheet used by several units, then undone**: every unit sees it, and undoing restores the original (Task 1 test).
4. **Dragging the same die back twice, or under snap shooting**: the second time and under snap shooting it is refused (Task 9 test).
5. **A target destroyed before all its weapons have fired**: its unfired weapons go back to "No target" (Task 6 test on the engine helper).

---

### Task 0: Move the attack card out of hud.js

**Files:**
- Create:
  - `js/ui/dom.js`: the DOM helpers the card uses (`el`, `btn`, `toast`, `sheet`, `$`).
  - `js/ui/bridge.js`: a getter or forwarder for each inline-script global and each hud state the card needs (`units`, `render`, `act`, `commit`, `snap`, `gs`, `sheetFor`, `membersOf`, `unitById`, `strats`, `rules` and the others found while moving). No module reads a global directly.
  - `js/card/card.js`: `newAttack`, `openAttackCard`, `attackCalc`, `attackInput`, `attackRoll`, `attackLog`, `applyHits`, `applyAllocation`, `allocateAttack` and the card's styles.
  - `js/card/pickers.js`: the picker bar's attack modes (alloc, order and model picking) and their board drawing.
  - `js/card/popups.js`: `openRule` and the rule links.
- Modify:
  - `js/hud.js`: imports what it still calls from these.
  - `package.json` `test`: syntax-check every `js/**/*.js` the page loads, not only `hud.js`.
  - The source-check tests that read `hud.js`: read the file that now holds the code (a helper `appSource()` that concatenates the page's modules is fine).

**Interfaces:**
- Produces: the module layout later tasks add to. The Weapons tab goes in `js/card/weapons.js`, the dice area in `js/card/dice.js` and the definition popups in `js/card/popups.js`.

- [ ] **Step 1: Move the code** with no behaviour change: same names, same output, same styles.
- [ ] **Step 2: Run** `npm test`. Expected: every test passes, with source checks pointed at the new files.
- [ ] **Step 3: Browser check** on the scratch site: open a shooting card and run hit, wound, save and damage through to Apply, including groups and Choose models. There are no console errors.
- [ ] **Step 4: Commit** with "The attack card's code lives in its own modules; nothing changes for the player".

### Task 1: Datasheet corrections in the engine

**Files:**
- Create: `js/engine/corrections.js`
- Modify: `js/engine/actions.js` (new `datasheet_fix` action), `js/engine.js`, `test/fixtures/engine-exports.json`
- Test: `test/datasheet-fixes.test.js` (new)

**Interfaces:**
- Produces:
  - `correctSheets(sheets: Sheet[], fixes: Fix[]) -> Sheet[]`. `Fix = { sheet: string (slug), part: "profiles"|"ranged"|"melee", name: string, key: string, value: string }`. It returns new sheet objects for the corrected ones and the same objects for the rest.
  - The app-only action `{ type: "datasheet_fix", sheet, part, name, key, value }` upserts into `state.datasheetFixes` by (sheet, part, name, key). `value: null` removes the fix. It logs `{ kind: "datasheet_fix", ... , was }`.

- [ ] **Step 1: Write the failing tests.**
  - `"a correction changes that value on that sheet only"`: S "5" → "6" on ranged "Gun" of sheet "a"; sheet "b" is untouched.
  - `"every unit using the sheet sees it"`: two units with `datasheet: "a"`. After `E.useDatasheets(E.correctSheets(...))`, `E.modelView` and `E.equippedProfiles` give the corrected S for both.
  - `"undoing a correction restores the datasheet value"`: apply the action with `value: null` after a fix.
  - `"the datasheet_fix action records, replaces and logs a correction"`.
  - `"the AI cannot propose a datasheet fix"`: `datasheet_fix` is not in `E.AGENT_ACTIONS`.
- [ ] **Step 2: Run** `node --test test/datasheet-fixes.test.js`. Expected: FAIL.
- [ ] **Step 3: Implement** `correctSheets`, and the action with an entry in `ACTION_TYPES`. Export both. Add the export to the fixture.
- [ ] **Step 4: Run** `npm test`. Expected: PASS.
- [ ] **Step 5: Commit** with "A game can correct a datasheet value: every unit using that datasheet sees the corrected value, and undoing it restores the original".

### Task 2: Corrections reach the app and the AI

**Files:**
- Modify: `js/hud.js` (`loadSheets`, and a new `applyCorrections()` called after a game loads or changes), `supabase/functions/battlefield-mcp/server.ts` (where datasheets are loaded and handed to `E.useDatasheets`, and `datasheetFor`)
- Test: `test/mcp.harness.test.js`

**Interfaces:**
- Consumes: `correctSheets`, `state.datasheetFixes` (Task 1).
- Produces: the hud keeps the database rows in `sheetsRaw` and `sheets = E.correctSheets(sheetsRaw, gs().datasheetFixes || [])`, recomputed when the fixes change. The server does the same per game.

- [ ] **Step 1: Write the failing harness test** `"a game's datasheet correction is what the AI sees"`. With `datasheetFixes` in the harness game's state correcting a weapon's range or S, `get_datasheet` shows the corrected value.
- [ ] **Step 2: Run** `node --test test/mcp.harness.test.js`. Expected: FAIL.
- [ ] **Step 3: Implement** the server and hud wiring. Add a source-check test in `test/attack-steps.test.js` that `hud.js` applies `E.correctSheets(sheetsRaw`.
- [ ] **Step 4: Run** `npm test`. Expected: PASS.
- [ ] **Step 5: Commit** with "Datasheet corrections reach every view of the game and the AI".

### Task 3: "Update database" for the content's editor

**Files:**
- Create: `supabase/migrations/20261202_datasheet_corrections.sql`
- Modify: `MCP.md` (data section, one paragraph)

**Interfaces:**
- Produces:
  - Table `content_editors(user_id uuid primary key references auth.users)`, with RLS on and no policies (read only through the functions).
  - `public.is_content_editor() returns boolean`: security definer, true when `auth.uid()` is in the table.
  - `public.datasheet_correct(p_slug text, p_part text, p_name text, p_key text, p_value text) returns jsonb`: security definer. It raises unless the caller is an editor, then sets `<part>[i].<key> = p_value` on the 11th-edition row with that slug and the entry named `p_name`, and returns the updated entry.
  - Grant execute on both to `authenticated`.

- [ ] **Step 1: Write the migration.**
- [ ] **Step 2: Apply it** with the Supabase connector (production; authorized for this work).
- [ ] **Step 3: Add the owner's user id** to `content_editors`, looked up from `auth.users` by the owner's sign-in email inside the project.
- [ ] **Step 4: Verify** with SQL: `datasheet_correct` raises when called as the anon role. `is_content_editor()` returns false without a session.
- [ ] **Step 5: Commit** with "The content's editor can write a datasheet correction to the shared datasheets".

### Task 4: The "Correct datasheet" dialog

**Files:**
- Modify: `js/hud.js` (new `openCorrection(sheet, part, name, key, value)`, a long-press helper `holdable(el, fn)`, `refreshAttack(A)`)

**Interfaces:**
- Consumes: the `datasheet_fix` action (Task 1), `applyCorrections` (Task 2), and the RPCs `is_content_editor` and `datasheet_correct` (Task 3).
- Produces:
  - `holdable(node, onHold)`: a 500 ms press calls `onHold` and swallows the click.
  - `refreshAttack(A)`: re-reads `A.w` and `A.setup` from the corrected sheets and keeps dice, conditions and choices.

- [ ] **Step 1: Write the failing source-check test** `"datasheet values on the card open the correction dialog on a long press"`. `hud.js` has `function openCorrection(` and `holdable(`, and `act({ type: "datasheet_fix"`.
- [ ] **Step 2: Run** it. Expected: FAIL.
- [ ] **Step 3: Implement the dialog.**
  - **Contents:** the datasheet name, the profile name, the characteristic, its current value, a text field, Save, Cancel and "Undo correction" (when one exists).
  - **Update database:** an "Update database" checkbox shows when `is_content_editor()` is true. Saving with it ticked also calls `datasheet_correct`.
  - **After saving:** commit, `applyCorrections()`, and `refreshAttack(A)` for an open card.
- [ ] **Step 4: Run** `npm test`. Expected: PASS. Browser check: a long press on the Wound tab's S opens the dialog; saving 6 shows S 6 and updates the wound target.
- [ ] **Step 5: Commit** with "A long press on a datasheet value on the attack card corrects it for the game, and optionally in the database".

### Task 5: Weapon labels and fire queries in the engine

**Files:**
- Create: `js/engine/firing.js`
- Modify: `js/engine.js`, `test/fixtures/engine-exports.json`
- Test: `test/firing.test.js` (new)

**Interfaces:**
- Consumes: `unitVisibility` and `meleeReach` (`geometry.js`), `equippedProfiles` and `modelCarries` (`datasheets.js`).
- Produces:
  - `weaponLabels({ group: Unit[], targets: Unit[], melee: boolean, ctx, sheetOf }) -> Label[]`. `Label = { id: string, unit, mid, weapon: string, attacks: string, reach: { [targetId]: { ok: boolean, reason: string|null, half: boolean, cover: boolean } } }`. There is one label per weapon instance per model, and the label's attacks are the profile's A as written ("2", "D6+3").
  - `fireQuery(labels: Label[], placed: { [labelId]: targetId|null }, targetId, weapon: string) -> { shots, models, halfShots, coverShots }`. This is the shape `newAttack`'s `q` takes.
  - `unplaceDestroyed(placed, labels, targets: Unit[]) -> placed`: labels on a destroyed target (no living model) go back to null.

- [ ] **Step 1: Write the failing tests.**
  - `"each model gets one label per weapon it carries"`: mixed gear, one model with 2 Mortars and another with 1, gives 3 labels.
  - `"a label is refused on a target its model can't reach, with the reason"`: out of range gives `reason` matching /range/; not visible gives /see/; melee and not engaged gives /engaged/.
  - `"a fire query counts the placed labels' models and shots for one weapon and target"`.
  - `"a destroyed target's labels go back to No target"`.
- [ ] **Step 2: Run** `node --test test/firing.test.js`. Expected: FAIL.
- [ ] **Step 3: Implement** the three functions and export them.
- [ ] **Step 4: Run** `npm test`. Expected: PASS.
- [ ] **Step 5: Commit** with "The engine lists each model's weapons with what each can reach, and counts a weapon's shots at a target".

### Task 6: The Weapons tab

**Files:**
- Modify: `js/hud.js`:
  - targeting's `finishTargeting` opens the card on the Weapons tab;
  - the fight phase's Fight button does the same with melee weapons;
  - `attackBack` returns to the Weapons tab;
  - a new `weaponsTab(W)` view, with `W = { attacker, targets, melee, labels, placed, done: Set }`.

**Interfaces:**
- Consumes: `weaponLabels`, `fireQuery` and `unplaceDestroyed` (Task 5); `newAttack(attacker, m, w, v, q, opts)` and `openAttackCard(A)`.
- Produces: `A.from = W`, so `attackBack(A)` reopens the Weapons tab with `W.done` updated.

- [ ] **Step 1: Write the failing source-check test** `"targeting opens the card on the Weapons tab, and an attack returns to it"`. Check `function weaponsTab(`, `fireQuery(`, and that `attackBack` checks `A.from`.
- [ ] **Step 2: Run** it. Expected: FAIL.
- [ ] **Step 3: Implement the tab.**
  - **Layout:** a "No target" area first, holding every label, then one area per target. A label shows the weapon name and its attacks.
  - **Dragging:** dragging by pointer moves a label between areas. A long press on a label moves every label of that weapon. A drop refused by `reach` shows a toast with its reason.
  - **Shoot:** greyed until a label is on a target. Pressing it shows a Shoot button per target with labels. That button asks for the weapon when the target has several kinds, then rolls any dice A (one roll per label) and shows "N attacks ▸", which opens `newAttack` with `fireQuery`'s q and the rolled total.
  - **Precision:** a target holding a character model gets an extra area for that model. A label dropped there opens the attack with that character's group as the precision group.
  - **Done weapons:** they show ticked.
  - **Rules & stratagems:** a link opens today's unit rules sheet (the shoot card's stratagems, abilities and detachment rules, without its weapon table).
- [ ] **Step 4: Run** `npm test`. Expected: PASS. Browser check: two targets, drag weapons, Shoot, Hit tab with the right dice count, then back to Weapons with that weapon ticked.
- [ ] **Step 5: Commit** with "Shooting and fighting start on the card's Weapons tab: drag each weapon onto its target, then shoot target by target".

### Task 7: Header and definitions

**Files:**
- Modify: `js/hud.js` (card header; new `openWeapon(w, sheet)`)

**Interfaces:**
- Consumes: `openSheet(u, s)` and `openRule(name, ctx)` (existing); `ruleLink`.
- Produces: `openWeapon(w, sheet)`: a popup with the profile and its keywords as rule links.

- [ ] **Step 1: Write the failing source-check test** `"the card's names open their definitions"`. The header has `class: "unit"` with `onclick` opening `openSheet`, the weapon opening `openWeapon(`, and the target in the side's colour (`SIDE_COLOR[A.v.side]`).
- [ ] **Step 2: Run** it. Expected: FAIL.
- [ ] **Step 3: Implement** the header.
  - **Line 1:** "Unit ×N vs. Target". The unit is large, ×N is the number of models firing, and the target is in its side's colour.
  - **Line 2:** "Weapon ×N", with weapons per model, or the total when the loadout is mixed.
  - **Hidden:** a ×1 isn't shown.
  - Each name opens its definition, and popups stack over the card.
  - Remove `statsFor`, `typedStat`, `typedDamage` and the "· N attacks" text.
- [ ] **Step 4: Run** `npm test`. Expected: PASS. Browser check: Mortar opens its profile, BLAST in it opens its rule, and closing returns to the card.
- [ ] **Step 5: Commit** with "The attack card's title names the unit and model count against the target in its player's colour, the weapon and its count beneath, and each name opens its definition".

### Task 8: Start numbers, modifiers and "+ others"

**Files:**
- Modify: `js/engine/rules.js` (new `genericModifiers`), `js/engine.js`, `test/fixtures/engine-exports.json`, and `js/hud.js` (Hit and Wound `targetLine` and `rulesBox`; the "Other rules…" select becomes "+ others")
- Test: `test/attack-rules.test.js`, `test/attack-steps.test.js`

**Interfaces:**
- Produces: `genericModifiers(step: "hit"|"wound") -> [{ id, label, effect }]`, with these ids and effects:
  - hit: `gen:bs+1` `{hitOn:-1}`, `gen:bs-1` `{hitOn:1}`, `gen:hit+1` `{hit:1}`, `gen:hit-1` `{hit:-1}`;
  - wound: `gen:s+1` `{chars:{S:[{op:"add",v:1}]}}`, `gen:s-1` (sub), `gen:t+1`, `gen:t-1`, `gen:wound+1` `{wound:1}`, `gen:wound-1`.
  - The card adds each as a condition with id `<id>#<n>`, so one can be added more than once.

- [ ] **Step 1: Write the failing tests.**
  - `"+1 BS makes BS one better and is not capped; +1 to hit is capped at one"`: BS 4 with `gen:bs+1` twice needs 2+; with `gen:hit+1` twice needs 3+.
  - `"+1 S and +1 T change the wound table"`: S4 against T4 with `gen:s+1` wounds on 3+; with `gen:t+1` on 5+.
  - A source check: the card has `"+ others"` and no `ac-box` typed target on the Hit and Wound tabs.
- [ ] **Step 2: Run** them. Expected: FAIL.
- [ ] **Step 3: Implement** `genericModifiers`. On the card:
  - The start line shows "BS 4+" or "WS 4+", or "S 5 vs T 4 → 3+" from the corrected datasheets, with each value holdable (Task 4).
  - Then the rule rows, as now, and added generic rows, each with a switch and a remove button.
  - "+ others" is a menu with the not-yet-listed weapon rules, then the generic modifiers.
  - The result line reads "= 3+". "crit on" shows only when it isn't 6.
  - Remove the typed target, the − / + and `A.set`/`A.adj` use on these tabs.
- [ ] **Step 4: Run** `npm test`. Expected: PASS. Browser check: adding +1 to hit twice still shows the cap.
- [ ] **Step 5: Commit** with "The Hit and Wound tabs start from the datasheet's BS, or S against T, and change only through rules and the +1/−1 modifiers in + others".

### Task 9: The d6 dice area

**Files:**
- Modify: `js/engine/steps.js` (dice arrays may hold `null` for an unrolled die), `js/hud.js` (the Hit and Wound dice area; `stepButton` labels)
- Test: `test/attack-steps.test.js`

**Interfaces:**
- Produces:
  - `attackSteps` accepts `null` entries in `dice.hit` and `dice.wound`. They count as unrolled (`step.unrolled: number`) and don't sort or count.
  - The card keeps `A.reroll[key]: Set<index>` of dice already sent back.
  - `stepButton` labels include automatic results: "3 wound rolls + 1 auto-wound ▸" and "2 saves + 1 mortal ▸".

- [ ] **Step 1: Write the failing tests.**
  - `"an unrolled die counts toward the step's dice but not its results"`.
  - `"the next button carries automatic wounds and mortal wounds"`.
  - `"a die can be sent back once, and never under snap shooting"`: a pure helper `E.canSendBack({ rerolled: Set, index, rerollAllowed }) -> { ok, reason }`, exported.
- [ ] **Step 2: Run** them. Expected: FAIL.
- [ ] **Step 3: Implement the dice area.**
  - **Unrolled dice:** "d6" chips (or "d3"), a [+] that adds one (it raises the count override), and a tap on an unrolled die removes it.
  - **Roll:** fills the nulls, with a short shuffle animation, then sorts by value with a short slide. Rule re-rolls still apply automatically.
  - **Results:** dice are coloured gold for a critical, white for a success and grey for a failure. Surplus dice fade out as "extra".
  - **Re-rolls by hand:** dragging a die (or holding it) into the unrolled area sends it back when `canSendBack` allows. The log keeps the first value as a re-roll.
  - **Removed:** the tallies, "Re-roll dice…" and "Drop dice…" go on the Hit and Wound tabs.
- [ ] **Step 4: Run** `npm test`. Expected: PASS. Browser check: roll, drag a 1 back, roll again; the log shows "1→n".
- [ ] **Step 5: Commit** with "The Hit and Wound dice: d6s to roll, coloured results sorted by value, and a die dragged back is rolled again".
