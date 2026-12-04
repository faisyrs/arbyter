import { test } from "node:test";
import assert from "node:assert/strict";
import * as E from "../js/engine.js";

const game = () => E.upgradeState({ version: 2, board: { width: 44, height: 60 }, setup: { players: { p1: { role: "attacker" }, p2: { role: "defender" } }, names: { p1: "Rustbacks", p2: "Glass Choir" } }, units: [] });
const to = (s, phase) => { while (s.turn.phase !== phase) E.advancePhase(s); };

test("the command phase gives both sides 1 CP, counted as gained", () => {
  const s = game();
  E.advancePhase(s); to(s, "end"); E.advancePhase(s); // into the next command phase
  for (const side of ["p1", "p2"]) assert.equal(E.cpGained(s, side), 1);
  assert.equal(s.score.p1.cpLog.at(-1).source, "command");
  assert.equal(E.cpStatus(s, "p1").cap, 3);
});

test("manual gains may pass the cap and say so; spending does not change gained", () => {
  const s = game();
  s.turn.started = true;
  for (let i = 0; i < 3; i++) E.addVP(s, "p1", "cp", 1, "x");
  const r = E.cpChange(s, "p1", 2, { reason: "rule", source: "rule" });
  assert.equal(r.gained, 5); assert.equal(r.over, true); assert.equal(r.cap, 3);
  assert.equal(r.cp, s.score.p1.cp);
  E.cpChange(s, "p1", -2, { reason: "Strat", source: "stratagem" });
  assert.equal(E.cpGained(s, "p1"), 5);
  assert.equal(E.cpStatus(s, "p1").room, 0);
  assert.equal(s.score.p1.cp, 3);
  assert.equal(E.cpChange(s, "p1", -99, { reason: "x", source: "manual" }).cp, 0);
});

test("a gain's undo (negative with gain true) lowers gained", () => {
  const s = game();
  E.cpChange(s, "p1", 1, { reason: "a", source: "rule" });
  E.cpChange(s, "p1", -1, { reason: "undo", source: "rule", gain: true });
  assert.equal(E.cpGained(s, "p1"), 0);
});

test("the stratagem spend is a ledger row", () => {
  const s = game(); s.score.p1.cp = 4;
  E.useStratagem(s, "p1", { name: "Hold", cp: 1 });
  assert.equal(s.score.p1.cp, 3);
  const row = s.score.p1.cpLog.at(-1);
  assert.deepEqual([row.delta, row.source, row.reason, row.gain], [-1, "stratagem", "Hold", false]);
});

test("discarding gains 1 CP while room remains, else 0 and capped; undiscard takes back what it gained", () => {
  const s = game();
  to(s, "end"); // p1's End of turn: room is 3 - 1 still due = 2
  for (const n of ["A", "B", "C"]) E.setSecondary(s, "p1", { name: n });
  const a = E.setSecondary(s, "p1", { name: "A", discard: true });
  assert.equal(a.cp, 1); assert.equal(s.score.p1.cp, 1);
  assert.equal(s.score.p1.secondaries[0].cpGained, 1);
  E.cpChange(s, "p1", 2, { reason: "r", source: "rule" }); // gained now 3
  const b = E.setSecondary(s, "p1", { name: "B", discard: true });
  assert.equal(b.cp, 0); assert.equal(b.capped, true);
  assert.equal(s.score.p1.secondaries[1].cpGained, 0);
  const before = s.score.p1.cp;
  E.setSecondary(s, "p1", { name: "B", discard: false });
  assert.equal(s.score.p1.cp, before);
  E.setSecondary(s, "p1", { name: "A", discard: false });
  assert.equal(s.score.p1.cp, before - 1);
  assert.equal(E.cpGained(s, "p1"), 2);
});

test("a new round resets gained", () => {
  const s = game();
  E.cpChange(s, "p1", 3, { reason: "r", source: "rule" });
  E.setPhase(s, { round: 2 });
  assert.equal(E.cpGained(s, "p1"), 0);
  assert.equal(E.cpGained(s, "p1", 1), 3);
});

