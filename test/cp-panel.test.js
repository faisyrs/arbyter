// What the Command points panel shows (js/ui/cp.js), checked against the engine's ledger and offers.
import { test } from "node:test";
import assert from "node:assert/strict";
import * as E from "../js/engine.js";
import { cpRowText, cpRoundRows, splitCpOffers, appliedRuleKey, cpGainedText, discardLabel } from "../js/ui/cp.js";

test("ledger rows read as the panel lists them", () => {
  assert.equal(cpRowText({ delta: 1, source: "command", reason: "command phase" }), "+1 command phase");
  assert.equal(cpRowText({ delta: 1, source: "rule", rule: "Loud Drums", reason: "Loud Drums" }), "+1 Loud Drums");
  assert.equal(cpRowText({ delta: -2, source: "stratagem", reason: "Hold" }), "−2 Hold");
  assert.equal(cpRowText({ delta: 1, source: "discard", reason: "Card A" }), "+1 discard: Card A");
  assert.equal(cpRowText({ delta: -1, source: "discard", reason: "Card A", gain: true }), "−1 discard: Card A");
  assert.equal(cpRowText({ delta: -1, source: "manual", reason: "spent" }), "−1 spent");
  assert.equal(cpRowText({ delta: -1, source: "rule", rule: "Loud Drums", gain: true }), "−1 Loud Drums (taken back)");
});

test("only this round's rows are listed, with the over-the-cap mark", () => {
  const s = E.upgradeState({ board: { width: 44, height: 60 }, units: [] });
  const round = E.moment(s).round;
  for (let i = 0; i < 4; i++) E.cpChange(s, "p1", 1, { reason: "gained", source: "manual" });
  const rows = cpRoundRows(s.score.p1.cpLog, round);
  assert.equal(rows.length, 4);
  assert.deepEqual(rows.map((r) => r.over), [false, false, false, true]);
  assert.equal(cpRoundRows(s.score.p1.cpLog, round + 1).length, 0);
  const g = cpGainedText(E.cpStatus(s, "p1"));
  assert.equal(g.text, "Gained this round 4/3");
  assert.equal(g.warning, "over the 3-per-round cap (only if a rule allows it)");
  assert.equal(cpGainedText({ gained: 2, cap: 3 }).warning, null);
});

test("offers split into added, buttons and reminders; a taken-back auto rule becomes a button", () => {
  const offers = [
    { rule: { name: "Loud Drums" }, cp: 1, when: "round_start", auto: true, key: "1/p1/Loud Drums" },
    { rule: { name: "Hail of Lead" }, cp: 1, when: "round_start", auto: false, key: "1/p1/Hail of Lead" },
    { rule: { name: "Scrounge" }, cp: 1, when: "other", auto: false, key: "1/p1/Scrounge" },
  ];
  const a = splitCpOffers(offers, [], 1);
  assert.deepEqual([a.auto, a.buttons, a.reminders].map((l) => l.map((o) => o.rule.name)), [["Loud Drums"], ["Hail of Lead"], ["Scrounge"]]);
  const log = [{ round: 1, delta: 1, source: "rule", rule: "Loud Drums", gain: true }, { round: 1, delta: -1, source: "rule", rule: "Loud Drums", gain: true }];
  const b = splitCpOffers(offers, log, 1);
  assert.deepEqual(b.auto, []);
  assert.deepEqual(b.buttons.map((o) => o.rule.name), ["Loud Drums", "Hail of Lead"]);
  assert.deepEqual(splitCpOffers(offers, log, 2).auto.map((o) => o.rule.name), ["Loud Drums"]); // a new round adds it again
});

test("the applied key of a rule this round is found by its round and name", () => {
  const keys = ["1/p1/Loud Drums", "2/p2/Loud Drums", "2/p1/Lucky Charm"];
  assert.equal(appliedRuleKey(keys, 2, "Loud Drums"), "2/p2/Loud Drums");
  assert.equal(appliedRuleKey(keys, 2, "Lucky Charm"), "2/p1/Lucky Charm");
  assert.equal(appliedRuleKey(keys, 3, "Loud Drums"), null);
  assert.equal(appliedRuleKey(keys, 2, "Drums"), null);
});

