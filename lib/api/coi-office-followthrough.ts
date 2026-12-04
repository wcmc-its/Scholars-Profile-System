/**
 * The COI office Follow-through tab (plan
 * `2026-12-01-coi-office-dashboard-plan.md`, PR 5): what happened after a
 * suggestion surfaced. Three lists, each one row per (scholar, company key),
 * each counted, grouped, sorted and paged in the database:
 *
 *  - Ignored: open High papers with no response from the scholar (no feedback
 *    reason, never reviewed), open (`COALESCE(opened_at, first_seen_at)`)
 *    longer than N days. A "will disclose" response is NOT treated as follow-
 *    through: it takes the paper out of this list (it is a response), but
 *    nothing here counts it as done.
 *  - Later disclosed: papers the recompute resolved because the company now
 *    matches one of the scholar's disclosures (`resolved_by_disclosure`).
 *  - Reopened: papers that became open again after a resolve. `opened_at` is
 *    set when a row first opens and reset when a resolved row reopens, while
 *    `first_seen_at` never moves, so a reopened row has `opened_at` later than
 *    `first_seen_at`. On insert the two are written a moment apart, so a
 *    reopen means later by at least `REOPEN_MIN_GAP_HOURS` (a reopen happens
 *    on a later nightly run). Rows reopened before `opened_at` existed carry
 *    their first open time and can't be told apart.
 *
 * Scope: live WCM scholars, students and alumni left out. Authorization is
 * the page's job (item-level only). Read-only.
 *
 * Server-only. Takes its client as a parameter (never `@/lib/db`).
 */
import "server-only";

import {
  COMPANY_KEY_SQL,
  dateOrNull,
  daysBetween,
  num,
  scholarScopeSql,
  type CoiOfficeClient,
} from "@/lib/api/coi-office";
import {
  FOLLOW_THROUGH_LISTS,
  FOLLOW_THROUGH_PAGE_SIZE,
  type CoiFollowThroughParams,
  type FollowThroughList,
} from "@/lib/edit/coi-office-params";
import { Prisma } from "@/lib/generated/prisma/client";

const MS_PER_DAY = 24 * 60 * 60 * 1000;

/** How much later than `first_seen_at` an `opened_at` must be to count as a reopen. */
export const REOPEN_MIN_GAP_HOURS = 1;

/** One list's row-level `WHERE` (scope included). Exported for tests. */
export function followThroughWhereSql(
  list: FollowThroughList,
  days: number,
  now: Date,
): Prisma.Sql {
  const scope = scholarScopeSql(false);
  if (list === "ignored") {
    const cutoff = new Date(now.getTime() - days * MS_PER_DAY);
    return Prisma.sql`WHERE ${scope} AND c.status = 'new' AND c.tier = 'High'
      AND c.feedback_reason IS NULL AND c.reviewed_at IS NULL
      AND COALESCE(c.opened_at, c.first_seen_at) < ${cutoff}`;
  }
  if (list === "disclosed") {
    return Prisma.sql`WHERE ${scope} AND c.status = 'resolved' AND c.resolved_by_disclosure = TRUE`;
  }
  return Prisma.sql`WHERE ${scope} AND c.opened_at IS NOT NULL
      AND c.opened_at > c.first_seen_at + INTERVAL ${REOPEN_MIN_GAP_HOURS} HOUR`;
}

/**
 * One list's candidate rows joined to their scholar, candidates first
 * (`STRAIGHT_JOIN`): every list's rows are narrowed on `c` by an index, and
 * MySQL, underestimating the in-scope scholars, would otherwise start from
 * them and read every scholar's rows. Reopened has no indexable column test
 * (`opened_at` against `first_seen_at`), so it reads `(opened_at,
 * first_seen_at)` alone and only the rows passing the test (forced: MySQL
 * would read every row, ~1.4 s per read on staging). Exported for tests.
 */
export function followThroughFromSql(list: FollowThroughList): Prisma.Sql {
  return list === "reopened"
    ? Prisma.sql`FROM coi_gap_candidate c FORCE INDEX (coi_gap_candidate_opened_at_first_seen_at_idx)
      STRAIGHT_JOIN scholar s ON s.cwid = c.cwid`
    : Prisma.sql`FROM coi_gap_candidate c STRAIGHT_JOIN scholar s ON s.cwid = c.cwid`;
}

/** Each list's order over the grouped table `g`; ties by scholar, company. */
const LIST_ORDER: Record<FollowThroughList, string> = {
  // Longest ignored first.
  ignored: "g.openSince ASC",
  // Most recently resolved first (the resolve stamps last_seen_at).
  disclosed: "g.lastSeen DESC",
  // Most recently reopened first.
  reopened: "g.reopenedAt DESC",
};

export function followThroughOrderSql(list: FollowThroughList): Prisma.Sql {
  return Prisma.raw(
    `ORDER BY ${LIST_ORDER[list]}, g.scholarName ASC, g.cwid ASC, g.companyKey ASC`,
  );
}

export type CoiFollowThroughRow = {
  cwid: string;
  /** Full preferred name; the CWID is shown beside it, never instead. */
  scholarName: string;
  deptName: string | null;
  companyKey: string;
  /** Canonical name, else an as-written one. */
  companyName: string;
  papers: number;
  /** Highest tier among the papers. */
  tier: string;
  /** Most actionable current status among the papers. */
  status: string;
  /** Days open (oldest open paper, open now); null when none is open. */
  daysOpen: number | null;
  /** ISO day of the most recent resolve / last sighting. */
  lastSeen: string | null;
  /** ISO day the pair was first seen. */
  firstSeen: string | null;
  /** ISO day of the most recent reopen (`opened_at`). */
  reopened: string | null;
  /** The scholar has any WRG disclosure on file; unknown counts as yes. */
  hasDisclosures: boolean;
};

