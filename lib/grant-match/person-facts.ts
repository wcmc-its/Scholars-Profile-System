/** Rules for reading one person's record beside a grant, shared by the app and the grant jobs. */

/** Roles that lead a grant. */
export const LEAD_ROLE = /^(PI|Co-PI|PI-Subaward)$/;

/** First year of papers that count toward someone's research areas. */
export const AREAS_SINCE = 2019;

/** Research areas by paper score, strongest first; papers as first or last author count double. */
export function rankAreas(rows: { area: string; score: number; authorPosition: string }[]): string[] {
  const weight = new Map<string, number>();
  for (const { area, score, authorPosition } of rows)
    weight.set(area, (weight.get(area) ?? 0) + score * (/first|last/.test(authorPosition) ? 2 : 1));
  // Ties go by name: a changing order would make someone look changed (profileHash).
  return [...weight].sort((a, b) => b[1] - a[1] || (a[0] < b[0] ? -1 : 1)).map(([name]) => name);
}

/** Take a person's own name out of their statement. Matches case, so "Young" goes and "young
 *  patients" stays. */
export function withoutName(text: string, names: readonly string[]): string {
  const parts = new Set(names.flatMap((n) => n.split(/[\s,.()"]+/)).filter((p) => p.length > 1));
  if (parts.size === 0) return text;
  const any = [...parts].map((p) => p.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")).join("|");
  return text
    .replace(new RegExp(`(?:\\bDr\\.?\\s+)?(?<!\\p{L})(?:${any})(?!\\p{L})(?:\\s+(?:[A-Z]\\.?\\s+)?(?:${any})(?!\\p{L}))*`, "gu"), "this person")
    .replace(/\s+/g, " ");
}
