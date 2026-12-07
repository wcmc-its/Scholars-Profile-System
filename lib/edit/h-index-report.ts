/**
 * Report 28 — "h-index": one row per active scholar matching the who-filters,
 * with their h-index. The value is `scholar.h_index` (ReCiter's `hindexNIH`,
 * on NIH iCite citation counts across all of the scholar's publications), the
 * number the Bibliometrics tab shows first. With none on file, it falls back
 * to the h-index over every confirmed paper, computed in the same query, as
 * the tab falls back to `hIndexOf`.
 *
 * Beside it, the h5-index: the h-index over the papers added to PubMed in the
 * five years before now, on NIH iCite counts — the Bibliometrics tab's own
 * definition (`h5IndexOf` / `lastFiveYears`, `lib/edit/bibliometrics.ts`) over
 * the same set (every confirmed authorship, `loadBibliometricsPubs`). It is
 * computed for the whole cohort in the one row query: `ROW_NUMBER()` over
 * each scholar's window papers by citations, high to low, and h5 = the number
 * of rows whose citations reach their rank.
 *
 * URL (every param optional): the reserved who-filters only — `type`, `unit`,
 * `list` (a stored CWID list, `lib/edit/cwid-list.ts`) and `q` (name or CWID
 * search), plus `f=1` for a submitted form. A bare URL opens on the viewer's
 * own units and full-time faculty, as report 8 does
 * (`articleCountDefaultUnits`, `defaultPersonTypes`).
 *
 * The page (`components/edit/reports/h-index-body.tsx`) and the `.xlsx` route
 * (`/api/edit/reports/h-index`) share `parseHIndexParams`,
 * `resolveHIndexParams` and `loadHIndexRows`.
 *
 * Gate: everyone with a console role (`canRunEveryoneReports`). Server-only
 * (`@/lib/db`).
 */
import ExcelJS from "exceljs";

import type { EditSession } from "@/lib/auth/superuser";
import { db } from "@/lib/db";
import { articleCountDefaultUnits, describeCwidList } from "@/lib/edit/article-count-report";
import { loadCwidList, type CwidListData } from "@/lib/edit/cwid-list";
import {
  appendPersonTypes,
  defaultPersonTypes,
  parsePersonFilter,
  personFilterCriteria,
  personFilterSql,
  reportPersonTypes,
} from "@/lib/edit/person-filter";
import { canRunEveryoneReports } from "@/lib/edit/report-audience";
import { addCriteriaSheet, addListSheet, workbookBuffer } from "@/lib/edit/report-xlsx";
import { Prisma } from "@/lib/generated/prisma/client";
import { formatRoleCategory } from "@/lib/role-display";

export const H_INDEX_NOTE =
  "The h-index is ReCiter's, computed on NIH iCite citation counts across all of the scholar's publications. It is the number the Bibliometrics tab shows. For a scholar with no ReCiter h-index on file, it is computed the same way the Bibliometrics tab computes it, from their confirmed publications' NIH iCite counts.";
export const H5_INDEX_NOTE =
  "The h5-index is the h-index over the scholar's papers added to PubMed in the last five years (a paper with no PubMed add date counts from January 1 of its publication year), on NIH iCite citation counts. It is the number the Bibliometrics tab shows.";

/** Rows the page lists; the download has every row. */
export const H_INDEX_PAGE_CAP = 500;

export type HIndexParams = {
  /** Raw roleCategory values (`type`); [] = every type. */
  types: string[];
  /** Raw `unit` values (`dept:` / `div:` / `center:` / `inst:` + CODE). */
  units: string[];
  /** A stored CWID list's id (`list`), or null. */
  list: string | null;
  /** The list once resolved (`resolveHIndexParams`); an unresolved or unknown
   *  list matches nobody. */
  listData: CwidListData | null;
  /** Name or CWID search. */
  q: string;
};

/** Every URL param that is a filter. A URL with none of them is bare. */
export const H_INDEX_FILTER_KEYS = ["type", "unit", "list", "q", "f"] as const;
/** The submitted-form marker: the rail's hidden input and every link carry it. */
export const H_INDEX_SUBMITTED = "f";

export function isBareHIndexQuery(sp: URLSearchParams): boolean {
  return !H_INDEX_FILTER_KEYS.some((k) => sp.has(k));
}

export function parseHIndexParams(sp: URLSearchParams): HIndexParams {
  const person = parsePersonFilter(sp);
  return {
    types: reportPersonTypes(sp),
    units: person.unitValues,
    list: person.listId,
    listData: null,
    q: (sp.get("q") ?? "").trim().slice(0, 100),
  };
}

/** A bare URL gets the viewer's units and their default person type; a
 *  `list` is resolved to its CWIDs. Report 8's rule (`resolveArticleCountParams`). */
export async function resolveHIndexParams(
  p: HIndexParams,
  sp: URLSearchParams,
  session: Pick<EditSession, "cwid" | "isSuperuser" | "isCommsSteward">,
): Promise<{ params: HIndexParams; defaulted: boolean }> {
  const [defaults, listData] = await Promise.all([
    isBareHIndexQuery(sp) ? articleCountDefaultUnits(session) : Promise.resolve([]),
    p.list ? loadCwidList(p.list) : Promise.resolve(null),
  ]);
  const defaulted = defaults.length > 0;
  return {
    params: defaulted ? { ...p, units: defaults, types: defaultPersonTypes(defaults), listData } : { ...p, listData },
    defaulted,
  };
}

