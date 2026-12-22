/**
 * Report 29 — "Year in review": the numbers a department, division or center
 * puts in a yearly infographic or newsletter, each with the list it counts and
 * a sentence to copy. Plan: Projects/Scholars-Profile-System/plans/
 * 2026-12-15-unit-year-in-review-report-plan.md (approved 2026-12-15).
 *
 * Who counts, by the Count switch (`?count=`):
 *   - "then", the default (Paul, 2026-12-16): full-time and part-time faculty
 *     whose appointment in the unit (`wcm_appointment`) ran in the year, or ended
 *     the year before (`APPOINTMENT_TAIL`). People who have left count, by their
 *     papers, led grants and NIH ids (the `former_faculty_*` tables); they have no
 *     news stories in Scholars, and the page says so. Someone on today's roster
 *     with no appointment on file counts in every year.
 *   - "now": today's roster, for every year.
 * A center (its current members, of any person type) and a unit with no
 * appointments on file (the Library, Cornell colleges) have "now" only.
 * The year is the calendar year, except NIH dollars, which go by the federal
 * fiscal year (October to September).
 *
 * Tiles:
 *   - Publications: distinct papers of the year with a confirmed in-scope
 *     author, less preprints, conference abstracts and papers, books, book
 *     chapters, errata and retractions.
 *   - Top-tier journal papers: those in report 9's journal families
 *     (`JOURNAL_FAMILIES`).
 *   - Journals published in: every journal by count, whatever its impact.
 *   - New grants and awards: one per award an in-scope faculty member leads
 *     (PI, PI-Subaward, Co-PI) that starts in the year, not hidden; plus NIH
 *     competing renewals noticed in the year, which keep their original start.
 *   - NIH funding: RePORTER award amounts for the fiscal year, for awards an
 *     in-scope PI holds through a `person_nih_profile` link, and ONLY when
 *     RePORTER lists WCM as the organization that year (the guard against a
 *     name-matched profile that is someone elsewhere).
 *   - Media mentions (press, with an outlet) and WCM news stories (newsroom),
 *     never added together: approved and shown on the profile, one per story
 *     (a syndicated copy collapses to its lead's URL, across people).
 *
 * Gate: the unit gate (unit Owners and Curators; superuser and comms_steward
 * see every unit). Server-only (`@/lib/db`).
 */
import { db } from "@/lib/db";
import { coreProjectNum } from "@/lib/award-number";
import { JOURNAL_FAMILIES, journalSql } from "@/lib/edit/high-impact-pubs-report";
import { defaultPersonTypes, personFilterSql, UNIT_KINDS } from "@/lib/edit/person-filter";
import type { ReportableUnitKind } from "@/lib/edit/cancer-center-reports";
import { Prisma } from "@/lib/generated/prisma/client";
import { RECENT_SINCE } from "@/lib/wcm-appointments";

/** The faculty a non-center unit counts (Paul, 2026-12-15). */
export const YEAR_IN_REVIEW_PERSON_TYPES = ["full_time_faculty", "part_time_faculty"] as const;
/** Not papers for this count. ReCiter has no book or chapter types. */
// Matched case-insensitively by the column collation, so "preprint" is caught too.
// "conference-abstract" is the stored spelling, not "Conference Abstract".
export const EXCLUDED_PUBLICATION_TYPES = [
  "Preprint",
  "conference-abstract",
  "Conference Paper",
  "Book",
  "Book Chapter",
  "Erratum",
  "Retraction",
] as const;
/** Grant roles that "lead" an award. */
export const LEAD_ROLES = ["PI", "PI-Subaward", "Co-PI"] as const;
/** NIH award type for a competing renewal. */
const COMPETING_RENEWAL = "2";
/** Years the year picker offers, counting back from the current one. */
export const YEAR_CHOICES = 6;
/** Years after an appointment ends that work still counts, as report 7's
 *  `DEFAULT_TAIL`: a paper comes out after its author has left. */
export const APPOINTMENT_TAIL = 1;

