// The pages' inline scripts parse (they aren't modules, so nothing else would notice a syntax error before a browser does).
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";

for (const page of ["index.html", "oauth-consent.html"]) {
  test(page + ": every inline script parses", () => {
    const html = readFileSync(new URL("../" + page, import.meta.url), "utf8");
    const scripts = [...html.matchAll(/<script>([\s\S]*?)<\/script>/g)].map((m) => m[1]);
    assert.ok(scripts.length > 0);
    for (const js of scripts) assert.doesNotThrow(() => new Function(js));
  });
}
