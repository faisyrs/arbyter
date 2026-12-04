// The unit menu's Fix Unit: the app asks the engine (E.fixUnit) and applies its answer through the fix_unit action.
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";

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
const bind = (src, ret, vars) => new Function(...Object.keys(vars), src + ";\nreturn " + ret + ";")(...Object.values(vars));

/** window.fixUnit with stubs; `answer` is what the engine's fixUnit returns. */
function fixUnitWith(answer, { refused = false } = {}) {
  const calls = [], u = { id: 7, name: "Crew7", locationState: "deployed" };
  const sheets = [];
  const vars = {
    window: {}, replay: null, refuseMove: () => refused, gs: () => ({}), terrain: () => ({ ctx: 1 }), unitRules: () => [], unitById: () => u,
    membersOf: () => [u], snap: () => calls.push(["snap"]), act: (a) => calls.push(["act", a]), history: [], measureOrigin: () => {},
    commit: (action, why) => calls.push(["commit", action, why]), toast: (t) => calls.push(["toast", t]),
    E: { fixUnit: (st, id, ctx, opts) => { calls.push(["fixUnit", id, ctx, typeof opts.rulesOf]); return answer; } },
    el: (tag, attrs, ...kids) => ({ tag, attrs, kids: kids.flat() }),
    btn: (label, fn) => ({ label, fn }),
    sheet: (title, build) => { const body = { kids: [], append: (...k) => body.kids.push(...k) }, d = { closed: false, close() { this.closed = true; } }; build(body, () => {}, d); sheets.push({ title, body, d }); return d; },
  };
  const fix = bind(sourceOf(hudText(), "window.fixUnit = "), "window.fixUnit", vars);
  return { fix, calls, sheets, u };
}
const buttons = (node, out = []) => { if (node?.fn) out.push(node); for (const k of node?.kids || []) buttons(k, out); return out; };

test("Fix Unit with a full solution applies it as one action and saves", () => {
  const positions = [{ unit: 7, mid: 1, x: 3, y: 4 }];
  const { fix, calls, sheets, u } = fixUnitWith({ ok: true, positions, issues: [] });
  fix(u);
  assert.deepEqual(calls[0], ["fixUnit", 7, { ctx: 1 }, "function"], "the table's terrain and the unit's rules");
  assert.deepEqual(calls.slice(1), [["snap"], ["act", { type: "fix_unit", unit: 7, positions }], ["commit", "move", "Fix Unit · Crew7"]]);
  assert.equal(sheets.length, 0);
});

test("Fix Unit without a full solution lists the problems; Keep best try applies it, Reset leaves the unit", () => {
  const positions = [{ unit: 7, mid: 1, x: 3, y: 4 }], issues = [{ text: "Crew7 model #1: overlaps Crew7 model #2", unit: 7, mid: 1 }];
  let { fix, calls, sheets, u } = fixUnitWith({ ok: false, positions, issues });
  fix(u);
  assert.equal(sheets.length, 1);
  assert.equal(sheets[0].title, "Fix Unit can't find a full solution");
  assert.match(JSON.stringify(sheets[0].body.kids), /overlaps Crew7 model #2/);
  assert.ok(!calls.some((c) => c[0] === "act"), "nothing applied before a choice");
  const [keep, reset] = buttons({ kids: sheets[0].body.kids });
  assert.deepEqual([keep.label, reset.label], ["Keep best try", "Reset"]);
  keep.fn();
  assert.ok(sheets[0].d.closed);
  assert.deepEqual(calls.filter((c) => c[0] !== "fixUnit"), [["snap"], ["act", { type: "fix_unit", unit: 7, positions }], ["commit", "move", "Fix Unit best try · Crew7"]]);
  ({ fix, calls, sheets, u } = fixUnitWith({ ok: false, positions, issues }));
  fix(u);
  buttons({ kids: sheets[0].body.kids })[1].fn();
  assert.ok(sheets[0].d.closed);
  assert.ok(!calls.some((c) => c[0] === "act" || c[0] === "snap" || c[0] === "commit"), "Reset changes nothing");
});

test("Fix Unit while the rules are not loaded is refused with the rules notice and asks the engine nothing", () => {
  const { fix, calls, u } = fixUnitWith({ ok: true, positions: [], issues: [] }, { refused: true });
  fix(u);
  assert.deepEqual(calls, []);
});

test("the unit menu's Fix Unit goes to the engine's fix; the page's own push-apart is gone", () => {
  const page = pageText();
  assert.match(page, /act==='fix'\)\{[^}]*window\.fixUnit\?\.\(/);
  for (const name of ["fixSelectedUnit", "fixHull", "fixSeparation"]) assert.ok(!page.includes(name), name);
});
