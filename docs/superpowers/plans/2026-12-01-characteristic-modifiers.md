# Characteristic Modifiers Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Rules that change a weapon's A, S, AP or D show and switch on the attack card. The engine applies them in
the core order (set, multiply, add, divide, subtract, round up) and within the core limits, then carries the results
into the hit count, wound target, save target and damage. Ld, charge and CP limits are applied too.

**Architecture:**
- `modifyCharacteristic` in `js/engine/attack.js` is the one place the order and the limits live. The limits are
  data in `RULESET.limits`.
- The tagger reads characteristic changes from rule text into a new `chars` effect, and splits D6 tables into one
  condition per row.
- `attackSteps` takes the weapon's and the target's characteristics and derives the per-step numbers from them.
- The card draws each change as a sum.

**Tech Stack:** plain ES modules (browser and Deno), `node --test`, esbuild for the MCP bundle.

**Spec:** `docs/superpowers/specs/2026-12-01-characteristic-modifiers-design.md`

## Global Constraints

- No content names in tracked files (`test/names.test.js`; list in `../gdb-data/content/banned-names.txt`). Use
  neutral names in tests (Grunts, Rule A).
- Engine code: no DOM, no network.
- New engine exports go in `js/engine.js` and `test/fixtures/engine-exports.json` (indent 1, alphabetical).
- `npm test` passes before every commit; commit subjects describe the change for the player.
- Core order: set first (a value set to 0, - or * takes nothing more), then ×, +, ÷, −, then round fractions up.
- Limits after all modifiers:
  - A, S, D at least 1;
  - AP no worse than 0;
  - Ld between 5+ and 8+;
  - charge roll at most 12;
  - stratagem CP never below 0 and raised by at most 1.
- Characteristics of `-`, `*` or `N/A` are never changed.

## Review Focus

1. **Dice characteristics.** A weapon with A of D6 and +1 A gets +1 per rolled instance, not +1 in all. A weapon with
   D of D3 and +1 D adds to each damage roll. Tests are in Task 3.
2. **Invulnerable saves.** AP changes the armour save only, never the invulnerable save. The test is in Task 3.
3. **Several changes to one characteristic** are applied in the core order, not in rule order: A 2 with ×2 and +1
   is 5, not 6. The test is in Task 1.
4. **Table rows.** A table row whose effect the engine can't apply (for example mortal wounds on another unit) is
   left out. The table's other rows still appear, each off, and no whole-table condition appears. The test is in
   Task 2.
5. **AP sign.** "+1 AP" on AP -1 gives -2; "-1 AP" on AP 0 stays 0. The test is in Task 1.

---

### Task 1: `modifyCharacteristic` and the limits as data

**Files:** Modify `js/ruleset.js`, `js/engine/attack.js`, `js/engine.js`, `test/fixtures/engine-exports.json`.
Test: `test/attack-steps.test.js` (append).

**Interfaces:**
- Produces:
  - `RULESET.limits = { A: { min: 1 }, S: { min: 1 }, D: { min: 1 }, AP: { min: 0 }, Ld: { min: 5, max: 8 },
    charge: { max: 12 }, cpRise: 1 }`. AP is held as penetration `pen = -AP` (AP -2 → pen 2), so "AP no worse than
    0" is `pen >= 0`.
  - `modifyCharacteristic(base: number|null, changes: {op: "set"|"mul"|"add"|"div"|"sub", v: number, label?}[],
    limit?: {min?, max?}) → number|null`.
    - It returns `base` unchanged when `base` is null (the characteristic is `-`, `*` or `N/A`).
    - It applies the changes in the core order and rounds up with `Math.ceil`.
    - It then clamps to `limit`.
    - When a `set` gives 0, nothing else applies.

- [ ] **Step 1: Write the failing tests**