/** The canonical query string (always with `type`, `type=any` for every type). */
export function hIndexQueryString(p: HIndexParams): string {
  const q = new URLSearchParams();
  appendPersonTypes(q, p.types);
  for (const u of p.units) q.append("unit", u);
  if (p.list) q.set("list", p.list);
  if (p.q) q.set("q", p.q);
  q.set(H_INDEX_SUBMITTED, "1");
  return q.toString();
}

/** Everyone with a console role (`canRunEveryoneReports`). */
export async function canViewHIndexReport(session: EditSession): Promise<boolean> {
  return canRunEveryoneReports(session);
}

export type HIndexRow = {
  cwid: string;
  name: string;
  title: string | null;
  department: string | null;
  hIndex: number;
  /** Never null: no paper in the window is 0, as on the Bibliometrics tab. */
  h5Index: number;
};

/** The h5 window's cutoff as a UTC date: a paper counts when its PubMed add
 *  date is AFTER it. `lastFiveYears` compares a midnight-UTC add date with
 *  `now` less five years, strictly; for a whole date that is the same as
 *  "after the cutoff's UTC date". */
export function h5CutoffDate(now: Date): string {
  const cutoff = new Date(now);
  cutoff.setUTCFullYear(cutoff.getUTCFullYear() - 5);
  return cutoff.toISOString().slice(0, 10);
}

/** Every active, non-deleted scholar matching the filters, h-index high to
 *  low, then by name, with their h5-index — one query. */
export async function loadHIndexRows(p: HIndexParams, now: Date = new Date()): Promise<HIndexRow[]> {
  const listCwids = p.list ? (p.listData?.cwids ?? []) : null;
  const like = `%${p.q}%`;
  const search = p.q
    ? Prisma.sql`AND (s.preferred_name LIKE ${like} OR s.cwid LIKE ${`${p.q}%`})`
    : Prisma.empty;
  const raw = await db.read.$queryRaw<
    {
      cwid: string;
      preferred_name: string;
      primary_title: string | null;
      primary_department: string | null;
      h_index: number | bigint | null;
      h5_index: number | bigint | string | null;
    }[]
  >`
    WITH cohort AS (
      SELECT s.cwid, s.preferred_name, s.primary_title, s.primary_department, s.h_index
        FROM scholar s
       WHERE s.deleted_at IS NULL AND s.status = 'active'
         ${personFilterSql({ types: p.types, unitValues: p.units, listCwids }, { scholar: "s", centerMembership: "cm" })}
         ${search}
    ),
    papers AS (
      SELECT pa.cwid, COALESCE(p.cited_by_count, 0) AS c,
             COALESCE(COALESCE(p.date_added_to_entrez, MAKEDATE(NULLIF(p.year, 0), 1)) > ${h5CutoffDate(now)}, 0) AS w
        FROM publication_author pa
        JOIN cohort k ON k.cwid = pa.cwid
        JOIN publication p ON p.pmid = pa.pmid
       WHERE pa.is_confirmed = 1
    ),
    ranked AS (
      SELECT cwid, c, w,
             ROW_NUMBER() OVER (PARTITION BY cwid ORDER BY c DESC) AS rn,
             ROW_NUMBER() OVER (PARTITION BY cwid, w ORDER BY c DESC) AS rnw
        FROM papers
    ),
    -- h_all: the fallback h-index over every confirmed paper, for a scholar
    -- with no ReCiter h-index on file (the Bibliometrics tab's own fallback,
    -- hIndexOf). h5: the same rule over the window papers only (w = 1).
    h AS (SELECT cwid, SUM(c >= rn) AS h_all, SUM(w = 1 AND c >= rnw) AS h5_index FROM ranked GROUP BY cwid)
    SELECT k.cwid, k.preferred_name, k.primary_title, k.primary_department,
           COALESCE(k.h_index, h.h_all, 0) AS h_index,
           COALESCE(h.h5_index, 0) AS h5_index
      FROM cohort k
      LEFT JOIN h ON h.cwid = k.cwid
     ORDER BY COALESCE(k.h_index, h.h_all, 0) DESC, k.preferred_name`;
  return raw.map((r) => ({
    cwid: r.cwid,
    name: r.preferred_name,
    title: r.primary_title,
    department: r.primary_department,
    hIndex: Number(r.h_index ?? 0),
    h5Index: Number(r.h5_index ?? 0),
  }));
}

/** The filters as `[label, value]` pairs — the Criteria sheet. */
export function describeHIndexCriteria(
  p: HIndexParams,
  generatedAt: Date,
  labels: ReadonlyMap<string, string> = new Map(),
): [string, string][] {
  return [
    ["Report", "28. h-index"],
    ["Generated", generatedAt.toISOString()],
    ...personFilterCriteria({ types: p.types, unitValues: p.units }, labels, (r) => formatRoleCategory(r) ?? ""),
    ["CWID list", describeCwidList(p)],
    ["Name or CWID search", p.q || "All"],
    ["Scholars", "Active scholars only; person type, department, division, institution and center membership are current."],
    ["Note", H_INDEX_NOTE],
    ["h5-index", H5_INDEX_NOTE],
  ];
}

export async function buildHIndexWorkbook(
  p: HIndexParams,
  rows: readonly HIndexRow[],
  generatedAt: Date,
  labels: ReadonlyMap<string, string> = new Map(),
): Promise<Buffer> {
  const wb = new ExcelJS.Workbook();
  const ws = addListSheet(wb, "h-index", ["Name", "CWID", "Primary title", "Department", "h-index", "h5-index"], [32, 12, 48, 36, 10, 10]);
  for (const r of rows) ws.addRow([r.name, r.cwid, r.title, r.department, r.hIndex, r.h5Index]);
  addCriteriaSheet(wb, describeHIndexCriteria(p, generatedAt, labels));
  return workbookBuffer(wb);
}
