/**
 * The COI office views on `/edit/coi` (plan
 * `2026-12-01-coi-office-dashboard-plan.md`, PR 3): the Overview aggregates
 * and the Suggestions queue. The Scholars tab keeps its own query
 * (`lib/api/data-quality.ts`).
 *
 * `coi_gap_candidate` holds one row per (scholar, paper, entity). The
 * Suggestions queue is one row per (scholar, company key), the papers being the
 * evidence inside the row. The company key is
 * `COALESCE(canonical_entity, normalized_entity)`: `canonical_entity` is NULL
 * when the canonicalizer has no match, and on rows a recompute hasn't touched.
 * The grouping, sorting and paging all happen in the database; only the
 * page's rows are read back in full.
 *
 * Scope, the same rule for every view here: live WCM scholars (not deleted,
 * campus `wcm`), with doctoral students and alumni left out unless the caller
 * includes them (superuser only; the page decides). NULL person types stay in,
 * as on the roster.
 *
 * Authorization is the page's job: Overview is aggregates only (every
 * `/edit/coi` viewer); Suggestions is item-level and the page refuses it
 * unless `canViewCoiItemLevel`. Read-only: nothing here writes.
 *
 * Server-only. Takes its client as a parameter (never `@/lib/db`), so it loads
 * under vitest with a fake.
 */
import "server-only";

import { LEADERSHIP_TIER } from "@/lib/api/prominence";
import {
  COI_AGE_BUCKETS,
  COI_AGE_FILTERS,
  mostActionableStatus,
  OVERVIEW_DEPARTMENTS,
  SUGGESTIONS_PAGE_SIZE,
  type CoiAgeBucket,
  type CoiSuggestionParams,
  type SuggestionSort,
} from "@/lib/edit/coi-office-params";
import { personFilterSql } from "@/lib/edit/person-filter";
import { Prisma, type PrismaClient } from "@/lib/generated/prisma/client";

export type CoiOfficeClient = Pick<PrismaClient, "$queryRaw">;

/** Doctoral students and alumni: no public profile (`HIDDEN_ROLES`,
 *  `lib/api/data-quality.ts`). */
export const HIDDEN_ROLES = ["doctoral_student", "doctoral_student_md", "affiliate_alumni"] as const;

/**
 * The (scholar, company) group key's company half:
 * `COALESCE(canonical_entity, normalized_entity)`, read from the VIRTUAL
 * generated column `company_key` (same value, same collation), which the
 * `(company_key, status, tier, cwid)` index serves. Migration
 * `coi_gap_candidate_company_key`.
 */
export const COMPANY_KEY_SQL = Prisma.raw("c.company_key");

/**
 * `FORCE INDEX` for the `(company_key, status, tier, cwid)` index, on reads of
 * many companies' open rows. MySQL otherwise picks `(status, tier)` there and
 * reads (then sorts) every open row; through this index those reads are
 * index-only, in key order. Use with `STRAIGHT_JOIN` (`c` first).
 */
export const COMPANY_KEY_INDEX_SQL = Prisma.raw(
  "FORCE INDEX (coi_gap_candidate_company_key_status_tier_cwid_idx)",
);

const MS_PER_DAY = 24 * 60 * 60 * 1000;

/** A raw-SQL count/number (BigInt, Decimal, string or number) as a JS number. */
export function num(v: unknown): number {
  if (v === null || v === undefined) return 0;
  if (typeof v === "number") return v;
  if (typeof v === "bigint") return Number(v);
  const n = Number(String(v));
  return Number.isFinite(n) ? n : 0;
}

function numOrNull(v: unknown): number | null {
  return v === null || v === undefined ? null : num(v);
}

/** A MySQL boolean (TINYINT 0/1, BigInt, or a JS boolean) or NULL. */
export function sqlBool(v: unknown): boolean | null {
  if (v === null || v === undefined) return null;
  if (typeof v === "boolean") return v;
  return num(v) !== 0;
}

export function dateOrNull(v: unknown): Date | null {
  if (v === null || v === undefined) return null;
  const d = v instanceof Date ? v : new Date(String(v));
  return Number.isNaN(d.getTime()) ? null : d;
}

/** Whole days from `from` to `now`, never negative. */
export function daysBetween(from: Date, now: Date): number {
  return Math.max(0, Math.floor((now.getTime() - from.getTime()) / MS_PER_DAY));
}

/** Escape LIKE wildcards in user text (MySQL's default escape is `\`). */
export function likeContains(text: string): string {
  return `%${text.replace(/[\\%_]/g, (m) => `\\${m}`)}%`;
}

/** The scholar half of every query's scope (alias `s`). */
export function scholarScopeSql(includeStudents: boolean): Prisma.Sql {
  const base = Prisma.sql`s.deleted_at IS NULL AND s.campus = 'wcm'`;
  if (includeStudents) return base;
  return Prisma.sql`${base} AND (s.role_category IS NULL OR s.role_category NOT IN (${Prisma.join([
    ...HIDDEN_ROLES,
  ])}))`;
}

