// The attack card's header: the unit and its firing models against the target, the weapon and its count beneath,
// and every name opening its definition.
import { readFileSync } from "node:fs";
import { test } from "node:test";
import assert from "node:assert/strict";
import { appSource } from "./app-source.js";
import { headCounts } from "../js/card/counts.js";

const lab = (unit, mid, weapon, k = 0) => ({ id: `${unit}:${mid}:${weapon}:${k}`, unit: { id: unit }, mid, weapon });

test("the card's names open their definitions", () => {
  const src = appSource();
  assert.match(src, /class: "unit"[\s\S]{0,200}openSheet\(/, "the unit opens its datasheet");
  assert.match(src, /openWeapon\(/, "the weapon opens its profile");
  assert.match(src, /SIDE_COLOR\[A\.v\.side\]/, "the target is in its player's colour");
  assert.match(src, /openSheet\(A\.v/, "the target opens its datasheet");
  assert.match(src, /export function openWeapon\(/);
  assert.doesNotMatch(src, /statsFor|typedStat|c\.nAtk \+ " attacks"/, "the old header's stats and attack count are gone");
});

test("models firing and weapons per model come from the labels the attack fires", () => {
  const one = [lab(1, 1, "Mortar"), lab(1, 2, "Mortar"), lab(1, 3, "Mortar")];
  assert.deepEqual(headCounts(one), { models: 3, weapon: 1 });
  const two = [lab(1, 1, "Gun", 0), lab(1, 1, "Gun", 1), lab(1, 2, "Gun", 0), lab(1, 2, "Gun", 1)];
  assert.deepEqual(headCounts(two), { models: 2, weapon: 2 });
});

test("when the models carry different numbers the weapon shows its total", () => {
  const mixed = [lab(1, 1, "Mortar", 0), lab(1, 1, "Mortar", 1), lab(1, 1, "Mortar", 2), lab(1, 2, "Mortar", 0), lab(1, 3, "Mortar", 0)];
  assert.deepEqual(headCounts(mixed), { models: 3, weapon: 5 });
});

test("without labels the counts fall back to the query", () => {
  assert.deepEqual(headCounts(null, { models: 4, shots: 4 }), { models: 4, weapon: 1 });
  assert.deepEqual(headCounts(null, { models: 2, shots: 6 }), { models: 2, weapon: 3 });
  assert.deepEqual(headCounts(null, { models: 2, shots: 5 }), { models: 2, weapon: 5 });
});

test("the Save tab's line shows Sv, Inv and AP and the Damage tab S and T, as plain values a long press corrects", () => {
  const src = appSource();
  const line = src.slice(src.indexOf("const statLine = "), src.indexOf("const draw = ", src.indexOf("const statLine = ")));
  const target = src.slice(src.indexOf("const targetLine ="), src.indexOf("/* The Hit and Wound tabs' start line"));
  assert.match(target, /" \/ Inv ", shown\("Inv", OWN\.Inv\)/);
  assert.match(line, /step === "damage"[\s\S]{0,200}plain\("S"[\s\S]{0,120}plain\("T"/);
  const shown = src.slice(src.indexOf("const shown = "), src.indexOf("const OWN = ", src.indexOf("const shown = ")));
  assert.match(shown, /holdable\([\s\S]{0,80}openCorrection\(/, "each value is holdable");
  assert.doesNotMatch(shown, /onclick|input/, "no typing");
  assert.match(src, /sh\?\.profiles\?\.\[0\]/, "the target's values are corrected on the first profile");
});

test("the card never prints a missing piece as the word null", () => {
  const card = readFileSync(new URL("../js/card/card.js", import.meta.url), "utf8");
  assert.match(card, /box\.replaceChildren\(\.\.\.\[head, strip, A\.applied \? [^\n]*\]\.filter\(Boolean\)\)/);
});

test("the Save tab compares Sv with AP per group, in one clean line when there is one group", () => {
  const card = readFileSync(new URL("../js/card/card.js", import.meta.url), "utf8");
  const stat = card.slice(card.indexOf("const statLine ="), card.indexOf("const draw = () =>"));
  assert.doesNotMatch(stat, /Sv by group/, "no save line above the tabs");
  assert.match(card, /const needText = \(g\) =>[\s\S]{0,200}" · AP " \+ apShown\(\)/);
  const groups = card.slice(card.indexOf("const groupList ="), card.indexOf("// The save dice lowest first"));
  assert.match(groups, /if \(st\.groups\.length < 2\) return null/, "one group: nothing to order");
  const target = card.slice(card.indexOf("const targetLine ="), card.indexOf("/* The Hit and Wound tabs' start line"));
  assert.match(target, /st\.groups\?\.length === 1/);
  assert.match(target, /plain\("AP", st\.char\)/);
});
