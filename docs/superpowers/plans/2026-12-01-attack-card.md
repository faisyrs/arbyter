# Attack Card Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Replace the page, splash and live cinema attack views with one fixed-height attack card. The engine computes
every step: the target number as a sum, the Miss / Hit / Crit rows, the extra hits and the counters.

**Architecture:**
- A new pure engine function, `attackSteps`, computes all four steps from the base numbers, the conditions switched
  on, the player's corrections and the dice rolled so far. It recomputes everything from the full record each time,
  so earlier steps can be reopened.
- `attackCalc` in `js/hud.js` becomes a thin adapter over it, so allocation and logging keep working unchanged.
- The new card draws only what `attackSteps` returns.
- Cover and snap shooting become conditions with new effect kinds, so they show and switch like any rule.

**Tech Stack:** plain ES modules (browser and Deno), `node --test`, esbuild for the MCP bundle. No framework.

**Spec:** `docs/superpowers/specs/2026-12-01-attack-card-design.md` (read it; the mockups it describes are the agreed
look).

## Global Constraints

- No content names in tracked files (`test/names.test.js`, list in `../gdb-data/content/banned-names.txt`). Engine
  ids are neutral (`snapShot`, `hitOn`); display names come from the content vocabulary through `label`/`effectName`.
- Engine code: no DOM, no network; it must run unchanged in the browser and Deno.
- Every new engine export goes in `js/engine.js` and `test/fixtures/engine-exports.json` (indent 1, alphabetical).
- Rules text in content is paraphrased with every number kept and a source cited.
- Card height is fixed at every step, before and after a roll (about 560px on a phone; the rules box shows 5 rows).
- `npm test` must pass before every commit (a fresh worktree needs `npm install` once).
- Commit subjects describe the change for the player, in a sentence.

## Review Focus

1. **Variable attacks** (attacks given as dice, e.g. D6): the count is unknown until rolled. The Hit step's dice line
   offers "Roll attacks" first and the count fills in. The test is in Task 2.
2. **Auto-hit weapons:** no hit dice, so there are no rows. All attacks go to Wound rolls, and the Hit step reads
   "hits automatically". The test is in Task 2.
3. **Target with no datasheet** (no save, Toughness unknown): the card still works, and the player types the numbers.
   `set` overrides win over everything. The test is in Task 2.
4. **Snap shooting with a crit-auto-wound weapon:**
   - no Crit row and no auto-wounds;
   - 6s are hits;
   - hit re-rolls are not allowed;
   - switching snap shooting off restores all of it.

   The test is in Task 2.
5. **Two +1 to-hit rules:** the parts list shows both, but the result applies only +1 (the cap). The card marks the
   capped sum. The test is in Task 2.

---

### Task 1: Cover and snap shooting as conditions; Overwatch stratagems reach the attack

**Files:**
- Modify: `js/ruleset.js` (`EFFECTS`, `LABELS`)
- Modify: `js/engine/rules.js` (`ruleAttackEffect`, `EFFECT_TEXT`, `conditionStep`, `attackConditions`,
  `weaponOptions`, `conditionEffects`)
- Modify: `js/engine/attack.js` (`attackSetup`)
- Modify: `js/engine/log.js` (`stratagemsUsedOn`)
- Test: `test/attack-rules.test.js` (append; never overwrite the file)

