# Grim Dark Battles

Interactive 44 × 60-inch tabletop with draggable units, formations, model movement, measurement, and Supabase cloud saves.

## Deployment

Netlify serves the repository root as a static site (publish directory `.`, no build command): the committed files are the app. `netlify.toml` also routes `/mcp` and the OAuth well-known paths to the Supabase edge functions. The MCP server has its own release step; see `MCP.md`.

## Supabase

Supabase project `mvkqwisscspojgsgddgj`. The app uses a publishable client key and email OTP authentication; RLS restricts access to owned games. Add the deployed Netlify URL to Supabase Authentication URL Configuration (Site URL and Redirect URLs).

## Playing

Single-screen, phase-aware table. The bar above the toolbar shows the turn (tap for log, phase and terrain tools), the actions for the current phase and **Next ▸**.
The score overlay (top left) opens VP/CP, secondaries and the scoring that applies right now. Tap a unit for its card: wounds per model, damage, casualties,
destroy/restore, effects and the datasheet. Objectives show who controls them (OC totals); Rings shows weapon ranges; Targets lists enemies with distance,
visibility and weapons in range.

## Development

- `js/engine.js` — shared rules-light engine (browser + MCP)
- `js/hud.js` — phase-aware UI layered on the original table in `index.html`
- `supabase/functions/*` — MCP server and its gateway; sign-in is Supabase Auth OAuth 2.1 with the consent page `oauth-consent.html` (see `MCP.md`)
- `npm install`, then `npm test` — syntax check, MCP bundle build, unit and MCP harness tests

## Bugs and feature requests

Tracked in GitHub issues: https://github.com/faisyrs/arbyter/issues (labels: `bug`, `enhancement`, `playtest`, `mcp`, `ui`, `data`).
