# Battlefield MCP

Connector URL (OAuth, works with Claude and ChatGPT): `https://grimdarkbattles.netlify.app/mcp`. Sign-in uses Supabase Auth's OAuth 2.1 server with dynamic client registration; you approve each assistant on `/oauth/consent`, and each gets its own session.

Source: `supabase/functions/battlefield-mcp/server.ts` plus the shared engine `js/engine.js`.
`npm run build:mcp` copies the engine next to the server and bundles both into `dist/battlefield-mcp.js`, which the tests run
is committed. The edge function entrypoint `index.ts` just imports that bundle from jsDelivr at a pinned commit
(the Supabase bundler only fetches from public CDNs, not netlify.app).

Release: `npm test` → commit and push → `npm run pin:mcp` → deploy the edge function `battlefield-mcp` with only `index.ts`
(verify_jwt on) → commit the pin. The bundle is fetched and frozen into the function at deploy time.

## Playing against an AI opponent

1. `get_turn_brief(game_id, side)` — one compact call per phase: turn, VP/CP, both armies, objective control, threats, pending proposals.
   `cp` gives each side's `{cp, gained, cap, held, room}` (CP gained this round against the per-round cap; held is the command-phase CP the round still owes, room what is left for other gains now), `offers` (in a command phase
   reached by advancing, not during a correction visit or after the turn marker was set by hand, the extra CP your army's
   rules offer: `{rule, source, cp, key, auto, reason}`; `auto` ones are certain (the rule's whole text is a plain gain with
   its timing, at most conditioned on the Warlord having the ability; any other wording is offered, and a gain by the
   opponent is not offered at all) and the app adds them, as long as they fit
   under the cap after holding back the CP the round's second command phase still owes; one that doesn't fit is offered,
   its reason saying it is over the cap) and
   `costReminders` (rules that change stratagem costs, your army's and the opponent's, the latter with `side` and `opponent: true`;
   nothing is enforced). In your Movement phase each of your units that has a rule letting it re-roll Advance rolls lists
   those rules' names in `advance_rerolls`. In a command phase the `readme` names the offers that
   are not automatic. If the rules or datasheets fail to load, the brief still answers: `cp` keeps the numbers and has no offers or cost reminders.
2. Plan each move with `plan_move` and each arrival with `plan_arrival` (see Planning moves and arrivals below).
   Look up only what you need: `find_targets`, `measure`, `check_visibility`, `objective_control`, `get_datasheet`, `get_applicable_scoring`,
   `get_stratagems` (e.g. `{game_id, unit, now: true}` for what that unit can use right now; or `{side, phase, turn, tags, query}`).
