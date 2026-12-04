// The page never scrolls: when a browser scrolls it anyway (to show a focused field as a menu or dialog opens or
// closes, or when a phone keyboard comes and goes), it goes back to the top once nobody is typing.
import { test } from "node:test";
import assert from "node:assert/strict";
import { pinPage } from "../js/ui/viewport.js";

function fakePage() {
  const listeners = {}, timers = [];
  const on = (t) => (ev, fn) => { (listeners[t + ":" + ev] ??= []).push(fn); };
  const el = (tag, type) => ({ tagName: tag, type, scrollTop: 0, isContentEditable: false });
  const doc = { scrollingElement: el("HTML"), documentElement: null, body: el("BODY"), activeElement: null, addEventListener: on("doc") };
  doc.documentElement = doc.scrollingElement; doc.activeElement = doc.body;
  const win = { scrollY: 0, scrollTo(x, y) { this.scrollY = y; doc.scrollingElement.scrollTop = y; }, addEventListener: on("win"), visualViewport: { addEventListener: on("vv") }, setTimeout: (fn) => timers.push(fn) };
  const fire = (key) => { for (const fn of listeners[key] || []) fn({}); while (timers.length) timers.shift()(); };
  return { doc, win, fire, el };
}

test("a page scrolled by the browser goes back to the top", () => {
  const p = fakePage();
  pinPage({ win: p.win, doc: p.doc });
  p.win.scrollY = 120; p.doc.scrollingElement.scrollTop = 120; p.doc.body.scrollTop = 40;
  p.fire("win:scroll");
  assert.equal(p.win.scrollY, 0);
  assert.equal(p.doc.scrollingElement.scrollTop, 0);
  assert.equal(p.doc.body.scrollTop, 0);
});

test("while someone types in a field the page may scroll to show it, and goes back once they stop", () => {
  const p = fakePage();
  pinPage({ win: p.win, doc: p.doc });
  p.doc.activeElement = p.el("INPUT", "text");
  p.win.scrollY = 200; p.doc.scrollingElement.scrollTop = 200;
  p.fire("win:scroll");
  assert.equal(p.win.scrollY, 200, "left alone while typing");
  p.doc.activeElement = p.doc.body;
  p.fire("doc:focusout");
  assert.equal(p.win.scrollY, 0, "back to the top when the field loses focus");
});

test("a checkbox or button with focus doesn't count as typing, and the keyboard closing puts the page back", () => {
  const p = fakePage();
  pinPage({ win: p.win, doc: p.doc });
  p.doc.activeElement = p.el("INPUT", "checkbox");
  p.win.scrollY = 90; p.doc.scrollingElement.scrollTop = 90;
  p.fire("win:scroll");
  assert.equal(p.win.scrollY, 0);
  p.doc.activeElement = p.doc.body; p.win.scrollY = 70; p.doc.scrollingElement.scrollTop = 70;
  p.fire("vv:resize");
  assert.equal(p.win.scrollY, 0);
});
