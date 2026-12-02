# Attack card: Weapons, Hit and Wound tabs, and datasheet corrections

## Intent

Shooting today runs through three screens: the target bar, a weapons list per target, then a busy attack card full
of − / + buttons, typed boxes, tallies and re-roll and drop modes. This redesign makes it one card that tells one
short story per tab: which weapons fire at what, then for each weapon the starting number, the rules that change it,
the dice, and the button that carries the result on. Full information and control stay; the clutter goes.

It covers a new Weapons tab (choosing which weapons fire at which targets, which is where the number of attacks comes
from), the Hit and Wound tabs, and a way to correct a wrong datasheet value. The Save tab follows once these are
right; the Damage tab is unchanged for now.

Changing the attack and correcting the datasheet are different things. A rule or the situation changes this attack,
through modifiers. A wrong datasheet value is corrected once, and stays corrected for the game. Nothing on the card is
typed over.

## Goals

### The flow
1. Double-tap the attacking unit and tap its targets on the board, as now.
2. The card opens on the **Weapons** tab, with every weapon in "No target"; the player drags each one that fires onto
   its target.
3. **Shoot** (enabled once any weapon is on a target) puts a Shoot button on each target with weapons. Picking a target, and then one
   kind of weapon if it was given several, rolls any dice for the number of attacks; the total becomes an
   "N attacks ▸" button that opens the **Hit** tab.
4. Hit, Wound, Save and Damage resolve that weapon at that target. When its damage is applied the card returns to the
   Weapons tab, with that weapon done, until every placed weapon has fired.

The Fight phase works the same way with melee weapons, the targets being the enemy units it is engaged with.

### Weapons tab
```text
[ No target                                   ]
  Rifle 2 2 2 2 2 2   Heavy rifle 3   Launcher 1   Flamer d6
[ Scouts                 ]  [ Tank           ]
                         [ Shoot ]
```
- One area per chosen target, plus "No target", where every weapon starts. A weapon left there doesn't fire (to avoid
  a Hazardous roll, say, or because it has no eligible target).
- Each weapon is a label showing its attacks: 2, 6, d3, d6+3. The player drags the ones that fire onto a target, and
  can drag them back. A label can only be dropped on a target the weapon can reach (in range, and seen by the model carrying it);
  elsewhere it is refused with the reason.
- With a weapon that can pick out characters (Precision), the target's character models appear as their own areas.
- Shoot is greyed until at least one weapon is on a target.

### Everything named opens its definition
- Tapping the attacking unit or a target opens its datasheet.
- Tapping a weapon opens a weapon popup: its profile (range, A, BS or WS, S, AP, D) and its keywords.
- Tapping a keyword (BLAST) or a rule opens its definition, and keywords inside a definition open theirs in turn.
- Popups stack over the card. Closing them returns to the card exactly as it was.

### Correcting a datasheet
- Datasheet values (BS or WS, A, S, AP, D, T, Sv, invulnerable save, W) show as plain values. A long press on one
  opens a small "Correct datasheet" dialog: the value, a field to correct it, and the datasheet and profile it belongs
  to (the Mortar's S on the Gun truck datasheet; the Field Guns model's T).
- Saving corrects that datasheet for the rest of this game: every unit using it, both players' cards and the AI see
  the corrected value. The corrections are listed with the game and can be undone there.
