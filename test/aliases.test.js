// Canonical terms are the engine's own (neutral English). A name the content gives a mechanic is an alias: every
// interface shows it in preference, and every input accepts it as well as the canonical term.
import { test, afterEach } from "node:test";
import assert from "node:assert/strict";
import * as E from "../js/engine.js";
import { loadFixture } from "./fixtures/content.js";

const vocab = loadFixture("rules").vocabulary;
afterEach(() => E.setVocabulary(null));

test("arrival actions: the canonical name or the content's name, any case, gives the canonical action", () => {
  E.setVocabulary(vocab);
  assert.equal(E.canonicalArrival("drop in"), "drop in");
  assert.equal(E.canonicalArrival("Drop In"), "drop in");
  assert.equal(E.canonicalArrival("fast drop"), "quick arrival");
  assert.equal(E.canonicalArrival("quick arrival"), "quick arrival");
  assert.equal(E.canonicalArrival("deploy reserves"), "deploy reserves");
  assert.equal(E.canonicalArrival("teleport"), "teleport", "unknown names pass through");
});

test("the log shows the content's name for an arrival", () => {
  E.setVocabulary(vocab);
  assert.match(E.entryText({ kind: "placement", name: "Grunts", action: "quick arrival" }), /Fast Drop/);
});

test("rule tags: shown by the content's name, and found by either name", () => {
  E.setVocabulary(vocab);
  assert.equal(E.tagDisplay("nerve_test"), "steady_check");
  assert.equal(E.tagDisplay("shaken"), "rattled");
  assert.equal(E.tagDisplay("advance"), "advance", "no content name: the canonical tag");
  const rules = [{ name: "Hold Fast", summary: "Re-roll a nerve test for this unit." }, { name: "Grim", summary: "While shaken, +1 OC." }];
  assert.deepEqual(E.queryRules(rules, { event: ["steady_check"] }).map((r) => r.name), ["Hold Fast"]);
  assert.deepEqual(E.queryRules(rules, { event: ["Steady Check"] }).map((r) => r.name), ["Hold Fast"]);
  assert.deepEqual(E.queryRules(rules, { event: ["nerve_test"] }).map((r) => r.name), ["Hold Fast"]);
  assert.deepEqual(E.queryRules(rules, { condition: ["rattled"] }).map((r) => r.name), ["Grim"]);
});

test("an effect label given by the content's name counts as the mechanic", () => {
  E.setVocabulary(vocab);
  assert.equal(E.hasEffect({ effects: [{ label: "rattled" }] }, "shaken"), true);
  assert.equal(E.hasEffect({ effects: [{ label: "Shaken" }] }, "shaken"), true, "the canonical name still works");
});