export type CountMode = "then" | "now";

/** `?count=`: "now" is today's roster; anything else is the default. */
export const parseCount = (raw: string | string[] | undefined): CountMode =>
  (Array.isArray(raw) ? raw[0] : raw) === "now" ? "now" : "then";

/** The years the page offers, oldest first. */
export function yearChoices(now: Date = new Date()): number[] {
  const current = now.getUTCFullYear();
  return Array.from({ length: YEAR_CHOICES }, (_, i) => current - YEAR_CHOICES + 1 + i);
}

/** `?year=` → a year in the picker's range, else the current year. */
export function parseYear(raw: string | string[] | undefined, now: Date = new Date()): number {
  const current = now.getUTCFullYear();
  const y = Number(Array.isArray(raw) ? raw[0] : raw);
  return Number.isInteger(y) && y > current - YEAR_CHOICES && y <= current ? y : current;
}

/** "FY2026 (October 2025 to September 2026)". */
export function fiscalYearLabel(fy: number): string {
  return `FY${fy} (October ${fy - 1} to September ${fy})`;
}

export function unitValue(kind: ReportableUnitKind, code: string): string | null {
  if (kind === "core") return null;
  return `${UNIT_KINDS[kind].prefix}:${code}`;
}

export function personTypesFor(kind: ReportableUnitKind, code: string): string[] {
  const u = unitValue(kind, code);
  return kind === "center" && u ? defaultPersonTypes([u]) : [...YEAR_IN_REVIEW_PERSON_TYPES];
}

/** `left`: the year their last appointment here ended, for someone with no active profile. */
export type Person = { cwid: string; name: string; left?: number };
export type Paper = { pmid: string; title: string; journal: string | null; people: Person[] };
export type Award = {
  key: string;
  awardNumber: string | null;
  title: string;
  sponsor: string | null;
  start: string | null;
  people: Person[];
  /** Why it counts: it starts in the year, or it is an NIH competing renewal. */
  basis: "start" | "renewal";
};
export type NihAward = {
  core: string;
  projectNum: string | null;
  title: string | null;
  amount: number;
  people: Person[];
};
export type Story = {
  url: string;
  title: string;
  outlet: string | null;
  date: string | null;
  people: Person[];
};

export type YearInReview = {
  year: number;
  /** The people counted: "then" those with an appointment in the year. */
  faculty: Person[];
  /** "then" only: people whose appointment ended the year before, counted too. */
  leftYearBefore: number;
  publications: Paper[];
  /** Every journal with a paper in `publications`, most papers first. */
  topJournals: Array<{ journal: string; count: number }>;
  highImpact: Paper[];
  awards: Award[];
  sponsors: Array<{ name: string; count: number }>;
  nih: { fiscalYear: number; total: number; awards: NihAward[]; loaded: boolean };
  press: Story[];
  topOutlets: Array<{ outlet: string; count: number }>;
  newsroom: Story[];
  /** Approved stories with no date: they cannot be placed in a year. */
  undated: Story[];
  /** Mentions of in-scope faculty still waiting in the review queues. */
  pendingMentions: number;
};

/** Highest count first, then by name; the top `n`. Names that differ only in case
 *  are one name ("Anesthesiology clinics" and "Anesthesiology Clinics" are both on
 *  file), shown in its most common spelling; a tie goes to the lowercase one. */
export function topCounts(values: Iterable<string>, n: number): Array<{ name: string; count: number }> {
  const m = new Map<string, Map<string, number>>();
  for (const v of values) {
    const key = v.trim().toLowerCase();
    const spellings = m.get(key) ?? new Map<string, number>();
    m.set(key, spellings.set(v, (spellings.get(v) ?? 0) + 1));
  }
  return [...m.values()]
    .map((spellings) => ({
      name: [...spellings].sort(([a, x], [b, y]) => y - x || a.localeCompare(b, "en"))[0][0],
      count: [...spellings.values()].reduce((t, c) => t + c, 0),
    }))
    .sort((a, b) => b.count - a.count || a.name.localeCompare(b.name))
    .slice(0, n);
}

