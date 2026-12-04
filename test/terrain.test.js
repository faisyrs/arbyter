import { test } from "node:test";
import assert from "node:assert/strict";
import * as E from "../js/engine.js";

const near = (a, b) => a.forEach((p, i) => p.forEach((v, k) => assert.ok(Math.abs(v - b[i][k]) < 1e-9, `${p} vs ${b[i]}`)));
const square = [[-1, -1], [1, -1], [1, 1], [-1, 1]];

test("placeShape turns clockwise on the board, then moves", () => {
  near(E.placeShape(square, { x: 10, y: 10, angle: 90 }), [[11, 9], [11, 11], [9, 11], [9, 9]]);
  near(E.placeShape([[2, 0]], { x: 0, y: 0, angle: 90 }), [[0, 2]]);
});

test("placeShape mirrors across the local y axis before turning", () => {
  near(E.placeShape([[2, 1]], { x: 0, y: 0, angle: 0, mirrored: true }), [[-2, 1]]);
  near(E.placeShape([[2, 1]], { x: 5, y: 0, angle: 90, mirrored: true }), [[4, -2]]);
});

const traced = [
  { feature_id: "fp-1", feature_type: "terrain_area", geometry: { type: "Polygon", coordinates: [[[0, 0], [4, 0], [4, 4], [0, 4], [0, 0]]], physical_component: true, logical_group_id: "lg-1" } },
  { feature_id: "fp-2", feature_type: "terrain_area", geometry: { type: "Polygon", coordinates: [[[5, 0], [9, 0], [9, 4], [5, 4], [5, 0]]], physical_component: true, logical_group_id: "lg-1" } },
  { feature_id: "lg-1", feature_type: "terrain_area", geometry: { type: "MultiPolygon", coordinates: [[[[0, 0], [4, 0], [4, 4], [0, 4], [0, 0]]], [[[5, 0], [9, 0], [9, 4], [5, 4], [5, 0]]]], physical_component: false } },
  { feature_id: "layer-1", feature_type: "dense", geometry: { type: "Polygon", coordinates: [[[1, 1], [3, 1], [3, 3], [1, 3], [1, 1]]] } },
  { feature_id: "layer-2", feature_type: "light", geometry: { type: "Polygon", coordinates: [[[6, 1], [8, 1], [8, 3], [6, 3], [6, 1]]] } },
  { feature_id: "obj-1", feature_type: "central_objective", geometry: { type: "Point", coordinates: [22, 30] } },
];
const catalogue = [
  { id: "piece-x", kind: "piece", feature_type: "dense", outline: square, parts: { floor: [[[-1, -1], [0, -1], [0, 1], [-1, 1]]], low: [] } },
  { id: "area-box", kind: "area", feature_type: "terrain_area", outline: [[0, 0], [4, 0], [4, 4], [0, 4]], parts: {} },
];

test("placeTerrain returns the traced rows unchanged when the map has no placements", () => {
  assert.equal(E.placeTerrain(catalogue, [], traced), traced);
  assert.equal(E.placeTerrain(catalogue, null, traced), traced);
});

test("placeTerrain replaces a traced piece by its placed shape and adds its floor inside it", () => {
  const out = E.placeTerrain(catalogue, [{ placement_id: "p1", catalogue_id: "piece-x", x: 20, y: 20, angle: 0, source_feature_id: "layer-1" }], traced);
  assert.equal(out.some((f) => f.feature_id === "layer-1"), false);
  const piece = out.find((f) => f.feature_id === "p1");
  assert.equal(piece.feature_type, "dense");
  near(piece.geometry.coordinates[0], [[19, 19], [21, 19], [21, 21], [19, 21], [19, 19]]);
  const floor = out.find((f) => f.feature_type === "piece_floor");
  assert.equal(floor.parent_feature_id, "p1");
  for (const p of floor.geometry.coordinates[0]) assert.ok(E.pointPoly(p, piece.geometry.coordinates[0]) < 1e-9 || E.insidePoly(p, piece.geometry.coordinates[0]));
  assert.equal(out.some((f) => f.feature_id === "layer-2"), false, "a placed map's pieces are its placed instances only: unplaced traced bits are dropped");
  assert.ok(out.find((f) => f.feature_id === "obj-1"), "other features stay");
});

test("placeTerrain places a mirrored area and rebuilds its group from the placed areas", () => {
  const out = E.placeTerrain(catalogue, [
    { placement_id: "a1", catalogue_id: "area-box", x: 0, y: 10, angle: 0, mirrored: true, group_id: "lg-1", source_feature_id: "fp-1" },
    { placement_id: "a2", catalogue_id: "area-box", x: 10, y: 10, angle: 0, group_id: "lg-1", source_feature_id: "fp-2" },
  ], traced);
  const a1 = out.find((f) => f.feature_id === "fp-1");
  assert.equal(a1.geometry.physical_component, true);
  near(a1.geometry.coordinates[0].slice(0, 2), [[0, 10], [-4, 10]]);
  const g = out.find((f) => f.feature_id === "lg-1");
  assert.equal(g.geometry.type, "MultiPolygon");
  assert.equal(g.geometry.physical_component, false);
  assert.equal(g.geometry.coordinates.length, 2);
  near(g.geometry.coordinates[1][0].slice(0, 1), [[10, 10]]);
});

test("placeTerrain ignores placements whose catalogue entry is missing", () => {
  const out = E.placeTerrain(catalogue, [{ placement_id: "p9", catalogue_id: "piece-gone", x: 1, y: 1, angle: 0, source_feature_id: "layer-1" }], traced);
  assert.equal(out, traced);
});

test("placeTerrain ignores placements that fit their traced outline poorly (fit_error over 0.5)", () => {
  const out = E.placeTerrain(catalogue, [{ placement_id: "p1", catalogue_id: "piece-x", x: 20, y: 20, angle: 0, source_feature_id: "layer-1", fit_error: 0.8 }], traced);
  assert.equal(out, traced);
  const ok = E.placeTerrain(catalogue, [{ placement_id: "p1", catalogue_id: "piece-x", x: 20, y: 20, angle: 0, source_feature_id: "layer-1", fit_error: 0.3 }], traced);
  assert.ok(ok.find((f) => f.feature_id === "p1"));
});

test("a unit standing on terrain it can't is said to stand there, not to end a move there", () => {
  const ctx = E.terrainContext([], [{ kind: "solid", polygon: [[9, 9], [12, 9], [12, 12], [9, 12]] }]);
  const u = { id: 1, x: 10, y: 10, angle: 0, footprint: { kind: "base", w: 32, l: 32 }, models: [{ x: 0, y: 0 }] };
  assert.deepEqual(E.endTerrainIssues(ctx, u, 10, 10, 0, "stands on"), ["Model stands on solid terrain"]);
  assert.deepEqual(E.endTerrainIssues(ctx, u, 10, 10, 0), ["Model would end on solid terrain"]);
});
