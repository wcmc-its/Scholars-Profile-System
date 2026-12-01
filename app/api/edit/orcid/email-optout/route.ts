/**
 * POST /api/edit/orcid/email-optout — the signed-in person stops (or, with
 * `{ optOut: false }`, resumes) ORCID invitation emails for themselves. The
 * weekly job (`etl/orcid-campaign`) skips anyone with a row. Self only: a
 * "View as" overlay cannot change someone else's choice.
 */
import { type NextRequest, type NextResponse } from "next/server";

import { db } from "@/lib/db";
import { editError, editOk, readEditRequest } from "@/lib/edit/request";

export async function POST(request: NextRequest): Promise<NextResponse> {
  const r = await readEditRequest(request);
  if (!r.ok) return r.response;
  const { realCwid, impersonatedCwid, body } = r.ctx;
  if (impersonatedCwid !== null) return editError(403, "not_self");

  if (body.optOut === false) {
    await db.write.orcidCampaignOptout.deleteMany({ where: { cwid: realCwid } });
  } else {
    await db.write.orcidCampaignOptout.upsert({ where: { cwid: realCwid }, create: { cwid: realCwid }, update: {} });
  }
  return editOk({ optedOut: body.optOut !== false });
}
