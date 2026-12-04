// The engine's files depend on each other in one direction only: no file in js/engine/ imports, directly or
// through others, a file that imports it back.
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync, readdirSync } from "node:fs";

const dir = new URL("../js/engine/", import.meta.url);

function importGraph() {
  const graph = {};
  for (const f of readdirSync(dir).filter((x) => x.endsWith(".js"))) {
    const src = readFileSync(new URL(f, dir), "utf8");
    graph[f.slice(0, -3)] = [...src.matchAll(/\bfrom\s+["']\.\/([\w-]+)\.js["']/g)].map((m) => m[1]);
  }
  return graph;
}

// Every elementary cycle reachable by depth-first search, each named once from its alphabetically first file.
function cycles(graph) {
  const found = new Set();
  const walk = (start, node, path) => {
    for (const next of graph[node] || []) {
      if (next === start) found.add([...path, start].join(" -> "));
      else if (next > start && !path.includes(next)) walk(start, next, [...path, next]);
    }
  };
  for (const start of Object.keys(graph).sort()) walk(start, start, [start]);
  return [...found].sort();
}

test("engine files import each other in one direction only", () => {
  const graph = importGraph();
  assert.ok(Object.keys(graph).length > 5, "engine files exist");
  const found = cycles(graph);
  assert.deepEqual(found, [], "import cycles among js/engine/*.js:\n" + found.join("\n"));
});

test("the cycle finder names a cycle it is given", () => {
  assert.deepEqual(cycles({ a: ["b"], b: ["c"], c: ["a"], d: ["a"] }), ["a -> b -> c -> a"]);
  assert.deepEqual(cycles({ a: ["b"], b: [] }), []);
});
