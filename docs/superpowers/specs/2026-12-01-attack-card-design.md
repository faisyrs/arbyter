# Attack card: one fixed-height card for resolving an attack

## Intent

The player resolves attacks at the table, usually on a phone. Once the attacker, weapon and target are chosen,
they need four things, in this order:

1. A reminder of every rule that could apply to this attack.
2. What is being applied, and what each applied rule does to the roll.
3. The resulting target number.
4. The dice, sorted so it is obvious what each result does.

The current attack card shows all of its information at once, in three separate views (page, splash and cinema).
It is hard to read, and a rule's description has nowhere to go without covering the dice. This design replaces
those views with one card. The card shows only what the current step needs.

## Goals

- **Rules box.** Every rule that may apply to the current step is listed with its effect, for example "Cover −1 BS".
  - Each rule has an on/off switch.
  - Tapping the rule's name shows its conditions and why it matched.
- **Target line.** The target number is shown as a sum, `BS 5+ −1 +1 = [5+]`, with −/+ for an in-the-moment
  correction. The crit number is shown next to it (`crit on 6`), because rules can lower it.
- **Adding rules.** The player can switch on any weapon keyword, datasheet ability or correction the engine
  didn't apply, from "+ add effect".
- **Dice count.** The player can change how many dice a step rolls, with −/+.
- **Results.** After the roll, the dice are sorted into three rows: **Miss**, **Hit**, **Crit**.
  - All crits behave the same: every crit gets every crit effect in force.
  - An unmodified 1 always fails.
- **Crit row.** The crit row lists the crit rules by name ("Crits: Rule A · Rule B"), not their effects.
  - The names are tappable for the rule's text.
  - Extra hits from a crit rule are drawn in the Hit row as ✓ dice with a yellow outline (the crit colour). The Hit
    row's count includes them ("Hit 4"), as does the left-to-roll counter.
- **Counters.** Each step ends with two counters, carried forward:
  - what is already decided (for example **Wounds 2**, from crit-auto-wound hits);
  - what is left to roll (for example **Wound rolls 4**).

  Both counters have −/+ for corrections. The next step rolls the corrected count.
- **Free D6.** A "🎲 D6" button sits on the card at every step. It rolls one die that is not tied to the attack, shows
  it next to the button, and logs it. The button and its last result sit together in one box, so the result reads as that die and not as a number belonging to the attack. The player rolls twice for 2D6 and adds the results themselves. This is how
  rule tables (roll a D6 to see which effect applies) are resolved.
- **Fixed height.** The card's height is the same at every step and before and after a roll.

## Non-goals

- Applying every rule automatically. A rule may be shown without the engine knowing its effect (see "Rule levels").
- Cancelling an effect for one die. Effects are cancelled with the rule's switch, for every die.
- Keeping the page, splash and cinema views, or the view preference that picks between them.
- A dice widget for the rule tables themselves (picking the table row from the D6). The free D6 covers it for now.
- Pictures of the attacker and targets. Later, a small area could show the attacker on the left and the targets on the
  right as simple silhouettes chosen by keyword (infantry, vehicle, mounted, walker, beast, monster, titanic,
  combined when several apply). There are no images yet.

## Anti-goals

- A card that grows or shifts as rules expand or dice land.
- An effect applied with nothing on the card saying so.
- A description that covers the dice or the Roll button.

## Rule levels (rules as data)

A displayed rule does not have to be one the engine can apply. Each rule is at one of three levels, and each level
needs more data than the one before:

1. **Shown (reminder).** The rule has text and relevance tags (when it applies, who it applies to). It is listed with
   "reminder" and a switch that changes nothing in the numbers.
2. **Switchable.** The engine also knows the rule's effect, for example +1 to hit. Its switch changes the numbers.
3. **Automatic.** The engine can also check the condition, so the switch starts on.

