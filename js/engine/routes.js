// Engine module: routes. Part of the shared engine (no DOM, no network); js/engine.js is the public entry.
import { EPS, isOnTable } from "./state.js";
import { bboxHit, canCrossDense, canCrossSolid, convexHull, modelDims, modelPolygon, outlinePoints, pieceList, polyDistance, wallRuns } from "./geometry.js";

/* A leg is one straight stretch of a model's route. It is legal when the model's base, shrunk by SWEEP_INSET inches and
   swept from one end to the other, meets nothing the model may not cross. Every check is a warning, never a block. */
export const SWEEP_INSET = 0.05;
export const SWEEP_TURN_STEP = 5; // degrees: a leg that turns is tested in steps of at most this

/** The model's footprint in its own frame (centred on the origin, unrotated), inset by SWEEP_INSET on every side: each
    axis shrinks by its own half-width, so a long hull's nose and tail are inset by the same 0.05 as its flanks. */
function localBase(u, m) {
  const { w, h } = modelDims(u, m), hw = w / 2, hh = h / 2;
  const kx = hw > SWEEP_INSET ? (hw - SWEEP_INSET) / hw : 0, ky = hh > SWEEP_INSET ? (hh - SWEEP_INSET) / hh : 0;
  return modelPolygon(u, { ...m, x: 0, y: 0, angle: 0 }, 0, 0, 0).map(([px, py]) => [px * kx, py * ky]);
}
/** Place points from the model's own frame at (x, y) with the unit heading `angle` (and the model's own facing). */
function place(pts, m, x, y, angle) {
  const a = (((Number(m.angle) || 0) + Number(angle)) * Math.PI) / 180, c = Math.cos(a), d = Math.sin(a);
  return pts.map(([px, py]) => [x + px * c - py * d, y + px * d + py * c]);
}
const boundsOf = (poly) => {
  let x0 = Infinity, y0 = Infinity, x1 = -Infinity, y1 = -Infinity;
  for (const [x, y] of poly) { x0 = Math.min(x0, x); y0 = Math.min(y0, y); x1 = Math.max(x1, x); y1 = Math.max(y1, y); }
  return { x0, y0, x1, y1 };
};
const near = (a, b) => !(a.x1 + EPS < b.x0 || b.x1 + EPS < a.x0 || a.y1 + EPS < b.y0 || b.y1 + EPS < a.y0);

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
  const out = [], steps = legSteps(a, b), local = localBase(u, m);
  const polys = steps.map(([x, y, ang]) => place(local, m, x, y, ang));
  const hulls = polys.slice(1).map((p, i) => convexHull([...polys[i], ...p])), hb = hulls.map(boundsOf);
  // Does any step's swept hull meet poly? Bounds first, so only the hulls near it pay for the exact test.
  const meets = (poly) => { const pb = boundsOf(poly); return hulls.some((h, i) => near(hb[i], pb) && polyDistance(h, poly) < EPS); };
  if (!lifted.has("pass_models"))
    for (const e of state.units || []) {
      if (e.side === u.side || !isOnTable(e)) continue;
      const bases = (e.models || []).filter((em) => !em.slain).map((em) => modelPolygon(e, em));
      if (bases.some(meets)) out.push({ check: "pass_models", model: mi, text: `leg {leg} passes through ${e.name}`, against: e.name });
    }
  if (!lifted.has("cross_dense") && !canCrossDense(u)) {
    const pcs = pieceList(ctx).filter((pc) => pc.type === "dense");
    // Outline points are made once in the model's own frame and placed at each end, so point k at one end is point k at the other.
    const pts = [[0, 0], ...outlinePoints(local, 0.25)], at = steps.map(([x, y, ang]) => place(pts, m, x, y, ang));
    const hit = pcs.length && steps.slice(1).some((_, i) => at[i].some((p, k) => pcs.some((pc) => bboxHit(pc.b, p, at[i + 1][k]) && wallRuns(pc, p, at[i + 1][k]).length)));
    if (hit) out.push({ check: "cross_dense", model: mi, text: "leg {leg} crosses a dense wall" });
  }
  if (!lifted.has("cross_solid") && !canCrossSolid(u) && (ctx.solid || []).some(meets))
    out.push({ check: "cross_solid", model: mi, text: "leg {leg} crosses solid terrain" });
  return out;
}

export const legLegal = (state, u, mi, a, b, ctx, lifted) => legIssues(state, u, mi, a, b, ctx, lifted).length === 0;