3. Stage everything for the phase in one `propose_changes` call (move, advance, advance_reroll, charge, pile_in, consolidate, location, deploy, fix_unit, damage, attack, remove_models, destroy, effect, score, phase, set, stratagem).
   A new proposal replaces the AI's earlier pending ones (they are marked withdrawn), so to revise a proposal, propose
   again; pass `keep_pending: true` to leave them standing. `withdraw_proposal` cancels one, or all, without proposing.
   Deploying, arriving or going into reserves takes a unit's attached leaders and support characters along: they are
   placed side by side to the unit's left and checked like the unit.
   A leader and its bodyguard are one unit. The brief lists it once, under the bodyguard, as `unit` ("Guard + Chief")
   with the leaders in `attached`. A `move`, `pile_in` or `consolidate` of any member moves the others by the same
   amount, each against its own allowance; `alone: true` moves one member only. Advance, charge and pile-in rolls apply to every
   member. To inflict damage on such a unit, use
   `attack` with `saves` (one save die per wounding attack), `ap` and `damage` (plus `mortal`, `damage_rolls`,
   `ignore_rolls`, `save_mod` and `precision` as they apply): the engine resolves the dice by allocation group, as the
   app's attack card does (see Saves and allocation), and refuses the change, saying how many dice it needs, when
   damage or ignore-wounds dice run out. For a target without datasheet saves, send `chunks` (the damage of each
   failed save, then mortal wounds; `precision: true` when the attack can pick out characters) instead: the bodyguard
   takes it before the characters, a wounded model first. A member whose models are all
   removed drops out, and the survivors stay one unit; a nerve test covers every member, with the best Leadership.
   During deployment a `move` repositions a unit with no movement budget; it is checked instead for its deployment zone,
   more than 8″ from enemy models, overlaps and coherency (warnings).
   A `move` (and `propose_move`) can carry the way the unit goes. `route` is `[[x, y], ...]`, the corners the unit's
   centre takes between its start and `x`/`y`; each model follows them at its offset from the unit's centre.
   `model_routes` is `[[[x, y], ...], ...]`: each model's own corners, in model order (an empty or missing list is a
   straight line). A corner may carry the facing there, `[x, y, angle]`, so a hull that turns through a gap is
   checked turning; in `route` the unit faces `angle` there and each model's offset swings round the unit's centre with
   it. A corner without one faces as the unit did at the start of its move (in `route` too). Corners are
   kept as given. Without either, or with only empty lists, each model goes straight and the
   route is tidied. A later move of the same unit in the same phase continues its route, as on the board: its cost is
   the route so far plus the new leg when the straight line from the start is blocked; otherwise the straight line is
   the cost. Attached members follow the lead's corners, each shifted by how far its own start is from the lead's, facing as
   they did (they don't swing round the lead's centre: to turn a leader with its unit, give each member its own move). Each
   model's legs are checked the way the board checks a drawn route (`E.moveCheck`, with the unit's rules lifting what
   they allow): passing through enemy models, crossing dense or solid terrain a model may not cross, leaving the
   battlefield, ending within 2″ of an enemy (move, advance, fall back), ending on terrain it can't. Each leg problem
   carries `at`, the point where the model first touches what it runs into; the board marks it when the Movement paths
   layer is on. These are warnings, one line per problem naming its models and legs (`E.issueLines`), as `Unit: passes
   through Squad A (models 1–3, leg 2)` or `Unit: crosses 2 dense walls (model 1, leg 1)`. A move costs the straight
   line when that is clear, else its route, and that cost is the one checked against the allowance and logged.
   Each change is validated in order (allowance, overlaps, terrain, coherency, 3″/8″/6″ placement rules: a unit disembarking from a transport that walked on this turn must also be wholly within 6″ of a battlefield edge). Hard errors reject the batch; warnings are returned.
   A move over its allowance says by how much: `Unit moves over by 4″ (Move 6″, used 10″)`, an error unless `allow_overrun`.
   Each unit a `move`, `pile_in`, `consolidate` or `location` arrival put on the table is tidied, before the next `phase`
   change in the list, as the board tidies a player's drag (`E.tidyUnit`): every model of the unit and its attached members is kept where
   the AI put it where that is legal, and models are nudged only off overlaps, terrain, the board edge, illegal
   engagement or out of coherency. Only a full solution that moves no model more than 1″ is applied, as the AI's `fix_unit` in the proposal's journal;
   otherwise the positions stand as given, with their warnings. A move over its allowance (with `allow_overrun`) is not
   tidied. The result's `tidied` lists `{unit, nudged}` (`propose_move` and `propose_location` too), the proposal note
   names them, and its overlap and coherency warnings, which the tidy resolved, are dropped. A unit's last change in
   the segment decides whether it is tidied; a tidy the engine refuses leaves the positions as given, with a warning.
   A `fix_unit` change (`unit`, `positions` [{ unit (id), mid, x, y }]) sets every model of a unit and its attached units
   where it says: for a unit that arrived this phase it is setting the unit up again, checked against where it may be set
   up (more than 8″ from enemies, the 6″ edge band, 3″ of its transport); otherwise it is a move, checked like one (over
   its allowance an error unless `allow_overrun`, leg problems and overlaps warnings). `tidy: false` on a change
   (or `propose_move`) proposes the positions exactly as given.
   `advance` takes `roll`, the D6. Left out, the server rolls it before applying, so the change records the roll. A
   server die is fixed by the game, the revision the proposal is based on, the unit, the kind of roll and its place in
   the batch, so proposing again on the same revision rolls the same. A unit advances once in a proposal, and a unit
   that has already advanced this turn can't advance again in a later proposal (use `advance_reroll`). A `roll` the AI
   gives (real dice) is marked as the AI's: the log entry's `rolledBy` is `server` or `ai`, its text ends "(server roll)"
   or "(AI's dice)", and the proposal note reads `advance Unit: 4 (server roll)`. `reroll: true` re-rolls it once.
   `advance_reroll` (`unit`, optional `roll` and `via`) re-rolls an Advance already made. Either re-roll's `via` is one
   of the unit's own rules that re-roll Advance rolls (`advance_rerolls`), or `stratagem`, which spends 1 CP; left out,
   it is the unit's rule when it has exactly one. Any other name, or no `via` without exactly one such rule, refuses the
   change. A roll is re-rolled once, and the log shows both rolls.
   `pile_in` and `consolidate` set a 3″ allowance; given `x`/`y`/`rotation` or per-model `models` offsets (as for `move`), they also make that move in
   the same change, so it counts against the 3″. Omitted `x`/`y` keep the unit centre, so `models` alone repositions models in place.
   `charge` takes `roll` or the two `dice`, and an optional declared `target` (default: the nearest enemy). `stratagem` takes `side`, `name`,
   `cp` and an optional `unit`; it spends the CP (rejected when the side has too few) and logs the use.
   `cp` changes a side's CP: `side`, `delta`, `reason`, and optionally `rule`, `key` (an offer's key from the brief: a key applies once, so
   the same occasion is never added twice) and `gain: true` (counts as CP gained; a negative change with `gain` and the key takes it back,
   lowering the CP gained this round only when the key is this round's; an earlier round's take-back is a plain −CP).
   Its applied entry gives `cp`, `gained`, `cap`, `held` (command-phase CP still due this round) and `over` (gained plus held past the cap).
   A `phase` change with `to: "next"` that enters a command phase also adds the CP both armies' rules surely grant (the `auto` offers),
   as `cp` changes in the same proposal.
   `secondary` records the side's own secondary mission cards: `name` (as `list_secondary_missions` gives it) with `mode`
   `tactical` or `fixed` draws or chooses a card (fixed only where the catalog allows), `done` marks it achieved or not, `discard`
   discards it (it stays listed) or takes the discard back, and `remove` puts back a card picked by mistake. A discard gains 1 CP only in
   the side's own End of turn and while the cap has room; the applied entry says `cp` (0 or 1), with `capped: true` or
   `notEndOfTurn: true` when it gains none. Taking a discard back (or putting the card back) returns its CP: in the round it was gained
   that lowers the CP gained, in a later round it is a plain −1. The approval panel lists the side's cards, and the log records each draw, completion and discard.
   `damage` marks models brought to 0 wounds as slain (they stay, crossed out, and take no more damage) because a unit's
   attacks resolve together; `remove_slain` (`unit`, or `side`) removes them at the end of the attacking unit's activation,
   unless they fight on death. `remove_now: true` removes at once. Changing phase removes any left. The player can edit a
   proposal before accepting it; its `proposal` log entry then has `modified: true`.
   `remove_models` takes `model_ids`: the models' numbers as `get_unit` lists them (`#3 Gunner Grunt (Heavy gun) · 1/1W`).
   Every model keeps its number (`mid`) for the whole game; numbers are never reused. `count` (from the back) and `indexes` still work.
   The board's Unit IDs layer labels every model `<unit id>#<mid>` (`36#1` is unit 36's model #1): when a player names a model
   this way, it is that unit and number.
