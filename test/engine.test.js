import { test } from "node:test";
import { loadFixture, stratRows } from "./fixtures/content.js";
import assert from "node:assert/strict";
import * as E from "../js/engine.js";

const inf = (id, side, x, y, n = 5, extra = {}) => ({
  id, name: "U" + id, side, x, y, angle: 0, move: 6, bonus: 0, footprint: { kind: "base", w: 32, l: 32 }, locationState: "deployed",
  models: Array.from({ length: n }, (_, i) => ({ x: i * 1.4, y: 0 })), ...extra,
});
const game = (units, extra = {}) => E.upgradeState({ version: 2, board: { width: 44, height: 60 }, setup: { players: { p1: { role: "attacker" }, p2: { role: "defender" } } }, units, ...extra });

test("upgradeState adds turn, score and unit fields without touching positions", () => {
  const s = game([inf(1, "p1", 10, 10)]);
  assert.deepEqual(s.turn, { round: 1, active: "p1", first: "p1", phase: "command", started: false });
  assert.equal(s.score.p2.primary, 0);
  assert.equal(s.units[0].x, 10);
  assert.deepEqual(s.units[0].effects, []);
  E.upgradeState(s); // idempotent
  assert.equal(s.units[0].models.length, 5);
});

test("phase cycle: 6 phases per turn, second player then next round, CP each command phase", () => {
  const s = game([inf(1, "p1", 10, 10)]);
  const seen = [];
  for (let i = 0; i < 12; i++) { const r = E.advancePhase(s); seen.push(r.to.round + r.to.active + r.to.phase); }
  assert.equal(seen[3], "1p1fight");
  assert.equal(seen[4], "1p1end");
  assert.equal(seen[5], "1p2command");
  assert.equal(seen[11], "2p1command");
  assert.equal(s.score.p1.cp, 2);
  assert.equal(s.score.p2.cp, 2);
});

test("game ends after round 5", () => {
  const s = game([]);
  let r;
  for (let i = 0; i < 60; i++) { r = E.advancePhase(s); if (r.gameOver) break; }
  assert.ok(r.gameOver);
  assert.equal(s.turn.round, 5);
  assert.ok(s.turn.over);
});

test("phase change resets movement origins and bonus", () => {
  const u = inf(1, "p1", 10, 10, 1);
  const s = game([u]);
  E.resetOrigin(u);
  u.bonus = 4; u.x = 15; E.measureOrigin(u);
  assert.equal(E.round2(u.spent), 5);
  E.advancePhase(s);
  assert.equal(u.bonus, 0);
  assert.equal(u.spent, 0);
  assert.equal(u.origin.x, 15);
});

test("effects expire at the right moment", () => {
  const marauder = inf(1, "p1", 10, 10), da = inf(2, "p2", 30, 30);
  const s = game([marauder, da]);
  s.turn.phase = "movement";
  E.addEffect(s, marauder, { label: "Advanced", expires: "end_of_turn" });
  E.addEffect(s, marauder, { label: "Shot", expires: "end_of_phase" });
  E.addEffect(s, da, { label: "Shaken", expires: "start_of_your_command" });
  E.advancePhase(s); // -> shooting
  assert.ok(E.hasEffect(marauder, "Advanced"));
  assert.ok(!E.hasEffect(marauder, "Shot"));
  E.advancePhase(s); E.advancePhase(s); E.advancePhase(s); E.advancePhase(s); // -> da command
  assert.ok(!E.hasEffect(marauder, "Advanced"));
  assert.ok(!E.hasEffect(da, "Shaken"));
});

test("wounds: damage spills across models, wounded model first, destroys unit at zero", () => {
  const u = inf(1, "p1", 10, 10, 3, { wounds: 2 });
  const s = game([u]);
  let r = E.applyWounds(s, u, 1);
  assert.equal(r.removed, 0);
  r = E.applyWounds(s, u, 2); // finishes wounded model, wounds next
  assert.equal(r.removed, 1);
  assert.equal(u.models.length, 2);
  assert.ok(u.models.some((m) => m.wounds === 1));
  r = E.applyWounds(s, u, 10);
  assert.ok(r.destroyed);
  assert.equal(u.locationState, "destroyed");
  assert.equal(u.casualties.length, 3);
  E.restoreUnit(s, u);
  assert.equal(u.models.length, 3);
  assert.equal(u.locationState, "deployed");
});

test("per-failed-save damage does not spill over", () => {
  const u = inf(1, "p2", 10, 10, 3, { wounds: 3 });
  const s = game([u]);
  const r = E.applyWounds(s, u, 3, { damage: 2 }); // D2 x3 on 3W models: 3->1, 1->dead (excess lost), 3->1
  assert.equal(r.removed, 1);
  assert.deepEqual(u.models.map((m) => m.wounds), [3, 1]);
});

test("removing models and reviving", () => {
  const u = inf(1, "p1", 10, 10, 10);
  const s = game([u]);
  E.resetOrigin(u);
  E.removeModelCount(s, u, 3);
  assert.equal(u.models.length, 7);
  assert.equal(u.origin.models.length, 7);
  E.reviveModel(s, u);
  assert.equal(u.models.length, 8);
  assert.ok(E.belowHalf({ models: [1, 2], casualties: [1, 2, 3] }));
});

test("destroying a bodyguard keeps its leaders together as one unit, and flags embarked units", () => {
  const body = inf(1, "p2", 10, 10), lead = inf(2, "p2", 12, 10, 1, { attachedTo: 1 });
  const tr = inf(3, "p2", 20, 20, 1, { vehicle: true, diam: 3 }), pass = inf(4, "p2", 0, 0, 5, { locationState: "embarked", transportId: 3 });
  const s = game([body, lead, tr, pass]);
  E.destroyUnit(s, body);
  assert.equal(lead.attachedTo, 1);
  assert.deepEqual(E.unitMembers(s, lead).map((u) => u.id), [2]);
  E.destroyUnit(s, tr);
  assert.ok(pass.needsEmergencyDisembark);
});

test("distances are edge to edge and range counts models", () => {
  const a = inf(1, "p1", 10, 10, 1), b = inf(2, "p2", 20, 10, 1); // 32mm bases ≈ 1.26″
  const d = E.unitDistance(a, b);
  assert.ok(Math.abs(d - (10 - 32 / 25.4)) < 0.05, "distance " + d);
  const r = E.modelsInRange(a, b, 9);
  assert.equal(r.count, 1);
  assert.equal(E.modelsInRange(a, b, 8).count, 0);
});

test("11th: objective control uses the terrain area footprint; any overlap counts", () => {
  const area = { feature_id: "a1", feature_type: "terrain_area", geometry: { type: "MultiPolygon", coordinates: [[[[10, 10], [16, 10], [16, 14], [10, 14], [10, 10]]], [[[17, 10], [20, 10], [20, 14], [17, 14], [17, 10]]]] } };
  const marker = { feature_id: "o1", feature_type: "central_objective", geometry: { type: "Point", coordinates: [13, 12] } };
  const objs = E.objectivesFromFeatures([area, marker]);
  assert.equal(objs[0].area, "a1");
  const touching = inf(1, "p1", 9.5, 12, 1);            // base edge overlaps the area's left side
  const outside = inf(2, "p2", 8, 12, 1);                 // clear of the area
  const onOtherMember = inf(3, "p2", 18.5, 12, 1);        // on the second footprint of the same area
  const far = inf(4, "p2", 13, 20, 1, { vehicle: true, diam: 3, models: [{ x: 0, y: 0 }], oc: 5 });
  const s = game([touching, outside, onOtherMember, far]);
  const r = E.objectiveControl(s, objs).objectives[0];
  assert.equal(r.method, "terrain area");
  assert.equal(r.oc.p1, 1);
  assert.equal(r.oc.p2, 1);
  assert.equal(r.controller, null);
});

test("objective fallback: 3″ + marker radius when no area holds the marker", () => {
  const a = inf(1, "p1", 10, 10, 3), b = inf(2, "p2", 14.5, 10, 1);
  const s = game([a, b]);
  const objs = [{ id: "o1", kind: "central", x: 12, y: 10, rings: null }];
  let r = E.objectiveControl(s, objs);
  assert.equal(r.objectives[0].oc.p1, 3);
  assert.equal(r.objectives[0].oc.p2, 1);
  assert.equal(r.objectives[0].controller, "p1");
  E.addEffect(s, a, { label: "Shaken", mods: { oc: 0 } });
  r = E.objectiveControl(s, objs);
  assert.equal(r.objectives[0].controller, "p2");
});

test("coherency: isolated model and 8″ spread are reported", () => {
  const u = inf(1, "p1", 10, 10, 3);
  u.models[2].x = 12;
  const s = game([u]);
  const c = E.coherency(s, u);
  assert.equal(c.ok, false);
  assert.ok(c.issues.join().includes("8″"));
  const ok = inf(2, "p1", 20, 20, 5);
  assert.ok(E.coherency(game([ok]), ok).ok);
});

test("terrain: solid blocks vehicles, not infantry; nobody ends on low/solid", () => {
  const wall = [[15, 0], [16, 0], [16, 20], [15, 20]];
  const ctx = E.terrainContext([], [{ kind: "solid", polygon: wall }, { kind: "low", polygon: [[30, 30], [32, 30], [32, 32], [30, 32]] }]);
  const tank = inf(1, "p1", 10, 10, 1, { vehicle: true, diam: 3, models: [{ x: 0, y: 0 }] });
  const boy = inf(2, "p1", 10, 12, 1, { keywords: ["INFANTRY"] });
  assert.ok(E.terrainMoveIssues(ctx, tank, 20, 10).some((x) => x.includes("Path crosses")));
  assert.deepEqual(E.terrainMoveIssues(ctx, boy, 20, 12), []);
  assert.ok(E.terrainMoveIssues(ctx, boy, 15.5, 12).some((x) => x.includes("solid")));
  assert.ok(E.terrainMoveIssues(ctx, boy, 31, 31).some((x) => x.includes("low")));
});

test("visibility: ruin footprint between units blocks; standing inside does not", () => {
  const ruin = { feature_type: "terrain_area", geometry: { type: "Polygon", coordinates: [[[18, 5], [22, 5], [22, 15], [18, 15], [18, 5]]] } };
  const ctx = E.terrainContext([ruin]);
  const a = inf(1, "p1", 10, 10, 1), b = inf(2, "p2", 30, 10, 1);
  assert.equal(E.unitVisibility(ctx, a, b).targetModelsVisible, 0);
  b.x = 20; // target inside the ruin
  const v = E.unitVisibility(ctx, a, b);
  assert.equal(v.targetModelsVisible, 1);
  assert.ok(v.targetInCover);
  b.x = 22.4; // base only overlapping the ruin edge still counts as in cover
  assert.ok(E.unitVisibility(ctx, a, b).targetInCover);
  const tank = inf(5, "p2", 20, 10, 1, { vehicle: true, diam: 2, models: [{ x: 0, y: 0 }], keywords: ["VEHICLE"] });
  assert.equal(E.unitVisibility(ctx, a, tank).targetInCover, false, "vehicles do not get area cover");
  const clear = inf(3, "p2", 30, 30, 1);
  assert.equal(E.unitVisibility(ctx, a, clear).targetModelsVisible, 1);
});

test("deployment: wholly within zone", () => {
  const zone = [[0, 0], [14, 0], [14, 60], [0, 60]];
  const u = inf(1, "p1", 5, 30, 3);
  assert.equal(E.whollyWithin(u, zone), true);
  assert.equal(E.whollyWithin(u, zone, 13.5, 30), false);
});

test("placement rules: disembark 3″, enemy 8″, reserves within 6″ of an edge", () => {
  const tr = inf(1, "p1", 20, 30, 1, { vehicle: true, footprint: { kind: "hull", w: 101.6, l: 71.12 }, models: [{ x: 0, y: 0 }] });
  const grunts = inf(2, "p1", 0, 0, 5, { locationState: "embarked", transportId: 1 });
  const enemy = inf(3, "p2", 40, 30, 1);
  const s = game([tr, grunts, enemy]);
  assert.equal(E.placementError(s, grunts, { x: 17.2, y: 33.5 }, { action: "disembark", disembark: 3 }), null);
  assert.match(E.placementError(s, grunts, { x: 20, y: 40 }, { action: "disembark", disembark: 3 }), /within 3/);
  // Disembark ignores the 8″ ingress rule; only engagement range (2″) applies.
  const near = inf(4, "p2", 14, 38, 1);
  s.units.push(near);
  assert.equal(E.placementError(s, grunts, { x: 17.2, y: 33.5 }, { action: "disembark", disembark: 3, enemy: 8 }), null, "4″ from enemy is fine when disembarking");
  near.x = 15.5; near.y = 35.2;
  assert.match(E.placementError(s, grunts, { x: 17.2, y: 33.5 }, { action: "disembark", disembark: 3 }), /engagement range \(2″\)/);
  s.units.pop();
  grunts.locationState = "reserves";
  assert.match(E.placementError(s, grunts, { x: 33, y: 30 }, { action: "drop in", enemy: 8 }), /Too close/);
  assert.match(E.placementError(s, grunts, { x: 20, y: 50 }, { action: "deploy reserves", enemy: 8, edge: 6 }), /6″/);
  assert.equal(E.placementError(s, grunts, { x: 20, y: 57 }, { action: "deploy reserves", enemy: 8, edge: 6 }), null);
});

test("describeChanges reports moves, casualties, phase and score", () => {
  const a = game([inf(1, "p1", 10, 10, 3, { wounds: 1 })]);
  const b = structuredClone(a);
  b.units[0].x = 14;
  E.applyWounds(b, b.units[0], 1);
  E.advancePhase(b);
  E.addVP(b, "p1", "primary", 5, "held 2");
  const kinds = E.describeChanges(a, b).map((c) => c.type);
  for (const k of ["phase", "score", "moved", "models"]) assert.ok(kinds.includes(k), k);
});

test("score sheet: per-round conditions, counters, caps 45/45 + painted 10, summary rows", () => {
  const s = game([]);
  E.setCondition(s, "p1", 1, { kind: "primary", mission: "Immovable Object", index: 0, vp: 3, n: 1 });
  E.setCondition(s, "p1", 2, { kind: "primary", mission: "Immovable Object", index: 1, vp: 5, n: 2 });
  E.setCondition(s, "p1", 2, { kind: "secondary", mission: "Assassination", index: 0, vp: 3, n: 1 });
  assert.equal(s.score.p1.primary, 13);
  assert.equal(s.score.p1.secondary, 3);
  E.setCondition(s, "p1", 2, { kind: "primary", mission: "Immovable Object", index: 1, vp: 5, n: 1 }); // lower the counter
  assert.equal(s.score.p1.primary, 8);
  for (let r = 1; r <= 5; r++) E.setCondition(s, "p1", r, { kind: "primary", mission: "X", index: 9, vp: 15, n: 1 });
  assert.equal(s.score.p1.primary, 45, "primary capped at 45");
  E.setPainted(s, "p1", true);
  assert.equal(E.vpTotal(s.score.p1), 45 + 3 + 10);
  E.addVP(s, "p1", "secondary", 2, "manual");
  assert.equal(s.score.p1.secondary, 5);
  const sum = E.scoreSummary(s, "p1");
  const ass = sum.rows.find((r) => r.label === "Assassination");
  assert.deepEqual(ass.cells, [null, 3, null, null, null]);
  assert.ok(sum.rows.find((r) => r.label === "Adjustment" && r.kind === "secondary"));
  E.setCondition(s, "p1", 5, { kind: "primary", mission: "Immovable Object", index: 2, vp: 5, n: 1, eob: true });
  assert.ok(E.scoreSummary(s, "p1").rows.some((r) => r.label === "End of Battle"));
});

