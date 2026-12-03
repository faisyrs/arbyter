// Engine module: routes. Part of the shared engine (no DOM, no network); js/engine.js is the public entry.
import { EPS, isOnTable } from "./state.js";
import { bboxHit, canCrossDense, canCrossSolid, convexHull, modelDims, modelPolygon, outlinePoints, pieceList, polyDistance, wallRuns } from "./geometry.js";

/* A leg is one straight stretch of a model's route. It is legal when the model's base, shrunk by SWEEP_INSET inches and
   swept from one end to the other, meets nothing the model may not cross. Every check is a warning, never a block. */
export const SWEEP_INSET = 0.05;
export const SWEEP_TURN_STEP = 5; // degrees: a leg that turns is tested in steps of at most this

/** The model's footprint with its centre at (x, y), shrunk about that centre so its smallest half-width drops by SWEEP_INSET. */
function shrunkBase(u, m, x, y, angle) {
  const { w, h } = modelDims(u, m), half = Math.min(w, h) / 2;
  const k = half > SWEEP_INSET ? (half - SWEEP_INSET) / half : 0;
  return modelPolygon(u, { ...m, x: 0, y: 0 }, x, y, angle).map(([px, py]) => [x + (px - x) * k, y + (py - y) * k]);
}

/** The steps of a leg: [x, y, angle] points from a to b, the angle going the shorter way round, at most SWEEP_TURN_STEP apart. */
function legSteps(a, b) {
  const turn = ((((b[2] ?? 0) - (a[2] ?? 0)) % 360) + 540) % 360 - 180;
  const n = Math.max(1, Math.ceil(Math.abs(turn) / SWEEP_TURN_STEP - 1e-9));
  return Array.from({ length: n + 1 }, (_, i) => [a[0] + ((b[0] - a[0]) * i) / n, a[1] + ((b[1] - a[1]) * i) / n, (a[2] ?? 0) + (turn * i) / n]);
}

/** Why model `mi` of unit u may not travel from a to b ([x, y, angle] of the model's centre): which of pass_models,
    cross_dense and cross_solid the leg breaks. `lifted` is a Set of checks that do not apply. */
export function legIssues(state, u, mi, a, b, ctx, lifted = new Set()) {
  const m = u.models?.[mi];
  if (!m) return [];
  const out = [], steps = legSteps(a, b), polys = steps.map(([x, y, ang]) => shrunkBase(u, m, x, y, ang));
  const hulls = polys.slice(1).map((p, i) => convexHull([...polys[i], ...p]));
  if (!lifted.has("pass_models"))
    for (const e of state.units || []) {
      if (e.side === u.side || !isOnTable(e)) continue;
      const bases = (e.models || []).filter((em) => !em.slain).map((em) => modelPolygon(e, em));
      if (hulls.some((h) => bases.some((bp) => polyDistance(h, bp) < EPS))) out.push({ check: "pass_models", model: mi, text: `leg {leg} passes through ${e.name}`, against: e.name });
    }
  if (!lifted.has("cross_dense") && !canCrossDense(u)) {
    const pcs = pieceList(ctx).filter((pc) => pc.type === "dense");
    const hit = pcs.length && polys.slice(1).some((p, i) => {
      const from = [[steps[i][0], steps[i][1]], ...outlinePoints(polys[i], 0.25)], to = [[steps[i + 1][0], steps[i + 1][1]], ...outlinePoints(p, 0.25)];
      return from.some((s, k) => pcs.some((pc) => bboxHit(pc.b, s, to[k]) && wallRuns(pc, s, to[k]).length));
    });
    if (hit) out.push({ check: "cross_dense", model: mi, text: "leg {leg} crosses a dense wall" });
  }
  if (!lifted.has("cross_solid") && !canCrossSolid(u) && hulls.some((h) => (ctx.solid || []).some((s) => polyDistance(h, s) < EPS)))
    out.push({ check: "cross_solid", model: mi, text: "leg {leg} crosses solid terrain" });
  return out;
}

export const legLegal = (state, u, mi, a, b, ctx, lifted) => legIssues(state, u, mi, a, b, ctx, lifted).length === 0;