/**
 * The candidate's scholar has at least one WRG disclosure on file (any
 * `coi_activity` row). A semi-join on `coi_activity(cwid)` (indexed), so the
 * negation is an anti-join, not a scan.
 */
const HAS_DISCLOSURE_SQL = Prisma.sql`EXISTS (SELECT 1 FROM coi_activity a WHERE a.cwid = c.cwid)`;

/** Candidate rows joined to their scholar, department, division and paper. */
export const FROM_SQL = Prisma.sql`FROM coi_gap_candidate c
  JOIN scholar s ON s.cwid = c.cwid
  LEFT JOIN department d ON d.code = s.dept_code
  LEFT JOIN division dv ON dv.code = s.div_code
  LEFT JOIN publication p ON p.pmid = c.pmid`;

/**
 * `FROM_SQL` with the candidate rows read first (`STRAIGHT_JOIN`). MySQL
 * underestimates the in-scope scholars about 15-fold (~600 against ~9k), so
 * on its own it starts from the scholars and reads every one's candidate rows
 * to keep one company's: ~1 s per read on staging. Only for reads whose
 * candidate rows are narrowed by an index (one company key).
 */
export const FROM_CANDIDATES_FIRST_SQL = Prisma.sql`FROM coi_gap_candidate c
  STRAIGHT_JOIN scholar s ON s.cwid = c.cwid
  LEFT JOIN department d ON d.code = s.dept_code
  LEFT JOIN division dv ON dv.code = s.div_code
  LEFT JOIN publication p ON p.pmid = c.pmid`;

/** The Suggestions reads' `FROM`: candidates first when filtered to one company. */
export function suggestionFromSql(p: Pick<CoiSuggestionParams, "companyKey">): Prisma.Sql {
  return p.companyKey ? FROM_CANDIDATES_FIRST_SQL : FROM_SQL;
}

/** Open age in days, as SQL (`COALESCE(opened_at, first_seen_at)`). */
function openDaysSql(now: Date): Prisma.Sql {
  return Prisma.sql`TIMESTAMPDIFF(DAY, COALESCE(c.opened_at, c.first_seen_at), ${now})`;
}

/**
 * The row-level `WHERE` for the Suggestions queue: scope plus every filter.
 * Filters apply to the papers, before grouping: a (scholar, company) row
 * appears when any of its papers match, and shows only those papers.
 */
export function suggestionWhereSql(
  p: Omit<CoiSuggestionParams, "sort" | "dir" | "page">,
  now: Date,
): Prisma.Sql {
  const parts: Prisma.Sql[] = [scholarScopeSql(p.includeStudents)];
  if (p.tier !== "all") parts.push(Prisma.sql`c.tier = ${p.tier}`);
  if (p.age) parts.push(Prisma.sql`c.status = 'new'`);
  else if (p.status !== "all") parts.push(Prisma.sql`c.status = ${p.status}`);
  if (p.reason === "none") parts.push(Prisma.sql`c.feedback_reason IS NULL`);
  else if (p.reason) parts.push(Prisma.sql`c.feedback_reason = ${p.reason}`);
  if (p.resolvedBy === "disclosure") parts.push(Prisma.sql`c.resolved_by_disclosure = TRUE`);
  else if (p.resolvedBy === "other") parts.push(Prisma.sql`c.resolved_by_disclosure = FALSE`);
  else if (p.resolvedBy === "unknown") parts.push(Prisma.sql`c.resolved_by_disclosure IS NULL`);
  if (p.age) {
    const b = COI_AGE_FILTERS.find((x) => x.key === p.age)!;
    parts.push(
      b.max === null
        ? Prisma.sql`${openDaysSql(now)} >= ${b.min}`
        : Prisma.sql`${openDaysSql(now)} BETWEEN ${b.min} AND ${b.max}`,
    );
  }
  if (p.company) {
    const like = likeContains(p.company);
    parts.push(
      Prisma.sql`(c.entity LIKE ${like} OR c.normalized_entity LIKE ${like} OR c.canonical_entity LIKE ${like})`,
    );
  }
  // Exact key, under the column collation: the GROUP BY's own notion of one company.
  if (p.companyKey) parts.push(Prisma.sql`${COMPANY_KEY_SQL} = ${p.companyKey}`);
  if (p.yearFrom !== null) parts.push(Prisma.sql`p.year >= ${p.yearFrom}`);
  if (p.yearTo !== null) parts.push(Prisma.sql`p.year <= ${p.yearTo}`);
  if (p.leadership) parts.push(Prisma.sql`s.roster_leadership_tier < ${LEADERSHIP_TIER.none}`);
  if (p.disclosures === "none") parts.push(Prisma.sql`NOT ${HAS_DISCLOSURE_SQL}`);
  else if (p.disclosures === "some") parts.push(HAS_DISCLOSURE_SQL);
  // `personFilterSql` emits its own leading `AND`s (empty when no unit).
  const unit = personFilterSql({ types: [], unitValues: p.unitValues }, { scholar: "s" });
  return Prisma.sql`WHERE ${Prisma.join(parts, " AND ")} ${unit}`;
}

