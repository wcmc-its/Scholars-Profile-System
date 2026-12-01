/**
 * GET /api/edit/reports/policy-citations — report 24 (Guideline and policy
 * citations) as an `.xlsx`: Publications (the first `POLICY_LIST_CAP` in the
 * chosen order), People, Citations (one row per publication on the first
 * sheet and citing document, `POLICY_CITATIONS_CAP` at most), Criteria. Same
 * query string as the page
 * (`parsePolicyCitationParams`), and like the page open to every unit: the
 * viewer's units restrict nothing here. No session → 401 · not someone who
 * can open the report → 403. `no-store`.
 *
 * With `list` (`parsePolicyList`), behind the same gate and under the same
 * filters: one page of a list a count on the page opens in its side panel, as
 * JSON (`loadPolicyList`): papers and citing documents, no person named. An
 * unknown list → 400.
 *
 * The People sheet lists every matching person: this report is a decided,
 * named exception to the 50-scholar export cap (`SCHOLAR_EXPORT_CAP`,
 * `lib/api/export-scholars.ts`), which stays as it is for every other export.
 * The report owner, 2026-11-24: "I'm fine with breaking our per person rule.
 * The report is kind of pointless otherwise." The sheet carries name, CWID,
 * org unit, person type, primary institution and counts, no contact details.
 * The exception covers every unit, for any viewer who can open the report
 * (decided by the owner, 2026-11-30).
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
  loadPolicyList,
  loadViewerUnits,
  parsePolicyCitationParams,
  parsePolicyList,
  POLICY_LIST_CAP,
} from "@/lib/edit/policy-citations-report";

export const dynamic = "force-dynamic";

export async function GET(request: Request) {
  const session = await getEffectiveEditSession();
  if (!session) return new NextResponse("Unauthorized", { status: 401 });
  const mine = await loadViewerUnits(session);
  if (mine !== null && mine.length === 0) return new NextResponse("Forbidden", { status: 403 });
  const sp = new URL(request.url).searchParams;
  const params = parsePolicyCitationParams(sp);
  if (sp.has("list")) {
    const list = parsePolicyList(sp);
    if (!list) return new NextResponse("Bad request", { status: 400 });
    return NextResponse.json(await loadPolicyList(params, list), { headers: { "cache-control": "no-store" } });
  }

  const generatedAt = new Date();
  const data = await loadPolicyCitations(params, POLICY_LIST_CAP);
  const labels = params.units.length > 0 ? unitLabels(await loadDataQualityFacets(db.read)) : undefined;
  const citations = await loadCitationPairs(params, data.pubs);
  const buffer = await buildPolicyCitationWorkbook(params, data, generatedAt, labels, citations);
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