export type CoiFollowThroughSection = {
  /** (scholar, company) pairs. */
  total: number;
  /** Papers (candidate rows) behind them. */
  papers: number;
  page: number;
  totalPages: number;
  rows: CoiFollowThroughRow[];
};

export type CoiFollowThrough = Record<FollowThroughList, CoiFollowThroughSection>;

const STATUS_BY_RANK = ["new", "acknowledged", "dismissed", "resolved"];

function day(v: unknown): string | null {
  const d = dateOrNull(v);
  return d ? d.toISOString().slice(0, 10) : null;
}

/** A grouped row as a list row. Pure. */
export function toFollowThroughRow(
  r: Record<string, unknown>,
  disclosed: ReadonlySet<string>,
  now: Date,
): CoiFollowThroughRow {
  const cwid = String(r.cwid);
  const openSince = dateOrNull(r.openSince);
  const canonical = r.canonical === null || r.canonical === undefined ? null : String(r.canonical);
  return {
    cwid,
    scholarName:
      r.scholarName === null || r.scholarName === undefined ? cwid : String(r.scholarName),
    deptName: r.deptName === null || r.deptName === undefined ? null : String(r.deptName),
    companyKey: String(r.companyKey),
    companyName: canonical ?? String(r.entity ?? r.companyKey),
    papers: num(r.papers),
    tier: num(r.tierRank) >= 2 ? "High" : "Medium",
    status: STATUS_BY_RANK[num(r.statusRank)] ?? "new",
    daysOpen:
      openSince && r.openNow !== null && num(r.openNow) > 0 ? daysBetween(openSince, now) : null,
    lastSeen: day(r.lastSeen),
    firstSeen: day(r.firstSeen),
    reopened: day(r.reopenedAt),
    hasDisclosures: disclosed.has(cwid),
  };
}

/**
 * All three lists: per list a count (pairs, papers) and one page of pairs,
 * then one read of which page scholars have any disclosure on file.
 *
 * `maxTotal` (the export): a list with more pairs than this keeps its count
 * but reads no rows, so the caller can refuse it without reading them.
 */
export async function loadCoiFollowThrough(
  client: CoiOfficeClient,
  params: CoiFollowThroughParams,
  now: Date = new Date(),
  pageSize: number = FOLLOW_THROUGH_PAGE_SIZE,
  maxTotal: number = Number.POSITIVE_INFINITY,
): Promise<CoiFollowThrough> {
  const sections = await Promise.all(
    FOLLOW_THROUGH_LISTS.map(async (list) => {
      const where = followThroughWhereSql(list, params.days, now);
      const from = followThroughFromSql(list);
      const [count] = await client.$queryRaw<{ pairs: unknown; papers: unknown }[]>(Prisma.sql`
        SELECT COUNT(*) AS pairs, SUM(t.n) AS papers FROM (
          SELECT COUNT(*) AS n
          ${from}
          ${where}
          GROUP BY c.cwid, ${COMPANY_KEY_SQL}
        ) t`);
      const total = num(count?.pairs);
      const totalPages = Math.max(1, Math.ceil(total / pageSize));
      const page = Math.min(params.pages[list], totalPages);
      const rows =
        total === 0 || total > maxTotal
          ? []
          : await client.$queryRaw<Record<string, unknown>[]>(Prisma.sql`
        SELECT g.* FROM (
          SELECT c.cwid AS cwid, ${COMPANY_KEY_SQL} AS companyKey,
            MAX(s.preferred_name) AS scholarName,
            MAX(COALESCE(d.name, dv.name)) AS deptName,
            MAX(c.canonical_entity) AS canonical, MAX(c.entity) AS entity,
            COUNT(*) AS papers,
            MAX(CASE c.tier WHEN 'High' THEN 2 WHEN 'Medium' THEN 1 ELSE 0 END) AS tierRank,
            MIN(CASE c.status WHEN 'new' THEN 0 WHEN 'acknowledged' THEN 1
              WHEN 'dismissed' THEN 2 WHEN 'resolved' THEN 3 ELSE 4 END) AS statusRank,
            SUM(c.status = 'new') AS openNow,
            MIN(CASE WHEN c.status = 'new' THEN COALESCE(c.opened_at, c.first_seen_at) END) AS openSince,
            MAX(c.last_seen_at) AS lastSeen,
            MIN(c.first_seen_at) AS firstSeen,
            MAX(c.opened_at) AS reopenedAt
          ${from}
          LEFT JOIN department d ON d.code = s.dept_code
          LEFT JOIN division dv ON dv.code = s.div_code
          ${where}
          GROUP BY c.cwid, ${COMPANY_KEY_SQL}
        ) g
        ${followThroughOrderSql(list)}
        LIMIT ${pageSize} OFFSET ${(page - 1) * pageSize}`);
      return { list, total, papers: num(count?.papers), page, totalPages, rows };
    }),
  );

  const cwids = [...new Set(sections.flatMap((s) => s.rows.map((r) => String(r.cwid))))];
  const disclosed = new Set(
    cwids.length === 0
      ? []
      : (
          await client.$queryRaw<{ cwid: string }[]>(Prisma.sql`
            SELECT DISTINCT a.cwid AS cwid FROM coi_activity a
            WHERE a.cwid IN (${Prisma.join(cwids)})`)
        ).map((r) => String(r.cwid)),
  );

  const out = {} as CoiFollowThrough;
  for (const s of sections) {
    out[s.list] = {
      total: s.total,
      papers: s.papers,
      page: s.page,
      totalPages: s.totalPages,
      rows: s.rows.map((r) => toFollowThroughRow(r, disclosed, now)),
    };
  }
  return out;
}
