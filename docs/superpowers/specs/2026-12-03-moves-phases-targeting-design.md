# Moves, phases and targeting

## Why

The table should behave the way a game is played across a real table, with less fiddling:

- Models have to go around walls and enemy units. Today a move is one straight line from where the unit started, so a move around a corner looks too long, and nothing checks the path.
- Units can be dragged at any time. Taps meant for something else move units by accident, and it's never clear which move is being measured.
- Shooting takes a double-tap to start choosing targets, and the double-tap is easy to miss on a tablet.
- Players correct the board to match what they said they intended ("play by intent"). For example: "I moved them so they're hidden", when the models don't quite hide. Doing that today means going back a phase through a confirmation dialog.

Full information and control matter more than automation. The board shows problems but never blocks the player.

## Goals

1. **Tap targeting and engagement highlight.** Shooting targets are picked by tapping. Enemies within 2″ of the selected unit are highlighted on the map.
2. **Moving follows the phase.** Swiping the turn button changes phase. Going back is a correction visit. Any other move uses "Move…" from the hold menu.
3. **Routed moves.** A move can have several straight legs. The cost, the terrain checks, the enemy checks and the move type are shown in a readout, with exceptions from rules.

These are built and shipped in this order, and each part is usable on its own.

## Non-goals

- No automatic pathfinding. The player draws the route, and "Tidy route" only removes corners.
- The rules are not enforced. Every check is a warning.
- The Fight attack dialog does not change: it already lists the eligible targets.
- Model facing: round bases have none, and vehicles rotate as they do now.

## Anti-goals (a failure even if it works)

- A plain repositioning drag needs any extra step. A multi-leg move must never be the default cost of a simple move.
- Going back a phase rewinds or loses anything.
- The AI opponent measures or checks moves differently from the board.

## Constraints

- The engine (`js/engine/*`, public entry `js/engine.js`) holds the game logic, and it is shared by the browser and the MCP server. Routes, cost, checks and correction visits live there. The board (`index.html`, `js/hud.js`) only draws and collects input.
- It must work on a tablet (touch: tap, hold, drag, swipe) and with a mouse and keyboard.
- The public repo holds no content names (`test/names.test.js`). Rules for specific units come from the content data in gdb-data, as tags.
- Engine behaviour gets tests in `test/engine.test.js`; MCP behaviour gets them in `test/mcp.harness.test.js`. `MCP.md` is kept accurate.

## Approaches considered

- **A. Rules in the shared engine, built in three parts (chosen).** Routes, cost, sweep checks and correction visits are engine state and functions, read by both the board and the MCP server. The AI's proposed moves carry corners and are checked the same way. This costs more up front, because the engine needs a swept-base test.
- **B. Board-only routes.** Faster, but the AI would measure differently and couldn't propose a route around a wall. Rejected by the anti-goal above.
- **C. Each leg saved as its own move.** No new route concept, but undo and the log get noisy, and the cost rule needs the legs regrouped anyway. Rejected.

## Part 1: Tap targeting and engagement highlight

### Shooting

The double-tap to start targeting goes away. In the Shooting phase:

```text
 tap own unit        -> it is the attacker (selected)
 tap enemy A         -> target A          [Shoot]
 tap enemy B         -> targets A, B
 tap B again (last)  -> Shoot (opens the shooting card)
 tap A (not last)    -> A removed
 tap a friendly unit -> targets cleared; it becomes the attacker
```

