/**
 * `POST /api/edit/orcid-queue/recheck` — one decision on an iD already on file,
 * from the ORCID queue's Confirmed view (`/edit/orcid-queue`, mode "Confirmed";
 * docs/orcid-librarian-queue-spec.md).
 *
 * Body `{ cwid, orcid, action: "still_correct" | "remove" }`. `orcid` is the iD
 * the reviewer was looking at: a different iD on file by now is a 409
 * `state_changed`, never a write to whatever replaced it.
 *  - still_correct: stamps `scholar.orcid_rechecked_at` / `_by`. The iD is not
 *    changed. Audit action `orcid_librarian_recheck`.
 *  - remove ("Not this person"): the scholar editor's own Remove
 *    (`writeScholarOrcid`, shared with `POST /api/edit/orcid`): the iD and its
 *    confirmation come off file, and the pair gets an `orcid_dismissal` with
 *    reason `removed`. Audit action `orcid_set` (`removed`, `recheck_remove`).
 * Both are refused (409 `confirmed_by_person`) for an iD the person confirmed
 * themselves: method `self`, `proxy` or `authenticated`. Only a staff
 * confirmation (`librarian`, `unit_admin`), the ETL's (`email_verified`) or an
 * unconfirmed Identity value (NULL) can be rechecked or removed here. The check
 * is made inside the transaction, on the writer.
 *
 * `ORCID_COMPARE_VIEW`: both can be undone (`POST /api/edit/orcid-queue/undo`),
 * so each audit row also records what its Undo puts back. Off, the rows are as
 * they were.
 *
 * Gates, in order, as `decide`: `ORCID_LIBRARIAN_QUEUE` and `ORCID_CONFIRMED_VIEW`
 * (404 when either is off), the shared preamble (session, live superuser
 * re-check, same-origin), View as (403), then the scope: a superuser, or an
 * org-unit administrator whose units cover the scholar (403 `not_in_scope`).
 */
import { type NextRequest, NextResponse } from "next/server";

import { db } from "@/lib/db";
import { logEditDenial } from "@/lib/edit/authz";
import { normalizeOrcid } from "@/lib/edit/orcid";
import { isOrcidConfirmedViewEnabled } from "@/lib/edit/orcid-confirmed";
import { markStillCorrect, removeOnFile } from "@/lib/edit/orcid-confirmed.server";
import { revokeStoredTokens } from "@/lib/edit/orcid-connect";
import { isOrcidCompareViewEnabled, isOrcidLibrarianQueueEnabled } from "@/lib/edit/orcid-queue";
import {
  OrcidQueueRefused,
  orcidQueueScope,
  queueWriteAccess,
} from "@/lib/edit/orcid-queue.server";
import { editError, editOk, logEditFailure, readEditRequest } from "@/lib/edit/request";
import { reflectOverviewEdit } from "@/lib/edit/revalidation";

export const dynamic = "force-dynamic";

const PATH = "/api/edit/orcid-queue/recheck";

export async function POST(request: NextRequest): Promise<NextResponse> {
  if (!isOrcidLibrarianQueueEnabled() || !isOrcidConfirmedViewEnabled())
    return new NextResponse(null, { status: 404 });

  const req = await readEditRequest(request);
  if (!req.ok) return req.response;
  const { session, realCwid, impersonatedCwid, body, requestId } = req.ctx;

  if (impersonatedCwid !== null) return editError(403, "impersonation_refused");
  const { cwid, action } = body;
  const validCwid = typeof cwid === "string" && cwid.length > 0 && cwid.length <= 32;
  // The REAL cwid: View as was refused above, and a unit grant is the person's own.
  const scope = orcidQueueScope(session, realCwid);
  const access = validCwid ? await queueWriteAccess(db.read, scope, cwid) : { ok: scope.all };
  if (!access.ok) {
    logEditDenial({
      actorCwid: realCwid,
      targetCwid: validCwid ? cwid : "orcid-queue",
      path: PATH,
      reason: "not_in_scope",
    });
    return editError(403, "not_in_scope");
  }
  if (!validCwid) return editError(400, "invalid_cwid", "cwid");
  const orcid = typeof body.orcid === "string" ? normalizeOrcid(body.orcid) : null;
  if (!orcid) return editError(400, "invalid_orcid", "orcid");
  if (action !== "still_correct" && action !== "remove")
    return editError(400, "invalid_body", "action");

  const meta = {
    actor: realCwid,
    impersonatedCwid,
    requestId,
    ts: new Date(),
    undoable: isOrcidCompareViewEnabled(),
    ...("via" in access && access.via ? { via: access.via } : {}),
  };
  let dropped: { accessTokenEnc: string; sandbox: boolean }[] = [];
  try {
    await db.write.$transaction(async (tx) => {
      if (action === "remove") dropped = (await removeOnFile(tx, { cwid, orcid }, meta)).dropped;
      else await markStillCorrect(tx, { cwid, orcid }, meta);
    });
  } catch (err) {
    if (err instanceof OrcidQueueRefused) return editError(err.status, err.code);
    logEditFailure(PATH, err);
    return editError(500, "write_failed");
  }

  if (action === "remove") {
    // As the editor's Remove: revoke any dropped sign-in token, and take the iD
    // off the public profile (JSON-LD sameAs).
    try {
      if (dropped.length > 0) await revokeStoredTokens(dropped);
      const s = await db.read.scholar.findUnique({ where: { cwid }, select: { slug: true } });
      if (s) await reflectOverviewEdit(s.slug);
    } catch (err) {
      logEditFailure(`${PATH}#reflect`, err);
    }
  }

  return editOk({ action });
}
