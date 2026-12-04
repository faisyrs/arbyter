// The Unit warnings layer's notes: short lines, one note per attached unit. Invented names only (test/names.test.js).
import { test } from "node:test";
import assert from "node:assert/strict";
import { noteLine, noteLines, groupNotes } from "../js/ui/warnNotes.js";

test("a note line drops the unit's own name and is cut short", () => {
  assert.equal(noteLine("Squad 1 model #2, #3: passes through dense terrain", ["Squad 1"]), "model #2, #3: passes through dense terrain");
  assert.equal(noteLine("Squad 1: 9″ is over the 6″ allowance", ["Squad 1"]), "9″ is over the 6″ allowance");
  assert.equal(noteLine("Squad 12: ends in terrain", ["Squad 1", "Squad 12"]), "ends in terrain", "the longer name that matches wins");
  assert.equal(noteLine("Models more than 8″ apart (max 9.10″)", ["Squad 1"]), "Models more than 8″ apart (max 9.10″)");
  const long = noteLine("x".repeat(100));
  assert.equal(long.length, 60);
  assert.ok(long.endsWith("…"));
});

test("a stray coherency line becomes one note per model with its distance, named by member only in an attached unit", () => {
  const line = "More than 2″ from the rest of the unit: A Very Long Squad Name model #3 (nearest 3.50″), A Very Long Squad Name model #5 (nearest 5.00″)";
  assert.deepEqual(noteLines({ kind: "coherency", units: [1], lines: [line] }, ["A Very Long Squad Name"]),
    ["model #3 out of coherency (3.50″)", "model #5 out of coherency (5.00″)"]);
  const attached = "More than 2″ from the rest of the unit: Boss 2 model #1 (nearest 2.14″)";
  assert.deepEqual(noteLines({ kind: "coherency", units: [40, 41], lines: [attached] }, ["Crew 2", "Boss 2"]), ["Boss 2 model #1 out of coherency (2.14″)"]);
  assert.deepEqual(noteLines({ kind: "move", units: [1], lines: ["Squad 1 model #1 (nearest 2.00″)"] }, ["Squad 1"]), ["model #1 (nearest 2.00″)"], "only coherency rows are read this way");
});

test("a leader's move row and its unit's coherency row share one note, problems first, anchored on a named model", () => {
  const names = { 40: "Crew 2", 41: "Boss 2", 7: "Squad 7" };
  const rows = [
    { kind: "coherency", units: [40, 41], mids: { 40: [3] }, severity: "problem", lines: ["More than 2″ from the rest of the unit: Crew 2 model #3 (nearest 2.50″)"] },
    { kind: "move", units: [40, 41], mids: { 41: [] }, severity: "caution", lines: ["Boss 2: ends in terrain"] },
    { kind: "move", units: [7], mids: { 7: [] }, severity: "problem", lines: ["Squad 7: 9″ is over the 6″ allowance"] },
  ];
  const notes = groupNotes([rows[1], rows[0], rows[2]], (id) => names[id]);
  assert.equal(notes.length, 2);
  assert.deepEqual(notes[0].units, ["40", "41"]);
  assert.deepEqual(notes[0].lines, [["Crew 2 model #3 out of coherency (2.50″)", "problem"], ["Boss 2: ends in terrain", "caution"]]);
  assert.deepEqual(notes[0].anchor, { unit: "40", mid: 3 }, "a named model is preferred over a member as a whole");
  assert.deepEqual(notes[1].anchor, { unit: "7", mid: null });
  assert.deepEqual(groupNotes([{ kind: "deployment", units: [9], mids: {}, severity: "problem", lines: ["Squad 9: x"] }], () => "Squad 9")[0].anchor, { unit: "9", mid: null });
});

test("in an attached unit a move or deployment line keeps the member's name; alone, the unit's name is dropped", () => {
  const names = ["Crew 2", "Boss 2"];
  assert.deepEqual(noteLines({ kind: "move", units: [40, 41], lines: ["Boss 2 model #1: passes through Squad 7", "Crew 2: 9″ is over the 6″ allowance"] }, names),
    ["Boss 2 model #1: passes through Squad 7", "Crew 2: 9″ is over the 6″ allowance"]);
  assert.deepEqual(noteLines({ kind: "deployment", units: [40, 41], lines: ["Crew 2: not wholly within its deployment zone"] }, names), ["Crew 2: not wholly within its deployment zone"]);
  assert.deepEqual(noteLines({ kind: "move", units: [7], lines: ["Squad 7 model #1: passes through Squad 8"] }, ["Squad 7"]), ["model #1: passes through Squad 8"]);
});

test("each note line has its own line's severity", () => {
  const row = { kind: "move", units: [7], mids: { 7: [1] }, severity: "problem", lines: ["Squad 7: 9″ is over the 6″ allowance", "Squad 7 model #1: ends on terrain"],
    lineMids: [{ 7: [] }, { 7: [1] }], lineSeverity: ["problem", "caution"] };
  assert.deepEqual(groupNotes([row], () => "Squad 7")[0].lines, [["9″ is over the 6″ allowance", "problem"], ["model #1: ends on terrain", "caution"]]);
  // A row without per-line severities reads every line as the row's.
  assert.deepEqual(groupNotes([{ ...row, lineSeverity: undefined }], () => "Squad 7")[0].lines.map(([, s]) => s), ["problem", "problem"]);
});
