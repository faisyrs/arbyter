# Unit Warnings and Unit IDs Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** A Unit warnings layer that rings the models the engine's warnings name, for both armies, turning itself on while there are warnings; and a Unit IDs layer naming every model `<unit id>#<model number>`.

**Architecture:** One engine function gathers the table's current warnings (coherency, this phase's move problems, deployment problems) as rows naming the unit and model numbers. The app draws them on a layer whose visibility follows whether any exist, restoring the player's setting afterwards. The AI's brief carries the same rows.

**Tech Stack:** ES module engine shared with the Deno MCP server; `node --test`; canvas drawing in `js/hud.js`.

**Spec:** `docs/superpowers/specs/2026-12-04-unit-warnings-design.md`

## Global Constraints

- Engine purity; no content names in tracked files; commit subjects describe the change for the player; `npm test` green before each commit; rebuilt `dist/battlefield-mcp.js` committed with engine/server changes.
- Model numbers are `m.mid` (as `modelLabel` and `get_unit` use), never list positions.
- Nothing blocks play: warnings only show.

## Review Focus

- A warning that clears (model moved back into coherency) removes its ring and, if it was the last, turns the layer back to the player's setting. *Task 2.*
- The player switching the layer off while warnings exist keeps it off until they clear (no flicker back on at the next change). *Task 2.*
- After a casualty, the warning still rings the right model (by `mid`). *Task 1.*
- Both armies' coherency is reported, not only the active side's. *Task 1.*
- An attached unit's warnings name the whole unit once, not once per member. *Task 1.*

---

### Task 1: Engine — the table's warnings by unit and model

**Files:** `js/engine/board.js` (coherency labels by `mid`, and structured stray models), new function (in `js/engine/board.js` or `routes.js`), `js/engine.js`, exports fixture. Test: `test/unit-warnings.test.js` (new).

**Interfaces — produces:**
- `coherency(state, u)` additionally returns `stray: [{ unit, mid, nearest }]` (unit id, model `mid`, inches to its nearest fellow model), and its text names models `"<unit name> model #<mid>"`.
- `unitWarnings(state, { ctx, rulesOf, zoneOf }) -> [{ unit, units, side, mids: {<unitId>: [mid,…]}, kind: "coherency"|"move"|"deployment", severity: "problem"|"caution", text }]`, one row per attached unit and kind, `units` = the attached unit's member ids (bodyguard first), `unit` = its display name (`"Mek Gunz 2 + Big Mek in Mega Armour 2"`). Sources:
  - coherency: `coherencyAll(state)` for both sides → severity "problem", mids from `stray`;
  - move: for each unit on the table with a move this phase (its `routes`/`moveCost` set this phase — read `moveCheck` and the route fields in `js/engine/routes.js`), `moveCheck(state, u, ctx, { rules: rulesOf(u) })` issues → severity "problem" for blocking-type checks (terrain crossing, walls, enemy in the way, off_board, allowance, end_engaged), the model from the issue's `model` index mapped to that model's `mid`; skip when `ctx` is absent;
  - deployment: while `deploymentStatus(state).active`, `deploymentIssues(state, u, zoneOf(u), { coherent: false })` for placed units, plus `deploymentStatus(state).emptyTransports` (severity "caution").
- Text for move/deployment rows reuses the engine's issue text.

- [ ] Step 1: failing tests (invented names): coherency of both sides reported with mids; after removing model #1, a stray model #3 is still named `#3`; an attached unit gives one row naming both members; a unit moved over its allowance gives a move row; a placed unit outside its zone during deployment gives a deployment row; no rows on a clean table.
- [ ] Step 2–4: run (FAIL), implement, `npm test` (adjust tests expecting "model #<position>").
- [ ] Step 5: commit "The engine lists every unit's current warnings — coherency for both armies, this phase's move problems, deployment problems — naming each model by its number".

### Task 2: App — Unit warnings layer (auto) and Unit IDs layer

**Files:** `js/hud.js` (LAYERS, drawing after units like `drawTerrainIds`, auto-toggle), `index.html` only if a draw hook is needed. Test: a pure helper for the auto-toggle state machine in a small `js/ui/` module with unit tests.

- [ ] Step 1: Layers `["warnings", "Unit warnings", false]` and `["unitIds", "Unit IDs (unit#model)", false]`.
- [ ] Step 2: Auto-toggle, as a pure reducer `autoLayer(prev, { hasWarnings, userToggled })` in `js/ui/autoLayer.js` with tests: warnings appear → on, remembering the prior setting; a user toggle while auto-on is kept until warnings clear; warnings clear → the remembered setting. The setting persists like other layers; the remembered value persists with it.
- [ ] Step 3: Draw: for each warning row, a ring around each named model (red problem, amber caution, by `mid` → model position) and one short note per unit near its first model (the row texts, trimmed, stacked); drawn over the units. Recompute warnings when the table changes (reuse the HUD's existing change/render hooks; memoise by a state key so drag frames stay cheap — only coherency for dragged units during a drag).
- [ ] Step 4: Unit IDs: label every on-table model `<unit id>#<mid>` small, over the units.
- [ ] Step 5: `npm test`; commit "A Unit warnings layer rings the models with a problem and notes what it is, switching itself on while there are warnings; a Unit IDs layer names every model unit#model".

### Task 3: AI server — warnings in the brief

**Files:** `supabase/functions/battlefield-mcp/server.ts` (`get_turn_brief`), `MCP.md`. Test: `test/mcp.harness.test.js`.

- [ ] Step 1: failing harness test: a game with a unit out of coherency → brief `warnings` has its row with `units` and `mids`.
- [ ] Step 2–4: implement (ctx and rules as the server already builds them; deployment zones from the map), MCP.md, `npm test`.
- [ ] Step 5: commit "The AI's brief lists every unit's current warnings with the models concerned"; controller releases the MCP.