test("addVP cp still works and is manual", () => {
  const s = game();
  const r = E.addVP(s, "p1", "cp", 2, "fix");
  assert.equal(r.cp, 2);
  assert.equal(s.score.p1.cpLog.at(-1).source, "manual");
  assert.equal(s.log.at(-1).kind, "score");
});

test("a zero or NaN change does nothing", () => {
  const s = game(); const n = s.log.length;
  for (const d of [0, NaN, undefined]) E.cpChange(s, "p1", d, { reason: "x", source: "rule" });
  assert.equal(s.score.p1.cpLog.length, 0); assert.equal(s.log.length, n); assert.equal(s.score.p1.cp, 0);
});

test("addVP cp reports gained, cap and over, and marks the ledger row that went over", () => {
  const s = game();
  const r1 = E.addVP(s, "p1", "cp", 3, "a");
  assert.deepEqual([r1.gained, r1.cap, r1.over], [3, 3, false]);
  assert.equal(s.score.p1.cpLog.at(-1).over, undefined);
  const r2 = E.addVP(s, "p1", "cp", 1, "b");
  assert.deepEqual([r2.gained, r2.over], [4, true]);
  assert.equal(s.score.p1.cpLog.at(-1).over, true);
  assert.equal(s.score.p1.history.length, 2);
  assert.equal(s.log.filter((e) => e.kind === "score").length, 2, "one score entry per change");
});

test("advancePhase with autoCP false gives no CP and no ledger row", () => {
  const s = game();
  to(s, "end"); E.advancePhase(s, { autoCP: false });
  assert.equal(s.score.p1.cp, 0); assert.equal(s.score.p2.cp, 0);
  assert.equal(s.score.p1.cpLog.length, 0); assert.equal(s.score.p2.cpLog.length, 0);
});

/* ---------- extra-CP rules and command-phase offers ---------- */
const WARLORD_RULE = "If your Warlord has this ability, gain 1CP at the start of each battle round.";
const cpLib = () => ({
  rules: {
    factions: { marauders: { army: [{ name: "Big Shout", summary: WARLORD_RULE }, { name: "Steady Ranks", summary: "Your units may re-roll a nerve test." }] } },
    detachments: { marauders: {
      "Test Horde": { name: "Loud Drums", summary: "Gain 1CP at the start of each battle round.",
        enhancements: [{ name: "Lucky Charm", summary: "Gain 1CP in your Command phase." }, { name: "Shiny Hat", summary: "The bearer has +1 Leadership." }] },
      "Test Gunline": { name: "Hail of Lead", summary: "While you control the middle objective, gain 1CP at the start of each battle round." },
    } },
  },
  abilities: {
    "Test-Boss": [["Big Shout", "faction", ""], ["Bossy", "datasheet", "Once per turn, re-roll one hit roll."]],
    "Test-Grunts": [["Battle Cry", "faction", ""], ["Scrounge", "datasheet", "Each time this unit ends a move on an objective, gain 1CP."]],
  },
});
const sheetsOf = (u) => [{ slug: u.datasheet, name: u.datasheet }];
const unitAt = (id, side, datasheet, extra = {}) => ({ id, name: datasheet + " " + id, side, datasheet, locationState: "deployed", x: 10, y: 10, models: [{ dx: 0, dy: 0 }], ...extra });
const cpGame = ({ detachment = "Test Horde", warlordSheet = "Test-Boss" } = {}) => {
  const s = game();
  s.rosters = { p1: { faction: "marauders" }, p2: { faction: "marauders" } };
  E.setPlayerSetup(s, "p1", { detachment }); E.setPlayerSetup(s, "p2", { detachment });
  s.units = [unitAt(1, "p1", warlordSheet, { warlord: true, enhancement: "Lucky Charm" }), unitAt(2, "p1", "Test-Grunts"),
    unitAt(3, "p2", warlordSheet, { warlord: true }), unitAt(4, "p2", "Test-Grunts", { locationState: "reserves" })];
  E.upgradeState(s);
  s.turn.started = true;
  return s;
};
const names = (offers) => offers.map((o) => o.rule.name).sort();