test("CP is recorded per round", () => {
  const s = game([]);
  for (let i = 0; i < 12; i++) E.advancePhase(s);
  assert.equal(s.score.p2.cpByRound[2], 2);
});

test("datasheet matching handles numbering, sides and aliases", (t) => {
  E.setVocabulary({ aliases: { grimtusk: "Warchief Grimtusk" } }); t.after(() => E.setVocabulary(null));
  const sheets = [{ slug: "Gun Truck", name: "Gun Truck", profiles: [{ W: "16", OC: "5" }], keywords: ["VEHICLE"] }, { slug: "Warchief-Grimtusk", name: "Warchief Grimtusk", profiles: [{ W: "16", OC: "4" }] }, { slug: "Grunts", name: "Grunts", profiles: [{ W: "1", OC: "2" }] }, { slug: "Wazbom", name: "Sky Bomber", profiles: [{ W: "12", OC: "-" }] }];
  assert.equal(E.matchDatasheet({ name: "Left Gun Truck" }, sheets).slug, "Gun Truck");
  assert.equal(E.matchDatasheet({ name: "Gun Truck 2" }, sheets).slug, "Gun Truck");
  assert.equal(E.matchDatasheet({ name: "Grimtusk" }, sheets).slug, "Warchief-Grimtusk");
  assert.equal(E.matchDatasheet({ name: "20 Grunts" }, sheets).slug, "Grunts");
  const u = { name: "Gun Truck 1", models: [{}], wounds: null };
  E.applyDatasheet(u, E.matchDatasheet(u, sheets));
  assert.equal(u.wounds, 16); assert.equal(u.models[0].wounds, 16); assert.equal(u.oc, 5);
  const j = { name: "Sky Bomber", models: [{}], wounds: null };
  E.applyDatasheet(j, E.matchDatasheet(j, sheets));
  assert.equal(j.oc, undefined);
});

test("stratagem filters: keywords, AND groups, exclusions, turn and word search", async () => {
  E.setVocabulary(loadFixture("rules").vocabulary);
  const S = stratRows(loadFixture("stratagems"));
  const skiff = { name: "Test Skiff", faction: "wardens", keywords: ["VEHICLE", "FLY", "SKIMMER", "WINGED"], faction_keywords: ["WARDEN"] };
  const rider = { name: "Test Rider", faction: "dark-wardens", keywords: ["MOUNTED", "WINGED"], faction_keywords: ["WARDEN", "DARK WARDEN"] };
  const names = (o) => E.filterStratagems(S, o).map((s) => s.name);
  assert.ok(names({ sheet: skiff, detachment: "Test Wing" }).includes("AERIAL STRIKE"));
  assert.ok(!names({ sheet: rider, detachment: "Test Wing" }).includes("AERIAL STRIKE"), "WINGED+FLY needs both");
  assert.ok(names({ sheet: rider, detachment: "Test Wing" }).includes("SHADOW CLOAK"));
  assert.ok(!names({ sheet: rider }).includes("BATTERING CHARGE"));
  assert.ok(!names({ sheet: { ...skiff, keywords: ["VEHICLE", "FLY"] }, detachment: "Test Armour" }).includes("HUNTER PROTOCOL"), "FLY excluded");
  assert.ok(names({ sheet: skiff, turn: "yours" }).includes("SECOND CHANCE"), "either kept for yours");
  assert.ok(!names({ sheet: skiff, turn: "yours" }).includes("SNAP VOLLEY"));
  assert.ok(!names({ faction: "marauders", q: "AP" }).includes("SNAP VOLLEY"), "short words match whole words only");
  assert.equal(E.stratFaction(rider), "wardens");
  assert.deepEqual(names({ sheet: skiff, tags: [] }), names({ sheet: skiff }), "empty tag list means no filter");
  E.setVocabulary(null);
});

test("line of sight 11th: through an area is blocked, into/out of it is fine; per-model fire and cover", () => {
  const ruin = { feature_type: "terrain_area", geometry: { type: "Polygon", coordinates: [[[18, 5], [22, 5], [22, 15], [18, 15], [18, 5]]] } };
  const ctx = E.terrainContext([ruin]);
  assert.equal(E.sightBlocked(ctx, [10, 10], [30, 10]), "terrain", "passes through");
  assert.equal(E.sightBlocked(ctx, [10, 10], [20, 10]), null, "into");
  assert.equal(E.sightBlocked(ctx, [20, 10], [30, 10]), null, "out of");
  // Two shooters: one behind the ruin, one with a clear lane below it.
  const a = inf(1, "p1", 10, 10, 1, { models: [{ x: 0, y: 0 }, { x: 0, y: 8 }] });
  const b = inf(2, "p2", 30, 10, 1, { keywords: ["INFANTRY"], models: [{ x: 0, y: 0 }, { x: 0, y: 7 }] });
  const v = E.unitVisibility(ctx, a, b, { weapons: [{ name: "sidearm", range: 12 }, { name: "big rifle", range: 36 }] });
  assert.equal(v.attackersEligible, 1);
  assert.equal(v.targetModelsVisible, 1);
  assert.deepEqual(v.weapons.map((w) => w.models), [0, 1]);
  assert.ok(v.models[1].line, "a real base-to-base sight line is returned");
  const [p, q] = v.models[1].line;
  assert.ok(E.pointPoly(p, E.modelPolygons(a)[1]) < 0.01 && E.pointPoly(q, E.modelPolygons(b)[1]) < 0.01, "line touches both bases");
  // Target model inside the ruin is seen into the area; cover applies to the firing model that only sees covered models.
  const c = inf(3, "p2", 20, 10, 1, { keywords: ["INFANTRY"] });
  const vc = E.unitVisibility(ctx, a, c);
  assert.ok(vc.visible && vc.targetInCover);
  // A shooter inside the ruin can see out of it.
  const d = inf(4, "p1", 21, 10, 1);
  assert.ok(E.unitVisibility(ctx, d, b).visible);
  // Sight fans: point beyond the ruin is outside every fan from a shooter on the far side.
  const fans = E.sightFans(ctx, inf(5, "p1", 10, 10, 1));
  assert.ok(!fans.some((f) => E.insidePoly([30, 10], f.fan)));
  assert.ok(fans.some((f) => E.insidePoly([20, 10], f.fan)), "inside the ruin is visible");
  assert.ok(fans.some((f) => E.insidePoly([30, 30], f.fan)));
});

test("line of sight: a terrain area made of two pieces is one area", () => {
  // Logical area = two 2″-wide pieces with a 2″ gap; physical duplicates are ignored when logical groups exist.
  const A = [[18, 5], [20, 5], [20, 15], [18, 15], [18, 5]], B = [[22, 5], [24, 5], [24, 15], [22, 15], [22, 5]];
  const feats = [
    { feature_type: "terrain_area", geometry: { type: "Polygon", physical_component: true, coordinates: [A] } },
    { feature_type: "terrain_area", geometry: { type: "Polygon", physical_component: true, coordinates: [B] } },
    { feature_type: "terrain_area", geometry: { type: "MultiPolygon", physical_component: false, coordinates: [[A], [B]] } },
  ];
  const ctx = E.terrainContext(feats);
  assert.equal(ctx.areas.length, 1);
  assert.equal(E.sightBlocked(ctx, [10, 10], [23, 10]), null, "outside → into the second piece: into the area");
  assert.equal(E.sightBlocked(ctx, [19, 10], [30, 10]), null, "first piece → beyond the second piece: out of the area");
  assert.equal(E.sightBlocked(ctx, [19, 10], [23, 10]), null, "within the area");
  assert.equal(E.sightBlocked(ctx, [10, 10], [30, 10]), "terrain", "through the whole area");
  assert.equal(E.sightBlocked(ctx, [10, 10], [21, 10]), "terrain", "the gap is not inside the area");
  const iv = E.visibleIntervals(ctx, [10, 10], [30, 10]).map(([a, b]) => [Math.round(a * 20), Math.round(b * 20)]);
  assert.deepEqual(iv, [[0, 10], [12, 14]], "visible up to the end of piece 1, then inside piece 2 only");
  // Physical-only maps keep one area per footprint.
  assert.equal(E.terrainContext(feats.slice(0, 2)).areas.length, 2);
});

test("rule tagging: events, conditions, affects, phases and turn come from the text", () => {
  const r = E.tagRule({ name: "Strike from Above", summary: "In your Shooting phase, if this unit made an ingress move this turn, its ranged attacks get +1 to hit rolls." });
  assert.ok(r.events.includes("select_to_shoot") && r.events.includes("ingress"));
  assert.ok(r.affects.includes("hit"));
  assert.equal(r.turn, "yours");
  const x = E.tagRule({ name: "Explosives", summary: "Unengaged unit that didn't advance rolls six D6." });
  assert.ok(!x.events.includes("advance"), "negated mentions don't trigger");
  const o = E.tagRule({ name: "Aerial Swoop", summary: "At the end of your opponent's Fight phase, if unengaged, place it into strategic reserves." });
  assert.equal(o.turn, "opponents");
  assert.ok(o.affects.includes("reserves") && o.conditions.includes("unengaged"));
  assert.equal(E.queryRules([o, r], { event: "ingress", turn: "yours" }).map((q) => q.name).join(), "Strike from Above");
});

test("army list import: official app export → units, per-model loadouts, attachments, raw text kept", async () => {
  const { readFileSync } = await import("node:fs");
  const raw = readFileSync(new URL("./fixtures/marauders-app.txt", import.meta.url), "utf8");
  const p = E.parseArmyList(raw);
  assert.equal(p.raw, raw);
  assert.deepEqual([p.name, p.points, p.faction, p.mission, p.size], ["Meta Marauders", 2000, "Marauders", "Take and Hold", "Strike Force"]);
  assert.deepEqual(p.detachments, ["Test Convoy", "Skyriders", "Test Swarm"]);
  assert.deepEqual(p.warnings, []);
  assert.equal(p.units.length, 15);
  assert.equal(p.units.reduce((n, u) => n + u.points, 0), 2000);
  const grimtusk = p.units.find((u) => u.name === "Warchief Grimtusk");
  assert.ok(grimtusk.warlord);
  assert.deepEqual(grimtusk.groups[0].gear.map((g) => g.name), ["Iron Headbutt", "Great Claw", "Mighty Roar"]);
  const big = p.units.find((u) => u.name === "Grunts" && u.points === 195);
  assert.equal(big.enhancement, "Hardened");
  assert.equal(E.rosterModelCount(big), 20);
  // 10 Grunts: every model has Cleaver + Sidearm; the 9 specials go one per Grunt; the Boss has its own kit.
  const lo = E.unitLoadout(p.units.find((u) => u.name === "Grunts" && u.points === 85));
  assert.equal(lo.length, 10);
  assert.ok(lo.slice(0, 9).every((m) => m.gear.includes("Cleaver") && m.gear.includes("Sidearm") && m.gear.length === 3));
  const specials = lo.slice(0, 9).map((m) => m.gear[0]).sort();
  assert.deepEqual(specials, ["Big Rifle", "Flamer", "Rifle", "Rifle", "Rifle", "Rifle", "Rifle", "Rifle", "Rocket Tube"]);
  assert.deepEqual(lo[9], { kind: "Boss", gear: ["Combi-flamer", "Power Claw"] });
  // Vehicles with no model line: one model carrying everything; 4x Big Rifle stays four weapons.
  const gw = E.unitLoadout(p.units.find((u) => u.name === "Gun Truck"));
  assert.equal(gw.length, 1);
  assert.equal(gw[0].gear.filter((g) => g === "Big Rifle").length, 4);
  // Attached groups
  const tinker = p.units[0], guns = p.units[1];
  assert.deepEqual([tinker.name, tinker.role, tinker.group, guns.role, guns.group], ["Tinker", "support", 1, "bodyguard", 1]);
  // Apply: link existing units by datasheet, create the rest, attach the new Tinker to the linked Field Guns.
  const sheets = ["Tinker", "Field Guns", "Grunts", "Gun Truck"].map((n) => ({ name: n, slug: n.replace(/ /g, "-"), base: "32mm", profiles: [{ M: '6"' }], ranged: [{ name: "Rifle" }, { name: "Combi-flamer - Torch" }], melee: [] }));
  const state = { units: [{ id: 1, name: "10 Grunts", side: "p1", models: Array.from({ length: 10 }, () => ({ x: 0, y: 0 })) }, { id: 2, name: "Field Guns 1", side: "p1", models: [{}, {}, {}] }] };
  const plan = E.rosterPlan(state, "p1", p, sheets);
  assert.equal(plan.find((q) => q.roster.points === 85).unit.id, 1);
  const res = E.applyRoster(state, "p1", p, plan, { create: true });
  assert.equal(state.units.find((u) => u.id === 1).models[9].kind, "Boss");
  assert.equal(state.rosters.p1.raw, raw);
  assert.equal(E.playerSetup(state, "p1").detachment, "Test Convoy, Skyriders, Test Swarm");
  const newMek = res.created.find((u) => u.name.startsWith("Tinker ") && !u.name.startsWith("Field Guns"));
  assert.equal(newMek.attachedTo, 2);
  assert.equal(new Set(state.units.map((u) => u.name)).size, state.units.length, "unique names");
  assert.ok(res.created.every((u) => u.locationState === "undeployed"));
  assert.deepEqual(E.profilesFor({ ranged: [{ name: "Combi-flamer - Rifle" }, { name: "Combi-flamer - Torch" }] }, "Combi-flamer").length, 2);
});

test("loadouts drive per-weapon fire counts", () => {
  const a = inf(1, "p1", 10, 10, 1, { models: [0, 1, 2, 3].map((i) => ({ x: i * 1.5, y: 0, gear: i === 0 ? ["Big Rifle", "Cleaver"] : ["Rifle", "Cleaver"] })) });
  const t = inf(2, "p2", 10, 22, 1, { keywords: ["INFANTRY"] });
  const v = E.unitVisibility(E.terrainContext([]), a, t, { weapons: [{ name: "Rifle", range: 18 }, { name: "Big Rifle", range: 36 }, { name: "Flamer", range: 12 }] });
  assert.deepEqual(v.weapons.map((w) => [w.name, w.models]), [["Rifle", 3], ["Big Rifle", 1], ["Flamer", 0]]);
  assert.equal(v.attackersEligible, 4);
  assert.deepEqual(E.equippedProfiles({ ranged: [{ name: "Rifle" }, { name: "Flamer" }] }, a).map((w) => w.name), ["Rifle"]);
});

