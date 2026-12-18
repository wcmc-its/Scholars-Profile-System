/**
 * `GET /api/edit/orcid-queue/not-in-scholars` — the ORCID queue's Not in
 * Scholars list (`/edit/orcid-queue`, mode "Not in Scholars"): every
 * `person_orcid_candidate` pair, an ORCID record name-matched to one former
 * trainee or former scholar with no Scholars profile, each with the decision
 * made on it, if any. The writes are `…/not-in-scholars/decide` (step 7).
 *
 * Gates, in order: `ORCID_LIBRARIAN_QUEUE` and `ORCID_NOT_IN_SCHOLARS_VIEW` (404
 * when either is off), a session (401), then a superuser, or with
 * `ORCID_NOT_IN_SCHOLARS_UNIT` a unit administrator (403 otherwise). A unit
 * administrator gets only the people their units reach
 * (`notInScholarsScopedCwids`), open pairs only, no outside CWIDs
 * (`narrowNotInScholarsForUnit`). A View-as session may read.
 */
import { NextResponse } from "next/server";

import { getEffectiveEditSession } from "@/lib/auth/effective-identity";
import { db } from "@/lib/db";
import { logEditDenial } from "@/lib/edit/authz";
import { loadManageableUnits } from "@/lib/edit/manageable-units";
import {
  isOrcidNotInScholarsUnitEnabled,
  isOrcidNotInScholarsViewEnabled,
  narrowNotInScholarsForUnit,
} from "@/lib/edit/orcid-not-in-scholars";
import { notInScholarsScopedCwids } from "@/lib/edit/orcid-not-in-scholars-scope.server";
import { loadOrcidNotInScholars } from "@/lib/edit/orcid-not-in-scholars.server";
import {
  adminsPeopleUnit,
  isOrcidLibrarianQueueEnabled,
  isOrcidQueueTabVisible,
} from "@/lib/edit/orcid-queue";

export const dynamic = "force-dynamic";

const PATH = "/api/edit/orcid-queue/not-in-scholars";

export async function GET(): Promise<NextResponse> {
  if (!isOrcidLibrarianQueueEnabled() || !isOrcidNotInScholarsViewEnabled())
    return new NextResponse(null, { status: 404 });
  const session = await getEffectiveEditSession();
  if (!session) return new NextResponse(null, { status: 401 });
  const unitAdmin =
    !session.isSuperuser &&
    isOrcidNotInScholarsUnitEnabled() &&
    // WCM people with no profile: never a college admin's (their reach is Ithaca only).
    adminsPeopleUnit({ ...(await loadManageableUnits(session.cwid, db.read)), colleges: [] });
  if (!isOrcidQueueTabVisible(session, unitAdmin)) {
    logEditDenial({
      actorCwid: session.cwid,
      targetCwid: "orcid-queue",
      path: PATH,
      reason: "not_in_scope_get",
    });
    return new NextResponse(null, { status: 403 });
  }
  const list = await loadOrcidNotInScholars(db.read);
  const body = session.isSuperuser
    ? list
    : narrowNotInScholarsForUnit(
        list,
        new Set(
          (await notInScholarsScopedCwids(db.read, session.cwid, list.rows.map((r) => r.cwid))).keys(),
        ),
      );
  return NextResponse.json(body, { headers: { "cache-control": "private, no-store" } });
}
