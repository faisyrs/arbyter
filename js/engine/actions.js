// Engine module: actions. Every change to a game is an action applied here, by the app and by AI players alike.
// apply(state, action, world) → { state, events, warnings, applied }: pure (the input is cloned, never changed) and
// synchronous. world carries what lives outside the game state: { map, terrain, secondaries } — the battlefield map
// with its features, the terrain context built from them (made from map when absent), and the secondary-mission
// catalog rows. An invalid action throws an Error naming it: "#<n> <type> <unit>: <reason>".
import * as E from "../engine.js";

/** The action vocabulary (canonical names). `op` is accepted for `type`. */
export const ACTION_TYPES = ["move", "pile_in", "consolidate", "advance", "charge", "location", "deploy", "damage",
  "remove_slain", "remove_models", "destroy", "restore", "effect", "score", "phase", "stratagem", "secondary", "set",
  "revive_model", "unit_edit", "nerve_test", "player_setup"];

const typeOf = (a) => a?.type ?? a?.op;
/** What is wrong with an action's shape, or null. */
export function validateAction(a) {
  if (!a || typeof a !== "object" || Array.isArray(a)) return "an action is an object";
  const t = typeOf(a);
  if (!ACTION_TYPES.includes(t)) return "unknown action " + t;
  return null;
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
  const unitOf = (ref, fail) => E.findUnit(state, ref) || fail("Unit not found: " + ref);
  /** Move a deployed unit to x/y (and optional per-model offsets), counting it against its current allowance. */
  const relocate = (u, c, op, fail) => {
    if (u.locationState !== "deployed") fail("unit is off-board; use location");
    if (!Number.isFinite(c.x) || !Number.isFinite(c.y)) fail("x and y required");
    if (!u.origin || u.origin.models?.length !== u.models.length) E.resetOrigin(u);
    const angle = c.rotation ?? u.angle ?? 0;
    for (const t of E.terrainMoveIssues(ctx, u, c.x, c.y, angle)) warnings.push(u.name + ": " + t);
    u.x = c.x; u.y = c.y; u.angle = angle;
    if (Array.isArray(c.models)) { if (c.models.length !== u.models.length) fail("models length mismatch"); u.models.forEach((mm, k) => { if (Number.isFinite(c.models[k].x)) mm.x = c.models[k].x; if (Number.isFinite(c.models[k].y)) mm.y = c.models[k].y; }); }
    // During deployment a unit is repositioned, not moved: no movement budget, but it must still be a legal set-up.
    const deploying = op === "move" && E.deploymentStatus(state).active;
    const used = deploying ? 0 : E.measureOrigin(u), allow = E.allowance(u);
    if (deploying) {
      const role = E.sideRole(state.setup, u.side), zone = m && role ? E.deploymentZone(m.features, role) : null;
      for (const t of E.deploymentIssues(state, u, zone, { coherent: false })) warnings.push(u.name + ": " + t);
      E.resetOrigin(u);
    } else if (allow != null && used > allow + 1e-6) { /* no allowance (Move "-", e.g. AIRCRAFT): no check */ const t = u.name + " moves " + used.toFixed(2) + "″ > allowance " + allow.toFixed(2) + "″"; if (opts.allow_overrun) warnings.push(t); else fail(t); }
    if (u.vehicle) u.trail = [[u.origin.x, u.origin.y], [u.x, u.y]];
    const W = Number(state.board.width), H = Number(state.board.height);
    if (E.modelPolygons(u).flat().some(([x, y]) => x < 0 || x > W || y < 0 || y > H)) fail("model off the battlefield");
    for (const v of state.units) if (v.id !== u.id && E.isOnTable(v)) for (const pa of E.modelPolygons(u)) for (const pb of E.modelPolygons(v)) if (E.polyDistance(pa, pb) < E.EPS) { warnings.push(u.name + " overlaps " + v.name); break; }
    for (const v of state.units) if (v.side !== u.side && E.isOnTable(v) && E.unitDistance(u, v) < E.ENGAGEMENT_RANGE && state.turn.phase === "movement") warnings.push(u.name + " ends within " + E.ENGAGEMENT_RANGE + "″ of " + v.name + " (engagement range)");
    touched.add(E.rootOf(state, u));
    applied.push({ op, unit: u.name, moved: E.round2(used), allowance: allow == null ? "no limit" : E.round2(allow) });
  };
  // The journal: every action applied since the last save, each { action, by, at }; a saved revision's journal is the
  // list of actions that produced it.
  if (!Array.isArray(state.journal)) state.journal = [];
  const at = opts.at ?? new Date().toISOString();
  for (const [i, c0] of actions.entries()) {
    const op = typeOf(c0), c = { ...c0, op };
    const { op: _legacy, by: actionBy, ...rest } = c0 || {};
    state.journal.push({ action: { type: op, ...rest, type: op }, by: actionBy ?? opts.by ?? "player", at });
    const where = "#" + (i + 1) + " " + op + (c.unit != null ? " " + c.unit : "");
    const fail = (t) => { throw Error(where + ": " + t); };
    const bad = validateAction(c0);
    if (bad) fail(bad);
    const u = c.unit != null ? unitOf(c.unit, fail) : null;
    switch (op) {
      case "move": if (!u) fail("unit required"); relocate(u, c, "move", fail); break;
      case "pile_in": case "consolidate": {
        if (!u) fail("unit required");
        if (u.locationState !== "deployed") fail("unit is off-board");
        E.startPileIn(state, u, op);
        if (c.x != null || c.y != null || c.rotation != null || Array.isArray(c.models)) relocate(u, { ...c, x: c.x ?? u.x, y: c.y ?? u.y }, op, fail);
        else applied.push({ op, unit: u.name, allowance: E.allowance(u) });
        break;
      }
      case "advance": if (!u) fail("unit required"); if (!(c.roll >= 1 && c.roll <= 6)) fail("roll 1-6 required"); E.rollAdvance(state, u, c.roll); applied.push({ op: "advance", unit: u.name, allowance: E.allowance(u) }); break;
      case "charge": {
        if (!u) fail("unit required");
        const dice = Array.isArray(c.dice) && c.dice.length === 2 ? c.dice.map(Number) : null, roll = dice ? dice[0] + dice[1] : Number(c.roll);
        if (!(roll >= 2 && roll <= 12) || (dice && dice.some((d) => !(d >= 1 && d <= 6)))) fail("roll 2-12 (or dice: two D6) required");
        if (c.target != null && !E.findUnit(state, c.target)) fail("charge target not found: " + c.target);
        const e = E.rollCharge(state, u, dice || [roll], { target: c.target });
        applied.push({ op: "charge", unit: u.name, roll: e.roll, allowance: E.allowance(u), target: e.target, distance: e.distance, reachable: e.reachable });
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
            if (action === "deploy") {
              const role = E.sideRole(state.setup, w.side), zone = m && role ? E.deploymentZone(m.features, role) : null;
              const ww = E.whollyWithin(w, zone, q.x, q.y, q.angle);
              if (ww === false) warnings.push(w.name + " is not wholly within the " + role + " deployment zone");
              if (ww === null && w === u) warnings.push("Deployment zone unavailable; verify manually");
              const e = E.placementError(state, w, q, { action: "deploy", enemy: -1 });
              if (e) warnings.push(w.name + ": " + e);
            } else {
              const e = E.placementError(state, w, q, { action, disembark: c.disembark ?? 3, enemy: c.enemy ?? 8, edge: c.edge ?? 6, engage: c.engage ?? E.ENGAGEMENT_RANGE });
              if (e) warnings.push(w.name + ": " + e);
            }
            for (const t of E.terrainMoveIssues(ctx, { ...w, keywords: ["INFANTRY"] }, q.x, q.y, q.angle)) if (t.includes("end")) warnings.push(w.name + ": " + t);
            w.x = q.x; w.y = q.y; w.angle = q.angle; w.locationState = "deployed"; w.arrivalMethod = action; delete w.transportId; delete w.needsEmergencyDisembark;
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
        applied.push({ op, unit: u.name, fields: Object.keys(c).filter((k) => !["op", "type", "unit", "by"].includes(k)) });
        break;
      }
      case "nerve_test": {
        // Two dice against Leadership (ld; null when unknown): logged; failing adds the shaken effect, passing removes it.
        if (!u) fail("unit required");
        const dice = Array.isArray(c.dice) && c.dice.length === 2 ? c.dice.map(Number) : null;
        if (!dice || dice.some((d) => !(d >= 1 && d <= 6))) fail("dice: two D6 required");
        const ld = c.ld == null ? null : Number(c.ld), roll = dice[0] + dice[1], passed = ld == null ? null : roll >= ld;
        E.logEntry(state, { kind: "nerve", unit: u.id, name: u.name, dice, ld, passed });
        if (passed === true) for (const e of (u.effects || []).filter((x) => x.key === "shaken")) E.removeEffect(state, u, e.id);
        if (passed === false && !E.hasEffect(u, "shaken")) E.addEffect(state, u, E.quickEffects().find((x) => x.key === "shaken"));
        applied.push({ op, unit: u.name, roll, ld, passed });
        break;
      }
      case "player_setup": {
        // A player's detachment, role, disposition, or army name (null clears it).
        if (!E.SIDES.includes(c.side)) fail("side must be " + E.SIDES.join(" or "));
        const patch = {};
        for (const k of ["detachment", "role", "disposition"]) if (k in c) patch[k] = c[k];
        if (Object.keys(patch).length) E.setPlayerSetup(state, c.side, patch);
        if ("name" in c) { state.setup ??= {}; state.setup.names ??= {}; if (c.name) state.setup.names[c.side] = String(c.name); else delete state.setup.names[c.side]; }
        applied.push({ op, side: c.side, ...patch, ...("name" in c ? { name: c.name } : {}) });
        break;
      }
      case "score": {
        if (c.mission) {
          const sc = E.setCondition(state, c.side, c.round || state.turn.round, { kind: c.kind === "secondary" ? "secondary" : "primary", mission: c.mission, index: c.index ?? 0, vp: c.vp, n: c.n ?? 1, label: c.reason });
          applied.push({ op: "score", side: c.side, mission: c.mission, primary: sc.primary, secondary: sc.secondary, total: E.vpTotal(sc) });
        } else applied.push({ op: "score", ...E.addVP(state, c.side, c.kind || "primary", c.delta, c.reason) });
        break;
      }
      case "phase": {
        // to: "next" advances (effects expire, CP is gained); otherwise the turn marker is set (reopen: a finished game resumes).
        if (c.to === "next" || (!c.to && !c.phase && c.round == null)) { const r = E.advancePhase(state); applied.push({ op: "phase", to: r.to, prompts: r.prompts, expired: r.expired, gameOver: r.gameOver }); }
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
        applied.push({ op: "secondary", side: c.side, name: card.mission_name, action: e?.action || "unchanged", active: state.score[c.side].secondaries.map((x) => x.name + (x.done ? " ✓" : "")) });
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
  }
  for (const r of touched) { const u = state.units.find((v) => String(v.id) === r); if (u) { const c = E.coherency(state, u); if (!c.ok) warnings.push(u.name + " coherency: " + c.issues.join("; ")); } }
  return { state, events: (state.log || []).slice(logBefore), warnings: [...new Set(warnings)], applied };
}
