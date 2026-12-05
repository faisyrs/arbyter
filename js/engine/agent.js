// Engine module: agent. Part of the shared engine (no DOM, no network); js/engine.js is the public entry.
import { normName } from "./datasheets.js";
import { PHASE_LABEL, deploymentStatus, musterActive, sideName } from "./state.js";

// ───────────────────────── MCP readme: guidance attached to every tool result ─────────────────────────
const MOVE_TOOLS = ["plan_move", "plan_arrival", "propose_changes", "propose_move", "propose_location", "propose_deployment", "measure", "check_coherency"];
/** Tool groups a note can name instead of tool names. */
export const NOTE_TOOL_GROUPS = { move: MOVE_TOOLS, shoot: ["find_targets", "check_visibility", "propose_changes"], plan: ["get_turn_brief"], rules: ["search_rules", "get_stratagems", "get_datasheet"] };

export const PHASE_GUIDE = {
  deployment: { yours: "Deployment: get_map for zones; propose_deployment for the whole army; remember units that deploy forward or move before the battle, and units kept in reserves.", opponents: "Opponent deploying: note where their threats are." },
  command: { yours: "Command phase: CP gained; nerve tests for units below half strength; check command-phase abilities/stratagems (search_rules now=true) and what scores now (get_applicable_scoring).", opponents: "Opponent's Command phase: note their CP and any shaken units." },
  movement: { yours: "Movement: plan_move for every move (nearest the target; once it reaches, the least move, so a unit already there stays put: aim it at where you want it this turn; to hold an objective and still edge toward a further goal, aim at the goal with on_objective: true), plan_arrival for reserves and disembarking; then ONE propose_changes with their changes as given. Plans read the saved game, not your pending proposal, so two planned units can claim the same ground; propose_changes then warns '<A> overlaps <B>'. If it does, propose the units that are clear, wait for approval, then plan and propose the rest. A unit that won't shoot or charge: check min_advance (the lowest Advance roll that reaches; 0: no Advance needed). To Advance: propose the Advance alone (server rolls; re-roll if advance_rerolls lists a rule, or for 1 CP) and wait for approval (get_events_since); then plan_move with that advance_roll and propose the moves. Consider Fall Back, objectives and coherency; search_rules event=['normal_move','advance','ingress'] for unit tricks.", opponents: "Opponent's Movement: end-of-phase reactions (reaction fire, quick arrivals) — get_stratagems turn=opponents phase=movement." },
  shooting: { yours: "Shooting: for each unit find_targets (equipped weapons, per-model line of sight), then search_rules {unit, event:['select_to_shoot']} and get_stratagems now=true before proposing the damage you inflict. Propose it as attack with your save dice (saves, ap, damage): the engine allocates it by group.", opponents: "Opponent's Shooting: when your units are targeted consider defensive rules/stratagems (search_rules event=['targeted'] turn=opponents). The player applies damage to you." },
  charge: { yours: "Charge: charge roll 2D6 vs distance (enemies within 12″); check modifiers (search_rules event=['charge']) and the risk of reaction fire.", opponents: "Opponent's Charge: counter-charge / reaction fire options — get_stratagems phase=charge turn=opponents." },
  fight: { yours: "Fight: chargers fight first, then alternate; pile in and consolidate 3″; search_rules event=['select_to_fight'] and melee stratagems. Propose damage as attack with your save dice (saves, ap, damage).", opponents: "Opponent's Fight: you still fight with engaged units in alternation; check melee and defensive stratagems." },
  end: { yours: "End of turn: score your end-of-turn objectives (and end-of-round ones on the round's second turn) with score/secondary — get_applicable_scoring shows what scores now, and search_rules event=['end_of_turn'] finds end-of-turn rules (phase \"end\" returns only any-phase entries); you may discard secondary missions for 1 CP each, within the 3-per-round cap; then propose {op:\"phase\", to:\"next\"} to pass the turn.", opponents: "Opponent's End of turn: they score and may discard secondaries; your turn starts when they pass it. Score any of your conditions that score at the end of either player's turn." },
};
export const TOOL_GUIDE = {
  list_games: "Next: get_turn_brief(game_id, side). Record your plan with agent_notes so it is repeated in later results.",
  get_turn_brief: "Next: query only what you need (find_targets, search_rules, get_stratagems now=true), then stage everything in ONE propose_changes.",
  propose_changes: "Next: tell the player what you proposed and wait with get_events_since(since_revision). Never commit_move without explicit approval.",
  propose_move: "Next: tell the player and wait with get_events_since. Prefer one propose_changes per phase.",
  propose_location: "Next: tell the player and wait with get_events_since.",
  plan_move: "Pass placement.moves to propose_changes as they are. complete false with continue: call plan_move again with {game_id, continue} to carry the search on; without continue, take the best placement, or try a nearer target or fewer conditions.",
  plan_arrival: "Pass placement.changes to propose_changes as they are. complete false with continue: call plan_arrival again with {game_id, continue} to carry the search on; without continue, take the best placement.",
  propose_deployment: "Next: tell the player and wait with get_events_since.",
  commit_move: "Resolved as the player said. After an approval, continue with the next step of the phase, or get_turn_brief; after a rejection, ask what they want instead.",
  get_events_since: "If the player moved your units or applied damage, re-check (get_turn_brief) before acting.",
  find_targets: "Counts use equipped weapons and per-model line of sight. Check abilities (search_rules event=['select_to_shoot']) and stratagems before proposing damage.",
  check_visibility: "Visibility is per model; cover applies to a model's shots only if every target model it sees is in cover.",
  get_datasheet: "Abilities include full numbers; search_rules shows which apply in the current situation.",
  search_rules: "Rules come from the unit's abilities, its weapons, army and detachment rules and stratagems; check CP before using stratagems.",
  get_stratagems: "One use of each stratagem per phase; check CP in get_turn_brief.",
  objective_control: "Objectives are terrain-area footprints; any overlap counts. Plan moves to contest or hold them.",
  get_roster: "Per-model loadouts are on the game units (get_unit).",
  agent_notes: "Notes repeat in the readme of matching results. Scope with phases/tools/units/turns; empty scope = always.",
};

