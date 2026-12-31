/**
 * GET /api/edit/grant-matcha/people?opp=<id> — the best people for one grant.
 * GET …?opp=<id>&evidence=<cwid>,<cwid> — their related grants, trials and papers, for at most
 * `EVIDENCE_PEOPLE` of them. Apart from the list because each needs a whole profile.
 *
 * 🔴 AI opinions about named faculty: same access as `/edit/grant-matcha` (superuser, development
 * role or observer), plus a grant for the Funding Opportunities dashboard, whose counts open this
 * list. Checked here too, and never cached. Someone who only runs a unit is refused.
 */
import { NextResponse, type NextRequest } from "next/server";

import { isMatchaEnabled } from "@/lib/api/matcha";
import { getEffectiveEditSession } from "@/lib/auth/effective-identity";
import { registryAdmitsDashboard } from "@/lib/auth/functional-role-authz";
import { logEditDenial } from "@/lib/edit/authz";
import { isGrantMatchaEnabled } from "@/lib/edit/grant-recs";
import { editError } from "@/lib/edit/request";
import { EVIDENCE_PEOPLE, loadEvidence, loadGrantPeople } from "@/lib/grant-match/best-people";

export const dynamic = "force-dynamic";

const PATH = "/api/edit/grant-matcha/people";

export async function GET(request: NextRequest): Promise<NextResponse> {
  if (!isMatchaEnabled() || !isGrantMatchaEnabled()) return new NextResponse(null, { status: 404 });
  const session = await getEffectiveEditSession();
  if (!session) return editError(401, "unauthenticated");
  if (
    !(session.isSuperuser || session.isDeveloper || session.isObserver) &&
    !(await registryAdmitsDashboard(session.cwid, "funding"))
  ) {
    logEditDenial({
      actorCwid: session.cwid,
      targetCwid: "grant-matcha",
      path: PATH,
      reason: "not_developer_get",
    });
    return editError(403, "forbidden");
  }

  const params = new URL(request.url).searchParams;
  const opp = params.get("opp");
  if (!opp) return editError(400, "missing_opp", "opp");
  const cwids = params.get("evidence")?.split(",").filter(Boolean);
  if (cwids && cwids.length > EVIDENCE_PEOPLE) return editError(400, "too_many", "evidence");

  try {
    const body = cwids ? { evidence: await loadEvidence(opp, cwids) } : await loadGrantPeople(opp);
    return NextResponse.json(body, { headers: { "cache-control": "private, no-store" } });
  } catch (err) {
    console.error(
      JSON.stringify({
        event: "grant_people_failed",
        opportunityId: opp,
        error: err instanceof Error ? err.message : String(err),
      }),
    );
    return editError(500, "load_failed");
  }
}
