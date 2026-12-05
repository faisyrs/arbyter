// Objective control runs on every frame the board is drawn, so its overlap test must reject far-apart shapes cheaply.
import { test } from "node:test";
import assert from "node:assert/strict";
import * as E from "../js/engine.js";

const square = (x, y, s) => [[x, y], [x + s, y], [x + s, y + s], [x, y + s]];
const circle = (x, y, r, n = 32) => Array.from({ length: n }, (_, i) => [x + r * Math.cos((2 * Math.PI * i) / n), y + r * Math.sin((2 * Math.PI * i) / n)]);

test("a model overlaps an objective area when it touches or is inside it, and not when it is apart", () => {
  const area = [square(10, 10, 6)];
  assert.equal(E.overlapsAny(circle(13, 13, 0.6), area), true, "inside");
  assert.equal(E.overlapsAny(circle(16.6, 13, 0.6), area), true, "touching the edge");
  assert.equal(E.overlapsAny(circle(16.7, 13, 0.6), area), false, "just apart");
  assert.equal(E.overlapsAny(circle(30, 40, 0.6), area), false, "far away");
});

test("checking many models far from an objective area is quick", () => {
  const area = [circle(22, 30, 4, 40)];
  const models = Array.from({ length: 800 }, (_, i) => circle(1 + (i % 40), 1 + Math.floor(i / 40) * 0.5, 0.6));
  const t = performance.now();
  for (let k = 0; k < 5; k++) for (const m of models) E.overlapsAny(m, area);
  const ms = (performance.now() - t) / 5;
  assert.ok(ms < 5, `800 far checks took ${ms.toFixed(1)} ms`);
});
