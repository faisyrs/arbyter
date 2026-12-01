// The engine's public surface and its purity: the same exports from js/engine.js however the code is arranged
// inside, and no module that touches the DOM or the network.
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync, readdirSync, existsSync } from "node:fs";
import * as E from "../js/engine.js";

test("the engine's public exports are unchanged", () => {
  const want = JSON.parse(readFileSync(new URL("./fixtures/engine-exports.json", import.meta.url), "utf8"));
  assert.deepEqual(Object.keys(E).sort(), want);
});

test("engine modules use no DOM or network", () => {
  const dir = new URL("../js/engine/", import.meta.url);
  const files = [...readdirSync(dir).filter((f) => f.endsWith(".js")).map((f) => new URL(f, dir)), new URL("../js/ruleset.js", import.meta.url)];
  assert.ok(files.length > 2, "engine modules exist");
  const bad = /\b(document|window)\.|\bfetch\(|\blocalStorage\b|\bXMLHttpRequest\b|\bDeno\./;
  assert.deepEqual(files.filter((f) => bad.test(readFileSync(f, "utf8"))).map(String), []);
});

test("setVocabulary after import is seen by every module", async () => {
  const { loadFixture } = await import("./fixtures/content.js");
  E.setVocabulary(loadFixture("rules").vocabulary);
  try {
    assert.equal(E.weaponRules({ kw: ["EXTRA HITS 2"] }).critExtraHits, "2");
    const c = E.attackConditions({ weapon: { name: "W", kw: ["SURE KILL"] }, attacker: { name: "A" }, target: { name: "T" } });
    assert.ok(c.some((x) => x.id === "critAutoWound"), JSON.stringify(c));
    assert.equal(E.label("shaken"), "Rattled");
  } finally { E.setVocabulary(null); }
});