export type MentionRow = {
  cwid: string;
  name: string;
  url: string;
  lead_url: string | null;
  title: string;
  outlet: string | null;
  lead_outlet: string | null;
  published_at: Date | null;
};

/** One story per lead URL, across people: a copy (`duplicate_of`) collapses to
 *  its lead's URL, and two people on one story are one story with both named.
 *  The story's date is its earliest dated row. */
export function mergeStories(rows: readonly MentionRow[]): Story[] {
  const by = new Map<string, Story>();
  for (const r of rows) {
    const url = r.lead_url ?? r.url;
    const date = r.published_at ? r.published_at.toISOString().slice(0, 10) : null;
    let s = by.get(url);
    if (!s) {
      s = { url, title: r.title, outlet: r.lead_outlet ?? r.outlet, date, people: [] };
      by.set(url, s);
    }
    if (date && (!s.date || date < s.date)) s.date = date;
    if (!s.people.some((p) => p.cwid === r.cwid)) s.people.push({ cwid: r.cwid, name: r.name });
  }
  return [...by.values()].sort((a, b) => (b.date ?? "").localeCompare(a.date ?? "") || a.title.localeCompare(b.title));
}

export type NihRow = {
  appl_id: number;
  core_project_num: string | null;
  project_num: string | null;
  title: string | null;
  award_amount: number | null;
  pi_profile_ids: unknown;
};

/** The fiscal year's award-years, kept when any PI profile is in scope; one
 *  entry per award (core project number), dollars summed over its rows. */
export function sumNih(rows: readonly NihRow[], personByProfile: ReadonlyMap<number, Person>): NihAward[] {
  const by = new Map<string, NihAward>();
  for (const r of rows) {
    const ids = Array.isArray(r.pi_profile_ids) ? (r.pi_profile_ids as unknown[]).map(Number) : [];
    const people = ids.map((id) => personByProfile.get(id)).filter((p): p is Person => !!p);
    if (people.length === 0) continue;
    const core = r.core_project_num ?? r.project_num ?? String(r.appl_id);
    let a = by.get(core);
    if (!a) {
      a = { core, projectNum: r.project_num, title: r.title, amount: 0, people: [] };
      by.set(core, a);
    }
    a.amount += Number(r.award_amount ?? 0);
    for (const p of people) if (!a.people.some((x) => x.cwid === p.cwid)) a.people.push(p);
  }
  return [...by.values()].sort((x, y) => y.amount - x.amount);
}

/** The year's sentences to copy. Counts only: never the review backlog. */
export function yearInReviewSentences(unitName: string, r: YearInReview): Record<string, string> {
  const n = (v: number, one: string, many: string) => `${v.toLocaleString("en-US")} ${v === 1 ? one : many}`;
  const list = (xs: string[]) =>
    xs.length <= 1 ? (xs[0] ?? "") : `${xs.slice(0, -1).join(", ")} and ${xs[xs.length - 1]}`;
  const usd = (v: number) => `$${Math.round(v).toLocaleString("en-US")}`;
  return {
    publications: `In ${r.year}, ${unitName} faculty published ${n(r.publications.length, "paper", "papers")}.`,
    journals: `Their work appeared in journals including ${list([...new Set(r.highImpact.map((p) => p.journal ?? ""))].filter(Boolean).slice(0, 4))}.`,
    allJournals: `Their work appeared most often in ${list(r.topJournals.slice(0, 3).map((j) => `${j.journal} (${n(j.count, "paper", "papers")})`))}.`,
    awards: `${unitName} faculty received ${n(r.awards.length, "new grant or award", "new grants and awards")} in ${r.year}.`,
    nih: `In federal fiscal year ${r.nih.fiscalYear}, NIH awarded ${unitName} faculty ${usd(r.nih.total)} across ${n(r.nih.awards.length, "award", "awards")}.`,
    sponsors: `Sponsors include ${list(r.sponsors.slice(0, 4).map((s) => s.name))}.`,
    press: `${unitName} faculty appeared in ${n(r.press.length, "outside news story", "outside news stories")} in ${r.year}${r.topOutlets.length ? `, in outlets including ${list(r.topOutlets.slice(0, 3).map((o) => o.outlet))}` : ""}.`,
    newsroom: `Weill Cornell Medicine published ${n(r.newsroom.length, "news story", "news stories")} about ${unitName} faculty in ${r.year}.`,
  };
}

