// The move readout of a unit that has advanced shows its Move, its Advance roll and the total; a double tap on that line
// opens a menu to re-roll the roll (by a rule or for 1 CP), enter it from a real die, or cancel the Advance.
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";

const hudText = () => readFileSync(new URL("../js/hud.js", import.meta.url), "utf8");
/** The source of one function from `start` to the brace that closes its body. */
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
/** The named hud.js functions, evaluated together with `vars` as their globals. */
function hudFns(names, vars) {
  const src = names.map((n) => sourceOf(hudText(), "function " + n + "(")).join("\n") + "\nreturn { " + names.join(", ") + " };";
  return new Function(...Object.keys(vars), src)(...Object.values(vars));
}

const hasEffect = (u, label) => (u.effects || []).some((e) => e.label === label);
const advancedUnit = (extra = {}) => ({ id: 7, name: "Crew7", side: "p1", move: 6, bonus: 4, effects: [{ label: "Advanced" }], ...extra });

test("advanceSplit gives the Move, the roll and the total", () => {
  const { advanceSplit } = hudFns(["advanceSplit"], { E: { hasEffect } });
  assert.deepEqual(advanceSplit(advancedUnit()), { move: 6, roll: 4, total: 10 });
  assert.equal(advanceSplit({ id: 1, name: "Idle", move: 6, bonus: 0, effects: [] }), null);
  assert.equal(advanceSplit(null), null);
});

test("the readout head shows \"Advance 6″ + 4″ = 10″\"", () => {
  const format = (n) => (Math.round(n * 10) / 10).toFixed(1);
  const KIND_LABEL = { move: "Move", advance: "Advance" };
  const { readoutHead } = hudFns(["advanceSplit", "readoutHead"], { E: { hasEffect }, format, KIND_LABEL });
  const chk = { kind: "advance", allowance: 10, cost: 3, used: "straight", left: 7 };
  const head = readoutHead(advancedUnit(), chk, false);
  assert.ok(head.includes("Advance 6″ + 4″ = 10″"), head);
  assert.ok(head.includes("used 3.0″") && head.includes("7.0″ left"), head);
  // A unit that has not advanced keeps the plain line.
  assert.ok(readoutHead({ id: 1, name: "Idle", move: 6, bonus: 0, effects: [] }, { ...chk, kind: "move", allowance: 6 }, false).includes("Move 6.0″"));
});

/** advanceMenuItems with stubs; records what the entries do. */
function menuWith({ actError = null } = {}) {
  const calls = [], toasts = [];
  const vars = {
    E: { RULESET: { rerollCp: 1 }, advanceRerollRules: (rules) => rules.filter((r) => r.reroll), entryText: (e) => "text:" + e.kind },
    d6: () => 5, snap: () => calls.push(["snap"]), history: { pop: () => calls.push(["pop"]) }, toast: (t) => toasts.push(t),
    act: (a) => { calls.push(["act", a]); if (actError) throw actError; return { state: { log: [{ kind: a.type }] } }; },
    commit: (...a) => calls.push(["commit", ...a]),
  };
  const { advanceMenuItems } = hudFns(["advanceAct", "advanceMenuItems"], vars);
  return { advanceMenuItems, calls, toasts };
}
const rules = [{ name: "Swift Hunters", reroll: true }, { name: "Plain Rule" }];

test("the menu lists a rule re-roll by the rule's name, the 1 CP re-roll, and disables both once re-rolled", () => {
  const { advanceMenuItems, calls } = menuWith();
  const items = advanceMenuItems(advancedUnit(), rules);
  assert.deepEqual(items.map((i) => i.label), ["Re-roll (Swift Hunters)", "Re-roll (1 CP stratagem)", "Enter the roll", "Cancel the Advance"]);
  assert.ok(items.every((i) => !i.disabled));
  items[0].act();
  items[1].act();
  assert.deepEqual(calls.filter((c) => c[0] === "act").map((c) => c[1]), [
    { type: "advance_reroll", unit: 7, roll: 5, via: "Swift Hunters" },
    { type: "advance_reroll", unit: 7, roll: 5, via: "stratagem" },
  ]);
  assert.deepEqual(calls.filter((c) => c[0] === "commit"), [["commit", "move", "text:advance_reroll"], ["commit", "move", "text:advance_reroll"]]);

  const done = advanceMenuItems(advancedUnit({ advanceRerolled: true }), rules);
  assert.deepEqual(done.slice(0, 2).map((i) => [i.disabled, i.reason]), [[true, "already re-rolled"], [true, "already re-rolled"]]);
  assert.ok(!done[2].disabled && !done[3].disabled, "entering the roll and cancelling stay open");
});

