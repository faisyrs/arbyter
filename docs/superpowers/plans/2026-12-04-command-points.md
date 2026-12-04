# Command Points Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** CP that are easy to change per army, tracked against the 3-per-round gain cap, with extra-CP rules found and applied at the command phase, CP for discarded secondaries, and reminders for CP cost changes.

**Architecture:** The engine keeps a CP ledger per side (each change with its round, amount, reason, source and whether it is a gain), so the cap is a sum over this round's gains. A rules reader finds CP rules in an army's rules and turns them into offers for the current command phase; the app applies certain offers itself and shows the rest. The AI server reports the same.

**Tech Stack:** Plain ES modules engine (shared with the Deno MCP server), `node --test`, esbuild MCP bundle.

**Spec:** `docs/superpowers/specs/2026-12-04-command-points-design.md`

## Global Constraints

- Engine purity (no DOM/network in `js/engine/`); no content names in tracked files (tests use invented rule and army names; "Waaagh"-style names are banned — use e.g. "Big Shout").
- Numbers live in `js/ruleset.js`: add `cpPerRoundCap: 3` and `cpPerCommandPhase: 1`.
- No code for old saved games.
- Commit subjects describe the change for the player; rebuilt `dist/battlefield-mcp.js` committed with engine/server changes; `npm test` passes before each commit.
- Nothing is blocked: past the cap a manual gain is allowed with a warning; only automatic gains (rules, discards) respect the cap.

## Review Focus

- Undo and redo of a CP gain, a discard and an auto-applied rule leave CP and "gained this round" consistent. *Pinned in Task 1.*
- A command phase reached twice (a correction visit back to it, or reload) doesn't apply a rule's CP twice. *Pinned in Task 2.*
- The first command phase of round 1 for the second player is not "the start of the battle round". *Pinned in Task 2.*
- A rule whose condition can't be checked is never applied automatically. *Pinned in Task 2.*
- Discarding past the cap discards the card but gains nothing, and says so. *Pinned in Task 1.*

---

### Task 1: Engine — CP ledger, the cap, discards

**Files:** `js/ruleset.js`, `js/engine/scoring.js` (addVP cp path, setSecondary discard), `js/engine/turns.js` (command-phase gain), `js/engine/log.js:~132` (stratagem spend), `js/engine.js`, exports fixture. Test: `test/command-points.test.js` (new).

**Interfaces — produces:**
- `cpChange(state, side, delta, { reason, source, rule?, gain? }) -> { cp, gained, cap, over }` — the one way CP changes. `source` ∈ `"command"|"rule"|"discard"|"stratagem"|"manual"`. `gain` defaults to `delta > 0`; an undo of a gain passes a negative delta with `gain: true`. Appends `{round, phase, delta, reason, source, rule?, gain}` to `state.score[side].cpLog` (keep the last 200), updates `cp` (never below 0) and `cpByRound`, logs a `score` entry as now.
- `cpGained(state, side, round = current) -> number` — sum of `delta` over this round's ledger rows with `gain: true`.
- `cpStatus(state, side) -> { cp, gained, cap, room }` with `cap = RULESET.cpPerRoundCap`, `room = max(0, cap - gained)`.
- `addVP(state, side, "cp", delta, reason)` routes through `cpChange` with `source: "manual"` (the MCP `score` op and the app keep working).
- Command phase gain (`advancePhase`): `cpChange(..., 1, { reason: "command phase", source: "command" })` for each side.
- Stratagem spend: `cpChange(..., -cost, { source: "stratagem", reason: name })`.
- Discard: `setSecondary` with `discard: true` gains 1 CP via `cpChange(source: "discard", reason: card name)` only when `room >= 1`, and records `cpGained: 1|0` on the card; `discard: false` takes back what that card gained (`delta -1, gain: true`). The returned entry says `cp: 1|0` and, when 0, `capped: true`.

- [ ] Step 1: failing tests: command phase gives both sides 1 and counts as gained; manual +1 thrice in a round → `gained` 5 and `over` true (allowed); spend doesn't change `gained`; discard at room 1 gains 1, at room 0 gains 0 with `capped: true`; undiscard removes exactly what the discard gained; a new round resets `gained`; `addVP` cp still works.
- [ ] Step 2: run `node --test test/command-points.test.js` → FAIL.
- [ ] Step 3: implement.
- [ ] Step 4: `npm test` → all pass.
- [ ] Step 5: commit "CP changes are kept with their reasons, gains are counted against the 3-per-round cap, and discarding a secondary gains 1 CP while the cap allows".

### Task 2: Engine — CP rules and command-phase offers

**Files:** `js/engine/rules.js` (reader), `js/engine/state.js` or `turns.js` (offers), `js/engine.js`, exports fixture. Test: `test/command-points.test.js`.

