/**
 * GET /edit/orcid-coverage/export/people — one CSV row per person the page's
 * department table counts (`OrcidCoverage.people`, `lib/edit/orcid-coverage-people.ts`
 * has the columns). The gate, scope and params are the sibling department export's
 * and the page's own: `parseScopedOrcidCoverageParams` drops any `unit` outside a
 * unit admin's units and `loadOrcidCoverage` binds the population to their scope, so
 * a crafted query string can never widen what they download. No session → 401 · not
 * allowed to view the dashboard → 404 · more people than `DATA_QUALITY_EXPORT_CAP` →
 * 413 plain text (the CSV is never truncated; the page shows the same sentence
 * instead of the button) · else a text/csv attachment. `force-dynamic`, no-store.
 */
import { NextResponse } from "next/server";

import { DATA_QUALITY_EXPORT_CAP } from "@/lib/api/data-quality";
import { getEffectiveEditSession } from "@/lib/auth/effective-identity";
import { canViewDashboard, loadOrcidCoverageScope } from "@/lib/edit/dashboard-access";
import { db } from "@/lib/db";
import { loadOrcidCoverage, parseScopedOrcidCoverageParams } from "@/lib/edit/orcid-coverage";
import {
  loadOrcidPeopleRows,
  orcidPeopleCapSentence,
  orcidPeopleCsv,
} from "@/lib/edit/orcid-coverage-people";

export const dynamic = "force-dynamic";

export async function GET(request: Request) {
  const session = await getEffectiveEditSession();
  if (!session) return new NextResponse("Unauthorized", { status: 401 });
  if (!(await canViewDashboard(session, "orcid-coverage")))
    return new NextResponse("Not found", { status: 404 });

  const scope = await loadOrcidCoverageScope(session);
  const asked = parseScopedOrcidCoverageParams(new URL(request.url).searchParams, scope);
  // `params`: the person types settled, as the page shows them.
  const { people, params } = await loadOrcidCoverage(
    db.read,
    asked,
    ...(scope.all ? [] : [scope]),
  );
  if (people.length > DATA_QUALITY_EXPORT_CAP) {
    return new NextResponse(orcidPeopleCapSentence(), {
      status: 413,
      headers: { "Content-Type": "text/plain; charset=utf-8", "Cache-Control": "no-store" },
    });
  }
  const rows = await loadOrcidPeopleRows(
    db.read,
    people.map((p) => p.cwid),
    params,
    scope,
  );
  console.log(
    JSON.stringify({
      event: "export_orcid_people",
      cwid: session.cwid,
      scope: scope.all ? "all" : "units",
      rows: rows.length,
      ts: new Date().toISOString(),
    }),
  );
  return new NextResponse(orcidPeopleCsv(rows, params.campus === "all"), {
    status: 200,
    headers: {
      "Content-Type": "text/csv; charset=utf-8",
      "Content-Disposition": `attachment; filename="orcid-people-${new Date().toISOString().slice(0, 10)}.csv"`,
      "Cache-Control": "no-store",
    },
  });
}
