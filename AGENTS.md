# Grim Dark Battles (GDB)

A 44 x 60-inch tabletop emulator for an 11th-edition sci-fi wargame ruleset, with two armies
facing each other. It is a static web app on Netlify, saves games to Supabase, and has an MCP
server so an AI can play as the opponent. It emulates the table; it does not enforce the
rules. Coordinates are inches from the board's top-left corner, and angles are in degrees.
Players are `p1` and `p2`; each is named after its imported army list.

This is a personal project. Commit and push straight to `main`: there is no `next`
branch and no pull requests. Bugs and features are tracked in GitHub issues
(`faisyrs/arbyter`), labelled `bug`, `enhancement`, `playtest`, `mcp`, `ui` and `data`.

## Layout

- `index.html` is the original table: canvas, drag and drop, measuring and cloud saves,
  written as one dense inline script. Its top-level globals (`units`, `selected`,
  `render`, `snap`, `unit`, `cloud*`, ...) are shared state.
- `js/hud.js` is the phase-aware HUD, loaded as a module after the inline script. It
  reads and writes those globals and calls the engine.
- `js/ruleset.js` holds the ruleset's numbers, the neutral effect ids and default mechanic names. Display names for
  keywords, mechanics and factions come from the content's `vocabulary` (see MCP.md); the code names none of them, and
  `test/names.test.js` checks the repo against the private banned-name list in `../gdb-data`.
- `js/engine.js` is the public entry of the shared rules-light engine; its code lives in
  `js/engine/`, one module per concern, all pure functions with no DOM and no network.
  The browser and the MCP server (bundled for Deno) both import it, so it must run
  unchanged in both. Put game logic here, not in the UI. Add a public function by
  exporting it from its module and naming it in `js/engine.js` (and in
  `test/fixtures/engine-exports.json`).
  - `vocabulary.js`: the content's names (keywords, labels, factions, aliases, phrases).
  - `state.js`: state version, players, the log entry, effects, models and rosters in a game, deployment.
  - `turns.js`: finishing deployment into the first command phase, advancing and setting the phase, the command phase's
    CP offers, and correction visits to an earlier phase.
  - `geometry.js`: footprints, distances, sight lines, terrain under a model.
  - `board.js`: deployment zones, placement checks, objectives, coherency.
  - `firing.js`: who can shoot and fight a target, and the weapons each model brings.
  - `datasheets.js`: datasheet look-ups and matching, army-list parsing.
  - `log.js`: the action log, entry text, the events feed, compact summaries.
  - `rules.js`: rule look-up and tags, stratagems, wounds and casualties, rules that change an attack.
  - `routes.js`: routed moves: the swept leg test, route tidying, cost, move type, terrain crossing, the move check
    and rule lifts.
  - `attack.js`: weapon keywords and the attack steps from dice.
  - `fix.js`: Fix Unit: rearranging a unit's models so the move can end where they stand, and placing models by number.
  - `scoring.js`: scoring and secondaries. `agent.js`: guidance for AI players.
  - `history.js`: saved history as keyframes and field-level changes, and the app's memory of a game's history.
  Engine files import each other in one direction only (`test/engine-layers.test.js`): from the bottom,
  `vocabulary`, `terrain`, `corrections` and `history`; `geometry`; `datasheets`; `state`; `attack`, `rules`, `allocation`
  and `steps`; `routes`; `log`, `firing`, `board`, `scoring` and `agent`; `fix`; `turns`; `actions`. A function that
  needs a higher file moves up, or takes what it needs as an argument.
  - `actions.js`: `apply`/`applyAll`, the action vocabulary and the journal. Change a game only through an action
    (`E.apply` in the engine, `act()` in the HUD); board gestures record theirs with `E.recordAction`.
- `supabase/functions/battlefield-mcp/server.ts` is the MCP tool server.
  `index.ts` is a thin entrypoint that imports the bundle from jsDelivr at a pinned commit.
- `supabase/functions/battlefield-oauth/index.ts` is the MCP gateway. It publishes
  protected-resource metadata and forwards calls with the caller's own Supabase token.
  Sign-in is Supabase Auth's OAuth 2.1 server, with the consent page `oauth-consent.html`.