test("cpRule reads the warlord round-start rule, a command-phase rule, and an explicit tag", () => {
  const r = E.cpRule({ name: "Big Shout", summary: WARLORD_RULE });
  assert.deepEqual([r.cp, r.when, r.condition], [1, "round_start", "warlord_has"]);
  assert.equal(E.cpRule({ name: "Big Shout", summary: "If a model with this ability is your WARLORD, gain 1CP at the start of each battle round." }).condition, "warlord_has");
  const c = E.cpRule({ name: "Lucky Charm", summary: "Gain 1CP in your Command phase." });
  assert.deepEqual([c.cp, c.when, c.condition], [1, "your_command", null]);
  assert.equal(E.cpRule({ name: "x", summary: "At the start of each of your Command phases, gain one Command point." }).when, "your_command");
  const o = E.cpRule({ name: "Scrounge", summary: "Each time this unit ends a move on an objective, gain 1CP." });
  assert.equal(o.when, "other");
  const w = E.cpRule({ name: "Hail of Lead", summary: "While you control the middle objective, gain 1CP at the start of each battle round." });
  assert.equal(w.when, "round_start"); assert.match(w.condition, /^While you control the middle objective/);
  assert.equal(E.cpRule({ name: "Hoard", summary: "Once per battle, at the start of the battle round, gain 1CP." }).condition, "Once per battle");
  assert.equal(E.cpRule({ name: "Steady Ranks", summary: "Your units may re-roll a nerve test." }), null);
  assert.equal(E.cpRule({ name: "Cheap", summary: "Your first stratagem each phase costs 1CP less." }), null);
  const t = E.cpRule({ name: "Odd", summary: "Something unreadable.", cp: { gain: 2, when: "your_command", condition: null } });
  assert.deepEqual([t.cp, t.when, t.condition], [2, "your_command", null]);
});

test("cpCostRule recognises rules that change stratagem costs", () => {
  assert.ok(E.cpCostRule({ name: "Cheap", summary: "Your first stratagem each phase costs 1CP less." }));
  assert.ok(E.cpCostRule({ name: "Bargain", summary: "CHARACTER units can use a reaction for 1CP less." }));
  assert.ok(E.cpCostRule({ name: "Dear", summary: "Enemy stratagems that target this unit cost 1 CP more." }));
  assert.ok(E.cpCostRule({ name: "Thrift", summary: "Once per battle round, reduce the CP cost of one stratagem by 1." }));
  assert.ok(E.cpCostRule({ name: "Jam", summary: "Increase the CP cost of your opponent's stratagems by 1 this phase." }));
  assert.equal(E.cpCostRule({ name: "Big Shout", summary: WARLORD_RULE }), null);
});

test("sideCpRules gathers army, detachment, enhancement and unit rules, each with its source, once by name", () => {
  const s = cpGame(), rules = E.sideCpRules(s, "p1", cpLib(), sheetsOf);
  const by = Object.fromEntries(rules.map((r) => [r.name, r.source]));
  assert.equal(by["Big Shout"], "Army"); assert.equal(by["Loud Drums"], "Test Horde");
  assert.ok(by["Lucky Charm"]); assert.ok(by["Scrounge"]); assert.ok(by["Bossy"]);
  assert.equal(by["Shiny Hat"], undefined, "only enhancements the army's units carry");
  assert.equal(rules.filter((r) => r.name === "Big Shout").length, 1);
  assert.ok(E.sideCpRules(s, "p2", cpLib(), sheetsOf).some((r) => r.name === "Scrounge"), "units in reserve count");
});

