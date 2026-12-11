/**
 * Hex-colour helpers for palette analysis. Pure functions, no I/O.
 */

/** Count unique hex occurrences (case-insensitive, normalised to uppercase). */
export function tallyHexes(text: string): Record<string, number> {
  const out: Record<string, number> = {};
  const re = /#[0-9a-fA-F]{6}\b/g;
  for (const m of text.matchAll(re)) {
    const k = m[0].toUpperCase();
    out[k] = (out[k] ?? 0) + 1;
  }
  return out;
}
