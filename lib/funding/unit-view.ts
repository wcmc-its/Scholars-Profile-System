/**
 * The unit view of Funding Opportunities (`/edit/funding-insights`): its rows and its rules.
 * Client-safe. The loader is `unit-view.server.ts`. Mockup approved 2026-12-30.
 */
import { daysBetween } from "@/lib/funding/insights";

export type UnitPerson = {
  name: string;
  /** Last name first, for sorting. */
  sort: string;
  slug: string;
  title: string | null;
  division: string | null;
  /** Indexes into `UnitView.units`. */
  units: number[];
};

export type UnitMatch = {
  cwid: string;
  /** The grant this match is on: another version of the row's grant when `also` is set. */
  opp: string;
  /** Written after a closer read. Null for most: the page then loads their related work. */
  why: string | null;
  /** A career stage or time limit to check. Nobody is left out for it. */
  flag: string | null;
};

export type UnitGrant = {
  id: string;
  title: string;
  sponsor: string;
  url: string | null;
  due: string | null;
  /** "closing" = the day the listing closes, not a confirmed deadline. */
  dueKind: string | null;
  forecast: boolean;
  allYear: boolean;
  federal: boolean;
  limited: boolean;
  wcmLimit: string | null;
  wcmDeadline: string | null;
  area: string | null;
  amount: number | null;
  about: string;
  who: string;
  /** `who` names something many faculty won't meet, such as a membership. */
  checkWho: boolean;
  /** Fits so many people, or is a center or training program, that it says little about any one. */
  broad: boolean;
  /** Other versions of the same call, such as "Clinical Trial Not Allowed". */
  also: { label: string; due: string | null; url: string | null }[];
  strong: UnitMatch[];
  look: UnitMatch[];
};

export type SentRow = {
  id: string;
  opportunityId: string;
  title: string;
  cwid: string;
  by: string;
  byName: string | null;
  /** ISO time. Rows sent together share it. */
  at: string;
  /** Scholars sent it. False = a draft: nobody knows if it was sent. */
  emailed: boolean;
};

export type UnitView = {
  units: string[];
  people: Record<string, UnitPerson>;
  grants: UnitGrant[];
  /** Grants compared with the faculty so far, of those our faculty can apply for. */
  read: number;
  total: number;
  /** Some full-time faculty here have no match. */
  unmatched: boolean;
  sent: SentRow[];
};

export const SOON_DAYS = 14;

/** Our own deadline counts when it comes first. */
export const effectiveDue = (g: Pick<UnitGrant, "due" | "wcmDeadline">): string | null =>
  [g.due, g.wcmDeadline].filter((d): d is string => d !== null).sort()[0] ?? null;

/** The page's groups. Every grant is in exactly one. */
export function groupsOf(grants: UnitGrant[], today: string) {
  const urgent = (g: UnitGrant) => {
    const due = effectiveDue(g);
    return due !== null && daysBetween(today, due) <= SOON_DAYS;
  };
  const topical = grants.filter((g) => !g.broad);
  const later = topical.filter((g) => !urgent(g));
  return {
    strong: later.filter((g) => g.strong.length > 0),
    urgent: topical.filter(urgent),
    look: later.filter((g) => g.strong.length === 0),
    broad: grants.filter((g) => g.broad),
  };
}

/** Only the people `keep` admits, and only the grants that still have someone. */
export const forPeople = (grants: UnitGrant[], keep: (cwid: string) => boolean): UnitGrant[] =>
  grants.flatMap((g) => {
    const strong = g.strong.filter((m) => keep(m.cwid));
    const look = g.look.filter((m) => keep(m.cwid));
    return strong.length + look.length > 0 ? [{ ...g, strong, look }] : [];
  });
