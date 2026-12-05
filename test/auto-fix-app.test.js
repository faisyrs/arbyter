// Releasing a move tidies the unit: the app asks the engine (E.tidyUnit), keeping the models the player moved, and
// applies the answer through the fix_unit action, unless Ctrl is held or the setting is off.
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { autoFixPlan } from "../js/ui/autoFix.js";

const on = { ctrl: false, enabled: true, allowed: true };

test("skips when Ctrl is held", () => {
  assert.deepEqual(autoFixPlan({ ...on, ctrl: true, result: { nudged: 2, positions: [] } }), { apply: false, message: null });
});

test("skips when the setting is off", () => {
  assert.deepEqual(autoFixPlan({ ...on, enabled: false, result: { nudged: 2, positions: [] } }), { apply: false, message: null });
});

test("skips when not allowed", () => {
  assert.deepEqual(autoFixPlan({ ...on, allowed: false, result: { nudged: 2, positions: [] } }), { apply: false, message: null });
});

test("skips when there is no full solution (result null)", () => {
  assert.deepEqual(autoFixPlan({ ...on, result: null }), { apply: false, message: null });
});

test("applies and says how many models moved", () => {
  assert.deepEqual(autoFixPlan({ ...on, result: { nudged: 2, positions: [] } }), { apply: true, message: "Tidied: 2 models nudged" });
  assert.deepEqual(autoFixPlan({ ...on, result: { nudged: 1, positions: [] } }), { apply: true, message: "Tidied: 1 model nudged" });
});

const hudText = () => readFileSync(new URL("../js/hud.js", import.meta.url), "utf8");
const pageText = () => readFileSync(new URL("../index.html", import.meta.url), "utf8");
/** The source of one function (or assignment) from `start` to the brace that closes its body. */
function sourceOf(text, start) {
  const i = text.indexOf(start);
  assert.ok(i >= 0, "found " + start);
  let k = text.indexOf("(", i), depth = 0;
  for (let j = k; j < text.length; j++) {
    if (text[j] === "(") depth++;
    else if (text[j] === ")" && --depth === 0) { k = text.indexOf("{", j); break; }
  }
  for (let j = k; j < text.length; j++) {
    if (text[j] === "{") depth++;
    else if (text[j] === "}" && --depth === 0) return text.slice(i, j + 1);
  }
  throw Error("unclosed " + start);
}

test("releasing a drag that moved something asks for the tidy, and Ctrl on release skips it", () => {
  const page = pageText();
  const settle = sourceOf(page, "function settleDrag(");
  assert.match(settle, /window\.autoFix\?\.\(drag\)/, "settleDrag calls window.autoFix");
  const up = page.slice(page.indexOf("canvas.addEventListener('pointerup'"));
  const handler = up.slice(0, up.indexOf("canvas.addEventListener('pointercancel'"));
  assert.match(handler, /drag\.skipFix\s*=\s*e\.ctrlKey\s*\|\|\s*e\.metaKey/, "pointerup records Ctrl");
  assert.ok(handler.indexOf("skipFix") < handler.indexOf("settleDrag()"), "before the drag settles");
  assert.match(page, /id="tidyMoves" type="checkbox" checked/, "the setting, on by default");
});

