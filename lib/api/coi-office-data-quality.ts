/**
 * The COI office Data quality tab (plan `2026-12-01-coi-office-dashboard-plan.md`,
 * PR 6): disclosure-side checks on `coi_activity` (the WRG disclosures), so
 * the COI team can fix them at the source. Three checks:
 *
 *  - No group: rows with an activity type but no activity group (NULL or
 *    blank), grouped by activity type with row counts.
 *  - Blank type: rows with no activity type.
 *  - Possible law firm: the company looks like a law firm
 *    (`LAW_FIRM_HEURISTIC`) and the row isn't filed as Expert Witness.
 *
 * A row with no type and no group is listed under Blank type only.
 *
 * `coi_activity` is small (~2.4k rows), so it is read once per request and
 * classified, grouped, sorted and paged in TS: the law-firm test needs word
 * boundaries and exclusions that one regex in SQL wouldn't keep readable.
 * Company strings are decoded (`&amp;` → `&`) and trimmed for display and
 * for the law-firm test; the stored value is never changed.
 *
 * Disclosures are treated as public data: this tab is open to every current
 * `/edit/coi` viewer (the page's dashboard gate). Scope: live WCM scholars,
 * students and alumni left out, as on the other tabs. Read-only.
 *
 * Server-only. Takes its client as a parameter (never `@/lib/db`).
 */
import "server-only";

import { scholarScopeSql, type CoiOfficeClient } from "@/lib/api/coi-office";
import { disclosureText } from "@/lib/api/coi-office-companies";
import {
  DATA_QUALITY_PAGE_SIZE,
  type CoiDataQualityParams,
  type DataQualityList,
} from "@/lib/edit/coi-office-params";
import { Prisma } from "@/lib/generated/prisma/client";

// ---------------------------------------------------------------------------
// Classifiers (pure)
// ---------------------------------------------------------------------------

/**
 * HEURISTIC, not a rule: what makes a disclosed company look like a law firm.
 * A company matches when it contains a `markers` term and none of the
 * `exclusions` terms, each matched case-insensitively as a whole word (so
 * "Law" never matches "Lawson", and "MD" never matches "MDx"). The exclusions
 * keep medical practices out ("… Psychiatry, P.C.", "Jane Doe MD PLLC").
 * Rows whose activity type starts with `expertWitnessTypePrefix` are filed
 * correctly already and are never flagged. Expect false positives and misses;
 * the list is for a person to review.
 */
export const LAW_FIRM_HEURISTIC = {
  markers: ["LLP", "PLLC", "P.C.", "Law", "Legal", "Attorney", "Attorneys", "Esq"],
  exclusions: [
    "MD",
    "M.D.",
    "PhD",
    "Ph.D.",
    "Psychiatry",
    "Psychologist",
    "Radiology",
    "Medical",
    "Physician",
    "Physicians",
    "Health",
  ],
  expertWitnessTypePrefix: "Expert Witness",
} as const;

/** `term` as a whole word, case-insensitive. A term ending in "." needs no
 *  boundary after it (the dot ends the word). */
function wordRe(terms: readonly string[]): RegExp {
  const parts = terms.map((t) => {
    const esc = t.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
    return t.endsWith(".")
      ? `(?<![\\p{L}\\p{N}])${esc}`
      : `(?<![\\p{L}\\p{N}])${esc}(?![\\p{L}\\p{N}])`;
  });
  return new RegExp(parts.join("|"), "iu");
}

const MARKER_RE = wordRe(LAW_FIRM_HEURISTIC.markers);
const EXCLUSION_RE = wordRe(LAW_FIRM_HEURISTIC.exclusions);

/** Whether a company string looks like a law firm (decoded first). */
export function looksLikeLawFirm(entity: string | null | undefined): boolean {
  const text = disclosureText(entity);
  if (!text) return false;
  return MARKER_RE.test(text) && !EXCLUSION_RE.test(text);
}

/** Whether an activity type is Expert Witness (`LIKE 'Expert Witness%'`). */
export function isExpertWitnessType(activityType: string | null | undefined): boolean {
  if (!activityType) return false;
  return activityType
    .trim()
    .toLowerCase()
    .startsWith(LAW_FIRM_HEURISTIC.expertWitnessTypePrefix.toLowerCase());
}

/** NULL or only whitespace. */
export function isBlank(v: string | null | undefined): boolean {
  return v === null || v === undefined || v.trim() === "";
}

/** A possible law-firm disclosure filed outside Expert Witness. */
export function isPossibleLawFirmDisclosure(
  entity: string | null | undefined,
  activityType: string | null | undefined,
): boolean {
  return !isExpertWitnessType(activityType) && looksLikeLawFirm(entity);
}