**Interfaces:**
- Produces:
  - `EFFECTS.snapShot()` gives the neutral text "hits only on an unmodified 6; no critical hits; no hit re-rolls".
  - `LABELS.cover = "Cover"` (if not already present).
  - `conditionEffects(conds)` also returns `hitOn: number` (sum of `effect.hitOn`, uncapped; a worse target is
    positive) and `snapShot: boolean`.
  - `conditionStep({hitOn})` and `conditionStep({snapShot: true})` both return `"hit"`.
  - `attackConditions(ctx)` with `ctx.cover === true` adds
    `{id: "cover", label: label("cover"), on: true, effect: {hitOn: 1}, step: "hit", kind: "core"}`.
  - `ruleAttackEffect` maps a bracketed keyword whose vocabulary effect is `snapShot` to `e.snapShot = true`.
  - `weaponOptions(...).others` includes `opt:snapShot` (ranged only).
  - `attackSetup(...)` also returns `bs`: the weapon's unmodified BS/WS number (`null` for auto-hit). `hitOn` is
    unchanged, so the MCP keeps working.
  - `stratagemsUsedOn(state, ids, catalog)` no longer requires `e.side === state.turn.active`. A stratagem used on
    the unit this phase counts whichever side used it (Overwatch is used in the opponent's turn).

- [ ] **Step 1: Write the failing tests** (append to `test/attack-rules.test.js`)

```js
test("cover is a condition that worsens the hit target by one, outside the modifier cap", () => {
  const c = E.attackConditions({ weapon: { name: "W", BS: "4+" }, attacker: {}, target: {}, cover: true });
  const cover = c.find((x) => x.id === "cover");
  assert.deepEqual([cover.on, cover.step, cover.effect], [true, "hit", { hitOn: 1 }]);
  assert.equal(E.conditionEffects(c).hitOn, 1);
});
test("snap shooting from a stratagem's bracketed keyword is a hit-step condition", () => {
  E.setVocabulary({ keywords: { "SNAP X": { effect: "snapShot" } } });
  try {
    assert.deepEqual(E.ruleAttackEffect("Shoot with [SNAP X] at one target."), { snapShot: true });
    assert.equal(E.conditionStep({ snapShot: true }), "hit");
    assert.equal(E.conditionEffects([{ on: true, effect: { snapShot: true } }]).snapShot, true);
  } finally { E.setVocabulary(null); }
});
test("snap shooting can be switched on by hand for a ranged attack", () => {
  assert.ok(E.weaponOptions({ melee: false }).others.some((o) => o.id === "opt:snapShot"));
  assert.ok(!E.weaponOptions({ melee: true }).others.some((o) => o.id === "opt:snapShot"));
});
test("attackSetup reports the unmodified BS next to the cover-adjusted hitOn", () => {
  const s = E.attackSetup({ name: "W", A: "2", BS: "4+", S: "4", AP: "0", D: "1" }, null, null, { cover: true });
  assert.deepEqual([s.bs, s.hitOn], [4, 5]);
});
test("a stratagem the other side used on its own unit this phase reaches that unit's attack", () => {
  // build a state in round 2, p1 active, movement phase, with a log entry {kind:"stratagem", side:"p2", unit: 7, name:"Watch", round:2, phase:"movement"}
  // assert stratagemsUsedOn(state, [7], [{name:"Watch", summary:"S"}]) deep-equals [{name:"Watch", summary:"S"}]
});
```

The last test's state comes from the helpers already used in that file for the existing `stratagemsUsedOn` test (line
~68); copy its setup and change `side` to the non-active one.

- [ ] **Step 2: Run them and watch them fail**

Run: `node --test test/attack-rules.test.js`
Expected: the five new tests FAIL. Typical messages: "Cannot read properties of undefined (reading 'on')",
`undefined !== true`, and `[]` vs one entry.

- [ ] **Step 3: Implement the produces list above**

`hitOn` and `snapShot` both join `EFFECT_TEXT`. `hitOn: 1` reads "−1 BS"; `snapShot` reads `EFFECTS.snapShot()`. In
`attackConditions`, put the cover condition before the weapon rules, so it lists first.

- [ ] **Step 4: Run the whole suite**

Run: `npm test`
Expected: all pass, including the names check. Update `test/fixtures/engine-exports.json` only if an export was
added (none is expected here).

- [ ] **Step 5: Commit**

```bash
git add js/ruleset.js js/engine/rules.js js/engine/attack.js js/engine/log.js test/attack-rules.test.js
git commit -m "Cover and snap shooting are rules on the attack that show and switch like any other; a stratagem the opponent used during your turn reaches their unit's attack"
```

---

### Task 2: `attackSteps`: every step of an attack, computed by the engine

**Files:**
- Create: `js/engine/steps.js`
- Modify: `js/engine.js` (export), `test/fixtures/engine-exports.json`
- Test: `test/attack-steps.test.js` (new)

**Interfaces:**
- Consumes: `conditionEffects` (with `hitOn`, `snapShot`) from Task 1; `hitStep`, `woundStep`, `saveStep`,
  `attackDamages`, `clampPm1` from the existing modules.
- Produces: `attackSteps(a) → Steps`, where:

