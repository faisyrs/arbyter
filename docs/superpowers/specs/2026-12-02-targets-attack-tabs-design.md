# Attack card: Targets and Attack tabs, fired results, and zero-result steps

## Intent

Shooting a unit takes too many taps, and work already done is hard to get back to. Today the Weapons tab mixes two
jobs (placing weapons, then firing them through a Shoot button and a weapon choice), a unit that has shot can't be
reopened, and a fired weapon can't be looked at again. This change splits the Weapons tab into two tabs with one job
each, makes firing one tap, lets the player reopen what has been fired, and makes the steps after a roll with no
successes clear rather than stuck.

## Goals

### Tabs
The strip becomes `Targets | Attack | Hit | Wound | Save | Damage`.

- **Targets** is today's dragging screen: groups, long press to split or regroup, areas that fill the free space. Its
  bottom button is "Attack ▸". A "Retarget" link picks new targets on the board.
- **Attack** shows the same areas, but labels don't drag. Each target's labels of one weapon (and one Precision
  character) always combine into a single group, so they attack together; on opening the tab, split labels slide
  together into that group (a short animation). Tapping a group fires it: no Shoot buttons and no "Which weapon?" step.
  - A fixed number of attacks goes straight to the Hit tab.
  - A random number rolls first and shows "Flamer (3 + 5) 8 attacks ▸" so the roll is seen; the button opens Hit.
  - The bottom button is "Done ✓" once every placed weapon has fired.
- From Hit to Damage, the Targets and Attack tabs are live: going back keeps the attack unapplied and pending, as now,
  so it reopens where it was.

### Invalid targets are allowed, with a warning
A weapon can be dropped on any target. When the engine thinks the placement breaks the rules (out of range, not
seen, not engaged, a character area without Precision, or a second profile of the same weapon on one model, since a
model uses one profile at a time), the label turns orange and a toast says "Invalid target: out of range" (or the
other reason). It still fires: the rules data or the positions may be wrong, or the player may be copying a real game.

### The Attacks step
The number of attacks gets its own step before Hit, so it can be changed like the others: the weapon's A and how many
fire, the rules that change it (Blast and half range as fixed rows), "+ others" with +1 A, −1 A, +1 attack and −1 attack
(adding "+1 attack" again raises the same row: "+6 attacks"), the attack dice for a random A (rolled there; a die can
be sent back to roll again), and "= N attacks". Tapping a weapon on the Shoot tab opens the card here. The
weapon-picking tab takes the phase's verb, so the strip reads `Targets | Shoot | Attacks | Hit | Wound | Save | Damage`
(`Fight` in the Fight phase).

### Reopening what has been fired
- **A unit that has shot this phase**: double-tapping it opens its card on the Attack tab, with its placements and
  fired (✓) groups as they were. The card is kept per unit for the phase (today only the last unit's is kept).
- **A fired (✓) group**: tapping it opens that attack's card with its dice and results; every tab can be viewed. It is
  read-only, with the note "Applied: use Undo to change it."
- After a page reload these are gone, and double-tap starts targeting as usual.

### Steps with nothing to roll
- When every hit roll misses, the button still goes to the Wound tab. It has no dice to roll; it says "No hits, so no
  wound rolls", shows the result (0 wounds) and its next button at once, and the player may still add dice with [+]
  (a rule they remembered, a mistake) before going on to Save.
- The Save tab works the same way with no wounds: "No wounds, so no saves", 0 injuries, [+] to add dice.

### Undo on the card
- An undo icon button (↶) sits in the card's header, from Hit to Damage, while the attack is not yet applied.
- Each tap takes back the last change to this attack: a roll, a die added, removed or sent back, a rule or modifier
  switched, an allocation choice, or a move from one step to the next. Undo goes back step by step to the attack as
  it was when fired from the Attack tab; the button is greyed when there is nothing left to take back.
- The dice taken back are gone (as if never rolled); the game log keeps only what was applied.
- Once the attack is applied the button no longer shows: the game's own Undo takes back the applied result.
- The history belongs to the attack: going back to the Attack tab and reopening the pending attack keeps it.

### Damage shown when choosing models
In the bar for choosing which models take damage, and the bar for ordering groups, a model with more than one wound
shows its wounds ("3 · 2/3W"), and a damaged model is highlighted.

### Words: injuries and casualties
- An **injury** is a failed save (or a mortal wound): one hit that gets through, carrying the weapon's Damage. The card
  says "4 injuries" where it says "4 unsaved" today, and "Damage 4 per injury".
- A **casualty** is a model reduced to 0 wounds, as the app already uses the word for removed models.
- So the Damage tab reads, for 4 failed saves from a Damage 4 weapon: "4 injuries × 4 = 16 damage → 2 casualties".
- "Damaged" stays the datasheet ability (a penalty below a number of wounds) and isn't used for anything else.

## Non-goals
- Changing an applied attack other than through Undo.
- Keeping fired results across a reload (it would mean saving every attack's dice in the game).
- The Save tab redesign, and tracking physical dice.

## Approaches
1. **Two tabs over the one Weapons state (chosen).** The Targets and Attack tabs draw the same placements and groups;
   the Attack tab draws them combined and makes a tap fire. The kept state moves from one "current" card to one per
   unit per phase, and each applied attack stays in it so its card can be shown again.
2. **Attack mode as a toggle on one tab (today's design, with the Shoot buttons removed).** Fewer changes, but the
   two jobs stay mixed on one tab, which is what the user asked to separate.
3. **Rebuild fired results from the game log.** Would survive a reload, but the log keeps text and dice, not the
   conditions and choices that made the card; showing it faithfully means storing the attack anyway.

## My calls (correct any)
- Tapping a group in the Attack tab fires that weapon at that target as one attack, including any split labels of it
  on that target (they were combined).
- Wording: "injury" for an unsaved wound, "casualty" for a model reduced to 0 wounds (the second option offered).
- The combine animation is a slide of each split label into the group's place, under half a second.

## Left to the builder
- Animation details, and how the read-only card looks (greyed controls or hidden ones).
- Where the kept per-unit cards live, and when a new phase clears them.