test("an unconditional round-start rule is automatic in the round's first command phase for both sides, and not in the second", () => {
  const s = cpGame({ warlordSheet: "Test-Grunts" }); // warlord lacks Big Shout
  for (const side of ["p1", "p2"]) {
    const o = E.commandCpOffers(s, side, cpLib(), sheetsOf).find((x) => x.rule.name === "Loud Drums");
    assert.ok(o, side); assert.equal(o.auto, true); assert.equal(o.cp, 1);
    assert.equal(o.key, "1/p1/Loud Drums");
  }
  to(s, "end"); E.advancePhase(s); // p2's command phase
  assert.equal(s.turn.active, "p2"); assert.equal(s.turn.phase, "command");
  for (const side of ["p1", "p2"]) assert.equal(E.commandCpOffers(s, side, cpLib(), sheetsOf).find((x) => x.rule.name === "Loud Drums"), undefined);
  assert.deepEqual(names(E.commandCpOffers(s, "p1", cpLib(), sheetsOf).filter((o) => o.rule.name === "Lucky Charm")), [], "your-command rules wait for your own command phase");
  E.advancePhase(s);
  assert.deepEqual(E.commandCpOffers(s, "p1", cpLib(), sheetsOf), [], "nothing outside the command phase");
});

test("a your-command rule is automatic in that army's own command phase only", () => {
  const s = cpGame({ warlordSheet: "Test-Grunts" }); // Big Shout doesn't apply, so the cap leaves room for Lucky Charm
  const o = E.commandCpOffers(s, "p1", cpLib(), sheetsOf).find((x) => x.rule.name === "Lucky Charm");
  assert.equal(o.auto, true);
  assert.equal(E.commandCpOffers(s, "p2", cpLib(), sheetsOf).find((x) => x.rule.name === "Lucky Charm"), undefined);
});

test("a warlord rule is automatic only when the warlord's datasheet has the ability", () => {
  const yes = E.commandCpOffers(cpGame(), "p1", cpLib(), sheetsOf).find((x) => x.rule.name === "Big Shout");
  assert.equal(yes.auto, true);
  const no = E.commandCpOffers(cpGame({ warlordSheet: "Test-Grunts" }), "p1", cpLib(), sheetsOf).find((x) => x.rule.name === "Big Shout");
  assert.equal(no.auto, false); assert.match(no.reason, /Warlord/);
});

test("a condition the engine can't read is never automatic, and an other-time rule is only offered", () => {
  const s = cpGame({ detachment: "Test Gunline" });
  const offers = E.commandCpOffers(s, "p1", cpLib(), sheetsOf);
  const w = offers.find((x) => x.rule.name === "Hail of Lead");
  assert.equal(w.auto, false); assert.match(w.reason, /middle objective/);
  const o = offers.find((x) => x.rule.name === "Scrounge");
  assert.equal(o.auto, false);
});

test("applying an offer with the cp action and its key removes it; the same key twice is refused", () => {
  const s0 = cpGame();
  const o = E.commandCpOffers(s0, "p1", cpLib(), sheetsOf).find((x) => x.rule.name === "Loud Drums");
  const before = s0.score.p1.cp;
  const { state: s1, applied } = E.apply(s0, { type: "cp", side: "p1", delta: o.cp, reason: o.rule.name, source: "rule", rule: o.rule.name, key: o.key });
  assert.equal(s1.score.p1.cp, before + 1);
  assert.equal(applied[0].op, "cp");
  const row = s1.score.p1.cpLog.at(-1);
  assert.deepEqual([row.source, row.rule, row.reason], ["rule", "Loud Drums", "Loud Drums"]);
  assert.deepEqual(s1.score.p1.cpRulesApplied, [o.key]);
  assert.equal(E.commandCpOffers(s1, "p1", cpLib(), sheetsOf).find((x) => x.rule.name === "Loud Drums"), undefined);
  assert.ok(E.commandCpOffers(s1, "p2", cpLib(), sheetsOf).find((x) => x.rule.name === "Loud Drums"), "the other side's offer stays");
  assert.throws(() => E.apply(s1, { type: "cp", side: "p1", delta: 1, reason: "again", source: "rule", key: o.key }), /already/);
  assert.ok(E.AGENT_ACTIONS.includes("cp")); assert.ok(E.ACTION_TYPES.includes("cp"));
});

test("the cp action without a key is a plain change", () => {
  const { state } = E.apply(cpGame(), { type: "cp", side: "p2", delta: -1, reason: "fix" });
  assert.equal(state.score.p2.cpLog.at(-1).source, "manual");
  assert.throws(() => E.apply(cpGame(), { type: "cp", side: "p9", delta: 1 }), /side/i);
});