```text
a = {
  attacks: number|null, autoHit: bool, bs: number|null,
  woundOn: number, critWoundOn: number, saveOn: number (7 = no save), damage: string, ignoreOn: number|null,
  conds: Condition[],                        // as from attackConditions/weaponOptions, each with `on`
  set:  { hit?, wound?, save?, critHit?, critWound? },   // typed final numbers; win over everything
  adj:  { hit?, wound?, save? },             // −/+ on the final number, direct and uncapped
  over: { attacks?, autoWounds?, woundRolls?, dev?, saveRolls?, unsaved? },  // counter corrections
  dice: { hit?, wound?, save?: number[], damage?: (number|{total})[], ignore?: {saves:{left,dice}, dev:{left,dice}} },
  drop: { hit?, wound?, save?: number[] }    // die indexes the player chose to drop (absent = take the suggestion)
}
Steps = { eff, order: ["hit","wound","save","damage"], hit: Step, wound: Step, save: Step, damage: DamageStep }
Step = {
  count,                                     // dice this step rolls
  need, fixed: bool,                         // fixed = modifiers can't move it (snap shooting, or a `set` value)
  parts: [{ id, label, delta, capped }],     // the target line, in order; delta in "to the roll" terms (cover = −1)
  capped: bool,                              // true when the capped modifier sum differs from the raw sum
  critOn: number|null,                       // null = this step has no crits
  rerollAllowed: bool,
  rolled: bool,                              // enough kept dice for `count`
  short: number,                             // dice still to roll ("Roll N more"); 0 when none
  dropped: number[], suggested: bool,        // dropped die indexes; suggested = the engine's pick, not the player's
  rows: { miss: number[], hit: number[], crit: number[] },   // die indexes; save step: miss = failed, hit = saved
  extra: number,                             // extra hits from crits (hit step only; drawn in the Hit row)
  critRules: string[],                       // labels of switched-on conditions that act on this step's crits
  decided: { key, n }, toRoll: { key, n }
}
counter keys: hit → decided "wounds", toRoll "woundRolls"; wound → "unsaved", "saveRolls";
              save → "unsaved", "damageRolls"; damage → "dealt", "ignored"
DamageStep = { count, perWound: number[]|null, dealt, ignored, mortal, decided:{key:"dealt",n}, toRoll:{key:"ignored",n} }
```

Chaining rules:
- `wound.count = hit.toRoll.n`.
- `save.count = wound.toRoll.n`, which is the successful wounds plus `hit.decided.n`.
- `damage.count = save.decided.n`, which is the failed saves plus `wound.decided.n`.
- Dice are never cleared by a change upstream. Kept dice = the step's dice minus `dropped`.
  - Fewer kept than `count`: `short = count − kept`, `rolled: false`; rows show the kept dice; counters count 0 and
    the next step's count is 0 until the rest are rolled. An `over` value always wins.
  - More kept than `count`: the surplus is dropped. With no `drop` given, the engine suggests the dice most in the
    roller's favour (the highest values; ties by later index) and sets `suggested: true`; a `drop` list wins.
- `order` lists the steps in sequence; the card draws from it rather than naming four steps itself.
- A save step whose need is 7 or more (no save possible) counts as rolled, with no dice, and every wound unsaved.

- [ ] **Step 1: Write the failing tests** (`test/attack-steps.test.js`)

