/**
 * Report 1 — "Optimize membership" body (reports redesign, 2026-09-25;
 * mockup `Optimize Membership Redesign.dc.html`, plan D1/D6). People to
 * consider adding to or removing from a cancer center's roster, from the
 * weekly `CenterCollabCandidate` precompute.
 *
 * The server half: loads every candidate row once
 * (`loadCollabReportRows`, shared with the `.xlsx` routes), parses the URL's
 * thresholds and filters (`parseOptimizeParams`), and hands both to the
 * client half (`CancerCenterCollabReportCard`), which does the thresholding,
 * tabs, sort, paging and selection and keeps the URL in step. The weekly
 * refresh stamp is the header's "Data as of" (`asOf`); the center's name sits
 * above the card, since nothing else on the page names it. The `.xlsx` button
 * stays in the card: its link follows the thresholds, which are client state.
 *
 * Unit-gated, center-only (`REPORT_NUMBERS_BY_KIND`); the frame is the
 * dynamic page's (`components/edit/reports/report-registry.ts`).
 */
import { CancerCenterCollabReportCard } from "@/components/edit/cancer-center-collab-report-card";
import { SCHOLAR_EXPORT_CAP } from "@/lib/api/export-scholars";
import { loadCollabReportRows } from "@/lib/center-collaboration/collab-report-rows";
import { db } from "@/lib/db";
import { formatRefreshed, parseOptimizeParams } from "@/lib/edit/optimize-membership-report";
import type { ReportRender, UnitReportProps } from "@/components/edit/reports/report-registry";

function toSearchParams(sp: UnitReportProps["searchParams"]): URLSearchParams {
  const out = new URLSearchParams();
  for (const [k, v] of Object.entries(sp)) {
    for (const x of Array.isArray(v) ? v : v === undefined ? [] : [v]) out.append(k, x);
  }
  return out;
}

export async function renderOptimizeMembershipReport({
  code,
  ctx,
  searchParams,
  basePath,
}: UnitReportProps): Promise<ReportRender> {
  const sp = toSearchParams(searchParams);
  const { rows, lastRefreshedAt } = await loadCollabReportRows(db.read, code);
  const center = sp.get("center");

  return {
    // No subtitle: the header falls back to the report's stored summary.
    asOf: lastRefreshedAt ? (
      <span data-testid="om-refreshed">{formatRefreshed(lastRefreshedAt)}</span>
    ) : undefined,
    main: (
      <div className="mt-7">
        {/* The center's name, so a superuser who switched `?center=` can see
            which one this is (the shared header says only "Report 1"). */}
        <p className="text-foreground mb-3 text-[13px] font-medium" data-testid="om-center">
          {ctx.unit.name}
        </p>
        <CancerCenterCollabReportCard
          centerCode={code}
          rows={rows}
          initial={parseOptimizeParams(sp)}
          basePath={basePath}
          keepQuery={center ? `center=${encodeURIComponent(center)}` : ""}
          cap={SCHOLAR_EXPORT_CAP}
          canEditRoster={ctx.viewOnly !== true}
        />
      </div>
    ),
  };
}