test("round 1's first command phase, straight after deployment, has its round-start offers", () => {
  const s = cpGame({ warlordSheet: "Test-Grunts" }); s.turn = E.defaultTurn(s.setup); // not started yet
  E.finishDeployment(s, { firstSide: "p1" }); // 1 CP gained, 1 still due: room for one rule
  assert.equal(s.turn.started, false);
  assert.ok(E.commandCpOffers(s, "p1", cpLib(), sheetsOf).some((o) => o.rule.name === "Loud Drums" && o.auto));
  const fresh = game(); // before deployment there are none
  assert.deepEqual(E.commandCpOffers(fresh, "p1", cpLib(), sheetsOf), []);
});

test("a gain that needs a roll, a choice or a trailing condition is not automatic, and timing comes from the gain's sentence", () => {
  const roll = E.cpRule({ name: "a", summary: "At the start of your Command phase, roll one D6: on a 4+, you gain 1CP." });
  assert.equal(roll.when, "your_command"); assert.ok(roll.condition, "a roll is a condition");
  assert.ok(E.cpRule({ name: "b", summary: "Gain 1CP in your Command phase if this unit is on an objective." }).condition);
  assert.ok(E.cpRule({ name: "c", summary: "At the start of the battle round, you can gain 1CP for each unit within range." }).condition);
  const t = E.cpRule({ name: "d", summary: "Pick a unit; it is roused until your next Command phase. Gain 1CP." });
  assert.equal(t.when, "other");
  assert.equal(E.cpRule({ name: "e", summary: "Gain 1CP at the start of each battle round." }).condition, null);
});

test("taking a rule's CP back with gain and its key lowers gained and offers the rule again", () => {
  const s0 = cpGame(), g0 = E.cpGained(s0, "p1");
  const o = E.commandCpOffers(s0, "p1", cpLib(), sheetsOf).find((x) => x.rule.name === "Loud Drums");
  const { state: s1 } = E.apply(s0, { type: "cp", side: "p1", delta: 1, reason: o.rule.name, rule: o.rule.name, key: o.key });
  assert.equal(E.cpGained(s1, "p1"), g0 + 1);
  const { state: s2 } = E.apply(s1, { type: "cp", side: "p1", delta: -1, reason: "undo " + o.rule.name, rule: o.rule.name, key: o.key, gain: true });
  assert.equal(E.cpGained(s2, "p1"), g0);
  assert.deepEqual(s2.score.p1.cpRulesApplied, []);
  assert.ok(E.commandCpOffers(s2, "p1", cpLib(), sheetsOf).some((x) => x.key === o.key));
});

test("a Warlord rule that also needs a roll is not automatic; regain reads as a gain", () => {
  const r = E.cpRule({ name: "a", summary: "If your Warlord has this ability, at the start of each battle round roll a D6: on a 4+, gain 1CP." });
  assert.notEqual(r.condition, "warlord_has"); assert.ok(r.condition);
  const g = E.cpRule({ name: "b", summary: "At the start of each battle round, regain 1CP." });
  assert.deepEqual([g.cp, g.when, g.condition], [1, "round_start", null]);
});

test("commandCpOffers on a state without a turn returns nothing", () => {
  assert.deepEqual(E.commandCpOffers({ units: [], score: {}, setup: { deployed: true } }, "p1", cpLib(), sheetsOf), []);
});

test("isPhaseAdvance tells an advance from setting the turn marker", () => {
  for (const c of [{ op: "phase", to: "next" }, { type: "phase" }]) assert.equal(E.isPhaseAdvance(c), true);
  for (const c of [{ op: "phase", to: "movement" }, { op: "phase", round: 2 }, { op: "phase", visit: true, to: "next" }, { op: "phase", return: true }, { op: "move" }, null]) assert.equal(E.isPhaseAdvance(c), false);
});

/* ---------- the cap with the round's second command phase still due; round 1's command CP; set markers ---------- */
test("the ruleset names the CP each command phase gives", () => {
  assert.equal(E.RULESET.cpPerCommandPhase, 1);
});

