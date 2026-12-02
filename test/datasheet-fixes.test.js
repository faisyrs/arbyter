// A game can correct a datasheet value; every unit using that datasheet sees it, and undoing restores the original.
import { test, afterEach } from "node:test";
import assert from "node:assert/strict";
import * as E from "../js/engine.js";
import { appSource } from "./app-source.js";

const sheet = (slug) => ({
  slug, name: "Sheet " + slug, profiles: [{ name: "Alpha", M: '6"', T: "4", Sv: "3+", W: "2" }],
  ranged: [{ name: "Gun", range: '24"', A: "2", BS: "3+", S: "5", AP: "-1", D: "1", kw: [] }],
  melee: [{ name: "Blade", A: "3", WS: "3+", S: "4", AP: "0", D: "1", kw: [] }], abilities: [], keywords: [],
});
const fix = (o = {}) => ({ sheet: "a", part: "ranged", name: "Gun", key: "S", value: "6", ...o });
const unit = (id) => ({ id, name: "U" + id, side: "p1", x: 5 * id, y: 5, angle: 0, locationState: "deployed", datasheet: "a", models: [{ x: 0, y: 0, mid: 1, kind: "Alpha", gear: ["Gun"] }] });
const game = () => E.upgradeState({ version: 2, board: { width: 44, height: 60 }, units: [unit(1), unit(2)] });
afterEach(() => E.useDatasheets([]));

test("a correction changes that value on that sheet only", () => {
  const sheets = [sheet("a"), sheet("b")];
  const out = E.correctSheets(sheets, [fix()]);
  assert.equal(out[0].ranged[0].S, "6");
  assert.equal(out[1], sheets[1], "an untouched sheet is the same object");
  assert.equal(sheets[0].ranged[0].S, "5", "the input is not changed");
  assert.equal(out[1].ranged[0].S, "5");
});

test("every unit using the sheet sees it", () => {
  E.useDatasheets(E.correctSheets([sheet("a"), sheet("b")], [fix()]));
  const s = game();
  for (const u of s.units) {
    assert.equal(E.modelView(u, u.models[0]).weapons[0].S, "6");
    assert.equal(E.equippedProfiles(E.sheetOf(u), u, "ranged")[0].S, "6");
  }
});

test("a correction to a stat line changes it for the model view", () => {
  E.useDatasheets(E.correctSheets([sheet("a")], [fix({ part: "profiles", name: "Alpha", key: "T", value: "5" })]));
  const s = game();
  assert.equal(E.modelView(s.units[0], s.units[0].models[0]).T, 5);
});

test("undoing a correction restores the datasheet value", () => {
  const sheets = [sheet("a")];
  let r = E.apply(game(), { type: "datasheet_fix", ...fix() });
  assert.equal(E.correctSheets(sheets, r.state.datasheetFixes)[0].ranged[0].S, "6");
  r = E.apply(r.state, { type: "datasheet_fix", ...fix({ value: null }) });
  assert.deepEqual(r.state.datasheetFixes, []);
  assert.equal(E.correctSheets(sheets, r.state.datasheetFixes)[0].ranged[0].S, "5");
});

test("the datasheet_fix action records, replaces and logs a correction", () => {
  E.useDatasheets([sheet("a")]);
  let r = E.apply(game(), { type: "datasheet_fix", ...fix() });
  assert.deepEqual(r.state.datasheetFixes, [fix()]);
  const entry = r.events.find((e) => e.kind === "datasheet_fix");
  assert.ok(entry);
  assert.equal(entry.was, "5");
  assert.equal(entry.value, "6");
  r = E.apply(r.state, { type: "datasheet_fix", ...fix({ value: "7" }) });
  assert.deepEqual(r.state.datasheetFixes, [fix({ value: "7" })], "replaced, not duplicated");
  assert.equal(r.events.find((e) => e.kind === "datasheet_fix").was, "6");
  r = E.apply(r.state, { type: "datasheet_fix", ...fix({ key: "AP", value: "-2" }) });
  assert.equal(r.state.datasheetFixes.length, 2);
  assert.equal(r.state.log.filter((e) => e.kind === "datasheet_fix").length, 3);
});

