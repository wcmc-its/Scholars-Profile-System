/**
 * `GET /api/edit/orcid-queue/not-in-scholars` — the ORCID queue's Not in
 * Scholars list (`/edit/orcid-queue`, mode "Not in Scholars"): every
 * `person_orcid_candidate` pair, an ORCID record name-matched to one former
 * trainee or former scholar with no Scholars profile, each with the decision
 * made on it, if any. The writes are `…/not-in-scholars/decide` (step 7).
 *
 * Gates, in order: `ORCID_LIBRARIAN_QUEUE` and `ORCID_NOT_IN_SCHOLARS_VIEW` (404
 * when either is off), a session (401), then a superuser (403). A unit
 * administrator opens the queue but not this list: these people belong to no
 * unit, and an alumnus's iD is never public. A View-as session may read.
 */
import { NextResponse } from "next/server";

import { getEffectiveEditSession } from "@/lib/auth/effective-identity";
import { db } from "@/lib/db";
import { logEditDenial } from "@/lib/edit/authz";
import { isOrcidNotInScholarsViewEnabled } from "@/lib/edit/orcid-not-in-scholars";
import { loadOrcidNotInScholars } from "@/lib/edit/orcid-not-in-scholars.server";
import { isOrcidLibrarianQueueEnabled, isOrcidQueueTabVisible } from "@/lib/edit/orcid-queue";

export const dynamic = "force-dynamic";

const PATH = "/api/edit/orcid-queue/not-in-scholars";

export async function GET(): Promise<NextResponse> {
  if (!isOrcidLibrarianQueueEnabled() || !isOrcidNotInScholarsViewEnabled())
    return new NextResponse(null, { status: 404 });
  const session = await getEffectiveEditSession();
  if (!session) return new NextResponse(null, { status: 401 });
  // No unit grant is passed: only a superuser passes the queue's predicate.
  if (!isOrcidQueueTabVisible(session)) {
    logEditDenial({
      actorCwid: session.cwid,
      targetCwid: "orcid-queue",
      path: PATH,
      reason: "not_in_scope_get",
    });
    return new NextResponse(null, { status: 403 });
  }
  const list = await loadOrcidNotInScholars(db.read);
  return NextResponse.json(list, { headers: { "cache-control": "private, no-store" } });
}
