# Command points

## Intent

Each army's CP must be easy to see and change, and the game should know the CP rules well enough to remind and help,
without enforcing what it can't read reliably.

## Rules (as Mike stated them)

- Each player gains 1 CP at the start of each player's command phase (both players, every command phase).
- Some armies gain extra CP at the start of the battle round (e.g. an army rule: "If your Warlord has this ability,
  gain 1CP at the start of each battle round"). Older codexes may grant CP at other times.
- At the end of your turn you may discard secondary missions; each discarded card gains 1 CP. The cap still applies.
- A player can gain at most 3 CP per battle round, from all sources (so only 1 beyond the two command-phase CP). Some
  armies may break the cap. There is no cap on how many CP a player can hold.
- Some rules make stratagems cheaper, or the opponent's dearer: reminders only, nothing enforced.

## Decided

0. **End of turn phase.** Each turn ends with a sixth phase, End of turn, after Fight: end-of-turn objectives are
   scored there (and end-of-round ones on the round's second turn), secondaries may be discarded for CP, and the
   player then formally passes the turn to the other player. The battle ends after round 5's last End of turn.

1. **CP panel.** Tapping the top score chip opens a Command points panel: per army, the current CP with −/+, the CP
   gained this round out of 3, and this round's changes with their reasons (command phase, a rule's name, discard,
   spent on a stratagem, manual). + past the cap is allowed and marked "over the 3-per-round cap (only if a rule
   allows it)".
2. **The cap.** Every gain counts toward it, including the automatic command-phase CP and discards. Spending doesn't
   reduce it; undoing a gain (an undiscard, or app undo) does.
3. **Extra-CP rules.** At each command phase the army's rules (army rules, detachment rule, enhancements, unit
   abilities) are read for "gain N CP" and when: "start of each battle round" = the round's first command phase;
   "your command phase" = that army's own command phase; anything else is a reminder only. A condition the engine can
   check ("if your Warlord has this ability") is checked; a rule that applies for certain is added automatically and
   logged with its name (− or undo takes it back); one with a condition the engine can't check is offered as a
   "+N CP" button. A rule is applied at most once per occasion, whoever advances the phase.
4. **Discards.** Discarding a secondary gains 1 CP when the cap allows (none past it, said so); taking the discard
   back takes that CP back. The end-of-turn prompt reminds players they may discard for CP.
5. **Cost changes.** Rules whose text makes stratagems cost more or less CP show as reminders in the stratagem list.
6. **The AI** sees CP, CP gained this round and the cap, and the CP reminders and offers, in its turn brief.

## Non-goals

- Enforcing cost changes or parsing every possible CP wording; rules data can carry explicit tags where text fails.
