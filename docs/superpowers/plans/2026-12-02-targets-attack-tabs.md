# Targets and Attack tabs, fired results, undo, zero-result steps: Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Split the Weapons tab into Targets and Attack tabs with one-tap firing, keep each unit's card for the phase so fired results can be reopened read-only, add an undo button to the unapplied attack, say clearly when a step has nothing to roll, show models' damage when choosing them, and call unsaved wounds injuries.

**Architecture:** The card modules in `js/card/` stay browser-only; anything worth unit-testing goes in a DOM-free module (`js/card/undo.js`) or the engine. The Weapons tab state `W` gains `tab` ("targets" | "attack") in place of `shooting`, and one `W` is kept per attacking unit per phase. The undo history is a list of snapshots of the attack's own data, recorded in the card's `draw()` whenever that data changed.

**Tech Stack:** Plain ES modules in the browser, `node --test` for tests (source checks through `readFileSync` / `appSource()` for browser-only code).

**Spec:** `docs/superpowers/specs/2026-12-02-targets-attack-tabs-design.md`

## Global Constraints

- No content names (army, unit, weapon or rule names from the game) in code, tests or docs; `test/names.test.js` enforces it. Use Rifle, Flamer, Scouts, Tank, Gunners.
- Wording: "injury" / "injuries" for a failed save or mortal wound; "casualty" / "casualties" for a model reduced to 0 wounds. "Damaged" is not used for either.
- Messages, exactly: "No hits, so no wound rolls.", "No wounds, so no saves.", "Applied: use Undo to change it."
- Tab names, exactly: `Targets`, `Shoot` (`Fight` in melee), `Attacks`, `Hit`, `Wound`, `Save`, `Damage`. Targets' bottom button "Shoot ▸" ("Fight ▸"); the Shoot tab's "Done ✓". Where Tasks 5 and 6 say "Attack tab", read the Shoot (or Fight) tab.
- The undo button shows "↶" with title "Undo the last change to this attack"; it never shows on an applied attack.
- Animations under half a second, skipped under `prefers-reduced-motion`.
- Durable prose states the present; no ticket references in code.

## Review Focus