```js
test("characteristic changes go in the core order and round up, whatever order the rules came in", () => {
  assert.equal(E.modifyCharacteristic(2, [{ op: "add", v: 1 }, { op: "mul", v: 2 }]), 5);
  assert.equal(E.modifyCharacteristic(5, [{ op: "div", v: 2 }]), 3);
  assert.equal(E.modifyCharacteristic(3, [{ op: "set", v: 0 }, { op: "add", v: 2 }]), 0);
  assert.equal(E.modifyCharacteristic(null, [{ op: "add", v: 1 }]), null);
});
test("limits hold after every change: A, S and D at least 1; AP no worse than 0", () => {
  assert.equal(E.modifyCharacteristic(1, [{ op: "sub", v: 1 }], E.RULESET.limits.D), 1);
  assert.equal(E.modifyCharacteristic(0, [{ op: "sub", v: 1 }], E.RULESET.limits.AP), 0); // pen 0 worsened stays 0
  assert.equal(E.modifyCharacteristic(1, [{ op: "add", v: 1 }], E.RULESET.limits.AP), 2); // AP -1 improved by 1 is -2
});
```

- [ ] **Step 2: Run them and watch them fail.** Run `node --test test/attack-steps.test.js`. Expected: FAIL,
  "E.modifyCharacteristic is not a function".
- [ ] **Step 3: Implement.** Write the two produces above, then export `modifyCharacteristic` and update the
  snapshot.
- [ ] **Step 4: Run `npm test`.** Expected: all pass.
- [ ] **Step 5: Commit.** "Characteristic changes follow the core order and limits".

---

### Task 2: The tagger reads characteristic changes, and D6 tables become one condition per row

**Files:** Modify `js/engine/rules.js`. Test: `test/attack-rules.test.js` (append).

