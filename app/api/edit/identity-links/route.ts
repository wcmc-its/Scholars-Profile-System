/**
 * `POST /api/edit/identity-links`: report 22's "Not the same person" and its
 * Undo. Body `{ cwid, netid, decision: "dismiss" | "restore", note? }`.
 * Superusers only, like the report, and never through "View as".
 *
 * A dismissal hides the pair on report 22 while its evidence is no stronger
 * than it was (`hiddenPairs`). It touches nothing else: not the weekly
 * `scholar_identity_link` rows, not sign-in, not the Enterprise Directory. A
 * "known" pair is refused: the directory records it, so that is where it is fixed.
 */
import type { NextRequest, NextResponse } from "next/server";

import { db } from "@/lib/db";
import { appendAuditRow } from "@/lib/edit/audit";
import { logEditDenial } from "@/lib/edit/authz";
import { IDENTITY_LINK_NOTE_MAX } from "@/lib/edit/identity-links-report";
import { editError, editOk, logEditFailure, readEditRequest } from "@/lib/edit/request";

export const dynamic = "force-dynamic";

const PATH = "/api/edit/identity-links";
const ID = /^[a-z0-9]{2,32}$/i;

export async function POST(request: NextRequest): Promise<NextResponse> {
  const req = await readEditRequest(request);
  if (!req.ok) return req.response;
  const { session, realCwid, impersonatedCwid, body, requestId } = req.ctx;

  if (impersonatedCwid !== null) return editError(403, "impersonation_refused");
  const { cwid, netid, decision } = body;
  if (!session.isSuperuser) {
    logEditDenial({
      actorCwid: realCwid,
      targetCwid: typeof cwid === "string" ? cwid.slice(0, 32) : "",
      path: PATH,
      reason: "not_superuser",
    });
    return editError(403, "not_superuser");
  }
  if (typeof cwid !== "string" || !ID.test(cwid)) return editError(400, "invalid_body", "cwid");
  if (typeof netid !== "string" || !ID.test(netid)) return editError(400, "invalid_body", "netid");
  if (decision !== "dismiss" && decision !== "restore")
    return editError(400, "invalid_body", "decision");
  if (body.note != null && typeof body.note !== "string")
    return editError(400, "invalid_body", "note");
  const note = body.note?.trim() || null;
  if (note && note.length > IDENTITY_LINK_NOTE_MAX) return editError(400, "too_long", "note");

  const key = { cwid_netid: { cwid, netid } };
  const ts = new Date();
  try {
    const refused = await db.write.$transaction(async (tx) => {
      const was = await tx.identityLinkDismissal.findUnique({ where: key });
      const before = was && { netid: was.netid, band: was.band, note: was.note };
      let after: typeof before = null;
      if (decision === "dismiss") {
        const link = await tx.scholarIdentityLink.findUnique({
          where: key,
          select: { band: true },
        });
        if (!link) return editError(404, "not_found");
        if (link.band === "known") return editError(409, "known_pair");
        after = { netid, band: link.band, note };
        const data = { band: link.band, note, dismissedBy: realCwid, dismissedAt: ts };
        await tx.identityLinkDismissal.upsert({
          where: key,
          create: { cwid, netid, ...data },
          update: data,
        });
      } else {
        if (!was) return editError(404, "not_found");
        await tx.identityLinkDismissal.delete({ where: key });
      }
      await appendAuditRow(tx, {
        actorCwid: realCwid,
        impersonatedCwid,
        targetEntityType: "scholar",
        targetEntityId: cwid,
        action: decision === "dismiss" ? "identity_link_dismiss" : "identity_link_restore",
        fieldsChanged: null,
        beforeValues: before,
        afterValues: after,
        ts,
        requestId,
      });
      return null;
    });
    if (refused) return refused;
  } catch (err) {
    logEditFailure(PATH, err);
    return editError(500, "write_failed");
  }
  return editOk({ dismissed: decision === "dismiss" });
}
