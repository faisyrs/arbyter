// Engine module: actions. Every change to a game is an action applied here, by the app and by AI players alike.
// apply(state, action, world) → { state, events, warnings, applied }: pure (the input is cloned, never changed) and
// synchronous. world carries what lives outside the game state: { map, terrain, secondaries } — the battlefield map
// with its features, the terrain context built from them (made from map when absent), and the secondary-mission
// catalog rows. An invalid action throws an Error naming it: "#<n> <type> <unit>: <reason>".
import * as E from "../engine.js";
import { catalog } from "./datasheets.js";

/** Whether a phase change advances the turn marker ("next", or one that names no phase, round or visit) rather than setting it. */
export const isPhaseAdvance = (c) => (c?.type ?? c?.op) === "phase" && !c.visit && !c.return && (c.to === "next" || (!c.to && !c.phase && c.round == null));

/** The changes an AI player can propose (propose_changes); the rest of the vocabulary is the app's. */
export const AGENT_ACTIONS = ["move", "pile_in", "consolidate", "advance", "advance_reroll", "charge", "location", "deploy", "damage", "attack",
  "fix_unit", "remove_slain", "remove_models", "destroy", "restore", "effect", "score", "cp", "phase", "stratagem", "secondary", "set"];

/** The action vocabulary (canonical names). `op` is accepted for `type`. */
export const ACTION_TYPES = ["move", "pile_in", "consolidate", "advance", "advance_reroll", "advance_cancel", "charge", "location", "deploy", "damage",
  "remove_slain", "remove_models", "destroy", "restore", "effect", "score", "cp", "phase", "stratagem", "secondary", "set",
  "revive_model", "unit_edit", "nerve_test", "player_setup", "attack", "dice", "declare", "start_deployment",
  "finish_deployment", "roster_import", "terrain", "layout", "datasheet_fix", "move_start", "move_type", "move_reset", "fix_unit", "muster_map", "muster_done", "muster_clear_army"];

const MUSTER_OVER = "Muster is over: armies and the map are fixed for this game";
/** Both sides' dispositions as one text, to tell whether an action changed either. */
const musterDispositions = (state) => JSON.stringify(E.SIDES.map((s) => E.playerSetup(state, s).disposition ?? null));
const MUSTER_FIRST = "Finish Muster first: both armies and the map are needed before deployment";
const typeOf = (a) => a?.type ?? a?.op;
/** What is wrong with an action's shape, or null. */
export function validateAction(a) {
  if (!a || typeof a !== "object" || Array.isArray(a)) return "an action is an object";
  const t = typeOf(a);
  if (!ACTION_TYPES.includes(t)) return "unknown action " + t;
  return null;
}

/** Record an action that was carried out outside apply (a drag on the board, a placement), so the journal still lists
    it. Returns the state; changes only its journal. */
export function recordAction(state, action, by = "player", at = new Date().toISOString()) {
  const { op, by: _by, ...rest } = action || {};
  (state.journal ??= []).push({ action: { ...rest, type: action?.type ?? op }, by, at });
  return state;
}

/** The state with an empty journal: called after each save, and after undo or redo. */
export const startJournal = (state) => ({ ...state, journal: [] });

/** Apply one action. */
export function apply(state, action, world = {}, opts = {}) {
  const r = applyAll(state, [action], world, opts);
  return r;
}

