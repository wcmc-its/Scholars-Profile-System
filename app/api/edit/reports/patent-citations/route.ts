/**
 * GET /api/edit/reports/patent-citations — report 25 (Patent citations) as an
 * `.xlsx`: Publications (the first `PATENT_LIST_CAP` in the chosen order),
 * Inventions (the first `PATENT_INVENTIONS_CAP`), People, Criteria. Same query
 * string as the page (`parsePatentCitationParams`), and like the page open to
 * every unit: the viewer's units restrict nothing here.
 * `PATENT_CITATIONS_REPORT` off → 404 · no session → 401 · not someone who can
 * open the report → 403. `no-store`.
 *
 * With `list` (`parsePatentList`), behind the same gate and under the same
 * filters: one page of a list a count on the page opens in its side panel, as
 * JSON (`loadPatentList`): papers and patents, no person named. An unknown
 * list → 400.
 *
 * The People sheet lists every matching person, under report 24's decided,
 * named exception to the 50-scholar export cap (`SCHOLAR_EXPORT_CAP`,
 * `lib/api/export-scholars.ts`), which stays as it is for every other export:
 * name, CWID, org unit, person type, primary institution and counts, no
 * contact details. The exception covers every unit, for any viewer who can
 * open the report (decided by the owner, 2026-11-30).
 */
import { NextResponse } from "next/server";

import { loadDataQualityFacets } from "@/lib/api/data-quality";
import { getEffectiveEditSession } from "@/lib/auth/effective-identity";
import { db } from "@/lib/db";
import {
  buildPatentCitationWorkbook,
  isPatentCitationsReportEnabled,
  loadPatentCitations,
  loadPatentList,
  loadPersonInventions,
  parsePatentCitationParams,
  parsePatentList,
  PATENT_INVENTIONS_CAP,
  PATENT_LIST_CAP,
  withInventionDetails,
  withPublicationDetails,
} from "@/lib/edit/patent-citations-report";
import { unitLabels } from "@/lib/edit/person-filter";
import { loadViewerUnits } from "@/lib/edit/policy-citations-report";

export const dynamic = "force-dynamic";

export async function GET(request: Request) {
  if (!isPatentCitationsReportEnabled()) return new NextResponse("Not found", { status: 404 });
  const session = await getEffectiveEditSession();
  if (!session) return new NextResponse("Unauthorized", { status: 401 });
  const mine = await loadViewerUnits(session);
  if (mine !== null && mine.length === 0) return new NextResponse("Forbidden", { status: 403 });
  const sp = new URL(request.url).searchParams;
  const params = parsePatentCitationParams(sp);
  if (sp.has("list")) {
    const list = parsePatentList(sp);
    if (!list) return new NextResponse("Bad request", { status: 400 });
    return NextResponse.json(await loadPatentList(params, list), { headers: { "cache-control": "no-store" } });
  }

  const generatedAt = new Date();
  const data = await loadPatentCitations(params, { latest: true });
  const [pubs, inventions, personInventions, labels] = await Promise.all([
    withPublicationDetails(params, data.pubs.slice(0, PATENT_LIST_CAP), { inventions: false }),
    withInventionDetails(params, data.inventions.slice(0, PATENT_INVENTIONS_CAP), { papers: false }),
    data.people.length > 0 ? loadPersonInventions(params, null) : new Map<string, number>(),
    params.units.length > 0 ? loadDataQualityFacets(db.read).then(unitLabels) : undefined,
  ]);
  const buffer = await buildPatentCitationWorkbook(
    params,
    {
      pubs,
      pubTotal: data.pubs.length,
      inventions,
      inventionTotal: data.inventions.length,
      people: data.people.map((r) => ({ ...r, inventions: personInventions.get(r.cwid) ?? 0 })),
    },
    generatedAt,
    labels,
  );
  const filename = `Patent citations ${generatedAt.toISOString().slice(0, 10)}.xlsx`;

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