export type UnitAppointment = {
  cwid: string;
  given_name: string | null;
  surname: string | null;
  dept_code: string | null;
  div_code: string | null;
  start_date: Date | null;
  end_date: Date | null;
};

/** The appointments held in the unit, from every row of its department. Most
 *  past rows name no division: one counts for a division when that is the only
 *  division the person's other rows name. Pure. */
export function unitAppointments(
  rows: readonly UnitAppointment[],
  kind: "department" | "division",
  code: string,
): UnitAppointment[] {
  if (kind === "department") return rows.filter((r) => r.dept_code === code);
  const divisions = new Map<string, Set<string>>();
  for (const r of rows)
    if (r.div_code) divisions.set(r.cwid, (divisions.get(r.cwid) ?? new Set()).add(r.div_code));
  return rows.filter((r) => {
    const only = divisions.get(r.cwid);
    return r.div_code ? r.div_code === code : only?.size === 1 && only.has(code);
  });
}

/** Who held an appointment in the year, and who counts: they, and those whose
 *  appointment ended within `APPOINTMENT_TAIL` years before it. Pure. */
export function facultyOf(
  year: number,
  appointments: readonly UnitAppointment[],
): { held: Set<string>; counted: Set<string> } {
  const held = new Set<string>();
  const counted = new Set<string>();
  for (const a of appointments) {
    if (a.start_date && a.start_date.getUTCFullYear() > year) continue;
    const end = a.end_date?.getUTCFullYear() ?? Infinity;
    if (end >= year) held.add(a.cwid);
    if (end + APPOINTMENT_TAIL >= year) counted.add(a.cwid);
  }
  return { held, counted };
}

/** One year's row of the year-by-year table. */
export type YearCounts = {
  year: number;
  faculty: number;
  publications: number;
  highImpact: number;
  awards: number;
  /** null: the RePORTER rows have not loaded. */
  nih: number | null;
  press: number;
  newsroom: number;
};

export type FormerData = "papers" | "grants" | "NIH funding";

export type YearInReviewPage = {
  /** What the page counts: "now" when the unit has no switch, whatever was asked. */
  count: CountMode;
  hasSwitch: boolean;
  /** People on today's roster with no appointment on file, counted every year ("then"). */
  undated: number;
  /** "then" only: what has not loaded yet for people who have left. */
  formerMissing: FormerData[];
  selected: YearInReview;
  byYear: YearCounts[];
};

type AuthorRow = { pmid: string; year: number; cwid: string; hi: number | bigint };
type GrantRow = {
  cwid: string;
  external_id: string;
  award_number: string | null;
  title: string;
  sponsor: string | null;
  start_date: Date;
};
type NihYearRow = NihRow & { fiscal_year: number };
type RenewalRow = NihRow & { award_notice_date: Date };

/** The rows every year's numbers come from, for everyone counted in any of them. */
export type YearInReviewRows = {
  authors: readonly AuthorRow[];
  grants: readonly GrantRow[];
  profiles: ReadonlyArray<{ cwid: string; nih_profile_id: number }>;
  nih: readonly NihYearRow[];
  renewals: readonly RenewalRow[];
  nihLoaded: boolean;
  mentions: readonly MentionRow[];
  pending: ReadonlyArray<{ cwid: string; n: number | bigint }>;
};

const num = (v: number | bigint | string | null) => Number(v ?? 0);

/** One year, for the people counted in it. `papers` gives titles and journals;
 *  a pmid it lacks keeps the pmid as its title (the table needs counts only). Pure. */