- `dist/battlefield-mcp.js` is the bundled MCP server. It is committed, because the edge
  function loads it from the CDN.
- Game content (rules, abilities, the stratagem catalog, datasheets, missions) is not in this repo. It lives in a
  private repo, is deployed from a local copy straight to the database, and the app and MCP server read it from the
  `content_documents`, `stratagems`, `datasheets` and mission tables. Never add content files here; tests use the
  original made-up pack in `test/fixtures/content/`, and `test/no-content.test.js` guards the repo and the bundle.
- Saved history (`tabletop_events`) is changes from a keyframe: a game's first save (or a save sent without a
  change) holds a whole state, every other row only what that save changed, field by field. `js/engine/history.js`
  computes and applies changes and rebuilds any revision from its nearest keyframe; readers never take a state from a
  row directly. MCP.md describes the model.
- `supabase/migrations/` holds the schema changes. App tables are `tabletop_*`. Row-level
  security restricts every row to its owner, and all MCP writes run as the signed-in player.
- `netlify.toml` publishes the repo root as-is, with no build step. It also routes
  `/mcp` and the OAuth well-known paths to Supabase.
- `MCP.md` is the reference for the MCP tools, line of sight, the rules index, army-list
  parsing, stratagems and the game state model. Keep it accurate when behaviour changes.

## Commands

- `npm install` once, then `npm test` runs the tests. It syntax-checks `js/hud.js`,
  rebuilds the MCP bundle with esbuild, then runs `test/*.test.js` (engine unit tests,
  plus an MCP harness with a stubbed Deno runtime and PostgREST).
- `npm run build:mcp` bundles the server and the engine from `js/` into
  `dist/battlefield-mcp.js`. Commit the rebuilt bundle whenever the engine or
  `server.ts` changes.
- There is no dev server. To try the app, serve the repo root statically, for example
  with `python3 -m http.server`.

## Releasing the MCP server

1. Run `npm test`, then commit and push. The bundle must be on GitHub
   before it can be pinned.
2. Run `npm run pin:mcp`, which points `index.ts` at the current commit.
3. Deploy the `battlefield-mcp` edge function with only `index.ts`, keeping verify_jwt on.
   The bundle is fetched and frozen into the function at deploy time.
4. Commit the pin as `Pin MCP entrypoint to <sha> (deployed vNN)`.

The web app: Netlify publishes the `release` branch to production (https://grimdarkbattles.netlify.app) and every push
to `main` as a free branch deploy (https://main--grimdarkbattles.netlify.app), which is where changes are checked. A
production deploy costs credits from a small monthly allowance (20 a month on the free plan), so release the web app
in batches: `git push origin main:release` once `main` has been checked on its branch deploy. Commits that change
nothing the site serves (the AI server and its pin, migrations, the bundle, tests, docs) skip the deploy (`netlify.toml`). Content changes are deployed from the private
content repo, not from here.

## Conventions

- Commit subjects describe the change for the player, in a sentence. They end with
  `(closes #N)` or `(refs #N)` when an issue applies.
- Canonical terms are the engine's own, in plain English (shaken, nerve test, drop in, transport, leader). When the
  content's vocabulary gives a mechanic a different name, that name is an alias: every interface (app, log, MCP output)
  shows it in preference, and every input that takes the canonical term accepts it too (`E.label`, `E.effectName`,
  `E.tagDisplay`, `E.canonicalArrival`, `E.canonicalTag`, `E.hasEffect`).
- Rules data is paraphrased with every number kept, and cites a source URL. Do not
  paste verbatim rules text.
- Rule tags come from the rule's own text, through the engine's tagger. Add explicit tags
  in the data rather than special cases in code.
- New engine behaviour gets a test in `test/engine.test.js`. New MCP tool behaviour gets
  one in `test/mcp.harness.test.js`.
- Supabase project: `mvkqwisscspojgsgddgj`. Schema changes go in a new
  file under `supabase/migrations/`.