/** Each sort key's grouped column (alias in the derived table `g`). */
const SORT_COLUMNS: Record<SuggestionSort, readonly string[]> = {
  newest: ["g.newestYear", "g.newestDate"],
  scholar: ["g.scholarName"],
  dept: ["g.deptName"],
  company: ["g.companyKey"],
  tier: ["g.tierRank"],
  attribution: ["g.attributedRank"],
  papers: ["g.papers"],
  nearest: ["g.nearestScore"],
  status: ["g.statusRank"],
  // Most days open = the oldest open date first, so the direction inverts.
  days: ["g.oldestOpenAt"],
};

/** `ORDER BY` for a sort: NULLs last in both directions, a stable tie-break. */
export function suggestionOrderSql(sort: SuggestionSort, dir: "asc" | "desc"): Prisma.Sql {
  const sqlDir =
    sort === "days" ? (dir === "asc" ? "DESC" : "ASC") : dir === "asc" ? "ASC" : "DESC";
  const keys = SORT_COLUMNS[sort].flatMap((c) => [`(${c} IS NULL) ASC`, `${c} ${sqlDir}`]);
  return Prisma.raw(`ORDER BY ${[...keys, "g.cwid ASC", "g.companyKey ASC"].join(", ")}`);
}

/** One (scholar, company) row as the grouped query returns it. */
type GroupedRow = {
  cwid: string;
  companyKey: string;
  scholarName: unknown;
  scholarTitle: unknown;
  deptName: unknown;
  papers: unknown;
};

/** One paper (candidate row) of a page's groups. */
export type CoiEvidenceRow = {
  id: string;
  cwid: string;
  pmid: string;
  entity: string;
  normalizedEntity: string;
  canonicalEntity: string | null;
  tier: string;
  attribution: string;
  sourceSentence: string;
  status: string;
  feedbackReason: string | null;
  nearestDisclosedEntity: string | null;
  nearestDisclosedScore: number | null;
  openedAt: Date | null;
  firstSeenAt: Date | null;
  title: string | null;
  year: number | null;
  pubDate: Date | null;
  /**
   * The page group the database put this paper in (its `companyKey`), when
   * the query matched the paper to one. Grouping uses it over `companyKeyOf`:
   * MySQL compares keys under the column collation (case- and
   * accent-insensitive), so a canonical "Examplecorp" and a normalized
   * "examplecorp" are one group there but two exact strings here.
   */
  pageKey?: string | null;
};

export type CoiEvidence = {
  id: string;
  pmid: string;
  title: string | null;
  year: number | null;
  /** ISO date (`YYYY-MM-DD`) PubMed added the paper, or null. */
  pubDate: string | null;
  entity: string;
  tier: string;
  status: string;
  feedbackReason: string | null;
  sourceSentence: string;
};

/** One Suggestions row: a scholar and a company, papers as evidence. */
export type CoiSuggestionGroup = {
  cwid: string;
  /** Full preferred name; the CWID is shown beside it, never instead. */
  scholarName: string;
  scholarTitle: string | null;
  deptName: string | null;
  companyKey: string;
  /** The company as written, every distinct spelling across the papers. */
  entities: string[];
  /** The canonical company, or null when there is none. */
  canonicalEntity: string | null;
  /** Highest tier across the papers. */
  tier: string;
  /** "scholar" when any paper is attributed to the scholar, else "unattributed". */
  attribution: string;
  /** The most actionable status across the papers. */
  status: string;
  /** Distinct feedback reasons recorded on the papers. */
  feedbackReasons: string[];
  nearestDisclosedEntity: string | null;
  nearestDisclosedScore: number | null;
  /** The scholar has at least one WRG disclosure (`coi_activity` row) on file.
   *  True when unknown, so the "No disclosures on file" badge never shows on
   *  a guess. */
  hasDisclosures: boolean;
  /** Days the oldest open paper has been open; null when none is open. */
  daysOpen: number | null;
  /** Newest paper first. */
  evidence: CoiEvidence[];
};

const TIER_RANK: Record<string, number> = { High: 2, Medium: 1 };

export function isoDay(d: Date | null): string | null {
  return d ? d.toISOString().slice(0, 10) : null;
}

/** The company key of one candidate row: the database's page group when
 *  known, else canonical, else normalized. */
export function companyKeyOf(r: {
  canonicalEntity: string | null;
  normalizedEntity: string;
  pageKey?: string | null;
}): string {
  return r.pageKey ?? r.canonicalEntity ?? r.normalizedEntity;
}

/** Per-scholar display fields for a Suggestions row. */
export type CoiScholarDisplay = {
  name: string;
  title: string | null;
  dept: string | null;
  /** Any WRG disclosure on file; unknown (undefined) counts as yes. */
  hasDisclosures?: boolean;
};

/**
 * Group candidate rows into (scholar, company key) rows, in first-seen order.
 * Pure: the database already decided which groups and in what order; this
 * folds each group's papers into its row. `scholar` supplies the display
 * fields per cwid.
 */
