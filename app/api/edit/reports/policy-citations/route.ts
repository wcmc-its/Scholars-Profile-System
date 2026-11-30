/**
 * GET /api/edit/reports/policy-citations — report 24 (Guideline and policy
 * citations) as an `.xlsx`: Publications (the first `POLICY_LIST_CAP` in the
 * chosen order), People, Citations (one row per publication on the first
 * sheet and citing document, `POLICY_CITATIONS_CAP` at most), Criteria. Same
 * query string as the page
 * (`parsePolicyCitationParams`), and like the page open to every unit: the
 * viewer's units restrict nothing here but the People sheet (below). No
 * session → 401 · not someone who can open the report → 403. `no-store`.
 *
 * The People sheet lists every matching person: this report is a decided,
 * named exception to the 50-scholar export cap (`SCHOLAR_EXPORT_CAP`,
 * `lib/api/export-scholars.ts`), which stays as it is for every other export.
 * The report owner, 2026-11-24: "I'm fine with breaking our per person rule.
 * The report is kind of pointless otherwise." The sheet carries name, CWID,
 * org unit, person type, primary institution and counts, no contact details.
 * That exception was decided while a unit administrator could only reach
 * their own units, and it stays that wide (`withholdPeopleSheet`): for a unit
 * administrator whose `unit` selection is not inside their own units, the
 * sheet is withheld above the cap, never truncated.
 */
import { NextResponse } from "next/server";

import { loadDataQualityFacets } from "@/lib/api/data-quality";
import { getEffectiveEditSession } from "@/lib/auth/effective-identity";
import { db } from "@/lib/db";
import { unitLabels } from "@/lib/edit/person-filter";
import {
  buildPolicyCitationWorkbook,
  loadCitationPairs,
  loadPolicyCitations,
  loadViewerUnits,
  parsePolicyCitationParams,
  POLICY_LIST_CAP,
  unitsWithin,
  withholdPeopleSheet,
} from "@/lib/edit/policy-citations-report";

export const dynamic = "force-dynamic";

export async function GET(request: Request) {
  const session = await getEffectiveEditSession();
  if (!session) return new NextResponse("Unauthorized", { status: 401 });
  const mine = await loadViewerUnits(session);
  if (mine !== null && mine.length === 0) return new NextResponse("Forbidden", { status: 403 });
  const params = parsePolicyCitationParams(new URL(request.url).searchParams);

  const generatedAt = new Date();
  const data = await loadPolicyCitations(params, POLICY_LIST_CAP);
  const labels = params.units.length > 0 ? unitLabels(await loadDataQualityFacets(db.read)) : undefined;
  const citations = await loadCitationPairs(params, data.pubs);
  const buffer = await buildPolicyCitationWorkbook(params, data, generatedAt, labels, citations, {
    withholdPeople: withholdPeopleSheet(mine, mine !== null && unitsWithin(mine, params.units), data.people.length),
  });
  const filename = `Guideline and policy citations ${generatedAt.toISOString().slice(0, 10)}.xlsx`;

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