- "Update database" also writes the correction to the shared datasheets, so later games get it. Only the content's
  owner (the app's owner) sees this button.

### Header (Hit and Wound)
```text
Gun truck ×2   vs.   Field Guns 1        <- unit large; target in its player's colour
Mortar ×3                              <- weapons per model
```
- "×N" after the unit is how many of its models fire this weapon at this target; after the weapon, how many each
  carries. Neither shows when it is 1. Both come from the Weapons tab. When the models carry different numbers, the
  weapon line shows the total ("Mortar ×5").
- No − / + buttons and no typed numbers anywhere on the card.

### Hit tab
- The starting number is the weapon's BS (or WS in melee) from its datasheet (corrected if it was).
- Below it, the modifiers: every applicable rule, each switched on or off as now, then "+ others".
- "+ others" offers the weapon rules not already listed (critical-hit rules such as extra hits and automatic wounds,
  and the others the engine knows) and four generic modifiers: +1 BS, −1 BS, +1 to hit, −1 to hit. "+1 BS" makes BS
  one better (4+ becomes 3+); "+1 to hit" adds one to the roll. The generic ones can be added more than once; each
  shows as a row that can be switched off or removed.
- The result line shows the final target, with the caps the rules set: hit-roll modifiers count at most ±1 in total;
  BS changes such as cover are not capped; the target stays between 2+ and 6+.
- A weapon that hits automatically shows "Hits automatically" in place of the starting number and dice.

### Wound tab
- The starting numbers are the weapon's S and the target's T from their datasheets, giving the wound target from the
  core table.
- The same modifier list and "+ others", with the generic modifiers +1 S, −1 S, +1 T, −1 T, +1 to wound and −1 to
  wound ("+1 S" one stronger, "+1 T" one tougher), and the wound rules not listed (critical wounds against a keyword,
  re-rolls, mortal wounds on critical wounds). S and T changes feed the table; wound-roll modifiers count at most ±1.

### Dice area (Hit and Wound)
- Unrolled dice show as "d6", as many as the step needs (the attacks on Hit, the wound rolls on Wound), with a [+]
  that adds one. Tapping an unrolled die removes it.
- Roll rolls only the unrolled dice: a short rolling animation, then all dice slide into order by value.
- Rolled dice are coloured by result: gold for a critical, white for a success, grey for a failure.
- Dragging a rolled die back into the unrolled area turns it into "d6" again; the next Roll rolls it again. The log
  keeps the earlier value as a re-roll ("1→5"). This replaces the re-roll and drop modes.
- The next button carries the result on ("3 wound rolls ▸", "3 wound rolls + 1 auto-wound ▸", "2 saves + 1 mortal ▸");
  the tallies go.

## Non-goals
- The Save and Damage tabs (Save comes next, once these are right; until then it keeps today's controls).
- Changing the engine's rules: the modifiers, caps and critical rules work as today; this is how the card shows and
  sets them.
- The AI's tools.
- Tracking a game played with physical dice. That will come later, probably as choosing results rather than entering
  dice; for now the card rolls its own dice.

## Approaches
1. **Rebuild the card's views on the current engine (chosen).** The engine already works out every step from the dice,
   the conditions switched on and the player's overrides, and already knows each model's weapons, range and sight
   (the current weapons list uses them). The card changes how it draws them and how input reaches them: the Weapons
   tab sets each weapon's models and target, generic modifiers become conditions, the unrolled area sets the dice
   count, dragging back marks a die for re-roll. The log, allocation and the AI stay as they are.
2. **A new card from scratch.** Cleaner code, but it would redo the Save and Damage tabs, allocation and logging that
   work today.
3. **Keep today's screens and only declutter the attack card.** Leaves the three-screen flow and the attack count
   outside the card, which is what this design exists to fix.

## Settled in review
- **Surplus dice.** When an upstream change (a re-rolled hit) leaves a step with more rolled dice than it needs, the
  surplus fade out as "extra" at the end of the row and don't count; the engine picks them as it does today.
- **The dice count.** Adding or removing unrolled dice overrides the count the engine works out, until an earlier step's
  dice are rolled again.
- **Re-rolls.** A re-roll rule switched on still re-rolls automatically when Roll is pressed. Dragging a die back
  re-rolls it once, as the rules allow; under snap shooting, which allows no re-rolls, it is refused with a note.

## My calls (correct any)
- **Labels on the Weapons tab.** One label per weapon kind per model ("Rifle 2" six times for six troopers), so a unit can
  split its fire; a long press on a label sends all of that kind together.
- **Where corrections live.** In the game's state, keyed by datasheet and profile, so a saved game replays with them.
  "Update database" changes the database row; the private content repository stays the source for a full content
  reload, so a correction must also reach the repository (I fold them in when asked) or a reload undoes it.
- **Dragging on a phone.** Dragging works by touch; holding a rolled die also sends it back.
- **Critical number.** "crit on 6" shows only when a rule changes it; a "critical hits on 5+" option sits in
  "+ others".

## Left to the builder
- The popup styling and how they stack.
- The animation timings (short: under half a second each).
- Field names for the generic modifiers' conditions and the Weapons tab's state.
