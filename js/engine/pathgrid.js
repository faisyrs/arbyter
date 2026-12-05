// Engine module: pathgrid. Part of the shared engine (no DOM, no network); js/engine.js is the public entry.
import { allowance, isOnTable } from "./state.js";
import { EPS, convexHull, modelCenter, modelDims, modelPolygon, pieceList, polyDistance } from "./geometry.js";
import { canCrossDense, canCrossSolid, legLegal, legSteps, localBase, place, routesOf, tidyPath } from "./routes.js";

/* The route finder. A model's poses lie on a grid: its centre on PATH_STEP squares, its heading one of PATH_FACINGS
   facings (a round base needs only one). A pose is open when its base meets nothing the model may not cross. A search
   from the model's pose finds the cheapest way to every pose within reach: a step to one of the 8 neighbouring squares
   costs its length, and a turn of one facing in place costs nothing, since only the centre counts as moving. The route
   to a pose is then straightened by tidyPath into legs the engine's own sweep check passes.

   Obstacles are painted on a raster of half-step cells twice: every cell they touch, and every cell wholly inside them.
   Each step and turn has a stamp per facing: the cells its swept base touches, and the cells wholly inside the sweep.
   A step whose touched cells meet no touched obstacle cell is clear; one whose inner cells meet an inner obstacle cell is
   blocked; anything between is settled by legLegal, which always has the final say. */
export const PATH_STEP = 0.5;
export const PATH_FACINGS = 24;
const CELL = PATH_STEP / 2;
/** The most an 8-neighbour grid route can be longer than the straight line it follows (at 22.5 degrees off an axis). */
const TINY = 1e-9;
const GRID_SLACK = Math.sqrt(4 - 2 * Math.SQRT2);
/** The most grid cost a pose within `allowance` can have: the grid's worst stretch, plus a step for snapping. */
const reachLimit = (allowance) => (Number.isFinite(allowance) ? allowance * GRID_SLACK + PATH_STEP : Infinity);
/** May a pose whose grid cost (costAt) is `cost` be reachable within `allowance`? A pruning test only: a pose that
    passes is reachable when its straightened route's centre length is within the allowance. */
export const withinReach = (cost, allowance) => cost <= reachLimit(allowance) + TINY;
const DIRS = [[1, 0], [-1, 0], [0, 1], [0, -1], [1, 1], [1, -1], [-1, 1], [-1, -1]];
const TURN_TIE = 1e-4; // of two routes of equal length, the one with fewer turns is found
const DEADLINE_EVERY = 1024; // poses taken from the queue between looks at the clock

const norm = (a) => ((a % 360) + 360) % 360;
const lengthOf = (r) => r.reduce((s, p, i) => (i ? s + Math.hypot(p[0] - r[i - 1][0], p[1] - r[i - 1][1]) : 0), 0);
const turnOf = (a, b) => Math.abs(((((a - b) % 360) + 540) % 360) - 180);

/* ---------- a priority queue of grid poses ---------- */

function queue() {
  let keys = new Float64Array(1024), ids = new Int32Array(1024), n = 0;
  return {
    get size() { return n; },
    push(key, id) {
      if (n === keys.length) { const k = new Float64Array(n * 2), d = new Int32Array(n * 2); k.set(keys); d.set(ids); keys = k; ids = d; }
      let i = n++;
      while (i > 0) { const p = (i - 1) >> 1; if (keys[p] <= key) break; keys[i] = keys[p]; ids[i] = ids[p]; i = p; }
      keys[i] = key; ids[i] = id;
    },
    pop() {
      const top = ids[0], key = keys[--n], id = ids[n];
      let i = 0;
      for (;;) {
        let c = 2 * i + 1;
        if (c >= n) break;
        if (c + 1 < n && keys[c + 1] < keys[c]) c++;
        if (keys[c] >= key) break;
        keys[i] = keys[c]; ids[i] = ids[c]; i = c;
      }
      keys[i] = key; ids[i] = id;
      return top;
    },
    /** The heap as it stands, and the same heap again: a search carried on pops in the same order. */
    dump() { return { keys: keys.slice(0, n), ids: ids.slice(0, n) }; },
    load(k, d) { n = k.length; keys = new Float64Array(Math.max(1024, n * 2)); ids = new Int32Array(keys.length); keys.set(k); ids.set(d); },
  };
}

/* ---------- the raster ---------- */

/** The cells of the raster `R` a polygon touches (`edge`: crossed by its outline) and has its centre inside (`inside`),
    over the polygon's bounding box clipped to the raster; null when it misses the raster. A cell touched only along its
    border is not touched. */
