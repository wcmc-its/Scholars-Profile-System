/**
 * `GET /api/edit/orcid-queue/lookup/person?cwid=` — the look-up's person card
 * (`ORCID_LOOKUP_SEARCH`): ORCID searched by the scholar's name, and a first
 * look at the best records. With `&orcid=` (bare, dashed or an orcid.org
 * link): that one iD checked against the scholar. Read-only: nothing is
 * written here. Both answers carry `canDecide`: whether this viewer may confirm
 * an iD for the scholar, mark it "Not this person" or send it to the queue, which the card
 * sends to the queue's own `decide` route. It is that route's rule: no View-as session, and
 * `queueWriteAccess` over the same scope. Both also carry `onFile`: the scholar
 * has an iD on file, so the card offers no Confirm.
 *
 * Gates, in order, as `../route.ts`: `ORCID_LIBRARIAN_QUEUE`, `ORCID_IDS_TABS`,
 * `ORCID_LOOKUP` and `ORCID_LOOKUP_SEARCH` (404 when any is off), a session
 * (401), who may open the queue at all (403, logged), then the parameters
 * (400). The scholar must be in the queue's population and inside the viewer's
 * scope: anyone else answers 404 `not_found`, exactly as a CWID nobody holds,
 * and ORCID is not called. A View-as session may read.
 */
import { NextResponse, type NextRequest } from "next/server";

import { getEffectiveEditSession } from "@/lib/auth/effective-identity";
import { db } from "@/lib/db";
import { logEditDenial } from "@/lib/edit/authz";
import { loadManageableUnits } from "@/lib/edit/manageable-units";
import {
  isOrcidLookupEnabled,
  isOrcidLookupSearchEnabled,
  ORCID_LOOKUP_MAX,
  parseLookupQuery,
} from "@/lib/edit/orcid-lookup";
import { loadOrcidPersonCard, loadOrcidPersonCheck } from "@/lib/edit/orcid-lookup-search.server";
import {
  adminsPeopleUnit,
  isOrcidIdsTabsEnabled,
  isOrcidLibrarianQueueEnabled,
  isOrcidQueueTabVisible,
} from "@/lib/edit/orcid-queue";
import { orcidQueueScope, queueWriteAccess } from "@/lib/edit/orcid-queue.server";
import { viewAsWriteState } from "@/lib/edit/request";

export const dynamic = "force-dynamic";

const PATH = "/api/edit/orcid-queue/lookup/person";
const CWID = /^[A-Za-z0-9]{2,32}$/;

export async function GET(request: NextRequest): Promise<NextResponse> {
  if (
    !isOrcidLibrarianQueueEnabled() ||
    !isOrcidIdsTabsEnabled() ||
    !isOrcidLookupEnabled() ||
    !isOrcidLookupSearchEnabled()
  )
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
  const params = request.nextUrl.searchParams;
  const cwid = (params.get("cwid") ?? "").trim();
  if (!CWID.test(cwid)) return NextResponse.json({ error: "invalid_cwid" }, { status: 400 });
  const raw = params.get("orcid");
  const parsed = raw === null ? null : parseLookupQuery(raw.slice(0, ORCID_LOOKUP_MAX));
  if (parsed && parsed.kind !== "orcid")
    return NextResponse.json({ error: "invalid_orcid" }, { status: 400 });
  const scope = orcidQueueScope(session, session.cwid);
  const result = parsed
    ? await loadOrcidPersonCheck(db.read, scope, cwid, parsed.orcid)
    : await loadOrcidPersonCard(db.read, scope, cwid);
  const headers = { "cache-control": "private, no-store" };
  if (!result) return NextResponse.json({ error: "not_found" }, { status: 404, headers });
  // Not under View as, the effective session is the real one, so this is the
  // scope `decide` checks.
  const canDecide =
    !(await viewAsWriteState()).viewingAs && (await queueWriteAccess(db.read, scope, cwid)).ok;
  return NextResponse.json({ ...result, canDecide }, { headers });
}
