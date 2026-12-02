# Attack card: a calmer Hit and Wound tab, and datasheet corrections

## Intent

The attack card has grown busy: − / + buttons beside every number, tallies with their own − / +, typed boxes and
re-roll and drop modes. This redesign keeps full information and control but shows each tab as one short story: who
attacks what, the starting number, the rules that change it, the dice, and the button that carries the result on.
It covers the Hit and Wound tabs, and a way to correct a wrong datasheet value. The Save tab follows once these are
right; the Damage tab is unchanged for now. A Weapons tab before Hit (allocating weapons to targets) is designed next,
separately.

Changing the attack and correcting the datasheet are different things. A rule or a situation changes this attack,
through modifiers. A wrong datasheet value is corrected once and stays corrected for the game.

## Goals

### Everything named opens its definition
- Tapping the attacking unit or the target opens its datasheet.
- Tapping the weapon opens a weapon popup: its profile (range, A, BS or WS, S, AP, D) and its keywords.
- Tapping a keyword (BLAST) or a rule opens its definition, and keywords inside a definition open theirs in turn.
- Popups stack over the card. Closing them returns to the card exactly as it was.

### One widget for adjustable numbers
- A number shows as a plain value. Tapping one of this attack's own numbers (how many models fire, weapons per model,
  the dice count) opens a number entry; leaving it empty restores the default.
- Datasheet values (BS or WS, A, S, AP, D, T, Sv, invulnerable save, W) are not typed over. A long press on one opens
  the "Correct datasheet" dialog (below).
- No − / + buttons beside numbers anywhere on the Hit and Wound tabs.

### Correcting a datasheet
- A long press on a datasheet value opens a small dialog: the value, a field to correct it, and the datasheet and
  profile it belongs to (the Lobba's S on the Gunwagon datasheet; the Mek Gunz model's T).
- Saving it corrects that datasheet for the rest of this game: every unit using it, both players' cards and the AI
  see the corrected value. The correction is listed with the game, and can be undone there.
