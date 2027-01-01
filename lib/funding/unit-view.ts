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
  department: string | null;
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
  dueStep: string | null;
  dueTime: string | null;
  dueRequired: boolean | null;
  subject: string | null;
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

const STEPS: Record<string, string> = {
  "letter of intent": "Letter of intent",
  "pre-proposal": "Pre-proposal",
  application: "Application",
  nomination: "Nomination",
};

/** What is due, in the funder's words when we have them ("Solution summary"). Null when not known. */
export function stepName(g: Pick<UnitGrant, "dueKind" | "dueStep">): string | null {
  const name = g.dueStep?.replace(/\b[A-Z][a-z]+\b/g, (w) => w.toLowerCase());
  return name ? name[0].toUpperCase() + name.slice(1) : (STEPS[g.dueKind ?? ""] ?? null);
}

/** Something shorter is due before the application. */
export const isFirstStep = (g: Pick<UnitGrant, "dueKind">): boolean =>
  g.dueKind === "letter of intent" || g.dueKind === "pre-proposal";

/** Our own deadline counts when it comes first. */
export const effectiveDue = (g: Pick<UnitGrant, "due" | "wcmDeadline">): string | null =>
  [g.due, g.wcmDeadline].filter((d): d is string => d !== null).sort()[0] ?? null;

/** Due within two weeks, or past. */
export function isUrgent(g: UnitGrant, today: string): boolean {
  const due = effectiveDue(g);
  return due !== null && daysBetween(today, due) <= SOON_DAYS;
}

/** The page's groups. Every grant is in exactly one. */
export function groupsOf(grants: UnitGrant[]) {
  const topical = grants.filter((g) => !g.broad);
  return {
    strong: topical.filter((g) => g.strong.length > 0),
    look: topical.filter((g) => g.strong.length === 0),
    broad: grants.filter((g) => g.broad),
  };
}

/** By the month of the date shown, soonest first. Grants without a date come last. */
export function byMonth(grants: UnitGrant[]): { name: string; grants: UnitGrant[] }[] {
  const months = new Map<string, UnitGrant[]>();
  const key = (g: UnitGrant) => (g.allYear ? "Open all year" : (g.due?.slice(0, 7) ?? "No date given"));
  for (const g of grants) months.set(key(g), [...(months.get(key(g)) ?? []), g]);
  // "2027-01" sorts before "No date given", and that before "Open all year".
  return [...months].sort(([a], [b]) => (a < b ? -1 : 1)).map(([k, grants]) => ({
    name: /^\d/.test(k)
      ? new Date(`${k}-01T00:00:00Z`).toLocaleDateString("en-US", { month: "long", year: "numeric", timeZone: "UTC" })
      : k,
    grants,
  }));
}

/** "14 days left", then weeks, then months. */
export function timeLeft(days: number): string {
  if (days <= 0) return "Today";
  if (days === 1) return "Tomorrow";
  if (days <= SOON_DAYS) return `${days} days left`;
  if (days < 77) return `${Math.round(days / 7)} weeks left`;
  return `${Math.round(days / 30.44)} months left`;
}

const CODE = "[A-Z]{1,2}\\d[\\dA-Z]?";
const NIH_BRACKETS = new RegExp(
  `^((?:Parent )?${CODE}(?:/${CODE})?)?[\\s,-]*(?:(Independent )?Clinical Trials? (Optional|Required|Not Allowed))?$`,
  "i",
);

/** "Asthma Pilots (R01 Clinical Trial Optional)" → the title, and its last brackets as chips. Brackets
 *  in any other form stay in the title, so nothing is lost. */
export function titleParts(title: string): { title: string; tags: string[] } {
  const [, name, inside] = title.match(/^(.*\S)\s*\(([^()]+)\)\s*$/) ?? [];
  if (!name) return { title, tags: [] };
  if (/^early[- ]career$/i.test(inside)) return { title: name, tags: ["Early career"] };
  const [, code, independent, trial] = inside.trim().match(NIH_BRACKETS) ?? [];
  if (!code && !trial) return { title, tags: [] };
  const kind = independent ? "independent clinical trial" : "clinical trial";
  const words = /^not/i.test(trial ?? "")
    ? `No ${kind}`
    : `${kind[0].toUpperCase()}${kind.slice(1)} ${trial?.toLowerCase()}`;
  return { title: name, tags: [...(code ? [code] : []), ...(trial ? [words] : [])] };
}

/** Only the people `keep` admits, and only the grants that still have someone. */
export const forPeople = (grants: UnitGrant[], keep: (cwid: string) => boolean): UnitGrant[] =>
  grants.flatMap((g) => {
    const strong = g.strong.filter((m) => keep(m.cwid));
    const look = g.look.filter((m) => keep(m.cwid));
    return strong.length + look.length > 0 ? [{ ...g, strong, look }] : [];
  });
