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

test("terrain labels give every area and piece a short, unique name from its map id, placed where it can be read", () => {
  const sq = (x, y, w, h) => [[x, y], [x + w, y], [x + w, y + h], [x, y + h], [x, y]];
  const feats = [
    { feature_id: "logical-13", feature_type: "terrain_area", geometry: { type: "MultiPolygon", coordinates: [[sq(10, 20, 6, 4)], [sq(16, 20, 2, 4)]], physical_component: false } },
    { feature_id: "footprint-13", feature_type: "terrain_area", geometry: { type: "Polygon", coordinates: [sq(10, 20, 6, 4)], physical_component: true } },
    { feature_id: "layer-10", feature_type: "dense", geometry: { type: "Polygon", coordinates: [sq(11, 21, 2, 2)] } },
    { feature_id: "layer-24", feature_type: "light", geometry: { type: "Polygon", coordinates: [sq(30, 30, 4, 2)] } },
    { feature_id: "layer-10/floor-0", feature_type: "piece_floor", geometry: { type: "Polygon", coordinates: [sq(11, 21, 1, 1)] } },
    { feature_id: "layer-1", feature_type: "attacker_deployment", geometry: { type: "Polygon", coordinates: [sq(0, 0, 44, 6)] } },
    { feature_id: "odd-name", feature_type: "dense", geometry: { type: "Polygon", coordinates: [sq(1, 1, 1, 1)] } },
  ];
  const got = E.terrainLabels(feats);
  assert.deepEqual(got.map((l) => [l.label, l.id, l.kind]), [
    ["A13", "logical-13", "area"], ["F10", "layer-10", "piece"], ["F24", "layer-24", "piece"], ["odd-name", "odd-name", "piece"]]);
  const a = got[0], f = got[1], f24 = got[2];
  assert.deepEqual([a.x, a.y], [10, 20], "an area's label sits at its topmost corner (the leftmost of a flat top)");
  assert.deepEqual([f.x, f.y], [12, 22], "a piece's label sits at its centre");
  assert.deepEqual([f24.x, f24.y], [32, 31]);
  assert.equal(new Set(got.map((l) => l.label)).size, got.length);
  // A turned area is labelled at its topmost corner, on the area itself, not at its bounding box's empty corner.
  const diamond = [{ feature_id: "logical-6", feature_type: "terrain_area", geometry: { type: "Polygon", coordinates: [[[20, 10], [26, 16], [20, 22], [14, 16], [20, 10]]], physical_component: false } }];
  const [d] = E.terrainLabels(diamond);
  assert.deepEqual([d.x, d.y], [20, 10]);
});
