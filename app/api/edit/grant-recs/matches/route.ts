/**
 * GET /api/edit/grant-recs/matches?cwid=<cwid> — the grants the AI marked this person a strong
 * fit for, for "Grants for me" (`SELF_EDIT_GRANT_RECS`).
 *
 * 🔴 AI opinions about a named person: only that person, or a real superuser (also under "View
 * as"), and never cached. Anyone else gets the same 404 for every target. Superusers also see the
 * panel while the flag is off.
 */
import { NextResponse, type NextRequest } from "next/server";

import { isSuperuser } from "@/lib/auth/superuser";
import { logEditDenial } from "@/lib/edit/authz";
import { isGrantRecsEnabled } from "@/lib/edit/grant-recs";
import { editError, resolveEditIdentity } from "@/lib/edit/request";
import { loadMyGrants } from "@/lib/grant-match/my-grants";

export const dynamic = "force-dynamic";

const PATH = "/api/edit/grant-recs/matches";
const CWID_RE = /^[a-zA-Z0-9_-]{1,32}$/;

export async function GET(request: NextRequest): Promise<NextResponse> {
  const id = await resolveEditIdentity();
  if (!id) return editError(401, "unauthenticated");
  const cwid = new URL(request.url).searchParams.get("cwid") ?? "";
  if (!CWID_RE.test(cwid)) return editError(400, "invalid_cwid", "cwid");

  const self = id.impersonatedCwid === null && id.realCwid === cwid;
  if (!(self && isGrantRecsEnabled()) && !(await isSuperuser(id.realCwid))) {
    if (!self) logEditDenial({ actorCwid: id.realCwid, targetCwid: cwid, path: PATH, reason: "not_self" });
    return editError(404, "not_found");
  }

  try {
    return NextResponse.json(await loadMyGrants(cwid), { headers: { "cache-control": "private, no-store" } });
  } catch (err) {
    console.error(
      JSON.stringify({ event: "my_grants_failed", cwid, error: err instanceof Error ? err.message : String(err) }),
    );
    return editError(500, "load_failed");
  }
}
