# Muster: choosing armies and the map at the table

## Intent

A game is played by two players at one table, or by one person playing both sides. Choosing the armies and the
battlefield is part of the game, so it happens at the table, as the first phase, the way deployment does: each player
brings their army, both watch the map being rolled, and then the battle is set. Once deployment begins, those choices
are fixed, and the game's history starts there.

## Goals

- A new game opens in a **Muster** phase, before the deployment roll-off, shown in the phase bar like every other phase.
- Each side picks its army in Muster: one of the player's saved armies, or a pasted list (which is also saved).
  Either player can act for either side; one person can play both.
- The map:
  - **Preset:** a map chosen when the game was created is used as is.
  - **From the army lists** (the default at creation): once both armies are in, the maps for the two lists'
    dispositions are offered (one pair, variants A, B and C) and the players **roll for it at the table**: a D3, shown
    like the roll-off, names the variant. The roll can be made with real dice and entered instead.
  - **No applicable map** (a list names no disposition, or the pair has no verified map): either player picks one
    from the full list of maps, or the plain board.
- "Muster done" is available once both armies and the map are set. It leads into the existing roll-off for attacker
  and defender.
- After Muster, the armies, the map, the dispositions, the detachments and the army names are **read only**, for the
  app and for the AI alike: the engine refuses those changes. The Army sheet shows the lists without re-import, and the
  Layout box under Games is gone.
- **No record of Muster.** Saves during Muster keep the game but write no history. The game's first history record is
  the start of deployment (a full copy: armies, map, and how the map was chosen). Undo, replay and the AI's event feed
  begin there; nothing undoes back into Muster.

## Non-goals

- Custom maps by alternate placement of areas and features. That will be a later mode of Muster; the map choice is
  kept as one record (`how`: preset, rolled, picked) so a `custom` kind can join it.
- Accounts per player. Both sides are played from the signed-in account, as now.

## Anti-goals

- Choices that can drift during the battle (a re-import or map change after deployment starts).
- Muster steps showing up in undo, replay or the AI's event feed.

## Approaches

1. **Muster as a stage of the game state, saved without history (chosen).** The engine gains a muster stage (before
   `setup.deploying`), its actions (pick army, set map, roll map, finish muster) and the lock. Saving during Muster uses
   a new database call that updates the game but writes no history record, refused once the stored game is past
   Muster; finishing Muster is an ordinary save, and as the first record it is a full copy.
2. Muster as a dialog before the game exists, creating the game only when done. No database change, but it isn't at
   the table, can't be resumed, and the AI can't see it. Rejected: it breaks "just like the other phases".
3. Save Muster with history and delete those records when it ends. Rejected: deleting is what the database connector
   can't do reliably, and it leaves a window where undo reaches into Muster.

## Decided

- Default map choice at game creation: "From the army lists". Plain board and specific maps remain choices.
- The map roll is visible to both players and logged as part of the muster record carried into deployment.
- New-game options: "Same armies, from the start" opens Muster with both armies filled in (the map is chosen again);
  "Same armies and deployment" and "Copy this table" skip Muster and keep their map.

## Left to the builder

- The phase-bar layout of the Muster panel, following the deployment panel's style.
- How the AI opponent takes part: at minimum `get_turn_brief` reports the Muster stage and what is missing, and the
  engine's lock applies to its proposals. Picking its own army from the player's saved armies is a possible extension.
- The revision number during Muster: it may advance (other tabs then reload) without a history record; history code
  must accept a first record whose revision is above 1.