1. A pending attack reopened from the Attack tab after undoing past a roll: the history and dice must match what is shown (Task 1 test "undo survives leaving and reopening the attack").
2. Undo right after the attack opened: greyed, nothing changes (Task 1 test "nothing to undo at first").
3. A ✓ group whose attack was applied with nothing to allocate ("Log the attack (no damage)") must still reopen read-only (Task 6 source test checks `allocateAttack`'s early return stores the applied attack via `attackBack`).
4. Two weapons of one kind split across two targets: the Attack tab combines per target only, and each target fires its own attack (Task 5 engine test).
5. Double-tapping a unit that has kept placements but has fired nothing starts targeting, not the card (Task 6 source test on `reopenWeapons`).

---

### Task 1: Undo history for an unapplied attack

**Files:**
- Create: `js/card/undo.js` (no DOM, no bridge imports)
- Modify: `js/card/card.js` (`openAttackCard`: record in `draw`, header button)
- Test: `test/attack-undo.test.js`

**Interfaces:**
- Produces: `UNDO_KEYS: string[]`; `recordUndo(A): void` (pushes a snapshot when the attack's data differs from the last one); `undoAttack(A): boolean` (restores the previous snapshot; false when none); `canUndo(A): boolean`. History lives in `A.undo` (array of snapshots); the first snapshot is the attack as opened.
- `UNDO_KEYS`: `attacks atkRoll atkTotals hit hitFirst hitRe wound woundFirst woundRe save saveFirst saveRe dmg ignoreRoll ignoreDice over set adj drop reroll conds genN alloc damage ignoreOn critHitOn`, plus `ui.step` (stored as `step`).
- Snapshots are `structuredClone`s (Sets survive); comparison uses `JSON.stringify` with a replacer turning a Set into a sorted array.

- [ ] **Step 1: Write the failing tests** in `test/attack-undo.test.js`:
  - "nothing to undo at first": `A = { hit: null, over: {}, conds: [], ui: { step: "hit" } }`; `recordUndo(A)`; `canUndo(A) === false`; `undoAttack(A) === false`.
  - "each change is one undo step, back to the attack as opened": record; set `A.hit = [1, 4, 6]`, record; set `A.ui.step = "wound"`, record; `undoAttack` → `A.ui.step === "hit"`, `A.hit` deep-equals `[1, 4, 6]`; `undoAttack` → `A.hit === null`; `canUndo` false.
  - "redrawing without a change adds nothing": record twice with no change → `A.undo.length === 1`.
  - "a die sent back (a Set) and a switched rule are restored": `A.reroll = { hit: new Set([2]) }`, `A.conds = [{ id: "x", on: true }]`; record; change both; record; undo → `A.reroll.hit` is a Set containing 2, `A.conds[0].on === true`.
  - "undo survives leaving and reopening the attack": after two changes and one undo, `recordUndo(A)` again (a reopen redraw) adds nothing and `canUndo(A)` is still true.
  - Source check: `card.js` calls `recordUndo(A)` inside `draw` and builds the button only when `!A.applied` (`/!A\.applied \? el\("button", \{ class: "ac-undo"/`).
- [ ] **Step 2:** `node --test test/attack-undo.test.js` → FAIL (module missing).
- [ ] **Step 3:** Implement `js/card/undo.js`. In `openAttackCard`'s `draw`: call `recordUndo(A)` first unless `A.applied`; add the header button before the D6 box: disabled when `!canUndo(A)`, on click `if (undoAttack(A)) draw()`. Undoing must not itself record a new snapshot (restore then the next `recordUndo` sees no change).
- [ ] **Step 4:** `node --test test/attack-undo.test.js` → PASS; `npm test` → all pass.
- [ ] **Step 5:** Commit "The attack card has an undo button that takes back the last roll, die, rule switch or step change until the attack is applied".

### Task 2: Injuries and casualties

**Files:**
- Modify: `js/engine/steps.js` (`stepButton` save label), `js/card/card.js` (`COUNTER_LABEL.unsaved`, the Damage tab lines and tallies, the Apply button)
- Test: `test/attack-steps.test.js` (update the two "unsaved" button assertions), `test/card-header.test.js` or a new test in `test/attack-steps.test.js` for the card text

**Interfaces:** `E.stepButton(S, "save", …).label` is `"<n> injuries ▸"` (`"1 injury ▸"` for one).

- [ ] **Step 1: Tests:** change the existing assertions to `{ label: "2 injuries ▸", … }` and `{ label: "1 injury ▸", … }`. Add a source test "the Damage tab counts injuries, damage and casualties": `card.js` contains `" per injury"`, no `"per unsaved wound"`, a tally labelled `"Injuries"` and one labelled `"Casualties"` (no `"Slain"` tally), and the grouped Apply button text `" casualties ▸"`.
- [ ] **Step 2:** Run → FAIL.
- [ ] **Step 3:** Implement. The Damage tab tallies, both views: Injuries (failed saves + mortal wounds), Damage dealt, Casualties (grouped view: models slain; ungrouped view: no Casualties box, since allocation happens after), Ignored (only when `A.ignoreOn`). Grouped Apply: `"Apply: <d> damage, <k> casualties ▸"`. The source line "· N unsaved" becomes "· N injuries". The log text (`commit` messages) keeps "slain".
- [ ] **Step 4:** `npm test` → all pass.
- [ ] **Step 5:** Commit "The Damage tab counts injuries (hits that got through) apart from casualties (models reduced to 0 wounds)".

### Task 3: Steps with nothing to roll say so

**Files:**
- Modify: `js/card/dice.js` (`diceArea`'s empty text), `js/card/card.js` (Save tab zone)
- Test: `test/attack-steps.test.js`

- [ ] **Step 1: Tests:**
  - Engine: "a step with nothing to roll can still be carried on": hit dice `[1, 2, 3]` (bs 4) → `stepButton(s, "hit", { has: true })` is `{ label: "0 wound rolls ▸", act: "next", disabled: false }`, `stepButton(s, "wound")` is `{ label: "0 saves ▸", act: "next", disabled: false }`, `stepButton(s, "save")` is `{ label: "0 injuries ▸", act: "next", disabled: false }`. (This passes already; it pins the behaviour.)
  - Source: `dice.js` contains `"No hits, so no wound rolls."` used when `key === "wound" && !st.count`; `card.js` contains `"No wounds, so no saves."` shown on the Save tab when `!st.count`; the [+] button is still drawn in both cases.
- [ ] **Step 2:** Run → source tests FAIL.
- [ ] **Step 3:** Implement the two messages (the Hit tab with no attacks keeps "No dice to roll.").
- [ ] **Step 4:** `npm test` → all pass.
- [ ] **Step 5:** Commit "When every hit misses (or nothing wounds), the next tab says there is nothing to roll and still lets dice be added".

### Task 4: Damage shown when choosing models

**Files:**
- Modify: `js/card/pickers.js` (`pickBar` modelPick and orderPick lists, style)
- Test: `test/attack-steps.test.js` or `test/allocation.test.js` (source check)

- [ ] **Step 1: Test** "choosing models shows each model's wounds and marks damaged ones": in `pickers.js`, both the modelPick and orderPick list buttons include the wounds text helper and the class `hurt` when `m.wounds < max`; the stylesheet has `#pickBar .list button.hurt`.
- [ ] **Step 2:** Run → FAIL.
- [ ] **Step 3:** Implement with one helper `woundsText(v, m)` (" · 2/3W" for a model with more than one wound, "" otherwise) used by all four lists, and `hurt` added to the class of a damaged model (orange border).
- [ ] **Step 4:** `npm test` → pass.
- [ ] **Step 5:** Commit "Choosing which models take damage shows each model's wounds, and damaged models stand out".

### Task 5: Targets and Attack tabs

**Files:**
- Modify: `js/card/weapons.js` (tabs, Attack tab drawing and tapping, combine animation, footer, Retarget), `js/card/card.js` (strip: Targets and Attack buttons in place of Weapons; `attackBack(A, tab)`), `js/ui/bridge.js` + `js/hud.js` (`enterTargeting` forwarder)
- Test: `test/weapons-tab.test.js`, `test/firing.test.js`

**Interfaces:**
- `W.tab: "targets" | "attack"` replaces `W.shooting`.
- `export const attackBack = (A, tab) => …` passes `tab` to `backToWeapons(A, tab)`; `backToWeapons(A, tab = "attack")` sets `W.tab`.
- Bridge: `export const enterTargeting = (...a) => hud.enterTargeting(...a);` and `enterTargeting` added to `connect({...})`.

- [ ] **Step 1: Tests:**
  - Engine (`firing.test.js`) "the Attack tab's groups ignore splits but not targets": `labelGroups` with `split` empty over labels r1..r4 placed `{ r1: 9, r2: 9, r3: 8, r4: 9 }` gives `[["9", 3], ["8", 1]]` as `[area, count]`.
  - Source (`weapons-tab.test.js`):
    - the strip in `weaponsTab` has buttons `"Targets"` and `"Attack"`; no `"Move weapons"` text, no `W.shooting`, no per-target `btn(verb` Shoot button;
    - the Attack tab calls `E.labelGroups(` with `split: new Set()`;
    - tapping a group in the Attack tab calls `fire(W, t, ` and `fire` opens the card (`openAttackCard(A)`); Task 5b makes it open on the Attacks step;
    - `card.js`'s strip has `attackBack(A, "targets")` and `attackBack(A, "attack")` (the second labelled with the verb);
    - an animation helper `combine(` uses `animate(` and checks `prefers-reduced-motion`;
    - Targets footer text `"Attack ▸"`, Attack footer `"Done ✓"`, a `"Retarget"` link calling `enterTargeting(`.
- [ ] **Step 2:** Run → FAIL.
- [ ] **Step 3:** Implement.
  - Targets tab: today's drawing with `W.split`; footer "Attack ▸" (enabled when a weapon is placed and unfired) sets `W.tab = "attack"`.
  - Attack tab: labels from `labelGroups(..., split: new Set())`, not draggable. A tap on an unfired group in a target or character area finds the matching entry of `kindsOn(W, t)` (same unit, weapon, precision) and calls `fire`. `fire` marks the labels opened and calls `openAttackCard(A)` (Task 5b moves the attack roll onto the card). Labels in No target are greyed and do nothing. Footer: "Done ✓" (enabled when nothing placed is left unfired and something has fired), with the hint "Tap a weapon to attack with it."
  - `combine(box, before)`: before redrawing into the Attack tab, record each label's rect by its `data-ids` (every label id in the group, comma-joined); after, for every old node whose ids all fall in one new node with more ids, a fixed-position clone slides from the old rect to the new one and fades out (≤ 350 ms); the new node fades in.
  - Card strip: `Targets` and `Attack` buttons (when `A.from`) call `close(); attackBack(A, "targets" | "attack")`. The ✕ goes back to the Attack tab.
- [ ] **Step 4:** `npm test` → all pass.
- [ ] **Step 5:** Commit "The Weapons tab is now two: Targets, where weapons are dragged onto targets, and Attack, where a tap on a weapon fires it (its labels on that target combine into one attack)".

### Task 5b: The Attacks step, before Hit

The number of attacks gets its own step, like Hit and Wound: the start line, the rules that change it, "+ others",
the attack dice, and the result. The strip becomes `Targets | Shoot | Attacks | Hit | Wound | Save | Damage` (the
weapon-picking tab is named after the phase's verb, `Shoot` or `Fight`, so it doesn't read as "Attack" beside
"Attacks"). Tapping a weapon on the Shoot tab always opens the card on the Attacks step; the "(3 + 5) 8 attacks ▸" row
on that tab goes.

**Files:**
- Modify: `js/engine/rules.js` (`conditionStep`/`conditionSteps`: `chars.A` and the new `extraAttacks` effect belong to `"attacks"`; `conditionEffects` sums `extraAttacks`; `GENERIC.attacks`), `js/engine/steps.js` (attack count adds `eff.extraAttacks`; an `attacks` entry on the result: `{ count, char, bonus, extra, rolled, need: null }`, not in `S.order`), `js/card/card.js` (Attacks step view; the Hit tab's "Roll attacks" button goes), `js/card/weapons.js` (`fire` no longer rolls; the card's roll writes the kept per-label totals `W.rolled`), `js/card/dice.js` (attack dice view)
- Test: `test/attack-rules.test.js`, `test/attack-steps.test.js`, `test/weapons-tab.test.js`

**Interfaces:**
- Effect `extraAttacks: number` (total attacks added to the weapon's, after per-model changes).
- `genericModifiers("attacks")`: `["gen:a+1", "+1 A", charStep("A", "add")]`, `["gen:a-1", "−1 A", charStep("A", "sub")]`, `["gen:atk+1", "+1 attack", { extraAttacks: 1 }]`, `["gen:atk-1", "−1 attack", { extraAttacks: -1 }]`. Adding the same "+1 attack" / "−1 attack" again raises the count on its existing row ("+6 attacks") rather than adding a row.
- `S.attacks`: `{ count: number | null, char, bonus: number, extra: number, rolled: boolean }`; `count` null until a random A is rolled.

- [ ] **Step 1: Tests:**
  - `attack-rules.test.js`: `conditionStep({ chars: { A: [{ op: "add", v: 1 }] } }) === "attacks"`; `conditionStep({ extraAttacks: 6 }) === "attacks"`; `conditionEffects([{ on: true, effect: { extraAttacks: 2 } }, { on: true, effect: { extraAttacks: 4 } }]).extraAttacks === 6`; `genericModifiers("attacks").map((g) => g.id)` equals the four ids above.
  - `attack-steps.test.js` "extra attacks add to the total after per-model changes": weapon A 2, 3 instances, a condition `chars.A +1` and one `extraAttacks: 6` → `S.attacks.count === 15` and `S.hit.count === 15`; random A without `rolledA` → `S.attacks.count === null`, `S.attacks.rolled === false`.
  - Source: `card.js` has a step `"attacks"` in the strip before the engine's order, the label `"Attacks"`, the result line `" attacks"`, and `plusOthers(A, "attacks"`; the Hit tab no longer contains `"Roll attacks ("`; `weapons.js`'s `fire` has no `E.rollExpr(` and sets `A.ui = { step: "attacks"`; the tab named by `verb` (`"Shoot"` / `"Fight"`).
- [ ] **Step 2:** Run → FAIL.
- [ ] **Step 3:** Implement. Attacks view: start line "A <weapon A> × <n weapons>" (A is a datasheet value, holdable for correction); the Blast and half-range bonus as fixed rows ("Blast +2", "Half range +3") from `A.setup.bonus` parts; the rules box and "+ others" for `"attacks"`; for a random A, one die area per weapon showing its dice (rolled by Roll, each die held or dragged back to roll again, as on Hit); the result line "= N attacks"; the next button "N attacks ▸" (disabled until rolled) goes to Hit. A fixed A needs no roll. Rolling writes `A.atkRoll`, `A.atkTotals` and, when fired from the Shoot tab, `W.rolled[labelId]` for each fired label in order, so a label keeps its roll if the attack is left pending.
- [ ] **Step 4:** `npm test` → all pass (update MCP harness expectations if a condition's `step` for an A change appears there).
- [ ] **Step 5:** Commit "The number of attacks has its own step before Hit: its rules, +1 A or extra attacks from + others, and the attack dice rolled there".

### Task 6: Reopening a unit's card and its fired attacks

**Files:**
- Modify: `js/card/weapons.js` (kept cards, `reopenWeapons`, applied attacks per label, ✓ tap), `js/card/card.js` (read-only card), `js/hud.js` (double tap)
- Test: `test/weapons-tab.test.js`

**Interfaces:**
- `export function reopenWeapons(u, melee = false): HTMLElement | null` — opens the kept card for `u` this phase on the Attack tab when it has fired something (`W.done.size > 0`), else returns null.
- Kept cards: `const kept = new Map()` keyed `u.id + "|" + melee`, emptied when `turnKey()` changes; `weaponsFor` reads and writes it (replacing `current`).
- `W.appliedBy: Map<labelId, A>` set in `backToWeapons` for every label of an applied attack.

- [ ] **Step 1: Tests (source):**
  - `weapons.js` has `const kept = new Map()` and no `let current`; `reopenWeapons` returns null unless `W.done.size`;
  - `backToWeapons` sets `W.appliedBy.set(` for `A.fired`;
  - a ✓ group's tap opens `openAttackCard(W.appliedBy.get(`;
  - `hud.js` double tap: `if (!reopenWeapons(` before `enterTargeting(hit)`;
  - `card.js`: when `A.applied`, the box gets class `ro`, the note `"Applied: use Undo to change it."` shows, every step is enabled in the strip, and the stylesheet has `#attackCard.ro .ac-body{pointer-events:none`.
- [ ] **Step 2:** Run → FAIL.
- [ ] **Step 3:** Implement. The read-only card wraps the step content in `el("div", { class: "ac-body", style: "display:contents" }, ...)`; the header names, the strip, ✕ and the D6 stay live; no undo button (Task 1). Reopening a unit uses its kept targets (`W.targets` mapped through `liveUnit`).
- [ ] **Step 4:** `npm test` → all pass.
- [ ] **Step 5:** Commit "A unit that has shot reopens its card on a double tap, and a fired weapon reopens its attack, read-only, with its dice and results".

### Task 7: Invalid targets are allowed, with a warning

A weapon dropped on a target it can't reach (out of range, not seen, not engaged), on a character area without
Precision, or while the same model has another profile of that weapon placed, is placed anyway: the rules data or the
positions may be wrong, or the player may be copying a real game. The label turns orange and a toast says why.

**Files:**
- Modify: `js/engine/firing.js` (`fireQuery` counts every placed label; new `labelWarnings`; `labelGroups` option `warn`), `js/engine/datasheets.js` (export `profileBase`), `js/engine.js` (export `labelWarnings`), `test/fixtures/engine-exports.json`, `js/card/weapons.js` (`drop`, `kindsOn`, footer check, label class)
- Test: `test/firing.test.js`, `test/weapons-tab.test.js`

**Interfaces:**
- `labelWarnings(labels, placed, precise = {}, precisionOf = () => true): Record<labelId, string>`: for each placed label, the first that applies of: its reach reason (`reach[t].reason`), `"no Precision"` (in a character area without it), `"other profile used"` (the same model, `unit.id` and `mid`, has a label of a different profile with the same `profileBase` placed on any target).
- `labelGroups(..., { warn })`: a label in `warn` groups apart from unwarned ones (key gets `"!"`); groups carry `warn: string | null` (the reason when every member shares it, else `"<n> of <m>: <reason>"`).
- `fireQuery` no longer drops labels whose reach is not ok; they count as shots with no half range and no cover.

- [ ] **Step 1: Tests:**
  - `firing.test.js` "an unreachable placement still fires": in the existing fireQuery test's setup, a label placed on a target its `reach` marks not ok counts in `shots` (update the comment "Refused placements don't count" in `firing.js`).
  - "warnings name why a placement breaks the rules": labels `a` (reach to 5 not ok, reason "out of range (14\" of 12\")"), `b1` "Gun - short" and `b2` "Gun - long" on the same model, both placed → `labelWarnings` gives `{ a: "out of range (14\" of 12\")", b1: "other profile used", b2: "other profile used" }`; with only `b1` placed, `b1` has no warning; a label in a character area (`precise`) with `precisionOf` false → `"no Precision"`.
  - "warned labels group apart": `labelGroups` with `warn: { r1: "out of range" }` over r1..r3 on one target → two groups, the warned one with `warn: "out of range"`.
  - `weapons-tab.test.js`: `drop` has no `refused.push` and always sets `W.placed[l.id]`; it toasts `"Invalid target: "`; labels with a warning get class `warn` (`#attackCard .wl.warn{` in the stylesheet, orange); `kindsOn` has no `reach[t.id]?.ok` filter.
- [ ] **Step 2:** Run → FAIL.
- [ ] **Step 3:** Implement. `drop` places every label, then computes warnings for the moved ones and toasts once: `"Invalid target: out of range"` for one label, `"<k> of <n> Flamer: invalid target: out of range"` for part of a group (reasons shortened as now when several). The Targets tab passes `warn` to `labelGroups`; the Attack tab combines regardless and marks the group orange when any member is warned, with the reasons in its title.
- [ ] **Step 4:** `npm test` → all pass.
- [ ] **Step 5:** Commit "A weapon can be put on any target: one out of range, unseen, or using a second profile of the same weapon turns orange with a warning instead of being refused".

### Task 8: Browser check and release

- [ ] Browser check by the recipe (debug copy, fresh port, `window.battlefieldHud.wt`): drag Rifle ×3 onto Scouts and split one onto Tank; Attack tab shows one Rifle per target with the combine animation; tap fires straight to Hit; roll, undo (dice back to d6), roll, go to Attack tab and back (undo still available); all misses → Wound says "No hits, so no wound rolls."; apply; ✓ tap opens read-only; double tap path via `reopenWeapons`. No page errors.
- [ ] `npm test`; fast-forward main; push `main` and `main:release`; if `dist/` changed, pin and deploy the MCP function by the release recipe.