**Interfaces — produces:**
- `cpRule(rule) -> null | { cp: number, when: "round_start"|"your_command"|"other", condition: "warlord_has"|string|null, text }` — reads a rule's summary/text: `gain (\d+|one|a) ?CP` / `command points?`; "start of (each|the) battle round" → `round_start`; "(your|each of your) command phase" → `your_command`; else `other`. "If your Warlord has this ability" → `"warlord_has"`; any other "if/while/when …" clause before the gain → that clause as a string; none → null. Explicit data tag `rule.cp = {gain, when, condition}` wins over text.
- `cpCostRule(rule) -> null | { text }` — text that makes stratagems cost more/less CP ("costs? \d+ ?CP (less|more)", "reduce the CP cost", "increase the CP cost").
- `sideCpRules(state, side, lib, sheetsOf) -> rule[]` — the side's army rules, detachment rule(s) (`playerSetup(state, side).detachment`), the enhancements its units carry (from `lib.rules.detachments[faction][det].enhancements` by name), and the abilities of its units on the table or in reserve (`sheetsOf(u)`), each with `source`; deduped by name.
- `commandCpOffers(state, side, lib, sheetsOf) -> [{ rule, cp, key, auto, reason }]` — for the current command phase only: `round_start` rules when this is the round's first command phase (`turn.active === turn.first`); `your_command` rules when `turn.active === side`; `other` rules as offers with `auto: false`. `auto` is true only when the condition is null or `warlord_has` holds (the side's unit with `warlord: true` has a sheet whose abilities include the rule's name). `key` = `round/active/rule` so the same occasion is never applied twice: offers whose key is in `state.score[side].cpRulesApplied` are left out.
- Action `{ type: "cp", side, delta, reason, source?, rule?, key? }` (in ACTION_TYPES and AGENT_ACTIONS): routes to `cpChange`; with `key` it records the key in `cpRulesApplied` and refuses a key already there.

- [ ] Step 1: failing tests: the stated warlord rule text parses to `{cp:1, when:"round_start", condition:"warlord_has"}`; a "gain 1CP in your Command phase" rule → `your_command`; an unconditional round-start rule is `auto` in the round's first command phase for both sides and absent in the second player's command phase; a warlord_has rule is auto only when the warlord's sheet has the ability; an unreadable condition is never auto; applying an offer via the `cp` action with its key removes it from the next `commandCpOffers` and a second apply with the same key throws; a cost rule is recognised.
- [ ] Step 2–4: run (FAIL), implement, `npm test` (PASS).
- [ ] Step 5: commit "The command phase finds the army's rules that grant extra CP: ones that surely apply are added with their name, the rest are offered; rules that change stratagem costs are recognised".

### Task 3: App — CP panel, command-phase CP, discard prompt, cost reminders

**Files:** `js/hud.js` (score chip → panel; after a phase advance into a command phase; Objectives end-of-turn prompt; stratagem list; the existing Objectives CP row uses the panel's controls).

- [ ] Step 1: Tapping the score chip opens "Command points": per side the CP with −/+ (`cp` action, source manual; − reason "spent"), "Gained this round g/3" (red with "over the 3-per-round cap (only if a rule allows it)" when over), and this round's ledger rows ("+1 command phase", "+1 Big Shout", "−2 Command Re-roll", "+1 discard: Card"). Keep "Victory points" reachable from the panel (a button to the current Objectives view).
- [ ] Step 2: When the table enters a command phase (after `advancePhase`, and when a game loads in one), for each side apply its `auto` offers with the `cp` action (with `key`) and toast "+1 CP: <rule>"; show non-auto offers in the panel and as a phase-bar chip "CP rules (n)" opening the panel, each with "+N CP" (and its reason).
- [ ] Step 3: The end-of-turn objectives prompt adds: "You may discard secondaries for 1 CP each (3 per round)." Discard shows "+1 CP" or "no CP: the round's cap is reached".
- [ ] Step 4: The stratagem list shows the side's `cpCostRule` rules (and the opponent's) as reminder lines at the top.
- [ ] Step 5: `npm test`; push to main; browser check on main-- (CP panel −/+, cap warning, auto rule toast in a round-start command phase with a Warlord that has the rule, discard CP). Commit "A tap on the score opens each army's command points: add or spend CP, see what was gained this round against the cap of 3, and take the CP your rules grant at the command phase".

### Task 4: AI server — CP in the brief

**Files:** `supabase/functions/battlefield-mcp/server.ts` (`get_turn_brief`), `js/engine/agent.js` (readme line in a command phase with offers), `MCP.md`. Test: `test/mcp.harness.test.js`.

- [ ] Step 1: failing harness test: the brief has `cp: { p1: {cp, gained, cap}, p2: … , offers: [...], costReminders: [...] }`; a `cp` change via `propose_changes` (`op: "cp"`) is accepted and its key prevents a second apply.
- [ ] Step 2–4: implement (add `cp` to the propose_changes op enum), `npm test`, MCP.md.
- [ ] Step 5: release MCP (push, pin, deploy, commit the pin). Commit "The AI sees each army's CP, what it has gained this round against the cap, and the CP its rules offer at the command phase".
