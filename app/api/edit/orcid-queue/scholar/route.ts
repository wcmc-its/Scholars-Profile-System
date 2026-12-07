/**
 * `GET /api/edit/orcid-queue/scholar?cwid=` — one scholar's card on the ORCID
 * queue (`/edit/orcid-queue`, v3): every candidate iD with the ETL's evidence,
 * the iD on file and where it came from, and the scholar's publication count.
 * The page lists every scholar as a summary and fetches the selected one here.
 *
 * Gates, in order, as the page: `ORCID_LIBRARIAN_QUEUE` (404 when off), a
 * session (401), then the scope (403): a superuser reads anyone, an org-unit
 * administrator only a scholar their units cover (`queueWriteAccess`, the same
 * check the writes make), anyone else nobody. A View-as session may read: the
 * page is read-only then, and the decide route refuses its writes. 404 when the
 * scholar has nothing in the queue (decided since the list loaded, or the ETL
 * dropped the pair). The cwid is not shape-checked: Cornell NetIDs come later.
 *
 * With `ORCID_COMPARE_VIEW` on, a card the compare view takes (`isCompareCard`)
 * also carries `facts`: the scholar's own profile data (first appointment year,
 * degrees, earlier institutions, publishing years) for the compare card, and
 * `onFileRow`: the stored evidence for the iD on file, when it has been scored.
 */
import { NextResponse, type NextRequest } from "next/server";

import { getEffectiveEditSession } from "@/lib/auth/effective-identity";
import { db } from "@/lib/db";
import { logEditDenial } from "@/lib/edit/authz";
import {
  isOrcidCompareViewEnabled,
  isOrcidIdentityDrawerEnabled,
  isOrcidLibrarianQueueEnabled,
} from "@/lib/edit/orcid-queue";
import {
  loadOrcidQueueCard,
  orcidQueueScope,
  queueWriteAccess,
} from "@/lib/edit/orcid-queue.server";

export const dynamic = "force-dynamic";

const PATH = "/api/edit/orcid-queue/scholar";

export async function GET(request: NextRequest): Promise<NextResponse> {
  if (!isOrcidLibrarianQueueEnabled()) return new NextResponse(null, { status: 404 });
  const session = await getEffectiveEditSession();
  if (!session) return new NextResponse(null, { status: 401 });
  const cwid = request.nextUrl.searchParams.get("cwid") ?? "";
  const scope = orcidQueueScope(session, session.cwid);
  // Out of scope answers 403 whether or not the scholar exists or is queued.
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

  // `ORCID_COMPARE_VIEW`: the compare card's facts ride along, after the same
  // scope check; `ORCID_IDENTITY_DRAWER` adds the identity drawer's.
  const card = isOrcidCompareViewEnabled()
    ? await loadOrcidQueueCard(db.read, cwid, scope, {
        compare: true,
        identity: isOrcidIdentityDrawerEnabled(),
      })
    : await loadOrcidQueueCard(db.read, cwid, scope);
  if (!card) return new NextResponse(null, { status: 404 });
  return NextResponse.json(card, { headers: { "cache-control": "private, no-store" } });
}