**Interfaces:**
- Consumes: Task 1's op names.
- Produces:
  - `ruleAttackEffect(text)` also returns `chars: { A?, S?, AP?, D?: change[] }`, read from these phrasings:

    | Text | Change |
    |---|---|
    | `+N Attacks` / `+N A` | `A: add N` |
    | `-N Attacks` / `-N A` | `A: sub N` |
    | `+N Strength` / `+N S` | `S: add N` |
    | `+N AP` | `AP: add N` (penetration) |
    | `-N AP` | `AP: sub N` |
    | `+N Damage` / `+N D` | `D: add N` |
    | `-N Damage` / `-N D` | `D: sub N` |
    | `halve the Damage` | `D: div 2` |

    Each change carries `label` (the rule's name) for the card's sums. `+1 to hit` keeps its current meaning; a bare
    `A` or `S` counts only right after a signed number.
  - `conditionStep` returns `"hit"` for `chars.A`, `"wound"` for `chars.S`, `"save"` for `chars.AP` and `"damage"`
    for `chars.D` (the first present, in that order).
  - `conditionEffects` also returns `chars: { A: [], S: [], AP: [], D: [] }`, holding the changes of every condition
    switched on, each tagged with its condition's label.
  - A D6 table in a rule's text (`roll … D6 …:` followed by `;`-separated rows that start with `N` or `N-M`) becomes
    one condition per row with an effect the engine can apply. Each row condition has:
    - id `text:<rule>:row:<N-M>`;
    - label `<rule> (<N-M>): <effect text>`;
    - `on: false`;
    - `when: "the D6 roll gives <N-M>"`.

    No whole-table condition appears. A row ends at the row's `;`, or at the first `. ` before a capital letter.

- [ ] **Step 1: Write the failing tests**

```js
test("characteristic changes are read from rule text", () => {
  assert.deepEqual(E.ruleAttackEffect("Its attacks get +1 Attacks.").chars, { A: [{ op: "add", v: 1 }] });
  assert.deepEqual(E.ruleAttackEffect("Weapons have +1 AP and +2 Strength.").chars, { AP: [{ op: "add", v: 1 }], S: [{ op: "add", v: 2 }] });
  assert.deepEqual(E.ruleAttackEffect("Halve the Damage characteristic of that attack.").chars, { D: [{ op: "div", v: 2 }] });
  assert.equal(E.conditionStep({ chars: { S: [{ op: "add", v: 2 }] } }), "wound");
});
test("a D6 table becomes one switch per row the engine can apply, each off until the roll gives it", () => {
  const rule = { name: "Rule A", summary: "When this unit is selected to shoot, roll one D6: 1-2 +1 Attacks; 3-4 +2 Strength; 5-6 +1 AP. If you rolled two D6, it makes a hazard roll." };
  const c = E.attackConditions({ weapon: { name: "W", BS: "4+" }, attacker: {}, target: {}, attackerRules: [rule] });
  const rows = c.filter((x) => x.id.startsWith("text:Rule A:row:"));
  assert.deepEqual(rows.map((x) => [x.id.split(":row:")[1], x.on, x.step, x.when]),
    [["1-2", false, "hit", "the D6 roll gives 1-2"], ["3-4", false, "wound", "the D6 roll gives 3-4"], ["5-6", false, "save", "the D6 roll gives 5-6"]]);
  assert.equal(c.filter((x) => x.source === "Rule A" && !x.id.includes(":row:")).length, 0);
});
test("a table row the engine can't apply is left out; the others still appear", () => {
  const rule = { name: "Rule B", summary: "In your Shooting phase, roll one D6: 1 the target gains a 4+ invulnerable save; 2-3 another enemy unit suffers D3 mortal wounds; 4 those attacks get +1 to hit rolls; 6 the target has -1 Toughness." };
  const c = E.attackConditions({ weapon: { name: "W", BS: "4+" }, attacker: {}, target: {}, attackerRules: [rule] });
  assert.deepEqual(c.filter((x) => x.source === "Rule B").map((x) => x.id.split(":row:")[1]), ["4"]);
});
```

- [ ] **Step 2: Run and watch them fail.** Run `node --test test/attack-rules.test.js`. Expected: the 3 new tests
  FAIL.
- [ ] **Step 3: Implement.** Do this in `ruleAttackEffect`, `conditionStep`, `conditionEffects` and the `fromText`
  helper inside `attackConditions`. `EFFECT_TEXT` gets a `chars` entry that reads "+1 A", "+2 S", "+1 AP", "½ D".
- [ ] **Step 4: Run `npm test`.** Expected: all pass. An existing test that relied on a whole-table "the D6 roll
  gives it" condition is updated to the row form; record a ruling for it.
- [ ] **Step 5: Commit.** "Rules that change Attacks, Strength, AP or Damage are read from their text, and a D6
  table becomes one switch per row".

---

### Task 3: `attackSteps` derives the numbers from the characteristics

**Files:** Modify `js/engine/steps.js`. Test: `test/attack-steps.test.js` (append).

**Interfaces:**
- Consumes: `modifyCharacteristic`, `RULESET.limits` (Task 1); `conditionEffects(...).chars` (Task 2).
- Produces: `attackSteps(a)` accepts the optional
  `a.weapon = { A, S, AP, D, instances, bonus, rolledA?: number[] }` and
  `a.target = { T, Sv, invuln }`. When `a.weapon` is given:
  - The attack count is `sum over instances of modify(A per instance or rolledA[i]) + bonus`.
    `over.attacks` still wins.
  - `woundOn = woundTarget(modify(S), T)`.
  - `saveOn = min(Sv + modify(pen), invuln)`, where pen is `-AP`; the invulnerable save is untouched.
  - Each damage roll or fixed D is modified per wound, with D at least 1.
  - Each step gains `char: { key: "A"|"S"|"AP"|"D", base, parts: [{label, op, v}], value }`. It is null when nothing
    changes the characteristic.
  - The damage step gets `perWound` from the modified values.

  With no `a.weapon`, the old inputs (`attacks`, `woundOn`, `saveOn`, `damage`) work as now. `set` and `adj` still
  win over everything.

- [ ] **Step 1: Write the failing tests**

```js
const wpn = (x = {}) => ({ A: "2", S: "4", AP: "-1", D: "1", instances: 3, bonus: 0, ...x });
const ch = (id, chars, label = id) => ({ id, label, on: true, effect: { chars } });
test("+1 A adds one attack per model firing; +2 S changes the wound target; +1 AP worsens the armour save", () => {
  const s = E.attackSteps(base({ weapon: wpn(), target: { T: 5, Sv: 3, invuln: null },
    conds: [ch("a", { A: [{ op: "add", v: 1 }] }), ch("s", { S: [{ op: "add", v: 2 }] }), ch("p", { AP: [{ op: "add", v: 1 }] })] }));
  assert.equal(s.hit.count, 9);
  assert.deepEqual([s.wound.need, s.wound.char.value], [3, 6]);
  assert.deepEqual([s.save.need, s.save.char.value], [5, 2]);
});
test("an invulnerable save ignores AP", () => {
  const s = E.attackSteps(base({ weapon: wpn({ AP: "-3" }), target: { T: 4, Sv: 3, invuln: 4 }, conds: [ch("p", { AP: [{ op: "add", v: 1 }] })] }));
  assert.equal(s.save.need, 4);
});
test("dice Attacks get the change per rolled instance; dice Damage per roll, never below 1", () => {
  const s = E.attackSteps(base({ weapon: wpn({ A: "D6", D: "D3", instances: 2, rolledA: [3, 5] }), target: { T: 4, Sv: 7, invuln: null },
    conds: [ch("a", { A: [{ op: "add", v: 1 }] }), ch("d", { D: [{ op: "sub", v: 1 }] })],
    dice: { hit: [6, 6, 6, 6, 6, 6, 6, 6, 6, 6], wound: [6, 6, 6, 6, 6, 6, 6, 6, 6, 6], damage: [1, 3, 2, 1, 1, 1, 1, 1, 1, 1] } }));
  assert.equal(s.hit.count, 10);
  assert.deepEqual(s.damage.perWound.slice(0, 3), [1, 2, 1]);
});
test("a weapon characteristic of N/A is never changed", () => {
  const s = E.attackSteps(base({ weapon: wpn({ S: "N/A" }), target: { T: 4, Sv: 3, invuln: null }, conds: [ch("s", { S: [{ op: "add", v: 2 }] })] }));
  assert.equal(s.wound.char?.value ?? null, null);
});
```

- [ ] **Step 2: Run and watch them fail.** Run `node --test test/attack-steps.test.js`. Expected: the 4 new tests
  FAIL.
- [ ] **Step 3: Implement in `attackSteps`.** Keep the derivations in small local helpers. The damage step uses
  `attackDamages` totals, then modifies each with `modifyCharacteristic(total, chars.D, limits.D)`.
- [ ] **Step 4: Run `npm test`.** Expected: all pass.
- [ ] **Step 5: Commit.** "Changes to Attacks, Strength, AP and Damage carry into the hit dice, wound target, save
  and damage".

---

### Task 4: The app passes characteristics and draws the sums

**Files:** Modify `js/hud.js` (`attackInput`, `attackRoll` for rolled attacks, the card's target lines and the
Damage step). Test: `test/attack-steps.test.js` (append, source check).

**Interfaces:**
- Consumes: Task 3's `a.weapon`, `a.target` and `step.char`.
- Produces:
  - `attackInput(A)` passes `weapon: { A: A.w.A, S: A.w.S, AP: A.w.AP, D: A.w.D, instances: A.setup.instances,
    bonus: A.setup.bonus, rolledA }` and `target: { T: A.setup.T, Sv: A.setup.Sv, invuln: A.setup.invuln }`.
    - `rolledA` holds the per-instance totals from the attack-count roll, now stored on `A.atkTotals`.
    - The player's typed numbers (`A.woundOn`, `A.saveOn`, `A.damage`) win where the player changed them from
      setup's values.
  - The card shows `step.char` as a sum ahead of the target:
    - the hit step's header: `A 2 +1 = 3`;
    - the wound line: `S 4 +2 = 6 v T 5`;
    - the save line: `AP -1 −1 = -2`;
    - the damage line: `D 1 +1 = 2`.
  - The Damage step gets the same rules box as the other steps, listing the `damage` conditions.

- [ ] **Step 1: Add a source check**

```js
test("the app passes the weapon and target characteristics and draws their sums", async () => {
  const src = (await import("node:fs")).readFileSync(new URL("../js/hud.js", import.meta.url), "utf8");
  assert.match(src, /weapon: \{ A: A\.w\.A/);
  assert.match(src, /\.char\b/);
  assert.match(src, /rulesBox\("damage"\)/);
});
```

- [ ] **Step 2: Run and watch it fail.**
- [ ] **Step 3: Implement.**
- [ ] **Step 4: Run `npm test`, then check in the browser.** Use the scratch copy that exposes `openAttack`, as in
  the previous plan. Give the weapon A 2, S 4, AP -1, D 1, and add a rule with a 3-row table. Expected:
  - three rows show, each off;
  - switching the S row on shows `S 4 +2 = 6` and moves the wound target;
  - the card height stays at 560.
- [ ] **Step 5: Commit.** "The attack card shows changes to Attacks, Strength, AP and Damage as sums, with their
  rules on the step they change".

---

### Task 5: Ld, charge and CP limits

**Files:** Modify `js/engine/datasheets.js` (`bestLeadership`), `js/engine/log.js` (`rollCharge`,
`useStratagem`). Test: `test/engine.test.js` (append).

**Interfaces:**
- Consumes: `RULESET.limits` (Task 1).
- Produces:
  - `bestLeadership(values)` clamps its result to 5..8.
  - `rollCharge(state, u, dice, { mod })` makes the roll `min(12, sum + mod)`.
  - `useStratagem(state, side, { name, cp, cpChange }, u)` charges `max(0, cp + min(1, cpChange ?? 0))`. The log
    entry records `cp` as the cost charged.

- [ ] **Step 1: Write the failing tests**

```js
test("Ld stays between 5+ and 8+; a charge roll is at most 12; a stratagem's CP rises by at most 1 and never below 0", () => {
  assert.equal(E.bestLeadership(["4+"]), 5);
  assert.equal(E.bestLeadership(["9+"]), 8);
  const s = E.upgradeState({ version: 2, board: { width: 44, height: 60 }, units: [{ id: 1, name: "Grunts", side: "p1", x: 5, y: 5, move: 6, models: [{ x: 0, y: 0 }] }] });
  s.turn = { round: 1, active: "p1", phase: "charge", started: true };
  assert.equal(E.rollCharge(s, s.units[0], [6, 6], { mod: 1 }).roll, 12);
  s.score.p1.cp = 5;
  assert.equal(E.useStratagem(s, "p1", { name: "X", cp: 1, cpChange: 2 }).cp, 2);
  assert.equal(E.useStratagem(s, "p1", { name: "Y", cp: 1, cpChange: -3 }).cp, 0);
});
```

- [ ] **Step 2: Run and watch it fail.**
- [ ] **Step 3: Implement.** If `rollCharge` or `useStratagem` don't return the log entry, read the last entry from
  `state.log` in the test instead, and record that as a ruling.
- [ ] **Step 4: Run `npm test`.** Expected: all pass.
- [ ] **Step 5: Commit.** "Leadership, charge rolls and stratagem costs stay within the core limits".

---

### Task 6: Release

- [ ] **Merge.** Run `git merge --ff-only char-modifiers` on main, then `npm test`. Push main, then
  `git push origin main:release`.
- [ ] **MCP.** Run `npm run pin:mcp`, deploy `battlefield-mcp` with only `index.ts` (`verify_jwt: true`), then commit
  "Pin MCP entrypoint to <sha> (deployed vNN)" and push.