4. The player approves or rejects in the app (top-bar Approve/Reject), or says so to the AI by voice or chat while looking at
   the preview. `get_events_since(game_id, since_revision, wait_seconds=25)` long-polls so the AI sees approvals, the player's
   moves, casualties, phase changes and chat without being told; its `proposals` list says how each was resolved
   (`resolved_via`: `app` or `chat`).
5. `send_message` posts to the table chat.

All writes go through RLS as the signed-in player.

### Planning moves and arrivals

`plan_move {game_id, unit, toward, advance_roll?, hide_from?, must_see?, on_objective?, cover_from?}` finds the move that
takes a unit, with its attached units, nearest `toward` within its allowance; where many spots reach `toward`, the one
that moves its models least, so a unit already there stays put. `plan_arrival {game_id, unit, method,
near?, sees?, hide_from?, on_objective?}` finds where a unit can be set up by `method` (`drop in`, more than 8″ from
enemies; `deploy reserves`, wholly within 6″ of a battlefield edge; `disembark`, within 3″ of its transport) nearest
`near`, or, with only `sees`, nearest the unit it must see; it needs `near`, `sees` or both. Both are read-only: nothing is proposed, no dice are
rolled, and each search has the CPU time the call has left (the edge function allows 2 seconds per call; the search gets
what reading the game left of 1.7 seconds, between 0.2 and 1; a fresh worker is charged more CPU than the search runs).

- `toward` and `near`: a unit (id or name; on the table, and not the unit itself), `{objective}` (its id, or its 1-based
  number), `{terrain}` (a label such as A13 or F10) or `{x, y}`. A friend counts as reached within 1″, an objective or
  terrain piece when a base overlaps its area, a point when a base covers it; an enemy is never reached.