```js
import { test } from "node:test";
import assert from "node:assert/strict";
import * as E from "../js/engine.js";
const base = (x = {}) => ({ attacks: 6, autoHit: false, bs: 4, woundOn: 4, critWoundOn: 6, saveOn: 4, damage: "1", ignoreOn: null,
  conds: [], set: {}, adj: {}, over: {}, dice: {}, ...x });
const on = (id, effect, label = id) => ({ id, label, on: true, effect });

test("the hit target is a sum of parts; modifiers are capped at ±1, cover is not", () => {
  const s = E.attackSteps(base({ conds: [on("cover", { hitOn: 1 }, "Cover"), on("a", { hit: 1 }, "A"), on("b", { hit: 1 }, "B")] }));
  assert.deepEqual(s.hit.parts.map((p) => [p.label, p.delta, p.capped]), [["Cover", -1, false], ["A", 1, true], ["B", 1, true]]);
  assert.equal(s.hit.need, 4);            // 4 + 1 (cover) − 1 (capped +2 → +1)
  assert.equal(s.hit.capped, true);
});
test("−/+ and a typed number change the final target directly", () => {
  assert.equal(E.attackSteps(base({ adj: { hit: -1 } })).hit.need, 3);
  const t = E.attackSteps(base({ set: { hit: 5 }, conds: [on("a", { hit: 1 })] })).hit;
  assert.deepEqual([t.need, t.fixed], [5, true]);
});
test("hit dice sort into miss, hit and crit; extra hits and auto-wounds feed the counters", () => {
  const s = E.attackSteps(base({ conds: [on("x", { critExtraHits: "1" }, "X"), on("y", { critAutoWound: true }, "Y")], dice: { hit: [1, 2, 3, 5, 5, 6] } }));
  assert.deepEqual(s.hit.rows, { miss: [0, 1, 2], hit: [3, 4], crit: [5] });
  assert.deepEqual([s.hit.extra, s.hit.critRules], [1, ["X", "Y"]]);
  assert.deepEqual([s.hit.decided, s.hit.toRoll], [{ key: "wounds", n: 1 }, { key: "woundRolls", n: 3 }]);
  assert.equal(s.wound.count, 3);
});
test("a lowered crit number puts 5s in the crit row; a 1 is always a miss", () => {
  const s = E.attackSteps(base({ bs: 2, conds: [on("c", { critHit: 5 })], dice: { hit: [1, 5, 6] } }));
  assert.deepEqual(s.hit.rows, { miss: [0], hit: [], crit: [1, 2] });
});
test("snap shooting: only 6s hit, they are not crits, and hit re-rolls are not allowed", () => {
  const conds = [on("snap", { snapShot: true }, "Snap"), on("y", { critAutoWound: true }, "Y"), on("r", { rerollHit: "fails" })];
  const h = E.attackSteps(base({ bs: 3, conds, dice: { hit: [5, 6, 6] } })).hit;
  assert.deepEqual([h.need, h.fixed, h.critOn, h.rerollAllowed], [6, true, null, false]);
  assert.deepEqual(h.rows, { miss: [0], hit: [1, 2], crit: [] });
  assert.deepEqual([h.decided.n, h.toRoll.n, h.critRules], [0, 2, []]);
  conds[0].on = false;
  const off = E.attackSteps(base({ bs: 3, conds, dice: { hit: [5, 6, 6] } })).hit;
  assert.deepEqual([off.need, off.critOn, off.rerollAllowed, off.decided.n], [3, 6, true, 2]);
});
test("auto-hit weapons have no hit rows and send every attack to the wound roll", () => {
  const h = E.attackSteps(base({ autoHit: true, bs: null })).hit;
  assert.deepEqual([h.count, h.rolled, h.toRoll.n, h.rows.crit], [0, true, 6, []]);
});
test("variable attacks: no count until the attacks are known, then over.attacks sets it", () => {
  assert.equal(E.attackSteps(base({ attacks: null })).hit.count, 0);
  assert.equal(E.attackSteps(base({ attacks: null, over: { attacks: 4 } })).hit.count, 4);
});
test("counter corrections win and flow into the next step", () => {
  const s = E.attackSteps(base({ dice: { hit: [5, 5] }, over: { woundRolls: 5, autoWounds: 1 } }));
  assert.deepEqual([s.hit.toRoll.n, s.hit.decided.n, s.wound.count], [5, 1, 5]);
});
test("wound step: crit wounds with crit-mortals go to Unsaved and skip the save", () => {
  const s = E.attackSteps(base({ conds: [on("d", { critMortals: true }, "D")], dice: { hit: [4, 4, 4], wound: [6, 4, 2] } }));
  assert.deepEqual(s.wound.rows, { miss: [2], hit: [1], crit: [0] });
  assert.deepEqual([s.wound.decided, s.wound.toRoll], [{ key: "unsaved", n: 1 }, { key: "saveRolls", n: 1 }]);
});
test("save step: a 1 always fails; no save means every wound is unsaved", () => {
  const s = E.attackSteps(base({ saveOn: 2, dice: { hit: [4, 4], wound: [4, 4], save: [1, 6] } }));
  assert.deepEqual([s.save.rows.miss, s.save.critOn, s.save.decided.n], [[0], null, 1]);
  const none = E.attackSteps(base({ saveOn: 7, dice: { hit: [4, 4], wound: [4, 4] } }));
  assert.equal(none.save.decided.n, 2);
});
test("no datasheet: typed numbers drive the wound and save steps", () => {
  const s = E.attackSteps(base({ woundOn: null, saveOn: 7, set: { wound: 3, save: 5 }, dice: { hit: [4], wound: [3], save: [4] } }));
  assert.deepEqual([s.wound.need, s.save.need, s.save.decided.n], [3, 5, 1]);
});
test("more dice needed: the rolled ones stay and only the rest are rolled", () => {
  const w = E.attackSteps(base({ dice: { hit: [4, 4, 4], wound: [5, 2] } })).wound;
  assert.deepEqual([w.count, w.short, w.rolled, w.rows.hit], [3, 1, false, [0]]);
});
test("fewer dice needed: the best for the roller is dropped by default; the player's pick wins", () => {
  const a = E.attackSteps(base({ dice: { hit: [4, 4], wound: [6, 2, 5] } })).wound;
  assert.deepEqual([a.dropped, a.suggested, a.rows], [[0], true, { miss: [1], hit: [2], crit: [] }]);
  const b = E.attackSteps(base({ dice: { hit: [4, 4], wound: [6, 2, 5] }, drop: { wound: [1] } })).wound;
  assert.deepEqual([b.dropped, b.suggested, b.rows.crit], [[1], false, [0]]);
});
test("steps come as an ordered list", () => {
  assert.deepEqual(E.attackSteps(base()).order, ["hit", "wound", "save", "damage"]);
});
test("fixed damage needs no roll; dealt counts it per unsaved wound", () => {
  const s = E.attackSteps(base({ damage: "2", dice: { hit: [4, 4], wound: [4, 4], save: [1, 1] } }));
  assert.deepEqual([s.damage.count, s.damage.perWound, s.damage.dealt], [2, [2, 2], 4]);
});
```