export function buildYear(
  year: number,
  faculty: Person[],
  counted: ReadonlyMap<string, Person>,
  rows: YearInReviewRows,
  papers: ReadonlyMap<string, { title: string; journal: string | null }>,
): YearInReview {
  const byPmid = new Map<string, Paper>();
  const highImpact = new Set<string>();
  for (const a of rows.authors) {
    const person = counted.get(a.cwid);
    if (!person || Number(a.year) !== year) continue;
    let p = byPmid.get(a.pmid);
    if (!p) {
      const meta = papers.get(a.pmid);
      p = { pmid: a.pmid, title: meta?.title ?? a.pmid, journal: meta?.journal ?? null, people: [] };
      byPmid.set(a.pmid, p);
    }
    if (num(a.hi) === 1) highImpact.add(a.pmid);
    if (!p.people.some((x) => x.cwid === person.cwid)) p.people.push(person);
  }
  const publications = [...byPmid.values()].sort((a, b) => a.title.localeCompare(b.title));

  const personByProfile = new Map<number, Person>();
  for (const p of rows.profiles) {
    const person = counted.get(p.cwid);
    if (person) personByProfile.set(Number(p.nih_profile_id), person);
  }

  // New grants and awards: one per award, InfoEd and RePORTER rows alike.
  const awards = new Map<string, Award>();
  for (const g of rows.grants) {
    const person = counted.get(g.cwid);
    if (!person || g.start_date.getUTCFullYear() !== year) continue;
    const key = coreProjectNum(g.award_number) ?? g.award_number ?? g.external_id;
    const a = awards.get(key);
    if (a) {
      if (!a.people.some((p) => p.cwid === person.cwid)) a.people.push(person);
      continue;
    }
    awards.set(key, {
      key,
      awardNumber: g.award_number,
      title: g.title,
      sponsor: g.sponsor,
      start: g.start_date.toISOString().slice(0, 10),
      people: [person],
      basis: "start",
    });
  }
  const renewals = rows.renewals.filter((r) => r.award_notice_date.getUTCFullYear() === year);
  for (const r of sumNih(renewals, personByProfile)) {
    if (awards.has(r.core)) continue;
    awards.set(r.core, {
      key: r.core,
      awardNumber: r.projectNum,
      title: r.title ?? r.core,
      sponsor: "National Institutes of Health",
      start: null,
      people: r.people,
      basis: "renewal",
    });
  }
  const awardList = [...awards.values()].sort((a, b) => (a.start ?? "9").localeCompare(b.start ?? "9"));

  const nihAwards = sumNih(
    rows.nih.filter((r) => Number(r.fiscal_year) === year),
    personByProfile,
  );
  const sponsorNames = awardList.map((a) => a.sponsor).filter((s): s is string => !!s);
  if (nihAwards.length > 0 && !sponsorNames.includes("National Institutes of Health")) {
    sponsorNames.push("National Institutes of Health");
  }

  const mentions = rows.mentions.filter((m) => counted.has(m.cwid));
  const inYear = (s: Story) => s.date !== null && s.date.startsWith(String(year));
  const pressAll = mergeStories(mentions.filter((m) => m.outlet !== null));
  const newsAll = mergeStories(mentions.filter((m) => m.outlet === null));
  const press = pressAll.filter(inYear);

  return {
    year,
    faculty,
    leftYearBefore: 0,
    publications,
    topJournals: topCounts(
      publications.map((p) => p.journal).filter((j): j is string => !!j),
      Infinity,
    ).map(({ name, count }) => ({ journal: name, count })),
    highImpact: publications.filter((p) => highImpact.has(p.pmid)),
    awards: awardList,
    sponsors: topCounts(sponsorNames, 10),
    nih: {
      fiscalYear: year,
      total: nihAwards.reduce((t, a) => t + a.amount, 0),
      awards: nihAwards,
      loaded: rows.nihLoaded,
    },
    press,
    topOutlets: topCounts(
      press.map((s) => s.outlet).filter((o): o is string => !!o),
      5,
    ).map(({ name, count }) => ({ outlet: name, count })),
    newsroom: newsAll.filter(inYear),
    undated: [...pressAll, ...newsAll].filter((s) => s.date === null),
    pendingMentions: rows.pending.reduce((t, p) => t + (counted.has(p.cwid) ? num(p.n) : 0), 0),
  };
}