test("entering the roll sets it with a fresh Advance; cancelling acts advance_cancel; each is committed as a move", () => {
  const { advanceMenuItems, calls } = menuWith();
  const items = advanceMenuItems(advancedUnit(), rules);
  assert.deepEqual(items[2].choices, [1, 2, 3, 4, 5, 6]);
  items[2].act(3);
  items[3].act();
  assert.deepEqual(calls, [
    ["snap"], ["act", { type: "advance", unit: 7, roll: 3 }], ["commit", "move", "text:advance"],
    ["snap"], ["act", { type: "advance_cancel", unit: 7 }], ["commit", "move", "text:advance_cancel"],
  ]);
});

test("a refused re-roll is undone and its reason shown; a locked board does nothing more", () => {
  const refused = menuWith({ actError: Error("#1 advance_reroll Crew7: Not enough CP") });
  refused.advanceMenuItems(advancedUnit(), rules)[1].act();
  assert.deepEqual(refused.calls.map((c) => c[0]), ["snap", "act", "pop"]);
  assert.deepEqual(refused.toasts, ["Not enough CP"]);
  const locked = menuWith({ actError: Object.assign(Error("Loading rules…"), { rulesLocked: true }) });
  locked.advanceMenuItems(advancedUnit(), rules)[0].act();
  assert.deepEqual(locked.calls.map((c) => c[0]), ["snap", "act"]);
  assert.deepEqual(locked.toasts, []);
});

test("a double tap (or a double click) on the readout's head line opens the Advance menu", () => {
  const src = hudText();
  assert.match(src, /const readoutTaps = doubleTapper\(\)/);
  assert.match(src, /const readoutAdvanced = [^\n]*closest\?\.\("\.head"\)/, "only a press on the head line counts");
  assert.match(src, /moveReadout\.addEventListener\("pointerdown"[\s\S]{0,200}readoutAdvanced\(e\)[\s\S]{0,300}readoutTaps\.down\([\s\S]{0,100}advanceMenu\(/);
  assert.match(src, /moveReadout\.addEventListener\("pointerup"[\s\S]{0,300}readoutTaps\.up\(/);
  assert.match(src, /moveReadout\.addEventListener\("dblclick"[\s\S]{0,100}readoutAdvanced\(e\)[\s\S]{0,100}advanceMenu\(/);
});

test("the Advance readout and its menu belong to the Movement phase only", () => {
  const { advanceEditable } = hudFns(["advanceSplit", "advanceEditable"], { E: { hasEffect } });
  const at = (phase) => ({ turn: { phase } });
  assert.equal(advanceEditable(advancedUnit(), at("movement")), true);
  for (const phase of ["shooting", "charge", "fight", "command"]) assert.equal(advanceEditable(advancedUnit(), at(phase)), false, phase);
  assert.equal(advanceEditable({ id: 1, name: "Idle", move: 6, bonus: 0, effects: [] }, at("movement")), false);
  const src = hudText();
  assert.match(sourceOf(src, "function updateReadout("), /const advanced = !dragged && advanceEditable\(u, gs\(\)\)/, "the readout before a move");
  assert.match(sourceOf(src, "function advanceMenu("), /!advanceEditable\(u, gs\(\)\)/, "the menu");
  assert.match(src, /const readoutAdvanced = [^\n]*advanceEditable\(u, gs\(\)\)/, "the double tap");
});
