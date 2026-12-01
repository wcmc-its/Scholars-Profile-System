/**
 * The read-only COI view of one scholar, `/edit/coi/scholar/[cwid]` (plan
 * `2026-12-01-coi-office-dashboard-plan.md`, PR 4): who they are, what they
 * disclosed in WRG (`coi_activity`), and the suggestions their publications
 * produced (`coi_gap_candidate`), grouped exactly like the Suggestions tab.
 *
 * ITEM-LEVEL: the page refuses the route unless `canViewCoiItemLevel`, before
 * anything here runs. Read-only: nothing here writes.
 *
 * Server-only. Takes its client as a parameter (never `@/lib/db`), so it loads
 * under vitest with a fake.
 */
import "server-only";

import {
  buildSuggestionGroups,
  COMPANY_KEY_SQL,
  FROM_SQL,
  HIDDEN_ROLES,
  scholarScopeSql,
  toEvidenceRow,
  type CoiOfficeClient,
  type CoiSuggestionGroup,
} from "@/lib/api/coi-office";
import { Prisma } from "@/lib/generated/prisma/client";

export type CoiScholarHeader = {
  cwid: string;
  /** Full preferred name. */
  name: string;
  title: string | null;
  /** Department, else division, name. */
  dept: string | null;
  /** Public profile slug; null when the scholar has no public profile
   *  (doctoral students and alumni). */
  slug: string | null;
};

/**
 * The scholar, in the same scope as every COI office view (live, WCM campus,
 * students and alumni only when `includeStudents`), or null: the page 404s.
 */
export async function loadCoiScholarHeader(
  client: CoiOfficeClient,
  cwid: string,
  includeStudents: boolean,
): Promise<CoiScholarHeader | null> {
  const rows = await client.$queryRaw<Record<string, unknown>[]>(Prisma.sql`
    SELECT s.cwid, s.preferred_name, s.primary_title, s.slug, s.role_category,
      COALESCE(d.name, dv.name) AS dept_name
    FROM scholar s
    LEFT JOIN department d ON d.code = s.dept_code
    LEFT JOIN division dv ON dv.code = s.div_code
    WHERE s.cwid = ${cwid} AND ${scholarScopeSql(includeStudents)}
    LIMIT 1`);
  const r = rows[0];
  if (!r) return null;
  const str = (v: unknown) => (v === null || v === undefined || v === "" ? null : String(v));
  const hidden = (HIDDEN_ROLES as readonly string[]).includes(String(r.role_category ?? ""));
  return {
    cwid: String(r.cwid),
    name: str(r.preferred_name) ?? String(r.cwid),
    title: str(r.primary_title),
    dept: str(r.dept_name),
    slug: hidden ? null : str(r.slug),
  };
}

/** One WRG disclosure row, as shown. */
export type CoiDisclosure = {
  id: string;
  /** Trimmed; null when the row names no company. */
  entity: string | null;
  activityType: string | null;
  /** null = no group recorded (shown as "No group"). */
  activityGroup: string | null;
  value: string | null;
  relatesTo: string | null;
  chairApproval: string | null;
  wcmFacilities: string | null;
  purchasingProcurement: string | null;
};

/** Every `coi_activity` row for the scholar, by company then activity type. */
export async function loadCoiScholarDisclosures(
  client: CoiOfficeClient,
  cwid: string,
): Promise<CoiDisclosure[]> {
  const rows = await client.$queryRaw<Record<string, unknown>[]>(Prisma.sql`
    SELECT a.id, a.entity, a.activity_type, a.activity_group, a.value, a.activity_relates_to,
      a.chair_approval, a.wcmc_facilities, a.purchasing_procurement
    FROM coi_activity a
    WHERE a.cwid = ${cwid}
    ORDER BY (TRIM(a.entity) IS NULL OR TRIM(a.entity) = '') ASC, TRIM(a.entity) ASC,
      a.activity_type ASC, a.id ASC`);
  return rows.map(toDisclosure);
}

/** A trimmed string, or null when absent or blank. */
function text(v: unknown): string | null {
  if (v === null || v === undefined) return null;
  const s = String(v).trim();
  return s === "" ? null : s;
}