export function buildSuggestionGroups(
  rows: readonly CoiEvidenceRow[],
  scholar: ReadonlyMap<string, CoiScholarDisplay>,
  now: Date,
): CoiSuggestionGroup[] {
  const byKey = new Map<string, CoiEvidenceRow[]>();
  for (const r of rows) {
    const k = `${r.cwid}\u0000${companyKeyOf(r)}`;
    const list = byKey.get(k);
    if (list) list.push(r);
    else byKey.set(k, [r]);
  }
  const out: CoiSuggestionGroup[] = [];
  for (const papers of byKey.values()) {
    const head = papers[0];
    const who = scholar.get(head.cwid);
    const tier = papers.reduce(
      (best, r) => ((TIER_RANK[r.tier] ?? 0) > (TIER_RANK[best] ?? 0) ? r.tier : best),
      head.tier,
    );
    const nearest = papers.reduce<CoiEvidenceRow | null>(
      (best, r) =>
        r.nearestDisclosedScore !== null &&
        (best === null || r.nearestDisclosedScore > (best.nearestDisclosedScore ?? -1))
          ? r
          : best,
      null,
    );
    const openSince = papers
      .filter((r) => r.status === "new")
      .map((r) => r.openedAt ?? r.firstSeenAt)
      .filter((d): d is Date => d !== null)
      .sort((a, b) => a.getTime() - b.getTime())[0];
    const evidence = [...papers]
      .sort(
        (a, b) =>
          (b.year ?? -1) - (a.year ?? -1) ||
          (b.pubDate?.getTime() ?? -1) - (a.pubDate?.getTime() ?? -1) ||
          a.pmid.localeCompare(b.pmid),
      )
      .map((r): CoiEvidence => ({
        id: r.id,
        pmid: r.pmid,
        title: r.title,
        year: r.year,
        pubDate: isoDay(r.pubDate),
        entity: r.entity,
        tier: r.tier,
        status: r.status,
        feedbackReason: r.feedbackReason,
        sourceSentence: r.sourceSentence,
      }));
    out.push({
      cwid: head.cwid,
      scholarName: who?.name ?? head.cwid,
      scholarTitle: who?.title ?? null,
      deptName: who?.dept ?? null,
      companyKey: companyKeyOf(head),
      entities: [...new Set(papers.map((r) => r.entity))],
      canonicalEntity: papers.find((r) => r.canonicalEntity !== null)?.canonicalEntity ?? null,
      tier,
      attribution: papers.some((r) => r.attribution === "scholar") ? "scholar" : head.attribution,
      status: mostActionableStatus(papers.map((r) => r.status)) ?? head.status,
      feedbackReasons: [
        ...new Set(papers.map((r) => r.feedbackReason).filter((x): x is string => x !== null)),
      ],
      nearestDisclosedEntity: nearest?.nearestDisclosedEntity ?? null,
      nearestDisclosedScore: nearest?.nearestDisclosedScore ?? null,
      hasDisclosures: who?.hasDisclosures ?? true,
      daysOpen: openSince ? daysBetween(openSince, now) : null,
      evidence,
    });
  }
  return out;
}

export type CoiSuggestionsResult = {
  groups: CoiSuggestionGroup[];
  /** (scholar, company) rows matching the filters. */
  total: number;
  page: number;
  totalPages: number;
};

/**
 * One page of the Suggestions queue. Four reads: the group count, the page's
 * group keys (grouped, sorted and paged in the database), then together the
 * page's scholars that have a disclosure on file (index-only on
 * `coi_activity(cwid)`) and the page's papers (same filters, matched to the
 * page's keys in SQL), folded into rows in the page's order.
 *
 * The papers read matches each paper to its page group in SQL, joining the
 * company key to the returned key under the column's own collation, so a paper
 * lands in exactly the group the GROUP BY counted it in (case- and
 * accent-insensitive), and papers of the page's scholars for other companies
 * are never read.
 *
 * Filtered to one company (`companyKey`), every read starts from that
 * company's candidate rows (`suggestionFromSql`).
 */
export async function loadCoiSuggestions(
  client: CoiOfficeClient,
  params: CoiSuggestionParams,
  now: Date = new Date(),
  pageSize: number = SUGGESTIONS_PAGE_SIZE,
): Promise<CoiSuggestionsResult> {
  const q = { from: suggestionFromSql(params), where: suggestionWhereSql(params, now) };
  const total = await countSuggestionGroups(client, q);
  const totalPages = Math.max(1, Math.ceil(total / pageSize));
  const page = Math.min(params.page, totalPages);
  if (total === 0) return { groups: [], total, page, totalPages };

  const keys = await readSuggestionKeys(client, q, params, {
    limit: pageSize,
    offset: (page - 1) * pageSize,
  });
  if (keys.length === 0) return { groups: [], total, page, totalPages };
  const groups = await groupsForKeys(client, q, keys, now);
  return { groups, total, page, totalPages };
}

/** Keys per evidence read in {@link loadAllCoiSuggestions}. */
export const SUGGESTION_EXPORT_BATCH = 500;