The card works the same for all three; it only shows which level a rule has. This is how rules already behave today
(conditions with `on`, open `when` conditions, `opt:` weapon options); the card just shows it more plainly.

## Situations that switch off crit effects

Overwatch makes its attacks with **snap shooting**, a shooting type in the core rules (section 15.09, read from the
official rules app's stratagem reference). Under snap shooting:

- the unit targets one visible enemy unit within 24";
- each attack hits only on an unmodified hit roll of 6, whatever the BS or modifiers;
- those hits are not critical hits, so hit-crit effects don't apply (wound-roll crits still can);
- hit rolls can't be re-rolled (wound and save re-rolls are unaffected);
- afterwards, the unit can't start an action until the end of the phase.

Today's content paraphrase of the Overwatch stratagem says only "hits only on 6s", so it needs updating, citing
section 15.09.

**How the engine knows.** Snap shooting is a shooting type the attack is made with. It reaches the attack as a fact
about the situation: Overwatch is a stratagem used this phase, and its content entry names snap shooting. The
engine turns snap shooting into three effects on the hit step:

- a fixed hit target that modifiers can't move, shown on the target line as `6 (fixed)`;
- no hit crits: the hit-crit rules show switched off, with the reason, and there is no Crit row on the hit step;
- no hit re-rolls: hit re-roll rules show switched off, with the reason, and "re-roll dice…" is disabled on the hit
  step.

These are defaults, not locks. When another rule overrides one, the player switches it back on. Snap shooting also
appears in the rules box like any rule, so the player can switch it on by hand for any other rule that grants it.
The 24" range and the action restriction are shown as reminders; the card doesn't enforce them. This needs a content
change and a content deploy.

## The card

### Every step

- **Header:** attacker → target, weapon, number of attacks, and the free 🎲 D6 at the right.
- **Step strip:** Hit · Wound · Save · Damage, with the current step highlighted.

### Before a step's roll

- **Rules box.** Fixed height, showing the rules for this step.
  - It shows 5 rows. When there are more, the last line reads "More… (n)", with "+ add effect" beside it. Tapping "More…" shows the rest inside the same box, which scrolls.
  - Tapping a rule's name expands its description underneath it, inside the box (it pushes the rows below down,
    inside the box only). The description says why the rule matched, for example "attacker has KEYWORD ✓ · situation: you said yes".
  - Reminder rules are dimmed and labelled "reminder".
- **Target line:** `BS 5+ −1 +1 = [5+]  crit on 6`, with −/+ for a correction.
- **Dice line:** −/+ around the dice count, then **Roll N**.
- **Results area:** empty until the roll.

### After a step's roll

- **Rules box folds** to one line: "▸ Cover −1 · Rule name +1 · Rule B · 2 reminders". Tap to reopen.
- **Target line:** `Need [5+]  crit on [6]`, and "re-roll dice…" (today's re-roll mode: tap dice to re-roll, each
  die once). Re-rolled dice re-sort into the rows.
- **Results area:**
  - **Miss / Hit / Crit rows**, each with its count and its dice.
  - **Crit rules line:** "Crits: Rule A · Rule B", with the names tappable.
  - **Counters,** each with −/+, for example `[2] Wounds (crit-auto-wound)` and `[4] Wound rolls (2 hits + 2 extra)`.
- **Next button:** "Roll 4 to wound ▸".

### Counters per step

| Step   | Decided counter                    | Left-to-roll counter |
|--------|------------------------------------|----------------------|
| Hit    | Wounds (from crit-auto-wound)      | Wound rolls          |
| Wound  | Unsaved (from crit-mortal wounds)  | Save rolls           |
| Save   | Unsaved (failed saves + the above) | Damage rolls         |
| Damage | Damage dealt                       | none                 |

The wound step works like the hit step: crit wounds (6, or lower with an anti-keyword rule) get the Crit row. The
save step has no crits; a 1 always fails.

### Corrections to the numbers (builder's call)

