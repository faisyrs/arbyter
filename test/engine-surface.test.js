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
