/**
 * Report 28 — h-index body. One row per active scholar matching the
 * who-filters (person type, department / division, center, institution, a
 * stored CWID list, a name or CWID search), h-index high to low.
 * Plain GET `AutoSubmitForm` rail with the shared `PersonFilterFacets` and
 * report 8's `CwidListField`. An h5-index column sits beside the h-index. A name links to the scholar's Bibliometrics tab
 * when the viewer may open it (`loadBibliometricsAccess`).
 *
 * Params, loader and workbook: `lib/edit/h-index-report.ts`; the download
 * route (`/api/edit/reports/h-index`) takes the same query string.
 */
import Link from "next/link";

import { AutoSubmitForm } from "@/components/edit/auto-submit-form";
import { PersonFilterFacets } from "@/components/edit/reports/article-count-facets";
import { CwidListField, type AppliedCwidList } from "@/components/edit/reports/cwid-list-field";
import {
  FilterChips,
  RailSection,
  ReportCard,
  ReportDownload,
  ReportLayout,
  ReportRail,
  ReportStats,
} from "@/components/edit/reports/report-ui";
import type { FilterChip } from "@/lib/edit/report-filter-chip";
import { ScholarHoverCard } from "@/components/edit/scholar-hover-card";
import { loadDataQualityFacets } from "@/lib/api/data-quality";
import { db } from "@/lib/db";
import { bibliometricsHref, loadBibliometricsAccess } from "@/lib/edit/bibliometrics-access";
import {
  H5_INDEX_NOTE,
  H_INDEX_NOTE,
  H_INDEX_PAGE_CAP,
  H_INDEX_SUBMITTED,
  hIndexQueryString,
  isBareHIndexQuery,
  loadHIndexRows,
  parseHIndexParams,
  resolveHIndexParams,
  type HIndexParams,
} from "@/lib/edit/h-index-report";
import { PERSON_TYPE_SENT, unitLabels } from "@/lib/edit/person-filter";
import type { AdminReportProps, ReportRender } from "@/components/edit/reports/report-registry";

const SEARCH =
  "border-apollo-border-strong bg-apollo-surface h-[34px] w-full rounded-md border px-2.5 text-sm";
const TH = "text-muted-foreground px-3 py-2 text-xs font-medium tracking-[0.05em] uppercase";
const TD = "px-3 py-2 align-top text-[13px]";
const fmt = (n: number) => n.toLocaleString("en-US");

function toSearchParams(sp: AdminReportProps["searchParams"]): URLSearchParams {
  const out = new URLSearchParams();
  for (const [k, v] of Object.entries(sp)) {
    for (const x of Array.isArray(v) ? v : v === undefined ? [] : [v]) out.append(k, x);
  }
  return out;
}

