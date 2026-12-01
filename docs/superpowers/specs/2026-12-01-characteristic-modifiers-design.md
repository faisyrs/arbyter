# Characteristic modifiers on the attack

## Intent

Rules that change a weapon's Attacks, Strength, AP or Damage should work like every other rule on the attack card.
They are found, shown with their effect, switched on and off, and applied to the numbers using the core rules'
modifier order and limits (core rules 02.02). Example: a detachment rule whose D6 table gives +1 A, +2 S or +1 AP.

## Goals

- **Effect kinds.** A condition can change A, S, AP or D. Each change says what it does to the value:
  - set it to a number;
  - multiply it;
  - add to it;
  - divide it;
  - subtract from it.
- **Order and rounding.** The engine applies changes in the core order: set first (a value set to 0, - or * takes
  nothing more), then multiply, add, divide and subtract, and finally rounds up.
- **Limits.** After all changes:
  - A, S and D are at least 1;
  - AP is never worse than 0.

  Characteristics given as -, * or N/A are never changed.
- **Knock-on numbers.** The changed values feed what follows from them:
  - attacks → the hit dice count;
  - S against T → the wound target;
  - AP against Sv → the save target (an invulnerable save ignores AP);
  - D → the damage per unsaved wound.
- **Finding the rules.** Rule text such as "+1 Attacks", "+2 Strength", "+1 AP", "+1 Damage" or "halve the Damage"
  is read into these effects by the tagger.
- **Roll tables.** A rule whose text is a D6 table becomes one condition per row (for example "1-2: +1 A"). Each row
  starts off, marked "if the D6 roll gives it", so the player switches on the row the free die rolled.
- **On the card.** Each step shows the changed characteristic as a sum, like the hit target does:
  - the hit step's header: `A 6 +1 = 7`;
  - the wound line: `S 4 +2 = 6 v T 4 → 3+`;
  - the save line: `Sv 3+ AP -1 −1 = -2 → 5+`;
  - the damage line: `D 1 +1 = 2`.
- **Other limits from 02.02**, applied where the engine already handles the value:
  - Ld stays between 5+ and 8+ when the best Leadership is taken for a nerve test;
  - a charge roll is at most 12 after modifiers;
  - a stratagem's CP cost never falls below 0, and a modifier raises it by at most 1.

## Non-goals

- Changing a model's profile (M, T, Sv, OC) or a target's characteristics. This change covers only the attacking
  weapon's A, S, AP and D.
- Detection-range limits; nothing in the app uses them.

## Approach

- **Engine.** A pure function `modifyCharacteristic(base, changes, limit)` applies the core order and the limits.
  `attackSteps` takes the weapon's characteristics and the target's T, Sv and invulnerable save, and derives the
  attack count, wound target, save target and damage from them. Typed numbers and corrections still win.
- **Tagger.** It reads A, S, AP and D changes from rule text, and splits D6 tables into one condition per row.
- **Card.** It draws the characteristic sums on the lines above. No new controls are needed: the rules box's
  switches already turn the changes on and off.

## Left to the builder

- The exact effect field names.
- Parsing patterns beyond the examples above.
- How a table row is labelled.
