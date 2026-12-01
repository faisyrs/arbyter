// No faction, unit, rule or publisher name in the public code. The list of names is itself content, so it lives in the
// private content repo (a sibling checkout, ../gdb-data); without it this check is skipped, and says so.
import { test } from "node:test";
import assert from "node:assert/strict";
import { existsSync, readFileSync } from "node:fs";
import { execSync } from "node:child_process";

const root = new URL("../", import.meta.url);
// The private repo sits next to the checkout, or next to its worktrees folder; GDB_DATA can point at it directly.
const candidates = [process.env.GDB_DATA && new URL("content/banned-names.txt", "file://" + process.env.GDB_DATA.replace(/\/?$/, "/")),
  new URL("../../gdb-data/content/banned-names.txt", import.meta.url), new URL("../../../gdb-data/content/banned-names.txt", import.meta.url)].filter(Boolean);
const list = candidates.find((u) => existsSync(u)) || candidates[0];
const present = existsSync(list);

test("no tracked file names anything on the private banned-name list", { skip: present ? false : "private name list not present (gdb-data next to the checkout, or GDB_DATA)" }, () => {
  const names = readFileSync(list, "utf8").split("\n").map((l) => l.trim()).filter((l) => l && !l.startsWith("#"));
  const esc = (s) => s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  const re = new RegExp("(?<![\\w])(" + names.map(esc).join("|") + ")(?![\\w])", "i");
  const files = execSync("git ls-files", { cwd: root, encoding: "utf8" }).split("\n").filter((f) => f && !/\.(png|jpe?g|gif|webp|ico|pdf)$/.test(f));
  const hits = [];
  for (const f of files) {
    if (!existsSync(new URL(f, root))) continue;
    readFileSync(new URL(f, root), "utf8").split("\n").forEach((line, i) => { const m = line.match(re); if (m) hits.push(f + ":" + (i + 1) + " " + m[1]); });
  }
  assert.deepEqual(hits, []);
});
