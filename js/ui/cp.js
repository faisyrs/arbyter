// What the Command points panel shows, worked out from the game state. Pure: no DOM and no engine calls; the HUD passes
// in the ledger rows (score[side].cpLog), the command-phase offers (E.commandCpOffers) and the rules.

const MINUS = "−";
/** A CP change as the panel lists it: "+1 command phase", "+1 <rule>", "−2 <stratagem>", "+1 discard: <card>". */
export function cpRowText(row) {
  const d = Number(row?.delta) || 0, n = (d < 0 ? MINUS : "+") + Math.abs(d);
  const what = row.source === "command" ? "command phase"
    : row.source === "discard" ? "discard: " + (row.reason || "secondary")
    : row.source === "rule" ? (row.rule || row.reason || "rule") + (d < 0 && row.gain ? " (taken back)" : "")
    : row.reason || (row.source === "stratagem" ? "stratagem" : "manual");
  return n + " " + what;
}

/** This round's CP changes for a side, oldest first, each with its text and whether it went past the cap. */
export function cpRoundRows(cpLog, round) {
  return (cpLog || []).filter((r) => Number(r.round) === Number(round)).map((r) => ({ ...r, text: cpRowText(r), over: !!r.over }));
}

/** The rule names whose CP was taken back this round (a negative rule row that lowered the CP gained). */
function takenBack(cpLog, round) {
  return new Set((cpLog || []).filter((r) => Number(r.round) === Number(round) && r.source === "rule" && Number(r.delta) < 0 && r.gain).map((r) => r.rule || r.reason));
}

/** Splits a side's command-phase offers: auto ones are added by the app, the rest are "+N CP" buttons, and rules timed
    other than a command phase or the start of the round are reminders only. An auto rule the player took back this
    round is a button, so it isn't added again on its own. */
export function splitCpOffers(offers, cpLog, round) {
  const back = takenBack(cpLog, round), auto = [], buttons = [], reminders = [];
  for (const o of offers || []) {
    if (o.when === "other") reminders.push(o);
    else if (o.auto && !back.has(o.rule?.name)) auto.push(o);
    else buttons.push(o);
  }
  return { auto, buttons, reminders };
}

/** The key of a rule's occasion still applied this round (so it can be taken back), or null. Keys read
    "<round>/<active side>/<rule name>". */
export function appliedRuleKey(applied, round, ruleName) {
  const pre = String(round) + "/";
  return (applied || []).find((k) => k.startsWith(pre) && k.slice(k.indexOf("/", pre.length) + 1) === ruleName) || null;
}

/** The panel's line for the CP gained this round against the cap, and the command-phase CP still held for this round
    (cpStatus's held), which counts toward the cap once it arrives. */
export function cpGainedText({ gained, cap, held = 0 }) {
  const over = gained + held > cap;
  return { text: "Gained this round " + gained + "/" + cap + (held ? " · " + held + " held for the next command phase" : ""), over, warning: over ? "over the " + cap + "-per-round cap (only if a rule allows it)" : null };
}

/** The Discard button's words, from E.discardCpNow: whether a discard now earns CP, and why not. */
export function discardLabel({ cp, why }) {
  return cp ? "Discard (+" + cp + " CP)" : why === "notEndOfTurn" ? "Discard (no CP: only at the end of your turn)" : "Discard (no CP: cap reached)";
}