export function toDisclosure(r: Record<string, unknown>): CoiDisclosure {
  return {
    id: String(r.id),
    entity: text(r.entity),
    activityType: text(r.activity_type),
    activityGroup: text(r.activity_group),
    value: text(r.value),
    relatesTo: text(r.activity_relates_to),
    chairApproval: text(r.chair_approval),
    wcmFacilities: text(r.wcmc_facilities),
    purchasingProcurement: text(r.purchasing_procurement),
  };
}

export type CoiScholarSuggestions = {
  /** Groups whose most actionable status is open (`new`). */
  open: CoiSuggestionGroup[];
  /** Every other group: acknowledged, dismissed or resolved. */
  reviewed: CoiSuggestionGroup[];
};

const TIER_RANK: Record<string, number> = { High: 2, Medium: 1 };

/**
 * Split groups into open and reviewed, each sorted High before Medium, then
 * longest open (open) or newest paper (reviewed), then company. Pure.
 */
export function splitScholarGroups(groups: readonly CoiSuggestionGroup[]): CoiScholarSuggestions {
  const byTier = (a: CoiSuggestionGroup, b: CoiSuggestionGroup) =>
    (TIER_RANK[b.tier] ?? 0) - (TIER_RANK[a.tier] ?? 0);
  const byCompany = (a: CoiSuggestionGroup, b: CoiSuggestionGroup) =>
    a.companyKey.localeCompare(b.companyKey);
  const newest = (g: CoiSuggestionGroup) =>
    g.evidence[0]?.pubDate ?? String(g.evidence[0]?.year ?? "");
  const open = groups
    .filter((g) => g.status === "new")
    .sort((a, b) => byTier(a, b) || (b.daysOpen ?? -1) - (a.daysOpen ?? -1) || byCompany(a, b));
  const reviewed = groups
    .filter((g) => g.status !== "new")
    .sort((a, b) => byTier(a, b) || newest(b).localeCompare(newest(a)) || byCompany(a, b));
  return { open, reviewed };
}

/**
 * Every suggestion for the scholar (any tier, any status), grouped by
 * `COALESCE(canonical_entity, normalized_entity)` as on the Suggestions tab.
 *
 * The grouping is the database's: a derived table GROUPs the scholar's keys,
 * and each paper JOINs back to its group on the column collation (case- and
 * accent-insensitive), so a canonical "Examplecorp" and a normalized
 * "examplecorp" fold into one group exactly as the queue's GROUP BY counts
 * them. The paper's group key becomes its `pageKey`.
 */
export async function loadCoiScholarSuggestions(
  client: CoiOfficeClient,
  header: Pick<CoiScholarHeader, "cwid" | "name" | "title" | "dept">,
  now: Date = new Date(),
): Promise<CoiScholarSuggestions> {
  const cwid = header.cwid;
  const raw = await client.$queryRaw<Record<string, unknown>[]>(Prisma.sql`
    SELECT c.id, c.cwid, c.pmid, c.entity, c.normalized_entity, c.canonical_entity, c.tier,
      c.attribution, c.source_sentence, c.status, c.feedback_reason,
      c.nearest_disclosed_entity, c.nearest_disclosed_score, c.opened_at, c.first_seen_at,
      p.title, p.year, p.date_added_to_entrez, g.companyKey AS company_key
    ${FROM_SQL}
    JOIN (
      SELECT ${COMPANY_KEY_SQL} AS companyKey
      FROM coi_gap_candidate c
      WHERE c.cwid = ${cwid}
      GROUP BY ${COMPANY_KEY_SQL}
    ) g ON g.companyKey = ${COMPANY_KEY_SQL}
    WHERE c.cwid = ${cwid}`);
  const rows = raw.map((r) => ({
    ...toEvidenceRow(r),
    pageKey: r.company_key === null || r.company_key === undefined ? null : String(r.company_key),
  }));
  const display = new Map([[cwid, { name: header.name, title: header.title, dept: header.dept }]]);
  return splitScholarGroups(buildSuggestionGroups(rows, display, now));
}
