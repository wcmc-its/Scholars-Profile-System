/**
 * GET /api/edit/reports/downstream-reach — report 27 (Downstream reach) as an
 * `.xlsx`: Publications (the first `REACH_LIST_CAP` in the chosen order),
 * Citing documents (the first `REACH_DOCS_CAP`; a note and no rows when the
 * selection is wider than `REACH_DOCS_PAPER_CEILING` cited papers, in which
 * case the grouped query is not run), People, Criteria. Same query
 * string as the page (`parseReachParams`), and like the page open to every
 * unit: the viewer's units restrict nothing here but the People sheet.
 * `DOWNSTREAM_REACH_REPORT` off → 404, before the session or any query is
 * read · no session → 401 · not someone who can open the report → 403.
 * `no-store`.
 *
 * The People sheet lists every matching person. This is a NAMED EXCEPTION to
 * the 50-scholar export cap (`SCHOLAR_EXPORT_CAP`, `lib/api/export-scholars.ts`),
 * covering the People sheet of this route only; the shared cap stays as it is
 * for every other export. It is report 24's exception (the report owner,
 * 2026-11-24: "I'm fine with breaking our per person rule. The report is kind
 * of pointless otherwise."), extended to this report's People view by the
 * same owner on 2026-11-26 (downstream reach plan, decision 3). The People
 * sheet carries name, CWID, org unit, person type, primary institution and
 * counts, and no contact detail. The exception stays as wide as it was
 * decided (`withholdPeopleSheet`): for a unit administrator whose selection
 * is not inside their own units (`reachWithin`), the sheet is withheld above
 * the cap, never truncated.
 */
import { NextResponse } from "next/server";

import { loadDataQualityFacets } from "@/lib/api/data-quality";
import { getEffectiveEditSession } from "@/lib/auth/effective-identity";
import { db } from "@/lib/db";
import {
  buildReachWorkbook,
  isDownstreamReachReportEnabled,
  loadReach,
  loadReachAreas,
  loadReachBaseline,
  parseReachParams,
  REACH_DOCS_CAP,
  REACH_LIST_CAP,
  reachWithin,
  resolveReachParams,
  withReachDocDetails,
  withReachPublicationDetails,
} from "@/lib/edit/downstream-reach-report";
import { unitLabels } from "@/lib/edit/person-filter";
import { loadViewerUnits, withholdPeopleSheet } from "@/lib/edit/policy-citations-report";

export const dynamic = "force-dynamic";

export async function GET(request: Request) {
  if (!isDownstreamReachReportEnabled()) return new NextResponse("Not found", { status: 404 });
  const session = await getEffectiveEditSession();
  if (!session) return new NextResponse("Unauthorized", { status: 401 });
  const parsed = parseReachParams(new URL(request.url).searchParams);
  // `show=all` (the uncited toggle) adds the papers not cited to the Publications sheet.
  // The reviews-only group is never folded in the sheet, from whichever tab.
  const mine = await loadViewerUnits(session);
  if (mine !== null && mine.length === 0) return new NextResponse("Forbidden", { status: 403 });
  const params = await resolveReachParams({ ...parsed, showReviews: true });

  const generatedAt = new Date();
  const data = await loadReach(params, {
    views: ["publications", "documents", "people"],
    limit: REACH_LIST_CAP,
    docLimit: REACH_DOCS_CAP,
  });
  const [pubs, docs, labels, areas, baseline] = await Promise.all([
    withReachPublicationDetails(params, data.pubs),
    withReachDocDetails(data.docs),
    params.units.length > 0 || params.inst !== null ? loadDataQualityFacets(db.read).then(unitLabels) : undefined,
    params.areas.length > 0 ? loadReachAreas() : [],
    loadReachBaseline(params),
  ]);
  const buffer = await buildReachWorkbook(
    params,
    {
      pubs,
      pubTotal: data.pubMatched,
      docs,
      docTotal: data.docTotal ?? 0,
      docsWithheld: data.docsWithheld,
      people: data.people ?? [],
      baseline,
    },
    generatedAt,
    labels,
    new Map(areas.map((a) => [a.id, a.label])),
    { withholdPeople: withholdPeopleSheet(mine, mine !== null && reachWithin(mine, params), (data.people ?? []).length) },
  );
  const filename = `Downstream reach ${generatedAt.toISOString().slice(0, 10)}.xlsx`;

  return new NextResponse(new Uint8Array(buffer), {
    status: 200,
    headers: {
      "content-type": "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
      "content-disposition": `attachment; filename="${filename}"`,
      "content-length": String(buffer.byteLength),
      "cache-control": "no-store",
    },
  });
}