function cover(R, poly) {
  let x0 = Infinity, y0 = Infinity, x1 = -Infinity, y1 = -Infinity;
  for (const [x, y] of poly) { x0 = Math.min(x0, x); y0 = Math.min(y0, y); x1 = Math.max(x1, x); y1 = Math.max(y1, y); }
  const c0 = Math.max(0, Math.floor((x0 - R.x0) / CELL)), c1 = Math.min(R.cols - 1, Math.floor((x1 - R.x0) / CELL));
  const r0 = Math.max(0, Math.floor((y0 - R.y0) / CELL)), r1 = Math.min(R.rows - 1, Math.floor((y1 - R.y0) / CELL));
  if (c0 > c1 || r0 > r1) return null;
  const w = c1 - c0 + 1, h = r1 - r0 + 1, edge = new Uint8Array(w * h), inside = new Uint8Array(w * h), n = poly.length;
  for (let i = 0; i < n; i++) {
    const a = poly[i], b = poly[(i + 1) % n], dx = b[0] - a[0], dy = b[1] - a[1];
    const lo = Math.max(r0, Math.floor((Math.min(a[1], b[1]) - R.y0) / CELL + TINY)), hi = Math.min(r1, Math.ceil((Math.max(a[1], b[1]) - R.y0) / CELL - TINY) - 1);
    for (let r = lo; r <= hi; r++) {
      let t0 = 0, t1 = 1;
      if (dy !== 0) {
        const ta = (R.y0 + r * CELL - a[1]) / dy, tb = (R.y0 + (r + 1) * CELL - a[1]) / dy;
        t0 = Math.max(0, Math.min(ta, tb)); t1 = Math.min(1, Math.max(ta, tb));
      }
      const xa = a[0] + dx * t0, xb = a[0] + dx * t1;
      const ca = Math.max(c0, Math.floor((Math.min(xa, xb) - R.x0) / CELL + TINY)), cb = Math.min(c1, Math.ceil((Math.max(xa, xb) - R.x0) / CELL - TINY) - 1);
      for (let c = ca; c <= cb; c++) edge[(r - r0) * w + c - c0] = 1;
    }
  }
  const xs = [];
  for (let r = r0; r <= r1; r++) {
    const yc = R.y0 + (r + 0.5) * CELL;
    xs.length = 0;
    for (let i = 0; i < n; i++) {
      const a = poly[i], b = poly[(i + 1) % n];
      if (a[1] > yc !== b[1] > yc) xs.push(a[0] + ((yc - a[1]) * (b[0] - a[0])) / (b[1] - a[1]));
    }
    xs.sort((p, q) => p - q);
    for (let k = 0; k + 1 < xs.length; k += 2) {
      const ca = Math.max(c0, Math.ceil((xs[k] - R.x0) / CELL - 0.5)), cb = Math.min(c1, Math.floor((xs[k + 1] - R.x0) / CELL - 0.5));
      for (let c = ca; c <= cb; c++) inside[(r - r0) * w + c - c0] = 1;
    }
  }
  return { c0, r0, w, h, edge, inside };
}
/** Paint a polygon on the raster, less the cells its open parts (a dense piece's floors and low sections) clear. */
function paint(R, poly, open = []) {
  const k = cover(R, poly);
  if (!k) return false;
  const any = new Uint8Array(k.w * k.h), full = new Uint8Array(k.w * k.h);
  for (let i = 0; i < any.length; i++) { any[i] = k.edge[i] | k.inside[i]; full[i] = k.inside[i] & (k.edge[i] ^ 1); }
  for (const ring of open) {
    const o = cover(R, ring);
    if (!o) continue;
    for (let r = Math.max(k.r0, o.r0); r < Math.min(k.r0 + k.h, o.r0 + o.h); r++)
      for (let c = Math.max(k.c0, o.c0); c < Math.min(k.c0 + k.w, o.c0 + o.w); c++) {
        const i = (r - k.r0) * k.w + c - k.c0, j = (r - o.r0) * o.w + c - o.c0;
        if (o.inside[j] && !o.edge[j]) any[i] = 0; // wholly in the open part: no wall here
        if (o.inside[j] || o.edge[j]) full[i] = 0; // partly open: not wholly wall
      }
  }
  for (let r = 0; r < k.h; r++)
    for (let c = 0; c < k.w; c++) {
      const i = r * k.w + c, g = (k.r0 + r) * R.cols + k.c0 + c;
      R.any[g] |= any[i]; R.full[g] |= full[i];
    }
  return true;
}
/** Row-wise running counts, so whether a run of cells holds any marked cell is two lookups. */
function prefix(a, cols, rows) {
  const p = new Int32Array((cols + 1) * rows);
  for (let r = 0; r < rows; r++) {
    let s = 0;
    for (let c = 0; c < cols; c++) { s += a[r * cols + c]; p[r * (cols + 1) + c + 1] = s; }
  }
  return p;
}
/** Does a stamp's runs [row, first, last, ...] placed at raster cell corner (rc, rr) meet a marked cell? Off the raster
    counts as `off`. */
function meets(P, R, rc, rr, runs, off) {
  const w = R.cols + 1;
  for (let k = 0; k < runs.length; k += 3) {
    const r = rr + runs[k], a = rc + runs[k + 1], b = rc + runs[k + 2];
    if (r < 0 || r >= R.rows || a < 0 || b >= R.cols) { if (off) return true; continue; }
    if (P[r * w + b + 1] - P[r * w + a] > 0) return true;
  }
  return false;
}

