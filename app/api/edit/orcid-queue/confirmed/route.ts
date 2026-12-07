/**
 * `GET /api/edit/orcid-queue/confirmed?view=recheck|all` — the ORCID queue's
 * Confirmed list (`/edit/orcid-queue`, mode "Confirmed"): the iDs already on
 * file, each with how it was confirmed, its evidence now and the reasons to
 * recheck it. `view=recheck` (the default) returns only the rows worth
 * rechecking; `view=all` every iD on file in the viewer's scope, which the page
 * asks for only when the reviewer does. The counts cover every row either way.
 *
 * Gates, in order: `ORCID_LIBRARIAN_QUEUE` and `ORCID_CONFIRMED_VIEW` (404 when
 * either is off), a session (401), then who may open the queue at all (403):
 * a superuser, or an Owner / Curator of a department, division, center or
 * institution, exactly the page's own predicate. The list is then cut to the
 * viewer's scope (`OrcidQueueScope`). A View-as session may read; the recheck
 * route refuses its writes.
 */
import { NextResponse, type NextRequest } from "next/server";

import { getEffectiveEditSession } from "@/lib/auth/effective-identity";
import { db } from "@/lib/db";
import { logEditDenial } from "@/lib/edit/authz";
import { resolveDirectoryPeople } from "@/lib/edit/directory-names";
import { loadManageableUnits } from "@/lib/edit/manageable-units";
import { isOrcidConfirmedViewEnabled } from "@/lib/edit/orcid-confirmed";
import { loadOrcidConfirmed } from "@/lib/edit/orcid-confirmed.server";
import {
  adminsPeopleUnit,
  isOrcidCompareViewEnabled,
  isOrcidLibrarianQueueEnabled,
  isOrcidQueueTabVisible,
} from "@/lib/edit/orcid-queue";
import { orcidQueueScope } from "@/lib/edit/orcid-queue.server";

export const dynamic = "force-dynamic";

const PATH = "/api/edit/orcid-queue/confirmed";

export async function GET(request: NextRequest): Promise<NextResponse> {
  if (!isOrcidLibrarianQueueEnabled() || !isOrcidConfirmedViewEnabled())
    return new NextResponse(null, { status: 404 });
  const session = await getEffectiveEditSession();
  if (!session) return new NextResponse(null, { status: 401 });
  const units = session.isSuperuser ? null : await loadManageableUnits(session.cwid, db.read);
  if (!isOrcidQueueTabVisible(session, units !== null && adminsPeopleUnit(units))) {
    logEditDenial({
      actorCwid: session.cwid,
      targetCwid: "orcid-queue",
      path: PATH,
      reason: "not_in_scope_get",
    });
    return new NextResponse(null, { status: 403 });
  }
  const view = request.nextUrl.searchParams.get("view") === "all" ? "all" : "recheck";
  const list = await loadOrcidConfirmed(db.read, orcidQueueScope(session, session.cwid), view, {
    compare: isOrcidCompareViewEnabled(),
    directory: resolveDirectoryPeople,
  });
  return NextResponse.json(list, { headers: { "cache-control": "private, no-store" } });
}