test("finishing deployment starts round 1's first command phase with each side's command-phase CP, once", () => {
  const s = game();
  E.finishDeployment(s, { firstSide: "p1" });
  for (const side of ["p1", "p2"]) {
    assert.equal(s.score[side].cp, 1, side);
    const row = s.score[side].cpLog.at(-1);
    assert.deepEqual([row.round, row.phase, row.delta, row.source, row.reason], [1, "command", 1, "command", "command phase"]);
    assert.equal(E.cpGained(s, side), 1);
  }
  E.finishDeployment(s, { firstSide: "p1" }); // finishing again gives nothing more
  assert.equal(s.score.p1.cp, 1);
  const { state } = E.apply(game(), { type: "finish_deployment", firstSide: "p2" });
  assert.deepEqual([state.score.p1.cp, state.score.p2.cp], [1, 1], "the action gives it too");
  // Advancing through round 1 gives the second command phase's CP: 2 each in all.
  to(s, "end"); E.advancePhase(s);
  assert.deepEqual([s.score.p1.cp, s.score.p2.cp, E.cpGained(s, "p1")], [2, 2, 2]);
});

test("room holds back the CP the round's second command phase still owes", () => {
  const s = game();
  E.finishDeployment(s, { firstSide: "p1" });
  assert.equal(E.cpStatus(s, "p1").room, 1, "3 - 1 gained - 1 still due");
  assert.equal(E.cpStatus(s, "p2").room, 1);
  E.cpChange(s, "p1", 1, { reason: "R", source: "rule" });
  assert.equal(E.cpStatus(s, "p1").room, 0);
  to(s, "end");
  E.setSecondary(s, "p1", { name: "A" });
  const e = E.setSecondary(s, "p1", { name: "A", discard: true });
  assert.equal(e.cp, 0); assert.equal(e.capped, true);
  E.advancePhase(s); // p2's command phase
  assert.equal(E.cpGained(s, "p1"), 3); assert.equal(E.cpStatus(s, "p1").room, 0);
  assert.equal(s.score.p1.cpLog.some((r) => r.over), false, "never over the cap");
  assert.equal(E.cpStatus(s, "p2").room, 1, "nothing more is due in the round's second turn");
});

test("an otherwise automatic rule with no room left is offered as a button, saying it is over the cap", () => {
  const s = cpGame(); // round 1, p1's command phase: Big Shout, Loud Drums and Lucky Charm all apply; room is 3 - 1 due = 2
  const offers = E.commandCpOffers(s, "p1", cpLib(), sheetsOf);
  const by = Object.fromEntries(offers.map((o) => [o.rule.name, o]));
  assert.equal(by["Big Shout"].auto, true); assert.equal(by["Loud Drums"].auto, true);
  assert.equal(by["Lucky Charm"].auto, false); assert.match(by["Lucky Charm"].reason, /over the 3-per-round cap/i);
  E.cpChange(s, "p1", 2, { reason: "x", source: "manual" });
  assert.equal(E.commandCpOffers(s, "p1", cpLib(), sheetsOf).filter((o) => o.auto).length, 0);
});

test("a correction visit or a set turn marker into a command phase gives no offers; a real advance does", () => {
  const s = cpGame();
  to(s, "movement");
  E.visitPhase(s, { round: 1, active: "p1", phase: "command" });
  assert.deepEqual(E.commandCpOffers(s, "p1", cpLib(), sheetsOf), [], "visit");
  E.returnFromVisit(s);
  E.setPhase(s, { round: 1, active: "p2", phase: "command" });
  assert.deepEqual(E.commandCpOffers(s, "p2", cpLib(), sheetsOf), [], "set marker");
  assert.deepEqual(E.commandCpOffers(s, "p1", cpLib(), sheetsOf), [], "set marker, other side");
  to(s, "end"); E.advancePhase(s); // round 2, p1's command phase, reached by advancing
  assert.ok(E.commandCpOffers(s, "p1", cpLib(), sheetsOf).some((o) => o.rule.name === "Loud Drums"));
});

