/**
 * Report 29 — "Year in review": the numbers a department, division or center
 * puts in a yearly infographic or newsletter, each with the list it counts and
 * a sentence to copy. Plan: Projects/Scholars-Profile-System/plans/
 * 2026-12-15-unit-year-in-review-report-plan.md (approved 2026-12-15).
 *
 * Who counts: today's roster of full-time and part-time faculty in the unit (a
 * center: its current members, of any person type, the suite's center rule).
 * The year is the calendar year, except NIH dollars, which go by the federal
 * fiscal year (October to September).
 *
 * Tiles:
 *   - Publications: distinct papers of the year with a confirmed in-scope
 *     author, less preprints, conference abstracts and papers, books, book
 *     chapters, errata and retractions.
 *   - Journals: top journals by count, and the papers in report 9's top-tier
 *     journal families (`JOURNAL_FAMILIES`).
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
export const YEAR_CHOICES = 5;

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

export type Person = { cwid: string; name: string };
export type Paper = { pmid: string; title: string; journal: string | null };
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
  facultyCount: number;
  publications: Paper[];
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

/** Highest count first, then by name; the top `n`. */
export function topCounts(values: Iterable<string>, n: number): Array<{ name: string; count: number }> {
  const m = new Map<string, number>();
  for (const v of values) m.set(v, (m.get(v) ?? 0) + 1);
  return [...m]
    .map(([name, count]) => ({ name, count }))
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
    journals:
      r.highImpact.length > 0
        ? `Their work appeared in journals including ${list([...new Set(r.highImpact.map((p) => p.journal ?? ""))].filter(Boolean).slice(0, 4))}.`
        : `Their work appeared most often in ${list(r.topJournals.slice(0, 3).map((j) => j.journal))}.`,
    awards: `${unitName} faculty received ${n(r.awards.length, "new grant or award", "new grants and awards")} in ${r.year}.`,
    nih: `In federal fiscal year ${r.nih.fiscalYear}, NIH awarded ${unitName} faculty ${usd(r.nih.total)} across ${n(r.nih.awards.length, "award", "awards")}.`,
    sponsors: `Sponsors include ${list(r.sponsors.slice(0, 4).map((s) => s.name))}.`,
    press: `${unitName} faculty appeared in ${n(r.press.length, "outside news story", "outside news stories")} in ${r.year}${r.topOutlets.length ? `, in outlets including ${list(r.topOutlets.slice(0, 3).map((o) => o.outlet))}` : ""}.`,
    newsroom: `Weill Cornell Medicine published ${n(r.newsroom.length, "news story", "news stories")} about ${unitName} faculty in ${r.year}.`,
  };
}

const num = (v: number | bigint | string | null) => Number(v ?? 0);

