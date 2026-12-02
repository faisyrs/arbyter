// The one place the card's modules reach outside themselves: the inline page script's globals (index.html) and the
// HUD's own state and functions (js/hud.js). Everything here is read when called, never captured, so a value the page
// or the HUD replaces later (window.render, the units array, the content once it loads) is always the current one.

/* ---------- the inline page script ----------
   Its top-level let/const names are visible to module code by bare name but are not window properties; its function
   declarations are window properties, and the HUD replaces some of them (render), so those are looked up per call. */
const getUnits = () => units;
const getCanvas = () => canvas;
const getCtx = () => ctx;
const getSession = () => cloudSession;
export { getUnits as units, getCanvas as canvas, getCtx as ctx, getSession as session };
export const cloudRequest = (...a) => globalThis.cloudRequest(...a);
export const render = (...a) => globalThis.render(...a);
export const snap = (...a) => globalThis.snap(...a);
export const pt = (...a) => globalThis.pt(...a);

/* ---------- the HUD ----------
   js/hud.js connects once, as it starts, with a function for each value it owns. */
let hud = null;
export function connect(api) { hud = api; }
export const gs = (...a) => hud.gs(...a);
export const act = (...a) => hud.act(...a);
export const commit = (...a) => hud.commit(...a);
export const sheetFor = (...a) => hud.sheetFor(...a);
export const membersOf = (...a) => hud.membersOf(...a);
export const unitById = (...a) => hud.unitById(...a);
export const unitTitle = (...a) => hud.unitTitle(...a);
export const visTo = (...a) => hud.visTo(...a);
export const factionOf = (...a) => hud.factionOf(...a);
export const loadRules = (...a) => hud.loadRules(...a);
export const loadStrats = (...a) => hud.loadStrats(...a);
export const logDice = (...a) => hud.logDice(...a);
export const cinemaFinale = (...a) => hud.cinemaFinale(...a);
export const openShootCard = (...a) => hud.openShootCard(...a);
export const openFightCard = (...a) => hud.openFightCard(...a);
export const groupOf = (...a) => hud.groupOf(...a);
export const terrain = (...a) => hud.terrain(...a);
// The attacking unit has finished: it is marked as having shot (or fought) and its targets are cleared.
export const finishUnit = (...a) => hud.finishUnit(...a);
// Pick new targets on the board for a unit.
export const enterTargeting = (...a) => hud.enterTargeting(...a);
// The HUD's state, as it is now: the rules and stratagem content (null until loaded), the unit firing ({ id, targets }
// or null) and the replay (null unless one is open).
export const rules = () => hud.rules();
export const strats = () => hud.strats();
export const shooter = () => hud.shooter();
export const replay = () => hud.replay();
export const openSheet = (...a) => hud.openSheet(...a);
export const SIDE_COLOR = new Proxy({}, { get: (_, k) => hud.sideColor()[k] });
