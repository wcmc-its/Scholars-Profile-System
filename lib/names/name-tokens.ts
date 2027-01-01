/** Person-name tokens and the PI name match. */

/** Normalized name tokens: lowercased, punctuation stripped, dropped
 *  postnominals, kept order-insensitive. Exposed for testing. */
export function nameTokens(name: string): Set<string> {
  // Drop postnominal segments after the first comma ("Smith, MD, PhD").
  const noPostnom = name.split(/,\s*/)[0] ?? name;
  // Keep alphanumerics and hyphen-glued surnames, drop punctuation.
  const cleaned = noPostnom
    .toLowerCase()
    .replace(/[^a-z0-9\s-]/g, " ")
    .trim();
  if (cleaned.length === 0) return new Set();
  return new Set(cleaned.split(/\s+/).filter((t) => t.length > 0));
}

/** A PI's full_name matches a candidate's fullName when their last token
 *  matches and at least one other token matches (covers `J A Smith` vs
 *  `John A Smith` vs `John Adam Smith` without false-firing on
 *  `Jane Smith` vs `John Smith`). A full given name matches in any position,
 *  so `R Brad Jones` matches `Brad Jones`. A one-letter initial matches only
 *  first-name-to-first-name: `J Smith` matches `John Smith`, but the middle
 *  initial in `Augustine M Choi` does not make it `Mary E Choi` (#3071). A
 *  first name of 3+ letters that starts the other first name matches too
 *  (`Ben` / `Benjamin`). The trade-off: `J M Smith` no longer matches
 *  `Michael Smith`. */
export function namesMatch(a: string, b: string): boolean {
  const at = Array.from(nameTokens(a));
  const bt = Array.from(nameTokens(b));
  if (at.length === 0 || bt.length === 0) return false;
  // Last token comparison — last names need to match exactly (after
  // hyphen-collapse). "diaz-meco" matches "diaz-meco" but not "meco".
  const aLast = at[at.length - 1]!;
  const bLast = bt[bt.length - 1]!;
  if (aLast !== bLast) return false;
  // Beyond the last name, require ≥1 additional token match: a full given
  // name anywhere, or an initial against the other side's first name only.
  const aRest = at.slice(0, -1);
  const bRest = bt.slice(0, -1);
  for (const x of aRest) for (const y of bRest) if (x.length > 1 && x === y) return true;
  const [aFirst, bFirst] = [aRest[0], bRest[0]];
  if (!aFirst || !bFirst) return false;
  if (aFirst.length === 1 || bFirst.length === 1) return aFirst[0] === bFirst[0];
  // A short form of the first name: Ben / Benjamin, Rob / Robert, Sara / Sarah.
  const [short, long] = aFirst.length <= bFirst.length ? [aFirst, bFirst] : [bFirst, aFirst];
  return short.length >= 3 && long.startsWith(short);
}