/**
 * Every Suggestions row under the filters, in the page's order (the export).
 * Refuses rather than truncates: over `maxRows` (scholar, company) rows, it
 * returns the count and no groups, having read nothing else. Otherwise one
 * read for all the keys, then the evidence in batches of
 * `SUGGESTION_EXPORT_BATCH` keys, one batch after another.
 */
export async function loadAllCoiSuggestions(
  client: CoiOfficeClient,
  params: Omit<CoiSuggestionParams, "page">,
  maxRows: number,
  now: Date = new Date(),
): Promise<{ total: number; groups: CoiSuggestionGroup[] | null }> {
  const q = { from: suggestionFromSql(params), where: suggestionWhereSql(params, now) };
  const total = await countSuggestionGroups(client, q);
  if (total > maxRows) return { total, groups: null };
  if (total === 0) return { total, groups: [] };
  const keys = await readSuggestionKeys(client, q, params, null);
  const groups: CoiSuggestionGroup[] = [];
  for (let i = 0; i < keys.length; i += SUGGESTION_EXPORT_BATCH) {
    groups.push(
      ...(await groupsForKeys(client, q, keys.slice(i, i + SUGGESTION_EXPORT_BATCH), now)),
    );
  }
  return { total, groups };
}

/** One Suggestions read's `FROM` and `WHERE`. */
type SuggestionQuery = { from: Prisma.Sql; where: Prisma.Sql };

/** (scholar, company) rows under the query. */
async function countSuggestionGroups(
  client: CoiOfficeClient,
  { from, where }: SuggestionQuery,
): Promise<number> {
  const [countRows] = await client.$queryRaw<{ n: unknown }[]>(Prisma.sql`
    SELECT COUNT(*) AS n FROM (
      SELECT 1 ${from} ${where} GROUP BY c.cwid, ${COMPANY_KEY_SQL}
    ) t`);
  return num(countRows?.n);
}

/** The (scholar, company) keys under the query, grouped and sorted in the
 *  database; one page of them, or all when `window` is null. */
async function readSuggestionKeys(
  client: CoiOfficeClient,
  { from, where }: SuggestionQuery,
  params: Pick<CoiSuggestionParams, "sort" | "dir">,
  window: { limit: number; offset: number } | null,
): Promise<GroupedRow[]> {
  return client.$queryRaw<GroupedRow[]>(Prisma.sql`
    SELECT g.* FROM (
      SELECT c.cwid AS cwid,
        ${COMPANY_KEY_SQL} AS companyKey,
        MAX(s.preferred_name) AS scholarName,
        MAX(s.primary_title) AS scholarTitle,
        MAX(COALESCE(d.name, dv.name)) AS deptName,
        MAX(CASE c.tier WHEN 'High' THEN 2 WHEN 'Medium' THEN 1 ELSE 0 END) AS tierRank,
        MAX(CASE WHEN c.attribution = 'scholar' THEN 1 ELSE 0 END) AS attributedRank,
        COUNT(*) AS papers,
        MAX(p.year) AS newestYear,
        MAX(p.date_added_to_entrez) AS newestDate,
        MAX(c.nearest_disclosed_score) AS nearestScore,
        MIN(CASE c.status WHEN 'new' THEN 0 WHEN 'acknowledged' THEN 1
          WHEN 'dismissed' THEN 2 WHEN 'resolved' THEN 3 ELSE 4 END) AS statusRank,
        MIN(CASE WHEN c.status = 'new' THEN COALESCE(c.opened_at, c.first_seen_at) END) AS oldestOpenAt
      ${from} ${where}
      GROUP BY c.cwid, ${COMPANY_KEY_SQL}
    ) g
    ${suggestionOrderSql(params.sort, params.dir)}
    ${window ? Prisma.sql`LIMIT ${window.limit} OFFSET ${window.offset}` : Prisma.empty}`);
}

/**
 * The page's keys as a derived table `m` (cwid, k, idx), for the papers read
 * to join on. Exported for tests.
 */
export function suggestionKeyListSql(keys: readonly Pick<GroupedRow, "cwid" | "companyKey">[]) {
  return Prisma.join(
    keys.map((k, i) => Prisma.sql`SELECT ${k.cwid} AS cwid, ${k.companyKey} AS k, ${i} AS idx`),
    " UNION ALL ",
  );
}

/**
 * The rows for `keys`, in `keys` order: which of their scholars have a
 * disclosure on file, and their papers (same filters, matched to the keys in
 * SQL), folded into rows.
 *
 * The papers JOIN the key list on (cwid, company key), each `=` under the
 * columns' collation (`utf8mb4_unicode_ci`, named on the list's side, where
 * it does not stop an index lookup on `c`), so a paper lands in exactly the
 * group the GROUP BY counted it in. Each paper is a lookup, not a test
 * against every key: the export's 500-key batches had taken ~0.4 s each on
 * staging, comparing every paper of the batch's scholars with every key.
 * The `c.cwid IN (...)` repeats what the join implies, as a range hint on `c`,
 * so the plan cannot fall back to reading every in-scope scholar's rows.
 */
