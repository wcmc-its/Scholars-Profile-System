/**
 * GET /api/edit/reports/downstream-reach/people?q= — the Person type-ahead on
 * report 27's filter panel (spec E4). Up to 8 active scholars by exact CWID
 * or a name containing `q`: report 26's lookup (`lookupScholars`) for a viewer
 * who sees every unit, so both reports find the same people. For a
 * unit-scoped viewer the same match is cut to their units
 * (`lookupScopedReachScholars`): no scholar outside them is read or returned,
 * as the Org unit and Primary affiliation lists are cut to them too.
 *
 * The same gate as the download route (`../route.ts`), in the same order:
 * `DOWNSTREAM_REACH_REPORT` off → 404, before the session or any query is
 * read · no session → 401 · `resolveReachParams` pins the viewer's units from
 * the session, and no unit to see → 403. `no-store`.
 */
import { NextResponse } from "next/server";

import { getEffectiveEditSession } from "@/lib/auth/effective-identity";
import {
  isDownstreamReachReportEnabled,
  lookupScopedReachScholars,
  parseReachParams,
  resolveReachParams,
} from "@/lib/edit/downstream-reach-report";
import { lookupScholars } from "@/lib/edit/translational-portfolio-report";

export const dynamic = "force-dynamic";

export async function GET(request: Request) {
  if (!isDownstreamReachReportEnabled()) return new NextResponse("Not found", { status: 404 });
  const session = await getEffectiveEditSession();
  if (!session) return new NextResponse("Unauthorized", { status: 401 });
  const params = await resolveReachParams(parseReachParams(new URLSearchParams()), session);
  if (params.scope !== null && params.scope.length === 0)
    return new NextResponse("Forbidden", { status: 403 });

  const q = (new URL(request.url).searchParams.get("q") ?? "").trim().slice(0, 100);
  const found = params.scope === null ? await lookupScholars(q) : await lookupScopedReachScholars(q, params);
  const matches = found.map((s) => ({
    cwid: s.cwid,
    name: s.name,
    title: s.title,
    department: s.department,
  }));
  return NextResponse.json({ matches }, { headers: { "cache-control": "no-store" } });
}