/* ---------- cpRule is automatic only for a known-safe wording ---------- */
const autoShape = (summary) => { const c = E.cpRule({ name: "r", summary }); return c && (c.condition === null || c.condition === "warlord_has"); };
test("cpRule keeps the Warlord rule and plain gains automatic", () => {
  assert.equal(E.cpRule({ name: "r", summary: WARLORD_RULE }).condition, "warlord_has");
  assert.equal(E.cpRule({ name: "r", summary: "If a model with this ability is your WARLORD, gain 1CP at the start of each battle round." }).condition, "warlord_has");
  for (const t of ["Gain 1CP at the start of each battle round.", "At the start of each battle round, gain 1CP.", "Gain 1CP in your Command phase.",
    "At the start of each of your Command phases, gain one Command point.", "At the start of each battle round, regain 1CP.", "At the start of your Command phase, you gain 1CP."])
    assert.equal(E.cpRule({ name: "r", summary: t }).condition, null, t);
});
test("cpRule fails closed: a condition anywhere in the text, or a Warlord clause with more to it, is not automatic", () => {
  for (const t of ["Unless your Warlord has been destroyed, at the start of each battle round gain 1CP.",
    "This ability only works while your army holds the high ground. At the start of each battle round, gain 1CP.",
    "If your Warlord has this ability and is on the battlefield, gain 1CP at the start of each battle round.",
    "Gain 1CP at the start of each battle round. You cannot use this ability if you went first.",
    "Gain 1CP at the start of each battle round instead of the usual reward."]) {
    const c = E.cpRule({ name: "r", summary: t });
    assert.ok(c, t); assert.equal(autoShape(t), false, t); assert.equal(typeof c.condition, "string", t);
  }
});
test("a rule by which the opponent gains CP is not this army's gain", () => {
  assert.equal(E.cpRule({ name: "r", summary: "At the start of your Command phase, your opponent gains 1CP." }), null);
});
test("once per battle round is not labelled once per battle", () => {
  const c = E.cpRule({ name: "r", summary: "Once per battle round, at the start of your Command phase, gain 1CP." });
  assert.notEqual(c.condition, "Once per battle"); assert.equal(autoShape("Once per battle round, at the start of your Command phase, gain 1CP."), false);
  assert.equal(E.cpRule({ name: "r", summary: "Once per battle, at the start of the battle round, gain 1CP." }).condition, "Once per battle");
});
test("a gain by each player is this army's too, but not automatic", () => {
  const c = E.cpRule({ name: "r", summary: "At the start of each battle round, each player gains 1CP." });
  assert.ok(c); assert.equal(typeof c.condition, "string");
});

/* ---------- discards: only at the end of your turn; take-backs in the round they were gained ---------- */
test("a discard gains CP only in the discarding side's own End of turn", () => {
  const s = game(); E.finishDeployment(s, { firstSide: "p1" });
  for (const n of ["A", "B", "C"]) E.setSecondary(s, "p1", { name: n });
  E.setSecondary(s, "p2", { name: "D" });
  assert.deepEqual(E.discardCpNow(s, "p1"), { cp: 0, why: "notEndOfTurn" });
  const rows = s.score.p1.cpLog.length;
  const a = E.setSecondary(s, "p1", { name: "A", discard: true });
  assert.deepEqual([a.cp, a.notEndOfTurn, a.capped], [0, true, undefined]);
  assert.equal(s.score.p1.cpLog.length, rows, "no ledger row");
  to(s, "end");
  const d = E.setSecondary(s, "p2", { name: "D", discard: true });
  assert.deepEqual([d.cp, d.notEndOfTurn], [0, true], "not the active side");
  assert.deepEqual(E.discardCpNow(s, "p1"), { cp: 1, why: null });
  const b = E.setSecondary(s, "p1", { name: "B", discard: true });
  assert.deepEqual([b.cp, b.notEndOfTurn], [1, undefined]);
  assert.deepEqual(E.discardCpNow(s, "p1"), { cp: 0, why: "capped" });
});

