// The engine knows neutral effect ids; every keyword, mechanic and faction name comes from the content's vocabulary.
import { test, afterEach } from "node:test";
import assert from "node:assert/strict";
import * as E from "../js/engine.js";
import { loadFixture } from "./fixtures/content.js";

const vocab = loadFixture("rules").vocabulary;
afterEach(() => E.setVocabulary(null));

test("weapon keywords map to effect ids through the vocabulary, values and target conditions included", () => {
  E.setVocabulary(vocab);
  const r = E.weaponRules({ kw: ["SPRAY", "EXTRA HITS 2", "SURE KILL: non-VEHICLE", "BANE-BEAST 4+", "SEARING D3", "SCATTER 1", "PAIRED"] }, ["INFANTRY"]);
  assert.equal(r.autoHit, true);
  assert.equal(r.critExtraHits, "2");
  assert.equal(r.critAutoWound, true);
  assert.deepEqual(r.critWoundsVs, [], "BANE-BEAST does not apply to INFANTRY");
  assert.equal(r.halfRangeDamage, "D3");
  assert.equal(r.perFiveAttacks, 1);
  assert.equal(r.woundReroll, true);
  assert.deepEqual(E.weaponRules({ kw: ["BANE-BEAST 4+"] }, ["BEAST"]).critWoundsVs, [{ keyword: "BEAST", on: 4 }]);
  assert.equal(E.weaponRules({ kw: ["SURE KILL: non-VEHICLE"] }, ["VEHICLE"]).critAutoWound, undefined);
});

test("with no vocabulary, keywords are inert and nothing throws", () => {
  const r = E.weaponRules({ kw: ["SPRAY", "EXTRA HITS 2", "BANE-BEAST 4+"] }, ["BEAST"]);
  assert.deepEqual(r, { critWoundsVs: [] });
  assert.equal(E.ignoreWoundsOn({ abilities: [{ name: "Shrug Off 5+" }] }, {}), null);
});

test("the ignore-wounds ability is read through its vocabulary name", () => {
  E.setVocabulary(vocab);
  assert.equal(E.ignoreWoundsOn({ abilities: [{ name: "Shrug Off 5+" }, { name: "Tough", summary: "it has Shrug Off 4+ while near a medic" }] }, {}), 4);
});

test("display names come from the vocabulary, with neutral defaults", () => {
  assert.equal(E.label("shaken"), "Shaken");
  assert.equal(E.effectName("critExtraHits", "2"), "critical hits score 2 extra hits");
  E.setVocabulary(vocab);
  assert.equal(E.label("shaken"), "Rattled");
  assert.equal(E.effectName("critExtraHits", "2"), "Extra Hits 2");
});

test("factions come from the vocabulary: a sheet's faction keywords and an army list's faction name", () => {
  E.setVocabulary(vocab);
  assert.equal(E.stratFaction({ faction_keywords: ["WARDEN"] }), "wardens");
  assert.equal(E.stratFaction({ faction: "dark-wardens" }), "wardens");
  assert.equal(E.sideFaction({ rosters: { p1: { faction: "Grunts" } } }, "p1"), "marauders");
  E.setVocabulary(null);
  assert.equal(E.stratFaction({ faction: "marauders" }), "marauders", "without a vocabulary the sheet's own faction is used");
});

test("rule tags use the vocabulary's phrases", () => {
  E.setVocabulary(vocab);
  const t = E.tagRule({ name: "Rough Shove", summary: "Melee attacks get +1 to hit while roused." });
  assert.ok(t.conditions.includes("roused"), JSON.stringify(t.conditions));
});

test("an effect named by the vocabulary's label counts as that mechanic (shaken from an AI proposal)", () => {
  E.setVocabulary(vocab);
  const u = { effects: [{ id: "e1", label: "Rattled" }] };
  assert.equal(E.hasEffect(u, "shaken"), true);
});

test("the hard-to-hit penalty applies once when both the ability and its quick effect are on the target", () => {
  E.setVocabulary(vocab);
  const fx = E.quickEffects().find((q) => q.key === "hardToHit");
  const target = { name: "T", effects: [] };
  E.addEffect({ units: [target] }, target, fx);
  const c = E.attackConditions({ weapon: { name: "Rifle", kw: [] }, attacker: { name: "A" }, target, targetSheet: { abilities: [{ name: "Veiled" }] }, melee: false });
  assert.equal(E.conditionEffects(c).hit, -1, JSON.stringify(c.map((x) => x.id)));
});