/* ---------- stamps ---------- */

/** The x-range of a convex polygon over the rows y0..y1, or null. */
function slab(poly, y0, y1) {
  let lo = Infinity, hi = -Infinity;
  const n = poly.length;
  for (let i = 0; i < n; i++) {
    const a = poly[i], b = poly[(i + 1) % n];
    if (a[1] >= y0 && a[1] <= y1) { lo = Math.min(lo, a[0]); hi = Math.max(hi, a[0]); }
    for (const y of [y0, y1])
      if ((a[1] - y) * (b[1] - y) < 0) { const x = a[0] + ((y - a[1]) * (b[0] - a[0])) / (b[1] - a[1]); lo = Math.min(lo, x); hi = Math.max(hi, x); }
  }
  return lo <= hi ? [lo, hi] : null;
}
/** A stamp of convex shapes in a pose's own frame (its centre on a cell corner): `any` the runs of cells they touch,
    `inner` the runs of cells wholly inside one of them, each as [row, first, last, ...]; and the shapes. */
function stampOf(shapes) {
  let x0 = Infinity, y0 = Infinity, x1 = -Infinity, y1 = -Infinity;
  for (const s of shapes) for (const [x, y] of s) { x0 = Math.min(x0, x); y0 = Math.min(y0, y); x1 = Math.max(x1, x); y1 = Math.max(y1, y); }
  const i0 = Math.floor(x0 / CELL) - 1, j0 = Math.floor(y0 / CELL) - 1, w = Math.ceil(x1 / CELL) + 1 - i0, h = Math.ceil(y1 / CELL) + 1 - j0;
  const any = new Uint8Array(w * h), inner = new Uint8Array(w * h);
  for (const s of shapes) {
    let lo = Infinity, hi = -Infinity;
    for (const [, y] of s) { lo = Math.min(lo, y); hi = Math.max(hi, y); }
    for (let j = Math.floor(lo / CELL + TINY); j <= Math.ceil(hi / CELL - TINY) - 1; j++) {
      const ya = j * CELL, yb = ya + CELL, band = slab(s, ya, yb);
      if (!band) continue;
      for (let i = Math.floor(band[0] / CELL + TINY); i <= Math.ceil(band[1] / CELL - TINY) - 1; i++) any[(j - j0) * w + i - i0] = 1;
      const top = slab(s, ya, ya), bottom = slab(s, yb, yb);
      if (!top || !bottom) continue;
      const a = Math.max(top[0], bottom[0]), b = Math.min(top[1], bottom[1]);
      for (let i = Math.ceil(a / CELL - TINY); i <= Math.floor(b / CELL + TINY) - 1; i++) inner[(j - j0) * w + i - i0] = 1;
    }
  }
  const runs = (bits) => {
    const out = [];
    for (let j = 0; j < h; j++)
      for (let i = 0; i < w; i++) {
        if (!bits[j * w + i]) continue;
        let e = i;
        while (e + 1 < w && bits[j * w + e + 1]) e++;
        out.push(j + j0, i + i0, e + i0);
        i = e;
      }
    return Int32Array.from(out);
  };
  return { any: runs(any), inner: runs(inner), shapes };
}

/* ---------- the search ---------- */

const boxOf = (poly) => {
  let x0 = Infinity, y0 = Infinity, x1 = -Infinity, y1 = -Infinity;
  for (const [x, y] of poly) { x0 = Math.min(x0, x); y0 = Math.min(y0, y); x1 = Math.max(x1, x); y1 = Math.max(y1, y); }
  return { x0, y0, x1, y1 };
};
const boardSize = (state) => [Number(state.board?.width) || 44, Number(state.board?.height) || 60];