// ---------------------------------------------------------------------------
// Rows
// ---------------------------------------------------------------------------

/** One disclosure as the tab lists it. */
export type CoiDataQualityRow = {
  id: string;
  cwid: string;
  /** Full preferred name; the CWID is shown beside it, never instead. */
  scholarName: string;
  deptName: string | null;
  /** Decoded and trimmed; null when blank. */
  entity: string | null;
  /** Trimmed; null when blank. */
  activityType: string | null;
  activityGroup: string | null;
  value: string | null;
};

export type CoiNoGroupType = {
  activityType: string;
  rows: CoiDataQualityRow[];
};

export type CoiDataQualityList = {
  total: number;
  page: number;
  totalPages: number;
  rows: CoiDataQualityRow[];
};

export type CoiDataQuality = {
  /** Rows in scope (every disclosure checked). */
  checked: number;
  /** Ungrouped activity types, most rows first. */
  noGroup: { total: number; types: CoiNoGroupType[] };
  blanktype: CoiDataQualityList;
  lawfirm: CoiDataQualityList;
};

function text(v: unknown): string | null {
  if (v === null || v === undefined) return null;
  const s = String(v).trim();
  return s === "" ? null : s;
}

/** A raw `coi_activity` row (with scholar name and department) as a list row. Pure. */
export function toDataQualityRow(r: Record<string, unknown>): CoiDataQualityRow {
  const cwid = String(r.cwid);
  return {
    id: String(r.id),
    cwid,
    scholarName: text(r.preferred_name) ?? cwid,
    deptName: text(r.dept_name),
    entity: disclosureText(r.entity as string | null) || null,
    activityType: text(r.activity_type),
    activityGroup: text(r.activity_group),
    value: text(r.value),
  };
}

function byScholar(a: CoiDataQualityRow, b: CoiDataQualityRow): number {
  return (
    a.scholarName.localeCompare(b.scholarName) ||
    a.cwid.localeCompare(b.cwid) ||
    (a.entity ?? "").localeCompare(b.entity ?? "") ||
    a.id.localeCompare(b.id)
  );
}

function pageOf(
  rows: CoiDataQualityRow[],
  requested: number,
  pageSize: number,
): CoiDataQualityList {
  const total = rows.length;
  const totalPages = Math.max(1, Math.ceil(total / pageSize));
  const page = Math.min(Math.max(1, requested), totalPages);
  return { total, page, totalPages, rows: rows.slice((page - 1) * pageSize, page * pageSize) };
}

/** Classify, group, sort and page rows already in list shape. Pure. */
export function buildDataQuality(
  all: readonly CoiDataQualityRow[],
  pages: Record<DataQualityList, number>,
  pageSize: number = DATA_QUALITY_PAGE_SIZE,
): CoiDataQuality {
  const blank: CoiDataQualityRow[] = [];
  const law: CoiDataQualityRow[] = [];
  const noGroup = new Map<string, CoiDataQualityRow[]>();
  for (const r of all) {
    if (r.activityType === null) {
      blank.push(r);
    } else if (r.activityGroup === null) {
      const list = noGroup.get(r.activityType) ?? [];
      list.push(r);
      noGroup.set(r.activityType, list);
    }
    if (isPossibleLawFirmDisclosure(r.entity, r.activityType)) law.push(r);
  }
  const types = [...noGroup.entries()]
    .map(([activityType, rows]) => ({ activityType, rows: rows.sort(byScholar) }))
    .sort((a, b) => b.rows.length - a.rows.length || a.activityType.localeCompare(b.activityType));
  return {
    checked: all.length,
    noGroup: { total: types.reduce((n, t) => n + t.rows.length, 0), types },
    blanktype: pageOf(blank.sort(byScholar), pages.blanktype, pageSize),
    lawfirm: pageOf(law.sort(byScholar), pages.lawfirm, pageSize),
  };
}

/** Every in-scope disclosure, read once, then the three checks. */
export async function loadCoiDataQuality(
  client: CoiOfficeClient,
  params: CoiDataQualityParams,
  pageSize: number = DATA_QUALITY_PAGE_SIZE,
): Promise<CoiDataQuality> {
  const rows = await client.$queryRaw<Record<string, unknown>[]>(Prisma.sql`
    SELECT a.id, a.cwid, a.entity, a.activity_type, a.activity_group, a.value,
      s.preferred_name, COALESCE(d.name, dv.name) AS dept_name
    FROM coi_activity a
    JOIN scholar s ON s.cwid = a.cwid
    LEFT JOIN department d ON d.code = s.dept_code
    LEFT JOIN division dv ON dv.code = s.div_code
    WHERE ${scholarScopeSql(false)}`);
  return buildDataQuality(rows.map(toDataQualityRow), params.pages, pageSize);
}