test("a taken-back rule is offered again by the engine and the app shows it as a button", () => {
  const s = E.upgradeState({ board: { width: 44, height: 60 }, units: [] });
  const round = E.moment(s).round, key = round + "/p1/Loud Drums";
  let r = E.apply(s, { type: "cp", side: "p1", delta: 1, reason: "Loud Drums", source: "rule", rule: "Loud Drums", key });
  r = E.apply(r.state, { type: "cp", side: "p1", delta: -1, reason: "Loud Drums", source: "rule", rule: "Loud Drums", key, gain: true });
  const sc = r.state.score.p1;
  assert.equal(appliedRuleKey(sc.cpRulesApplied, round, "Loud Drums"), null);
  const split = splitCpOffers([{ rule: { name: "Loud Drums" }, cp: 1, when: "round_start", auto: true, key }], sc.cpLog, round);
  assert.equal(split.buttons.length, 1);
  assert.equal(cpRoundRows(sc.cpLog, round).map((x) => x.text).join(", "), "+1 Loud Drums, −1 Loud Drums (taken back)");
});

test("the Discard button says whether the discard earns CP, from the engine's discardCpNow", () => {
  const s = E.upgradeState({ version: 2, board: { width: 44, height: 60 }, setup: { players: { p1: { role: "attacker" }, p2: { role: "defender" } } }, units: [] });
  E.finishDeployment(s, { firstSide: "p1" });
  assert.equal(discardLabel(E.discardCpNow(s, "p1")), "Discard (no CP: only at the end of your turn)");
  while (s.turn.phase !== "end") E.advancePhase(s);
  assert.equal(discardLabel(E.discardCpNow(s, "p1")), "Discard (+1 CP)");
  assert.equal(discardLabel(E.discardCpNow(s, "p2")), "Discard (no CP: only at the end of your turn)");
  E.cpChange(s, "p1", 1, { reason: "x", source: "manual" });
  assert.equal(discardLabel(E.discardCpNow(s, "p1")), "Discard (no CP: cap reached)");
});

test("in the round's first turn the panel says what is held for the next command phase, and a gain past the room is over on its own row", () => {
  assert.equal(cpGainedText({ gained: 2, cap: 3, held: 1 }).text, "Gained this round 2/3 · 1 held for the next command phase");
  assert.equal(cpGainedText({ gained: 2, cap: 3, held: 1 }).over, false);
  assert.equal(cpGainedText({ gained: 2, cap: 3, held: 0 }).text, "Gained this round 2/3");
  const s = E.upgradeState({ version: 2, board: { width: 44, height: 60 }, setup: { players: { p1: { role: "attacker" }, p2: { role: "defender" } } }, units: [] });
  E.finishDeployment(s, { firstSide: "p1" });
  assert.equal(E.cpStatus(s, "p1").held, 1);
  let r = E.apply(s, { type: "cp", side: "p1", delta: 1, reason: "Rule A", rule: "Rule A", key: "1/p1/Rule A" });
  assert.equal(r.applied[0].over, false, "within the room");
  r = E.apply(r.state, { type: "cp", side: "p1", delta: 1, reason: "Rule B", rule: "Rule B", key: "1/p1/Rule B" });
  assert.equal(r.applied[0].over, true, "past the room: over");
  const st = r.state;
  assert.equal(st.score.p1.cpLog.at(-1).over, true, "the gain that went past is marked");
  const g = cpGainedText(E.cpStatus(st, "p1"));
  assert.equal(g.text, "Gained this round 3/3 · 1 held for the next command phase"); assert.equal(g.over, true);
  while (!(st.turn.active === "p2" && st.turn.phase === "command")) E.advancePhase(st);
  const cmd = st.score.p1.cpLog.at(-1);
  assert.equal(cmd.source, "command"); assert.equal(cmd.over, undefined, "the command phase's own CP is not the one marked");
  assert.equal(E.cpStatus(st, "p1").held, 0);
});