- "Update database" also writes the correction to the shared datasheets, so later games get it. Only the owner of
  the content (the app's owner) sees this button.

### Header
```text
Gunwagon ×2   vs.   Mek Gunz 1        <- unit large; target in its player's colour
Lobba ×3                              <- weapons per model
```
- "×N" after the unit is how many of its models fire this weapon; after the weapon, how many each model carries.
  Neither shows when it is 1. Both are adjustable numbers.
- The attack count no longer sits in the header: it is the number of dice in the dice area.

### Hit tab
- The starting number is the weapon's BS (or WS in melee) from its datasheet. It always shows the datasheet value
  and is not edited; changes come from modifiers.
- Below it, the modifiers: every applicable rule, each switched on or off as now, then "+ others".
- "+ others" offers the weapon rules not already listed (critical-hit rules such as extra hits and automatic wounds,
  among the others the engine knows) and four generic modifiers: +1 BS, −1 BS, +1 to hit, −1 to hit. As players
  read them, "+1 BS" makes BS one better (4+ becomes 3+) and "+1 to hit" adds one to the roll. The generic
  ones can be added more than once; each added one shows as a row that can be switched off or removed.
- The result line shows the final target, with the caps the rules set: hit-roll modifiers count at most ±1 in total;
  BS changes such as cover are not capped; the target stays between 2+ and 6+.
- A weapon that hits automatically shows "Hits automatically" in place of the starting number and dice.

### Wound tab
- The starting numbers are the weapon's S and the target's T from their datasheets (corrected if they were), giving
  the wound target from the core table. Like BS, they are not typed over.
- The same modifier list and "+ others", with the generic modifiers +1 S, −1 S, +1 T, −1 T, +1 to wound and −1 to
  wound ("+1 S" is one stronger, "+1 T" one tougher), and the wound rules not listed (critical wounds against a keyword, re-rolls, mortal wounds on critical
  wounds). S and T changes feed the table; wound-roll modifiers count at most ±1.

### Dice area (both tabs)
- Unrolled dice show as "d6" — as many as the step needs (the attacks on Hit, the wound rolls on Wound) — with a [+]
  that adds one. Tapping an unrolled die removes it. (A die rolled for a D3 shows "d3".)
- Roll rolls only the unrolled dice: a short rolling animation, then all dice slide into order by value.
- Rolled dice are coloured by result: gold for a critical, white for a success, grey for a failure.
- Dragging a rolled die back into the unrolled area turns it into "d6" again; the next Roll rolls it again. The log keeps
  the earlier value as a re-roll ("1→5"). This replaces the re-roll and drop modes.
- Below the dice, the next button carries the result on, as now ("3 wound rolls ▸", "2 saves ▸"); the tallies with
  their own − / + go.

## Non-goals
- The Save and Damage tabs (Save comes next, once these are right).
- Changing the engine's rules: the modifiers, caps and critical rules work as today; this is how the card shows and
  sets them.
- The AI's tools.

## Approaches
1. **Rebuild the Hit and Wound views on the current engine (chosen).** The engine already works out every step from
   the dice, the conditions switched on and the player's overrides. The card changes how it draws them and how input
   reaches them: generic modifiers become conditions, the "?" area sets the dice count, dragging back marks a die for
   re-roll. Cheapest, and keeps the log and the AI unchanged.
2. **A new card from scratch.** Cleaner code, but it would redo the Save and Damage tabs, allocation and logging that
   work today.
3. **Keep the layout and only remove − / +.** Too small: it leaves the busy middle as it is.

## Answers from the review
- **Surplus dice.** When an upstream change (a re-rolled hit) leaves a step with more rolled dice than it needs, the
  surplus fade out as "extra" at the end of the row and don't count; the engine picks them as it does today.
- **The dice count.** Adding or removing unrolled dice overrides the count the engine works out, until that step's dice
  are rolled again.
- **Automatic results.** Auto-wounds (on Hit) and mortal wounds from critical wounds (on Wound) show as a small
  adjustable number on their tab, only when there are any, and the next button carries them on ("3 wound rolls + 1
  auto-wound ▸", "2 saves + 1 mortal ▸").
- **Re-rolls.** A re-roll rule switched on still re-rolls automatically when Roll is pressed. Dragging a die back
  re-rolls it once, as the rules allow; under snap shooting, which allows no re-rolls, it is refused with a note.
- **Weapons per model** comes from the loadout. When the models carry different numbers, the weapon line shows the
  total ("Lobba ×5") instead.
- **The Save tab** keeps today's controls until its own redesign.

## My calls (correct any)
- **A and dice Attacks.** The weapon line shows its A after the count ("Lobba ×3 · A 2"); A is a datasheet value
  (long press to correct). A dice A (D6) shows a "Roll attacks" button in the dice area first; its result fills the
  unrolled dice. (The Weapons tab, designed next, will take this over.)
- **Where corrections live.** In the game's state, keyed by datasheet and profile, so a saved game replays with them.
  "Update database" changes the database row; the private content repository stays the source for a full content
  reload, so a correction made there must also reach the repository (I fold them in when asked) or a reload undoes it.
- **Entering real dice.** Tapping a rolled die opens a 1-6 picker, for players who roll physical dice.
- **Dragging on a phone.** Dragging works by touch; holding a rolled die also sends it back, for when dragging is
  awkward.
- **Critical number.** "crit on 6" shows only when a rule changes it; a "critical hits on 5+" style option sits in
  "+ others". The typed hit and wound targets go: every change is a modifier.
- **Automatic wounds and extra hits** show in the next button ("3 wound rolls + 1 auto-wound ▸").

## Left to the builder
- The popup styling and how they stack.
- The animation timings (short: under half a second each).
- Field names for the generic modifiers' conditions.