/** window.autoFix with stubs; `answer` is what the engine's tidyUnit returns. */
function autoFixWith(answer, { canDrag = true, deploying = false, enabled = true, notice = null, placing = false, actError = null } = {}) {
  const calls = [], toasts = [];
  const lead = { id: 7, name: "Crew7", locationState: "deployed", placing, models: [{ mid: 1 }, { mid: 2 }, {}] };
  const leader = { id: 9, name: "Boss9", locationState: "deployed", models: [{ mid: 4 }] };
  const vars = {
    window: { canDrag: () => canDrag }, replay: null, warnZones: () => "zones", gs: () => ({}), terrain: () => ({ ctx: 1 }),
    unitRules: () => [], unitById: (id) => [lead, leader].find((v) => v.id === id), membersOf: () => [lead, leader],
    snap: () => calls.push(["snap"]), act: (a) => { calls.push(["act", a]); if (actError) throw actError; }, history: { pop: () => calls.push(["pop"]) }, measureOrigin: (v) => calls.push(["measure", v.id]),
    commit: (...a) => calls.push(["commit", ...a]), undoAction: () => calls.push(["undo"]),
    toast: (t, ms, action) => toasts.push({ t, action }), moveRules: { notice: () => notice }, tidyMovesOn: () => enabled, autoFixPlan,
    E: { deploymentStatus: () => ({ active: deploying }), tidyUnit: (st, id, ctx, opts) => { calls.push(["tidy", id, ctx, [...opts.keep].sort(), opts.zoneOf, typeof opts.rulesOf]); return answer; } },
  };
  const fix = new Function(...Object.keys(vars), sourceOf(hudText(), "window.autoFix = ") + ";\nreturn window.autoFix;")(...Object.values(vars));
  return { fix, calls, toasts };
}
const positions = [{ unit: 7, mid: 2, x: 3, y: 4 }];

test("a tidied model drag keeps the dragged model, applies the tidy as its own undo step, and offers Undo", () => {
  const { fix, calls, toasts } = autoFixWith({ nudged: 1, positions });
  fix({ type: "move", id: 7, modelIndex: 2 });
  assert.deepEqual(calls[0], ["tidy", 7, { ctx: 1 }, ["7:3"], "zones", "function"], "the dragged model (index + 1 without a mid)");
  assert.deepEqual(calls.slice(1), [["snap"], ["act", { type: "fix_unit", unit: 7, positions }], ["measure", 7], ["measure", 9]], "no save of its own: the drag's save takes it");
  assert.equal(toasts.length, 1);
  assert.equal(toasts[0].t, "Tidied: 1 model nudged");
  assert.equal(toasts[0].action.label, "Undo");
  toasts[0].action.run();
  assert.deepEqual(calls.at(-1), ["undo"]);
});

test("a whole-unit drag keeps every model of the unit and its attached units", () => {
  const { fix, calls } = autoFixWith({ nudged: 2, positions });
  fix({ type: "move", id: 7, modelIndex: -1 });
  assert.deepEqual(calls[0][3], ["7:1", "7:2", "7:3", "9:4"]);
});

test("auto-fix leaves the board alone with Ctrl, the setting off, no solution, rules loading, during deployment or on a unit that may not move", () => {
  const nothing = (opts, drag = {}, answer = { nudged: 1, positions }) => {
    const { fix, calls, toasts } = autoFixWith(answer, opts);
    fix({ type: "move", id: 7, modelIndex: 0, ...drag });
    assert.ok(!calls.some((c) => c[0] === "snap" || c[0] === "act" || c[0] === "commit"), JSON.stringify(opts));
    assert.equal(toasts.length, 0, "silently");
  };
  nothing({}, { skipFix: true });
  nothing({ enabled: false });
  nothing({}, {}, null);
  nothing({ notice: "Loading rules…" });
  nothing({ deploying: true });
  nothing({ canDrag: false });
  nothing({ placing: true }); // a placement stays local until it is confirmed: no fix_unit in the journal to outlive a Cancel
});

test("a tidy the engine refuses is undone and reported, not swallowed", () => {
  const { fix, calls, toasts } = autoFixWith({ nudged: 1, positions }, { actError: Error("#7 fix_unit Crew7: positions required") });
  fix({ type: "move", id: 7, modelIndex: 0 });
  assert.deepEqual(calls.slice(1), [["snap"], ["act", { type: "fix_unit", unit: 7, positions }], ["pop"]], "the snapshot comes off; nothing measured");
  assert.deepEqual(toasts.map((t) => t.t), ["Couldn't tidy Crew7: positions required"]);
});

test("a tidy refused because the rules are loading leaves the notice to the rules gate", () => {
  const { fix, calls, toasts } = autoFixWith({ nudged: 1, positions }, { actError: Object.assign(Error("Loading rules…"), { rulesLocked: true }) });
  fix({ type: "move", id: 7, modelIndex: 0 });
  assert.deepEqual(calls.slice(1).map((c) => c[0]), ["snap", "act"]);
  assert.equal(toasts.length, 0);
});
