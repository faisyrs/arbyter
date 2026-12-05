# Auto-fix on release

## Intent

Every drag that ends a move should leave the models somewhere they may stand, without the player opening Fix Unit.
Small mistakes (a base clipping a wall or another base, a model a hair out of coherency) get tidied as the player lets
go. Anything bigger is left as the player put it, with the warnings layer showing what is wrong.

## Rules (as Mike stated them)

- Who gives way, in order:
  1. Terrain never moves.
  2. The model or unit just moved keeps its place. It is nudged only off terrain, the board edge, other units, or
     engagement it may not end in.
  3. The player's other units never move.
  4. The moved model's own unit makes room around it.
- The fix never breaks coherency, the move's allowance, or engagement: it never nudges a unit into engagement, except on
  a charge and other moves tagged as allowing it; and never out of engagement, except on a Fall Back.
- It keeps to disembark, arrival and deployment limits: these are already in Fix Unit.

## Decided (my defaults, for Mike to confirm or change)

1. **When.** On releasing any drag that moves a unit or a model: unit mode, model mode, placement drags and rotation.
   It does not run on undo, replay, or a unit the player may not move now.
2. **Skip.** Holding Ctrl as you release skips it. A setting under Settings, "Tidy models after a move", is on by
   default, so it can be turned off on a tablet.
3. **Only full solutions.** If the fix finds an arrangement with nothing wrong, it is applied. Otherwise nothing changes
   and the warnings layer shows the problems as now. There is no sheet or prompt on release.
4. **Feedback.** A toast, "Tidied: N models nudged", with Undo. A drag that needed nothing shows no toast.
5. **One undo step.** The drag and its fix are one undo step. Undo returns the models to where they were before the drag;
   the toast's Undo keeps the drag and drops only the fix.
6. **Routes.** A nudge extends the moved models' routes with a short leg, as Fix Unit does now, and the move is costed
   with it.
7. **The AI.** The AI's proposed moves are tidied by default (`tidy`, default true, on `propose_move` and on the moves in
   `propose_changes`), using the same engine function with the same priority: the AI's chosen spots are kept where they
   are legal. The proposal reports which models were nudged; a full solution only, as for the player. `tidy: false`
   proposes the positions exactly as given.

## Advance rolls (Mike, same conversation)

8. **The roll shows with the move.** After an Advance, the move readout reads "Advance 6″ + 4″ = 10″" (the unit's Move
   and the roll), not just the total.
9. **Double-tap the readout for a menu:**
   - **Re-roll:** rolls again, and the new roll stands.
     - The menu names the rule that allows it, when a rule of the unit, its army or detachment re-rolls Advance rolls
       (found from the rule's text through the tagger, as other rules are).
     - Without such a rule, it reads "Re-roll (1 CP stratagem)" and spends the CP through the stratagem log.
     - A roll that was already re-rolled can't be re-rolled.
     - The log shows the roll before and after, as attack re-rolls do.
   - **Enter the roll:** for real dice.
   - **Cancel the Advance:** back to a normal move.
   This replaces undoing the Advance and rolling again.
10. **The AI's Advance rolls.**
    - When the AI leaves out `roll`, the server rolls the die. The AI may still give a roll when it rolled real dice
      for the player.
    - The turn brief lists, per unit, the rules that allow an Advance re-roll.
    - The AI may ask for one with `reroll: true`.
    - The proposal shows both rolls.
11. **The AI moves further.**
    - The turn brief's movement guidance tells the AI to Advance when a unit's goal is beyond its Move, or when the way
      there is through terrain. It also tells it to check for re-rolls first.
    - `propose_move` reports, for a move that falls short, how far the unit got and what stopped it: allowance, terrain
      or models. The AI can then Advance, or take a shorter goal.

## How the priority works

Fix Unit gains a `keep` option: the models that hold their place.
- In unit mode, `keep` is the whole moved unit, and its attached units move with it.
- In model mode, `keep` is the dragged model.

The push-apart already never moves terrain or other units. Kept models get a weight: in a pair that overlaps, the
unkept model goes the whole way. A kept model moves only when it is blocked itself (terrain, edge, another unit,
illegal engagement); then it takes the nearest free spot, as now. Coherency pulls move only unkept models first, and a
kept model only when no unkept arrangement works.

## Non-goals

- Fixing other units than the one moved.
- A prompt when no full solution exists: Fix Unit in the menu still offers "Keep best try".