/** Does a saved note apply to this call? */
export function noteMatches(note, ctx) {
  const tools = (note.tools || []).flatMap((t) => NOTE_TOOL_GROUPS[t] || [t]);
  if (tools.length && !tools.includes(ctx.tool)) return false;
  if ((note.phases || []).length && !note.phases.includes(ctx.phase)) return false;
  if ((note.turns || []).length && ctx.turn && !note.turns.includes(ctx.turn)) return false;
  if ((note.units || []).length) {
    const names = (ctx.units || []).map((x) => normName(x));
    if (!note.units.some((u) => names.some((n) => n.includes(normName(u))))) return false;
  }
  return true;
}

/**
 * Short guidance lines for an MCP result: game status from the agent's side, its own matching notes (plan), phase
 * guidance and the usual next step after this tool. ctx: { tool, state?, side?, notes?, units? }.
 */
export function buildReadme(ctx) {
  const lines = [], st = ctx.state, t = st?.turn;
  const side = ctx.side || null;
  const turn = t && side ? (t.active === side ? "yours" : "opponents") : null;
  const muster = !!st && musterActive(st);
  const dep = st && !muster && deploymentStatus(st);
  if (muster) return ["Muster · players are choosing armies and the map in the app; wait with get_events_since."]; // nothing else applies yet
  if (dep?.active && Array.isArray(st.units)) {
    const nm = (x) => sideName(st, x);
    lines.push(`Deployment · ${nm(dep.attacker)} attacker, ${nm(dep.defender)} defender${side ? " · you are " + nm(side) + " (" + side + ")" : ""}`);
    const empty = side ? (dep.emptyTransports?.[side] || []).map((id) => st.units.find((u) => u.id === id)?.name).filter(Boolean) : [];
    if (empty.length) lines.push("Dedicated transport(s) with no unit embarked: " + empty.join(", ") + ". Each must start with a unit embarked (location action 'embark', transport_id).");
    if (dep.done) lines.push("All units placed; players roll off in the app for the first turn (highest goes first).");
    else if (side && dep.next === side) lines.push(`Your turn to place ONE unit (${dep.remaining[side].length} left): propose_deployment {unit, action:'deploy', x, y} wholly inside your deployment zone (or action:'reserves'), then wait for approval. TITANIC units count as two placements.`);
    else lines.push(`${nm(dep.next)} places next (${dep.remaining[dep.next]?.length ?? 0} left)` + (side ? "; wait with get_events_since." : "."));
  } else if (t) lines.push(`Round ${t.round} · ${sideName(st, t.active)} turn · ${PHASE_LABEL[t.phase] || t.phase}${side ? " · you are " + sideName(st, side) + " (" + (turn === "yours" ? "your turn" : "opponent's turn") + ")" : ""}`);
  if (t?.visit) { const f = t.visit.from; lines.push(`Correction visit: the player went back to ${PHASE_LABEL[t.phase] || t.phase} to adjust the board; it returns to Round ${f.round} · ${sideName(st, f.active)} turn · ${PHASE_LABEL[f.phase] || f.phase} next. Moves logged as corrections are adjustments, not new moves.`); }
  const notes = (ctx.notes || []).filter((n) => noteMatches(n, { tool: ctx.tool, phase: t?.phase, turn, units: ctx.units }));
  for (const n of notes) lines.push("📌 " + n.text);
  const g = t && !muster && !dep?.active && PHASE_GUIDE[t.phase];
  if (g && (turn || t.active)) lines.push(g[turn || "yours"]);
  const cpo = side && t?.phase === "command" ? (ctx.cpOffers || []).filter((o) => !o.auto) : [];
  if (cpo.length) lines.push("CP rules to consider: " + cpo.map((o) => `${o.rule?.name || o.rule} +${o.cp} CP (${o.reason})`).join("; ") + " — propose {op:'cp', side, delta, reason, rule, key} if it applies");
  const mine = side ? (ctx.warnings || []).filter((w) => w.side === side) : [];
  if (mine.length) lines.push("Your units with warnings: " + mine.slice(0, 3).map((w) => `${w.unit} (${w.text})`).join("; ") + (mine.length > 3 ? ` and ${mine.length - 3} more` : ""));
  if (TOOL_GUIDE[ctx.tool]) lines.push(TOOL_GUIDE[ctx.tool]);
  if (st && !(ctx.notes || []).length && ["get_turn_brief", "list_games"].includes(ctx.tool)) lines.push("Tip: save your strategy with agent_notes (e.g. {text:'Push the top flank', tools:['move']}) and it will be repeated when relevant.");
  return lines;
}

