import { nicknamesEquivalent } from "@/lib/names/nicknames";

/** Short forms `nicknames.ts` leaves out because they fit two formal names. A person
 *  reads this warning, so here they are quiet: "Alex" fits Alexander and Alexandra. */
const OPEN_SHORT_FORMS = ["alex", "chris", "jess", "kim", "pat", "sam"];

const words = (s: string | null | undefined) =>
  (s ?? "")
    .normalize("NFKD")
    .replace(/[\u0300-\u036f'’.]/g, (c) => (c === "." ? " " : ""))
    .split(/[^\p{L}]+/u)
    .filter(Boolean);

function sameGiven(a: string, b: string): boolean {
  const [x, y] = [a.toLowerCase(), b.toLowerCase()];
  return (
    x === y ||
    nicknamesEquivalent(x, y) ||
    OPEN_SHORT_FORMS.some((s) => (x === s && y.startsWith(s)) || (y === s && x.startsWith(s)))
  );
}

/**
 * The two first names when the record's cannot be the scholar's: both are written
 * out, no word of the record's given name is a word of one of our names (a middle
 * name or a surname counts, so swapped names are quiet) and none is a known nickname.
 * Null when either starts with an initial that fits, or the record hides its given
 * name. A shorter spelling is not a match: "Kan" and "Kang" are two names. Pure.
 */
export function givenNameClash(
  ours: readonly (string | null | undefined)[],
  given: string | null | undefined,
): { ours: string; theirs: string } | null {
  const theirs = words(given);
  const names = ours.map(words).filter((n) => n.length >= 2);
  const first = theirs[0];
  if (!first || !theirs.some((t) => t.length > 1) || names.length === 0) return null;
  const fits = names.some(
    (n) =>
      ((first.length === 1 || n[0]!.length === 1) &&
        first[0]!.toLowerCase() === n[0]![0]!.toLowerCase()) ||
      n.some((o) => theirs.some((t) => t.length > 1 && o.length > 1 && sameGiven(o, t))),
  );
  if (fits) return null;
  const written = names.find((n) => n[0]!.length > 1);
  return written ? { ours: written[0]!, theirs: theirs.find((t) => t.length > 1)! } : null;
}
