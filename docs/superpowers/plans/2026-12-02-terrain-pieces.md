# Terrain pieces Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Terrain pieces and areas are defined once and placed on maps; pieces block sight, obscure targets and limit moves, with marked floors and low sections.

**Architecture:** A catalogue table holds the ten pieces (outline, dense or light, floor and low parts) and the five area shapes. A placements table holds each map's pieces and areas (position, turn, mirror for areas, group). A pure engine function places the catalogue into the same feature rows the engine reads today, plus `floor` and `low` rows, so sight, cover, movement, drawing and the AI all keep one input. The catalogue's data is content, so it lives in the private content repository and reaches the database by a generated SQL file.

**Tech Stack:** Plain JS engine (browser and Deno), Supabase Postgres (no PostGIS), Python with shapely for the one-off catalogue build.

**Spec:** `docs/superpowers/specs/2026-12-02-terrain-pieces-design.md`

## Global Constraints
- Units are inches; board coordinates from the top-left; angles in degrees, clockwise as the board draws them.
- Pieces are turned, never mirrored. Areas may be mirrored (they are double-sided).
- Crossing dense walls: INFANTRY, BEASTS (and BEAST), SWARM, MOBILE. Light pieces and floors and low sections: any model.
- No model ends a move on a piece except on a floor. Move problems are warnings, never refusals.
- Dense walls block sight. Floors, low sections and light pieces only obscure.
- Cover against an attacking model: obscured (no single point on the attacker sees the whole target model through lines touching no piece) or touching a terrain area with INFANTRY or SWARM.
- An area still blocks sight only when every line passes in and out of it; a partial pass gives nothing.
- No content names in the public repository (`test/names.test.js`). Piece ids are neutral (`piece-1` .. `piece-10`, `area-long_strip` ..).
- New engine exports go in `test/fixtures/engine-exports.json`.

## Review Focus
- A map whose placements are missing (not converted, or a new map): the engine must fall back to the traced rows exactly as today.
- A piece placement with a poor fit: listed, not used; the traced outline stays for that piece.
- A floor marking that strays outside its piece: only the overlap counts (checked in the catalogue build).
- A model partly on a floor and partly on a wall: it ends on the wall (warning).
- Performance: cover now samples lines per model pair; a 20-model unit against a 20-model unit must stay interactive (under ~200 ms in the browser).

---

### Task 1: Catalogue build (private content repository)

**Files:**
- Create: `~/personal/gdb-data/tools/terrain-catalogue.py`
- Create: `~/personal/gdb-data/content/terrain-catalogue.json`
- Create: `~/personal/gdb-data/content/terrain-catalogue.sql`

**Interfaces:**
- Produces: `terrain-catalogue.json` = `{pieces: [{id, feature_type: "dense"|"light", outline: [[x,y],..], floor: [ring,..], low: [ring,..]}], areas: [{id, outline}]}`. Piece outlines are in piece-local inches with the origin at the outline's area centroid and the orientation as on map gw-2026-12 placed at angle 0. Area outlines are in each template's own coordinates (what `template_transform` maps into).

