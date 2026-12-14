/**
 * GET /api/edit/reports/downstream-reach/person-papers — one People row's
 * papers a citing type cites, as JSON, for the row's "Papers cited by" chips
 * (report 27, spec G2). Takes exactly the query string of the chip's "Open in
 * Publications" link (`reachLinks.personCitedBy`): one `person`, and `cby`
 * for the type.
 *
 * The same gate as the download route (`../route.ts`) and `paper-docs`, in
 * the same order: `DOWNSTREAM_REACH_REPORT` off → 404, before the session or
 * any query is read · no session → 401 · not someone who can open the report
 * (`canViewDownstreamReachReport`) → 403. Not exactly one person, or no
 * cited-by type → 400. `no-store`.
 *
 * The list is the Publications view under that query string (the cited-by
 * filter's rows, `loadReachCounts` folded as `loadReach` folds them, in the
 * same order), so its `total` is the chip's count and the length of what
 * "Open in Publications" lists; a person outside the filters has none.
 * At most `REACH_PERSON_PAPERS_LIMIT` papers, with title, year and PMID.
 */
import { NextResponse } from "next/server";

import { getEffectiveEditSession } from "@/lib/auth/effective-identity";
import {
  canViewDownstreamReachReport,
  isDownstreamReachReportEnabled,
  listedFor,
  loadReachCounts,
  parseReachParams,
  REACH_PERSON_PAPERS_LIMIT,
  resolveReachParams,
  sortReachPublications,
  tickedTypes,
  type ReachPersonPapers,
} from "@/lib/edit/downstream-reach-report";
import { canSeeT0Substage } from "@/lib/edit/t0-substage";
import { loadPublicationDetails } from "@/lib/edit/policy-citations-report";
import { htmlToPlainText } from "@/lib/utils";

export const dynamic = "force-dynamic";

export async function GET(request: Request) {
  if (!isDownstreamReachReportEnabled()) return new NextResponse("Not found", { status: 404 });
  const session = await getEffectiveEditSession();
  if (!session) return new NextResponse("Unauthorized", { status: 401 });
  if (!(await canViewDownstreamReachReport(session))) return new NextResponse("Forbidden", { status: 403 });
  const parsed = parseReachParams(new URL(request.url).searchParams, { t0Substage: canSeeT0Substage(session) });
  const params = await resolveReachParams({ ...parsed, view: "publications", page: 1, q: "", showAll: false });
  const type = params.cby;
  if (params.people.length !== 1 || type === null)
    return new NextResponse("Bad request", { status: 400 });

  const listed = sortReachPublications(
    listedFor(await loadReachCounts(params), [type]),
    params.sort,
    tickedTypes(params),
  );
  const shown = listed.slice(0, REACH_PERSON_PAPERS_LIMIT);
  const details = await loadPublicationDetails(shown.map((r) => r.pmid));
  const body: ReachPersonPapers = {
    total: listed.length,
    papers: shown.map((r) => ({
      pmid: r.pmid,
      title: htmlToPlainText(details.get(r.pmid)?.title ?? "", Number.POSITIVE_INFINITY),
      year: r.year,
    })),
  };
  return NextResponse.json(body, { headers: { "cache-control": "no-store" } });
}
