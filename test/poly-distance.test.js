// The gap between two polygons: the faster test gives what the plain definition gives, for shapes apart, touching,
// crossing and one inside the other, convex or not.
import { test } from "node:test";
import assert from "node:assert/strict";
import * as E from "../js/engine.js";

// The plain definition: 0 when the boundaries cross or one holds the other, else the least vertex-to-edge distance.
const plain = (a, b) => {
  for (let i = 0; i < a.length; i++) for (let j = 0; j < b.length; j++)
    if (E.segmentsIntersect(a[i], a[(i + 1) % a.length], b[j], b[(j + 1) % b.length])) return 0;
  if (E.insidePoly(a[0], b) || E.insidePoly(b[0], a)) return 0;
  return Math.min(...a.map((p) => E.pointPoly(p, b)), ...b.map((p) => E.pointPoly(p, a)));
};
// A seeded generator, so a failure repeats.
const rng = (seed) => () => ((seed = (seed * 1103515245 + 12345) % 2147483648) / 2147483648);
const ngon = (r, cx, cy, n, rx = 1, ry = 1, spin = 0) => Array.from({ length: n }, (_, k) => {
  const t = spin + (k * 2 * Math.PI) / n, w = r * (n % 2 ? 1 : k % 2 ? 0.55 : 1); // even n: a star, not convex
  return [cx + w * rx * Math.cos(t), cy + w * ry * Math.sin(t)];
});

test("polyDistance matches the plain definition for polygons apart, touching, crossing and nested", () => {
  const rand = rng(7);
  for (let k = 0; k < 2000; k++) {
    const a = ngon(0.5 + rand() * 2, rand() * 10, rand() * 10, 3 + Math.floor(rand() * 30), 0.5 + rand(), 0.5 + rand(), rand() * 6);
    const b = ngon(0.2 + rand() * 3, rand() * 10, rand() * 10, 3 + Math.floor(rand() * 30), 0.5 + rand(), 0.5 + rand(), rand() * 6);
    const want = plain(a, b), got = E.polyDistance(a, b);
    assert.ok(Math.abs(got - want) < 1e-9, `case ${k}: ${got} vs ${want}`);
  }
  // Exactly touching squares, and one well inside another.
  const sq = (x, y, s) => [[x, y], [x + s, y], [x + s, y + s], [x, y + s]];
  assert.equal(E.polyDistance(sq(0, 0, 1), sq(1, 0, 1)), 0);
  assert.equal(E.polyDistance(sq(0, 0, 10), sq(4, 4, 1)), 0);
  assert.ok(Math.abs(E.polyDistance(sq(0, 0, 1), sq(3, 4, 1)) - Math.hypot(2, 3)) < 1e-12);
});