/** Apply several actions in order, all or nothing (the first that fails throws and nothing is returned). */
export function applyAll(input, actions, world = {}, opts = {}) {
  const state = structuredClone(input);
  const logBefore = (state.log || []).length;
  const warnings = [], applied = [];
  const m = world.map || null, ctx = world.terrain || E.terrainContext(m?.features || []);
  const touched = new Set();
  const setUpWarnings = new Map(); // unit id → the warnings its arrival in this batch gave (a later fix_unit replaces them)
  const unitOf = (ref, fail) => E.findUnit(state, ref) || fail("Unit not found: " + ref);
  /** The corners each model takes, in board inches, from the action: `model_routes` are per model; `route` is the unit
      centre's corners, each model at its offset from the unit's centre at the start, turned with the unit. A corner is
      [x, y], facing as the unit did at the start, or [x, y, angle], facing `angle` there (in `route`, the unit faces
      `angle` and its models swing round its centre). Null when the action gives none (empty lists give none). */
  const modelCorners = (u, c, fail) => {
    const per = Array.isArray(c.model_routes), unit = Array.isArray(c.route);
    if (!per && !unit) return null;
    const o = u.origin, oa = o.angle ?? 0, num = (v) => Number.isFinite(Number(v)) && v !== null && v !== "";
    const bad = (l) => !Array.isArray(l) || l.some((p) => !Array.isArray(p) || p.length < 2 || p.length > 3 || !num(p[0]) || !num(p[1]) || (p.length === 3 && !num(p[2])));
    if (per ? c.model_routes.some((l) => l != null && bad(l)) : bad(c.route)) fail((per ? "model_routes" : "route") + " is a list of [x, y] or [x, y, angle] points");
    const facing = (p) => (p.length === 3 ? Number(p[2]) : oa);
    const corners = u.models.map((mm, i) => {
      const from = o.models[i];
      const turned = (p) => { // the model's offset from the unit's centre, turned by the unit's turn at corner p
        const t = ((facing(p) - oa) * Math.PI) / 180, dx = from.x - o.x, dy = from.y - o.y;
        return [Number(p[0]) + dx * Math.cos(t) - dy * Math.sin(t), Number(p[1]) + dx * Math.sin(t) + dy * Math.cos(t), ...p.slice(2)];
      };
      const mine = per ? c.model_routes[i] || [] : c.route.map(turned);
      return mine.map((p) => [Number(p[0]), Number(p[1]), facing(p)]);
    });
    return corners.some((l) => l.length) ? corners : null;
  };
  /** Two units' bases overlap. */
  const overlap = (a, b) => E.modelPolygons(a).some((pa) => E.modelPolygons(b).some((pb) => E.polyDistance(pa, pb) < E.EPS));
  // Members of one unit often move one after another in a batch (alone, or the lead before those that follow): whether
  // they overlap each other is checked once the whole batch is applied, by unit id pairs.
  const memberPairs = new Map();
  /** "X overlaps Y" for each unit on the table that unit u now overlaps; another member of u's unit is checked later. */
  const overlapWarnings = (u) => {
    const mine = new Set(E.unitMembers(state, u).map((v) => String(v.id)));
    for (const v of state.units) {
      if (v.id === u.id || !E.isOnTable(v)) continue;
      if (mine.has(String(v.id))) { const key = [String(u.id), String(v.id)].sort().join("|"); if (!memberPairs.has(key)) memberPairs.set(key, [u.id, v.id]); }
      else if (overlap(u, v)) warnings.push(u.name + " overlaps " + v.name);
    }
  };
  /** Move a deployed unit to x/y (and optional per-model offsets), counting it against its current allowance. */
  const relocate = (u, c, op, fail) => {
    if (u.locationState !== "deployed") fail("unit is off-board; use location");
    if (!Number.isFinite(c.x) || !Number.isFinite(c.y)) fail("x and y required");
    if (!u.origin || u.origin.models?.length !== u.models.length) E.resetOrigin(u);
    const angle = c.rotation ?? u.angle ?? 0;
    // During deployment a unit is repositioned, not moved: no routes, no movement checks, no budget, but it must still be a legal set-up.
    const deploying = op === "move" && E.deploymentStatus(state).active;
    if (deploying) for (const t of E.terrainMoveIssues(ctx, u, c.x, c.y, angle)) warnings.push(u.name + ": " + t);
    u.x = c.x; u.y = c.y; u.angle = angle;
    if (Array.isArray(c.models)) { if (c.models.length !== u.models.length) fail("models length mismatch"); u.models.forEach((mm, k) => { if (Number.isFinite(c.models[k].x)) mm.x = c.models[k].x; if (Number.isFinite(c.models[k].y)) mm.y = c.models[k].y; }); }
    let used = 0, allow = E.allowance(u);
    if (deploying) {
      const role = E.sideRole(state.setup, u.side), zone = m && role ? E.deploymentZone(m.features, role) : null;
      for (const t of E.deploymentIssues(state, u, zone, { coherent: false })) warnings.push(u.name + ": " + t);
      E.resetOrigin(u);
    } else {
      // The route is the player's: given corners are kept as given. A later move of the same unit in the phase continues its
      // route; with no route yet, it starts at the unit's origin. Without corners the route is tidied. The check then costs
      // the move once, and that is the stored cost.
      const rules = world.rules?.(u) ?? [], { lifted } = E.moveLifts(rules, E.moveType(state, u), u.moveTicks);
      const corners = modelCorners(u, c, fail);
      if (!(Array.isArray(u.routes) && u.routes.length === u.models.length)) delete u.routes;
      E.extendRoutes(u, corners || []);
      if (!corners) u.routes = u.routes.map((r, i) => E.tidyPath(state, u, i, r, ctx, lifted));
      const chk = E.moveCheck(state, u, ctx, { rules });
      u.moveCost = chk.cost; u.moveCostAt = E.centresOf(u);
      used = chk.cost; allow = chk.allowance;
      for (const t of E.issueLines({ issues: chk.issues.filter((is) => is.check !== "allowance") })) warnings.push(u.name + ": " + t);
      if (allow != null && used > allow + 1e-6) { /* no allowance (Move "-", e.g. AIRCRAFT): no check */ const t = u.name + " moves over by " + E.round2(used - allow) + "″ (Move " + E.round2(allow) + "″, used " + E.round2(used) + "″)"; if (opts.allow_overrun) warnings.push(t); else fail(t); }
    }
    if (u.vehicle) u.trail = [[u.origin.x, u.origin.y], [u.x, u.y]];
    const W = Number(state.board.width), H = Number(state.board.height);
    if (E.modelPolygons(u).flat().some(([x, y]) => x < 0 || x > W || y < 0 || y > H)) fail("model off the battlefield");
    overlapWarnings(u);
    touched.add(E.rootOf(state, u));
    applied.push({ op, unit: u.name, moved: E.round2(used), allowance: allow == null ? "no limit" : E.round2(allow) });
  };
  /** The problems of unit v where a fix_unit left it, as warnings: on the battlefield (else it fails); being set up, where
      its arrival may set it up (a unit being set up by no known arrival fails); deploying, in its deployment zone; otherwise its move, over the allowance failing unless
      the overrun is allowed. */
  const checkPlaced = (v, fail) => {
    const W = Number(state.board.width), H = Number(state.board.height);
    if (E.modelPolygons(v).flat().some(([x, y]) => x < 0 || x > W || y < 0 || y > H)) fail("model off the battlefield");
    const how = E.canonicalArrival(v.arrivalMethod), deploying = E.deploymentStatus(state).active;
    // A unit being set up is set up again: checked as its arrival is, never as a move (its origin is where it now stands).
    if (!deploying && E.settingUp(state, v)) {
      const at = { x: v.x, y: v.y, angle: v.angle ?? 0 };
      if (how === "deploy") {
        const role = E.sideRole(state.setup, v.side), zone = m && role ? E.deploymentZone(m.features, role) : null;
        const ww = E.whollyWithin(v, zone, at.x, at.y, at.angle);
        if (ww === false) warnings.push(v.name + " is not wholly within the " + role + " deployment zone");
        if (ww === null) warnings.push("Deployment zone unavailable; verify manually");
        const e = E.placementError(state, v, at, { action: "deploy", enemy: -1 });
        if (e) warnings.push(v.name + ": " + e);
      } else if (["disembark", "drop in", "quick arrival", "deploy reserves"].includes(how)) {
        const rule = { action: how, disembark: E.RULESET.disembark, enemy: E.RULESET.reserves.enemyDistance, edge: E.RULESET.reserves.edgeBand, engage: E.ENGAGEMENT_RANGE };
        const e = E.placementError(state, { ...v, transportId: v.arrival?.from ?? v.transportId }, at, rule);
        if (e) warnings.push(v.name + ": " + e);
      } else fail(v.name + " is being set up, but not by a known arrival: it can't be rearranged");
      // Terrain it may not end on, as the set-up checks it.
      for (const t of E.terrainMoveIssues(ctx, { ...v, keywords: ["INFANTRY"] }, at.x, at.y, at.angle)) if (t.includes("end")) warnings.push(v.name + ": " + t);
      return;
    }
    if (deploying) {
      const role = E.sideRole(state.setup, v.side), zone = m && role ? E.deploymentZone(m.features, role) : null;
      for (const t of E.deploymentIssues(state, v, zone, { coherent: false })) warnings.push(v.name + ": " + t);
    } else if (E.awayFromStart(v)) {
      const chk = E.moveCheck(state, v, ctx, { rules: world.rules?.(v) ?? [] });
      for (const t of E.issueLines({ issues: chk.issues.filter((is) => is.check !== "allowance") })) warnings.push(v.name + ": " + t);
      if (chk.allowance != null && chk.cost > chk.allowance + 1e-6) {
        const t = v.name + " moves over by " + E.round2(chk.cost - chk.allowance) + "″ (Move " + E.round2(chk.allowance) + "″, used " + E.round2(chk.cost) + "″)";
        if (opts.allow_overrun) warnings.push(t); else fail(t);
      }
    }
    overlapWarnings(v);
  };
  /** A leader and its bodyguard are one unit: when one member moves, the others on the table move by the same amount
      (each against its own allowance), unless the action says alone: true (a single model or member repositioned). */
  /** The other members of u's unit on the table: rolls that set how far a unit moves apply to all of them. */
  const mates = (u) => E.unitMembers(state, u).filter((v) => v.id !== u.id && v.locationState === "deployed");
  const together = (u, from, c, op, fail) => {
    const dx = u.x - from.x, dy = u.y - from.y;
    if (c.alone || (!dx && !dy)) return;
    // The others follow the lead's corners, shifted by how far their own start is from the lead's.
    let unitCorners = null;
    if (Array.isArray(c.route)) unitCorners = c.route;
    else if (Array.isArray(c.model_routes) && Array.isArray(c.model_routes[0]) && c.model_routes[0].length) {
      const o0 = u.origin?.models?.[0];
      unitCorners = c.model_routes[0].map((p) => [Number(p[0]) - (o0 ? o0.x - u.origin.x : 0), Number(p[1]) - (o0 ? o0.y - u.origin.y : 0)]);
    }
    for (const v of E.unitMembers(state, u)) if (v.id !== u.id && v.locationState === "deployed") {
      if (!v.origin || v.origin.models?.length !== v.models.length) E.resetOrigin(v);
      const route = unitCorners && u.origin ? unitCorners.map((p) => [Number(p[0]) + v.origin.x - u.origin.x, Number(p[1]) + v.origin.y - u.origin.y]) : undefined;
      relocate(v, { x: v.x + dx, y: v.y + dy, rotation: v.angle ?? 0, route }, op, fail);
    }
  };
  // The journal: every action applied since the last save, each { action, by, at }; a saved revision's journal is the
  // list of actions that produced it.
  if (!Array.isArray(state.journal)) state.journal = [];
  const at = opts.at ?? new Date().toISOString();
  for (const [i, c0] of actions.entries()) {
    const op = typeOf(c0), c = { ...c0, op };
    const { op: _op, by: actionBy, ...rest } = c0 || {};
    state.journal.push({ action: { type: op, ...rest, type: op }, by: actionBy ?? opts.by ?? "player", at });
    const where = "#" + (i + 1) + " " + op + (c.unit != null ? " " + c.unit : "");
    const fail = (t) => { throw Error(where + ": " + t); };
    const bad = validateAction(c0);
    if (bad) fail(bad);
    const u = c.unit != null ? unitOf(c.unit, fail) : null;
    const dispositions = E.musterActive(state) ? musterDispositions(state) : null;
    switch (op) {
      case "move": { if (!u) fail("unit required"); const from = { x: u.x, y: u.y }; relocate(u, c, "move", fail); together(u, from, c, "move", fail); break; }
      case "pile_in": case "consolidate": {
        if (!u) fail("unit required");
        if (u.locationState !== "deployed") fail("unit is off-board");
        E.startPileIn(state, u, op);
        for (const v of mates(u)) { E.resetOrigin(v, op); v.bonus = E.PILE_IN - Number(v.move || 0); }
        if (c.x != null || c.y != null || c.rotation != null || Array.isArray(c.models)) { const from = { x: u.x, y: u.y }; relocate(u, { ...c, x: c.x ?? u.x, y: c.y ?? u.y }, op, fail); together(u, from, c, op, fail); }
        else applied.push({ op, unit: u.name, allowance: E.allowance(u) });
        break;
      }
      case "move_type": {
        // The move's type as the player says it: it picks which checks and rule exceptions apply.
        if (!u) fail("unit required");
        if (!E.MOVE_KINDS.includes(c.kind)) fail("kind must be one of " + E.MOVE_KINDS.join(", "));
        for (const v of [u, ...mates(u)]) v.moveKind = c.kind;
        applied.push({ op: "move_type", unit: u.name, kind: c.kind });
        break;
      }
      case "move_reset": {
        // Back to where the unit's current move began (its origin), with its route cleared; one model with `model`.
        if (!u) fail("unit required");
        if (!u.origin || u.origin.models?.length !== u.models.length) fail("no move to undo");
        const back = (v, only) => {
          const o = v.origin, oa = o.angle ?? 0, ca = Math.cos((oa * Math.PI) / 180), sa = Math.sin((oa * Math.PI) / 180);
          const put = (m, i) => {
            const w = o.models[i], dx = w.x - o.x, dy = w.y - o.y;
            m.x = dx * ca + dy * sa; m.y = -dx * sa + dy * ca;
            if (w.angle != null) m.angle = w.angle;
          };
          if (only == null) {
            v.x = o.x; v.y = o.y; v.angle = oa;
            v.models.forEach(put);
            delete v.routes; delete v.moveCost; delete v.moveCostAt;
          } else {
            // The unit may have turned since: express the origin point in the unit's present frame.
            const w = o.models[only], a = ((v.angle ?? 0) * Math.PI) / 180, dx = w.x - v.x, dy = w.y - v.y, m = v.models[only];
            m.x = dx * Math.cos(a) + dy * Math.sin(a); m.y = -dx * Math.sin(a) + dy * Math.cos(a);
            // The entry's angle is local to the origin's unit angle; the unit may have turned since.
            if (w.angle != null) m.angle = ((w.angle + oa - (v.angle ?? 0)) % 360 + 360) % 360;
            const routes = E.routesOf(v).map((r) => r.map((p) => [...p]));
            routes[only] = [[w.x, w.y, oa]];
            v.routes = routes;
            const { lifted } = E.moveLifts(world.rules?.(v) ?? [], E.moveType(state, v), v.moveTicks);
            E.tidyRoutes(state, v, ctx, lifted);
          }
        };
        if (c.model != null) {
          const mi = Number(c.model);
          if (!Number.isInteger(mi) || mi < 0 || mi >= u.models.length) fail("model out of range");
          back(u, mi);
        } else {
          back(u);
          for (const v of mates(u)) if (v.origin?.models?.length === v.models.length) back(v);
        }
        applied.push({ op: "move_reset", unit: u.name, ...(c.model != null ? { model: Number(c.model) } : {}) });
        break;
      }
      case "fix_unit": {
        // Fix Unit's arrangement (E.fixUnit): each model of the unit and the units attached with it set where `positions`
        // says ([{ unit, mid, x, y }]), as a move: routes extended and tidied, the move costed. Applied as given, so a
        // best try that still has problems can be kept, with its problems as warnings, as a move's are: a unit set up
        // this phase is checked against where it may be set up, a moved one against its move (over its allowance it
        // fails, unless the overrun is allowed); positions that change nothing change nothing.
        if (!u) fail("unit required");
        if (!Array.isArray(c.positions) || !c.positions.length) fail("positions required");
        const group = new Set(E.unitMembers(state, u).map((v) => String(v.id)));
        if (c.positions.some((p) => !group.has(String(p?.unit)))) fail("positions name a unit outside " + u.name + "'s unit");
        let moved;
        try { moved = E.placeModels(state, c.positions, ctx, { rulesOf: (v) => world.rules?.(v) ?? [] }); } catch (e) { fail(e.message); }
        // Nothing changes place: the action leaves no trace, not even in the journal (it was the last entry pushed).
        if (!moved.length) { state.journal.pop(); applied.push({ op, unit: u.name, models: 0, unchanged: true }); break; }
        for (const v of moved) {
          // A unit set up earlier in the batch and rearranged here is judged where it ends: its set-up warnings go.
          for (const t of setUpWarnings.get(String(v.id)) ?? []) { const k = warnings.indexOf(t); if (k >= 0) warnings.splice(k, 1); }
          setUpWarnings.delete(String(v.id));
          checkPlaced(v, fail); touched.add(E.rootOf(state, v));
        }
        applied.push({ op, unit: u.name, models: c.positions.length });
        break;
      }
      case "move_start": {
        // A move of a chosen type, in any phase, measured from where the unit stands, with its own allowance (Move…).
        if (!u) fail("unit required");
        if (!E.MOVE_MODES.includes(c.mode)) fail("mode must be one of " + E.MOVE_MODES.join(", "));
        if (u.locationState !== "deployed") fail("unit is off-board");
        if (c.allowance != null && !(Number(c.allowance) >= 0)) fail("allowance must be a number of inches");
        E.recordMoves(state); // moves so far are logged before the new move is measured
        for (const v of [u, ...mates(u)]) {
          E.resetOrigin(v, c.mode);
          v.extraMove = true;
          delete v.visitSpent; // a new move, even during a correction visit
          v.bonus = Number(c.allowance ?? v.move ?? 0) - Number(v.move || 0);
        }
        applied.push({ op: "move_start", unit: u.name, mode: c.mode, allowance: E.allowance(u) });
        break;
      }
      case "advance": if (!u) fail("unit required"); if (!(c.roll >= 1 && c.roll <= 6)) fail("roll 1-6 required"); E.rollAdvance(state, u, c.roll, c.rolledBy); for (const v of mates(u)) { v.bonus = Number(c.roll); if (!E.hasEffect(v, "Advanced")) E.addEffect(state, v, { label: "Advanced", expires: "end_of_turn" }); } applied.push({ op: "advance", unit: u.name, roll: Number(c.roll), ...(c.rolledBy ? { rolledBy: c.rolledBy } : {}), allowance: E.allowance(u) }); break;
      case "advance_reroll": {
        if (!u) fail("unit required"); if (!(c.roll >= 1 && c.roll <= 6)) fail("roll 1-6 required"); if (!c.via) fail("via required: a rule's name, or stratagem");
        E.rerollAdvance(state, u, c.roll, String(c.via), c.rolledBy);
        for (const v of mates(u)) { v.bonus = Number(c.roll); v.advanceRerolled = true; }
        applied.push({ op, unit: u.name, via: String(c.via), roll: Number(c.roll), ...(c.rolledBy ? { rolledBy: c.rolledBy } : {}), allowance: E.allowance(u) });
        break;
      }
      case "advance_cancel": {
        if (!u) fail("unit required");
        E.cancelAdvance(state, u);
        for (const v of mates(u)) { E.removeEffect(state, v, "Advanced"); v.bonus = 0; delete v.advanceRerolled; }
        applied.push({ op, unit: u.name, allowance: E.allowance(u) });
        break;
      }
      case "charge": {
        if (!u) fail("unit required");
        const dice = Array.isArray(c.dice) && c.dice.length === 2 ? c.dice.map(Number) : null, roll = dice ? dice[0] + dice[1] : Number(c.roll);
        if (!(roll >= 2 && roll <= 12) || (dice && dice.some((d) => !(d >= 1 && d <= 6)))) fail("roll 2-12 (or dice: two D6) required");
        if (c.target != null && !E.findUnit(state, c.target)) fail("charge target not found: " + c.target);
        const e = E.rollCharge(state, u, dice || [roll], { target: c.target });
        for (const v of mates(u)) { E.resetOrigin(v, "charge"); v.bonus = roll - Number(v.move || 0); if (e.reachable !== false && !E.hasEffect(v, "Charged")) E.addEffect(state, v, { label: "Charged", expires: "end_of_turn" }); }
        applied.push({ op: "charge", unit: u.name, roll: e.roll, allowance: E.allowance(u), target: e.target, distance: e.distance, reachable: e.reachable,
          ...(e.reachable ? { path: "not checked: the roll beats the straight-line distance, but a legal move must still end within " + E.ENGAGEMENT_RANGE + "″ of the target around terrain and models" } : {}) });
        break;
      }
      case "location":
      case "deploy": {
        if (!u) fail("unit required");
        const action = E.canonicalArrival(c.action); // the content's name for an arrival works too
        const st = u.locationState;
        // While setting up, a unit in reserves or already on the table can be placed (again) too.
        const settingUp = E.deploymentStatus(state).active;
        if (op === "deploy" && st !== "undeployed" && !(settingUp && ["reserves", "deployed"].includes(st))) fail("unit is not undeployed");
        if (action === "embark") {
          const v = unitOf(c.transport_id, fail);
          if (u.vehicle || v.id === u.id || v.side !== u.side || !(v.transport || E.unitKeywords(v).includes("TRANSPORT"))) fail("invalid transport");
          // During deployment, passengers are declared before anything is placed: the unit may be still to place or in
          // reserves, and the transport still to place, in reserves or on the table. Attached leaders ride along.
          const deploying = E.deploymentStatus(state).active;
          if (deploying) {
            if (!["undeployed", "reserves", "deployed"].includes(st)) fail("unit must be on the table, still to place or in reserves");
            if (!["undeployed", "reserves", "deployed"].includes(v.locationState)) fail("transport must be on the table, still to place or in reserves");
          } else if (op === "location" && (st !== "deployed" || v.locationState !== "deployed")) fail("unit and transport must be on the table");
          for (const w of state.units.filter((w) => w.id === u.id || (w.attachedTo === u.id && w.side === u.side && w.locationState === st))) { w.locationState = "embarked"; w.transportId = v.id; }
        } else if (action === "reserves") {
          if (!["deployed", "undeployed"].includes(st)) fail("unit must be on the table or undeployed");
          for (const w of [u, ...E.attachedUnits(state, u, st)]) { w.locationState = "reserves"; delete w.transportId; } // attached leaders go too
        }
        else if (["deploy", "disembark", "drop in", "quick arrival", "deploy reserves"].includes(action)) {
          const need = action === "deploy" ? "undeployed" : action === "disembark" ? "embarked" : "reserves";
          if (st !== need && !(action === "deploy" && settingUp && ["reserves", "deployed"].includes(st))) fail("unit must be " + need);
          if (!Number.isFinite(c.x) || !Number.isFinite(c.y)) fail("x and y required");
          if (Array.isArray(c.models)) { if (c.models.length !== u.models.length) fail("models length mismatch"); u.models = u.models.map((mm, k) => ({ ...mm, x: c.models[k].x, y: c.models[k].y })); }
          const p = { x: c.x, y: c.y, angle: c.rotation ?? u.angle ?? 0 };
          // Attached leaders and support characters arrive with their unit, side by side to its left.
          const riders = E.attachedPositions(state, { ...u, models: u.models }, p, st);
          for (const [w, q] of [[u, p], ...riders.map((r) => [r.unit, r])]) {
            const from = warnings.length;
            if (action === "deploy") {
              const role = E.sideRole(state.setup, w.side), zone = m && role ? E.deploymentZone(m.features, role) : null;
              const ww = E.whollyWithin(w, zone, q.x, q.y, q.angle);
              if (ww === false) warnings.push(w.name + " is not wholly within the " + role + " deployment zone");
              if (ww === null && w === u) warnings.push("Deployment zone unavailable; verify manually");
              const e = E.placementError(state, w, q, { action: "deploy", enemy: -1 });
              if (e) warnings.push(w.name + ": " + e);
            } else {
              const e = E.placementError(state, w, q, { action, disembark: c.disembark ?? E.RULESET.disembark, enemy: c.enemy ?? E.RULESET.reserves.enemyDistance, edge: c.edge ?? E.RULESET.reserves.edgeBand, engage: c.engage ?? E.ENGAGEMENT_RANGE });
              if (e) warnings.push(w.name + ": " + e);
            }
            for (const t of E.terrainMoveIssues(ctx, { ...w, keywords: ["INFANTRY"] }, q.x, q.y, q.angle)) if (t.includes("end")) warnings.push(w.name + ": " + t);
            // An arrival's checks are made again by a later fix_unit (checkPlaced); a deployment's are not all.
            if (action !== "deploy") setUpWarnings.set(String(w.id), warnings.slice(from));
            w.x = q.x; w.y = q.y; w.angle = q.angle; w.locationState = "deployed"; E.markArrival(state, w, action, action === "disembark" ? w.transportId : null); delete w.transportId; delete w.needsEmergencyDisembark;
            if (w !== u) { E.resetOrigin(w); applied.push({ op, unit: w.name, action, status: "deployed", attachedTo: u.name, x: E.round2(q.x), y: E.round2(q.y) }); }
          }
        } else fail("unknown action " + action);
        E.resetOrigin(u);
        applied.push({ op, unit: u.name, action, status: u.locationState });
        break;
      }
      // Attacks resolve together: models brought to 0 wounds are marked slain and stay until removed (remove_slain,
      // or the player removes them; changing phase removes any left). remove_now: true removes them at once.
      case "damage": { if (!u) fail("unit required"); const r = E.applyWounds(state, u, c.wounds, { damage: c.damage, model: c.model, defer: !c.remove_now }); applied.push({ op: "damage", unit: u.name, ...r }); break; }
      case "remove_slain": {
        const list = u ? [u] : state.units.filter((v) => v.models?.some((mm) => mm.slain) && (!c.side || v.side === c.side));
        for (const v of list) applied.push({ op: "remove_slain", unit: v.name, removed: E.removeSlain(state, v).length, destroyed: v.locationState === "destroyed" });
        break;
      }
      case "remove_models": { if (!u) fail("unit required"); const out = Array.isArray(c.model_ids) ? E.removeModelsById(state, u, c.model_ids) : Array.isArray(c.indexes) ? E.removeModels(state, u, c.indexes) : E.removeModelCount(state, u, c.count ?? 1); applied.push({ op: "remove_models", unit: u.name, removed: out.length, remaining: u.models.length }); break; }
      case "destroy": if (!u) fail("unit required"); E.destroyUnit(state, u, { by: c.reason }); applied.push({ op: "destroy", unit: u.name }); break;
      case "restore": if (!u) fail("unit required"); E.restoreUnit(state, u); applied.push({ op: "restore", unit: u.name }); break;
      case "effect": {
        // Add an effect (a quick effect's key, kind and mods come along), or remove one by its id or its label.
        if (!u) fail("unit required");
        if (c.remove) { if (!c.id && !c.label) fail("id or label required"); E.removeEffect(state, u, c.id ?? c.label); }
        else { if (!c.label) fail("label required"); E.addEffect(state, u, { key: c.key, label: c.label, kind: c.kind, expires: c.expires, mods: c.mods, note: c.note ?? c.reason }); }
        applied.push({ op: "effect", unit: u.name, label: c.label ?? c.id, removed: !!c.remove });
        break;
      }
      case "revive_model": if (!u) fail("unit required"); E.reviveModel(state, u); applied.push({ op, unit: u.name, models: u.models.length }); break;
      case "unit_edit": {
        // Wounds per model typed in by hand (null: the datasheet's again); models keep damage taken.
        if (!u) fail("unit required");
        if ("wounds_override" in c) {
          const olds = u.models.map((mm) => E.maxWounds(u, mm)), nw = Number(c.wounds_override) || null;
          u.override = { ...(u.override || {}) }; if (nw) u.override.W = nw; else delete u.override.W;
          if (!Object.keys(u.override).length) delete u.override;
          u.models.forEach((mm, k) => { const W2 = E.maxWounds(u, mm); if (W2) mm.wounds = mm.wounds == null || mm.wounds === olds[k] ? W2 : Math.min(mm.wounds, W2); });
        }
        // The unit's footprint (base or hull size), set by hand for every model.
        if (c.footprint) { u.footprint = { kind: c.footprint.kind || "base", w: Number(c.footprint.w), l: Number(c.footprint.l), set: true }; for (const mm of u.models) delete mm.footprint; }
        // A datasheet linked by hand: the stats it gives are looked up again.
        if (c.datasheet !== undefined) { u.datasheet = c.datasheet; u.wounds = null; u.oc = null; u.keywords = null; }
        // Gear for some of its models ({ models: [model ids], gear: [names] }).
        if (c.gear) E.setModelGear(state, u, c.gear.models, c.gear.gear);
        applied.push({ op, unit: u.name, fields: Object.keys(c).filter((k) => !["op", "type", "unit", "by"].includes(k)) });
        break;
      }
      case "datasheet_fix": {
        // A value on a datasheet corrected for this game (value null: the datasheet's own again).
        const { sheet, part, name, key } = c;
        if (!sheet || !name || !key || !["profiles", "ranged", "melee"].includes(part)) fail("sheet, part, name and key required");
        const fixes = state.datasheetFixes ??= [];
        const at = fixes.findIndex((f) => f.sheet === sheet && f.part === part && f.name === name && f.key === key);
        const was = at >= 0 ? fixes[at].value : (catalog.find((x) => x.slug === sheet)?.[part]?.find((r) => r.name === name)?.[key] ?? null);
        const value = c.value == null ? null : String(c.value);
        if (value == null) { if (at >= 0) fixes.splice(at, 1); }
        else if (at >= 0) fixes[at] = { sheet, part, name, key, value };
        else fixes.push({ sheet, part, name, key, value });
        E.logEntry(state, { kind: "datasheet_fix", sheet, part, name, key, value, was });
        applied.push({ op, sheet, part, name, key, value, was });
        break;
      }
      case "nerve_test": {
        // Two dice against Leadership (ld; null when unknown): logged; failing adds the shaken effect, passing removes it.
        if (!u) fail("unit required");
        const dice = Array.isArray(c.dice) && c.dice.length === 2 ? c.dice.map(Number) : null;
        if (!dice || dice.some((d) => !(d >= 1 && d <= 6))) fail("dice: two D6 required");
        const ld = c.ld == null ? null : Number(c.ld), roll = dice[0] + dice[1], passed = ld == null ? null : roll >= ld;
        // One test for the whole unit (a leader and its bodyguard): the result goes on every member.
        E.logEntry(state, { kind: "nerve", unit: u.id, name: u.name, dice, ld, passed });
        for (const v of E.unitMembers(state, u)) {
          if (passed === true) for (const e of (v.effects || []).filter((x) => x.key === "shaken")) E.removeEffect(state, v, e.id);
          if (passed === false && !E.hasEffect(v, "shaken")) E.addEffect(state, v, E.quickEffects().find((x) => x.key === "shaken"));
        }
        applied.push({ op, unit: u.name, roll, ld, passed });
        break;
      }
      case "attack": {
        // A resolved attack on unit (any member of it): chunks are the damage of each allocation (failed saves, then mortal
        // wounds). The bodyguard takes damage before the characters attached to it, unless precision lets the attacker
        // pick a character. Among the models that may take it, a wounded one takes it first, else the next in order
        // ({unit, mid}, or a bare model id of unit), else the engine's default. Slain models stay marked. hits: [{unit, mid,
        // damage}] instead applies each to exactly that model (the card resolved the saves per allocation group).
        // entry: the attack's log fields (dice, steps); the result (slain, wiped, slainMids, slainModels) is added to it.
        if (!u) fail("unit required");
        const chunks = (c.chunks || []).map(Number).filter((x) => x > 0);
        const order = (c.order || []).map((o) => (o && typeof o === "object" ? { unit: String(o.unit), mid: Number(o.mid) } : { unit: String(u.id), mid: Number(o) }));
        const members = E.unitMembers(state, u), root = E.rootOf(state, u);
        const alive = (v) => v.models.some((mm) => !mm.slain);
        const was = new Set(members.flatMap((v) => v.models.filter((mm) => mm.slain).map((mm) => v.id + ":" + mm.mid)));
        let slain = 0;
        // Exact hits (the card resolved the saves per allocation group): each goes to its model; the excess is lost.
        let hits = Array.isArray(c.hits) ? c.hits.map((h) => ({ unit: String(h?.unit), mid: Number(h?.mid), damage: Number(h?.damage) })).filter((h) => h.damage > 0) : null;
        // Save dice (the AI's attacks): resolved here by allocation group, the target's Auto order, lowest die first.
        let saveRows = null;
        if (Array.isArray(c.saves)) {
          const groups = E.allocationGroups(members.filter((v) => E.isOnTable(v)), E.sheetOf);
          if (!groups?.length) fail("saves need a datasheet with Sv for every model of the target; send chunks instead");
          const dmg = String(c.damage ?? "1").toUpperCase();
          if (!E.parseDice(dmg)) fail("damage must be a number or dice like D3 or D6+1");
          const ignoreOn = E.ignoreWoundsOn(E.sheetOf(u), u) ?? null;
          const res = E.resolveSaves({ groups, order: E.autoOrder(groups), precision: c.precision ? groups.find((g) => g.character)?.id ?? null : null,
            saves: c.saves.map(Number), pen: Math.abs(Number(c.ap) || 0), saveMod: Number(c.save_mod) || 0, set: null, adj: 0, damage: dmg, dChanges: [],
            dLimit: E.RULESET.limits.D, dev: Math.max(0, Number(c.mortal) || 0), damageDice: (c.damage_rolls || []).map(Number), ignoreOn, ignoreDice: (c.ignore_rolls || []).map(Number) });
          if (res.pending?.damage) fail("needs " + res.pending.damage + " more damage_rolls (" + dmg + " per failed save)");
          if (res.pending?.ignore) fail("needs " + res.pending.ignore + " more ignore_rolls (wounds are ignored on " + ignoreOn + "+)");
          hits = res.hits.map((h) => ({ unit: String(h.unit), mid: Number(h.mid), damage: h.damage }));
          saveRows = res.rows.map((x) => ({ die: x.die, group: groups.find((g) => g.id === x.group)?.label ?? null, saved: x.saved }));
        }
        for (const h of hits || []) {
          const v = members.find((x) => String(x.id) === h.unit);
          if (!v || !v.models.some((mm) => mm.mid === h.mid)) fail("hits: no model " + h.unit + ":" + h.mid + " in the unit");
          const k = v.models.findIndex((mm) => mm.mid === h.mid && !mm.slain); // a model slain by an earlier hit takes no more
          if (k >= 0) slain += E.applyWounds(state, v, 1, { damage: h.damage, defer: true, model: k }).slain;
        }
        for (const dmg of hits ? [] : chunks) {
          const guard = members.filter((v) => String(v.id) === root && alive(v));
          const open = (c.precision || !guard.length ? members : guard).filter(alive);
          if (!open.length) break;
          const hurt = open.flatMap((v) => v.models.map((mm, k) => ({ v, k, mm }))).find(({ v, mm }) => !mm.slain && mm.wounds != null && mm.wounds < E.maxWounds(v, mm));
          const chosen = order.map((o) => { const v = open.find((x) => String(x.id) === o.unit), k = v ? v.models.findIndex((mm) => mm.mid === o.mid && !mm.slain) : -1; return k >= 0 ? { v, k } : null; }).find(Boolean);
          // Precision: the attacker's chosen character takes it; otherwise a wounded model goes first.
          const pick = (c.precision ? chosen || hurt : hurt || chosen) || { v: open[0], k: -1 };
          slain += E.applyWounds(state, pick.v, 1, { damage: dmg, defer: true, ...(pick.k >= 0 ? { model: pick.k } : {}) }).slain;
        }
        const slainModels = members.flatMap((v) => v.models.filter((mm) => mm.slain && !was.has(v.id + ":" + mm.mid)).map((mm) => ({ unit: v.id, mid: mm.mid })));
        const slainMids = slainModels.filter((x) => String(x.unit) === String(u.id)).map((x) => x.mid);
        const struck = hits ? hits.length > 0 : chunks.length > 0, wiped = struck && !members.some(alive);
        // The AI's attack (no card entry): what attacked, with what, and the dice, so its log line reads like the app's.
        const own = c.entry ? {} : {
          ...(c.attacker != null ? { attacker: unitOf(c.attacker, fail).id } : {}), ...(c.weapon ? { weapon: String(c.weapon) } : {}),
          target: u.id, melee: !!c.melee,
          ...(saveRows ? { saves: saveRows.map((x) => x.die), failed: saveRows.filter((x) => !x.saved).length } : {}),
          damage: hits ? hits.map((h) => h.damage) : chunks,
        };
        E.logEntry(state, { ...own, ...(c.entry || {}), kind: "attack", slain, ...(hits ? { allocation: hits } : {}), ...(saveRows ? { saveGroups: saveRows } : {}), ...(struck ? { wiped, slainMids, slainModels } : {}) });
        applied.push({ op, unit: u.name, slain, wiped, slainMids, slainModels, ...(saveRows ? { saves: saveRows } : {}) });
        break;
      }
      case "dice": {
        // Dice rolled for no purpose the app knows (a plain D6/2D6/D3, or a batch against a target number): logged only.
        if (!Array.isArray(c.dice) || !c.dice.length) fail("dice required");
        E.logEntry(state, { kind: "dice", dice: c.dice.map(Number), ...(c.need ? { need: Number(c.need) } : {}), ...(c.d3 ? { d3: true } : {}) });
        applied.push({ op, dice: c.dice });
        break;
      }
      case "declare": {
        // Before it is placed, a unit (with its attached leaders) is declared in reserves, back to be placed, or embarked
        // in a transport.
        if (!u) fail("unit required");
        const from = u.locationState;
        if (!["undeployed", "reserves", "embarked"].includes(c.status)) fail("status must be undeployed, reserves or embarked");
        const group = c.status === "reserves" && from !== "undeployed" ? E.attachedGroup(state, u) : state.units.filter((v) => v.id === u.id || (v.attachedTo === u.id && v.side === u.side && v.locationState === from));
        const t = c.status === "embarked" ? unitOf(c.transport, fail) : null;
        for (const v of group) { v.locationState = c.status; if (t) v.transportId = t.id; else delete v.transportId; }
        applied.push({ op, unit: u.name, status: c.status, ...(t ? { transport: t.name } : {}) });
        break;
      }
      case "start_deployment": { if (E.musterActive(state)) fail(MUSTER_FIRST); if (!E.SIDES.includes(c.attacker)) fail("attacker must be " + E.SIDES.join(" or ")); E.startDeployment(state, { attacker: c.attacker, rolloff: c.rolloff ?? null }); applied.push({ op, attacker: c.attacker }); break; }
      case "finish_deployment": { if (E.musterActive(state)) fail(MUSTER_FIRST); if (!E.SIDES.includes(c.firstSide)) fail("firstSide must be " + E.SIDES.join(" or ")); E.finishDeployment(state, { firstSide: c.firstSide, rolloff: c.rolloff }); applied.push({ op, firstSide: c.firstSide }); break; }
      case "roster_import": {
        // An army list already parsed and matched (parsed, plan from E.parseArmyList / E.rosterPlan): units linked or added.
        if (!E.SIDES.includes(c.side)) fail("side must be " + E.SIDES.join(" or "));
        if (E.musterOver(state)) fail(MUSTER_OVER);
        // plan rows name their unit by id and their datasheet by slug (plain JSON); they are resolved in this state.
        const plan = (c.plan || []).map((p) => ({ ...p,
          unit: p.unit == null ? null : E.findUnit(state, typeof p.unit === "object" ? p.unit.id : p.unit) || null,
          sheet: p.sheet == null ? null : catalog.find((x) => x.slug === (typeof p.sheet === "object" ? p.sheet.slug : p.sheet)) || (typeof p.sheet === "object" ? structuredClone(p.sheet) : null) }));
        const res = E.applyRoster(state, c.side, structuredClone(c.parsed), plan, { create: !!c.create });
        applied.push({ op, side: c.side, linked: res.linked.length, created: res.created.map((x) => x.id), skipped: res.skipped });
        break;
      }
      case "terrain": {
        // Obstacles drawn on the table: add one ({kind, polygon}), or remove one by id ("last": the latest).
        state.obstacles ??= [];
        if (c.add) { if (!Array.isArray(c.add.polygon) || c.add.polygon.length < 3) fail("polygon of 3+ points required"); state.obstacles.push({ id: c.add.id ?? "ob" + state.obstacles.length.toString(36) + Date.now().toString(36), kind: c.add.kind || "solid", polygon: c.add.polygon }); }
        else if (c.remove === "last") state.obstacles.pop();
        else if (c.remove != null) state.obstacles = state.obstacles.filter((o) => o.id !== c.remove);
        else fail("add or remove required");
        applied.push({ op, obstacles: state.obstacles.length });
        break;
      }
      case "layout": { if (E.musterOver(state)) fail(MUSTER_OVER); if (c.map_id) state.map_id = c.map_id; else delete state.map_id; applied.push({ op, map_id: c.map_id || null }); break; } // no map: a plain board
      case "player_setup": {
        // A player's detachment, role, disposition, or army name (null clears it).
        if (!E.SIDES.includes(c.side)) fail("side must be " + E.SIDES.join(" or "));
        if (E.musterOver(state) && ["detachment", "disposition", "name"].some((k) => k in c)) fail(MUSTER_OVER);
        const patch = {};
        for (const k of ["detachment", "role", "disposition"]) if (k in c) patch[k] = c[k];
        if (Object.keys(patch).length) E.setPlayerSetup(state, c.side, patch);
        if ("name" in c) { state.setup ??= {}; state.setup.names ??= {}; if (c.name) state.setup.names[c.side] = String(c.name); else delete state.setup.names[c.side]; }
        applied.push({ op, side: c.side, ...patch, ...("name" in c ? { name: c.name } : {}) });
        break;
      }
      case "muster_map": {
        if (!E.musterActive(state)) fail("the map is chosen during Muster");
        const cur = state.setup.muster.map;
        if (cur?.how === "preset") fail("this game's map is preset");
        const id = c.map_id ?? null;
        if (!["rolled", "picked"].includes(c.how)) fail("how must be rolled or picked");
        let rec = { id, how: c.how };
        if (c.how === "rolled") {
          const options = Array.isArray(c.options) ? c.options.map(String) : [];
          if (![1, 2, 3].includes(Number(c.roll))) fail("roll must be 1, 2 or 3");
          if (options[Number(c.roll) - 1] !== id) fail("the roll doesn't give that map");
          rec = { id, how: "rolled", roll: Number(c.roll), options };
        }
        if (id) state.map_id = id; else delete state.map_id;
        state.setup.muster.map = rec;
        applied.push({ op, map_id: id, how: c.how });
        break;
      }
      case "muster_clear_army": {
        // During Muster a side can change its mind: its army list, its units and what the list set (detachment,
        // disposition) go, so another army can be brought in their place.
        if (!E.musterActive(state)) fail("an army is changed during Muster");
        if (!E.SIDES.includes(c.side)) fail("side must be " + E.SIDES.join(" or "));
        const gone = (state.units || []).filter((u) => u.side === c.side).map((u) => u.id);
        state.units = (state.units || []).filter((u) => u.side !== c.side);
        if (state.rosters) delete state.rosters[c.side];
        E.setPlayerSetup(state, c.side, { detachment: null, disposition: null });
        applied.push({ op, side: c.side, removed: gone });
        break;
      }
      case "muster_done": {
        if (!E.musterActive(state)) fail("Muster is not in progress");
        const st = E.musterStatus(state, []);
        if (!st.armies.p1 || !st.armies.p2) fail("both sides need an army");
        if (!st.map) fail("the map is not chosen");
        E.logEntry(state, { kind: "muster", map: st.map, armies: { p1: state.rosters.p1.name, p2: state.rosters.p2.name } }); // logged while still in Muster, so it carries that stage
        state.setup.muster.done = true;
        applied.push({ op });
        break;
      }
      case "score": {
        if (c.mission) {
          const sc = E.setCondition(state, c.side, c.round || state.turn.round, { kind: c.kind === "secondary" ? "secondary" : "primary", mission: c.mission, index: c.index ?? 0, vp: c.vp, n: c.n ?? 1, label: c.reason });
          applied.push({ op: "score", side: c.side, mission: c.mission, primary: sc.primary, secondary: sc.secondary, total: E.vpTotal(sc) });
        } else applied.push({ op: "score", ...E.addVP(state, c.side, c.kind || "primary", c.delta, c.reason) });
        break;
      }
      case "cp": {
        // A change to a side's CP with its reason. key names a rule's occasion (from commandCpOffers): it is recorded,
        // so the same occasion is never applied twice, whoever applies it. gain: true on a negative change undoes a gain.
        if (!E.SIDES.includes(c.side)) fail("side required");
        if (!Number.isFinite(Number(c.delta)) || !Number(c.delta)) fail("delta required");
        const sc = state.score[c.side];
        // A take-back (negative, gain: true) with a key undoes that occasion: the key is dropped, so it is offered again.
        const takeBack = Number(c.delta) < 0 && c.gain === true, key = c.key != null ? String(c.key) : null;
        if (key && !takeBack && (sc.cpRulesApplied || []).includes(key)) fail("already applied: " + key);
        // A take-back of an earlier round's occasion is a plain change: it doesn't lower this round's gained.
        const keyRound = /^(\d+)\//.exec(String(key || ""))?.[1]; // offer keys start with their round; other keys belong to this round
        const earlier = takeBack && keyRound != null && Number(keyRound) !== Number(E.moment(state).round);
        const r = E.cpChange(state, c.side, Number(c.delta), { reason: c.reason || c.rule || "manual", source: c.source || (c.rule ? "rule" : "manual"), rule: c.rule, ...(earlier ? { gain: false } : c.gain != null ? { gain: !!c.gain } : {}) });
        if (key && takeBack) sc.cpRulesApplied = (sc.cpRulesApplied || []).filter((k) => k !== key);
        else if (key) (sc.cpRulesApplied ??= []).push(key);
        applied.push({ op: "cp", side: c.side, delta: Number(c.delta), ...r, ...(c.key != null ? { key: String(c.key) } : {}) });
        break;
      }
      case "phase": {
        if (E.musterActive(state)) fail(MUSTER_FIRST);
        // to: "next" advances (effects expire, CP is gained); otherwise the turn marker is set (reopen: a finished game resumes).
        if (c.visit) { E.visitPhase(state, { round: c.round, active: c.active, phase: c.to || c.phase }); applied.push({ op: "phase", to: { ...state.turn }, visit: true }); }
        else if (c.return) { const was = !!state.turn?.visit; E.returnFromVisit(state); applied.push({ op: "phase", to: { ...state.turn }, returned: was }); }
        else if (isPhaseAdvance(c)) {
          if (!state.turn?.started && !(state.units || []).some(E.isOnTable)) fail("Nothing is on the table yet: deploy (or place) units before the battle starts");
          const r = E.advancePhase(state); applied.push({ op: "phase", to: r.to, prompts: r.prompts, expired: r.expired, gameOver: r.gameOver, ...(r.returned ? { returned: true } : {}) }); }
        else { if (c.reopen && state.turn) delete state.turn.over; E.setPhase(state, { round: c.round, active: c.active, phase: c.to || c.phase }); if (c.started) state.turn.started = true; applied.push({ op: "phase", to: { ...state.turn } }); }
        break;
      }
      case "stratagem": {
        if (!c.side || !c.name || !(Number(c.cp) >= 0)) fail("side, name and cp required");
        const e = E.useStratagem(state, c.side, { name: String(c.name), cp: Number(c.cp) }, u || undefined);
        applied.push({ op: "stratagem", side: c.side, name: e.name, unit: e.unitName, cp: e.cpTo });
        break;
      }
      case "secondary": {
        // Draw or choose a card, mark it done, or discard it (remove). Names and fixed use come from the mission catalog.
        if (!c.side) fail("side required");
        if (!Array.isArray(world.secondaries)) fail("the secondary mission catalog is needed (world.secondaries)");
        const card = world.secondaries.find((x) => String(x.mission_name).toLowerCase() === String(c.name || "").trim().toLowerCase());
        if (!card) fail("unknown secondary mission: " + c.name + " (see list_secondary_missions)");
        if (!c.remove && c.mode === "fixed" && !card.fixed_available) fail(card.mission_name + " can't be held as a fixed mission");
        const e = E.setSecondary(state, c.side, { name: card.mission_name, mode: c.mode, done: c.done, discard: c.discard, remove: c.remove });
        applied.push({ op: "secondary", side: c.side, name: card.mission_name, action: e?.action || "unchanged", active: state.score[c.side].secondaries.map((x) => x.name + (x.done ? " ✓" : "")),
          ...(e?.cp != null ? { cp: e.cp } : {}), ...(e?.capped ? { capped: true } : {}), ...(e?.notEndOfTurn ? { notEndOfTurn: true } : {}) });
        break;
      }
      case "set": {
        if (!u) fail("unit required");
        const f = c.fields || {};
        for (const k of ["wounds", "oc", "move", "datasheet", "keywords", "loadout"]) if (f[k] !== undefined) u[k] = f[k];
        if (f.wounds) { u.override = { ...(u.override || {}), W: Number(f.wounds) }; u.models.forEach((mm) => { if (mm.wounds == null || mm.wounds > f.wounds) mm.wounds = Number(f.wounds); }); }
        applied.push({ op: "set", unit: u.name, fields: Object.keys(f) });
        break;
      }
      default: fail("unknown op");
    }
    // A rolled map stands for the two dispositions it was rolled from: when either changes during Muster (an army
    // taken off or brought, a disposition chosen), the map goes and is rolled again. A preset or picked map stays.
    if (dispositions && state.setup?.muster?.map?.how === "rolled" && musterDispositions(state) !== dispositions) {
      delete state.setup.muster.map; delete state.map_id;
      applied.push({ op: "muster_map", map_id: null, dropped: true });
    }
  }
  for (const [a, b] of memberPairs.values()) {
    const u = E.findUnit(state, a), v = E.findUnit(state, b);
    if (u && v && E.isOnTable(u) && E.isOnTable(v) && overlap(u, v)) warnings.push(u.name + " overlaps " + v.name);
  }
  for (const r of touched) { const u = state.units.find((v) => String(v.id) === r); if (u) { const c = E.coherency(state, u); if (!c.ok) warnings.push(E.unitMembers(state, u).map((v) => v.name).join(" + ") + " coherency: " + c.issues.join("; ")); } } // one warning per attached unit
  return { state, events: (state.log || []).slice(logBefore), warnings: [...new Set(warnings)], applied };
}