test("the AI cannot propose a datasheet fix", () => {
  assert.ok(E.ACTION_TYPES.includes("datasheet_fix"));
  assert.ok(!E.AGENT_ACTIONS.includes("datasheet_fix"));
});

test("was reports the datasheet's own value while the catalog is the corrected one", () => {
  const raw = [sheet("a")];
  let state = E.apply(game(), { type: "datasheet_fix", ...fix({ key: "AP", value: "-3" }) }).state;
  E.useDatasheets(E.correctSheets(raw, state.datasheetFixes));
  let r = E.apply(state, { type: "datasheet_fix", ...fix() });
  assert.equal(r.events.find((e) => e.kind === "datasheet_fix").was, "5", "a first fix on a key: the original");
  state = r.state;
  E.useDatasheets(E.correctSheets(raw, state.datasheetFixes));
  r = E.apply(state, { type: "datasheet_fix", ...fix({ value: "7" }) });
  assert.equal(r.events.find((e) => e.kind === "datasheet_fix").was, "6", "a second fix: the earlier correction");
  state = r.state;
  E.useDatasheets(E.correctSheets(raw, state.datasheetFixes));
  r = E.apply(state, { type: "datasheet_fix", ...fix({ value: null }) });
  assert.equal(r.events.find((e) => e.kind === "datasheet_fix").was, "7");
});

test("corrections survive a save and load of the game", () => {
  const saved = JSON.parse(JSON.stringify(E.apply(game(), { type: "datasheet_fix", ...fix() }).state));
  const loaded = E.upgradeState(E.checkState(saved));
  assert.deepEqual(loaded.datasheetFixes, [fix()]);
});

test("the game log reads a correction and its removal", () => {
  E.useDatasheets([sheet("a")]);
  let r = E.apply(game(), { type: "datasheet_fix", ...fix() });
  const e1 = r.events.find((e) => e.kind === "datasheet_fix");
  assert.equal(E.entryText(e1, r.state), "Sheet a Gun: S 5 → 6");
  E.useDatasheets(E.correctSheets([sheet("a")], r.state.datasheetFixes));
  r = E.apply(r.state, { type: "datasheet_fix", ...fix({ value: null }) });
  assert.match(E.entryText(r.events.find((e) => e.kind === "datasheet_fix"), r.state), /Sheet a Gun: S correction removed/);
});

test("datasheet values on the card open the correction dialog on a long press", () => {
  const src = appSource();
  assert.match(src, /function openCorrection\(/);
  assert.match(src, /holdable\(/);
  assert.match(src, /act\(\{ type: "datasheet_fix"/);
  assert.match(src, /function refreshAttack\(/);
  assert.match(src, /is_content_editor/);
  assert.match(src, /datasheet_correct/);
});

test("a correction to the target's first profile changes the attack setup; one to another profile does not", () => {
  const two = { ...sheet("t"), profiles: [{ name: "Body", T: "4", Sv: "3+", W: "2" }, { name: "Leader", T: "5", Sv: "2+", W: "4" }] };
  const w = { name: "Gun", A: "2", BS: "3+", S: "5", AP: "-1", D: "1", kw: [] };
  const T = (fixes) => E.attackSetup(w, E.correctSheets([two], fixes)[0], { models: [] }).T;
  assert.equal(T([]), 4);
  assert.equal(T([{ sheet: "t", part: "profiles", name: "Body", key: "T", value: "6" }]), 6);
  assert.equal(T([{ sheet: "t", part: "profiles", name: "Leader", key: "T", value: "6" }]), 4);
});

test("the card corrects the profile the attack setup reads, and refreshing keeps a typed ignore-wounds", () => {
  const src = appSource();
  assert.match(src, /sh\?\.profiles\?\.\[0\]/, "the target's values are corrected on the first profile, as E.attackSetup reads them");
  assert.match(src, /typedIgnore = A\.ignoreOn !== A\.setup\.ignoreOn/);
  assert.match(src, /if \(!typedIgnore\) A\.ignoreOn = setup\.ignoreOn/);
});
