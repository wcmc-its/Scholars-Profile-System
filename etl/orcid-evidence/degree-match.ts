/**
 * Degrees on the ORCID record beside the degrees we hold (`education`), for
 * etl/orcid-evidence. Only degrees from outside Cornell count: a Cornell entry is
 * already `inst_match`.
 *
 *   match    — one entry and one of our degrees have the same school
 *              (`institutionsMatch`), a degree level in common, and years at most
 *              `MATCH_YEARS` apart.
 *   conflict — both sides list a doctorate of one kind (Ph.D., or M.D. and its
 *              equivalents), no school agrees, and every year is known and more than
 *              `CONFLICT_YEARS` apart. The years keep a school written two ways
 *              ("Icahn", "Mount Sinai") from reading as a conflict.
 *
 * On prod, 2026-12-23: both sides list such a degree for 1,103 confirmed iDs; 627
 * match and 8 conflict. Held against other scholars with the same surname and first
 * initial, 5 match (3 are the same person's second Scholars record, 2 have another
 * first name) and 83 conflict. Most of the 8 look like the right person (a residency
 * entered as a degree), so a conflict warns and lowers nothing.
 *
 * Pure; no I/O.
 */
import type { OrcidDegreeDetail, OrcidEarlyWorks } from "@/lib/edit/orcid-queue";

import { type OrcidAffiliation, ownInstitutionsMatch } from "@/lib/orcid/institution-match";

const MATCH_YEARS = 1;
const CONFLICT_YEARS = 2;
/** Works this many years before our degrees are likely another person's. */
const BEFORE_FIRST_DEGREE = 5;
const BEFORE_DOCTORATE = 10;

export type OwnDegree = { degree: string; institution: string; year: number | null };
type Level = "phd" | "md" | "mph" | "mba" | "master" | "bachelor";

const TRAINING = /\b(resident|residency|fellow|fellowship|intern|internship|post ?doc\w*)\b/;
/** M.B.,B.S. and its spellings: a medical degree, not a bachelor's. */
const MB = /\b(mb ?bs|mb ?b?ch ?b?|bm ?bs|bm ?bch|bachelors? of medicine)\b/;

/** The degree levels a degree or title names; none for training. Pure. */
export function degreeLevels(text: string | null | undefined): Set<Level> {
  const t = (text ?? "")
    .toLowerCase()
    .replace(/[.'’]/g, "")
    .replace(/[^a-z]+/g, " ")
    .trim();
  const out = new Set<Level>();
  if (TRAINING.test(t)) return out;
  if (/\b(ph ?d|d ?phil|doctor of philosophy)\b/.test(t)) out.add("phd");
  if (
    MB.test(t) ||
    /\b(md|doctor of medicine|medical doctor|doctor of osteopath\w*)\b/.test(t) ||
    // Upper case only: "do" is a word in Portuguese.
    /\bD\.?O\b/.test(text ?? "")
  )
    out.add("md");
  // An M.P.H. and an M.B.A. are their own levels: "Master of Pharmacy" is not an M.P.H.
  const rest = t
    .replace(/\b(mph|masters? (of|in) public health)\b/, () => (out.add("mph"), " "))
    .replace(/\b(mba|masters? (of|in) business administration)\b/, () => (out.add("mba"), " "));
  if (/\b(ms|msc|ma|meng|mphil|mhs|msn|masters?)\b/.test(rest)) out.add("master");
  if (/\b(bs|bsc|ba|ab|be|beng|bse|bsn|scb|btech|bachelors?)\b/.test(t.replace(MB, " ")))
    out.add("bachelor");
  return out;
}

const isCornell = (name: string) => /cornell/i.test(name);

/** What the record's degrees say about ours (module doc); null when neither a match
 *  nor a conflict. Pure. */
export function degreeDetailOf(
  orgs: readonly OrcidAffiliation[],
  ours: readonly OwnDegree[],
): OrcidDegreeDetail | null {
  const theirs = orgs.flatMap((o) => {
    const name = o.name?.trim();
    return o.kind === "education" && name && !isCornell(name)
      ? [{ name, title: o.title?.trim() || null, end: o.end, levels: degreeLevels(o.title) }]
      : [];
  });
  const mine = ours
    .filter((o) => o.institution.trim() && !isCornell(o.institution))
    .map((o) => ({ ...o, levels: degreeLevels(o.degree) }));
  type T = (typeof theirs)[number];
  type M = (typeof mine)[number];
  const pairs = theirs.flatMap((t) => mine.map((m) => [t, m] as const));
  const shares = (t: T, m: M) => [...t.levels].some((l) => m.levels.has(l));
  const apart = (t: T, m: M) => (t.end && m.year ? Math.abs(t.end - m.year) : null);
  const sameSchool = (t: T, m: M) => ownInstitutionsMatch(t.name, m.institution, "education");
  const pair = ([t, m]: readonly [T, M]) => ({
    orcid: { name: t.name, title: t.title, end: t.end },
    ours: { degree: m.degree, institution: m.institution, year: m.year },
  });

  const match = pairs.find(
    ([t, m]) => shares(t, m) && (apart(t, m) ?? Infinity) <= MATCH_YEARS && sameSchool(t, m),
  );
  let conflict: (typeof pairs)[number] | undefined;
  for (const level of ["md", "phd"] as const) {
    const at = pairs.filter(([t, m]) => t.levels.has(level) && m.levels.has(level));
    if (at.length > 0 && at.every(([t, m]) => (apart(t, m) ?? 0) > CONFLICT_YEARS && !sameSchool(t, m)))
      conflict ??= at[0];
  }
  return match || conflict
    ? { ...(match ? { match: pair(match) } : {}), ...(conflict ? { conflict: pair(conflict) } : {}) }
    : null;
}

/** The record's works start too early for our degrees: more than
 *  `BEFORE_FIRST_DEGREE` years before the first one, or more than
 *  `BEFORE_DOCTORATE` before the doctorate; null otherwise. With three or more dated
 *  works the second earliest is read, so one mistyped year says nothing. On prod,
 *  2026-12-24, it fires on 14 of 286 known-wrong pairs and 6 of 405 confirmed ones (a
 *  career before the degree), so it warns and lowers nothing. Pure. */
export function earlyWorksOf(
  works: ReadonlyArray<{ year: number | null }>,
  ours: readonly OwnDegree[],
): OrcidEarlyWorks | null {
  const years = works.flatMap((w) => (w.year && w.year >= 1950 ? [w.year] : [])).sort((a, b) => a - b);
  const year = years.length >= 3 ? years[1] : years[0];
  const dated = ours.flatMap((o) =>
    o.year ? [{ year: o.year, levels: degreeLevels(o.degree) }] : [],
  );
  if (!year || dated.length === 0) return null;
  const doctorates = dated.filter((o) => o.levels.has("phd") || o.levels.has("md"));
  if (year < Math.min(...dated.map((o) => o.year)) - BEFORE_FIRST_DEGREE)
    return { year, before: "first_degree" };
  if (doctorates.length > 0 && year < Math.min(...doctorates.map((o) => o.year)) - BEFORE_DOCTORATE)
    return { year, before: "doctorate" };
  return null;
}