/** The search behind reachMap, with what findRoute needs to explain a failure. */
function search(state, u, mi, ctx, { lifted = new Set(), maxCost = Infinity, bounds = null, deadline = Infinity, resume = null } = {}) {
  const m = u.models[mi], { w: bw, h: bh, shape } = modelDims(u, m), diag = Math.hypot(bw, bh);
  const F = shape === "circle" || shape === "hexagon" ? 1 : PATH_FACINGS, turn = 360 / F;
  const c = modelCenter(u, m), sx = c.x, sy = c.y, a0 = norm(u.angle ?? 0);
  const [W, H] = boardSize(state);
  const limit = reachLimit(maxCost);
  const reach = Number.isFinite(limit) ? limit + diag : Infinity;
  const box = bounds || { x0: sx - reach, y0: sy - reach, x1: sx + reach, y1: sy + reach };
  const bx0 = Math.min(sx, Math.max(0, box.x0)), bx1 = Math.max(sx, Math.min(W, box.x1));
  const by0 = Math.min(sy, Math.max(0, box.y0)), by1 = Math.max(sy, Math.min(H, box.y1));
  const cLo = Math.floor((sx - bx0) / PATH_STEP + TINY), rLo = Math.floor((sy - by0) / PATH_STEP + TINY);
  const cols = cLo + Math.floor((bx1 - sx) / PATH_STEP + TINY) + 1, rows = rLo + Math.floor((by1 - sy) / PATH_STEP + TINY) + 1;
  const x0 = sx - cLo * PATH_STEP, y0 = sy - rLo * PATH_STEP;

  // The raster: wide enough round the grid for a base stepping off its edge.
  const k = Math.ceil((diag / 2 + 2 * PATH_STEP) / CELL) + 1;
  const R = { x0: x0 - k * CELL, y0: y0 - k * CELL, cols: 2 * (cols - 1) + 2 * k, rows: 2 * (rows - 1) + 2 * k };
  R.any = new Uint8Array(R.cols * R.rows); R.full = new Uint8Array(R.cols * R.rows);
  // Every obstacle on the raster, by name for the reasons; enemy bases and solid pieces (`hard`) are tested exactly
  // where the raster can't tell, and dense pieces (`walls`) are left to legLegal.
  const obstacles = [], hard = [], walls = [];
  if (!lifted.has("pass_models"))
    for (const e of state.units || []) {
      if (e.side === u.side || !isOnTable(e)) continue;
      for (const em of e.models || []) {
        if (em.slain) continue;
        const poly = modelPolygon(e, em);
        if (paint(R, poly)) { obstacles.push({ name: e.name, kind: "unit", poly }); hard.push({ poly, b: boxOf(poly) }); }
      }
    }
  if (!lifted.has("cross_dense") && !canCrossDense(u))
    for (const pc of pieceList(ctx)) if (pc.type === "dense" && paint(R, pc.poly, pc.open)) { obstacles.push({ name: "the terrain", kind: "terrain", poly: pc.poly }); walls.push(pc.b); }
  if (!lifted.has("cross_solid") && !canCrossSolid(u))
    for (const poly of ctx.solid || []) if (paint(R, poly)) { obstacles.push({ name: "the terrain", kind: "terrain", poly }); hard.push({ poly, b: boxOf(poly) }); }
  const edges = !lifted.has("off_board");
  if (edges)
    for (let r = 0; r < R.rows; r++)
      for (let q = 0; q < R.cols; q++) {
        const ax = R.x0 + q * CELL, ay = R.y0 + r * CELL, bx = ax + CELL, by = ay + CELL;
        if (ax < -TINY || ay < -TINY || bx > W + TINY || by > H + TINY) R.any[r * R.cols + q] = 1;
        if (bx <= TINY || by <= TINY || ax >= W - TINY || ay >= H - TINY) R.full[r * R.cols + q] = 1;
      }
  const anyP = prefix(R.any, R.cols, R.rows), fullP = prefix(R.full, R.cols, R.rows);

  // Stamps per facing: the base, each of the 8 steps, and the turn to the next facing.
  const local = localBase(u, m), angleOf = (f) => norm(a0 + f * turn);
  const bases = Array.from({ length: F }, (_, f) => place(local, m, 0, 0, angleOf(f)));
  const still = bases.map((p) => stampOf([p]));
  const steps = bases.map((p) => DIRS.map(([dx, dy]) => stampOf([convexHull([...p, ...p.map(([x, y]) => [x + dx * PATH_STEP, y + dy * PATH_STEP])])])));
  const turns = F === 1 ? [] : bases.map((_, f) => {
    const ps = legSteps([0, 0, angleOf(f)], [0, 0, angleOf(f) + turn]).map(([, , a]) => place(local, m, 0, 0, a));
    return stampOf(ps.slice(1).map((p, i) => convexHull([...ps[i], ...p])));
  });

  const pose = (id) => { const f = id % F, q = (id - f) / F, col = q % cols, row = (q - col) / cols; return [x0 + col * PATH_STEP, y0 + row * PATH_STEP, angleOf(f)]; };
  const alone = { ...state, units: [u] }, overlap = (p, q) => p.x0 <= q.x1 + EPS && q.x0 <= p.x1 + EPS && p.y0 <= q.y1 + EPS && q.y0 <= p.y1 + EPS;
  // Is the move from pose `from` (at raster corner rc, rr) to pose `to`, with stamp s, clear? Where the raster can't
  // tell, the swept shapes are tested as legIssues tests them: against the board edge, enemy bases and solid pieces
  // exactly, and against dense walls by legLegal itself.
  const clear = (rc, rr, s, from, to) => {
    if (!meets(anyP, R, rc, rr, s.any, true)) return true;
    if (meets(fullP, R, rc, rr, s.inner, false)) return false;
    const [ax, ay] = pose(from);
    let near = false;
    for (const shape of s.shapes) {
      const h = shape.map(([x, y]) => [x + ax, y + ay]), b = boxOf(h);
      if (edges && (b.x0 < -EPS || b.y0 < -EPS || b.x1 > W + EPS || b.y1 > H + EPS)) return false;
      for (const o of hard) if (overlap(b, o.b) && polyDistance(h, o.poly) < EPS) return false;
      near ||= walls.some((w) => overlap(b, w));
    }
    return !near || legLegal(alone, u, mi, pose(from), pose(to), ctx, lifted);
  };

  const N = cols * rows * F, g = new Float64Array(N).fill(Infinity), pri = new Float64Array(N).fill(Infinity), prev = new Int32Array(N).fill(-1), done = new Uint8Array(N);
  const start = (rLo * cols + cLo) * F, Q = queue();
  // A search an earlier call cut short (`resume`, as its snapshot gave it) goes on from where it stopped.
  if (resume?.partial && resume.cols === cols && resume.rows === rows && resume.facings === F && resume.x0 === x0 && resume.y0 === y0) {
    const P = resume.partial;
    P.ids.forEach((id, n) => { g[id] = P.g[n]; pri[id] = P.pri[n]; prev[id] = P.prev[n]; done[id] = P.done[n]; });
    Q.load(P.qkeys, P.qids);
  } else { g[start] = 0; pri[start] = 0; Q.push(0, start); }
  let complete = true, pops = 0;
  const relax = (from, to, cost, tie) => {
    const ng = g[from] + cost, np = pri[from] + cost + tie;
    if (ng > limit + TINY || np >= pri[to] - TINY) return;
    g[to] = ng; pri[to] = np; prev[to] = from; Q.push(np, to);
  };
  while (Q.size) {
    if (++pops % DEADLINE_EVERY === 0 && Date.now() > deadline) { complete = false; break; }
    const id = Q.pop();
    if (done[id]) continue;
    done[id] = 1;
    const f = id % F, q = (id - f) / F, col = q % cols, row = (q - col) / cols, [rc, rr] = [k + 2 * col, k + 2 * row];
    for (let d = 0; d < 8; d++) {
      const nc = col + DIRS[d][0], nr = row + DIRS[d][1];
      if (nc < 0 || nr < 0 || nc >= cols || nr >= rows) continue;
      const to = (nr * cols + nc) * F + f;
      if (done[to] || g[id] + (d < 4 ? PATH_STEP : PATH_STEP * Math.SQRT2) > limit + TINY) continue;
      if (clear(rc, rr, steps[f][d], id, to)) relax(id, to, d < 4 ? PATH_STEP : PATH_STEP * Math.SQRT2, 0);
    }
    if (F > 1) {
      const up = q * F + (f + 1) % F, down = q * F + (f + F - 1) % F;
      if (!done[up] && clear(rc, rr, turns[f], id, up)) relax(id, up, 0, TURN_TIE);
      if (!done[down] && clear(rc, rr, turns[(f + F - 1) % F], id, down)) relax(id, down, 0, TURN_TIE);
    }
  }
  // Cut short, what the search holds, for a later call to carry it on (reachMap's `resume`).
  const partial = complete ? null : () => {
    const ids = [];
    for (let id = 0; id < N; id++) if (pri[id] < Infinity) ids.push(id);
    const q = Q.dump();
    return { ids: Int32Array.from(ids), g: Float64Array.from(ids, (id) => g[id]), pri: Float64Array.from(ids, (id) => pri[id]), prev: Int32Array.from(ids, (id) => prev[id]), done: Uint8Array.from(ids, (id) => done[id]), qkeys: q.keys, qids: q.ids };
  };
  const map = gridQueries(state, u, mi, ctx, lifted, { x0, y0, cols, rows, F, a0, g, prev, complete, partial });
  const { facing, node } = map;
  return { map, R, anyP, fullP, still, k, obstacles, edges, W, H, start, F, facing, node, dims: { w: bw, h: bh, shape } };
}

