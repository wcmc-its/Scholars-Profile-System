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
 * `ORCID_COMPARE_VIEW` with `ORCID_CONFIRMED_VIEW`: an item may instead be one
 * decision made on the On file tab, `{ cwid, rechecked: <iD> }` (Still correct)
 * or `{ cwid, removed: <iD> }` (Remove), and nothing else. `undoOnFileDecision`
 * puts back what the decision's own audit row kept, read here on the reader
 * (the writer role cannot read the audit table). Its refusals are item codes
 * too: `not_your_decision`, `undo_expired`, `state_changed`, `on_file_now`,
 * `held_by_other`, `undo_unavailable`, and `undo_not_ready` when the reader
 * does not have the row yet. With either flag off the two keys are not read.
 *
 * Gates as `decide`: the queue flag (404), the shared preamble, View as (403),
 * then the scope: a superuser, or an org-unit administrator whose units cover
 * EVERY scholar in `items` (403 `not_in_scope` for the whole request otherwise).
 */
import { type NextRequest, NextResponse } from "next/server";

import { db } from "@/lib/db";
import { logEditDenial } from "@/lib/edit/authz";
import { normalizeOrcid } from "@/lib/edit/orcid";
import { isOrcidConfirmedViewEnabled } from "@/lib/edit/orcid-confirmed";
import {
  loadOnFileDecisions,
  undoOnFileDecision,
  type OnFileDecisionKind,
} from "@/lib/edit/orcid-confirmed.server";
import { revokeStoredTokens } from "@/lib/edit/orcid-connect";
import {
  isOrcidCompareViewEnabled,
  isOrcidLibrarianQueueEnabled,
  ORCID_BULK_MAX,
} from "@/lib/edit/orcid-queue";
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

type Item = {
  cwid: string;
  confirmed: string | null;
  dismissed: string[];
  queued: string[];
  /** One On file decision; the three lists above are then empty. */
  onFile: { orcid: string; kind: OnFileDecisionKind } | null;
};

/** A list of iDs, each in the stored form; null when it is not one. */
function parseIds(raw: unknown): string[] | null {
  const d = raw === undefined ? [] : raw;
  if (!Array.isArray(d) || d.length > MAX_DISMISSED) return null;
  const ids = d.map((o) => (typeof o === "string" ? normalizeOrcid(o) : null));
  return ids.some((o) => o === null) ? null : (ids as string[]);
}

function parseItems(raw: unknown, onFileUndo: boolean): Item[] | null {
  if (!Array.isArray(raw) || raw.length === 0 || raw.length > ORCID_BULK_MAX) return null;
  const out: Item[] = [];
  for (const r of raw) {
    if (!r || typeof r !== "object") return null;
    const { cwid, confirmed, dismissed, queued, rechecked, removed } = r as Record<
      string,
      unknown
    >;
    if (typeof cwid !== "string" || cwid.length === 0 || cwid.length > 32) return null;
    if (onFileUndo && (rechecked !== undefined || removed !== undefined)) {
      // One decision, and none of the To review lists beside it.
      if ((rechecked !== undefined) === (removed !== undefined)) return null;
      if (confirmed !== undefined || dismissed !== undefined || queued !== undefined) return null;
      const id = rechecked ?? removed;
      const orcid = typeof id === "string" ? normalizeOrcid(id) : null;
      if (!orcid) return null;
      out.push({
        cwid,
        confirmed: null,
        dismissed: [],
        queued: [],
        onFile: { orcid, kind: removed !== undefined ? "remove" : "still_correct" },
      });
      continue;
    }
    const c =
      confirmed === undefined || confirmed === null ? null : normalizeOrcid(String(confirmed));
    if (confirmed !== undefined && confirmed !== null && !c) return null;
    const ids = parseIds(dismissed);
    const added = parseIds(queued);
    if (!ids || !added) return null;
    if (!c && ids.length === 0 && added.length === 0) return null;
    out.push({ cwid, confirmed: c, dismissed: ids, queued: added, onFile: null });
  }
  return out;
}

export async function POST(request: NextRequest): Promise<NextResponse> {
  if (!isOrcidLibrarianQueueEnabled()) return new NextResponse(null, { status: 404 });

  const req = await readEditRequest(request);
  if (!req.ok) return req.response;
  const { session, realCwid, impersonatedCwid, body, requestId } = req.ctx;

  if (impersonatedCwid !== null) return editError(403, "impersonation_refused");
  const items = parseItems(
    body.items,
    isOrcidConfirmedViewEnabled() && isOrcidCompareViewEnabled(),
  );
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
  const dropped: { accessTokenEnc: string; sandbox: boolean }[] = [];
  for (const item of items) {
    try {
      // Per item, the write-path check again: it names the unit for the audit row.
      const access = await queueWriteAccess(db.read, scope, item.cwid);
      if (!access.ok) {
        results.push({ cwid: item.cwid, ok: false, code: "not_in_scope" });
        continue;
      }
      const itemMeta = access.via ? { ...meta, via: access.via } : meta;
      const { onFile } = item;
      if (onFile) {
        const decisions = await loadOnFileDecisions(db.read, item.cwid, realCwid, onFile.kind);
        dropped.push(
          ...(await db.write.$transaction((tx) =>
            undoOnFileDecision(tx, { cwid: item.cwid, ...onFile }, decisions, itemMeta),
          )),
        );
      } else await db.write.$transaction((tx) => undoLibrarianDecision(tx, item, itemMeta));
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

  // The iD feeds the profile's JSON-LD sameAs: reflect a cleared scholar.orcid,
  // and one put back on file.
  for (const item of items) {
    if (
      !(item.confirmed || item.onFile?.kind === "remove") ||
      !results.find((r) => r.cwid === item.cwid)?.ok
    )
      continue;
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

  if (dropped.length > 0) {
    try {
      await revokeStoredTokens(dropped);
    } catch (err) {
      logEditFailure(`${PATH}#revoke`, err);
    }
  }

  return editOk({ results });
}
