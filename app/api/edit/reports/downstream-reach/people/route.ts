/**
 * GET /api/edit/reports/downstream-reach/people?q= — the Person type-ahead on
 * report 27's filter panel (spec E4). Up to 8 active scholars by exact CWID
 * or a name containing `q`: report 26's lookup (`lookupScholars`), so both
 * reports find the same people, whoever the viewer is.
 *
 * The same gate as the download route (`../route.ts`), in the same order:
 * `DOWNSTREAM_REACH_REPORT` off → 404, before the session or any query is
 * read · no session → 401 · not someone who can open the report
 * (`canViewDownstreamReachReport`) → 403. `no-store`.
 */
import { NextResponse } from "next/server";

import { getEffectiveEditSession } from "@/lib/auth/effective-identity";
import { canViewDownstreamReachReport, isDownstreamReachReportEnabled } from "@/lib/edit/downstream-reach-report";
import { lookupScholars } from "@/lib/edit/translational-portfolio-report";

export const dynamic = "force-dynamic";

export async function GET(request: Request) {
  if (!isDownstreamReachReportEnabled()) return new NextResponse("Not found", { status: 404 });
  const session = await getEffectiveEditSession();
  if (!session) return new NextResponse("Unauthorized", { status: 401 });
  if (!(await canViewDownstreamReachReport(session))) return new NextResponse("Forbidden", { status: 403 });

  const q = (new URL(request.url).searchParams.get("q") ?? "").trim().slice(0, 100);
  const matches = (await lookupScholars(q)).map((s) => ({
    cwid: s.cwid,
    name: s.name,
    title: s.title,
    department: s.department,
  }));
  return NextResponse.json({ matches }, { headers: { "cache-control": "no-store" } });
}