/** What a finished search answers, from its grid (origin x0, y0; cols x rows squares of PATH_STEP; F facings from a0),
    its costs g and the pose each was reached from (prev): costAt and routeTo, as reachMap describes them. */
function gridQueries(state, u, mi, ctx, lifted, { x0, y0, cols, rows, F, a0, g, prev, complete, partial = null }) {
  const turn = 360 / F, angleOf = (f) => norm(a0 + f * turn);
  const pose = (id) => { const f = id % F, q = (id - f) / F, col = q % cols, row = (q - col) / cols; return [x0 + col * PATH_STEP, y0 + row * PATH_STEP, angleOf(f)]; };
  const cost = Float32Array.from(g);
  const node = (x, y, f) => {
    const col = Math.round((x - x0) / PATH_STEP), row = Math.round((y - y0) / PATH_STEP);
    return col < 0 || row < 0 || col >= cols || row >= rows ? -1 : (row * cols + col) * F + f;
  };
  const facing = (a) => (F === 1 ? 0 : Math.round(norm(a - a0) / turn) % F);
  const costAt = (x, y, a = a0) => { const id = node(x, y, facing(a)); return id < 0 ? Infinity : cost[id]; };
  const trace = (id) => { const out = []; for (let i = id; i >= 0; i = prev[i]) out.push(pose(i)); return out.reverse(); };
  // Straighten a grid route; a leg that fails the sweep check keeps the grid corners it replaced.
  const straighten = (raw) => {
    const tidy = tidyPath(state, u, mi, raw, ctx, lifted), at = [];
    let j = 0;
    for (const p of tidy) {
      while (j < raw.length && !(raw[j][0] === p[0] && raw[j][1] === p[1] && raw[j][2] === p[2])) j++;
      at.push(j);
    }
    const out = [tidy[0]];
    for (let i = 1; i < tidy.length; i++) {
      if (at[i] < raw.length && legLegal(state, u, mi, tidy[i - 1], tidy[i], ctx, lifted)) { out.push(tidy[i]); continue; }
      for (let n = at[i - 1] + 1; n <= Math.min(at[i], raw.length - 1); n++) {
        if (!legLegal(state, u, mi, raw[n - 1], raw[n], ctx, lifted)) return null;
        out.push([...raw[n]]);
      }
    }
    return out;
  };
  /** The straightened route to (x, y, a): through the reached grid poses round it, cheapest first, ending exactly there. */
  const routeTo = (x, y, a = a0) => {
    const fx = (x - x0) / PATH_STEP, fy = (y - y0) / PATH_STEP, ff = F === 1 ? 0 : norm(a - a0) / turn;
    const ids = new Set();
    for (const col of [Math.floor(fx), Math.ceil(fx)]) for (const row of [Math.floor(fy), Math.ceil(fy)]) for (const f of new Set([Math.floor(ff) % F, Math.ceil(ff) % F])) {
      if (col >= 0 && row >= 0 && col < cols && row < rows && Number.isFinite(g[(row * cols + col) * F + f])) ids.add((row * cols + col) * F + f);
    }
    const goal = [x, y, a];
    const order = [...ids].map((id) => { const p = pose(id); return [id, p, g[id] + Math.hypot(p[0] - x, p[1] - y)]; }).sort((p, q) => p[2] - q[2]);
    for (const [id, p] of order) {
      const there = Math.hypot(p[0] - x, p[1] - y) < TINY && turnOf(p[2], a) < TINY;
      if (!there && !legLegal(state, u, mi, p, goal, ctx, lifted)) continue;
      const raw = trace(id);
      if (there) raw[raw.length - 1] = goal; else raw.push(goal);
      const r = straighten(raw);
      if (r) return r;
    }
    return null;
  };
  /** The grid as data (the poses reached, with their costs and where each was reached from), for restoreReachMap. */
  const snapshot = () => {
    const ids = [];
    for (let id = 0; id < g.length; id++) if (Number.isFinite(g[id])) ids.push(id);
    return { x0, y0, cols, rows, facings: F, angle0: a0, complete, ids: Int32Array.from(ids), g: Float64Array.from(ids, (id) => g[id]), prev: Int32Array.from(ids, (id) => prev[id]), ...(partial ? { partial: partial() } : {}) };
  };
  return { step: PATH_STEP, facings: F, x0, y0, cols, rows, angle0: a0, cost, complete, costAt, routeTo, snapshot, facing, node };
}