- [ ] **Step 2: Run and watch it fail**

Run: `node --test test/attack-steps.test.js`
Expected: every test FAILs with "E.attackSteps is not a function".

- [ ] **Step 3: Implement `attackSteps(a)` in `js/engine/steps.js`**

**Reuse.** Use `hitStep`, `woundStep`, `saveStep` and `attackDamages` for the success logic, so the rules stay in
one place. `rows` comes from their `ok` arrays and the crit number.

**Hit target.** `need = set.hit ?? clamp(2..6, bs + eff.hitOn − clampPm1(eff.hit) − (adj.hit ?? 0))`. Here
`adj.hit = −1` means one easier. Snap shooting sets `need = 6`, `fixed = true`, `critOn = null` and
`rerollAllowed = false`, and ignores `critAutoWound`, `critExtraHits` and `critHit`.

**`parts`.** List the switched-on conditions with a `hitOn` (`capped: false`, delta = −hitOn) or a `hit`
(`capped: true`) on this step, in `conds` order. `capped` on the step is true when `clampPm1(sum) !== sum`.

**Wound and save.** Same shape, with `set.wound` / `adj.wound` / `eff.wound`, and with `critWound` from
`min(critWoundOn, eff.critWound)`.

**`critRules`.** The labels of switched-on conditions whose effect has `critExtraHits`, `critAutoWound` or
`critHit` (hit step), or `critMortals` or `critWound` (wound step). The hit step's list is empty under snap
shooting.

**Exports.** Export `attackSteps` from `js/engine.js` and add it to `test/fixtures/engine-exports.json`.

- [ ] **Step 4: Run the whole suite**

Run: `npm test`
Expected: all pass.

- [ ] **Step 5: Commit**

```bash
git add js/engine/steps.js js/engine.js test/fixtures/engine-exports.json test/attack-steps.test.js
git commit -m "The engine works out each step of an attack: the target number as a sum, misses, hits and crits, extra hits and the counters carried forward"
```

---

### Task 3: The app's attack maths comes from `attackSteps`

**Files:**
- Modify: `js/hud.js` (`newAttack`, `attackEff`, `attackCalc`, `attackRoll`)