/** `active`: people with an active profile. `former`: everyone else counted, whose
 *  papers, grants and NIH ids are in the `former_faculty_*` tables. */
async function loadRows(
  active: readonly string[],
  former: readonly string[],
  from: number,
  to: number,
): Promise<YearInReviewRows> {
  const day = (year: number) => new Date(Date.UTC(year, 0, 1));
  const counts = Prisma.sql`p.year BETWEEN ${from} AND ${to}
       AND (p.publication_type IS NULL OR p.publication_type NOT IN (${Prisma.join([...EXCLUDED_PUBLICATION_TYPES])}))`;
  const hi = Prisma.sql`(1 = 1 ${journalSql(JOURNAL_FAMILIES.map((f) => f.key))}) AS hi`;
  const formerAuthors =
    former.length === 0
      ? []
      : await db.read.$queryRaw<AuthorRow[]>`
          SELECT p.pmid, p.year, p.cwid, ${hi}
            FROM former_faculty_publication p
           WHERE p.cwid IN (${Prisma.join([...former])}) AND ${counts}`;
  // An empty list is a SQL error; no one's CWID is blank.
  const inCohort = Prisma.join(active.length > 0 ? [...active] : [""]);
  const inFormer = Prisma.join(former.length > 0 ? [...former] : [""]);
  const shown = (externalId: Prisma.Sql) => Prisma.sql`NOT EXISTS (
    SELECT 1 FROM suppression su
     WHERE su.entity_type = 'grant' AND su.entity_id = ${externalId} AND su.revoked_at IS NULL)`;

  const [authors, grants, profiles, nih, nihAny, renewals, mentions, pending] = await Promise.all([
    db.read.$queryRaw<AuthorRow[]>`
      SELECT DISTINCT p.pmid, p.year, pa.cwid, ${hi}
        FROM publication_author pa
        JOIN publication p ON p.pmid = pa.pmid
       WHERE pa.is_confirmed = 1 AND pa.cwid IN (${inCohort}) AND ${counts}`,
    db.read.$queryRaw<GrantRow[]>`
      SELECT g.cwid, g.external_id, g.award_number, g.title,
             COALESCE(g.prime_sponsor, g.direct_sponsor, g.funder) AS sponsor, g.start_date
        FROM \`grant\` g
       WHERE g.cwid IN (${inCohort}) AND g.role IN (${Prisma.join([...LEAD_ROLES])})
         AND g.start_date >= ${day(from)} AND g.start_date < ${day(to + 1)}
         AND ${shown(Prisma.sql`g.external_id`)}
      UNION ALL
      SELECT f.cwid, f.external_id, f.award_number, f.title, f.sponsor, f.start_date
        FROM former_faculty_grant f
       WHERE f.cwid IN (${inFormer})
         AND f.start_date >= ${day(from)} AND f.start_date < ${day(to + 1)}
         AND ${shown(Prisma.sql`f.external_id`)}`,
    db.read.$queryRaw<Array<{ cwid: string; nih_profile_id: number }>>`
      SELECT cwid, nih_profile_id FROM person_nih_profile WHERE cwid IN (${inCohort})
      UNION ALL
      SELECT cwid, nih_profile_id FROM former_faculty_nih_profile WHERE cwid IN (${inFormer})`,
    db.read.$queryRaw<NihYearRow[]>`
      SELECT appl_id, core_project_num, project_num, title, award_amount, pi_profile_ids, fiscal_year
        FROM nih_award_year WHERE fiscal_year BETWEEN ${from} AND ${to} AND is_wcm = 1`,
    db.read.$queryRaw<Array<{ n: bigint }>>`SELECT COUNT(*) AS n FROM nih_award_year`,
    db.read.$queryRaw<RenewalRow[]>`
      SELECT appl_id, core_project_num, project_num, title, award_amount, pi_profile_ids, award_notice_date
        FROM nih_award_year
       WHERE is_wcm = 1 AND award_type = ${COMPETING_RENEWAL}
         AND award_notice_date >= ${day(from)} AND award_notice_date < ${day(to + 1)}`,
    db.read.$queryRaw<MentionRow[]>`
      SELECT nm.cwid, s.preferred_name AS name, nm.url, ld.url AS lead_url, nm.title, nm.outlet,
             COALESCE(ld.credited_outlet, ld.outlet) AS lead_outlet,
             COALESCE(ld.published_at, nm.published_at) AS published_at
        FROM news_mention nm
        JOIN scholar s ON s.cwid = nm.cwid
        -- \`ld\`, not \`lead\`: LEAD is a reserved word in MySQL 8.
        LEFT JOIN news_mention ld ON ld.id = nm.duplicate_of
       WHERE nm.cwid IN (${inCohort}) AND nm.status = 'published' AND nm.show_on_profile = 1`,
    db.read.$queryRaw<Array<{ cwid: string; n: bigint }>>`
      SELECT cwid, COUNT(*) AS n FROM news_mention WHERE cwid IN (${inCohort}) AND status = 'pending' GROUP BY cwid`,
  ]);
  return {
    authors: [...authors, ...formerAuthors],
    grants,
    profiles,
    nih,
    renewals,
    nihLoaded: num(nihAny[0]?.n ?? 0) > 0,
    mentions,
    pending,
  };
}

