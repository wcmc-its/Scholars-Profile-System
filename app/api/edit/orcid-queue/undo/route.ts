/**
 * `POST /api/edit/orcid-queue/undo` — a librarian or unit administrator undoes their own recent
 * decisions on the ORCID queue (`/edit/orcid-queue`): the toast's Undo after a
 * Confirm, Not this person or None of these, or after a bulk confirm.
 *
 * Body `{ items: [{ cwid, confirmed?, dismissed?, queued? }] }`, at most
 * `ORCID_BULK_MAX` items. Each item is one scholar: `confirmed` the iD this
 * librarian confirmed (cleared from `scholar.orcid`), `dismissed` the iDs they
 * marked Not this person (their dismissal rows deleted), `queued` the iDs they
 * sent to the queue from the look-up (what that write added is removed, and
 * nothing a weekly run or another source wrote). Only the actor's own
 * writes, within `ORCID_UNDO_WINDOW_MS` (`undoLibrarianDecision`). Each item is
 * its own transaction with an `orcid_librarian_undo` audit row, so one refused
 * item (409 `state_changed` / `undo_expired`) does not block the rest.
 *
 * Gates as `decide`: the queue flag (404), the shared preamble, View as (403),
 * then the scope: a superuser, or an org-unit administrator whose units cover
 * EVERY scholar in `items` (403 `not_in_scope` for the whole request otherwise).
 */
import { type NextRequest, NextResponse } from "next/server";

import { db } from "@/lib/db";
import { logEditDenial } from "@/lib/edit/authz";
import { normalizeOrcid } from "@/lib/edit/orcid";
import { isOrcidLibrarianQueueEnabled, ORCID_BULK_MAX } from "@/lib/edit/orcid-queue";
import {
  OrcidQueueRefused,
  orcidQueueScope,
  queueWriteAccess,
  scopedCwids,
  undoLibrarianDecision,
} from "@/lib/edit/orcid-queue.server";
import { editError, editOk, logEditFailure, readEditRequest } from "@/lib/edit/request";
import { reflectOverviewEdit } from "@/lib/edit/revalidation";

export const dynamic = "force-dynamic";

const PATH = "/api/edit/orcid-queue/undo";
const MAX_DISMISSED = 20;

type Item = { cwid: string; confirmed: string | null; dismissed: string[]; queued: string[] };

/** A list of iDs, each in the stored form; null when it is not one. */
function parseIds(raw: unknown): string[] | null {
  const d = raw === undefined ? [] : raw;
  if (!Array.isArray(d) || d.length > MAX_DISMISSED) return null;
  const ids = d.map((o) => (typeof o === "string" ? normalizeOrcid(o) : null));
  return ids.some((o) => o === null) ? null : (ids as string[]);
}

function parseItems(raw: unknown): Item[] | null {
  if (!Array.isArray(raw) || raw.length === 0 || raw.length > ORCID_BULK_MAX) return null;
  const out: Item[] = [];
  for (const r of raw) {
    if (!r || typeof r !== "object") return null;
    const { cwid, confirmed, dismissed, queued } = r as Record<string, unknown>;
    if (typeof cwid !== "string" || cwid.length === 0 || cwid.length > 32) return null;
    const c =
      confirmed === undefined || confirmed === null ? null : normalizeOrcid(String(confirmed));
    if (confirmed !== undefined && confirmed !== null && !c) return null;
    const ids = parseIds(dismissed);
    const added = parseIds(queued);
    if (!ids || !added) return null;
    if (!c && ids.length === 0 && added.length === 0) return null;
    out.push({ cwid, confirmed: c, dismissed: ids, queued: added });
  }
  return out;
}

export async function POST(request: NextRequest): Promise<NextResponse> {
  if (!isOrcidLibrarianQueueEnabled()) return new NextResponse(null, { status: 404 });

  const req = await readEditRequest(request);
  if (!req.ok) return req.response;
  const { session, realCwid, impersonatedCwid, body, requestId } = req.ctx;

  if (impersonatedCwid !== null) return editError(403, "impersonation_refused");
  const items = parseItems(body.items);
  // The REAL cwid: View as was refused above. One batch check for the list.
  const scope = orcidQueueScope(session, realCwid);
  const reach = items
    ? await scopedCwids(
        db.read,
        scope,
        items.map((i) => i.cwid),
      )
    : null;
  if (!scope.all && (!items || !reach || items.some((i) => !reach.has(i.cwid)))) {
    logEditDenial({
      actorCwid: realCwid,
      targetCwid: "orcid-queue",
      path: PATH,
      reason: "not_in_scope",
    });
    return editError(403, "not_in_scope");
  }
  if (!items) return editError(400, "invalid_body", "items");

  const ts = new Date();
  const meta = { actor: realCwid, impersonatedCwid, requestId, ts };
  const results: Array<{ cwid: string; ok: boolean; code?: string }> = [];
  for (const item of items) {
    try {
      // Per item, the write-path check again: it names the unit for the audit row.
      const access = await queueWriteAccess(db.read, scope, item.cwid);
      if (!access.ok) {
        results.push({ cwid: item.cwid, ok: false, code: "not_in_scope" });
        continue;
      }
      const itemMeta = access.via ? { ...meta, via: access.via } : meta;
      await db.write.$transaction((tx) => undoLibrarianDecision(tx, item, itemMeta));
      results.push({ cwid: item.cwid, ok: true });
    } catch (err) {
      if (err instanceof OrcidQueueRefused) {
        results.push({ cwid: item.cwid, ok: false, code: err.code });
        continue;
      }
      logEditFailure(PATH, err);
      results.push({ cwid: item.cwid, ok: false, code: "write_failed" });
    }
  }

  // The iD feeds the profile's JSON-LD sameAs: reflect a cleared scholar.orcid.
  for (const item of items) {
    if (!item.confirmed || !results.find((r) => r.cwid === item.cwid)?.ok) continue;
    try {
      const s = await db.read.scholar.findUnique({
        where: { cwid: item.cwid },
        select: { slug: true },
      });
      if (s) await reflectOverviewEdit(s.slug);
    } catch (err) {
      logEditFailure(`${PATH}#reflect`, err);
    }
  }

  return editOk({ results });
}