- Conditions: `hide_from` (units, or `"enemies"`: none of their models sees any of the unit's), `must_see` (`{unit,
  at_least = 1, range?}`: that many of the unit's models see a model of it), `sees` (a must_see on that unit),
  `on_objective` (`true`, `false` or `"either"`), `cover_from` (every model of that unit that sees the unit sees it in
  cover).
- `advance_roll` plans the move after an Advance of that roll. To Advance, propose the Advance alone and wait until the
  player approves it (`get_events_since`); then call `plan_move` with its roll and propose the planned moves.

The answer:

- `fits`: `true` with a placement; `false` only after the whole search has proved that nothing fits, with the `reason`;
  `null` when nothing was found in time. `complete` is `false` when the search ran out of time: the answer is then the
  best found. A complete answer is exact to within 0.5″ (the planning grid).
- `continue`: given with `complete: false` when the search can go on. Call the same tool with `{game_id, continue}` (no
  other arguments: the token carries them) to carry it on from where it stopped, with the time of a new call; the answer
  is then the one the search would have given in one go. At most 3 continuations; a token is refused once the game has
  changed. `unchecked`: spots whose check outlasted two calls, passed over: the answer is the best found, not proved the
  nearest. A plan_move token also names the reach grids its calls made, kept in `tabletop_plan_grids` for an hour (or
  until the plan is done) so the next call doesn't search them again.
- `distance_left` (inches from the nearest model to the target, 0 when reached), `reached`, `min_charge` (toward an enemy
  unit: the lowest charge roll that reaches from there, null over 12).
- `limited_by`: `[{by, gain?}]`, what stopped the unit getting nearer: `allowance`, `terrain`, `models` (other units'
  bases, or enemies other than the target), `edge_band` and `transport` (arrivals), or a condition (`hide_from`,
  `must_see`, `on_objective`, `cover_from`) with `gain`, the inches dropping it would gain.
- `plan_move` without `advance_roll` also gives `advance` (`[{roll, distance_left}]`, each the plan made with that roll,
  from 1 up to the lowest that reaches, or every roll when none does) and `min_advance` (that lowest roll, or null when
  none reaches): worth checking for a unit that won't shoot or charge. When the move reaches without an Advance,
  `min_advance` is 0 and there is no table. A unit that has Advanced this phase is planned with the roll it made (an
  `advance_roll` that disagrees is refused), with no table. A unit that has already moved this phase goes on from where
  it stands with what is left of its allowance: each model's route so far is kept and the planned corners follow it
  (`fits: false` when nothing is left). A unit that starts within engagement range gets `fits: false` (it can only
  Fall Back).
- Plans read the saved game, not your pending proposal, so two planned units can claim the same ground; `propose_changes`
  then warns "<A> overlaps <B>". If it does, propose the units that are clear, wait for approval, then plan and propose
  the rest.
- `placement`: for `plan_move`, `{unit, x, y, rotation, model_routes, moves}`; `moves` holds one `move` change per
  member (`alone: true`, with its `models` and `model_routes`, corners as `[x, y, angle]`). For `plan_arrival`,
  `{unit, action, x, y, rotation, models?, changes}`; `changes` holds the `location` change, then a `fix_unit` change
  when a unit with attached units had its models rearranged. Pass `moves` or `changes` to `propose_changes` unchanged.

### Resolving a proposal in chat
`commit_move(proposal_id, approved, expected_revision)` resolves the AI's pending proposal the way the player said:
`approved: true` commits it, `approved: false` rejects it. The AI calls it only after the player has explicitly said
approve or reject for that proposal in the conversation, never from silence; the tool description and the server
instructions say so. `expected_revision` is the game revision the AI believes is current (the proposal's
`based_on_revision`, or `revision` from `get_events_since` / `get_turn_brief`). It returns `status` (`accepted` or
`rejected`), `committed`, `revision` (the game revision the resolution left), `resolved_via: "chat"` and `already_resolved`.

The database function `tabletop_resolve_proposal(p_proposal, p_approved, p_expected_revision, p_via)` does the work in one
transaction, for both the app (`p_via` defaults to `app`, no expected revision) and the AI (`chat`):
- Only the caller's own proposals resolve; any other id is `Proposal not found`.
- Resolving a proposal again the way it was resolved returns the earlier outcome with `already_resolved: true` and changes
  nothing. Resolving it the other way, or resolving a withdrawn proposal, is refused (`Proposal already accepted, so it
  cannot be rejected`).
- With an expected revision, resolving is refused when the game is at another revision (`Stale: the game is at revision 8,
  not 7 ...`: check `get_events_since` and ask the player again), and approving is refused when the proposal was made at an
  older revision (`Stale proposal: made at revision 6 ... Propose again`). Rejecting a proposal made earlier is allowed. In
  the app, an approval of an older proposal is first re-applied onto the current game (`rebaseStaleProposal`); without that
  it fails with a revision conflict.
- Each resolved proposal records `resolved_via` (`app` or `chat`), `resolved_at` and `resolved_revision`. An approval also
  marks the proposal's `proposal` log entry with `via`.

## Other tools
`list_games`, `get_battlefield` (the saved state, large, with only its last 20 log entries; `log_entries` counts them all), `get_unit`, `propose_move`, `propose_location`, `propose_deployment`, `withdraw_proposal`, `create_game`,
`list_maps`, `get_map`, `get_mission_reference`, `get_mission_matchup`, `get_mission_rules`, `list_secondary_missions`, `search_datasheets`, `check_coherency`.

## Model footprints
Every model stands on a base (round, or oval: width x length) or is a hull (width x length, or a polygon outline). Sizes
come only from the datasheet's base text in the datasheets table: "32mm", "90 x 52mm", "60mm flying", "32mm (Boss 40mm)"
for a model kind with its own base, or "hull 150 x 90mm" (width across x length front to back) for a model measured to its
hull. A hull recorded with no size ("model") is unknown. A size the player
sets on a unit in the app is kept over the datasheet's. A model with no size on record is "size unknown": `get_unit` shows
`footprint: {unknown: true}`, and the board draws it, and distances treat it, as a 1″ hexagon until a size is set. Units carry the result as
`footprint: {kind: "base"|"hull", w, l}` in mm (models of a kind with their own base carry their own).

## Line of sight (2D, 11th)
Sight lines run from any point of a model's base/hull outline to any point of the target's. A line is blocked by a terrain area
only if it passes through it (enters from outside and leaves again); lines into or out of an area are clear. Solid obstacles
block any line touching them. A terrain area made of several pieces (a logical group / MultiPolygon) is one area: a line
that starts or ends inside any piece is clear; one that starts and ends outside all pieces but crosses any piece is blocked.
Where two areas touch at a corner (outlines within 0.05"), no line passes between them: a line through the touching point
is blocked unless it starts or ends inside one of the two areas. Standing beside the corner does not count as inside.
Visibility is per model: `find_targets` / `check_visibility` report how many attacking models
can fire, how many can fire each weapon (visible + in range), and how many only see target models in cover.
The app's Sight toggle shades the union of ray fans cast from points on the unit's outlines (`sightFans`).

## Terrain pieces
Terrain areas hold pieces: dense blocks and walls, and light ruins and rubble. Each kind of piece and each area shape is
defined once (`terrain_catalogue`) and placed on a map (`battlefield_map_placements`: position, turn, and for areas a
mirror and the group of joined areas that forms one objective area). `get_map` returns the placed terrain as feature rows:
`terrain_area`, `dense` and `light` as before, plus `piece_floor` and `piece_low` rows whose `parent_feature_id` is their
piece. Every piece is an instance of a catalogue piece, so a map with placements has only its placed pieces (traced
leftovers are dropped). A map without placements keeps its traced outlines, and an area that fits poorly keeps its
traced outline; a traced piece follows the area rules only: it neither blocks sight, obscures, nor limits moves.
`get_map` also returns `terrain_ids`: a short name for each area and piece, `{id, label, kind, x, y}`, the same names
the board's Terrain IDs layer shows. An area's label is `A` and the number of its merged area (`A13` = `logical-13`),
a piece's is `F` and its number (`F10` = `layer-10`); any other id is used as it is. When a player names terrain
this way, look it up here.
A piece's parts: **floors** (any model may cross them and end a move on them), **low sections** (2″ high or lower: any model
may cross them, none may end on them) and **walls** (the rest).
- Sight: a line crossing a dense piece's wall is blocked (`dense`), even for a model on that piece's floor. Floors, low
  sections and light pieces don't block. Terrain areas block as above.
- Cover against an attacking model: the target model touches a terrain area (INFANTRY or SWARM only) or is **obscured**:
  no single point on the attacking model sees the whole target model along lines touching no piece (any part, dense or
  light; a piece the attacking point stands in doesn't count). Seen clear from one edge of the attacker's base means no
  cover. A unit has cover against a model when every target model that model sees is in cover.
- Moves (warnings, never refusals): "Model would end on a terrain piece" for any part but a floor; "Path crosses a dense
  terrain piece" for a model that isn't INFANTRY, BEAST(S), SWARM or MOBILE whose straight path crosses a wall. Charges are
  allowed by straight-line distance; the charger still needs a legal move ending within 2″.

## Rules that change an attack
`E.attackConditions` lists every rule that changes one attack, each with the step it changes (attacks, hit, wound, save, damage), its
one-line text and its source: weapon abilities (each keyword the content maps to an engine effect: extra hits or auto-wounds on critical hits,
critical wounds as mortal wounds, wound re-rolls, stationary and charge bonuses, critical wounds against a keyword,
no cover), effects with modifiers on either unit, the target's hard-to-hit ability, Damaged N (its penalty at N or fewer wounds left),
and rules read from text: the attacker's abilities, its attached units' (a leader's while it leads), army and detachment
rules, stratagems used on the unit this phase (`E.stratagemsUsedOn`), and the target's abilities. `E.ruleCondition`
checks what a rule's wording asks for: phase and whose turn, ranged or melee, leading, half range, target keywords,
stationary/advanced/charged effects. A rule whose checked clauses fail is left out; one with a clause the engine can't
check is listed as an "if ..." reminder, not applied. The app's attack card shows them on the step they change and
highlights a re-roll a rule already gives. `find_targets` returns the same list for the unit's ranged attacks as
`attack_rules`: `{rule, kind, step, effect, applies: true | "if ..."}`.

Rules that change the weapon's characteristics ("+1 Attacks", "+2 Strength", "+1 AP", "-1 Damage", "halve the Damage")
are read the same way; they show on the step they feed (A and extra attacks on attacks, S on wound, AP on save, D on damage). A target's rule
that changes the Damage of attacks against it applies to attacks on it, never to its own. `E.modifyCharacteristic`
applies the changes in the core order (set, ×, +, ÷, −, then round up) and keeps them within `RULESET.limits` (A, S and D
at least 1, AP no worse than 0), and `E.attackSteps` carries them into the attack count, wound target, armour save (an
invulnerable save ignores AP) and damage per wound. A rule whose text is a D6 table ("roll one D6: 1-2 ...; 3-4 ...") is
one entry per row the engine can apply, each `applies: "if the D6 roll gives 1-2"`; rows it can't apply are left out.

## Saves and allocation
When the target's members all have a datasheet with Sv, the card resolves saves by core rules 05.03 and 05.04
(paraphrased). `E.allocationGroups` splits the unit into groups: one per CHARACTER model, and one for all other models
sharing W, Sv and InSv. The order starts as `E.autoOrder` (wounded non-character groups first, then the other non-character
groups unit by unit, the bodyguard's first and a unit's biggest group first, then characters, wounded first); the player can change it in the model picker, which offers only groups that keep
it legal (`E.canAppend`, `E.orderProblem`). `E.resolveSaves` takes the save dice lowest first, each against the current
group (the first with a model left, or the precision group): saved when it isn't a 1 and, modified by AP, reaches Sv, or
unmodified reaches InSv. Save modifiers and the player's one easier / harder change the armour save only; an
invulnerable save is never modified. A failed save's Damage goes to one model of that group, a wounded one first, and the excess is
lost; critical-wound mortal wounds follow, one model each. The order is declared before the save rolls and fixed once
they are rolled; afterwards the target player may choose which of a group's identical models take the damage, in order
(`prefer`), with a wounded model still first. Damage and ignore-wounds dice are used in order, and the card
asks for more only when they run out. The result is applied with the `attack` action's `hits` (`[{unit, mid, damage}]`),
logged as `allocation`, with each save die's group in `saveGroups`. A target without that data keeps one save target and
the casualty picker.

## Rolls in the log
Every roll the app knows the purpose of is a log entry, so `get_events_since` (which describes each revision's entries with
`E.entryText`) shows the dice. An `attack` entry keeps each step's target number, dice and result, re-rolled dice as
`[index, original]` pairs (`hitRe`, `woundRe`), damage and ignore-wounds dice, and is written even when the attack does no
damage; it reads like `Field Guns · Zap Cannon → Gunskiff 1: hit 4+ [1→4, 6] = 3 hits (1 extra); wound 5+
[6, 2, 5] = 0 wounds, 2 as mortal wounds; 8 mortal; 1 slain`. `advance` and `charge` entries carry their dice, `nerve` its
2D6 against Leadership, and `dice` holds dice rolled with no known purpose (the D6 / 2D6 / D3 buttons, or a batch against
a target number). A `dice` entry does not save on its own; it goes with the next save.

## Players, saved games and the vocabulary
Players are `p1` and `p2`; each is named after its imported army list (`E.sideName`), and every tool's `side` takes
`p1` or `p2`. A saved game carries `version: 2`; an older one is refused with a message. The engine knows neutral effect
ids (`EFFECTS` in `js/ruleset.js`) and neutral mechanic names (`LABELS`); the rules document's `vocabulary` section maps
the content's keyword names to those effects and supplies display labels, faction keys and keywords, datasheet aliases
and extra tagger phrases. Each tool call sets it with `E.setVocabulary`; without one, keywords are inert. Canonical terms are the
engine's; a name the vocabulary gives a mechanic is an alias that results show in preference and that inputs accept too:
arrival actions (`drop in`, `quick arrival`), effect labels, and rule-search tags (results list tags by the content's name).

## Rules index and pop-ups
The `content_documents` table's `rules` document (army rules, detachment rules, core + weapon ability glossary) and its
`abilities` document (every unit ability restated with all numbers, distances and conditions) feed one index. Both are read
from the database for the signed-in player; when either is missing, tools answer without those rules. `E.tagRule` derives searchable tags from each rule's text:
events (advance, fall_back, normal_move, ingress, disembark, select_to_shoot, targeted, charge, select_to_fight, pile_in,
consolidate, nerve_test, command_phase, destroyed, objective…), conditions (shaken, below_half,
on_objective, engaged, charged, in_cover, aura, vs_monster_vehicle…), affects (hit, wound, ap, damage, attacks, save, reroll,
move, oc, cover…), phases and turn. Explicit tags in data are merged, so new rules need no special cases.
`E.rulesForUnit` gathers a unit's rules (its and attached units' abilities, weapon abilities from its weapons, army rules,
detachment rule, usable stratagems); `E.queryRules` filters them. The app emits an event for each action (Advance, Fall back,
a drag move, Charge, Pile in, Consolidate, nerve test, targeting, arriving/disembarking, taking damage, Command phase start)
and shows matching rule names as chips at the top of the board; tap one for the text; any board tap dismisses them.
MCP: `search_rules`.

## Readme and agent notes
Every tool result carries `readme`: a few short lines built by `E.buildReadme` — game status from the agent's side (round,
whose turn, phase), the agent's own matching notes (📌), guidance for the phase (yours / opponent's) and the usual next
step after that tool. Array results are wrapped as `{ items, readme }`.
`agent_notes` (list | add | update | remove | clear) keeps per-game notes in `tabletop_agent_notes` (owner-only RLS). A note is
scoped by phases, tools (names or groups: move, shoot, plan, rules), units and turns (yours | opponents); empty = always.
Notes don't touch game state and need no approval.

## Army lists
Paste the official app's text export (Army button). `E.parseArmyList` keeps the text verbatim and parses header, detachments,
attached units (role/group), warlord, enhancements and model groups; `E.inferLoadout` assigns gear per model; `E.rosterPlan` /
`E.applyRoster` link to game units and store `state.rosters[side] = { raw, …, units }`. Each model gets `gear` (export names)
and `kind`; `E.modelCarries` / `E.equippedProfiles` resolve them to datasheet profiles. MCP: `get_roster`, `get_unit` (loadout).

## Stratagems
Catalog: the `stratagems` table (core + each army's detachments), deployed from the private content source. Each row has phases, turn (`yours`/`opponents`/`either`, from the owner's view), keyword targeting
(`target_any` groups, `A+B` = both; `target_none`), short paraphrased WHEN/TARGET/effect and judgement-call tags
(`offensive`/`defensive`/`utility`). Detachment per army is saved in the game setup as `orkDetachment` / `daDetachment`.

Datasheet corrections: the content's editor (a user listed in `content_editors`, which no client can read or write) can write one characteristic of a
profile or weapon to the shared `datasheets` table with `datasheet_correct(slug, part, name, key, value)`, where part is `profiles`, `ranged` or `melee`.
`is_content_editor()` tells the app whether to offer it. Everyone else gets an error.

A game also carries its own corrections in `state.datasheetFixes`; they correct its datasheets for everyone playing it, the AI opponent included. `get_datasheet` and `find_targets` return the corrected values.

## Actions
Every change to a game is an action applied by the engine (`js/engine/actions.js`): `E.apply(state, action, world)` and
`E.applyAll(state, actions, world)` return `{ state, events, warnings, applied }`. They are pure (the input is cloned)
and synchronous; `applyAll` is all-or-nothing and throws `"#<n> <type> <unit>: <reason>"`. `world` carries what isn't
in the game state: `{ map, terrain, secondaries }`. An action is plain JSON with a `type` (`op` is accepted) from
`E.ACTION_TYPES`:

- the changes `propose_changes` takes: `move`, `pile_in`, `consolidate`, `advance`, `advance_reroll` (once per Advance, `via` a rule's name or `stratagem` for 1 CP), `charge`, `location`, `deploy`, `fix_unit`,
  `damage`, `remove_slain`, `remove_models`, `destroy`, `restore`, `effect`, `score`, `phase`, `stratagem`, `secondary`,
  `set`;
- the app's: `advance_cancel`, `revive_model`, `unit_edit` (wounds override, footprint, datasheet link, gear), `nerve_test`,
  `player_setup` (detachment, role, disposition, army name), `attack` (a resolved attack's damage allocations and log
  entry), `dice`, `declare` (reserves or embarked before placing), `start_deployment`, `finish_deployment`,
  `roster_import`, `terrain`, `layout`, `move_type` (`kind` from `E.MOVE_KINDS`: the type of the unit's current move, which
  picks the checks and rule exceptions that apply), `move_start` (a move of a chosen `mode` (`E.MOVE_MODES`) in any phase, with its
  own `allowance`; the unit can be dragged until the phase changes), `move_reset` (a unit, or one model with `model`, goes back to where its
  current move began and the move leaves the log). `fix_unit` (`positions` [{ unit, mid, x, y }], as `E.fixUnit` returns them),
  which the AI can propose too:
  each model of the unit and the units attached with it is put there, its route extended and tidied and the move costed (for a
  unit set up this phase, set up again there); applied as given, so a best try that still has problems can be kept, with its
  problems as warnings (over the allowance it is an error unless the overrun is allowed, as for a move). Rules can lift move checks: the rule tag group `lifts` holds `"<check>"` or `"<check>:<move type>"`
  strings (checks `pass_models`, `cross_dense`, `cross_solid`, `end_engaged`, and `end_terrain`, ending on terrain a move may not end on, which only an explicit tag lifts), derived from the rule text or given explicitly as a fourth
  ability-row element `{ lifts: [...] }` or a `lifts` field. From text, a move type named in an earlier sentence of the same rule
  text carries to the lifting sentence; "cannot", "never", "does not" and "unable to" make no lift. A lift with a condition the engine can't
  check comes back from `E.moveLifts` as one reminder per rule, `{ rule, checks: [...], when }`, until the player ticks the rule.

`phase` moves the turn marker: `to: "next"` advances (effects expire, CP is gained); `round`, `active`, `to` set it
outright (`reopen` resumes a finished game), which is a correction: no CP is gained and a command phase set this way
(`turn.set`) has no rule offers. `visit: true` with `round`, `active`, `to` is a correction visit: the
player goes back to fix the board, nothing is rewound, and `turn.visit` remembers where it came from. During a visit,
`to: "next"` (or `return: true`) goes straight back, with no start-of-phase steps: nothing expires, no CP, no prompts.

The journal: each state carries `journal`, the actions applied since the last save (`{ action, by, at }`), so a saved
revision's state's `journal` lists the actions that produced it. The server starts a fresh journal for each proposal
(`by: "ai"`); the app starts one after each save and load. Gestures on the board (dragging, rotating, placing units)
change the units directly and are recorded with `E.recordAction`. A drag is recorded as a `move` whose `model_routes`
are the corners it added to each model's route, each `[x, y, angle]` with the model's facing there, as a `move` with
corners is given, so a hull that turned on the way replays turning.

## State model (v2)
A player turn has six phases (`E.PHASES`): `command`, `movement`, `shooting`, `charge`, `fight` and `end` (End of turn).
In End of turn the active player scores end-of-turn objectives (and end-of-round ones on the round's second turn), may
discard secondary missions for 1 CP each, and then passes the turn: advancing from `end` ends the turn (end-of-turn
effects expire) and starts the other player's Command phase. Every command phase gives both sides
`RULESET.cpPerCommandPhase` (1) CP, round 1's first one included: finishing deployment gives it. Advancing from Fight only ends the Fight phase. The battle
ends on leaving round 5's last End of turn, and a finished game stays there (`turn.over`, phase `end`).
`get_applicable_scoring` treats `end` as its `end_of_turn` moment.

`get_turn_brief` carries `warnings`: the table's warnings for both sides, one row per unit and kind, as the app's unit
warnings list them: `{unit, units, side, kind, severity, text, lines, lineMids, lineSeverity, mids}`. `unit` is the
attached unit's name (bodyguard first, members joined with " + "), `units` its member ids, `kind` is `coherency`, `move`
(the checks on a unit that has left its start position, with the units' rules applied), `arrival` (a unit that dropped
in, arrived quickly or walked on this phase and still stands where it was set up: more than 8″ from every enemy, and a
walk-on wholly within 6″ of an edge) or `deployment` (only while
deploying: outside the zone, overlap, an empty dedicated transport), `lines` one entry per problem and `text` those joined
with "; ". Each line has its own models and severity, in the lines' order: `lineMids[i]` maps each member id the line
names to its model numbers, where an empty list is the member as a whole, and `lineSeverity[i]` is `problem` or
`caution`. `severity` is the row's worst, and `mids` every model number any line names, by member (an empty list: only
lines about the member as a whole). When the map or the rules do not load, the move rows are left out and the rest
stands; when the warnings can't be worked out at all, `warnings` is empty and the brief still answers. The readme adds
"Your units with warnings: ..." when the AI's own side has any.

Each save (the app's, and each AI proposal) keeps every unit's warning lines as they then stand on its log entry for the
phase, its `move` entry or else its `placement` entry, as `warnings`; a save with the problem gone clears them, and
entries of earlier phases are left as they were. `E.earlierWarnings(state, unitId)` lists a unit's (and its attached
units') from the earlier phases of the current battle round, `[{round, side, phase, lines}]`; the app's unit card shows
them under "Earlier".

Stored in `tabletop_games.state` (JSON). Added by `upgradeState`: `turn {round, active, first, phase}` (plus `visit
{from, saved}` during a correction visit, and units' `visitSpent`: the distance already logged for them in the visited phase), `score {p1|p2: {primary, secondary, cp, secondaries, history}}`,
`log`, `obstacles` (solid/low terrain polygons). Units gain `wounds` (W per model), per-model `wounds`, `casualties`, `effects` (with expiry),
`locationState: destroyed`, `datasheet`, `keywords`, `oc`, `loadout`.

While `setup.muster` is an object without `done`, the players are choosing armies and the map in the app (the Muster
stage). `get_turn_brief` then carries `muster: {armies, map, ready}` (`ready` once both armies and a map are chosen) and
the readme says to wait with `get_events_since`. Every `propose_*` tool refuses with "Muster happens at the table: the
players pick armies and the map in the app before deployment" and stages nothing. A game made with `create_game` has no
Muster: it starts at deployment, on the map given, with every unit undeployed (a `setup.muster` passed in is dropped).

Every save is a revision in `tabletop_events` (`action`, plus the saved state's `turn`, `log_seq` and `setup`). Most
rows hold only `change`: what that save changed from the previous revision, field by field (`E.stateChange`; units
matched by id, models by `mid`, log entries by `seq` and stored whole, so a revision's log entries come from its change
alone: `E.changeEntries`). A keyframe row holds the whole state in `next_state` instead: a game's first save, and any
save sent without a change (`tabletop_commit(game, expected_revision, state, action, change)`). `prior_state` is kept
only on a game's first save, as revision 0, and not when that state is in Muster: Muster has no history, so replay
starts at the first save after it and that save can't be undone (`historyReader`'s `start` and `hasStart`; a
`prior_state` in Muster saved before this rule is ignored the same way). The state at a revision is rebuilt from the nearest keyframe at or before
it by applying the changes after it (`E.stateAt`). The app holds the open game's history in memory (`E.historyCache`): saves send their change, and undo,
redo and roll back rebuild states there. A reach back to a revision memory can't rebuild fetches only the rows it
lacks, once: from just after the newest state it holds below that revision (else from the nearest keyframe)
(`E.historyReader`).
`get_events_since` reads each revision's entries from its change, naming units from the game as it is now, and its
`changes` from the events the save recorded with its change (`E.recordChange` stores `E.describeChanges` in the
change's `e`), so they read the same as a comparison of the states before and after. A game's first save, which
holds both (unless the state before is in Muster), is compared that way; any other keyframe reports only its phase change, as does a change row without a list of events. `changes` lists units removed
(`removed`, named from the state before) as well as added. A `moved` change's `distance` is the route's cost when the unit
moved along a route this phase (the distance its log entry gives), else the straight distance. Nothing is deleted: undo saves
an earlier state again as a revision with action `undo`, and redo re-applies an undone one with action `redo`.
`E.savedHistory` works out which revisions are still in effect. `get_events_since` reports undo and redo revisions
with their action and changes like any other revision, plus a `note` saying a change was taken back or re-applied, and
`log`: the log entries that revision added, as text. An undo's `log` lines start with `restored: `: they are entries the
undo put back as they were before the change it took back, not new actions.

### Model stats
A model's stats, keywords and weapons are looked up through its unit's datasheet and the model's kind (the "Boss"
line of Grunts), never copied into the game: `E.useDatasheets(catalog)` once, then `E.modelView(unit, model)` (datasheet line
plus current wounds, effects and position), `E.maxWounds`, and `E.groupModels(state, unit)` for a unit with its attached
characters, each model with its own datasheet. The game keeps current state and values set by hand (`unit.override`,
e.g. `{W: 4}`). `get_unit` returns `stats` per model kind. Cover eligibility is decided per target model from its own keywords.

### The log
`state.log` is the whole battle, every entry kept. It is written by the engine, so app and AI changes log alike. Every entry has `round`, `side`,
`phase` (when it happened) and `seq` (numbered per game, so the entries one revision added can be found with `E.revisionEntries`).
Kinds:
- `move`: one per unit per phase and kind of move (`mode`: one of `E.MOVE_MODES`), with `from`, `to` (x, y,
  angle) and `distance` (furthest model; the route's cost when the move went round something, with `routed: true`).
  `paths` is every model's way, `[{mid, pts: [[x, y, angle], ...]}]`: from the model's start, through its route's
  corners, to its end, at least two points (a straight move has two). `angle` is the model's heading at that point, 0 to 360:
  the unit's heading plus the model's own facing within the unit. Paths are keyed by the model's number, so a model removed
  or returned later in the phase keeps its own. `moveKind` is the type of move (`move`, `advance`, `fall_back`,
  `charge`...) and gives the text its verb: "advances 9.5″ (route)". Updated in place by later saves in the same phase,
  never duplicated; it goes away if the unit ends where it started. Moves are recorded at each save and before a phase
  change resets origins. None before the game starts.
  A move made during a correction visit is a separate entry with `correction: true`: an adjustment to the board, not a
  new move. Its text names the move's type when it is not a plain move, and the route: "adjusted 3.2″ (advance, route,
  correction)".
  When a visit moves a unit that had already moved in the phase the visit returns to, that phase's move entry is still
  open: it takes in the correction too, ending where the unit now stands, with its points after the start moved by the
  correction, and it is marked `nudged: true`. A replay draws a `nudged` entry's paths as they are and skips that unit's
  correction entries logged before a `visit_end` whose `to` is the entry's round, side and phase, back to that visit's
  `visit`: they are already in it. An entry written after the visit is never `nudged`. Each path starts where its model was when the move began: a
  move measured again from somewhere it was never recorded keeps that point as a corner.
- `advance` (`dice`, `allowance`, and `rolledBy` (`server` or `ai`) when the MCP server or the AI supplied the die) and `charge` (`dice`, `roll`, `allowance`, `target`, `distance`, `reachable`). A charge
  succeeds when the roll exceeds the straight-line distance between the closest models, ignoring terrain, and at least one
  model can make a legal move that ends within engagement range (2″) of the target. `reachable` checks the first
  condition only; whether a legal path exists is up to the player.
- `placement`: a change of location since the last save (`action`: deploy, reserves, embark (with `transport`), disembark,
  drop in, quick arrival, deploy reserves, undeploy), with the position when it lands on the table. During deployment the
  entry follows the unit to its final spot.
- `stratagem`: `side`, `name`, `cp`, `unit`/`unitName`, `cpFrom`, `cpTo`.
- `casualties` lists the removed models by number, kind and gear (`models`).
- `visit` and `visit_end`: a correction visit began (`to`: the phase visited) or ended (`to`: the phase returned to).
- `attack`, `damage`, `destroyed`, `revive`, `restored`, `effect`, `phase`, `phase_set`, `score`,
  `deployment_start`, `deployment_end`.
- `proposal`: added to an AI proposal with its note. Every entry the proposal added carries `by: "ai"`. When the proposal
  is approved, the entry gains `via` (`app` or `chat`, where it was approved); its text reads "AI proposal approved in chat"
  for a chat approval.

An entry the player recorded afterwards for an earlier moment (VP scored at the end of the opponent's turn, say) has that
moment's `round`/`side`/`phase` and `late`: the turn it was actually added in. It is appended, not inserted; history isn't rewritten.

Undo needs no entry: the undo revision's state, and so its log, is the earlier one.

### Branches and replay
A branch is a new game made by `tabletop_branch(game, revision, name, state)` from the state saved at that revision (0: the state before
the first save), which the app rebuilds and sends. It records `parent_game_id` and `parent_revision`, and its history starts there. The app's replay viewer steps
through a game's effective history (undone revisions left out; a branch first shows its parent's history up to the branch point),
captions each step from the log entries it added (`E.stepCaption`), and offers bookmarks (`E.replayBookmarks`): armies entered,
deployment done, and the start of each player turn. The viewer never changes the game; "Branch from here" creates a branch.

## Tests
`npm test` — engine unit tests and an MCP handler harness with a stubbed database.