- [ ] Step 1: Read the sheet geometry (`~/personal/terrain-sheets/state-gw-2026-12.json`, piece list and sheet transform as in `feature_sheet.py`) and the marks (ArtifactData list of `marks` on the markup artifact, saved as JSON).
- [ ] Step 2: For each piece, convert sheet px back to template-local inches (inverse of the sheet transform), then to board inches on gw-2026-12 (inverse `template_transform` of its footprint), then to piece-local (subtract the centroid). Assign each area mark to the piece whose sheet box it overlaps most. Within a piece, a later mark replaces earlier ones where they overlap (piece 8). Red marks are floors, blue are low; pieces 2 and 10 are wholly low. Each part = mark ∩ piece outline.
- [ ] Step 3: Areas: for each of the 5 templates take one physical footprint from gw-2026-12 and map its ring into template coordinates with its `template_transform`.
- [ ] Step 4: Write the JSON and a SQL file of upserts into `terrain_catalogue` (Task 2's table). Print, per piece: outline area, floor area, low area, as a check (floors only on 6, 7, 8, 9; low on 2, 8, 10 and wherever blue was drawn).
- [ ] Step 5: Render a check sheet (PNG) of every piece with its parts shaded, and send it to Mike.
- [ ] Step 6: Commit in gdb-data.

### Task 2: Tables

**Files:**
- Create: `supabase/migrations/20261203_terrain_catalogue.sql`

- [ ] Step 1: `terrain_catalogue(id text primary key, kind text check (kind in ('piece','area')), feature_type text, outline jsonb not null, parts jsonb not null default '{}'::jsonb)`.
- [ ] Step 2: `battlefield_map_placements(map_id text references battlefield_maps(id), placement_id text, catalogue_id text references terrain_catalogue(id), x float8, y float8, angle float8, mirrored boolean default false, group_id text, source_feature_id text, fit_error float8, primary key (map_id, placement_id))`.
- [ ] Step 3: RLS on both: select for `authenticated` (as `battlefield_map_features_read`); no write policies.
- [ ] Step 4: Apply with the Supabase connector; load `terrain-catalogue.sql`.

### Task 3: Place the catalogue (engine)

**Files:**
- Modify: `js/engine/geometry.js` (or a new `js/engine/terrain.js` exported through `js/engine.js`)
- Test: `test/terrain.test.js`

**Interfaces:**
- Produces: `placeTerrain(catalogue, placements, traced) -> features` where `catalogue` is rows of Task 2, `placements` the map's placements, `traced` the map's existing feature rows. Returns the traced rows with every `terrain_area`, `dense` and `light` row whose `feature_id` is some placement's `source_feature_id` replaced by the placed shape, plus one `floor`/`low` row per part with `parent_feature_id` = the placed piece's id. Placed area rows keep `physical_component: true` and their logical group rows are rebuilt as the union (MultiPolygon) of the group's placed areas. With no placements it returns `traced` unchanged.
- Produces: `placeShape(ring, {x, y, angle, mirrored}) -> ring` (mirror across the local y axis before turning).

- [ ] Step 1: Tests: a square piece placed at (10,10) angle 90 has its corners where expected; a mirrored area flips; an empty placement list returns the input array unchanged (`===`); a piece with a floor yields a `floor` row inside the placed outline; a logical group of two placed areas is a MultiPolygon of both.
- [ ] Step 2: Implement; run `npm test`; commit.

### Task 4: Fit the existing maps (one-off, in the database)

**Files:**
- Create: `supabase/scripts/fit_placements.sql` (code only; no content values)

- [ ] Step 1: Areas: each physical `terrain_area` row with a `template_transform` gives a placement directly: invert the affine (rotation, translation, `det < 0` → mirrored), `catalogue_id = 'area-' || terrain_template_id`, `group_id = parent_feature_id`, `fit_error = 0`.
- [ ] Step 2: Pieces: for each traced `dense`/`light` row, and each catalogue piece of the same `feature_type`: translation = traced centroid; angle candidates = the difference of principal-axis angles (second moments of the vertices) plus 0, 90, 180 and 270; error = mean distance from the placed catalogue vertices to the nearest traced vertex and back. Keep the best (piece, angle); `fit_error` = that error.
- [ ] Step 3: Write placements with `fit_error <= 0.5`; return the rest as the misfit list (map, feature id, best piece, error) for Mike.
- [ ] Step 4: Run it for gw-2026-12 first and check every piece fits under 0.2; then all maps.

### Task 5: Load placements in the app and the AI server

**Files:**
- Modify: `index.html` (`fetchCatalogMap`), `supabase/functions/battlefield-mcp/server.ts` (`getMap`)
- Test: `test/mcp.harness.test.js`

- [ ] Step 1: Harness test: a stubbed map with traced rows plus a placement and catalogue rows → `get_map`/visibility see the placed shape.
- [ ] Step 2: Both loaders also fetch `terrain_catalogue` (once, cached) and `battlefield_map_placements?map_id=eq.<id>`, then `features = E.placeTerrain(catalogue, placements, traced)`. A failed fetch of either falls back to `traced`.
- [ ] Step 3: Board drawing adds styles for `floor` (lighter than its piece) and `low` (hatched or a third shade).
- [ ] Step 4: `npm test`; commit.

### Task 6: Sight and cover

**Files:**
- Modify: `js/engine/geometry.js` (`terrainContext`, `sightBlocked`, `visibleIntervals`, `modelSight`, `unitVisibility`)
- Test: `test/engine.test.js`

**Interfaces:**
- Produces: `terrainContext` also returns `pieces: [{poly, type, open: [floor and low rings]}]`.
- Produces: `modelObscured(ctx, a, b) -> boolean`: true when no sample point of `a` sees every sample point of `b` along lines touching no piece (wall, floor, low or light).
- Produces: `sightBlocked` returns `"dense"` for a line crossing a dense piece's wall (a stretch inside the piece and outside all its open parts).

- [ ] Step 1: Tests: a line through a dense wall is blocked; through its floor only is not; a light piece doesn't block; a target seen clear from one attacker point but obscured from another is not in cover; a target partly behind a light piece from every attacker point is in cover; the area rule is unchanged (existing tests stay green).
- [ ] Step 2: Implement. `unitVisibility`'s per-model `cover` = `modelInCover && eligible` (as now) or `modelObscured`. Keep sample counts small (outline step 0.6″).
- [ ] Step 3: `npm test`; commit.

### Task 7: Movement

**Files:**
- Modify: `js/engine/geometry.js` (`terrainMoveIssues`), `js/engine/state.js` (new `CROSS_DENSE`)
- Test: `test/engine.test.js`

- [ ] Step 1: Tests: a vehicle whose path crosses a dense wall gets "Path crosses a dense terrain piece"; across a floor or low section it doesn't; infantry doesn't; any model ending on a wall or light piece gets "Model would end on a terrain piece"; on a floor it doesn't.
- [ ] Step 2: Implement with `CROSS_DENSE = ["INFANTRY", "BEAST", "BEASTS", "SWARM", "MOBILE"]`; hand-placed obstacles keep `CROSS_SOLID`.
- [ ] Step 3: `npm test`; commit.

### Task 8: Release

- [ ] Step 1: MCP.md: describe pieces, floors, low sections, the cover rule and the move warnings.
- [ ] Step 2: Browser check on a copy (recipe in `.superpowers/sdd/2026-12-01-attack-card-tabs/browser-check.md`): load a converted map, see floors drawn, check a sight line and a move warning.
- [ ] Step 3: Merge to main, push main and release, pin and deploy the MCP server.