test("a discard taken back in a later round is a plain -1: it doesn't lower that round's gained", () => {
  const s = game(); E.finishDeployment(s, { firstSide: "p1" });
  E.setSecondary(s, "p1", { name: "A" });
  to(s, "end");
  assert.equal(E.setSecondary(s, "p1", { name: "A", discard: true }).cp, 1);
  assert.equal(s.score.p1.secondaries[0].cpRound, 1);
  while (s.turn.round < 2) E.advancePhase(s);
  const g2 = E.cpGained(s, "p1"), g1 = E.cpGained(s, "p1", 1), cp = s.score.p1.cp;
  E.setSecondary(s, "p1", { name: "A", discard: false });
  assert.equal(s.score.p1.cp, cp - 1);
  assert.equal(E.cpGained(s, "p1"), g2, "round 2's gained is untouched");
  assert.equal(E.cpGained(s, "p1", 1), g1);
  assert.equal(s.score.p1.cpLog.at(-1).gain, false);
});

test("putting back a discarded card that earned CP takes the CP back", () => {
  const s = game(); E.finishDeployment(s, { firstSide: "p1" });
  E.setSecondary(s, "p1", { name: "A" });
  to(s, "end");
  E.setSecondary(s, "p1", { name: "A", discard: true });
  const cp = s.score.p1.cp, g = E.cpGained(s, "p1");
  E.setSecondary(s, "p1", { name: "A", remove: true });
  assert.equal(s.score.p1.cp, cp - 1); assert.equal(E.cpGained(s, "p1"), g - 1);
});

test("the secondary op tells the AI the discard's CP, the cap and the timing", () => {
  const world = { secondaries: [{ mission_name: "A" }, { mission_name: "B" }] };
  let s = game(); E.finishDeployment(s, { firstSide: "p1" });
  for (const n of ["A", "B"]) s = E.apply(s, { type: "secondary", side: "p1", name: n, mode: "tactical" }, world).state;
  const early = E.apply(s, { type: "secondary", side: "p1", name: "A", discard: true }, world);
  assert.deepEqual([early.applied[0].cp, early.applied[0].notEndOfTurn], [0, true]);
  s = early.state; to(s, "end");
  E.cpChange(s, "p1", 1, { reason: "R", source: "rule" }); // no room left
  const capped = E.apply(s, { type: "secondary", side: "p1", name: "B", discard: true }, world).applied[0];
  assert.deepEqual([capped.cp, capped.capped], [0, true]);
});

test("taking back a rule's CP with a key from an earlier round is a plain -1", () => {
  const s0 = cpGame({ warlordSheet: "Test-Grunts" });
  let s = E.apply(s0, { type: "cp", side: "p1", delta: 1, reason: "Loud Drums", rule: "Loud Drums", key: "1/p1/Loud Drums" }).state;
  while (s.turn.round < 2) E.advancePhase(s);
  const g2 = E.cpGained(s, "p1");
  s = E.apply(s, { type: "cp", side: "p1", delta: -1, reason: "Loud Drums", rule: "Loud Drums", key: "1/p1/Loud Drums", gain: true }).state;
  assert.equal(E.cpGained(s, "p1"), g2);
  assert.equal(s.score.p1.cpLog.at(-1).gain, false);
  assert.deepEqual(s.score.p1.cpRulesApplied, []);
});
test("a rule with a second CP gain is not automatic", () => {
  const c = E.cpRule({ name: "r", summary: "Gain 1CP at the start of each battle round. Gain 2CP in your Command phase." });
  assert.ok(c); assert.equal(typeof c.condition, "string");
});

test("taking back a gain under a key that names no round counts as this round's take-back", () => {
  const s = E.upgradeState({ version: E.STATE_VERSION, board: { width: 44, height: 60 }, units: [], setup: { deployed: true } });
  s.turn = { round: 2, active: "p1", first: "p1", phase: "movement", started: true };
  const g0 = E.cpGained(s, "p1");
  let r = E.apply(s, { type: "cp", side: "p1", delta: 1, reason: "Made Up", key: "manual-x" }).state;
  assert.equal(E.cpGained(r, "p1"), g0 + 1);
  r = E.apply(r, { type: "cp", side: "p1", delta: -1, gain: true, reason: "Made Up", key: "manual-x" }).state;
  assert.equal(E.cpGained(r, "p1"), g0, "the take-back lowers this round's gained");
});