test("attack sequence helpers", () => {
  assert.deepEqual(E.parseDice("D6+1"), { n: 1, sides: 6, plus: 1 });
  assert.deepEqual(E.parseDice("2D3"), { n: 2, sides: 3, plus: 0 });
  assert.equal(E.diceFixed("3"), 3);
  assert.equal(E.diceFixed("D3"), null);
  assert.deepEqual([[8, 4], [5, 4], [4, 4], [3, 4], [2, 4], [6, 12]].map(([s, t]) => E.woundTarget(s, t)), [2, 3, 4, 5, 6, 6]);
  E.setVocabulary(loadFixture("rules").vocabulary);
  const r = E.weaponRules({ kw: ["SURE KILL: non-MONSTER/VEHICLE", "EXTRA HITS 2", "BANE-INFANTRY 4+", "SCATTER 1"] }, ["VEHICLE"]);
  assert.equal(r.critAutoWound, undefined); assert.equal(r.critExtraHits, "2"); assert.equal(r.critWoundsVs.length, 0); assert.equal(r.perFiveAttacks, 1);
  const tgt = { keywords: ["INFANTRY"], profiles: [{ T: "4", Sv: "3+", invuln: "4+" }], abilities: [{ name: "Field Medic", summary: "Models have Shrug Off 5+." }] };
  const s = E.attackSetup({ A: "3", BS: "5+", S: "4", AP: "-2", D: "D3", kw: ["VOLLEY 2", "BANE-INFANTRY 4+", "SCATTER 1"] }, tgt, { models: new Array(10) }, { instances: 2, halfInstances: 1, cover: true });
  assert.equal(s.attacks, 3 * 2 + 2 * 2 + 2); // base + scatter (1 per 5 models per weapon) + volley (half range)
  assert.equal(s.hitOn, 6);                    // cover worsens BS by 1
  assert.equal(s.critWoundOn, 4);
  assert.equal(s.saveOn, 4); assert.equal(s.saveKind, "invulnerable"); // 3+ AP-2 = 5+, invuln 4+ is better
  assert.equal(s.ignoreOn, 5);
  assert.equal(E.attackSetup({ A: "D6", BS: "-", S: "5", AP: "0", D: "1", kw: ["SPRAY"] }, tgt, { models: [1] }).attacksExpr, "D6");
  assert.deepEqual(E.hitOutcome([1, 4, 5, 6, 6], 5, { critExtraHits: "1", critAutoWound: true }), { hits: 5, crits: 2, extra: 2, autoWounds: 2, toWound: 3 });
  assert.deepEqual(E.woundOutcome([1, 3, 4, 6], 5, 4, { critMortals: true }), { wounds: 0, crits: 2, critMortals: 2 });
  assert.equal(E.failedSaves([1, 2, 3, 4, 6], 4), 3);
  const seq = [0.9, 0.1, 0.9]; let i = 0; // rolls 6, 1, 6
  assert.deepEqual(E.applyIgnoreWounds([2, 1], 5, () => seq[i++]).left, [1, 0]);
  E.setVocabulary(null);
});

test("army list: list builder / app v2.8 style (no blank lines, 'Name120 Points', ◦ sub-bullets)", async () => {
  const fs = await import("node:fs");
  const p = E.parseArmyList(fs.readFileSync(new URL("./fixtures/wardens-listbuilder.txt", import.meta.url), "utf8"));
  assert.deepEqual(p.warnings, []);
  assert.equal(p.name, "Everyone loves wardens"); assert.equal(p.points, 2000);
  assert.equal(p.faction, "Wardens"); assert.equal(p.subfaction, "Dark Wardens");
  assert.deepEqual(p.detachments, ["Night Pursuit", "Allied Support", "Iron Spearhead"]);
  assert.equal(p.mission, "Purge the Foe"); assert.equal(p.size, "Strike Force");
  assert.equal(p.units.length, 17);
  assert.equal(p.units.reduce((n, u) => n + u.points, 0), 2000);
  const [sam, cmd, out] = p.units;
  assert.deepEqual([sam.name, sam.group, sam.role, sam.warlord], ["Bike Captain", 1, "leader", true]);
  assert.deepEqual([cmd.role, cmd.groups.length, out.role, E.rosterModelCount(out)], ["support", 3, "bodyguard", 3]);
  const scouts = p.units.find((u) => u.name === "Recon Squad");
  const lo = E.unitLoadout(scouts);
  assert.equal(lo.length, 5);
  assert.equal(lo.filter((m) => m.gear.includes("Heavy Carbine")).length, 1);
  assert.equal(lo.filter((m) => m.gear.includes("Shotgun")).length, 4);
  assert.equal(p.units.filter((u) => u.enhancement === "Thunder Turbines").length, 3);
  // Same datasheet in two factions: the list's sub-faction wins; "X with Y" falls back to X.
  const sheets = ["wardens", "dark-wardens"].flatMap((f) => ["Bike Captain", "Demolisher Squad", "Recon Squad"].map((n) => ({ faction: f, slug: n.replace(/ /g, "-"), name: n, ranged: [], melee: [] })));
  const plan = E.rosterPlan({ units: [] }, "p2", p, sheets);
  assert.equal(plan[0].sheet.faction, "dark-wardens");
  assert.equal(plan.find((x) => x.roster.name.startsWith("Demolisher")).sheet?.slug, "Demolisher-Squad");
});

test("deployment: defender first, alternate, TITANIC counts twice, then the rest", () => {
  const mk = (id, side, kw = []) => ({ id, side, name: side + id, locationState: "undeployed", keywords: kw, models: [{ x: 0, y: 0 }] });
  const s = { units: [mk(1, "p1", ["TITANIC"]), mk(2, "p1"), mk(3, "p1"), mk(4, "p2"), mk(5, "p2"), mk(6, "p2"), { ...mk(7, "p2"), attachedTo: 6 }] };
  assert.equal(E.deploymentStatus(s).active, false);
  assert.equal(E.deploymentStatus(s).pending, true);
  E.startDeployment(s, { attacker: "p1" });
  const seq = [];
  for (;;) {
    const d = E.deploymentStatus(s);
    if (!d.next) { assert.ok(d.done); break; }
    const u = s.units.find((v) => v.id === d.remaining[d.next][0]);
    u.locationState = "deployed"; seq.push(u.id);
    for (const v of s.units.filter((v) => v.attachedTo === u.id)) v.locationState = "deployed"; // attached units come along
  }
  // da4 · ork1 (titanic: counts 2) · da5 · da6(+7 attached) · ork2 · ork3 (da has nothing left)
  assert.deepEqual(seq, [4, 1, 5, 6, 2, 3]);
  assert.equal(E.playerSetup(s, "p2").role, "defender");
  assert.equal(E.deploymentStatus(s).firstTurn, null);
  s.units[0].spent = 9; s.units[0].x = 3; // repositioned during deployment
  E.finishDeployment(s, { firstSide: "p2" });
  assert.equal(s.units[0].spent, 0, "the battle starts with full movement");
  assert.equal(E.deploymentStatus(s).active, false);
  assert.equal(E.deploymentStatus(s).pending, false);
  assert.equal(s.turn.active, "p2");
  assert.match(E.buildReadme({ state: { ...s, setup: { ...s.setup, deploying: true }, units: s.units.map((u) => ({ ...u, locationState: u.id === 5 ? "undeployed" : u.locationState })) }, side: "p2" }).join("\n"), /Your turn to place ONE unit/);
});

test("deployment: reserves and embarked units are declared without using a placement", () => {
  const mk = (id, side, extra = {}) => ({ id, side, name: side + id, locationState: "undeployed", keywords: [], models: [{ x: 0, y: 0 }], ...extra });
  const s = { units: [mk(1, "p1"), mk(2, "p1"), mk(3, "p2", { name: "Hover Carrier", keywords: ["TRANSPORT"] }), mk(4, "p2"), mk(5, "p2"), mk(6, "p1", { keywords: ["TRANSPORT"], name: "Truck" })] };
  E.startDeployment(s, { attacker: "p2" });
  assert.deepEqual(E.deployTransports(s, "p2").map((u) => u.id), [3]);
  assert.deepEqual(E.deployTransports(s, "p1").map((u) => u.id), [6]);
  s.units[0].locationState = "deployed"; // marauder places first
  assert.equal(E.deploymentStatus(s).next, "p2");
  Object.assign(s.units[3], { locationState: "embarked", transportId: 3 });
  s.units[4].locationState = "reserves";
  const d = E.deploymentStatus(s);
  assert.equal(d.next, "p2"); // declaring didn't pass the turn
  assert.deepEqual(d.remaining.p2, [3]);
  assert.equal(d.placed.p2, 0);
});

test("deployment: a leader left behind when its unit was placed is still to place", () => {
  const mk = (id, side, extra = {}) => ({ id, side, name: side + id, locationState: "undeployed", keywords: [], models: [{ x: 0, y: 0 }], ...extra });
  const s = { units: [mk(1, "p2", { locationState: "deployed" }), mk(2, "p2", { attachedTo: 1 }), mk(3, "p1", { locationState: "deployed" })] };
  E.startDeployment(s, { attacker: "p2" });
  const d = E.deploymentStatus(s);
  assert.deepEqual(d.remaining.p2, [2]);
  assert.equal(d.done, false);
});

test("deployment flags a dedicated transport with no unit embarked", () => {
  const mk = (id, side, extra = {}) => ({ id, side, name: side + id, locationState: "undeployed", keywords: [], models: [{ x: 0, y: 0 }], ...extra });
  const s = { units: [mk(1, "p2", { name: "Hover Carrier", keywords: ["VEHICLE", "DEDICATED TRANSPORT"], locationState: "reserves" }), mk(2, "p2"), mk(3, "p1")] };
  E.startDeployment(s, { attacker: "p2" });
  assert.deepEqual(E.deploymentStatus(s).emptyTransports.p2, [1]);
  assert.match(E.buildReadme({ state: s, side: "p2" }).join("\n"), /Hover Carrier\. Each must start with a unit embarked/);
  Object.assign(s.units[1], { locationState: "embarked", transportId: 1 });
  assert.deepEqual(E.deploymentStatus(s).emptyTransports.p2, []);
});

test("deployment zones and territories belong to the attacker or defender side", () => {
  const s = { units: [{ id: 1, side: "p1", locationState: "undeployed", models: [{ x: 0, y: 0 }] }] };
  assert.equal(E.zoneSide(s, "attacker_deployment"), null);
  E.startDeployment(s, { attacker: "p2" });
  assert.equal(E.zoneSide(s, "attacker_deployment"), "p2");
  assert.equal(E.zoneSide(s, "attacker_territory"), "p2");
  assert.equal(E.zoneSide(s, "defender_deployment"), "p1");
  assert.equal(E.zoneSide(s, "terrain_area"), null);
  E.startDeployment(s, { attacker: "p1" });
  assert.equal(E.zoneSide(s, "attacker_deployment"), "p1");
});

test("footprints come from the datasheet's base text: round, oval, per-model kinds and hulls", () => {
  const fp = (base) => E.footprintsFromSheet({ base });
  assert.deepEqual(fp("90mm").unit, { kind: "base", w: 90, l: 90 });
  assert.deepEqual(fp("90 x 52mm").unit, { kind: "base", w: 90, l: 52 });
  assert.deepEqual(fp("60mm flying base").unit, { kind: "base", w: 60, l: 60 });
  assert.deepEqual(fp("32mm (Boss 40mm)"), { unit: { kind: "base", w: 32, l: 32 }, kinds: { Boss: { kind: "base", w: 40, l: 40 } } });
  assert.equal(fp("model").unit, null, "a hull with no size on record is unknown");
  assert.deepEqual(fp("hull 150 x 90mm").unit, { kind: "hull", w: 150, l: 90 });
  const grunts = { id: 1, side: "p1", models: [{ x: 0, y: 0, kind: "Grunt" }, { x: 0, y: 0, kind: "Boss Boss" }], footprint: { kind: "base", w: 25, l: 25 } };
  E.applyFootprints(grunts, { base: "32mm (Boss 40mm)" });
  assert.deepEqual([E.modelDims(grunts, grunts.models[0]).w * 25.4, E.modelDims(grunts, grunts.models[1]).w * 25.4].map(Math.round), [32, 40], "the datasheet replaces an older size");
  const dak = { id: 2, side: "p1", vehicle: true, keywords: ["WALKER"], models: [{ x: 0, y: 0 }] };
  E.applyFootprints(dak, { base: "90mm" });
  assert.equal(E.modelDims(dak, dak.models[0]).shape, "circle");
  const wagon = { id: 3, side: "p1", vehicle: true, footprint: { kind: "base", w: 127, l: 127 }, models: [{ x: 0, y: 0 }] };
  E.applyFootprints(wagon, { base: "model" });
  assert.ok(E.sizeUnknown(wagon), "no guessed size for a hull without one on record");
  assert.ok(E.modelDims(wagon, wagon.models[0]).unknown);
  assert.equal(E.modelPolygon({ ...wagon, x: 5, y: 5, angle: 0 }, wagon.models[0]).length, 6, "drawn as a hexagon");
  wagon.footprint = { kind: "hull", w: 150, l: 90, set: true };
  E.applyFootprints(wagon, { base: "model" });
  assert.deepEqual([E.modelDims(wagon, wagon.models[0]).shape, wagon.footprint.w], ["rectangle", 150], "a size the player set is kept");
  const poly = { id: 4, side: "p1", footprint: { kind: "hull", w: 50.8, l: 50.8, polygon: [[0, -25.4], [25.4, 25.4], [-25.4, 25.4]] }, x: 10, y: 10, angle: 0, models: [{ x: 0, y: 0 }] };
  assert.deepEqual(E.modelPolygon(poly, poly.models[0]).map((p) => p.map((v) => Math.round(v * 10) / 10)), [[10, 9], [11, 11], [9, 11]]);
});

test("a stale proposal is re-applied onto the current game unless the game changed what it changes", () => {
  const u = (id, name, extra) => ({ id, name, side: "p1", x: 1, y: 1, angle: 0, models: [{ x: 0, y: 0 }], ...extra });
  const base = { turn: { round: 1, phase: "command", active: "p1" }, units: [u(1, "Grunts 2", { locationState: "reserves" }), u(2, "Gun Truck 1", { locationState: "undeployed" }), u(3, "Battle Rig", { locationState: "undeployed" })], log: [{ seq: 1, kind: "phase" }], logSeq: 1 };
  const proposed = structuredClone(base);
  Object.assign(proposed.units[0], { locationState: "embarked", transportId: 2 });
  proposed.units[2].footprint = { kind: "base", w: 90, l: 90 }; // filled in from a datasheet: not a change
  proposed.log.push({ seq: 2, kind: "placement", name: "Grunts 2", by: "ai" }); proposed.logSeq = 2;
  const current = structuredClone(base);
  Object.assign(current.units[2], { locationState: "deployed", x: 40, y: 36 });
  current.log.push({ seq: 2, kind: "placement", name: "Battle Rig" }); current.logSeq = 2;
  const r = E.rebaseProposal(base, proposed, current);
  assert.ok(r.state, JSON.stringify(r));
  assert.deepEqual(r.state.units.map((x) => x.locationState), ["embarked", "undeployed", "deployed"]);
  assert.deepEqual(r.state.log.map((e) => [e.seq, e.name || e.kind]), [[1, "phase"], [2, "Battle Rig"], [3, "Grunts 2"]]);
  current.units[0].locationState = "deployed";
  assert.deepEqual(E.rebaseProposal(base, proposed, current), { conflicts: ["Grunts 2"] });
});

