// Engine module: vocabulary. Part of the shared engine (no DOM, no network); js/engine.js is the public entry.
import { EFFECTS, LABELS } from "../ruleset.js";

/* ---------- vocabulary: every keyword, mechanic and faction name comes from the content ----------
   The rules document's `vocabulary` section: keywords { "<NAME>": { effect, value? } }, labels { id: name },
   factions { key: { name, keywords, aliases } }, aliases { "<datasheet alias>": "<datasheet name>" },
   phrases { events|conditions|affects: { tag: "<regex source>" } }. Without one, keywords are inert and names are the
   neutral defaults in ruleset.js. */
export let VOCAB = null, KW = [], PHRASES = { events: {}, conditions: {}, affects: {} };
export function setVocabulary(v) {
  VOCAB = v && typeof v === "object" ? v : null;
  KW = Object.entries(VOCAB?.keywords || {}).map(([name, x]) => ({ name: name.toUpperCase(), effect: x.effect, value: x.value || null }))
    .filter((x) => EFFECTS[x.effect]).sort((a, b) => b.name.length - a.name.length);
  PHRASES = { events: {}, conditions: {}, affects: {} };
  for (const g of Object.keys(PHRASES)) for (const [tag, src] of Object.entries(VOCAB?.phrases?.[g] || {})) {
    try { PHRASES[g][tag] = new RegExp(src, "i"); } catch { /* a bad phrase is ignored */ }
  }
}
export const vocabulary = () => VOCAB;
/** A mechanic's display name: the content's, or the neutral default. */
export const label = (id) => VOCAB?.labels?.[id] || LABELS[id] || id;
const titleCase = (s) => s.toLowerCase().replace(/(^|[\s-])([a-z])/g, (_m, a, b) => a + b.toUpperCase());
/* Canonical terms are the engine's own; a name the content gives a mechanic is an alias, shown in preference and
   accepted as input wherever the canonical term is. */
const squash = (t) => String(t ?? "").toLowerCase().replace(/[^a-z0-9]+/g, "");
export const ARRIVAL = { dropIn: "drop in", quickArrival: "quick arrival" };
/** An arrival action named either way ("Drop In", "fast drop") → its canonical action; anything else unchanged. */
export function canonicalArrival(action) {
  const k = squash(action);
  for (const [id, canon] of Object.entries(ARRIVAL)) if ([canon, LABELS[id], VOCAB?.labels?.[id]].some((x) => x && squash(x) === k)) return canon;
  return action;
}
/** Rule tags that name a mechanic: the label or effect that gives the content's name for them. */
const TAG_NAME = { nerve_test: ["label", "nerveTest"], shaken: ["label", "shaken"], ignore_wounds: ["label", "ignoreWounds"],
  crit_extra_hits: ["effect", "critExtraHits"], crit_auto_wound: ["effect", "critAutoWound"], crit_mortals: ["effect", "critMortals"], ignore_cover: ["effect", "ignoreCover"] };
const tagSlug = (t) => String(t).toLowerCase().replace(/[^a-z0-9]+/g, "_").replace(/^_|_$/g, "");
/** A tag as interfaces show it: the content's name for the mechanic where it has one, else the canonical tag. */
export function tagDisplay(tag) {
  const n = TAG_NAME[tag];
  if (!n) return tag;
  const name = n[0] === "label" ? VOCAB?.labels?.[n[1]] : KW.find((x) => x.effect === n[1])?.name;
  return name ? tagSlug(name) : tag;
}
/** A tag given either way (canonical, the content's name, any case or spacing) → the canonical tag. */
export function canonicalTag(tag) {
  const k = squash(tag);
  for (const t of Object.keys(TAG_NAME)) if (squash(t) === k || squash(tagDisplay(t)) === k) return t;
  return tag;
}
/** An effect's display name: the content keyword that gives it ("Extra Hits 2"), or a neutral description. */
export function effectName(effect, value) {
  const k = KW.find((x) => x.effect === effect);
  if (!k) return EFFECTS[effect] ? EFFECTS[effect](value) : effect;
  if (k.value === "kw x+") return titleCase(k.name) + titleCase(String(value?.keyword ?? "")) + " " + (value?.on ?? "?") + "+";
  return titleCase(k.name) + (k.value && value != null && value !== true ? " " + value + (k.value === "x+" ? "+" : "") : "");
}
/** The effect a keyword ("EXTRA HITS 2", "BANE-BEAST 4+") gives: { effect, value } or null. */
export function keywordEffect(text) {
  const k = String(text || "").trim().toUpperCase();
  for (const x of KW) {
    if (x.value === "kw x+") {
      if (!k.startsWith(x.name)) continue;
      const m = k.slice(x.name.length).match(/^(.+?)\s+(\d)\+$/);
      if (m) return { effect: x.effect, value: { keyword: m[1].trim(), on: Number(m[2]) } };
      continue;
    }
    if (k === x.name) return { effect: x.effect, value: x.value ? (x.value === "x+" ? null : "1") : true };
    if (x.value && k.startsWith(x.name + " ")) {
      const v = k.slice(x.name.length).trim();
      return { effect: x.effect, value: x.value === "x+" ? Number(v.replace(/\+$/, "")) || null : v };
    }
  }
  return null;
}
