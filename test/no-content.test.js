// Game content lives in a private repo and reaches the app through the database. These checks keep it out of the
// public code and the MCP bundle.
import { test } from "node:test";
import assert from "node:assert/strict";
import { existsSync, readFileSync } from "node:fs";
import { execSync } from "node:child_process";

const root = new URL("../", import.meta.url);
const tracked = () => execSync("git ls-files", { cwd: root, encoding: "utf8" }).split("\n").filter(Boolean);

test("no content folder in the repo", () => {
  assert.equal(existsSync(new URL("data", root)), false);
});

test("the MCP bundle carries no content", () => {
  const b = readFileSync(new URL("dist/battlefield-mcp.js", root), "utf8");
  assert.ok(!/wah[a]pedia/i.test(b), "source-site link in the bundle");
  assert.ok(!b.includes('"_format":') && !b.includes("_format:"), "stratagem catalog in the bundle");
});

test("no code imports a content file", () => {
  const code = tracked().filter((f) => /^(js|supabase)\/.*\.(js|ts)$/.test(f) || f === "index.html");
  const hits = code.filter((f) => /(import[^;\n]*|fetch\()\s*["'][^"']*data\/[\w-]+\.json/.test(readFileSync(new URL(f, root), "utf8")));
  assert.deepEqual(hits, []);
});

// The app is Grim Dark Battles; nothing names the old app.
test("no file outside the tests names the old app", () => {
  const hits = [];
  for (const f of tracked().filter((x) => !x.startsWith("test/") && !/\.(png|jpe?g|gif|webp|ico|pdf)$/.test(x))) {
    readFileSync(new URL(f, root), "utf8").split("\n").forEach((line, i) => {
      if (/40k/i.test(line)) hits.push(f + ":" + (i + 1));
    });
  }
  assert.deepEqual(hits, []);
});

test("no file outside the tests names a content source site", () => {
  const hits = tracked().filter((f) => !f.startsWith("test/") && !/\.(png|jpe?g|gif|webp|ico|pdf)$/.test(f) && /wah[a]pedia/i.test(readFileSync(new URL(f, root), "utf8")));
  assert.deepEqual(hits, []);
});
