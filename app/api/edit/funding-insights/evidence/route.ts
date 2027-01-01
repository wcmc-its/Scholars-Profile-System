/**
 * GET /api/edit/funding-insights/evidence?opp=<id>&cwids=<cwid>,<cwid> — the related grants, trials
 * and papers of at most `EVIDENCE_PEOPLE` people matched to one grant, for the unit view.
 * `&for=email`: where we wrote a reason for the match, the work that reason came from.
 *
 * 🔴 AI opinions about named faculty: only people in the viewer's own units, and never cached.
 */
import { NextResponse, type NextRequest } from "next/server";

import { getEffectiveEditSession } from "@/lib/auth/effective-identity";
import { db } from "@/lib/db";
import { logEditDenial } from "@/lib/edit/authz";
import { editError } from "@/lib/edit/request";
import { loadFundingScope } from "@/lib/funding/unit-scope";
import { EVIDENCE_PEOPLE, loadEvidence } from "@/lib/grant-match/best-people";

export const dynamic = "force-dynamic";

const PATH = "/api/edit/funding-insights/evidence";

export async function GET(request: NextRequest): Promise<NextResponse> {
  const session = await getEffectiveEditSession();
  if (!session) return editError(401, "unauthenticated");

  const params = new URL(request.url).searchParams;
  const opp = params.get("opp");
  const cwids = params.get("cwids")?.split(",").filter(Boolean) ?? [];
  if (!opp) return editError(400, "missing_opp", "opp");
  if (cwids.length === 0 || cwids.length > EVIDENCE_PEOPLE) return editError(400, "invalid_cwids", "cwids");

  try {
    const mine = new Set((await loadFundingScope(session.cwid, db.read)).flatMap((u) => u.cwids));
    if (!cwids.every((c) => mine.has(c))) {
      logEditDenial({ actorCwid: session.cwid, targetCwid: "funding-insights", path: PATH, reason: "not_unit_member" });
      return editError(403, "forbidden");
    }
    return NextResponse.json(
      { evidence: await loadEvidence(opp, cwids, params.get("for") === "email") },
      { headers: { "cache-control": "private, no-store" } },
    );
  } catch (err) {
    console.error(
      JSON.stringify({
        event: "funding_evidence_failed",
        opportunityId: opp,
        error: err instanceof Error ? err.message : String(err),
      }),
    );
    return editError(500, "load_failed");
  }
}