async function groupsForKeys(
  client: CoiOfficeClient,
  { from, where }: SuggestionQuery,
  keys: readonly GroupedRow[],
  now: Date,
): Promise<CoiSuggestionGroup[]> {
  const cwids = [...new Set(keys.map((k) => k.cwid))];
  const [disclosedRows, raw] = await Promise.all([
    client.$queryRaw<{ cwid: string }[]>(Prisma.sql`
      SELECT DISTINCT a.cwid AS cwid FROM coi_activity a WHERE a.cwid IN (${Prisma.join(cwids)})`),
    client.$queryRaw<Record<string, unknown>[]>(Prisma.sql`
    SELECT c.id, c.cwid, c.pmid, c.entity, c.normalized_entity, c.canonical_entity, c.tier,
      c.attribution, c.source_sentence, c.status, c.feedback_reason,
      c.nearest_disclosed_entity, c.nearest_disclosed_score, c.opened_at, c.first_seen_at,
      p.title, p.year, p.date_added_to_entrez, m.idx AS page_idx
    ${from}
    JOIN (${suggestionKeyListSql(keys)}) m
      ON c.cwid = m.cwid COLLATE utf8mb4_unicode_ci
      AND ${COMPANY_KEY_SQL} = m.k COLLATE utf8mb4_unicode_ci
    ${where} AND c.cwid IN (${Prisma.join(cwids)})`),
  ]);
  const disclosed = new Set(disclosedRows.map((r) => String(r.cwid)));
  const rows = raw.flatMap((r) => {
    const idx = r.page_idx === null || r.page_idx === undefined ? null : num(r.page_idx);
    const key = idx === null ? undefined : keys[idx];
    return key ? [{ ...toEvidenceRow(r), pageKey: key.companyKey }] : [];
  });

  const order = keys.map((k) => `${k.cwid}\u0000${k.companyKey}`);
  const display = new Map(
    keys.map((k) => [
      k.cwid,
      {
        name: String(k.scholarName ?? k.cwid),
        title: (k.scholarTitle as string | null) ?? null,
        dept: (k.deptName as string | null) ?? null,
        hasDisclosures: disclosed.has(k.cwid),
      },
    ]),
  );
  const groups = buildSuggestionGroups(rows, display, now);
  const at = new Map(order.map((k, i) => [k, i]));
  groups.sort(
    (a, b) =>
      (at.get(`${a.cwid}\u0000${a.companyKey}`) ?? 0) -
      (at.get(`${b.cwid}\u0000${b.companyKey}`) ?? 0),
  );
  return groups;
}

export function toEvidenceRow(r: Record<string, unknown>): CoiEvidenceRow {
  const str = (v: unknown) => (v === null || v === undefined ? null : String(v));
  return {
    id: String(r.id),
    cwid: String(r.cwid),
    pmid: String(r.pmid),
    entity: String(r.entity ?? ""),
    normalizedEntity: String(r.normalized_entity ?? ""),
    canonicalEntity: str(r.canonical_entity),
    tier: String(r.tier),
    attribution: String(r.attribution),
    sourceSentence: String(r.source_sentence ?? ""),
    status: String(r.status),
    feedbackReason: str(r.feedback_reason),
    nearestDisclosedEntity: str(r.nearest_disclosed_entity),
    nearestDisclosedScore: numOrNull(r.nearest_disclosed_score),
    openedAt: dateOrNull(r.opened_at),
    firstSeenAt: dateOrNull(r.first_seen_at),
    title: str(r.title),
    year: numOrNull(r.year),
    pubDate: dateOrNull(r.date_added_to_entrez),
  };
}

// ---------------------------------------------------------------------------
// Overview
// ---------------------------------------------------------------------------

/**
 * Papers (rows), distinct (scholar, company) pairs and distinct scholars.
 * `pairs` is null where the Overview doesn't count it: Medium and any tier,
 * where it would mean grouping ~290k papers by company (seconds per load).
 * The Suggestions tab's total gives that number for any filter.
 */
export type CoiCount = { rows: number; pairs: number | null; scholars: number };

export type CoiOutcomeCounts = {
  acknowledged: number;
  dismissed: { historical: number; invalid: number; none: number; other: number };
  resolved: { disclosure: number; other: number; unknown: number };
};

export type CoiOverview = {
  open: { High: CoiCount; Medium: CoiCount; any: CoiCount };
  /** Open High suggestions of scholars with no WRG disclosure on file (no
   *  `coi_activity` row at all). */
  noDisclosures: CoiCount;
  outcomes: CoiOutcomeCounts;
  /** Open High by the scholar's primary department, most first. */
  departments: { code: string; name: string; rows: number; pairs: number; scholars: number }[];
  /** Open High by open age. */
  ages: { bucket: CoiAgeBucket; rows: number; pairs: number }[];
};

export type OutcomeRow = {
  status: string;
  feedbackReason: string | null;
  resolvedByDisclosure: boolean | null;
  rows: number;
};

