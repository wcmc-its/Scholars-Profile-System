/**
 * `GET /api/edit/orcid-queue/confirmed/scholar?cwid=` — one scholar's card in
 * the ORCID queue's Confirmed view: the iD on file, who confirmed it and how,
 * the evidence then and now, the reasons to recheck, and the queue's own
 * evidence for the pair.
 *
 * Gates, in order, as the queue's card route: `ORCID_LIBRARIAN_QUEUE` and
 * `ORCID_CONFIRMED_VIEW` (404 when either is off), a session (401), then the
 * scope (403): a superuser reads anyone, an org-unit administrator only a
 * scholar their units cover (`queueWriteAccess`, the check the writes make),
 * anyone else nobody. A View-as session may read. 404 when the scholar has no
 * iD on file any more.
 */
import { NextResponse, type NextRequest } from "next/server";

import { getEffectiveEditSession } from "@/lib/auth/effective-identity";
import { db } from "@/lib/db";
import { logEditDenial } from "@/lib/edit/authz";
import { isOrcidConfirmedViewEnabled } from "@/lib/edit/orcid-confirmed";
import { resolveDirectoryPeople } from "@/lib/edit/directory-names";
import { loadOrcidConfirmedCard } from "@/lib/edit/orcid-confirmed.server";
import { isOrcidCompareViewEnabled, isOrcidLibrarianQueueEnabled } from "@/lib/edit/orcid-queue";
import { orcidQueueScope, queueWriteAccess } from "@/lib/edit/orcid-queue.server";

export const dynamic = "force-dynamic";

const PATH = "/api/edit/orcid-queue/confirmed/scholar";

export async function GET(request: NextRequest): Promise<NextResponse> {
  if (!isOrcidLibrarianQueueEnabled() || !isOrcidConfirmedViewEnabled())
    return new NextResponse(null, { status: 404 });
  const session = await getEffectiveEditSession();
  if (!session) return new NextResponse(null, { status: 401 });
  const cwid = request.nextUrl.searchParams.get("cwid") ?? "";
  const scope = orcidQueueScope(session, session.cwid);
  // Out of scope answers 403 whether or not the scholar exists or has an iD.
  if (
    // An observer's or content editor's "View as" never reads a card.
    session.sensitiveDashboardsBlocked === true ||
    (!scope.all &&
      (cwid.length === 0 || cwid.length > 32 || !(await queueWriteAccess(db.read, scope, cwid)).ok))
  ) {
    logEditDenial({
      actorCwid: session.cwid,
      targetCwid: cwid.slice(0, 32) || "orcid-queue",
      path: PATH,
      reason: "not_in_scope_get",
    });
    return new NextResponse(null, { status: 403 });
  }
  if (cwid.length === 0 || cwid.length > 32) return new NextResponse(null, { status: 400 });

  const card = await loadOrcidConfirmedCard(db.read, cwid, scope, {
    compare: isOrcidCompareViewEnabled(),
    directory: resolveDirectoryPeople,
  });
  if (!card) return new NextResponse(null, { status: 404 });
  return NextResponse.json(card, { headers: { "cache-control": "private, no-store" } });
}
