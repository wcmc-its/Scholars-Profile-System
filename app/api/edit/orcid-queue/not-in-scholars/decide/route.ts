/**
 * `POST /api/edit/orcid-queue/not-in-scholars/decide` — ORCID iDs step 7: one
 * librarian or unit administrator decision on the Not in Scholars list. Body `{ cwid, orcid, decision }`,
 * decision `confirm` | `dismiss` (Not them) | `undo_confirm` | `undo_dismiss`
 * (the toast's Undo, the actor's own decision within `ORCID_UNDO_WINDOW_MS`).
 * The write is `decidePersonOrcid`. Refusals, nothing written: 404
 * `not_in_queue`; 409 `dismissed`, `already_on_file`, `on_file_differs`,
 * `competing` (another of the person's iDs is still open), `held_by_other`,
 * `on_linked_record`, `undo_expired`.
 *
 * Gates, in order: `ORCID_LIBRARIAN_QUEUE`, `ORCID_NOT_IN_SCHOLARS_VIEW` and
 * `ORCID_NOT_IN_SCHOLARS_DECIDE` (404 when any is off), the shared preamble
 * (session, live superuser re-check, same-origin), View as (403), then a
 * superuser, or with `ORCID_NOT_IN_SCHOLARS_UNIT` a unit administrator whose
 * units reach the person (`notInScholarsScopedCwids`; 403 `not_in_scope`
 * otherwise). A unit administrator's confirm is method `unit_admin`, and the
 * audit row names the unit: the granted one, or the mentor's. A pair sent from
 * Publication Manager (kind `reciter_person`, `ORCID_RPM_PROPOSAL`) is for
 * superusers only: anyone else gets 403 `not_in_scope`, and with the flag off it
 * is 404 `not_in_queue` for everyone.
 */
import { type NextRequest, NextResponse } from "next/server";

import { db } from "@/lib/db";
import { logEditDenial } from "@/lib/edit/authz";
import { normalizeOrcid } from "@/lib/edit/orcid";
import {
  isOrcidNotInScholarsDecideEnabled,
  isOrcidNotInScholarsUnitEnabled,
  isOrcidNotInScholarsViewEnabled,
  isOrcidRpmProposalEnabled,
  RECITER_PERSON_KIND,
} from "@/lib/edit/orcid-not-in-scholars";
import { notInScholarsScopedCwids } from "@/lib/edit/orcid-not-in-scholars-scope.server";
import { isOrcidLibrarianQueueEnabled } from "@/lib/edit/orcid-queue";
import { OrcidQueueRefused } from "@/lib/edit/orcid-queue.server";
import { decidePersonOrcid, type PersonOrcidDecision } from "@/lib/edit/person-orcid.server";
import {
  type EditableUnit,
  resolveEditableUnitViaUnitAdmin,
  type UnitScholarLookup,
} from "@/lib/edit/unit-scholar-authz";
import { editError, editOk, logEditFailure, readEditRequest } from "@/lib/edit/request";

export const dynamic = "force-dynamic";

const PATH = "/api/edit/orcid-queue/not-in-scholars/decide";
const DECISIONS: readonly string[] = ["confirm", "dismiss", "undo_confirm", "undo_dismiss"];

export async function POST(request: NextRequest): Promise<NextResponse> {
  if (
    !isOrcidLibrarianQueueEnabled() ||
    !isOrcidNotInScholarsViewEnabled() ||
    !isOrcidNotInScholarsDecideEnabled()
  )
    return new NextResponse(null, { status: 404 });

  // A Cornell console partner writes here on its own unit grants (proxy PARTNER_CONSOLE_WRITES).
  const req = await readEditRequest(request, { allowPartner: true });
  if (!req.ok) return req.response;
  const { session, realCwid, impersonatedCwid, body, requestId } = req.ctx;
  if (impersonatedCwid !== null) return editError(403, "impersonation_refused");
  const { cwid, decision } = body;
  if (typeof cwid !== "string" || cwid.length === 0 || cwid.length > 32)
    return editError(400, "invalid_cwid", "cwid");
  let via: EditableUnit | undefined;
  if (!session.isSuperuser) {
    const reach = isOrcidNotInScholarsUnitEnabled()
      ? (await notInScholarsScopedCwids(db.read, realCwid, [cwid])).get(cwid.trim().toLowerCase())
      : undefined;
    via = !reach
      ? undefined
      : "via" in reach
        ? reach.via
        : ((await resolveEditableUnitViaUnitAdmin(
            realCwid,
            reach.mentor,
            db.read as unknown as UnitScholarLookup,
          )) ?? undefined);
    if (!via) {
      logEditDenial({
        actorCwid: realCwid,
        targetCwid: "orcid-queue",
        path: PATH,
        reason: "not_in_scope",
      });
      return editError(403, "not_in_scope");
    }
  }
  const orcid = typeof body.orcid === "string" ? normalizeOrcid(body.orcid) : null;
  if (!orcid) return editError(400, "invalid_orcid", "orcid");
  if (typeof decision !== "string" || !DECISIONS.includes(decision))
    return editError(400, "invalid_body", "decision");

  try {
    const outOfScope = await db.write.$transaction(async (tx) => {
      // Sent from Publication Manager: superusers only, and only with the flag on.
      const listed = await tx.personOrcidCandidate.findUnique({
        where: { cwid_orcid: { cwid, orcid } },
        select: { personKind: true },
      });
      if (listed?.personKind === RECITER_PERSON_KIND) {
        if (!isOrcidRpmProposalEnabled()) throw new OrcidQueueRefused(404, "not_in_queue");
        if (!session.isSuperuser) return true;
      }
      await decidePersonOrcid(tx, { cwid, orcid }, decision as PersonOrcidDecision, {
        actor: realCwid,
        impersonatedCwid,
        requestId,
        ts: new Date(),
        via,
      });
      return false;
    });
    if (outOfScope) {
      logEditDenial({
        actorCwid: realCwid,
        targetCwid: "orcid-queue",
        path: PATH,
        reason: "not_in_scope",
      });
      return editError(403, "not_in_scope");
    }
  } catch (err) {
    if (err instanceof OrcidQueueRefused) return editError(err.status, err.code);
    logEditFailure(PATH, err);
    return editError(500, "write_failed");
  }
  return editOk({ decision });
}