- **Target line −/+.** These change the final target number directly; they are not one more modifier. The engine
  caps modifiers at ±1, and a correction has to be able to fix a wrong base number.
- **Typing a number.** Tapping the boxed target number lets the player type it. That covers a target with no
  datasheet, where the save is "none" or the Toughness is unknown.
- **Crit number.** Tapping it lets the player type it in the same way.
- **Damage and ignore-wounds values.** These are typed the same way on the Damage step.

### The Damage step (builder's call)

- **Rows.** One row per unsaved wound, showing its damage. Fixed damage needs no roll, so the row shows the number
  with no Roll button.
- **Rules box.** Lists the rules that change damage, including ignore-wounds (feel-no-pain style) rules.
- **Ignore-wounds roll.** Part of the Damage step, not a fifth step. After damage, a second button,
  "Roll ignore-wounds N+", rolls per point of damage. The counters become **Damage dealt** and **Ignored**.

### Going back and revising a roll

- The step strip is tappable, so the player can reopen an earlier step, for example to add an attack or apply a
  re-roll they forgot.
- Revising an earlier step never throws away the dice rolled after it. When the count a later step needs changes:
  - **More dice needed:** the later step keeps its dice and offers "Roll N more"; only the new dice are rolled.
  - **Fewer dice needed:** the later step keeps every die and asks which to drop. By default it marks the dice
    most in the roller's favour (the custom), and the player taps dice to change which are dropped. Dropped dice
    stay visible, struck through, and count for nothing.
- These are customs, not rules, so every choice stays the player's: the engine suggests, the player decides. The
  aim is full automation with full manual control.
- To make this work, the engine computes every step from the full record of dice, drops and corrections each time;
  it does not advance one step at a time.

### Where the steps come from

- The engine returns the steps as an ordered list (hit, wound, save, damage today), and the card draws whatever
  list it gets, so a future rules-as-data step (a rule that adds its own roll) needs no new card.
- Which rules apply at each step is found per step from the rules' own tags and the situation, so a rule that only
  matters later (an ignore-wounds rule, say) appears on its own step. Making the sequence itself come from the
  rules data is later work (structured effects), not part of this change.

## Approaches considered

- **A. One new card replaces the three views.** A single code path that fits a phone. Its weakness: the
  step logic stays in the UI.
- **B. The new card as a fourth view.** Nothing existing changes, but there are four views to keep in step. The current
  three already make every attack fix land three times.
- **C (chosen). A, with the step logic moved into the engine first.** The engine computes each step:
  - the dice sorted into Miss / Hit / Crit;
  - the extra dice;
  - the counters;
  - which crit rules fire, and the situation facts such as snap shooting.

  The card only draws the result. The project keeps game logic in the engine, the logic gets tests, and the AI
  opponent's tools can use the same counters.

## What is decided

- One card replaces the page, splash and cinema views for live attacks. The cinema layer stays for replays, Rewatch
  and slain-model effects (builder's call: the player only ruled out the live view).
- It sits over the bottom of the board, as splash does today, so the board stays in view.
- Descriptions expand in place, under the rule.
- After a roll, the rules box folds to one line.
- The results are Miss / Hit / Crit, with the counters.
- The crit row lists rule names only. Extra hits from crits are ✓ dice in the Hit row, with a yellow outline.
- Both counters have −/+ for corrections.
- The free D6 is one button, and each roll is logged.
- The step logic moves into the engine as pure functions, with tests. `attackCalc` in `js/hud.js` becomes a call to
  it.

## Left to the builder

- Function names and the exact shape of the step result.
- Exact heights and styling. The card is about 560px tall on a phone and the rules box shows 5 rows. Change either
  if the target line, dice line and results area don't fit.
- How the free D6 is logged; the existing `dice` action is the likely fit.
- How a die's value is edited by tapping it (today it steps up by one); keep that behaviour.
- Whether the attack-count roll (attacks given as dice, for example D6) is its own step or part of the Hit step.