/** A reach map rebuilt from what its `snapshot()` gave, without searching again: model `mi` of unit u, standing where it
    stood when the map was made, with the same lifted checks. */
export function restoreReachMap(state, u, mi, ctx, { lifted = new Set() } = {}, snap) {
  const n = snap.cols * snap.rows * snap.facings, g = new Float64Array(n).fill(Infinity), prev = new Int32Array(n).fill(-1);
  snap.ids.forEach((id, k) => { g[id] = snap.g[k]; prev[id] = snap.prev[k]; });
  return gridQueries(state, u, mi, ctx, lifted, { x0: snap.x0, y0: snap.y0, cols: snap.cols, rows: snap.rows, F: snap.facings, a0: snap.angle0, g, prev, complete: snap.complete });
}

/** Every pose model `mi` of unit u can reach from where it stands, and the cost of getting there: the length its centre
    travels, turning free. `cost` holds the cheapest grid route's length per pose (Infinity where unreached). That is a
    pruning bound, not the cost of the move and not a verdict on its legality: an 8-neighbour grid route overstates the
    centre's length by up to about 8.2%, so a full-length move off an axis has a grid cost over its allowance. Prune
    with withinReach(costAt(...), allowance); the true cost is the centre length of the route routeTo gives. Poses are
    searched as far as withinReach allows for maxCost. `costAt` snaps to the nearest pose; `routeTo` gives the
    straightened route there as [x, y, angle] corners, legal leg by leg, or null. `bounds` ({x0, y0, x1, y1}) limits where the centre may go; it defaults to
    a box round the start as far as the allowance and the base's diagonal reach. Past `deadline` (Date.now()), the
    search stops with `complete` false; its `snapshot()` then carries `partial`, and reachMap called again the same way
    with `resume` set to that snapshot carries the search on as if it had not stopped. */
