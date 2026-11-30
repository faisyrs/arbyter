// An original, made-up content pack for the tests. It mirrors the formats of the real content (kept privately and
// read from the database) without any of its text.
import { readFileSync } from "node:fs";

/** One fixture document: "rules", "abilities" or "stratagems". */
export const loadFixture = (name) => JSON.parse(readFileSync(new URL(`./content/${name}.json`, import.meta.url), "utf8"));

/** Stratagem rows ([faction, detachment, name, ...]) as objects, the shape the stratagems table returns. */
export const stratRows = (json) => json.rows.map(([faction, detachment, name, cp, phases, turn, target_any, target_none, tags, when_text, target_text, summary]) =>
  ({ faction, detachment, name, cp, phases, turn, target_any, target_none, tags, when_text, target_text, summary }));