export async function renderHIndexReport({
  searchParams,
  basePath,
  session,
}: AdminReportProps): Promise<ReportRender> {
  const sp = toSearchParams(searchParams);
  const { params, defaulted } = await resolveHIndexParams(parseHIndexParams(sp), sp, session);
  const [rows, facets] = await Promise.all([loadHIndexRows(params), loadDataQualityFacets(db.read, {
    selection: { types: params.types, unitValues: params.units },
  })]);
  const shown = rows.slice(0, H_INDEX_PAGE_CAP);
  const mayOpenBibliometrics = await loadBibliometricsAccess(shown.map((r) => r.cwid));
  const labels = unitLabels(facets);
  const href = (p: HIndexParams) => `${basePath}?${hIndexQueryString(p)}`;

  const applied: AppliedCwidList | null = params.list
    ? {
        id: params.list,
        found: params.listData?.found ?? false,
        count: params.listData?.cwids.length ?? 0,
        unmatched: params.listData?.unmatched ?? [],
      }
    : null;

  const roleLabel = new Map(facets.roleCategories.map((o) => [o.value, o.label]));
  const chips: FilterChip[] = [];
  if (params.q) chips.push({ group: "Search", value: params.q, removeHref: href({ ...params, q: "" }) });
  if (params.types.length > 0)
    chips.push({
      group: "Person type",
      value: params.types.map((t) => roleLabel.get(t) ?? t).join("; "),
      removeHref: href({ ...params, types: [] }),
    });
  if (params.units.length > 0)
    chips.push({
      group: params.units.length === 1 ? "Org unit" : "Org units",
      value: params.units.map((u) => labels.get(u) ?? u).join("; "),
      removeHref: href({ ...params, units: [] }),
    });
  if (params.list)
    chips.push({
      group: "CWID list",
      value: `${fmt(params.listData?.cwids.length ?? 0)} CWIDs`,
      removeHref: href({ ...params, list: null, listData: null }),
    });

  const rail = (
    <ReportRail
      resetHref={isBareHIndexQuery(sp) ? null : basePath}
      help="Filters apply automatically."
      testId="h-index-rail"
    >
      <AutoSubmitForm action={basePath} className="group" data-testid="h-index-filters">
        <input type="hidden" name={H_INDEX_SUBMITTED} value="1" />
        <RailSection label="Search" summary={params.q || "Any scholar"} defaultOpen>
          <input
            type="search"
            name="q"
            defaultValue={params.q}
            placeholder="Name or CWID"
            aria-label="Search name or CWID"
            className={SEARCH}
          />
        </RailSection>
        <RailSection label="People" summary={params.types.length + params.units.length > 0 ? "Filtered" : "Everyone"} defaultOpen>
          {/* Says the group was submitted: no person type ticked then means
              every type, not the full-time faculty default. */}
          <input type="hidden" name="type" value={PERSON_TYPE_SENT} />
          <PersonFilterFacets
            facets={facets}
            types={params.types}
            units={params.units}
            testId="h-index-person-facets"
            className="flex flex-col gap-3"
          />
        </RailSection>
        <RailSection
          label="CWID list"
          summary={applied ? `${fmt(applied.count)} CWIDs` : "None"}
          defaultOpen={applied !== null}
          testId="h-index-cwid-list"
        >
          <CwidListField applied={applied} />
        </RailSection>
      </AutoSubmitForm>
    </ReportRail>
  );

  return {
    subtitle: "Each scholar's h-index and h5-index on NIH iCite citation counts, for the people matching the filters.",
    aside: (
      <ReportDownload
        href={`/api/edit/reports/h-index?${hIndexQueryString(params)}`}
        note="Includes every matching scholar and the Criteria sheet."
        testId="h-index"
      />
    ),
    main: (
      <ReportLayout rail={rail}>
        <ReportCard>
          {/* The filters, directly above the headline number. */}
          {chips.length > 0 && (
            <div className="mb-5">
              <FilterChips chips={chips} testId="h-index-chips" />
              {defaulted && (
                <p className="text-muted-foreground mt-2 text-[13px]" data-testid="h-index-default-note">
                  Showing the units you manage. Remove them to see all of Weill Cornell Medicine.
                </p>
              )}
            </div>
          )}
          <ReportStats stats={[{ value: fmt(rows.length), label: rows.length === 1 ? "scholar" : "scholars" }]} />
          <div className="mt-5 overflow-x-auto" data-testid="h-index-table">
            {rows.length === 0 ? (
              <p className="text-muted-foreground m-0 text-[14px]">No scholars match these filters.</p>
            ) : (
              <table className="w-full border-collapse">
                <thead>
                  <tr className="text-left">
                    <th className={TH}>Name</th>
                    <th className={TH}>CWID</th>
                    <th className={TH}>Primary title</th>
                    <th className={TH}>Department</th>
                    <th className={`${TH} text-right`}>h-index</th>
                    <th className={`${TH} text-right`}>h5-index</th>
                  </tr>
                </thead>
                <tbody>
                  {shown.map((r) => (
                    <tr key={r.cwid} className="border-apollo-border border-t" data-testid="h-index-row">
                      <td className={TD}>
                        <ScholarHoverCard cwid={r.cwid}>
                          {mayOpenBibliometrics.has(r.cwid) ? (
                            <Link href={bibliometricsHref(r.cwid)} className="font-medium hover:underline">
                              {r.name}
                            </Link>
                          ) : (
                            <span className="font-medium">{r.name}</span>
                          )}
                        </ScholarHoverCard>
                      </td>
                      <td className={`${TD} font-mono text-xs`}>{r.cwid}</td>
                      <td className={TD}>{r.title ?? "—"}</td>
                      <td className={TD}>{r.department ?? "—"}</td>
                      <td className={`${TD} text-right tabular-nums`}>{r.hIndex}</td>
                      <td className={`${TD} text-right tabular-nums`}>{r.h5Index}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            )}
          </div>
          {rows.length > H_INDEX_PAGE_CAP && (
            <p className="text-muted-foreground mt-4 text-[13px]" role="note">
              Showing the first {fmt(H_INDEX_PAGE_CAP)} of {fmt(rows.length)} scholars. The download has all of them.
            </p>
          )}
          <p className="text-muted-foreground mt-6 max-w-[680px] text-[13px]" role="note">
            {H_INDEX_NOTE} {H5_INDEX_NOTE}
          </p>
        </ReportCard>
      </ReportLayout>
    ),
  };
}
