/**
 * Report 3's in-page filters (Person type, Year, Translational stage) as one
 * pure predicate, shared by the client table (`publications-report-table.tsx`)
 * and the `.xlsx` route, so the download holds exactly the rows on screen.
 * Client-safe: no server imports.
 *
 * Query form: `roles`, `years`, `stages`, each comma-separated. Absent or
 * empty = no filter on that facet ("All"). Never `type` / `unit`: those are
 * the reserved person-filter params (`report-filter-guard.test.ts`).
 */
import type { PublicationsReportRow } from "@/lib/edit/cancer-center-publications-report";

/** The facet value for "no stage" / "no year". */
export const NO_VALUE = "none";

export const yearKey = (y: number | null): string => (y === null ? NO_VALUE : String(y));

export type PublicationsFilter = {
  roles: ReadonlySet<string>;
  stages: ReadonlySet<string>;
  years: ReadonlySet<string>;
};

export function filterPublicationsRows<R extends Pick<PublicationsReportRow, "authorRoleCategories" | "translationalStage" | "year">>(
  rows: ReadonlyArray<R>,
  f: PublicationsFilter,
): ReadonlyArray<R> {
  if (f.roles.size === 0 && f.stages.size === 0 && f.years.size === 0) return rows;
  return rows.filter(
    (r) =>
      (f.roles.size === 0 || r.authorRoleCategories.some((rc) => f.roles.has(rc))) &&
      (f.stages.size === 0 || f.stages.has(r.translationalStage ?? NO_VALUE)) &&
      (f.years.size === 0 || f.years.has(yearKey(r.year))),
  );
}

const KEYS = ["roles", "stages", "years"] as const;

export function publicationsFilterQuery(f: PublicationsFilter): string {
  const qs = new URLSearchParams();
  for (const k of KEYS) if (f[k].size > 0) qs.set(k, [...f[k]].sort().join(","));
  return qs.toString();
}

export function parsePublicationsParams(sp: URLSearchParams): PublicationsFilter {
  const set = (k: (typeof KEYS)[number]) =>
    new Set((sp.get(k) ?? "").split(",").map((v) => v.trim()).filter(Boolean));
  return { roles: set("roles"), stages: set("stages"), years: set("years") };
}