- **One target:** tapping it again shoots. It doesn't remove it.
- **"Last":** the most recently added target.
- **An enemy that isn't an eligible target** (not visible, or out of range): it isn't added, and a toast gives the reason.
- **A unit that has already shot this phase:** selecting it shows its targets, and tapping one of them reopens its card. This replaces today's double-tap to reopen.
- **Hold:** holding any unit still opens the unit menu.
- **Clearing:** a tap on empty board pans and keeps the targets. Escape clears the targets.
- **Visible controls:** the target bar keeps a Shoot button and a clear (✕) button, for mouse users and for anyone who doesn't know the shortcut.
- **Shooting outside the Shooting phase** (Overwatch and abilities, often in the opponent's turn): it starts from the hold menu with "Shoot…", and then uses the same tap flow.
- **Which side counts as friendly:** the attacker's side. In the Shooting phase, tapping an enemy with no attacker selected just selects it, for inspection.

### Engagement highlight

- **When a unit is selected, in any phase:** every enemy unit with any model within 2″ (`ENGAGEMENT_RANGE`) of any model of the selected unit is highlighted.
- **While dragging, charges included:** the highlight is recalculated live from the models' current positions.
- **In model mode:** the highlight still uses the whole unit.
- **Distance:** the same base-to-base distance the engine uses for engagement elsewhere.

## Part 2: Moving follows the phase

### Who can be dragged

| Phase | Units a drag moves |
|---|---|
| Deployment | as now |
| Movement | the active side's units |
| Charge | units that have declared a charge |
| Fight | either side's units (Pile In, Consolidate) |
| Command, Shooting | none |

In a phase where a unit can't be dragged, a drag on it pans the board.

### "Move…" in the hold menu

"Move…" starts one move with its type chosen: Normal, Advance, Fall Back, Charge, Pile In, Consolidate, Surge, Reactive or Other. It works in any phase and on either side's units. It is a new move, measured from where the unit is when it starts, with the allowance the player enters, or the unit's Move characteristic for Normal moves. Once Part 3 lands, it uses routes and checks like any other move.

### Rotating while dragging

- **Mouse and keyboard:** while a drag is held, holding Shift turns the unit (or, in model mode, the model) about its centre to follow the pointer, without moving it. Letting go of Shift moves it again from where it now stands. The scroll wheel also turns it, 15° a notch (1° with Shift). With no drag, the wheel zooms as before.
- **Unit or Model mode:** Caps Lock switches between them. With a mouse, the pointer over a model lights that model in Model mode, or every model of its unit in Unit mode. On a touch screen, Unit mode outlines the models of a unit of two or more in the army's tint; a single model, or a unit down to one, keeps the plain outline.
- **Touch:** a second finger put down during a drag switches to turning. Twisting the two fingers turns the unit. Lifting the second finger goes back to dragging. A pinch-zoom no longer interrupts a drag; Undo backs a drag out.
- **A unit and its attached leader** turn together, about the centre of all their models.
- **Cost:** a turn moves models, and they're measured like any other move, from where they started. A turn that would take a model past its allowance doesn't happen.

### Changing phase by swiping the turn button

- **Swipe right** on the turn button ("R2 · P1 · Shooting") goes to the next phase. **Swipe left** goes back. A tap still opens the log.
- **With a mouse,** the scroll wheel over the button does the same. Keyboard: `]` goes forward and `[` goes back, when no text field has focus.
- **Going forward by swipe** runs the same steps as the Next button: the coherency prompt, the objectives page, effects expiring and the rule prompts.
- **Feedback:** the button shows the new phase as soon as the finger lifts, with a short toast.

### Going back is a correction visit

Going back is not undo. It is for fixing mistakes and for nudging the board to match what was intended.

- **Going back** (swipe left or ◂) asks for no confirmation, and nothing is rewound. The game state records a correction visit: the phase you're visiting and the phase you came from.
- **The bar during a visit** reads `Correcting Movement · return to Shooting ▸`. The return button, or a swipe right, goes straight back to the phase you came from, skipping the phases between.
- **During a visit,** a unit's move continues from where it started in that phase and shares the same allowance. A unit that moved 5.8″ of 6″ can be nudged 0.2″, not given a fresh 6″. Its move type and checks are as they were.
- **Returning** runs no start-of-phase steps: no coherency prompt, no objectives page, no CP, nothing expires, no rule prompts.
- **Going back further** (from Fight to Movement) works the same way. Anything already resolved in later phases, like shots fired or charges rolled, stays as it is.
- **The log** records a correction as "Unit A adjusted 0.3″ (correction)". The MCP event feed carries the same line, so the AI sees it as a correction, not a new move.
- **Going back in the board's normal flow** is a visit too. Today's ◂ button behaves like a swipe left.
- **During a visit, the game really is in the visited phase** (as today's ◂ does), with a marker saying a visit is in progress and where it came from. Everything that phase allows works: the drag table, targets, stratagems, the turn brief. A forgotten shot or move can be made, because correcting a mistake may need that. The MCP turn brief and readme say a correction visit is in progress, and the AI may propose as normal. *(builder's call)*
- **What a visit measures:** for the current turn and the one before it, the engine keeps a record of how far each unit moved in each phase, and with what move type. A nudge during a visit is measured straight from where the unit stands now. Its cost is the recorded distance for that phase plus the nudge. Example: Unit A moved 5.8″ in Movement, then charged and piled in. Visiting Movement allows a 0.2″ nudge from where they stand now. Later moves are not replayed. Without a record (an older save, or more than a turn back), the readout shows only the nudge's length. *(builder's call)*
- **How far back:** visits reach as far as ◂ does today, into the previous turn included. *(builder's call)*

## Part 3: Routed moves

### Drawing a route

- **A drag records the path** the finger or mouse actually takes, shown as a faint trail while dragging.
- **On release, the path is tidied automatically.** A corner stays only where cutting it would make a leg illegal (crossing a wall or an enemy base the model can't cross). With nothing in the way, a plain drag becomes one straight leg, as today.
- **Tidying uses only points on the drawn path,** so a wide route around a wall costs what was drawn.
- **Tidying is a forward greedy over the drawn points:** from the last kept point it extends the leg while the next leg stays legal, and keeps the previous point as a corner when it stops. Drawn points closer than 0.25″ to the last kept one are dropped first. A corner stays only if removing it adds a problem, and each wall and each enemy unit counts as its own problem, so a corner is not dropped for trading one wall for another. *(builder's call)*
- **The drag still stops at the straight-line allowance.** A route that costs more than the allowance is a warning in the readout, not a stop. *(builder's call)*
- **Each model's route** is drawn faintly from where it started the move: legs in the unit's colour, and corners as small dots.
- **One move per unit per phase:** dragging a unit again in the same phase extends its route, and the whole route is tidied again. Drawing back along the path therefore removes corners. The same allowance applies. Selecting other units in between changes nothing. A fresh allowance needs "Move…" (a new move) or the next turn. *(builder's call, from the anti-goal: a plain drag never needs an extra step)*
- **Routes are kept per model.** Dragging again in the phase, or an AI move of the same unit, extends each model's route. Going back a phase shows the earlier route for display only; a correction made there is measured on its own, from where the visit began. *(builder's call)*
- **Model mode** does the same for a single model's route.
- **Turning mid-drag** (Part 2) swings models along an arc, and their routes include it. A model's cost is still the straight line from its start whenever that line is legal.

### Cost

For each model, the cost is the straight line from its start if that line is legal (crosses nothing it may not cross), and otherwise the length of its route. The unit's cost is the largest of its models' costs. The readout shows which was used.

### Checks (shown, never blocking)

| Check | Applies to |
|---|---|
| Ends within 2″ of an enemy unit | Normal, Advance, Fall Back (not Charge, Pile In, Consolidate, Surge) |
| A leg passes through an enemy model's base | all moves, unless a rule allows it |
| A leg crosses a dense terrain wall | models without a keyword in `CROSS_DENSE` |
| A leg crosses a solid terrain wall | models without a keyword in `CROSS_SOLID` or FLY (today's `canCrossSolid`) |
| Ends on terrain it can't end on | all moves (today's `terrainMoveIssues`) |
| Cost over the allowance | all moves |

- **Pass-through test:** each model's base is swept along each of its legs, and the swept shape is tested against enemy bases and terrain walls. The engine owns this sweep.
- **Sweep detail:** the base is inset by 0.05″ on every side before it is swept, so touching is not passing through. A leg whose ends differ in angle is tested in steps of at most 5°, so a hull's corners swinging out during a turn are caught. *(builder's call)*
- **How a problem shows:** the offending leg turns red, the end spot gets a red ring, and a line in the readout says why.
- **Fall Back:** it may end outside 2″ only. Passing through enemies is still a problem unless a rule allows it.

### Readout

```text
 Unit A · Move 6" · used 5.1" (route, 3 legs) · 0.9" left
   ! leg 2 crosses a dense wall (Unit A can climb: ok)
   ! model 7 ends within 2" of Unit B
                              [Tidy route]  [Rules: Normal move v]
```

"Tidy route" removes every corner it can, from the first to the last, keeping a corner only if removing it would make a leg illegal.

### Move type

The move type comes from the game state:

- **Movement phase:** Normal; Advance after the Advance roll; Fall Back if the unit starts within 2″ of an enemy.
- **Charge phase:** Charge, once declared.
- **Fight phase:** Pile In or Consolidate.
- **Started from "Move…":** the type chosen there.

The chip in the readout shows the type, and tapping it changes it. The chosen type is kept for the rest of the move, through Back to start, and cleared when the next move starts. *(builder's call)*

### Back to start

The hold menu has "Back to start", and Backspace does the same: it returns the unit (or, in Model mode, the hovered model) to where its current move began, so a charge can be redone, and the move drops from the log. *(builder's call)*

### Exceptions from rules

These work like the attack card:

- **Rules the board can check** are applied and named in the readout. For example, a unit whose rules let it move through enemy models when charging has the pass-through check lifted for Charge moves, and the readout says which rule did it.
- **Rules it can't check** appear as reminders with a tick box. Ticking one applies its lift for that move; ticks are kept through Back to start and cleared when the next move starts. *(builder's call)*
- **Source:** rules are matched by tags on the content's rule text, through the engine's tagger. The tags say which check a rule lifts and for which move types. There are no special cases in code.
- **The tag group is `lifts`,** a list of strings `"<check>"` or `"<check>:<move type>"`. The checks that can be lifted are `pass_models`, `cross_dense`, `cross_solid` and `end_engaged`. Content may state lifts explicitly, as a fourth element of an ability row or a `lifts` field on a rule; explicit tags are merged with those derived from the text. *(builder's call)*
- **Part 3 includes the content work:** the tag scheme in arbyter, plus tags in the private gdb-data repo for every rule in the two current armies that changes these checks. Keyword rules (FLY, and the `CROSS_DENSE` and `CROSS_SOLID` lists) stay keyword rules. *(builder's call)*

### The AI opponent

- MCP move proposals (`propose_move` and the move op of `propose_changes`) may carry corners: per unit, or per model in model mode.
- They are measured and checked with the same engine functions, and the issues are returned with the proposal.
- The event feed reports a move's cost and its type.

## What's left to the builder

- Data shapes for routes and correction visits in the game state. They must survive save and load, and old saves without them must still load.
- How to read the swipe and wheel gestures, and their thresholds.
- How the highlight, the route drawing and the red marks look, within the board's existing style.
- The sweep geometry, as long as it is exact enough to treat touching as not passing through (the same tolerance spirit as sight).
- How the AI's per-model corners are written in the MCP input.
