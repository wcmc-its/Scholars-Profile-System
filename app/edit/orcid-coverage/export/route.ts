/**
 * GET /edit/orcid-coverage/export — CSV of the `/edit/orcid-coverage`
 * department table (aggregates only; the per-person list is
 * `./people/route.ts`). Same `?type=&unit=&nih=&campus=` filter the page reads
 * (`campus=all` adds a leading Campus column; the other two keep theirs), parsed
 * and queried by the same functions (`parseOrcidCoverageParams`,
 * `loadOrcidCoverage`). The CSV opens with a `Filter,Value` criteria block
 * (`orcidCoverageCriteria`, the shared `personFilterCriteria` rows + NIH +
 * generated-at), one blank line, then the department table; when the page shows
 * open authorship rows (`OrcidCoverage.impact`) the table gains that one last
 * column and the criteria block its date, otherwise neither; the filename
 * carries a short filter summary. Gate order mirrors `/edit/data-sharing/export`:
 * no session → 401 · not `canViewUsage` → 404 · else text/csv attachment.
 * A unit admin's download is their own people only, as the page is
 * (`loadOrcidCoverageScope`, applied in the loader).
 */
import { NextResponse } from "next/server";

import { loadDataQualityFacets } from "@/lib/api/data-quality";
import { getEffectiveEditSession } from "@/lib/auth/effective-identity";
import { canViewDashboard, loadOrcidCoverageScope } from "@/lib/edit/dashboard-access";
import { db } from "@/lib/db";
import {
  loadOrcidCoverage,
  orcidCoverageCriteria,
  orcidCoverageExportCsv,
  orcidCoverageFilename,
  parseScopedOrcidCoverageParams,
} from "@/lib/edit/orcid-coverage";
import { unitLabels } from "@/lib/edit/person-filter";

export const dynamic = "force-dynamic";

export async function GET(request: Request) {
  const session = await getEffectiveEditSession();
  if (!session) return new NextResponse("Unauthorized", { status: 401 });
  if (!(await canViewDashboard(session, "orcid-coverage")))
    return new NextResponse("Not found", { status: 404 });

  const scope = await loadOrcidCoverageScope(session);
  const asked = parseScopedOrcidCoverageParams(new URL(request.url).searchParams, scope);
  const generatedAt = new Date();
  // `params`: the person types settled, as the page shows them.
  const [{ byDept, impact, params }, labels] = await Promise.all([
    // Site-wide: the loader's own default, the call it always was.
    loadOrcidCoverage(db.read, asked, ...(scope.all ? [] : [scope])),
    // Labels only prettify the criteria block + filename; a facet-load failure
    // falls back to raw unit values (as the page captions do), not a 500.
    asked.units.length > 0
      ? loadDataQualityFacets(db.read).then(unitLabels).catch(() => undefined)
      : undefined,
  ]);
  console.log(
    JSON.stringify({
      event: "export_orcid_coverage",
      cwid: session.cwid,
      ...params,
      rows: byDept.length,
    }),
  );
  const csv = orcidCoverageExportCsv(
    byDept,
    [
      ...orcidCoverageCriteria(params, generatedAt, labels, impact),
      ...(scope.all ? [] : [["Scope", "Only the units you administer"] as [string, string]]),
    ],
    // Also when a unit brought Cornell Ithaca rows in: they are tagged, their
    // eRA / NIH cells blank, and a shared department name stays two rows.
    params.campus === "all" || byDept.some((r) => r.campus === "ithaca"),
    impact !== undefined,
  );
  return new NextResponse(csv, {
    status: 200,
    headers: {
      "Content-Type": "text/csv; charset=utf-8",
      "Content-Disposition": `attachment; filename="${orcidCoverageFilename(params, generatedAt, labels)}"`,
      "Cache-Control": "no-store",
    },
  });
}
