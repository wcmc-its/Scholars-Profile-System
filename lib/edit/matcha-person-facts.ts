/**
 * The per-person facts a Matcha purpose shows beside a ranked person (Donor interest: leadership
 * titles, honors, sees patients). CLIENT-SAFE (the panel bundles this file): types and display
 * strings only; the loader is `lib/api/matcha-person-facts.ts`.
 *
 * Facts are read live when the page loads, never frozen into a stored run, and never read by the
 * ranking. They are shown as facts, not as a score: a filter on one only hides people.
 */

/** One published honor, as the profile shows it. The curator's tier is never part of it. */
export type MatchaHonorFact = { name: string; organization: string; year: number | null };

export type MatchaPersonFacts = {
  /** Unit leadership (chair, chief, center director, program leader) and Vice Chair lines, in
   *  profile order, without the person's own title line. */
  leadershipTitles: string[];
  /** The person's title when it names a professorship (`isEndowed`), else null. */
  namedProfessorship: string | null;
  /** Published honors shown on the profile, newest first (unknown years last). */
  honors: MatchaHonorFact[];
  /** `Scholar.hasClinicalProfile`. */
  seesPatients: boolean;
};

/** Holds a leadership title or a named professorship. */
export function hasLeadershipRole(f: MatchaPersonFacts): boolean {
  return f.leadershipTitles.length > 0 || f.namedProfessorship != null;
}

/** "Member, National Academy of Medicine, 2020": name, then the body when it is not already in
 *  the name, then the year when known. */
export function honorText(h: MatchaHonorFact): string {
  const org = h.organization.trim();
  const name = h.name.trim();
  const withOrg = org && !name.toLowerCase().includes(org.toLowerCase()) ? `${name}, ${org}` : name;
  return h.year != null ? `${withOrg}, ${h.year}` : withOrg;
}

/** The row's leadership flag: the first leadership title, else "Named professorship". */
export function leadershipFlag(f: MatchaPersonFacts): string | null {
  return f.leadershipTitles[0] ?? (f.namedProfessorship ? "Named professorship" : null);
}

/** The row's honors flag: the newest honor, and how many more there are. */
export function honorFlag(f: MatchaPersonFacts): string | null {
  const newest = f.honors[0];
  if (!newest) return null;
  const more = f.honors.length - 1;
  return more > 0 ? `${honorText(newest)} (+${more} more)` : honorText(newest);
}

/** A "For this purpose" filter in the rail. Off by default; it hides people, never re-ranks. */
export type MatchaFactFilter = "leadership" | "patients";

export const MATCHA_FACT_FILTERS: Record<
  MatchaFactFilter,
  { label: string; test: (f: MatchaPersonFacts) => boolean }
> = {
  leadership: { label: "Has a leadership role", test: hasLeadershipRole },
  patients: { label: "Sees patients", test: (f) => f.seesPatients },
};