export function reachMap(state, u, mi, ctx, opts = {}) {
  return search(state, u, mi, ctx, opts).map;
}

/* ---------- why there is no route ---------- */

/** Distances in cells from each cell to the nearest marked one (Felzenszwalb and Huttenlocher's squared distance
    transform, by columns then rows). */
function distances(marked, cols, rows) {
  const BIG = 1e20, n = Math.max(cols, rows), f = new Float64Array(n), d = new Float64Array(n), v = new Int32Array(n), z = new Float64Array(n + 1);
  const pass = (len) => {
    let j = 0;
    v[0] = 0; z[0] = -BIG; z[1] = BIG;
    for (let q = 1; q < len; q++) {
      let s = ((f[q] + q * q) - (f[v[j]] + v[j] * v[j])) / (2 * q - 2 * v[j]);
      while (s <= z[j]) { j--; s = ((f[q] + q * q) - (f[v[j]] + v[j] * v[j])) / (2 * q - 2 * v[j]); }
      j++; v[j] = q; z[j] = s; z[j + 1] = BIG;
    }
    j = 0;
    for (let q = 0; q < len; q++) { while (z[j + 1] < q) j++; d[q] = (q - v[j]) ** 2 + f[v[j]]; }
  };
  const out = new Float64Array(cols * rows);
  for (let c = 0; c < cols; c++) {
    for (let r = 0; r < rows; r++) f[r] = marked[r * cols + c] ? 0 : BIG;
    pass(rows);
    for (let r = 0; r < rows; r++) out[r * cols + c] = d[r];
  }
  for (let r = 0; r < rows; r++) {
    for (let c = 0; c < cols; c++) f[c] = out[r * cols + c];
    pass(cols);
    for (let c = 0; c < cols; c++) out[r * cols + c] = Math.sqrt(d[c]);
  }
  return out;
}
const nearestOn = (p, poly) => {
  let best = Infinity, at = null;
  for (let i = 0; i < poly.length; i++) {
    const a = poly[i], b = poly[(i + 1) % poly.length], dx = b[0] - a[0], dy = b[1] - a[1];
    const t = Math.max(0, Math.min(1, ((p[0] - a[0]) * dx + (p[1] - a[1]) * dy) / (dx * dx + dy * dy || 1))), q = [a[0] + t * dx, a[1] + t * dy];
    const dist = Math.hypot(q[0] - p[0], q[1] - p[1]);
    if (dist < best) { best = dist; at = q; }
  }
  return at;
};
/** The obstacles nearest p, as { name, kind, at: the nearest point of each }, nearest first. */
function nearby(s, p) {
  const out = s.obstacles.map((o) => { const at = nearestOn(p, o.poly); return { name: o.name, kind: o.kind, at, d: Math.hypot(at[0] - p[0], at[1] - p[1]) }; });
  if (s.edges)
    for (const at of [[0, p[1]], [s.W, p[1]], [p[0], 0], [p[0], s.H]]) out.push({ name: "the board edge", kind: "edge", at, d: Math.hypot(at[0] - p[0], at[1] - p[1]) });
  return out.sort((a, b) => a.d - b.d);
}
const both = (a, b) => (a.name !== b.name ? `${a.name} and ${b.name}` : a.kind === "terrain" ? "two pieces of terrain" : a.kind === "edge" ? "the board edges" : `two models of ${a.name}`);

/** Why the model can't reach the goal at any cost: the narrowest gap on the widest way there, and what it lies between;
    or that it has no room at the goal. */
