// Engine module: corrections. Part of the shared engine (no DOM, no network); js/engine.js is the public entry.
/* A game can correct a value on a datasheet (a weapon's strength, a stat line's toughness). The corrections live in the
   game (state.datasheetFixes); correctSheets lays them over the catalog, and the engine then looks the corrected
   sheets up like any other, so every unit using a datasheet sees them. */

const PARTS = ["profiles", "ranged", "melee"];

/** The sheets with the corrections applied. Corrected sheets are new objects; the rest are returned as they are. */
export function correctSheets(sheets, fixes) {
  const by = new Map();
  for (const f of fixes || []) {
    if (f && PARTS.includes(f.part) && f.value != null) (by.get(f.sheet) ?? by.set(f.sheet, []).get(f.sheet)).push(f);
  }
  return (sheets || []).map((s) => {
    const mine = by.get(s?.slug);
    if (!mine) return s;
    const out = { ...s };
    for (const part of PARTS) {
      const fs = mine.filter((f) => f.part === part);
      if (!fs.length || !Array.isArray(s[part])) continue;
      out[part] = s[part].map((row) => {
        const rf = fs.filter((f) => f.name === row.name);
        return rf.length ? { ...row, ...Object.fromEntries(rf.map((f) => [f.key, f.value])) } : row;
      });
    }
    return out;
  });
}
