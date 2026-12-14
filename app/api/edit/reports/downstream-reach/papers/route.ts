/**
 * GET /api/edit/reports/downstream-reach/papers — one page of the Publications
 * view under a query string, as JSON, for the count panel (report 27's
 * baseline, too-young and by-year counts open their list in it). Takes exactly
 * the query string of the count's "Open in the report" link (`reachLinks`),
 * plus `page`: no param of its own, all of it read by `parseReachParams`.
 *
 * The same gate as the download route (`../route.ts`) and `person-papers`, in
 * the same order: `DOWNSTREAM_REACH_REPORT` off → 404, before the session or
 * any query is read · no session → 401 · not someone who can open the report
 * (`canViewDownstreamReachReport`) → 403. `no-store`.
 *
 * The list is the page's own (`loadReach`, the Publications view, no search),
 * so `total` is the count and the length of what the link lists. Rows are the
 * panel's `items` shape (`PortfolioItemRow`): title, journal, year, PMID and
 * stage. `REACH_PAGE_SIZE` papers a page.
 */
import { NextResponse } from "next/server";

import { getEffectiveEditSession } from "@/lib/auth/effective-identity";
import {
  canViewDownstreamReachReport,
  isDownstreamReachReportEnabled,
  loadReach,
  parseReachParams,
  REACH_PAGE_SIZE,
  resolveReachParams,
} from "@/lib/edit/downstream-reach-report";
import { canSeeT0Substage } from "@/lib/edit/t0-substage";
import { loadPublicationDetails } from "@/lib/edit/policy-citations-report";
import type { PortfolioItemRow } from "@/lib/edit/translational-portfolio-report";

export const dynamic = "force-dynamic";

export async function GET(request: Request) {
  if (!isDownstreamReachReportEnabled()) return new NextResponse("Not found", { status: 404 });
  const session = await getEffectiveEditSession();
  if (!session) return new NextResponse("Unauthorized", { status: 401 });
  if (!(await canViewDownstreamReachReport(session))) return new NextResponse("Forbidden", { status: 403 });
  const parsed = parseReachParams(new URL(request.url).searchParams, { t0Substage: canSeeT0Substage(session) });
  const params = await resolveReachParams({ ...parsed, view: "publications", q: "" });

  const data = await loadReach(params, {
    views: ["publications"],
    limit: REACH_PAGE_SIZE,
    offset: (params.page - 1) * REACH_PAGE_SIZE,
  });
  const details = await loadPublicationDetails(data.pubs.map((r) => r.pmid));
  const rows: PortfolioItemRow[] = data.pubs.map((r) => {
    const d = details.get(r.pmid);
    return {
      kind: "paper",
      id: r.pmid,
      title: d?.title ?? "",
      journal: d?.journal ?? null,
      // The panel draws nothing for a paper with no year.
      year: r.year as number,
      stage: r.stage === "none" ? null : r.stage,
      href: null,
    };
  });
  return NextResponse.json(
    { rows, total: data.pubMatched, pageSize: REACH_PAGE_SIZE },
    { headers: { "cache-control": "no-store" } },
  );
}
