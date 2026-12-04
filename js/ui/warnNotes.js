// The Unit warnings layer's notes: the engine's warning rows (E.unitWarnings) as short lines, one note per attached unit.

const MAX = 60;
const cut = (t) => (t.length > MAX ? t.slice(0, MAX - 1) + "…" : t);

/** A line without the unit's own name in front (the note sits by the unit), cut to a short length. `names` are the
    member names, the longest tried first so one name that starts another is not taken for it. */
export function noteLine(line, names = []) {
  let t = String(line);
  const n = [...names].filter(Boolean).sort((a, b) => b.length - a.length).find((x) => t.startsWith(x + ": ") || t.startsWith(x + " model "));
  if (n) t = t.slice(n.length).replace(/^(: | )/, "");
  return cut(t);
}

/** A row's lines as notes. A stray model's coherency line becomes one note per model, by number and with how far its
    nearest fellow model is ("model #3 out of coherency (2.14″)"), the member's name in front only in an attached unit. */
export function noteLines(row, names = []) {
  const out = [];
  for (const line of row.lines || []) {
    const strays = row.kind === "coherency" ? [...String(line).matchAll(/([^,:]+?) model #(\d+) \(nearest ([\d.]+)″\)/g)] : [];
    if (!strays.length) { out.push(noteLine(line, names)); continue; }
    for (const [, who, mid, d] of strays) out.push(cut(((row.units || []).length > 1 ? who.trim() + " " : "") + "model #" + mid + " out of coherency (" + d + "″)"));
  }
  return out;
}

/**
 * One note per attached unit: rows naming any of the same units share a note. Each note: `units` (every member id
 * named), `anchor` ({ unit, mid }: the first model a row names, mid null for a member as a whole), and `lines`
 * ([text, severity], problems first). `nameOf(id)` gives a member's name.
 */
export function groupNotes(rows, nameOf = () => null) {
  const notes = [];
  for (const r of rows || []) {
    const ids = (r.units || []).map(String);
    let n = notes.find((x) => ids.some((id) => x.units.includes(id)));
    if (!n) notes.push((n = { units: [], anchor: null, lines: [] }));
    for (const id of ids) if (!n.units.includes(id)) n.units.push(id);
    const named = Object.entries(r.mids || {});
    const at = named.find(([, ms]) => ms.length) || named[0];
    if (at && (!n.anchor || (n.anchor.mid == null && at[1].length))) n.anchor = { unit: at[0], mid: at[1].length ? at[1][0] : null };
    if (!n.anchor && ids.length) n.anchor = { unit: ids[0], mid: null };
    const names = ids.map(nameOf);
    for (const t of noteLines(r, names)) if (!n.lines.some(([x]) => x === t)) n.lines.push([t, r.severity]);
  }
  for (const n of notes) n.lines = n.lines.filter(([, s]) => s === "problem").concat(n.lines.filter(([, s]) => s !== "problem"));
  return notes;
}