function blockedReason(s, goal) {
  const { map, R, fullP, still, k, F, dims } = s, kind = dims.shape === "rectangle" || dims.shape === "polygon" ? "hull" : "base";
  const need = Math.min(dims.w, dims.h), [gx, gy, ga] = goal;
  const gid = s.node(gx, gy, s.facing(ga ?? map.angle0));
  if (gx < 0 || gy < 0 || gx > s.W || gy > s.H || gid < 0) return "the goal is off the battlefield";
  const q = Math.floor(gid / F), gcol = q % map.cols, grow = (q - gcol) / map.cols;
  if (meets(fullP, R, k + 2 * gcol, k + 2 * grow, still[gid % F].inner, false)) {
    const [o] = nearby(s, [gx, gy]);
    return `there is no room for the ${kind} at the goal: it would overlap ${o ? o.name : "the terrain"}`;
  }
  // The widest way: from the start to the goal's square, keeping as far from every obstacle as it can.
  const dist = distances(R.any, R.cols, R.rows), n = map.cols * map.rows, room = new Float64Array(n);
  for (let i = 0; i < n; i++) {
    const col = i % map.cols, row = (i - col) / map.cols, rc = k + 2 * col, rr = k + 2 * row;
    room[i] = Math.min(dist[rr * R.cols + rc], dist[(rr - 1) * R.cols + rc], dist[rr * R.cols + rc - 1], dist[(rr - 1) * R.cols + rc - 1]);
  }
  const best = new Float64Array(n).fill(-1), prev = new Int32Array(n).fill(-1), Q = queue(), from = Math.floor(s.start / F), to = q;
  best[from] = room[from]; Q.push(-best[from], from);
  while (Q.size) {
    const i = Q.pop();
    if (i === to) break;
    const col = i % map.cols, row = (i - col) / map.cols;
    for (const [dx, dy] of DIRS) {
      const nc = col + dx, nr = row + dy;
      if (nc < 0 || nr < 0 || nc >= map.cols || nr >= map.rows) continue;
      const j = nr * map.cols + nc, b = Math.min(best[i], room[j]);
      if (b > best[j]) { best[j] = b; prev[j] = i; Q.push(-b, j); }
    }
  }
  let neck = to;
  for (let i = to; i >= 0; i = prev[i]) if (room[i] < room[neck]) neck = i;
  const col = neck % map.cols, p = [map.x0 + col * PATH_STEP, map.y0 + ((neck - col) / map.cols) * PATH_STEP];
  const near = nearby(s, p);
  if (!near.length) return "no route was found";
  const a = near[0], dir = (o) => [o.at[0] - p[0], o.at[1] - p[1]];
  const b = near.slice(1).find((o) => o !== a && dir(o)[0] * dir(a)[0] + dir(o)[1] * dir(a)[1] < 0) || near[1];
  if (!b) return `the way is blocked by ${a.name}`;
  const gap = Math.hypot(a.at[0] - b.at[0], a.at[1] - b.at[1]);
  // Wide enough for the hull's narrowest side, yet no grid pose fits: the turn through it, or the grid, misses.
  if (gap >= need) return `the gap between ${both(a, b)} is ${gap.toFixed(1)}″, too tight for the ${kind} (${need.toFixed(1)}″ at its narrowest) to get through`;
  return `the gap between ${both(a, b)} is ${gap.toFixed(1)}″; the ${kind} needs ${need.toFixed(1)}″ at its narrowest`;
}

/** Model `mi`'s route to the pose goal [x, y, angle], as { route, cost } (cost the straightened route's centre length),
    or { route: null, reason } saying why: the way round is over `maxCost`, or a gap on the way is too narrow. */
export function findRoute(state, u, mi, goal, ctx, opts = {}) {
  const maxCost = opts.maxCost ?? Infinity;
  const wayRound = (c) => `the way round is ${Math.ceil(c * 10 - TINY) / 10}″, ${Number.isFinite(maxCost) ? `over the ${maxCost}″ allowance` : "outside the search area"}`;
  let s = search(state, u, mi, ctx, { ...opts, maxCost });
  const route = s.map.routeTo(...goal);
  if (route) {
    const cost = lengthOf(route);
    return cost <= maxCost + EPS ? { route, cost } : { route: null, reason: wayRound(cost) };
  }
  if (Number.isFinite(maxCost) || opts.bounds) {
    if (!s.map.complete) return { route: null, reason: "the search ran out of time" };
    s = search(state, u, mi, ctx, { ...opts, maxCost: Infinity, bounds: null });
    const round = s.map.routeTo(...goal);
    if (round) return { route: null, reason: wayRound(lengthOf(round)) };
  }
  if (!s.map.complete) return { route: null, reason: "the search ran out of time" };
  return { route: null, reason: blockedReason(s, goal) };
}

/* ---------- routing a dropped model ---------- */

/** Routes round what a dropped model can't cross, as Map<model index, [x, y, angle] corners>. A model is routed when
    its route, tidied, is one leg from its start to where it was dropped and that leg is not legal: a model the player
    took round by hand keeps its corners. The route starts where the route starts and ends where the model stands, every
    leg legal, its centre no longer than allowance(u). A model with no such route found within `budgetMs` (one clock for
    the whole unit) is left out, as is every model of a unit with no allowance. */
export function routeDrop(state, u, ctx, { lifted = new Set(), budgetMs = 150 } = {}) {
  const out = new Map(), deadline = Date.now() + budgetMs, max = allowance(u);
  if (max == null || !isOnTable(u)) return out;
  routesOf(u).forEach((route, mi) => {
    const m = u.models[mi];
    if (!m || m.slain || Date.now() >= deadline || route.length < 2) return;
    const tidy = tidyPath(state, u, mi, route, ctx, lifted);
    if (tidy.length !== 2 || legLegal(state, u, mi, tidy[0], tidy[1], ctx, lifted)) return;
    // The search runs from the model standing at the start of its route.
    const [x, y, angle] = tidy[0], now = tidy[1];
    const v = { ...u, x, y, angle, models: u.models.map((n, k) => (k === mi ? { ...n, x: 0, y: 0 } : n)) };
    const map = reachMap(state, v, mi, ctx, { lifted, maxCost: max, deadline });
    const r = map.routeTo(...now);
    if (r && lengthOf(r) <= max + EPS) out.set(mi, r);
  });
  return out;
}