/** Everything the page shows, for one unit and year. */
export async function loadYearInReview(kind: ReportableUnitKind, code: string, year: number): Promise<YearInReview> {
  const u = unitValue(kind, code);
  const types = personTypesFor(kind, code);
  const filter = personFilterSql({ types, unitValues: u ? [u] : [] }, { scholar: "s", centerMembership: "cm" });
  const cohort = u
    ? await db.read.$queryRaw<Array<{ cwid: string; preferred_name: string }>>`
        SELECT s.cwid, s.preferred_name FROM scholar s
         WHERE s.deleted_at IS NULL AND s.status = 'active' ${filter}`
    : [];
  const people = new Map(cohort.map((c) => [c.cwid, { cwid: c.cwid, name: c.preferred_name }]));
  const cwids = [...people.keys()];
  const empty: YearInReview = {
    year,
    facultyCount: 0,
    publications: [],
    topJournals: [],
    highImpact: [],
    awards: [],
    sponsors: [],
    nih: { fiscalYear: year, total: 0, awards: [], loaded: true },
    press: [],
    topOutlets: [],
    newsroom: [],
    undated: [],
    pendingMentions: 0,
  };
  if (cwids.length === 0) return empty;
  const inCohort = Prisma.join(cwids);

  const pubSql = (extra: Prisma.Sql) => db.read.$queryRaw<Array<{ pmid: string; title: string; journal: string | null }>>`
    SELECT DISTINCT p.pmid, p.title, p.journal
      FROM publication_author pa
      JOIN publication p ON p.pmid = pa.pmid
     WHERE pa.is_confirmed = 1 AND pa.cwid IN (${inCohort}) AND p.year = ${year}
       AND (p.publication_type IS NULL OR p.publication_type NOT IN (${Prisma.join([...EXCLUDED_PUBLICATION_TYPES])}))
       ${extra}
     ORDER BY p.title`;

  const [publications, highImpact, grantRows, profiles, nihRows, nihAny, renewals, mentions, pending] = await Promise.all([
    pubSql(Prisma.empty),
    pubSql(journalSql(JOURNAL_FAMILIES.map((f) => f.key))),
    db.read.$queryRaw<
      Array<{
        cwid: string;
        external_id: string;
        award_number: string | null;
        title: string;
        sponsor: string | null;
        start_date: Date;
      }>
    >`
      SELECT g.cwid, g.external_id, g.award_number, g.title,
             COALESCE(g.prime_sponsor, g.direct_sponsor, g.funder) AS sponsor, g.start_date
        FROM \`grant\` g
       WHERE g.cwid IN (${inCohort}) AND g.role IN (${Prisma.join([...LEAD_ROLES])})
         AND g.start_date >= ${new Date(Date.UTC(year, 0, 1))} AND g.start_date < ${new Date(Date.UTC(year + 1, 0, 1))}
         AND NOT EXISTS (SELECT 1 FROM suppression su
                          WHERE su.entity_type = 'grant' AND su.entity_id = g.external_id AND su.revoked_at IS NULL)`,
    db.read.$queryRaw<Array<{ cwid: string; nih_profile_id: number }>>`
      SELECT cwid, nih_profile_id FROM person_nih_profile WHERE cwid IN (${inCohort})`,
    db.read.$queryRaw<NihRow[]>`
      SELECT appl_id, core_project_num, project_num, title, award_amount, pi_profile_ids
        FROM nih_award_year WHERE fiscal_year = ${year} AND is_wcm = 1`,
    db.read.$queryRaw<Array<{ n: bigint }>>`SELECT COUNT(*) AS n FROM nih_award_year`,
    db.read.$queryRaw<Array<NihRow & { award_notice_date: Date | null }>>`
      SELECT appl_id, core_project_num, project_num, title, award_amount, pi_profile_ids, award_notice_date
        FROM nih_award_year
       WHERE is_wcm = 1 AND award_type = ${COMPETING_RENEWAL}
         AND award_notice_date >= ${new Date(Date.UTC(year, 0, 1))} AND award_notice_date < ${new Date(Date.UTC(year + 1, 0, 1))}`,
    db.read.$queryRaw<MentionRow[]>`
      SELECT nm.cwid, s.preferred_name AS name, nm.url, ld.url AS lead_url, nm.title, nm.outlet,
             COALESCE(ld.credited_outlet, ld.outlet) AS lead_outlet,
             COALESCE(ld.published_at, nm.published_at) AS published_at
        FROM news_mention nm
        JOIN scholar s ON s.cwid = nm.cwid
        -- \`ld\`, not \`lead\`: LEAD is a reserved word in MySQL 8.
        LEFT JOIN news_mention ld ON ld.id = nm.duplicate_of
       WHERE nm.cwid IN (${inCohort}) AND nm.status = 'published' AND nm.show_on_profile = 1`,
    db.read.$queryRaw<Array<{ n: bigint }>>`
      SELECT COUNT(*) AS n FROM news_mention WHERE cwid IN (${inCohort}) AND status = 'pending'`,
  ]);

  const personByProfile = new Map<number, Person>();
  for (const p of profiles) {
    const person = people.get(p.cwid);
    if (person) personByProfile.set(Number(p.nih_profile_id), person);
  }

  // New grants and awards: one per award, InfoEd and RePORTER rows alike.
  const awards = new Map<string, Award>();
  for (const g of grantRows) {
    const key = coreProjectNum(g.award_number) ?? g.award_number ?? g.external_id;
    const person = people.get(g.cwid)!;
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

  const nihAwards = sumNih(nihRows, personByProfile);
  const nihTotal = nihAwards.reduce((t, a) => t + a.amount, 0);
  const sponsorNames = awardList.map((a) => a.sponsor).filter((s): s is string => !!s);
  if (nihAwards.length > 0 && !sponsorNames.includes("National Institutes of Health")) {
    sponsorNames.push("National Institutes of Health");
  }

  const inYear = (s: Story) => s.date !== null && s.date.startsWith(String(year));
  const pressAll = mergeStories(mentions.filter((m) => m.outlet !== null));
  const newsAll = mergeStories(mentions.filter((m) => m.outlet === null));
  const press = pressAll.filter(inYear);

  return {
    year,
    facultyCount: cwids.length,
    publications,
    topJournals: topCounts(
      publications.map((p) => p.journal).filter((j): j is string => !!j),
      10,
    ).map(({ name, count }) => ({ journal: name, count })),
    highImpact,
    awards: awardList,
    sponsors: topCounts(sponsorNames, 10),
    nih: { fiscalYear: year, total: nihTotal, awards: nihAwards, loaded: num(nihAny[0]?.n ?? 0) > 0 },
    press,
    topOutlets: topCounts(
      press.map((s) => s.outlet).filter((o): o is string => !!o),
      5,
    ).map(({ name, count }) => ({ outlet: name, count })),
    newsroom: newsAll.filter(inYear),
    undated: [...pressAll, ...newsAll].filter((s) => s.date === null),
    pendingMentions: num(pending[0]?.n ?? 0),
  };
}