/** Titles and journals of the papers the page lists. The main import's row wins. */
async function loadPapers(pmids: readonly string[]) {
  const out = new Map<string, { title: string; journal: string | null }>();
  if (pmids.length === 0) return out;
  const list = Prisma.join([...pmids]);
  type Row = { pmid: string; title: string; journal: string | null };
  const [former, main] = await Promise.all([
    db.read.$queryRaw<Row[]>`SELECT pmid, title, journal FROM former_faculty_publication WHERE pmid IN (${list})`,
    db.read.$queryRaw<Row[]>`SELECT pmid, title, journal FROM publication WHERE pmid IN (${list})`,
  ]);
  for (const p of [...former, ...main]) out.set(p.pmid, { title: p.title, journal: p.journal });
  return out;
}

/** Everything the page shows, for one unit: the chosen year in full, and every
 *  year's counts. */
export async function loadYearInReview(
  kind: ReportableUnitKind,
  code: string,
  year: number,
  asked: CountMode = "then",
  now: Date = new Date(),
): Promise<YearInReviewPage> {
  const u = unitValue(kind, code);
  const filter = personFilterSql(
    { types: personTypesFor(kind, code), unitValues: u ? [u] : [] },
    { scholar: "s", centerMembership: "cm" },
  );
  const cohort = u
    ? await db.read.$queryRaw<Array<{ cwid: string; preferred_name: string }>>`
        SELECT s.cwid, s.preferred_name FROM scholar s
         WHERE s.deleted_at IS NULL AND s.status = 'active' ${filter}`
    : [];
  const appointments =
    kind === "department" || kind === "division"
      ? unitAppointments(
          await db.read.$queryRaw<UnitAppointment[]>`
            SELECT cwid, given_name, surname, dept_code, div_code, start_date, end_date
              FROM wcm_appointment
             WHERE person_type IN (${Prisma.join([...YEAR_IN_REVIEW_PERSON_TYPES])})
               AND (is_current = 1 OR end_date >= ${RECENT_SINCE})
               AND ${
                 kind === "department"
                   ? Prisma.sql`dept_code = ${code}`
                   : Prisma.sql`(div_code = ${code} OR dept_code = (SELECT dept_code FROM division WHERE code = ${code}))`
               }`,
          kind,
          code,
        )
      : [];
  const hasSwitch = appointments.length > 0;
  const count: CountMode = hasSwitch ? asked : "now";

  const people = new Map<string, Person>(
    cohort.map((c) => [c.cwid, { cwid: c.cwid, name: c.preferred_name }]),
  );
  const onFile = new Set(appointments.map((a) => a.cwid));
  const undated = count === "then" ? [...people.keys()].filter((c) => !onFile.has(c)) : [];
  const active = new Set(people.keys());
  if (count === "then") {
    const others = [...onFile].filter((c) => !people.has(c));
    const profiles =
      others.length === 0
        ? []
        : await db.read.$queryRaw<Array<{ cwid: string; preferred_name: string }>>`
            SELECT cwid, preferred_name FROM scholar
             WHERE deleted_at IS NULL AND status = 'active' AND cwid IN (${Prisma.join(others)})`;
    for (const p of profiles) {
      people.set(p.cwid, { cwid: p.cwid, name: p.preferred_name });
      active.add(p.cwid);
    }
    for (const a of appointments) {
      if (active.has(a.cwid)) continue;
      const end = a.end_date && a.end_date < now ? a.end_date.getUTCFullYear() : Infinity;
      const left = Math.max(people.get(a.cwid)?.left ?? (people.has(a.cwid) ? Infinity : 0), end);
      people.set(a.cwid, {
        cwid: a.cwid,
        name: `${a.given_name ?? ""} ${a.surname ?? ""}`.trim() || a.cwid,
        ...(left !== Infinity ? { left } : {}),
      });
    }
  }

  const years = yearChoices(now);
  const everyone = [...people.keys()];
  const rosters = new Map(
    years.map((y) => {
      if (count === "now") return [y, { held: everyone, counted: everyone }] as const;
      const f = facultyOf(y, appointments);
      return [y, { held: [...undated, ...f.held], counted: [...undated, ...f.counted] }] as const;
    }),
  );
  const any = new Set([...rosters.values()].flatMap((r) => r.counted));
  const former = [...any].filter((c) => !active.has(c));
  const rows = await loadRows([...any].filter((c) => active.has(c)), former, years[0], years[years.length - 1]);

  const build = (y: number, papers: Parameters<typeof buildYear>[4]) => {
    const { held, counted } = rosters.get(y)!;
    const faculty = held.map((c) => people.get(c)!).sort((a, b) => a.name.localeCompare(b.name));
    return {
      ...buildYear(y, faculty, new Map(counted.map((c) => [c, people.get(c)!])), rows, papers),
      leftYearBefore: counted.length - held.length,
    };
  };
  const bare = new Map(years.map((y) => [y, build(y, new Map())]));
  const selected = build(year, await loadPapers(bare.get(year)!.publications.map((p) => p.pmid)));

  const formerMissing: FormerData[] = [];
  if (former.length > 0) {
    const [has] = await db.read.$queryRaw<Array<{ papers: number; grants: number; nih: number }>>`
      SELECT EXISTS (SELECT 1 FROM former_faculty_publication) AS papers,
             EXISTS (SELECT 1 FROM former_faculty_grant) AS \`grants\`,
             EXISTS (SELECT 1 FROM former_faculty_nih_profile) AS nih`;
    if (num(has.papers) === 0) formerMissing.push("papers");
    if (num(has.grants) === 0) formerMissing.push("grants");
    if (num(has.nih) === 0) formerMissing.push("NIH funding");
  }

  return {
    count,
    hasSwitch,
    undated: undated.length,
    formerMissing,
    selected,
    byYear: [...bare.values()].map((r) => ({
      year: r.year,
      faculty: r.faculty.length,
      publications: r.publications.length,
      highImpact: r.highImpact.length,
      awards: r.awards.length,
      nih: r.nih.loaded ? r.nih.total : null,
      press: r.press.length,
      newsroom: r.newsroom.length,
    })),
  };
}
