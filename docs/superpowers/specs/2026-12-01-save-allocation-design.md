# Saves and allocation on the attack card

## Intent

The attack card resolves saves and damage the way core rules 05.03 and 05.04 do, inside the card, rather than
handing the player a casualty bar after the dice. The goal is a playable game: automation where the rules leave no
choice, and full information and control where they do. Ease of use matters more than automating everything.

## The rules, as the engine applies them (paraphrase of 05.03 and 05.04, official rules app)

1. **Groups.** Every CHARACTER model in the target unit is a group of its own. All the other models with the same
   W, Sv and InSv form one group.
2. **Allocation order.** The defender declares the order, under three constraints:
   - a non-CHARACTER group that has a wounded model goes first;
   - no CHARACTER group comes before a non-CHARACTER group;
   - CHARACTER groups with a wounded model come before CHARACTER groups without one.
3. **Save rolls.** One D6 for each attack that wounded, all rolled together.
4. **Resolving.** The rolls are resolved one at a time, from the lowest result to the highest. Each is allocated to
   the current allocation group, which is the first group in the order that still has a living model. The attack
   fails (is saved) when the roll modified by AP reaches the group's Sv, or the unmodified roll reaches its InSv.
   Otherwise it inflicts damage on a model of that group. When the group's last model is destroyed, the next group
   becomes current for the rolls still to resolve.
5. **Damage.** A failed save inflicts the weapon's Damage on the model it was allocated to. Ignore-wounds rolls are made
   here, per wound. Destroyed models stay on the table until the attacking unit's attacks are resolved.
6. **Precision** is left as it is today: the attacker may make a visible character's group the current allocation
   group.

Given an order and the dice, nothing is left to choose, so the engine can do steps 1, 3, 4 and 5. Only the order
(step 2) is the defender's choice.

## Goals

- **Groups on the Save step.** The Save step lists the target's groups in allocation order. Each row shows the
  group's name and model count, its W, its save target against this weapon (for example "Sv 3+, AP -1 → 4+" and
  "InSv 5+"), and how many wounds it has lost.
- **Order, with Auto.** The order starts as Auto. Auto is a legal order the way players usually soak attacks:
  a wounded non-CHARACTER group first, then the other non-CHARACTER groups unit by unit (the bodyguard's first, a
  unit's biggest group first, so a bodyguard with no save still screens a better-saved model), then the CHARACTER
  groups, wounded first. Save modifiers change armour saves only; an invulnerable save is never modified. "Change order" opens the standard model picker on the board. Tapping a model puts its group next.
  The picker refuses an order that breaks a constraint, and its Auto button restores the Auto order. "◂ Attack"
  returns to the card.
- **One roll, resolved lowest first.** "Roll N saves" rolls one die per wounding attack. The dice are then shown
  sorted from lowest to highest, each labelled with the group it went to and whether it was saved. A die can still be
  changed by tapping it, and re-rolls work as they do now.
- **Damage follows the groups.** With a fixed Damage, the card works out casualties right away: which models lose
  wounds, which are destroyed, and when the next group takes over. With a dice Damage (D3, D6+1), "Roll damage" rolls
  one die per failed save, in the order the saves were resolved. If a group change means another die is needed, the
  card asks for one more.
- **Mortal wounds** from critical wounds (the weapon ability that turns them into mortal wounds) are allocated after the normal damage, to the current
  group in the same order. Each can destroy at most one model, and the excess is lost.
- **Apply.** The Damage step's button applies the result to the table exactly as shown, with no second picker.
- **The log** records each save die with its group, and the damage each model took.

## Non-goals

- **Attack pools (5.3.2).** Attacks whose profile changes with their hit or wound roll still resolve as one weapon
  plus critical-wound mortal wounds, as now.
- **Several weapons at once.** The card resolves one weapon at a time, as now. The rules let the player pick which
  weapon to resolve first, and the player still does that by choosing which card to open.
- **Fight On Death** and the rules for measuring to a destroyed model.

## Approaches

1. **Resolve in the engine, order in the picker (recommended, as above).** A pure engine function takes the groups,
   the order, the save dice, the damage dice and the weapon. It returns the per-die allocation and the casualties.
   The card shows the result, and the picker only sets the order. This follows the rules exactly and leaves the
   defender's one real choice with the player.
2. **Rules reference only.** Keep today's casualty bar, and link the player to 05.03 so they allocate by hand. This
   is cheap, but the card would show the wrong save target whenever groups differ, and the player does the
   bookkeeping.
3. **Per-model picking in the card.** The player taps a model for each failed save. The rules leave no such choice,
   so this adds taps without adding control.

## Left to the builder

- How a group is named. Suggested: the unit's name, plus the model kind when one unit has several groups.
- The exact layout of a group row at phone width.
- Which model in a group takes a failed save. Suggested: a wounded one first, else the player's last tapped model in
  the picker, else the first.
