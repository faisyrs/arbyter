import { test } from "node:test";
import assert from "node:assert/strict";
import * as E from "../js/engine.js";
import { appSource } from "./app-source.js";

const inf = (id, side, x, y) => ({
  id, name: "U" + id, side, x, y, angle: 0, move: 6, bonus: 0, footprint: { kind: "base", w: 32, l: 32 }, locationState: "deployed",
  models: [{ x: 0, y: 0 }],
});
const game = (units) => E.upgradeState({ version: 2, board: { width: 44, height: 60 }, setup: { players: { p1: { role: "attacker" }, p2: { role: "defender" } }, names: { p1: "Rustbacks", p2: "Glass Choir" } }, units });
const to = (s, phase) => { while (s.turn.phase !== phase) E.advancePhase(s); };

test("the turn has six phases, ending with End of turn", () => {
  assert.deepEqual(E.PHASES, ["command", "movement", "shooting", "charge", "fight", "end"]);
  assert.equal(E.PHASE_LABEL.end, "End of turn");
});

test("fight -> End of turn keeps the turn and the active side; End of turn -> the other side's Command", () => {
  const s = game([inf(1, "p1", 10, 10)]);
  to(s, "fight");
  const r = E.advancePhase(s);
  assert.deepEqual([r.to.round, r.to.active, r.to.phase], [1, "p1", "end"]);
  assert.equal(r.turnEnded, false);
  const cp = s.score.p1.cp;
  const n = E.advancePhase(s);
  assert.deepEqual([n.to.round, n.to.active, n.to.phase], [1, "p2", "command"]);
  assert.equal(n.turnEnded, true);
  assert.equal(s.score.p1.cp, cp + 1, "CP is gained at the next command phase, as before");
});

test("until-end-of-turn effects last through End of turn; end-of-phase effects from Fight expire entering it", () => {
  const u = inf(1, "p1", 10, 10);
  const s = game([u]);
  to(s, "fight");
  E.addEffect(s, u, { label: "Advanced", expires: "end_of_turn" });
  E.addEffect(s, u, { label: "Fought", expires: "end_of_phase" });
  E.advancePhase(s); // -> end
  assert.ok(E.hasEffect(u, "Advanced"));
  assert.ok(!E.hasEffect(u, "Fought"));
  E.advancePhase(s); // -> p2 command
  assert.ok(!E.hasEffect(u, "Advanced"));
});

test("round 5's second End of turn ends the game, which stays in End of turn", () => {
  const s = game([]);
  let r, steps = 0;
  for (; steps < 100; steps++) { r = E.advancePhase(s); if (r.gameOver) break; }
  assert.equal(steps + 1, 5 * 2 * 6, "five rounds of two six-phase turns");
  assert.ok(r.gameOver);
  assert.equal(s.turn.round, 5);
  assert.equal(s.turn.active, "p2");
  assert.equal(s.turn.phase, "end");
  assert.ok(s.turn.over);
  assert.equal(E.phasePrompts(s).at(-1), "Then end the battle.", "the last End of turn has no turn to pass");
});

test("End of turn prompts: score, discard for CP, then pass the turn to the other player", () => {
  const s = game([inf(1, "p1", 10, 10)]);
  to(s, "end");
  assert.deepEqual(E.phasePrompts(s), [
    "Score end-of-turn objectives (and, at the end of the battle round, end-of-round ones).",
    "You may discard secondary missions: 1 CP each, within the 3-per-round cap.",
    "Then pass the turn to Glass Choir.",
  ]);
  E.advancePhase(s); to(s, "end");
  assert.equal(E.phasePrompts(s).at(-1), "Then pass the turn to Rustbacks.");
  s.turn.phase = "fight";
  assert.ok(!E.phasePrompts(s).some((p) => /end-of-turn|end of turn/i.test(p)), "Fight no longer promises end-of-turn scoring");
});

test("the AI is guided through End of turn", () => {
  assert.match(E.PHASE_GUIDE.end.yours, /score/);
  assert.match(E.PHASE_GUIDE.end.yours, /secondary/);
  assert.match(E.PHASE_GUIDE.end.yours, /CP/);
  assert.match(E.PHASE_GUIDE.end.yours, /op:"phase", to:"next"/);
  assert.ok(E.PHASE_GUIDE.end.opponents);
  assert.match(E.PHASE_GUIDE.end.yours, /search_rules event=\['end_of_turn'\]/);
});

test("the app opens Objectives on entering End of turn and passes the turn from it", () => {
  const src = appSource();
  assert.match(src, /r\.to\.phase === "end"/);
  assert.match(src, /"Pass the turn to "/);
  assert.match(src, /"End the battle"/);
  assert.doesNotMatch(src, /endTurn = t\.phase === "fight"/);
});

test("End of turn rules are those tied to the end of the turn, not to the end of a phase", () => {
  const rules = [
    { name: "Last Word", summary: "At the end of your turn, one unit may make a Normal move of D6″." },
    { name: "Parting Volley", summary: "At the end of your opponent's Shooting phase, one unit may shoot." },
    { name: "Hold Fast", summary: "At the end of the Fight phase, each engaged unit gains 1 OC until the end of the turn." },
    { name: "Regroup", summary: "At the end of your Movement phase, a unit may embark." },
    { name: "Reprisal", summary: "At the end of the opponent's Fight phase, one unit may pile in." },
    { name: "Aftershock", summary: "At the end of that unit's Charge phase, it may regroup." },
  ];
  const hits = E.queryRules(rules, { event: "end_of_turn" });
  assert.deepEqual(hits.map((r) => r.name), ["Last Word", "Parting Volley", "Hold Fast", "Regroup"], "the tag matches all four");
  assert.deepEqual(hits.filter(E.endOfTurnRule).map((r) => r.name), ["Last Word"]);
  assert.deepEqual(rules.filter(E.endOfTurnRule).map((r) => r.name), ["Last Word"], "any possessive before the phase name counts");
});

test("the app's End of turn tips leave out end-of-phase rules", () => {
  assert.match(appSource(), /E\.endOfTurnRule/);
});
