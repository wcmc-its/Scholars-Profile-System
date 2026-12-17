/**
 * `POST /api/edit/orcid-queue/not-in-scholars/bulk-confirm` — confirm many
 * Strong matches on the Former and alumni list at once. Body
 * `{ pairs: [{ cwid, orcid }], undo? }`, at most `ORCID_BULK_MAX` pairs, one per
 * person. The browser picks them (`bulkReadyNotInScholars`); the server does not
 * trust that: each pair must pass `assertPersonBulkConfirmable`, then
 * `decidePersonOrcid`, the same write as a single Confirm, in its own
 * transaction. A refused pair comes back with its code and stays on the list.
 * `undo: true` takes back the actor's own confirms within `ORCID_UNDO_WINDOW_MS`.
 *
 * Gates: the list's three flags (404), the shared preamble, View as (403),
 * `isSuperuser` (403). SUPERUSER-ONLY, unlike `decide`: a unit administrator
 * confirms one at a time, and a Cornell console partner never reaches it.
 */
import { type NextRequest, NextResponse } from "next/server";

import { db } from "@/lib/db";
import { logEditDenial } from "@/lib/edit/authz";
import { normalizeOrcid } from "@/lib/edit/orcid";
import {
  isOrcidNotInScholarsDecideEnabled,
  isOrcidNotInScholarsViewEnabled,
} from "@/lib/edit/orcid-not-in-scholars";
import { isOrcidLibrarianQueueEnabled, ORCID_BULK_MAX } from "@/lib/edit/orcid-queue";
import { OrcidQueueRefused } from "@/lib/edit/orcid-queue.server";
import { assertPersonBulkConfirmable, decidePersonOrcid } from "@/lib/edit/person-orcid.server";
import { editError, editOk, logEditFailure, readEditRequest } from "@/lib/edit/request";

export const dynamic = "force-dynamic";

const PATH = "/api/edit/orcid-queue/not-in-scholars/bulk-confirm";

export async function POST(request: NextRequest): Promise<NextResponse> {
  if (
    !isOrcidLibrarianQueueEnabled() ||
    !isOrcidNotInScholarsViewEnabled() ||
    !isOrcidNotInScholarsDecideEnabled()
  )
    return new NextResponse(null, { status: 404 });

  const req = await readEditRequest(request);
  if (!req.ok) return req.response;
  const { session, realCwid, impersonatedCwid, body, requestId } = req.ctx;
  if (impersonatedCwid !== null) return editError(403, "impersonation_refused");
  if (!session.isSuperuser) {
    logEditDenial({
      actorCwid: realCwid,
      targetCwid: "orcid-queue",
      path: PATH,
      reason: "not_superuser",
    });
    return editError(403, "not_superuser");
  }

  const raw = body.pairs;
  if (!Array.isArray(raw) || raw.length === 0 || raw.length > ORCID_BULK_MAX)
    return editError(400, "invalid_body", "pairs");
  if (body.undo !== undefined && typeof body.undo !== "boolean")
    return editError(400, "invalid_body", "undo");
  const pairs: { cwid: string; orcid: string }[] = [];
  const seen = new Set<string>();
  for (const p of raw as { cwid?: unknown; orcid?: unknown }[]) {
    const cwid = p?.cwid;
    if (typeof cwid !== "string" || cwid.length === 0 || cwid.length > 32)
      return editError(400, "invalid_cwid", "pairs");
    const orcid = typeof p.orcid === "string" ? normalizeOrcid(p.orcid) : null;
    if (!orcid) return editError(400, "invalid_orcid", "pairs");
    const k = cwid.trim().toLowerCase();
    if (seen.has(k)) return editError(400, "invalid_body", "pairs");
    seen.add(k);
    pairs.push({ cwid, orcid });
  }

  const undo = body.undo === true;
  const meta = { actor: realCwid, impersonatedCwid, requestId, ts: new Date(), bulk: true };
  const results: { cwid: string; orcid: string; ok: boolean; code?: string }[] = [];
  for (const pair of pairs) {
    try {
      await db.write.$transaction(async (tx) => {
        if (!undo) await assertPersonBulkConfirmable(tx, pair);
        await decidePersonOrcid(tx, pair, undo ? "undo_confirm" : "confirm", meta);
      });
      results.push({ ...pair, ok: true });
    } catch (err) {
      if (!(err instanceof OrcidQueueRefused)) logEditFailure(PATH, err);
      const code = err instanceof OrcidQueueRefused ? err.code : "write_failed";
      results.push({ ...pair, ok: false, code });
    }
  }
  return editOk({ results });
}