test("each side's disposition comes from its army list", () => {
  const s = { units: [], rosters: { p2: { mission: "Purge the Foe" }, p1: { mission: "take and hold" } }, setup: {} };
  E.upgradeState(s);
  assert.deepEqual([E.playerSetup(s, "p2").disposition, E.playerSetup(s, "p1").disposition], ["Purge the Foe", "Take and Hold"]);
  E.setPlayerSetup(s, "p2", { disposition: "Disruption" }); E.upgradeState(s);
  assert.equal(E.playerSetup(s, "p2").disposition, "Disruption", "a disposition set in the game is kept");
});

test("army names come from the game, not the code", () => {
  const st = { rosters: { p1: { faction: "Revenants" }, p2: { faction: "Wardens", subfaction: "Dark Wardens" } } };
  assert.equal(E.sideName(st, "p1"), "Revenants"); assert.equal(E.sideShort(st, "p1"), "REVE");
  assert.equal(E.sideName(st, "p2"), "Dark Wardens"); assert.equal(E.sideShort(st, "p2"), "DW");
  st.setup = { names: { p1: "The Pale Host" } };
  assert.equal(E.sideName(st, "p1"), "The Pale Host");
  const twins = { rosters: { p1: { faction: "Wardens" }, p2: { faction: "Wild Wardens" } } };
  assert.notEqual(E.sideShort(twins, "p1"), E.sideShort(twins, "p2"));
});

const ev = (...xs) => xs.map(([revision, action]) => ({ revision, action }));
test("savedHistory: an undo cancels the revision before it, a redo brings it back", () => {
  assert.deepEqual(E.savedHistory(ev([1, "save"], [2, "damage"], [3, "undo"])), { effective: [1], redoable: [2] });
  assert.deepEqual(E.savedHistory(ev([1, "save"], [2, "damage"], [3, "undo"], [4, "redo"])), { effective: [1, 2], redoable: [] });
});
test("savedHistory: undoing past an undo steps further back", () => {
  assert.deepEqual(E.savedHistory(ev([1, "save"], [2, "turn"], [3, "move"], [4, "undo"], [5, "undo"])), { effective: [1], redoable: [3, 2] });
});
test("savedHistory: a new save clears redo", () => {
  assert.deepEqual(E.savedHistory(ev([1, "save"], [2, "damage"], [3, "undo"], [4, "effect"])), { effective: [1, 4], redoable: [] });
});
test("savedHistory: undo all the way back leaves nothing to undo", () => {
  const h = E.savedHistory(ev([1, "save"], [2, "undo"], [3, "undo"]));
  assert.deepEqual(h, { effective: [], redoable: [1] });
  assert.equal(h.effective.at(-1), undefined);
});
test("savedHistory: an approved proposal is undone like any revision", () => {
  assert.deepEqual(E.savedHistory(ev([1, "save"], [2, "proposal_accept"], [3, "undo"])).effective, [1]);
});
test("savedStepTarget: picks the revision to undo or redo when the list ends at the table's revision", () => {
  const rows = ev([1, "save"], [2, "damage"], [3, "undo"]);
  assert.deepEqual(E.savedStepTarget(rows, "undo", 3), { revision: 1 });
  assert.deepEqual(E.savedStepTarget(rows, "redo", 3), { revision: 2 });
  assert.deepEqual(E.savedStepTarget(ev([1, "undo"]), "undo", 1), { error: "nothing" });
  assert.deepEqual(E.savedStepTarget(ev([1, "save"]), "redo", 1), { error: "nothing" });
});
test("savedStepTarget: refuses a list that is stale or cut short", () => {
  assert.deepEqual(E.savedStepTarget(ev([1, "save"], [2, "damage"]), "undo", 3), { error: "stale" });
  assert.deepEqual(E.savedStepTarget(ev([1, "save"], [2, "damage"], [3, "move"]), "undo", 2), { error: "stale" });
  assert.deepEqual(E.savedStepTarget([], "undo", 0), { error: "nothing" });
});

test("a unit with a round base footprint stands on it, vehicle or not; one sized in width and length mm is a hull", () => {
  const d = E.modelDims({ vehicle: true, footprint: { kind: "base", w: 100, l: 100 } }, {});
  assert.deepEqual([d.shape, Math.round(d.w * 25.4), Math.round(d.h * 25.4)], ["circle", 100, 100]);
  assert.equal(E.unitDiam({ footprint: { kind: "base", w: 32, l: 32 } }).toFixed(3), (32 / 25.4).toFixed(3));
  assert.deepEqual(E.modelFootprint({ widthMm: 76.2, lengthMm: 165.1 }, {}), { kind: "hull", w: 76.2, l: 165.1 });
  assert.ok(E.modelDims({ vehicle: true }, {}).unknown, "no size recorded: unknown, not guessed");
});

/* ---------- complete logging ---------- */
const started = (units, extra = {}) => { const s = game(units, extra); s.turn = { round: 2, active: "p1", first: "p1", phase: "movement", started: true }; for (const u of s.units) E.resetOrigin(u); return s; };
const kinds = (s, k) => s.log.filter((e) => e.kind === k);

test("logEntry numbers every entry so a revision's new entries can be told apart", () => {
  const s = game([]);
  E.logEntry(s, { kind: "x" }); E.logEntry(s, { kind: "y" });
  assert.deepEqual(s.log.map((e) => e.seq), [1, 2]);
  assert.equal(s.logSeq, 2);
});

test("recordMoves: one entry per unit per phase, updated in place, gone when the unit is back where it started", () => {
  const s = started([inf(1, "p1", 10, 10), inf(2, "p1", 20, 20)]);
  s.units[1].x = 24; E.recordMoves(s);
  s.units[0].x = 13; E.recordMoves(s);
  s.units[1].x = 25; E.recordMoves(s);
  const m = kinds(s, "move");
  assert.deepEqual(m.map((e) => e.name), ["U2", "U1"]);
  assert.deepEqual([m[0].from.x, m[0].to.x, m[0].distance, m[0].mode], [20, 25, 5, "move"]);
  s.units[1].x = 20; E.recordMoves(s);
  assert.deepEqual(kinds(s, "move").map((e) => e.name), ["U1"]);
});

test("recordMoves keeps a move's start when its origin is reset mid-phase (a model was lost)", () => {
  const s = started([inf(1, "p1", 10, 10)]);
  s.units[0].x = 14; E.recordMoves(s);
  s.units[0].models.pop(); E.measureOrigin(s.units[0]); // origin resets at the unit's current spot
  s.units[0].x = 15; E.recordMoves(s);
  const [m] = kinds(s, "move");
  assert.deepEqual([m.from.x, m.to.x, m.distance], [10, 15, 5]);
});

test("advancing the phase logs moves that were never saved, before origins reset", () => {
  const s = started([inf(1, "p1", 10, 10)]);
  s.units[0].y = 16;
  E.advancePhase(s);
  const [m] = kinds(s, "move");
  assert.deepEqual([m.phase, m.distance], ["movement", 6]);
});

test("no move entries before the game starts", () => {
  const s = game([inf(1, "p1", 10, 10)]); E.resetOrigin(s.units[0]);
  s.units[0].x = 15; E.recordMoves(s);
  assert.equal(kinds(s, "move").length, 0);
});

test("advance and charge rolls are logged with their dice; charge moves get their own entry", () => {
  const s = started([inf(1, "p1", 10, 10), inf(2, "p2", 10, 18)]);
  E.rollAdvance(s, s.units[0], 4);
  const [a] = kinds(s, "advance");
  assert.deepEqual([a.dice, a.allowance], [[4], 10]);
  s.units[0].y = 12; // a move this phase, then a charge
  s.turn.phase = "charge";
  const c = E.rollCharge(s, s.units[0], [3, 4]);
  assert.deepEqual([c.roll, c.target, c.reachable], [7, "U2", true]);
  assert.equal(E.allowance(s.units[0]), 7);
  s.units[0].y = 15; E.recordMoves(s);
  assert.deepEqual(kinds(s, "move").map((e) => e.mode), ["move", "charge"]);
});

test("pile-in and consolidate in one fight phase are separate entries", () => {
  const s = started([inf(1, "p1", 10, 10)]); s.turn.phase = "fight";
  E.startPileIn(s, s.units[0], "pile_in"); s.units[0].x = 12;
  E.startPileIn(s, s.units[0], "consolidate"); s.units[0].x = 14; E.recordMoves(s);
  assert.deepEqual(kinds(s, "move").map((e) => [e.mode, e.distance]), [["pile_in", 2], ["consolidate", 2]]);
});

test("useStratagem spends CP and logs what was used, on which unit", () => {
  const s = started([inf(1, "p1", 10, 10)]); s.score.p1.cp = 3;
  E.useStratagem(s, "p1", { name: "Careen", cp: 1 }, s.units[0]);
  const [e] = kinds(s, "stratagem");
  assert.deepEqual([e.name, e.cp, e.unit, e.cpFrom, e.cpTo, s.score.p1.cp], ["Careen", 1, 1, 3, 2, 2]);
  assert.throws(() => E.useStratagem(s, "p1", { name: "Big", cp: 5 }), /Not enough CP/);
});

test("recordSave logs placements once, however often it is called before the save lands", () => {
  const prior = started([inf(1, "p1", 0, 0, 5, { locationState: "undeployed" }), inf(2, "p1", 5, 5), inf(3, "p1", 9, 9, 1, { vehicle: true, name: "Truck" })]);
  const next = structuredClone(prior);
  Object.assign(next.units[0], { locationState: "reserves" });
  Object.assign(next.units[1], { locationState: "embarked", transportId: 3 });
  E.recordSave(prior, next); E.recordSave(prior, next);
  assert.deepEqual(kinds(next, "placement").map((e) => [e.name, e.action]), [["U1", "reserves"], ["U2", "embark"]]);
  assert.equal(kinds(next, "placement")[1].transport, "Truck");
  // Logged under the unit's own army, whoever's turn it is.
  next.turn.active = "p2";
  const later = structuredClone(next); later.units[2].locationState = "reserves";
  E.recordSave(next, later);
  assert.equal(kinds(later, "placement").at(-1).side, "p1");
});

test("recordSave during deployment keeps the placement at the unit's final spot, without move entries", () => {
  const prior = game([inf(1, "p1", 0, 0, 5, { locationState: "undeployed" })]);
  const next = structuredClone(prior);
  Object.assign(next.units[0], { locationState: "deployed", x: 10, y: 50 }); E.resetOrigin(next.units[0]);
  E.recordSave(prior, next);
  const saved = structuredClone(next);
  next.units[0].x = 12; E.recordSave(saved, next);
  const p = kinds(next, "placement");
  assert.deepEqual(p.map((e) => [e.action, e.x, e.y]), [["deploy", 12, 50]]);
  assert.equal(kinds(next, "move").length, 0);
});

test("recordSave with by marks the AI's entries and adds its note", () => {
  const prior = started([inf(1, "p1", 10, 10)]);
  E.logEntry(prior, { kind: "effect", name: "old" });
  const next = structuredClone(prior);
  next.units[0].x = 15; E.rollAdvance(next, next.units[0], 2);
  E.recordSave(prior, next, { by: "ai", note: "Grunts forward" });
  assert.equal(next.log[0].by, undefined);
  assert.deepEqual(next.log.slice(1).map((e) => [e.kind, e.by]), [["effect", "ai"], ["advance", "ai"], ["move", "ai"], ["proposal", "ai"]]);
});

test("revisionEntries and stepCaption describe what one revision added or changed", () => {
  const prior = started([inf(1, "p1", 10, 10), inf(2, "p2", 10, 30)]);
  prior.units[0].x = 12; E.recordMoves(prior);
  const next = structuredClone(prior);
  next.units[0].x = 16; E.recordMoves(next);
  E.useStratagem(next, "p1", { name: "Careen", cp: 0 }, next.units[0]);
  assert.deepEqual(E.revisionEntries(prior, next).map((e) => e.kind), ["move", "stratagem"]);
  assert.deepEqual(E.stepCaption(prior, next), ["U1 moves 6″", "Player 1 use Careen (0CP) on U1 · CP 0→0"]);
  const bare = structuredClone(next); bare.units[1].y = 33;
  assert.deepEqual(E.stepCaption(next, bare), ["U2 moved 3″"]);
});

test("branchName and replayBookmarks", () => {
  const s = started([]); s.turn.active = "p2"; s.turn.phase = "shooting";
  assert.equal(E.branchName("Marauders vs DA", s), "Marauders vs DA - from R2 Player 2 Shooting");
  assert.equal(E.branchName("Marauders vs DA", game([])), "Marauders vs DA - from setup");
  const st = (setup, turn) => ({ state: { setup, turn, units: [] } });
  const t = (round, active, s2 = true) => ({ round, active, phase: "command", started: s2 });
  const steps = [st({}, t(1, "p1", false)), st({}, t(1, "p1", false)), st({ deploying: true }, t(1, "p1", false)),
    st({ deployed: true }, t(1, "p1", false)), st({ deployed: true }, t(1, "p1")), st({ deployed: true }, t(1, "p1")), st({ deployed: true }, t(1, "p2"))];
  assert.deepEqual(E.replayBookmarks(steps), [
    { label: "Armies entered", index: 1 }, { label: "Deployment done", index: 3 }, { label: "R1 Player 1", index: 4 }, { label: "R1 Player 2", index: 6 }]);
});

test("recordMoves ignores rounding: a unit that never moved gets no entry", () => {
  const s = started([inf(1, "p1", 10.123456, 10.987654, 5, { angle: 33.3333 })]);
  E.recordMoves(s);
  assert.equal(kinds(s, "move").length, 0);
});

test("recordSave skips a unit still being placed: the saved state keeps it where it was", () => {
  const prior = started([inf(1, "p1", 0, 0, 5, { locationState: "undeployed" })]);
  const next = structuredClone(prior);
  Object.assign(next.units[0], { locationState: "deployed", placing: true, x: 10, y: 50 });
  E.recordSave(prior, next);
  assert.equal(kinds(next, "placement").length, 0);
});

/* ---------- choosing casualties ---------- */
test("every model gets a lasting number that survives casualties", () => {
  const s = game([inf(1, "p1", 10, 10, 4)]), u = s.units[0];
  assert.deepEqual(u.models.map((m) => m.mid), [1, 2, 3, 4]);
  E.removeModels(s, u, [1]);
  E.upgradeState(s);
  assert.deepEqual(u.models.map((m) => m.mid), [1, 3, 4]);
  u.models.push({ x: 0, y: 0 }); E.upgradeUnit(u);
  assert.equal(u.models.at(-1).mid, 5, "a new model never reuses a lost model's number");
});