/** Fold the grouped non-open rows into the outcome counts. Pure. */
export function foldOutcomes(rows: readonly OutcomeRow[]): CoiOutcomeCounts {
  const outcomes: CoiOutcomeCounts = {
    acknowledged: 0,
    dismissed: { historical: 0, invalid: 0, none: 0, other: 0 },
    resolved: { disclosure: 0, other: 0, unknown: 0 },
  };
  for (const r of rows) {
    if (r.status === "acknowledged") {
      outcomes.acknowledged += r.rows;
    } else if (r.status === "dismissed") {
      const reason = r.feedbackReason;
      if (reason === "historical" || reason === "invalid") outcomes.dismissed[reason] += r.rows;
      else if (reason === null) outcomes.dismissed.none += r.rows;
      else outcomes.dismissed.other += r.rows;
    } else if (r.status === "resolved") {
      const k =
        r.resolvedByDisclosure === true
          ? "disclosure"
          : r.resolvedByDisclosure === false
            ? "other"
            : "unknown";
      outcomes.resolved[k] += r.rows;
    }
  }
  return outcomes;
}

/** Fold per-row open ages (days) into the buckets, in bucket order. Pure. */
export function foldAges(
  rows: readonly { bucket: string; rows: number; pairs: number }[],
): CoiOverview["ages"] {
  const by = new Map(rows.map((r) => [r.bucket, r]));
  return COI_AGE_BUCKETS.map((b) => ({
    bucket: b.key,
    rows: by.get(b.key)?.rows ?? 0,
    pairs: by.get(b.key)?.pairs ?? 0,
  }));
}

/** The SQL `CASE` naming a row's age bucket, mirroring `coiAgeBucket`. */
function ageBucketSql(now: Date): Prisma.Sql {
  const days = openDaysSql(now);
  const whens = COI_AGE_BUCKETS.filter((b) => b.max !== null).map(
    (b) => Prisma.sql`WHEN ${days} <= ${b.max} THEN ${b.key}`,
  );
  return Prisma.sql`CASE ${Prisma.join(whens, " ")} ELSE ${"gt365"} END`;
}

const PAIR_SQL = Prisma.sql`COUNT(DISTINCT c.cwid, ${COMPANY_KEY_SQL})`;

/** The open-counts read's one row (every field a raw SQL number or NULL). */
export type OpenCountsRow = {
  scholarsAny: unknown;
  rowsAny: unknown;
  scholarsHigh: unknown;
  rowsHigh: unknown;
  pairsHigh: unknown;
  scholarsMedium: unknown;
  scholarsHighNoDisc: unknown;
  rowsHighNoDisc: unknown;
  pairsHighNoDisc: unknown;
};

/**
 * Fold the open-counts row into the tier counts. Pure.
 *
 * `tier` is only ever High or Medium (`lib/coi-gap/lifecycle.ts`), so the
 * Medium papers are the open papers less the High ones, and a scholar has an
 * open Medium paper exactly when they have more open papers than open High
 * ones. Medium and any-tier pairs aren't counted (`CoiCount`).
 */
export function foldOpenCounts(
  r: OpenCountsRow | undefined,
): Pick<CoiOverview, "open" | "noDisclosures"> {
  const rowsAny = num(r?.rowsAny);
  const rowsHigh = num(r?.rowsHigh);
  return {
    open: {
      High: { rows: rowsHigh, pairs: num(r?.pairsHigh), scholars: num(r?.scholarsHigh) },
      Medium: {
        rows: Math.max(0, rowsAny - rowsHigh),
        pairs: null,
        scholars: num(r?.scholarsMedium),
      },
      any: { rows: rowsAny, pairs: null, scholars: num(r?.scholarsAny) },
    },
    noDisclosures: {
      rows: num(r?.rowsHighNoDisc),
      pairs: num(r?.pairsHighNoDisc),
      scholars: num(r?.scholarsHighNoDisc),
    },
  };
}

/**
 * The Overview, four reads. Staging (2026-12-01: ~15k open High, ~290k open
 * Medium papers) took 7-8 s before this shape, almost all of it in counting
 * open papers by tier: every open Medium paper's row was read (the tier and
 * the company aren't in any index), then grouped by (scholar, company). Now:
 *
 *  - Open counts: one row, from per-scholar subtotals. All open papers per
 *    scholar come from the `(cwid, status)` index alone (no row reads); only
 *    the ~15k open High rows are read, through `(status, tier)`, for their
 *    company keys (pairs) and High subtotals. Disclosure-on-file is a
 *    distinct `coi_activity(cwid)` index scan. Medium = all − High
 *    (`foldOpenCounts`). Medium and any-tier pairs are not counted.
 *  - Department: `STRAIGHT_JOIN` so it starts from the open High rows
 *    (`(status, tier)`), not from every in-scope scholar's open papers
 *    (MySQL's own choice, which read all ~290k open rows to keep ~15k).
 *  - Outcomes: `STRAIGHT_JOIN` too, from the closed rows (`(status, tier)`).
 *    Left to itself MySQL may start from the scholars (it underestimates
 *    them) and read every candidate row: ~0.1 s against ~0.4 s, measured on
 *    a staging-sized MySQL 8 copy.
 *  - Age buckets: unchanged (fast already).
 *
 * The replica runs these one after another whatever the client does, so
 * `Promise.all` saves only round trips.
 */