**Interfaces:**
- Consumes: `E.attackSteps` (Task 2), `setup.bs` and `ctx.cover` (Task 1).
- Produces:
  - `attackInput(A) → a`: builds the `attackSteps` input from the attack object.
  - `attackCalc(A)` returns the same fields as today (`nAtk, hit, toWound, auto, wound, wounds, dev, save, failed,
    split, left, devLeft, total, mortal, hitNeed, woundNeed, saveNeed, critHit, critWound, eff`), each now derived
    from `E.attackSteps(attackInput(A))`, plus `steps` (the full result).
  - The attack object gains `set: {}`, `adj: {}` and `over` (existing). `A.mods` becomes `A.adj`.
  - `newAttack` passes `cover` to `attackConditions` and uses `setup.bs` as the base, so cover is no longer counted
    twice.

- [ ] **Step 1: Add a hud check to the suite** (`test/attack-steps.test.js`, append)

```js
test("the app builds the attack from attackSteps and no longer adds cover into the base", async () => {
  const src = (await import("node:fs")).readFileSync(new URL("../js/hud.js", import.meta.url), "utf8");
  assert.match(src, /E\.attackSteps\(attackInput\(A\)\)/);
  assert.doesNotMatch(src, /hitOn: setup\.hitOn/);
});
```

- [ ] **Step 2: Run it and watch it fail**

Run: `node --test test/attack-steps.test.js`
Expected: the new test FAILs on the first `assert.match`.

- [ ] **Step 3: Rewire `newAttack`, `attackCalc`, `attackRoll`**

**Re-rolls.** `attackRoll` keeps its own re-roll handling, but reads `steps.hit.rerollAllowed` to skip the hit
re-rolls the rules force.

**Kept dice.** Remove `AFTER` and `COUNT_CLEARS`: changing a die or a count no longer clears later steps. Rolling a
step that has dice and `short > 0` appends `short` new dice instead of replacing them. The attack object gains
`drop: {}`; tapping a die in "choose dice to drop" mode toggles it in `A.drop[step]`.

**Everything else unchanged.** The page, splash and cinema views keep working through the adapter until Task 5
removes them. `allocateAttack` and `attackLog` stay as they are.

- [ ] **Step 4: Run the suite, then check in the browser**

Run: `npm test`. Expected: all pass.

Then serve the worktree:
1. Run `python3 -m http.server 8761` from the worktree.
2. Open `http://localhost:8761`, click "Try it offline", and stub `cloudSession` and `cloudRequest` as before.
3. Run `window.battlefieldHud.loadSheets()`.
4. Open a shooting attack on a target in cover.

Expected: the page view's hit target matches what it showed before this task, and switching the cover condition off
lowers it by one.

- [ ] **Step 5: Commit**

```bash
git add js/hud.js test/attack-steps.test.js
git commit -m "Attack maths in the app comes from the engine's step calculation; cover shows as a rule you can switch off"
```

---

### Task 4: The fixed-height attack card

**Files:**
- Modify: `js/hud.js`. Add `openAttackCard(A)` and its CSS block, next to the current views.

**Interfaces:**
- Consumes: `attackCalc(A).steps` (Task 3); existing `tapDie`, `rerollBtn`, `countAdj` behaviour, `otherRules`,
  `logDice`, `allocateAttack`, `attackBack`, `openRule`.
- Produces: `openAttackCard(A)`. It draws into `#attackCard`, which is appended to `#boardArea` the way `#splash` is.
  Its state lives on `A.ui = { step: "hit"|"wound"|"save"|"damage", open: Set<condition id>, more: bool, folded: bool }`.

**Layout,** in this order, as in the spec's "The card" section and the agreed mockups:

1. **Header.** Attacker → target, weapon and the attack count.
   - At its right, the free die: one outlined box holding a "🎲 D6" button and its last result. Each tap rolls
     `E.rollDice(1)`, shows the result in the box and calls `logDice([d])`.
2. **Step strip.** Hit · Wound · Save · Damage. Tapping a step sets `A.ui.step`. Steps after the first unrolled one
   are disabled.