test("removeModelsById removes exactly the chosen models and logs who they were", () => {
  const s = started([inf(1, "p1", 10, 10, 3)]), u = s.units[0];
  u.models[0].kind = "Boss Boss"; u.models[2].kind = "Big Rifle Grunt"; u.models[2].gear = [{ name: "Big rifle", count: 1 }];
  const out = E.removeModelsById(s, u, [3, 2]);
  assert.deepEqual(out.map((m) => m.mid).sort(), [2, 3]);
  assert.deepEqual(u.models.map((m) => m.mid), [1]);
  const [e] = kinds(s, "casualties");
  assert.deepEqual(e.models, ["#2 U1 model", "#3 Big Rifle Grunt (Big rifle)"]);
  assert.equal(E.entryText(e, s), "U1: 2 model(s) removed: #2 U1 model, #3 Big Rifle Grunt (Big rifle)");
  assert.throws(() => E.removeModelsById(s, u, [9]), /No model #9/);
});

test("modelLabel names a model by number, kind and gear", () => {
  const u = { name: "Grunts", models: [{ mid: 4, kind: "Grunt", gear: [{ name: "Sidearm", count: 1 }, "Cleaver"] }] };
  assert.equal(E.modelLabel(u, u.models[0]), "#4 Grunt (Sidearm, Cleaver)");
});

/* ---------- secondary missions ---------- */
test("setSecondary draws, scores, discards and puts back cards, logging each", () => {
  const s = started([]);
  E.setSecondary(s, "p2", { name: "Overwhelming Force", mode: "tactical" });
  E.setSecondary(s, "p2", { name: "Centre Ground", mode: "tactical" });
  E.setSecondary(s, "p2", { name: "Centre Ground", done: true });
  assert.equal(s.score.p2.secondaries[1].done, true);
  E.setSecondary(s, "p2", { name: "Overwhelming Force", discard: true });
  assert.deepEqual(s.score.p2.secondaries.map((c) => [c.name, !!c.discarded]), [["Overwhelming Force", true], ["Centre Ground", false]], "a discarded card stays listed");
  E.setSecondary(s, "p2", { name: "Overwhelming Force", discard: false });
  E.setSecondary(s, "p2", { name: "Overwhelming Force", remove: true });
  assert.deepEqual(s.score.p2.secondaries.map((c) => c.name), ["Centre Ground"], "put back: chosen by mistake");
  assert.deepEqual(kinds(s, "secondary").map((e) => E.entryText(e, s)), [
    "Player 2 draw Overwhelming Force (tactical)", "Player 2 draw Centre Ground (tactical)", "Player 2 complete Centre Ground",
    "Player 2 discard Overwhelming Force", "Player 2 take back the discard of Overwhelming Force", "Player 2 put back Overwhelming Force"]);
  assert.throws(() => E.setSecondary(s, "p2", { name: "Nope", remove: true }), /isn't an active secondary/);
});

test("drawSecondary draws at random from cards not yet held, and redraws a must-redraw card in round 1", () => {
  const cat = [{ mission_name: "Defend Stronghold", scoring: { redraw: "must_round1" } }, { mission_name: "Forward Position", scoring: { redraw: "can_round1" } }, { mission_name: "Cleanse", scoring: {} }];
  const s = started([]); s.turn.round = 1;
  const seq = [0, 0.99]; const rng = () => seq.shift() ?? 0;
  const r = E.drawSecondary(s, "p1", cat, rng);
  assert.equal(r.name, "Cleanse", "Defend Stronghold came up first, so it went back and another card was drawn");
  assert.deepEqual(r.redrawn, ["Defend Stronghold"]);
  const r2 = E.drawSecondary(s, "p1", cat, () => 0.5);
  assert.equal(r2.name, "Forward Position"); assert.equal(r2.canRedraw, true, "can be redrawn in round 1");
  assert.equal(E.drawSecondary(s, "p1", cat, () => 0).name, "Defend Stronghold", "in round 1 it is the only card left, so it stays (nothing else to draw)");
  assert.equal(E.drawSecondary(s, "p1", cat, () => 0), null, "deck empty");
});

test("a change of secondaries shows in the approval summary", () => {
  const a = started([]), b = structuredClone(a);
  E.setSecondary(b, "p2", { name: "Centre Ground", mode: "tactical" });
  assert.deepEqual(E.offTableChanges(a, b), ["Player 2 secondaries: Centre Ground (tactical)"]);
});

test("an approved proposal log entry says when it was approved in chat", () => {
  assert.equal(E.entryText({ kind: "proposal", by: "ai", note: "Grunts up", via: "chat" }), "AI proposal approved in chat: Grunts up");
  assert.equal(E.entryText({ kind: "proposal", by: "ai", note: "Grunts up", via: "app" }), "AI proposal approved: Grunts up");
  assert.equal(E.entryText({ kind: "proposal", by: "ai", note: "Grunts up" }), "AI proposal approved: Grunts up");
});

/* ---------- rolling back to a point in the game ---------- */
const pts = (...a) => a.map(([revision, logSeq, turn, setup = {}]) => ({ revision, logSeq, turn, setup }));
const T = (round, active, phase, started = true) => ({ round, active, phase, started });

test("revisionForEntry: the game as of a log entry is the last save before the next entry was added", () => {
  const p = pts([1, 2, T(1, "p1", "command")], [2, 4, T(1, "p1", "movement")], [3, 4, T(1, "p1", "movement")], [4, 7, T(1, "p1", "shooting")]);
  assert.equal(E.revisionForEntry(p, 4), 3, "entry 4's state lasts until revision 3");
  assert.equal(E.revisionForEntry(p, 3), 2, "an entry added in the same save as a later one: that save");
  assert.equal(E.revisionForEntry(p, 7), 4);
  assert.equal(E.revisionForEntry(p, 8), null, "not saved yet");
  assert.equal(E.revisionForEntry(p, undefined), null, "entries from before numbering");
});

test("revisionForTurn: the first save at a turn and phase, or deployment's start", () => {
  const p = pts([1, 0, T(1, "p1", "command", false)], [2, 1, T(1, "p1", "command", false), { deploying: true }],
    [3, 2, T(1, "p2", "command")], [4, 3, T(1, "p2", "movement")], [5, 4, T(1, "p2", "movement")]);
  assert.equal(E.revisionForTurn(p, "deployment"), 2);
  assert.equal(E.revisionForTurn(p, { round: 1, active: "p2", phase: "movement" }), 4);
  assert.equal(E.revisionForTurn(p, { round: 2, active: "p2", phase: "command" }), null);
});

test("recording at an earlier time: log entries and VP go to that turn, marked as added later", () => {
  const s = started([inf(1, "p1", 10, 10)]); s.turn = { round: 3, active: "p1", first: "p1", phase: "movement", started: true };
  s.asOf = { round: 2, active: "p2", phase: "fight" };
  E.addVP(s, "p1", "primary", 5, "held objectives");
  const [e] = kinds(s, "score");
  assert.deepEqual([e.round, e.phase], [2, "fight"]);
  assert.deepEqual(e.late, { round: 3, side: "p1", phase: "movement" });
  assert.equal(s.score.p1.sheet["2"]["P|Adjustment|0"].n, 5, "scored in round 2");
  assert.match(E.entryText(e, s), /\(added later\)$/);
  delete s.asOf;
  E.addVP(s, "p1", "primary", 1);
  assert.equal(kinds(s, "score")[1].late, undefined);
});

test("log entries before the battle starts are labelled Deployment or Setup, not round 1", () => {
  const s = game([inf(1, "p1", 0, 0, 5, { locationState: "undeployed" })]);
  E.logEntry(s, { kind: "effect", name: "x", label: "y" });
  E.startDeployment(s, { attacker: "p1" });
  E.logEntry(s, { kind: "placement", name: "U1", action: "deploy" });
  E.finishDeployment(s, { firstSide: "p1" });
  E.advancePhase(s);
  assert.deepEqual(s.log.map((e) => E.entryMoment(e)), ["Setup", "Deployment", "Deployment", "Deployment", "R1 Player 1 Movement"]);
  // Older games: no stage on the entries; position decides (everything before deployment ends or the first phase change).
  const old = s.log.map(({ stage, ...e }) => e);
  assert.deepEqual(E.logMoments(old, s), ["Setup", "Deployment", "Deployment", "Deployment", "R1 Player 1 Movement"]);
  const midDeploy = game([]); E.startDeployment(midDeploy, { attacker: "p1" });
  assert.deepEqual(E.logMoments([{ kind: "placement", round: 1, phase: "command" }], midDeploy), ["Deployment"], "still deploying, nothing marks the end yet");
});

/* ---------- editing a model's gear ---------- */
test("setModelGear replaces the gear of chosen models and logs it", () => {
  const s = started([inf(1, "p1", 10, 10, 3)]), u = s.units[0];
  u.models.forEach((m) => { m.kind = "Demolisher"; m.gear = ["Fusion rifle"]; });
  E.setModelGear(s, u, [2, 3], [" Heavy carbine ", "Armoured fists", "Heavy carbine"]);
  assert.deepEqual(u.models.map((m) => m.gear), [["Fusion rifle"], ["Heavy carbine", "Armoured fists"], ["Heavy carbine", "Armoured fists"]]);
  const [e] = kinds(s, "gear");
  assert.equal(E.entryText(e, s), "U1: #2, #3 now carry Heavy carbine, Armoured fists");
  assert.throws(() => E.setModelGear(s, u, [9], ["x"]), /No model #9/);
});

test("gearMatches tells which carried items have a weapon profile on the datasheet", () => {
  const sheet = { ranged: [{ name: "Fragstorm grenade launcher" }, { name: "Service rifle - standard" }], melee: [{ name: "Close combat weapon" }] };
  assert.deepEqual(E.gearMatches(sheet, { gear: ["Service rifle", "Frag storm launcher", "Close combat weapon"] }),
    [{ item: "Service rifle", profiles: ["Service rifle - standard"] }, { item: "Frag storm launcher", profiles: [] }, { item: "Close combat weapon", profiles: ["Close combat weapon"] }]);
});

test("gear names match weapon profiles despite spacing and plural differences", () => {
  const sheet = { ranged: [{ name: "Fragstorm Grenade Launchers" }, { name: "Missile Array - Krak" }], melee: [] };
  assert.deepEqual(E.profilesFor(sheet, "Frag storm Grenade launcher").map((w) => w.name), ["Fragstorm Grenade Launchers"]);
  assert.equal(E.modelCarries({ gear: ["Frag storm Grenade launcher"] }, "Fragstorm Grenade Launchers"), true);
  assert.deepEqual(E.profilesFor(sheet, "Missile Array").map((w) => w.name), ["Missile Array - Krak"]);
  assert.deepEqual(E.profilesFor(sheet, "Storm carbine"), [], "different weapons still don't match");
});

/* ---------- models looked up through their datasheet ---------- */
const boyzSheet = { slug: "Grunts", name: "Grunts", profiles: [{ name: "Grunt", M: "6\"", T: "5", Sv: "5+", W: "1", Ld: "7+", OC: "2" }, { name: "Boss", M: "6\"", T: "5", Sv: "5+", W: "3", Ld: "7+", OC: "2" }],
  keywords: ["INFANTRY", "MOB"], faction_keywords: ["MARAUDERS"], ranged: [{ name: "Sidearm", range: "12\"" }], melee: [{ name: "Power Claw" }] };
const gunzSheet = { slug: "Field-Guns", name: "Field Guns", profiles: [{ name: "Field Guns", T: "6", W: "6", Sv: "4+", OC: "2", invuln: "6+" }], keywords: ["VEHICLE", "ARTILLERY"] };
const mekSheet = { slug: "Tinker", name: "Tinker", profiles: [{ name: "Tinker", T: "5", W: "4", Sv: "5+", OC: "1" }], keywords: ["INFANTRY", "CHARACTER"] };
const grunts = () => { const u = inf(1, "p1", 10, 10, 3, { name: "Grunts", datasheet: "Grunts", wounds: 1 }); u.models.forEach((m, i) => { m.kind = i < 2 ? "Grunt" : "Boss"; m.wounds = 1; m.gear = i < 2 ? ["Sidearm"] : ["Power Claw"]; }); return u; };
const withSheets = (fn) => { E.useDatasheets([boyzSheet, gunzSheet, mekSheet]); try { fn(); } finally { E.useDatasheets([]); } };

test("modelView: a model's stats, keywords and weapons come from its datasheet line, with its current state", () => withSheets(() => {
  const u = grunts(); E.upgradeUnit(u);
  const boss = E.modelView(u, u.models[2]);
  assert.deepEqual([boss.kind, boss.T, boss.Sv, boss.W, boss.OC, boss.wounds], ["Boss", 5, 5, 3, 2, 1]);
  assert.deepEqual(boss.keywords, ["INFANTRY", "MOB"]);
  assert.deepEqual(boss.weapons.map((w) => w.name), ["Power Claw"]);
  assert.equal(E.modelView(u, u.models[0]).W, 1);
  u.override = { W: 4 }; assert.equal(E.modelView(u, u.models[0]).W, 4, "a value set by hand wins");
}));

test("an attached unit's models keep their own datasheet: the Tinker is INFANTRY, the Field Guns are not", () => withSheets(() => {
  const guns = inf(1, "p1", 10, 10, 2, { name: "Field Guns", datasheet: "Field-Guns" }), tinker = inf(2, "p1", 12, 10, 1, { name: "Tinker", datasheet: "Tinker", attachedTo: 1 });
  const s = game([guns, tinker]);
  const g = E.groupModels(s, guns);
  assert.deepEqual(g.map((v) => [v.unitName, v.keywords.includes("INFANTRY")]), [["Field Guns", false], ["Field Guns", false], ["Tinker", true]]);
}));

test("old saves: models at the unit's copied W become full under their own datasheet W, once", () => withSheets(() => {
  const u = grunts(); E.applyDatasheet(u, boyzSheet);
  assert.deepEqual(u.models.map((m) => m.wounds), [1, 1, 3]);
  u.models[2].wounds = 2; E.applyDatasheet(u, boyzSheet);
  assert.equal(u.models[2].wounds, 2, "only once: later damage is kept");
}));

test("damage, healing, revival and summaries use each model's own maximum", () => withSheets(() => {
  const s = started([grunts()]), u = s.units[0];
  E.applyDatasheet(u, boyzSheet);
  E.applyWounds(s, u, 1, { model: 2 });
  assert.equal(u.models[2].wounds, 2);
  assert.deepEqual(E.unitSummary(u).wounded, [2], "the Boss at 2 of 3 counts as wounded");
  E.applyWounds(s, u, 2);
  assert.equal(u.models.length, 2, "the wounded Boss takes the next wounds first and dies");
  E.reviveModel(s, u);
  assert.equal(u.models.at(-1).wounds, 3, "revived at its own maximum");
  u.models.at(-1).wounds = 1; E.healModel(u, u.models.length - 1, 5);
  assert.equal(u.models.at(-1).wounds, 3, "healing stops at its own maximum");
}));

test("recentreUnit puts a unit's centre on its models without moving any model", () => {
  const u = inf(1, "p1", 37.35, 18.01, 1, { vehicle: true, angle: 30 }); u.models[0] = { x: 4.68, y: -3.39, mid: 1 };
  const before = E.modelCenter(u, u.models[0]);
  assert.equal(E.recentreUnit(u), true);
  const after = E.modelCenter(u, u.models[0]);
  assert.deepEqual([E.round2(after.x), E.round2(after.y)], [E.round2(before.x), E.round2(before.y)], "the model stays put");
  assert.deepEqual([E.round2(u.x), E.round2(u.y), E.round2(u.models[0].x), E.round2(u.models[0].y)], [E.round2(before.x), E.round2(before.y), 0, 0]);
  const squad = inf(2, "p1", 10, 10, 3); squad.models.forEach((m) => (m.x += 5));
  E.recentreUnit(squad);
  assert.equal(E.round2(squad.x), 16.4, "a squad's centre is the middle of its models");
  assert.equal(E.recentreUnit(squad), false, "already centred: nothing to do");
});

/* ---------- rule pop-ups ---------- */
test("findRule finds a keyword or ability's rule, ignoring its value", () => {
  const lib = loadFixture("rules");
  assert.equal(E.findRule(lib, "Final Blast D3").name, "Final Blast");
  assert.equal(E.findRule(lib, "EXTRA HITS 1").name, "Extra Hits");
  assert.equal(E.findRule(lib, "Anti-Grunt 4+").name, "Anti-");
  assert.equal(E.findRule(lib, "Forward Deploy 6\"").name, "Forward Deploy");
  assert.equal(E.findRule(lib, "Battle Cry").kind, "army");
  const sheet = { abilities: [{ kind: "datasheet", name: "Crossfire Drill", summary: "Its rifles gain [WIDE SHOT 1]." }] };
  assert.equal(E.findRule(lib, "Crossfire Drill", { sheet }).summary, "Its rifles gain [WIDE SHOT 1].");
  const kw = E.findRule(lib, "INFANTRY");
  assert.equal(kw.kind, "keyword");
  assert.ok(kw.mentions.includes("Forward Deploy"), JSON.stringify(kw.mentions));
});

test("ruleTokens splits text into plain parts and rule links, skipping the rule being shown", () => {
  const lib = loadFixture("rules");
  const t = E.ruleTokens("While roused, GRUNT INFANTRY get [RUSH] and Shrug Off 5+; with Drop In too.", lib);
  assert.deepEqual(t.filter((x) => x.link).map((x) => x.link), ["GRUNT", "INFANTRY", "RUSH", "Shrug Off 5+", "Drop In"]);
  assert.equal(t.map((x) => x.text).join(""), "While roused, GRUNT INFANTRY get [RUSH] and Shrug Off 5+; with Drop In too.", "the text reads as before");
  assert.deepEqual(E.ruleTokens("Drop In lets it arrive. CP and D6 aren't keywords.", lib, { self: "Drop In" }).filter((x) => x.link).map((x) => x.link), [], "its own name isn't a link");
});

test("mortal wounds from critical wounds deal the weapon's D each, as separate allocations", () => {
  // Zap Gun (D4): two mortal wounds from critical wounds are 8 mortal wounds, not 4.
  const fixed = E.attackDamages(1, 2, "4");
  assert.deepEqual(fixed, { saves: [4], dev: [4, 4] });
  // Dice D: one rolled total per allocation, failed saves first, then mortal wounds from critical wounds.
  assert.equal(E.attackDamages(1, 2, "D6+1", null), null);
  assert.equal(E.attackDamages(1, 2, "D6+1", [{ total: 3 }]), null);
  assert.deepEqual(E.attackDamages(1, 2, "D6+1", [{ total: 3 }, { total: 7 }, 2]), { saves: [3], dev: [7, 2] });
  // Applied one allocation per wound, they take a W11 vehicle to 3.
  const st = { units: [{ id: 1, name: "LSV", side: "p2", x: 5, y: 5, wounds: 11, models: [{ x: 0, y: 0, mid: 1, wounds: 11 }] }] };
  const u = st.units[0];
  for (const d of fixed.dev) E.applyWounds(st, u, 1, { damage: d });
  assert.equal(u.models[0].wounds, 3);
});

/* ---------- fight phase ---------- */
test("meleeReach: models within engagement range of the target fight, with the melee weapons they carry", () => {
  const grunts = inf(1, "p1", 10, 10, 3); grunts.models.forEach((m, i) => { m.x = i * 3; m.y = 0; m.gear = i === 2 ? ["Power Claw"] : ["Cleaver"]; });
  const foe = inf(2, "p2", 15.5, 10, 1); foe.models[0] = { x: 0, y: 0 };
  const melee = [{ name: "Cleaver" }, { name: "Power Claw" }];
  const r = E.meleeReach(grunts, foe, melee);
  assert.deepEqual(r.models, [1, 2], "the boy at x=10 is 5.5\" away; the others are within 2\"");
  assert.deepEqual(r.weapons.map((w) => [w.name, w.models]), [["Cleaver", 1], ["Power Claw", 1]]);
  assert.equal(r.engaged, true);
  foe.x = 30; assert.equal(E.meleeReach(grunts, foe, melee).engaged, false);
});

/* ---------- attack resolution: conditions, modifiers, re-rolls ---------- */
test("hitStep: modifiers are capped at ±1, an unmodified 1 fails and a critical always hits", () => {
  const r = E.hitStep([1, 2, 3, 4, 5, 6], { hitOn: 4, mod: 2, critExtraHits: "1", critAutoWound: true });
  assert.deepEqual(r.ok, [false, false, true, true, true, true], "+1 at most: 3 now hits on a 4+");
  assert.deepEqual([r.crits, r.extra, r.autoWounds, r.toWound, r.hits], [1, 1, 1, 4, 5]);
  assert.deepEqual(E.hitStep([6, 6, 2], { hitOn: 6, mod: -1 }).ok, [true, true, false], "a 6 hits even at -1");
  assert.deepEqual(E.hitStep([], { autoHit: true, attacks: 7 }).hits, 7);
});

test("woundStep and saveStep apply capped modifiers, crits, and mortal wounds from critical wounds", () => {
  const w = E.woundStep([1, 3, 4, 6], { woundOn: 4, mod: -1, critOn: 6, critMortals: true });
  assert.deepEqual(w.ok, [false, false, false, true]);
  assert.deepEqual([w.wounds, w.critMortals], [0, 1], "the 6 is devastating, not a normal wound");
  const s = E.saveStep([1, 3, 4, 6], { saveOn: 4, mod: 1 });
  assert.deepEqual([s.failed, s.ok], [1, [false, true, true, true]], "cover +1: a 3 saves on 4+; a 1 still fails");
});

test("rerollIndexes picks the dice a re-roll applies to", () => {
  assert.deepEqual(E.rerollIndexes([1, 3, 1, 6], { mode: "ones" }), [0, 2]);
  assert.deepEqual(E.rerollIndexes([1, 3, 4, 6], { mode: "fails", target: 4 }), [0, 1]);
  assert.deepEqual(E.rerollIndexes([2, 3], { mode: "fails", target: 4, mod: 1 }), [0], "with +1, a 3 already succeeds");
});

test("attackConditions: weapon abilities and unit effects apply; ability text is only suggested", () => {
  E.setVocabulary(loadFixture("rules").vocabulary);
  const w = { name: "Cleaver", kw: ["EXTRA HITS 1", "IMPALE", "PAIRED"] };
  const attacker = { name: "Grunts", effects: [{ label: "Charged" }] };
  const target = { name: "Warden Champion", effects: [{ label: "Cloaked / -1 to hit", mods: { hit: -1 } }] };
  const targetSheet = { abilities: [{ name: "Iron Will", summary: "Attacks with Strength greater than its Toughness get -1 to wound." }] };
  const c = E.attackConditions({ weapon: w, attacker, target, targetSheet, melee: true });
  const on = Object.fromEntries(c.map((x) => [x.id, x.on]));
  assert.equal(on.critExtraHits, true); assert.equal(on.woundReroll, true); assert.equal(on.chargeWound, true, "the unit charged this turn");
  assert.equal(c.find((x) => x.id === "critExtraHits").label, "Extra Hits 1", "named by the vocabulary");
  assert.equal(on["effect:Cloaked / -1 to hit"], true);
  assert.equal(c.find((x) => x.source === "Iron Will")?.on, false, "suggested, not applied");
  const spec = E.conditionEffects(c);
  assert.deepEqual([spec.hit, spec.wound, spec.critExtraHits, spec.rerollWound], [-1, 1, "1", "fails"], "impale +1 to wound; the suggestion stays off");
  E.setVocabulary(null);
});

/* ---------- casualties marked for removal ---------- */
test("deferred damage marks models slain instead of removing them; later damage skips them", () => {
  const s = started([inf(1, "p2", 10, 10, 3, { wounds: 2 })]), u = s.units[0];
  E.upgradeState(s);
  let r = E.applyWounds(s, u, 1, { damage: 2, defer: true });
  assert.deepEqual([u.models.length, u.models.filter((m) => m.slain).length, r.removed, r.slain], [3, 1, 0, 1], "still on the table, marked slain");
  r = E.applyWounds(s, u, 3, { damage: 2, defer: true });
  assert.equal(u.models.filter((m) => m.slain).length, 3, "the rest are slain; extra damage is lost");
  assert.equal(r.wiped, true); assert.equal(u.locationState, "deployed", "not destroyed until removed");
  assert.deepEqual(E.pendingCasualties(s).map((x) => [x.name, x.slain]), [["U1", 3]]);
  const out = E.removeSlain(s, u);
  assert.deepEqual([out.length, u.models.length, u.locationState], [3, 0, "destroyed"]);
});

test("changing phase removes casualties still marked", () => {
  const s = started([inf(1, "p2", 10, 10, 2, { wounds: 1 })]), u = s.units[0];
  E.upgradeState(s);
  E.applyWounds(s, u, 1, { damage: 1, defer: true });
  E.advancePhase(s);
  assert.deepEqual([u.models.length, u.models.some((m) => m.slain)], [1, false]);
});

/* ---------- issues #20-#23 ---------- */
test("slain models count for nothing on objectives, and an all-slain unit is flagged (#22)", () => {
  const u = inf(1, "p2", 20, 30, 1, { oc: 3, vehicle: true }), o = { id: "c", x: 20, y: 30 };
  const s = started([u]); E.upgradeState(s);
  assert.equal(E.objectiveControl(s, [o]).objectives[0].oc.p2, 3);
  u.models[0].slain = true; u.models[0].wounds = 0;
  assert.equal(E.objectiveControl(s, [o]).objectives[0].oc.p2, 0);
  const sum = E.unitSummary(u);
  assert.deepEqual([sum.models, sum.allSlain, sum.slain], ["0/1", true, 1]);
});

test("a charge is reachable only when the roll exceeds the straight-line distance (#20)", () => {
  const s = started([inf(1, "p2", 10, 10, 1), inf(2, "p1", 10 + 6.62 + 1.26, 10, 1)]);
  const c = E.rollCharge(s, s.units[0], [3, 4]);
  assert.equal(c.distance, 6.62); assert.equal(c.reachable, true, "7 exceeds 6.62");
  const t = started([inf(1, "p2", 10, 10, 1), inf(2, "p1", 10 + 7 + 1.26, 10, 1)]);
  const d = E.rollCharge(t, t.units[0], [3, 4]);
  assert.equal(d.distance, 7); assert.equal(d.reachable, false, "7 does not exceed 7");
  const u = started([inf(1, "p2", 10, 10, 1), inf(2, "p1", 10 + 8.62 + 1.26, 10, 1)]);
  assert.equal(E.rollCharge(u, u.units[0], [3, 4]).reachable, false, "engagement range does not shorten the roll needed");
});

test("a Move of '-' gives no movement allowance (#23)", () => {
  assert.equal(E.allowance({ move: null, bonus: 0 }), null);
  assert.equal(E.allowance({ move: 12, bonus: 2 }), 14);
});

test("unmatchedGear lists loadout weapons with no datasheet profile (#21)", () => {
  const u = { models: [{ gear: ["Heavy Carbine", "Carbine Pistol"] }, { gear: ["Heavy Carbine"] }] };
  assert.deepEqual(E.unmatchedGear(u, { ranged: [{ name: "Carbine Pistol" }, { name: "Fusion Rifle" }], melee: [] }), ["Heavy Carbine"]);
  assert.deepEqual(E.unmatchedGear(u, null), [], "no datasheet: nothing to check against");
});

test("with no faction known (no army list), only core stratagems are listed", () => {
  const S = stratRows(loadFixture("stratagems"));
  const names = E.filterStratagems(S, { faction: null }).map((s) => s.faction);
  assert.ok(names.length > 0 && names.every((f) => f === "core"), JSON.stringify(names));
});

test("no coined mechanic name is left in the condition checker", () => {
  assert.ok(!/battle/i.test(E.UNCHECKED_SOURCE), E.UNCHECKED_SOURCE);
});

test("an objective in a ruin made of two physical pieces uses the whole logical area, not the piece its marker touches", () => {
  const top = { feature_id: "piece-a", feature_type: "terrain_area", geometry: { type: "Polygon", physical_component: true, coordinates: [[[10, 10], [20, 10], [10, 20], [10, 10]]] } };
  const bottom = { feature_id: "piece-b", feature_type: "terrain_area", geometry: { type: "Polygon", physical_component: true, coordinates: [[[20, 10], [20, 20], [10, 20], [20, 10]]] } };
  const whole = { feature_id: "whole", feature_type: "terrain_area", geometry: { type: "Polygon", physical_component: false, coordinates: [[[10, 10], [20, 10], [20, 20], [10, 20], [10, 10]]] } };
  const marker = { feature_id: "o1", feature_type: "central_objective", geometry: { type: "Point", coordinates: [14, 14] } };
  const objs = E.objectivesFromFeatures([top, bottom, whole, marker]);
  assert.equal(objs[0].area, "whole");
  const s = game([inf(1, "p1", 19, 19, 1)]); // only in the far piece
  assert.equal(E.objectiveControl(s, objs).objectives[0].controller, "p1");
});

test("a secondary scored now, or in an earlier round, records the round and turn it scored in", () => {
  const s = started([]); s.turn.round = 3; s.turn.active = "p2";
  E.setSecondary(s, "p2", { name: "Centre Ground", mode: "tactical" });
  E.setSecondary(s, "p2", { name: "Centre Ground", done: true });
  assert.deepEqual([s.score.p2.secondaries[0].doneRound, s.score.p2.secondaries[0].doneSide], [3, "p2"]);
  E.setSecondary(s, "p2", { name: "Centre Ground", done: false });
  assert.equal(s.score.p2.secondaries[0].doneRound, undefined);
  E.setSecondary(s, "p2", { name: "Centre Ground", done: true, round: 2 });
  assert.equal(s.score.p2.secondaries[0].doneRound, 2);
});

test("Ld stays between 5+ and 8+; a charge roll is at most 12; a stratagem's CP rises by at most 1 and never below 0", () => {
  assert.equal(E.bestLeadership(["4+"]), 5);
  assert.equal(E.bestLeadership(["9+"]), 8);
  const s = E.upgradeState({ version: 2, board: { width: 44, height: 60 }, units: [{ id: 1, name: "Grunts", side: "p1", x: 5, y: 5, move: 6, models: [{ x: 0, y: 0 }] }] });
  s.turn = { round: 1, active: "p1", phase: "charge", started: true };
  assert.equal(E.rollCharge(s, s.units[0], [6, 6], { mod: 1 }).roll, 12);
  s.score.p1.cp = 5;
  assert.equal(E.useStratagem(s, "p1", { name: "X", cp: 1, cpChange: 2 }).cp, 2);
  assert.equal(E.useStratagem(s, "p1", { name: "Y", cp: 1, cpChange: -3 }).cp, 0);
});

test("coherency (11th edition): every model within 2″ of another model of its unit, whatever the unit's size; none more than 8″ apart", () => {
  const line = inf(3, "p1", 10, 10, 7); // seven models in a row: the end ones have one neighbour each
  line.models.forEach((m, i) => { m.x = i * 1.5; m.y = 0; });
  assert.deepEqual(E.coherency(game([line]), line).issues, []);
  const gap = inf(4, "p1", 10, 10, 3);
  gap.models.forEach((m, i) => { m.x = i * 1.5; m.y = 0; });
  gap.models[2].x = 7;
  const c = E.coherency(game([gap]), gap);
  assert.match(c.issues.join(" | "), /More than 2″ from the rest of the unit: /);
  assert.doesNotMatch(c.issues.join(" | "), /neighbour/);
});

/* ---------- terrain pieces: sight and cover ---------- */
const sq = (x0, y0, x1, y1) => [[x0, y0], [x1, y0], [x1, y1], [x0, y1], [x0, y0]];
const poly = (id, type, ring, extra = {}) => ({ feature_id: id, feature_type: type, geometry: { type: "Polygon", coordinates: [ring] },
  ...(type === "dense" || type === "light" ? { catalogue_id: "piece-t" } : {}), ...extra });
const denseWithFloor = [poly("p", "dense", sq(10, 10, 14, 14)), poly("p/floor-0", "piece_floor", sq(10, 10, 14, 12), { parent_feature_id: "p" })];

test("terrainContext lists pieces with their open parts", () => {
  const ctx = E.terrainContext([...denseWithFloor, poly("l", "light", sq(20, 20, 22, 22))]);
  assert.equal(ctx.pieces.length, 2);
  assert.equal(ctx.pieces.find((p) => p.type === "dense").open.length, 1);
  assert.equal(ctx.pieces.find((p) => p.type === "light").open.length, 0);
});

test("a dense piece's walls block sight; its floor and light pieces do not", () => {
  const ctx = E.terrainContext([...denseWithFloor, poly("l", "light", sq(20, 20, 22, 22))]);
  assert.equal(E.sightBlocked(ctx, [5, 13], [20, 13]), "dense");
  assert.equal(E.sightBlocked(ctx, [5, 11], [20, 11]), null);
  assert.equal(E.sightBlocked(ctx, [15, 21], [25, 21]), null);
  assert.equal(E.sightBlocked(ctx, [12, 11], [20, 20]), "dense", "a model on a floor is still walled in");
  const iv = E.visibleIntervals(ctx, [5, 13], [20, 13]);
  assert.ok(iv.length === 1 && Math.abs(iv[0][1] - 5 / 15) < 1e-6, JSON.stringify(iv));
});

test("obscured: in cover unless one attacker point sees the whole target model clear", () => {
  const ctx = E.terrainContext([poly("l", "light", sq(10, 10, 14, 14))]);
  const target = sq(19.5, 11.5, 20.5, 12.5).slice(0, 4);
  assert.equal(E.modelObscured(ctx, sq(4.5, 11.5, 5.5, 12.5).slice(0, 4), target), true);
  assert.equal(E.modelObscured(ctx, sq(4, 2, 6, 12).slice(0, 4), target), false, "seen clear over the piece from the attacker's far edge");
  assert.equal(E.modelObscured(E.terrainContext([]), sq(4.5, 11.5, 5.5, 12.5).slice(0, 4), target), false);
  assert.equal(E.modelObscured(ctx, sq(11, 11, 12, 12).slice(0, 4), sq(19.5, 11.5, 20.5, 12.5).slice(0, 4)), false, "the attacker's own piece does not obscure");
});

test("a target obscured by a piece has cover whatever its keywords; seen clear it has none", () => {
  const a = inf(1, "p1", 5, 12, 1), tank = inf(2, "p2", 20, 12, 1, { vehicle: true });
  assert.equal(E.unitVisibility(E.terrainContext([poly("l", "light", sq(10, 10, 14, 14))]), a, tank).targetInCover, true);
  assert.equal(E.unitVisibility(E.terrainContext([poly("l", "light", sq(10, 30, 14, 34))]), a, tank).targetInCover, false);
  const v = E.unitVisibility(E.terrainContext(denseWithFloor), inf(3, "p1", 5, 11, 1), inf(4, "p2", 20, 11, 1, { vehicle: true }));
  assert.equal(v.visible, true, "seen through the floor");
  assert.equal(v.targetInCover, true, "the floor obscures");
});

/* ---------- terrain pieces: movement ---------- */
const lowAndFloor = [poly("p", "dense", sq(10, 10, 14, 14)), poly("p/floor-0", "piece_floor", sq(10, 10, 14, 12), { parent_feature_id: "p" }),
  poly("p/low-0", "piece_low", sq(10, 13, 14, 14), { parent_feature_id: "p" }), poly("l", "light", sq(20, 20, 22, 22))];

test("models that can't cross dense walls get a warning crossing one, not crossing its floor or low section", () => {
  const ctx = E.terrainContext(lowAndFloor);
  const tank = inf(1, "p1", 5, 12.5, 1, { vehicle: true, keywords: ["VEHICLE"] });
  assert.ok(E.terrainMoveIssues(ctx, tank, 20, 12.5).includes("Path crosses a dense terrain piece"));
  assert.equal(E.terrainMoveIssues(ctx, { ...tank, y: 11 }, 20, 11).includes("Path crosses a dense terrain piece"), false, "across the floor");
  assert.equal(E.terrainMoveIssues(ctx, { ...tank, y: 13.5 }, 20, 13.5).includes("Path crosses a dense terrain piece"), false, "across the low section");
  const boy = inf(2, "p1", 5, 12.5, 1, { keywords: ["INFANTRY"] });
  assert.deepEqual(E.terrainMoveIssues(ctx, boy, 20, 12.5), []);
});

test("no model ends a move on a terrain piece except on a floor", () => {
  const ctx = E.terrainContext(lowAndFloor);
  const boy = inf(2, "p1", 5, 11, 1, { keywords: ["INFANTRY"] });
  assert.deepEqual(E.terrainMoveIssues(ctx, boy, 12, 11), [], "wholly on the floor");
  assert.ok(E.terrainMoveIssues(ctx, boy, 12, 12.6).includes("Model would end on a terrain piece"), "on the wall");
  assert.ok(E.terrainMoveIssues(ctx, boy, 12, 11.8).includes("Model would end on a terrain piece"), "partly on the wall");
  assert.ok(E.terrainMoveIssues(ctx, boy, 12, 13.5).includes("Model would end on a terrain piece"), "on the low section");
  assert.ok(E.terrainMoveIssues(ctx, boy, 21, 21).includes("Model would end on a terrain piece"), "on a light piece");
  assert.deepEqual(E.terrainMoveIssues(ctx, boy, 30, 30), []);
});

test("traced pieces (not placed from the catalogue) keep today's rules: no wall blocking, obscuring or move warnings", () => {
  const traced = { feature_id: "layer-1", feature_type: "dense", geometry: { type: "Polygon", coordinates: [sq(10, 10, 14, 14)] } };
  const ctx = E.terrainContext([traced]);
  assert.equal(ctx.pieces.length, 0);
  assert.equal(E.sightBlocked(ctx, [5, 13], [20, 13]), null);
  assert.equal(E.modelObscured(ctx, sq(4.5, 11.5, 5.5, 12.5).slice(0, 4), sq(19.5, 11.5, 20.5, 12.5).slice(0, 4)), false);
  const tank = inf(1, "p1", 5, 12, 1, { vehicle: true, keywords: ["VEHICLE"] });
  assert.deepEqual(E.terrainMoveIssues(ctx, tank, 12, 12), []);
});

test("line of sight: no sight line passes between two terrain areas that touch at a corner", () => {
  const sq = (x, y, w = 4) => [[x, y], [x + w, y], [x + w, y + w], [x, y + w], [x, y]];
  const area = (ring, group) => ({ feature_type: "terrain_area", geometry: { type: "Polygon", physical_component: true, logical_group_id: group, coordinates: [ring] } });
  const through = [[10, 6], [18, 14]]; // free quadrant → shared corner (14, 10) → free quadrant
  for (const [label, dx] of [["touching", 0], ["0.002″ apart", 0.002], ["0.002″ overlapping", -0.002]]) {
    const A = sq(10, 10), B = sq(14 + dx, 6);
    const separate = E.terrainContext([area(A), area(B)]);
    assert.equal(E.sightBlocked(separate, ...through), "terrain", `two areas ${label}`);
    const joined = E.terrainContext([area(A, "g"), area(B, "g"), { feature_type: "terrain_area", feature_id: "g", geometry: { type: "MultiPolygon", physical_component: false, coordinates: [[A], [B]] } }]);
    assert.equal(E.sightBlocked(joined, ...through), "terrain", `one area of two pieces ${label}`);
    const iv = E.visibleIntervals(separate, ...through);
    assert.ok(iv[0][1] > 0.45 && iv.every(([, b]) => b < 0.51), `the ray stops at the corner (${label}): ${JSON.stringify(iv)}`);
  }
  const ctx = E.terrainContext([area(sq(10, 10)), area(sq(14, 6))]);
  assert.equal(E.sightBlocked(ctx, [15, 11], [20, 16]), null, "a line clear of both areas is untouched");
  assert.equal(E.sightBlocked(ctx, [10, 6], [13.9, 9.9]), null, "a line that stops short of the corner is untouched");
  assert.equal(E.sightBlocked(ctx, [12, 12], [16, 8]), null, "from inside one area into the other");
  assert.equal(E.sightBlocked(ctx, [14.05, 10.05], [5, 12]), "terrain", "standing in the pinch is not standing in an area: no seeing out through it");
  assert.equal(E.sightBlocked(ctx, [14.05, 10.05], [12, 12]), null, "from the pinch into an area");
  assert.equal(E.sightBlocked(ctx, [15, 10.05], [12, 10.35]), null, "into one area, passing beside the corner");
  assert.equal(E.sightBlocked(ctx, [12, 10.35], [15, 10.05]), null, "out of one area, passing beside the corner");
  const into = E.visibleIntervals(ctx, [15, 10.05], [12, 10.35]);
  assert.ok(into.some(([a, b]) => a < 0.9 && b > 0.9), `the ray sees into the area beside the corner: ${JSON.stringify(into)}`);
  assert.ok(!E.visibleIntervals(ctx, [14.05, 10.05], [5, 12]).some(([a, b]) => a < 0.95 && b > 0.95), "fans agree");
  // Areas sharing a side leave no gap to see through, and the corner of the step between them stays open.
  const step = E.terrainContext([area(sq(10, 10)), area(sq(14, 8))]);
  assert.equal(E.sightBlocked(step, [20, 20], [14.1, 12.1]), null, "into the notch beside the step");
  assert.equal(E.sightBlocked(step, [20, 20], [14.6, 13]), null, "past the notch");
});

test("engagedUnits: enemy units within 2 inches of any model of the unit or its attached group", () => {
  const B = 32 / 25.4; // base diameter in inches
  const s = game([
    inf(1, "p1", 10, 10),
    inf(2, "p2", 10, 10 + B + 1.9, 1),
    inf(3, "p2", 15.6, 10 + B + 2.1, 1),
    inf(4, "p1", 10, 10 - B - 1, 1),
    inf(5, "p2", 12.8, 10 - B - 1, 1, { locationState: "reserves" }),
  ]);
  assert.deepEqual(E.engagedUnits(s, s.units[0]).map(String), ["2"]);
  s.units.push(inf(6, "p1", 15.6, 10 + B + 2.1 + B + 1, 1, { attachedTo: 1 }));
  E.upgradeState(s);
  assert.deepEqual(E.engagedUnits(s, s.units[0]).map(String), ["2", "3"]);
  assert.deepEqual(E.engagedUnits(s, s.units.find((u) => u.id === 6)).map(String), ["2", "3"]);
  s.units[0].locationState = "reserves";
  assert.deepEqual(E.engagedUnits(s, s.units[0]), []);
});

test("engagedUnits stays quick with many units out of range (it runs on every frame of a drag)", () => {
  const grid = (id, side, x, y, n) => inf(id, side, x, y, n, { models: Array.from({ length: n }, (_, i) => ({ x: (i % 5) * 1.4, y: Math.floor(i / 5) * 1.4 })) });
  const us = [grid(1, "p1", 5, 5, 20)];
  for (let i = 0; i < 15; i++) us.push(grid(100 + i, "p2", 3 + (i % 5) * 8, 25 + Math.floor(i / 5) * 8, 10));
  us.push(grid(200, "p2", 5, 5 + 3 * 1.4 + 32 / 25.4 + 1, 5)); // one enemy 1" below the unit's last rank
  const s = game(us);
  assert.deepEqual(E.engagedUnits(s, s.units[0]).map(String), ["200"]);
  const t = performance.now();
  for (let k = 0; k < 10; k++) E.engagedUnits(s, s.units[0]);
  assert.ok((performance.now() - t) / 10 < 20, "ms per call: " + ((performance.now() - t) / 10).toFixed(1));
});

test("canDragUnit: drags follow the phase", () => {
  const s = game([inf(1, "p1", 10, 10), inf(2, "p2", 30, 30)]);
  const [u1, u2] = s.units;
  assert.equal(E.canDragUnit(s, u1), true);
  assert.equal(E.canDragUnit(s, u2), true);
  s.turn = { ...s.turn, round: 1, active: "p1", first: "p1", phase: "movement", started: true };
  assert.equal(E.canDragUnit(s, u1), true);
  assert.equal(E.canDragUnit(s, u2), false);
  for (const phase of ["shooting", "command"]) {
    s.turn.phase = phase;
    assert.equal(E.canDragUnit(s, u1), false, phase);
    assert.equal(E.canDragUnit(s, u2), false, phase);
  }
  s.turn.phase = "charge";
  assert.equal(E.canDragUnit(s, u1), false);
  E.addEffect(s, u1, { label: "Charged", expires: "end_of_turn" });
  assert.equal(E.canDragUnit(s, u1), true);
  assert.equal(E.canDragUnit(s, u2), false);
  s.turn.phase = "fight";
  assert.equal(E.canDragUnit(s, u1), true);
  assert.equal(E.canDragUnit(s, u2), true);
  s.turn.phase = "shooting";
  u2.extraMove = true;
  assert.equal(E.canDragUnit(s, u2), true);
});

test("move_start: a reactive move in another phase, measured from where the unit stands", () => {
  let s = game([inf(1, "p1", 10, 10), inf(2, "p2", 30, 30)]);
  s.turn = { ...s.turn, round: 1, active: "p2", first: "p2", phase: "shooting", started: true };
  s = E.apply(s, { type: "move_start", unit: 1, mode: "reactive", allowance: 3 }).state;
  const [u1, u2] = s.units;
  assert.equal(E.canDragUnit(s, u1), true);
  assert.equal(E.canDragUnit(s, u2), false);
  assert.equal(E.allowance(u1), 3);
  u1.y += 2;
  E.recordMoves(s);
  const e = s.log.at(-1);
  assert.equal(e.mode, "reactive");
  assert.match(E.entryText(e), /makes a reactive move/);
});

test("move_start: a bad mode fails, and the extra move ends with the phase", () => {
  let s = game([inf(1, "p1", 10, 10), inf(2, "p2", 30, 30)]);
  s.turn = { ...s.turn, round: 1, active: "p1", first: "p1", phase: "shooting", started: true };
  assert.throws(() => E.apply(s, { type: "move_start", unit: 1, mode: "fly" }), /mode must be one of/);
  s = E.apply(s, { type: "move_start", unit: 2, mode: "surge" }).state;
  assert.equal(E.allowance(s.units[1]), 6);
  s = E.apply(s, { type: "phase", to: "next" }).state;
  assert.equal(s.turn.phase, "charge");
  assert.equal(s.units[1].extraMove, undefined);
  assert.equal(E.canDragUnit(s, s.units[1]), false);
});

test("move_start: an off-board unit fails", () => {
  const s = game([inf(1, "p1", 10, 10, 5, { locationState: "reserves" })]);
  s.turn = { ...s.turn, round: 1, active: "p1", first: "p1", phase: "shooting", started: true };
  assert.throws(() => E.apply(s, { type: "move_start", unit: 1, mode: "other", allowance: 2 }), /unit is off-board/);
});

const visitGame = () => {
  const s = game([inf(1, "p1", 10, 10), inf(2, "p2", 30, 40)]);
  s.turn = { ...s.turn, round: 1, active: "p1", first: "p1", phase: "movement", started: true };
  E.resetOrigin(s.units[0]); E.resetOrigin(s.units[1]);
  return s;
};

test("visit: going back rewinds nothing and keeps the phase's move distance", () => {
  let s = visitGame();
  s.units[0].y += 5.8;
  s = E.apply(s, { type: "phase", to: "next" }).state;
  s = E.apply(s, { type: "phase", to: "next" }).state;
  assert.equal(s.turn.phase, "charge");
  const cp = s.score.p1.cp, y = s.units[0].y;
  s = E.apply(s, { type: "phase", visit: true, round: 1, active: "p1", to: "movement" }).state;
  let u1 = s.units[0];
  assert.equal(s.turn.phase, "movement");
  assert.equal(s.turn.visit.from.phase, "charge");
  assert.ok(Math.abs(u1.visitSpent - 5.8) < 0.01);
  assert.equal(u1.y, y);
  u1.y += 0.2;
  s = E.apply(s, { type: "phase", to: "next" }).state;
  u1 = s.units[0];
  assert.equal(s.turn.phase, "charge");
  assert.equal(s.turn.visit, undefined);
  assert.equal(s.score.p1.cp, cp);
  assert.equal(u1.visitSpent, undefined);
  const moves = s.log.filter((e) => e.kind === "move" && e.unit === 1);
  const fix = moves.find((e) => e.correction);
  assert.ok(fix && Math.abs(fix.distance - 0.2) < 0.01);
  assert.match(E.entryText(fix), /adjusted 0\.2″ \(correction\)/);
  assert.ok(Math.abs(moves.find((e) => !e.correction).distance - 5.8) < 0.01);
  // The nudge corrected where the unit was: the charge phase doesn't count it as a new move.
  assert.equal(moves.filter((e) => e.phase === "charge").length, 0);
  assert.equal(E.measureOrigin(u1), 0);
});

test("visit: going back twice keeps where it came from; a finished game reopens", () => {
  let s = visitGame();
  s.turn.phase = "end"; s.turn.over = true;
  const before = structuredClone(s.units[0].origin);
  s = E.apply(s, { type: "phase", visit: true, round: 1, active: "p1", to: "shooting" }).state;
  s = E.apply(s, { type: "phase", visit: true, round: 1, active: "p1", to: "movement" }).state;
  assert.equal(s.turn.visit.from.phase, "end");
  assert.equal(s.turn.over, undefined);
  s = E.apply(s, { type: "phase", return: true }).state;
  assert.equal(s.turn.phase, "end");
  assert.deepEqual(s.units[0].origin, before);
});

test("visit: return without a visit changes nothing", () => {
  const s = visitGame();
  const after = E.apply(s, { type: "phase", return: true }).state;
  const strip = (x) => { const { log, logSeq, journal, ...rest } = structuredClone(x); return rest; };
  assert.deepEqual(strip(after), strip(s));
});

test("readme names a correction visit", () => {
  let s = visitGame();
  s = E.apply(s, { type: "phase", to: "next" }).state;
  s = E.apply(s, { type: "phase", visit: true, round: 1, active: "p1", to: "movement" }).state;
  assert.match(E.buildReadme({ state: s, side: "p2" }).join("\n"), /Correction visit: .*Movement/);
  s = E.apply(s, { type: "phase", return: true }).state;
  assert.doesNotMatch(E.buildReadme({ state: s, side: "p2" }).join("\n"), /Correction visit/);
});

test("visit: the engine's allowance shares the phase's move, and Move… during a visit starts fresh", () => {
  let s = visitGame();
  s.units[0].y += 5.8;
  s = E.apply(s, { type: "phase", to: "next" }).state;
  s = E.apply(s, { type: "phase", visit: true, round: 1, active: "p1", to: "movement" }).state;
  assert.ok(Math.abs(E.allowance(s.units[0]) - 0.2) < 0.01);
  s = E.apply(s, { type: "move_start", unit: 1, mode: "reactive", allowance: 3 }).state;
  assert.equal(s.units[0].visitSpent, undefined);
  assert.equal(E.allowance(s.units[0]), 3);
});

const playedGame = () => {
  const s = game([inf(1, "p1", 10, 10, 3, { wounds: 2 }), inf(2, "p2", 30, 40, 2, { wounds: 2 }), inf(3, "p2", 5, 5, 1, { locationState: "destroyed", destroyedFrom: "deployed", models: [], casualties: [{ x: 0, y: 0, wounds: 0 }] })]);
  s.setup = { names: { p1: "Mike" }, attacker: "p1", deploying: false, deployed: true, firstSide: "p2", players: { p1: { role: "attacker", detachment: "D1" }, p2: { role: "defender" } } };
  s.turn = { round: 3, active: "p1", first: "p2", phase: "shooting", started: true };
  const u1 = s.units[0];
  u1.models[0].wounds = 1; u1.casualties = [{ x: 2.8, y: 0, wounds: 0 }]; u1.models.pop();
  E.addEffect(s, u1, { label: "Advanced", expires: "end_of_turn" });
  s.score.p1.cp = 4; s.score.p2.primary = 9;
  s.journal = [{ action: { type: "move" } }];
  return s;
};

test("newGameState: same table and armies, nothing deployed, turns and score reset", () => {
  const s = E.newGameState(playedGame(), { keep: "armies" });
  assert.deepEqual(s.turn, { round: 1, active: "p1", first: "p1", phase: "command", started: false });
  assert.deepEqual(s.log, []); assert.deepEqual(s.journal, []);
  assert.equal(s.score.p1.cp, 0); assert.equal(E.vpTotal(s.score.p2), 0);
  assert.deepEqual(s.setup, { muster: {}, names: { p1: "Mike" }, players: { p1: { detachment: "D1" }, p2: {} } });
  const [u1, u2, u3] = s.units;
  assert.equal(u1.models.length, 3); assert.ok(u1.models.every((m) => m.wounds === 2)); assert.deepEqual(u1.casualties, []); assert.deepEqual(u1.effects, []);
  assert.ok(s.units.every((u) => u.locationState === "undeployed"));
  assert.equal(u3.models.length, 1);
  assert.equal(E.deploymentStatus(s).pending, false, "Muster comes before deployment");
  s.setup.muster.done = true;
  assert.equal(E.deploymentStatus(s).pending, true);
});

test("newGameState: keeping the deployment keeps positions and roles, ready to roll for the first turn", () => {
  const s = E.newGameState(playedGame(), { keep: "deployment" });
  const [u1, u2, u3] = s.units;
  assert.deepEqual([u1.x, u1.y, u1.locationState, u2.locationState, u3.locationState], [10, 10, "deployed", "deployed", "deployed"]);
  assert.equal(u1.models.length, 3);
  assert.equal(s.turn.started, false);
  assert.equal(s.setup.attacker, "p1"); assert.equal(s.setup.players.p1.role, "attacker");
  const dep = E.deploymentStatus(s);
  assert.equal(dep.active, true); assert.equal(dep.done, true); assert.equal(dep.firstTurn, null);
});

test("the log keeps every entry: no cap", () => {
  const s = game([]); for (let i = 0; i < 450; i++) E.logEntry(s, { kind: "dice", dice: [3] });
  assert.equal(s.log.length, 450);
});
test("a correction line names its move type and route", () => {
  assert.equal(E.entryText({ kind: "move", name: "X", correction: true, moveKind: "advance", routed: true, distance: 3.2 }), "X adjusted 3.2″ (advance, route, correction)");
  assert.equal(E.entryText({ kind: "move", name: "X", correction: true, moveKind: "fall_back", distance: 1 }), "X adjusted 1″ (fall back, correction)");
  assert.equal(E.entryText({ kind: "move", name: "X", correction: true, moveKind: "move", distance: 0.2 }), "X adjusted 0.2″ (correction)");
});

test("a saved army keeps the list's text unchanged, and picking it gives the same roster as importing the original", async () => {
  const { readFileSync } = await import("node:fs");
  const raw = readFileSync(new URL("./fixtures/marauders-app.txt", import.meta.url), "utf8");
  const parsed = E.parseArmyList(raw);
  const army = E.savedArmy(parsed);
  assert.deepEqual(army, { name: "Meta Marauders", raw, faction: "Marauders", points: 2000 });
  assert.equal(E.savedArmy(E.parseArmyList("nothing here")).name, "Army list", "a list without a title still gets a name");
  const sheets = parsed.units.map((u) => ({ faction: "marauders", slug: u.name.replace(/ /g, "-"), name: u.name, base: "32mm", profiles: [{ M: '6"', W: "1" }], ranged: [], melee: [] }));
  E.useDatasheets(sheets);
  try {
    const fresh = () => E.upgradeState({ version: E.STATE_VERSION, board: { width: 44, height: 60 }, units: [] });
    const viaPaste = E.apply(fresh(), E.rosterAction("p1", parsed, E.rosterPlan(fresh(), "p1", parsed, sheets), true)).state;
    const reparsed = E.parseArmyList(army.raw);
    const viaSaved = E.apply(fresh(), E.rosterAction("p1", reparsed, E.rosterPlan(fresh(), "p1", reparsed, sheets), true)).state;
    const strip = (s) => ({ ...s.rosters.p1, importedAt: 0 });
    assert.deepEqual(strip(viaSaved), strip(viaPaste));
    assert.deepEqual(viaSaved.units, viaPaste.units);
    assert.equal(viaSaved.units.length, parsed.units.length);
  } finally { E.useDatasheets([]); }
});

test("an army list whose unit gets two same-named rules that read differently is flagged at import; the same rule twice is not", () => {
  const sheet = (slug, abilities) => ({ slug, name: slug, faction: "grunts", abilities });
  const boss = sheet("Boss", [{ name: "Big Shout", summary: "Re-roll charge rolls." }, { name: "Tough", summary: "Shrug 5+." }]);
  const mob = sheet("Mob", [{ name: "Big Shout", summary: "Re-roll advance rolls." }, { name: "Tough", summary: "shrug  5+." }]);
  const loner = sheet("Loner", [{ name: "Big Shout", summary: "Something else again." }]);
  const plan = [
    { roster: { name: "Boss", group: 1 }, sheet: boss },
    { roster: { name: "Mob", group: 1 }, sheet: mob },
    { roster: { name: "Loner", group: null }, sheet: loner },
    { roster: { name: "Missing", group: 1 }, sheet: null },
  ];
  const w = E.rosterRuleWarnings(plan, { rules: {}, abilities: {} }, {});
  assert.equal(w.length, 1, JSON.stringify(w));
  assert.match(w[0], /Boss \+ Mob/);
  assert.match(w[0], /Big Shout/);
  assert.match(w[0], /only one applies/);
  // "Leader" only says who leads whom (it differs between a leader and its bodyguard by nature), and two identical
  // attached units give one warning, not two.
  const ld = (slug, summary) => sheet(slug, [{ name: "Leader", kind: "leader", summary }, { name: "Big Shout", summary: slug === "Boss" ? "A." : "B." }]);
  const twice = E.rosterRuleWarnings([1, 1, 2, 2].map((g, i) => ({ roster: { name: i % 2 ? "Mob" : "Boss", group: g }, sheet: ld(i % 2 ? "Mob" : "Boss", i % 2 ? "Can be led by a Boss." : "Can lead a Mob.") })), { rules: {}, abilities: {} }, {});
  assert.deepEqual(twice.length, 1, JSON.stringify(twice));
  assert.doesNotMatch(twice[0], /Leader/);
  // A rule from the army or detachment with the same name as a unit's ability, but other words, is flagged too.
  const lib = { rules: { factions: { grunts: { army: [{ name: "Tough", summary: "Halve damage." }] } } }, abilities: {} };
  assert.ok(E.rosterRuleWarnings([{ roster: { name: "Loner2", group: null }, sheet: sheet("Loner2", [{ name: "Tough", summary: "Shrug 5+." }]) }], lib, {}).some((x) => /Tough/.test(x) && /Army/.test(x)));
});

test("a coherency warning names the model and its own unit plainly, with how far it is, and the attached unit as a whole", () => {
  const body = inf(40, "p1", 10, 10, 3), lead = inf(41, "p1", 10, 10, 1, { attachedTo: 40, name: "Leader 2" });
  body.name = "Crew 2";
  body.models.forEach((m, i) => { m.x = i * 1.5; m.y = 0; });
  body.models[0].x = -4; // the first model stands off on its own
  lead.models[0].x = 4.5; lead.models[0].y = 0;
  const s = game([body, lead]);
  const c = E.coherency(s, lead);
  assert.match(c.issues[0], /^More than 2″ from the rest of the unit: Crew 2 model #1 \(nearest \d+\.\d\d″\)$/, c.issues[0]);
  const all = E.coherencyAll(s, "p1");
  assert.equal(all.length, 1);
  assert.equal(all[0].unit, "Crew 2 + Leader 2", "the attached unit as a whole, bodyguard first, whichever member is checked");
});