export async function loadCoiOverview(
  client: CoiOfficeClient,
  now: Date = new Date(),
  allDepartments = false,
): Promise<CoiOverview> {
  const scope = scholarScopeSql(false);
  // ponytail: "all" is a high LIMIT, not a second query shape (~100 departments exist).
  const deptLimit = allDepartments ? 1000 : OVERVIEW_DEPARTMENTS;
  const [openRows, outcomeRows, deptRows, ageRows] = await Promise.all([
    client.$queryRaw<OpenCountsRow[]>(Prisma.sql`
      SELECT COUNT(*) AS scholarsAny, SUM(t.n) AS rowsAny,
        COUNT(h.cwid) AS scholarsHigh, SUM(h.n) AS rowsHigh, SUM(h.pairs) AS pairsHigh,
        SUM(t.n > COALESCE(h.n, 0)) AS scholarsMedium,
        COUNT(CASE WHEN h.cwid IS NOT NULL AND a.cwid IS NULL THEN 1 END) AS scholarsHighNoDisc,
        SUM(CASE WHEN a.cwid IS NULL THEN h.n END) AS rowsHighNoDisc,
        SUM(CASE WHEN a.cwid IS NULL THEN h.pairs END) AS pairsHighNoDisc
      FROM (
        SELECT c.cwid AS cwid, COUNT(*) AS n
        FROM coi_gap_candidate c JOIN scholar s ON s.cwid = c.cwid
        WHERE c.status = 'new' AND ${scope}
        GROUP BY c.cwid
      ) t
      LEFT JOIN (
        SELECT c.cwid AS cwid, COUNT(*) AS n, COUNT(DISTINCT ${COMPANY_KEY_SQL}) AS pairs
        FROM coi_gap_candidate c
        WHERE c.status = 'new' AND c.tier = 'High'
        GROUP BY c.cwid
      ) h ON h.cwid = t.cwid
      LEFT JOIN (SELECT DISTINCT cwid FROM coi_activity) a ON a.cwid = t.cwid`),
    client.$queryRaw<
      { status: string; reason: string | null; byDisclosure: unknown; n: unknown }[]
    >(Prisma.sql`
      SELECT c.status AS status, c.feedback_reason AS reason,
        c.resolved_by_disclosure AS byDisclosure, COUNT(*) AS n
      FROM coi_gap_candidate c STRAIGHT_JOIN scholar s ON s.cwid = c.cwid
      WHERE c.status <> 'new' AND ${scope}
      GROUP BY c.status, c.feedback_reason, c.resolved_by_disclosure`),
    client.$queryRaw<
      { code: string; name: string | null; n: unknown; pairs: unknown; scholars: unknown }[]
    >(Prisma.sql`
      SELECT STRAIGHT_JOIN s.dept_code AS code, MAX(d.name) AS name, COUNT(*) AS n,
        ${PAIR_SQL} AS pairs, COUNT(DISTINCT c.cwid) AS scholars
      FROM coi_gap_candidate c JOIN scholar s ON s.cwid = c.cwid
      LEFT JOIN department d ON d.code = s.dept_code
      WHERE c.status = 'new' AND c.tier = 'High' AND s.dept_code IS NOT NULL AND ${scope}
      GROUP BY s.dept_code
      ORDER BY n DESC, name ASC
      LIMIT ${deptLimit}`),
    client.$queryRaw<{ bucket: string; n: unknown; pairs: unknown }[]>(Prisma.sql`
      SELECT t.bucket AS bucket, COUNT(*) AS n, COUNT(DISTINCT t.cwid, t.companyKey) AS pairs
      FROM (
        SELECT ${ageBucketSql(now)} AS bucket, c.cwid AS cwid, ${COMPANY_KEY_SQL} AS companyKey
        FROM coi_gap_candidate c JOIN scholar s ON s.cwid = c.cwid
        WHERE c.status = 'new' AND c.tier = 'High' AND ${scope}
      ) t
      GROUP BY t.bucket`),
  ]);

  const outcomes = foldOutcomes(
    outcomeRows.map((r) => ({
      status: r.status,
      feedbackReason: r.reason,
      resolvedByDisclosure: sqlBool(r.byDisclosure),
      rows: num(r.n),
    })),
  );
  return {
    ...foldOpenCounts(openRows[0]),
    outcomes,
    departments: deptRows.map((r) => ({
      code: r.code,
      name: r.name ?? r.code,
      rows: num(r.n),
      pairs: num(r.pairs),
      scholars: num(r.scholars),
    })),
    ages: foldAges(ageRows.map((r) => ({ bucket: r.bucket, rows: num(r.n), pairs: num(r.pairs) }))),
  };
}
