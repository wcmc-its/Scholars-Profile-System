/**
 * `GET /api/edit/orcid-queue/lookup?q=` — the ORCID iDs page's look-up
 * (`/edit/orcid-queue`): one person by name or CWID, or one ORCID iD (bare,
 * dashed or an orcid.org link), across the page's tabs. Read-only, from stored
 * data: nothing is fetched from ORCID and there is no write route.
 *
 * Gates, in order: `ORCID_LIBRARIAN_QUEUE`, `ORCID_IDS_TABS` and `ORCID_LOOKUP`
 * (404 when any is off), a session (401), then who may open the queue at all
 * (403): a superuser, or an Owner / Curator of a department, division, center
 * or institution, exactly the page's own predicate. `q` must be an iD, or 2 to
 * 100 characters once the `LIKE` wildcards are dropped (400). The result is cut to the viewer's scope (`OrcidQueueScope`)
 * in the loader; people not in Scholars are read for an unscoped viewer only. At
 * most 25 people per group are returned. A View-as session may read.
 */
import { NextResponse, type NextRequest } from "next/server";

import { getEffectiveEditSession } from "@/lib/auth/effective-identity";
import { db } from "@/lib/db";
import { logEditDenial } from "@/lib/edit/authz";
import { loadManageableUnits } from "@/lib/edit/manageable-units";
import { isOrcidConfirmedViewEnabled } from "@/lib/edit/orcid-confirmed";
import { isLookupQuery, isOrcidLookupEnabled, ORCID_LOOKUP_MAX } from "@/lib/edit/orcid-lookup";
import { loadOrcidLookup } from "@/lib/edit/orcid-lookup.server";
import { isOrcidNotInScholarsViewEnabled } from "@/lib/edit/orcid-not-in-scholars";
import {
  adminsPeopleUnit,
  isOrcidCompareViewEnabled,
  isOrcidIdsTabsEnabled,
  isOrcidLibrarianQueueEnabled,
  isOrcidQueueTabVisible,
} from "@/lib/edit/orcid-queue";
import { orcidQueueScope } from "@/lib/edit/orcid-queue.server";

export const dynamic = "force-dynamic";

const PATH = "/api/edit/orcid-queue/lookup";

export async function GET(request: NextRequest): Promise<NextResponse> {
  if (!isOrcidLibrarianQueueEnabled() || !isOrcidIdsTabsEnabled() || !isOrcidLookupEnabled())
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
  const q = (request.nextUrl.searchParams.get("q") ?? "").trim();
  if (q.length > ORCID_LOOKUP_MAX || !isLookupQuery(q))
    return NextResponse.json({ error: "invalid_query" }, { status: 400 });
  const scope = orcidQueueScope(session, session.cwid);
  const result = await loadOrcidLookup(db.read, scope, q, {
    nis: scope.all && isOrcidNotInScholarsViewEnabled(),
    onFileTab: isOrcidConfirmedViewEnabled(),
    compare: isOrcidCompareViewEnabled(),
  });
  return NextResponse.json(result, { headers: { "cache-control": "private, no-store" } });
}