3. **Before the roll** (the step's `rolled` is false, or `A.ui.folded` is false):
   - **Rules box.** Fixed height, about 5 rows; `overflow-y: auto`. It lists `A.conds` for this step:
     - each row has a switch, the label (dotted underline) and the effect text;
     - reminder rules are dimmed with "reminder";
     - after 5 rows comes "More… (n)", and "+ add effect" (the `otherRules` select) sits on that line;
     - tapping a label toggles an in-place description under it, showing the summary and `when`, inside the box.
   - **Target line.** `BS 4+` then each part (`−1`, `+1`), then `= [need+]`, then `crit on N`.
     - The −/+ buttons change `A.adj[step]`.
     - Tapping the boxed need or the crit number turns it into a number input that writes `A.set[...]`.
     - When the step is `fixed`, it shows "6 (fixed)". When it is `capped`, it shows "(max +1)".
   - **Dice line.** −/+ around the count (`countAdj`), then "Roll N". When attacks are dice and no count is known,
     the line instead shows "Roll attacks (D6)".
4. **After the roll:**
   - **Folded rules.** The rules box folds to one line, "▸ label · label · n reminders"; tapping it unfolds.
   - **Target line.** Becomes "Need [n+] crit on [c]" plus `rerollBtn`, which is disabled when `rerollAllowed` is
     false.
   - **Rows.** Miss / Hit / Crit, each with its count and dice; dice stay tappable through `tapDie`. On the hit
     step, `extra` adds ✓ dice to the Hit row with a yellow outline (`box-shadow: inset 0 0 0 2px #ffd45c`), and the
     Hit count includes them.
   - **Crit rules.** "Crits: name · name", each name opening `openRule` or the description.
   - **Counters.** Two counters, `decided` and `toRoll`, each with −/+ writing `A.over`.
   - **Kept dice.** When `short > 0`, the dice line reads "Roll N more". When dice are `dropped`, they show struck
     through, labelled "dropped (suggested)" or "dropped"; a "Choose dice to drop…" button turns on tapping to
     change which.
   - **Next button.** "Roll N to wound ▸", "Roll N saves ▸", "Roll damage ▸". On the damage step it is
     "Choose who takes N ▸", which calls `allocateAttack(A)`, or "Log the attack (no damage)".
5. **Damage step:**
   - **Rows.** One per unsaved wound, showing its damage. Fixed damage shows the number with no Roll button.
   - **Ignore-wounds.** When `ignoreOn` is set, a second button rolls it ("Roll ignore-wounds N+").
   - **Counters.** Damage dealt and Ignored.

Card labels for the counter keys: `wounds` "Wounds", `woundRolls` "Wound rolls", `unsaved` "Unsaved", `saveRolls`
"Save rolls", `damageRolls` "Damage rolls", `dealt` "Damage dealt", `ignored` "Ignored".

- [ ] **Step 1: Add a hud check** (`test/attack-steps.test.js`, append)

```js
test("the attack card exists and the free die logs its roll", async () => {
  const src = (await import("node:fs")).readFileSync(new URL("../js/hud.js", import.meta.url), "utf8");
  assert.match(src, /function openAttackCard\(A\)/);
  assert.match(src, /logDice\(\[/);
});
```

- [ ] **Step 2: Run it and watch it fail**

Run: `node --test test/attack-steps.test.js`. Expected: FAIL on `openAttackCard`.

- [ ] **Step 3: Implement `openAttackCard(A)`** and make `openAttack` and the casualty bar's "◂ Attack" button
  (around line 2640) open it.

- [ ] **Step 4: Run the suite, then check in the browser at phone size**

Run: `npm test`. Expected: all pass.

In the browser (same setup as Task 3), call `resize_window` to 390×844, then open a shooting attack with at least 7
rules. Check that:
- the card's height doesn't change when a description opens, after the roll, or on any step;
- "More… (n)" appears;
- the extra hits show yellow-outlined;
- the counters' −/+ change the next step's count;
- the free die's box shows its result.

Take a screenshot of each step.

- [ ] **Step 5: Commit**

```bash
git add js/hud.js test/attack-steps.test.js
git commit -m "A fixed-height attack card: the rules for each step with switches and descriptions, the target as a sum, misses, hits and crits, counters you can correct, and a free die"
```

---

### Task 5: Remove the old live views

**Files:**
- Modify: `js/hud.js`. Delete `openAttackPage`, `openAttackSplash`, `ATTACK_VIEW_KEY`, `attackView` and
  `setAttackView`, and their CSS. Delete the live entry into `openAttackCinema`, but keep `cinemaReplay` and the
  layer it uses (replays, Rewatch, slain-model effects).

- [ ] **Step 1: Add a check** (`test/attack-steps.test.js`, append)

```js
test("one live attack view; the replay layer stays", async () => {
  const src = (await import("node:fs")).readFileSync(new URL("../js/hud.js", import.meta.url), "utf8");
  assert.doesNotMatch(src, /function openAttackPage|function openAttackSplash|setAttackView/);
  assert.match(src, /async function cinemaReplay/);
});
```

- [ ] **Step 2: Run it and watch it fail.** Run `node --test test/attack-steps.test.js`. Expected: FAIL on the
  first assertion.
- [ ] **Step 3: Delete them.** If `cinemaReplay` calls into `openAttackCinema`, keep the shared drawing pieces it
  needs and drop only the live entry and its buttons.
- [ ] **Step 4: Run `npm test`, then check in the browser.** Expected: tests pass. A replay with an attack in it
  still plays the cinema layer, and a live attack opens the new card.
- [ ] **Step 5: Commit**

```bash
git add js/hud.js test/attack-steps.test.js
git commit -m "The attack card is the only live attack view; replays keep their cinema"
```

---

### Task 6: Content: Overwatch uses snap shooting

**Source:** the player's screenshots of the official rules app, core stratagems. Paraphrase both entries, keeping
every number:
- **15.08, the Overwatch stratagem** (1CP, core).
  - When: end of the opponent's Movement phase.
  - Target: one friendly unengaged unit, not TITANIC.
  - Effect: the unit shoots using snap shooting (15.09).
- **15.09 Snap Shooting** (a shooting type).
  - Eligible if: as stated by the rule allowing it.
  - Effect: the unit shoots as in Making Attacks (04).
  - While shooting:
    - it may target only one visible enemy unit within 24" (and only if it is an eligible target);
    - each attack hits only on an unmodified hit roll of 6, whatever the BS or modifiers, and those hits are not
      critical hits;
    - hit rolls can't be re-rolled.
  - After shooting: until the end of the phase, the unit can't start an action.

**Files (private repo `~/personal/gdb-data`):**
- Modify: `content/rules.json`.
  - Add the vocabulary keyword `"SNAP SHOOTING": {"effect": "snapShot"}` and `labels.snapShot`.
  - Add a core rule entry for 15.09 with the paraphrase above, so the card's rule description can open it.
- Modify: `content/stratagems.json`. Rewrite the Overwatch row's when, target and effect from 15.08. The effect
  reads "Shoots using [SNAP SHOOTING] (15.09)", followed by a one-line reminder of its limits: 24", one visible
  target, only an unmodified 6 hits and is never critical, no hit re-rolls, no actions after.

- [ ] **Step 1: Check the tags are read.** Write a short Node check in the scratchpad (not in either repo):
  1. Import the worktree's `js/engine.js`.
  2. Call `E.setVocabulary(rules.vocabulary)` from `content/rules.json`.
  3. Find the row in `content/stratagems.json` `rows` whose name is the Overwatch stratagem.
  4. Print `E.ruleAttackEffect(<its effect text>)`.

  Expected: `{ snapShot: true }`.

- [ ] **Step 2: Run the content repo's tests.** Run `node --test tools/` in gdb-data. Expected: pass.
- [ ] **Step 3: Commit and push gdb-data.** Then deploy with `select public.content_deploy('<sha>')`. Check with
  `execute_sql` that the stratagem's text and the vocabulary keyword are in the database.

---

### Task 7: Release

- [ ] **Step 1: Merge.** On `~/personal/arbyter` main, run `git merge --ff-only attack-card`, then `npm test`.
  Expected: all pass.
- [ ] **Step 2: Push.** Push main, then `git push origin main:release`.
- [ ] **Step 3: Deploy the MCP.** The engine changed, so run `npm run pin:mcp`. Deploy `battlefield-mcp` with only
  `index.ts` and `verify_jwt: true`. Commit "Pin MCP entrypoint to <sha> (deployed vNN)" and push.
- [ ] **Step 4: Live check.** Open the released app on a phone-sized window, make an Overwatch shot after using the
  stratagem, and confirm:
  - "6 (fixed)" shows;
  - there is no Crit row;
  - re-roll is disabled.
