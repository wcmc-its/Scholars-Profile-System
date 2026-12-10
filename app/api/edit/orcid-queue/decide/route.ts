/**
 * `POST /api/edit/orcid-queue/decide` — one librarian decision on the ORCID
 * queue (`/edit/orcid-queue`, docs/orcid-librarian-queue-spec.md).
 *
 * Body `{ cwid, orcid, decision: "confirm" | "dismiss" | "queue" | "queue_confirm", replace?,
 * dismissOthers?, noneOfThese?, retireOthers?, shared?, alongside? }`.
 *  - confirm: the pair must be in `orcid_candidate_evidence`. Same write as
 *    `POST /api/edit/orcid` (`scholar.orcid`, `orcid_confirmed_at`, the pair's
 *    dismissal deleted) plus `orcid_confirm_method = "librarian"` (a
 *    superuser) or `"unit_admin"` (an org-unit administrator) and
 *    `orcid_confirmed_by` = the real person. An iD already on file is a 409;
 *    a DIFFERENT iD on file (Conflicts tab) is a 409 unless `replace: true`,
 *    which also dismisses the replaced iD.
 *  - dismiss: an `orcid_dismissal` row ("Not this person"). On an iD the ETL
 *    email-confirmed it is the Undo: `scholar.orcid` and its confirmation are
 *    cleared too. Any other iD on file is a 409 (that is Remove on /edit).
 *  - confirm on a dismissed pair is a 409 `dismissed`: a librarian never
 *    overrides the scholar's own Remove or an earlier Not this person.
 *  - `dismissOthers` (v2): the scholar's OTHER candidate iDs to mark Not this
 *    person in the same transaction ("Also mark the others Not this person" on
 *    a confirm; v3 "None of these" is a dismiss with the rest here and
 *    `noneOfThese: true`, which the audit rows record). Each must be one of the
 *    scholar's candidates in the evidence table (404 `other_not_in_queue`
 *    rolls the whole decision back) and gets its own dismissal and audit row.
 *    v3 B2 `retireOthers: true` (confirm only): the others are the scholar's
 *    own duplicate ORCID records, recorded as duplicate_retired.
 *  - v3 B2 `shared: { cwid, belongs }` (dismiss only, no dismissOthers): an iD
 *    that is also a candidate for scholar `cwid`. belongs = confirm it for them
 *    and rule it out here; otherwise Not this person for both
 *    (`decideSharedId`).
 * One transaction with its audit row (`orcid_librarian_confirm` /
 * `orcid_librarian_dismiss`); the profile is re-reflected after commit.
 *  - queue (`ORCID_LOOKUP_SEARCH` and the flags it rides on, else 404): "Send
 *    to the queue" on the look-up's person card. `{ cwid, orcid, decision:
 *    "queue", alongside? }` and nothing else. The route reads the ORCID record
 *    itself and computes the first look (`loadFirstLookEvidence`); no evidence
 *    is taken from the body. `alongside`: other iDs on the card, read the same
 *    way and counted as rivals only if they share enough papers. Then
 *    `queueFromLookup` in one transaction: a `librarian_lookup` candidate row,
 *    the first-look evidence row, the pair's first-seen row, and an
 *    `orcid_librarian_queue_add` audit row. Refusals, nothing written: 409
 *    `already_on_file`, `dismissed`, `already_candidate`, `name_differs`,
 *    `no_orcid_record`; 500 `orcid_unavailable` when ORCID does not answer
 *    (never 503: CloudFront would replace the body). A repeat answers
 *    `already: true` and writes nothing. `scholar.orcid` is not touched.
 *  - queue_confirm (the same flags, body and reads as `queue`): "Confirm" on
 *    the person card. `confirmFromLookup` in one transaction: the `queue` write
 *    when the pair is not yet an open candidate, then the `confirm` write
 *    (`confirmPair`, never a Replace), so the rows and audit rows are those of
 *    a send followed by a To review confirm. Every refusal of either applies
 *    and nothing is written: also 409 `on_file_differs` (the person has another
 *    iD on file: that is decided on the compare card), `held_by_other`,
 *    `on_linked_record`. Answers `queued`: whether this call added the pair to
 *    the queue, which its Undo then removes too.
 *  - flag (`ORCID_UNIT_ADMIN_FLAG`, else 404): "Flag for the library". `{ cwid,
 *    orcid, decision: "flag", note? }` and nothing else; `note` at most
 *    `ORCID_FLAG_NOTE_MAX` characters (400 `invalid_body` otherwise). The scope
 *    check is on `cwid`, the in-unit person, and the write is theirs alone
 *    (`flagForLibrary`): the person outside the units is never named in the
 *    body and nothing is written for them. Refused: 409 `dismissed`.
 *
 * Gates, in order: `ORCID_LIBRARIAN_QUEUE` (404 when off), the shared preamble
 * (session, live superuser re-check, same-origin), View as (403: an
 * impersonated decision would never be the actor's own), then the scope: a
 * superuser, or an org-unit administrator whose units cover the scholar (403
 * `not_in_scope` otherwise, which is also what a viewer with no unit grant
 * gets). With `shared`, the OTHER scholar must be in scope too (403
 * `other_not_in_scope`): both decisions write to that person's record.
 * The cwid is not shape-checked: Cornell NetIDs come later.
 */
import { type NextRequest, NextResponse } from "next/server";

import { db } from "@/lib/db";
import { logEditDenial } from "@/lib/edit/authz";
import { normalizeOrcid } from "@/lib/edit/orcid";
import {
  isOrcidLookupEnabled,
  isOrcidLookupSearchEnabled,
  ORCID_SEARCH_LIST_CAP,
} from "@/lib/edit/orcid-lookup";
import { loadFirstLookEvidence } from "@/lib/edit/orcid-lookup-search.server";
import {
  isOrcidIdsTabsEnabled,
  isOrcidLibrarianQueueEnabled,
  isOrcidUnitAdminFlagEnabled,
  ORCID_DISMISS_OTHERS_MAX,
  ORCID_FLAG_NOTE_MAX,
} from "@/lib/edit/orcid-queue";
import {
  confirmFromLookup,
  confirmPair,
  decideSharedId,
  dismissOthers,
  dismissPair,
  flagForLibrary,
  OrcidQueueRefused,
  orcidQueueScope,
  queueFromLookup,
  queueWriteAccess,
} from "@/lib/edit/orcid-queue.server";
import { editError, editOk, logEditFailure, readEditRequest } from "@/lib/edit/request";
import { reflectOverviewEdit } from "@/lib/edit/revalidation";

export const dynamic = "force-dynamic";

const PATH = "/api/edit/orcid-queue/decide";
/** A scholar's candidate iDs are a handful; more is a malformed body. */
const MAX_OTHERS = ORCID_DISMISS_OTHERS_MAX;

/** The iD feeds the profile's JSON-LD sameAs: reflect a change to scholar.orcid. */
async function reflect(cwids: string[]): Promise<void> {
  for (const c of cwids) {
    try {
      const s = await db.read.scholar.findUnique({ where: { cwid: c }, select: { slug: true } });
      if (s) await reflectOverviewEdit(s.slug);
    } catch (err) {
      logEditFailure(`${PATH}#reflect`, err);
    }
  }
}

export async function POST(request: NextRequest): Promise<NextResponse> {
  if (!isOrcidLibrarianQueueEnabled()) return new NextResponse(null, { status: 404 });

  // A Cornell console partner writes here on its own unit grants (proxy PARTNER_CONSOLE_WRITES).
  const req = await readEditRequest(request, { allowPartner: true });
  if (!req.ok) return req.response;
  const { session, realCwid, impersonatedCwid, body, requestId } = req.ctx;

  const { cwid, decision, replace } = body;
  // The card's two writes exist only where the look-up's person card does.
  const fromCard = decision === "queue" || decision === "queue_confirm";
  if (
    fromCard &&
    !(isOrcidIdsTabsEnabled() && isOrcidLookupEnabled() && isOrcidLookupSearchEnabled())
  )
    return new NextResponse(null, { status: 404 });
  if (decision === "flag" && !isOrcidUnitAdminFlagEnabled())
    return new NextResponse(null, { status: 404 });
  if (impersonatedCwid !== null) return editError(403, "impersonation_refused");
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
  if (decision === "flag") {
    const extra = Object.keys(body).filter(
      (k) => !["cwid", "orcid", "decision", "note"].includes(k),
    );
    const raw = body.note ?? null;
    if (raw !== null && typeof raw !== "string") return editError(400, "invalid_body", "note");
    const note = raw?.replace(/\s+/g, " ").trim() || null;
    if (extra.length > 0) return editError(400, "invalid_body", "decision");
    if (note && note.length > ORCID_FLAG_NOTE_MAX) return editError(400, "invalid_body", "note");
    try {
      await db.write.$transaction((tx) =>
        flagForLibrary(
          tx,
          { cwid, orcid, note },
          {
            actor: realCwid,
            impersonatedCwid,
            requestId,
            ts: new Date(),
            ...("via" in access && access.via ? { via: access.via } : {}),
          },
        ),
      );
      return editOk({ decision });
    } catch (err) {
      if (err instanceof OrcidQueueRefused) return editError(err.status, err.code);
      logEditFailure(PATH, err);
      return editError(500, "write_failed");
    }
  }
  if (fromCard) {
    if (
      replace !== undefined ||
      body.dismissOthers !== undefined ||
      body.noneOfThese !== undefined ||
      body.retireOthers !== undefined ||
      body.shared !== undefined
    )
      return editError(400, "invalid_body", "decision");
    const raw = body.alongside ?? [];
    if (!Array.isArray(raw) || raw.length > ORCID_SEARCH_LIST_CAP)
      return editError(400, "invalid_body", "alongside");
    const alongside = raw.map((o) => (typeof o === "string" ? normalizeOrcid(o) : null));
    if (alongside.some((o) => o === null)) return editError(400, "invalid_orcid", "alongside");
    // The record is read here, and the first look computed here.
    let read: Awaited<ReturnType<typeof loadFirstLookEvidence>>;
    try {
      read = await loadFirstLookEvidence(db.read, scope, cwid, orcid, alongside as string[]);
    } catch (err) {
      logEditFailure(`${PATH}#first-look`, err);
      return editError(500, "write_failed");
    }
    if (!read) return editError(404, "scholar_not_found");
    if (read.status === "failed") return editError(500, "orcid_unavailable");
    if (read.status !== "read")
      return editError(409, read.status === "name_differs" ? "name_differs" : "no_orcid_record");
    const { look } = read;
    const cardMeta = {
      actor: realCwid,
      impersonatedCwid,
      requestId,
      ts: new Date(),
      ...("via" in access && access.via ? { via: access.via } : {}),
    };
    try {
      const done = await db.write.$transaction(
        (tx): Promise<{ already: boolean; band: string } | { queued: boolean }> =>
          decision === "queue"
            ? queueFromLookup(tx, { cwid, orcid }, look, cardMeta)
            : confirmFromLookup(tx, { cwid, orcid }, look, cardMeta),
      );
      if (decision === "queue_confirm") await reflect([cwid]);
      return editOk({ decision, ...done });
    } catch (err) {
      if (err instanceof OrcidQueueRefused) return editError(err.status, err.code);
      logEditFailure(PATH, err);
      return editError(500, "write_failed");
    }
  }
  if (decision !== "confirm" && decision !== "dismiss")
    return editError(400, "invalid_body", "decision");
  const noneOfThese = body.noneOfThese === true;
  if (noneOfThese && decision !== "dismiss") return editError(400, "invalid_body", "noneOfThese");
  let others: string[] = [];
  if (body.dismissOthers !== undefined) {
    const raw = body.dismissOthers;
    if (!Array.isArray(raw) || raw.length > MAX_OTHERS || (decision === "dismiss" && !noneOfThese))
      return editError(400, "invalid_body", "dismissOthers");
    const ids = raw.map((o) => (typeof o === "string" ? normalizeOrcid(o) : null));
    if (ids.some((o) => o === null)) return editError(400, "invalid_orcid", "dismissOthers");
    others = [...new Set(ids as string[])].filter((o) => o !== orcid);
  }
  const retire = body.retireOthers === true;
  if (retire && (decision !== "confirm" || others.length === 0))
    return editError(400, "invalid_body", "retireOthers");
  let shared: { cwid: string; belongs: boolean } | null = null;
  if (body.shared !== undefined) {
    const s = body.shared as { cwid?: unknown; belongs?: unknown } | null;
    if (
      decision !== "dismiss" ||
      noneOfThese ||
      others.length > 0 ||
      !s ||
      typeof s.cwid !== "string" ||
      s.cwid.length === 0 ||
      s.cwid.length > 32 ||
      typeof s.belongs !== "boolean"
    )
      return editError(400, "invalid_body", "shared");
    shared = { cwid: s.cwid, belongs: s.belongs };
  }
  // "Belongs to X" confirms the iD for X and "Not either" rules it out for X:
  // either way a write to X's record, so X must be inside the scope as well.
  const otherAccess = shared ? await queueWriteAccess(db.read, scope, shared.cwid) : null;
  if (shared && !otherAccess?.ok) {
    logEditDenial({
      actorCwid: realCwid,
      targetCwid: shared.cwid,
      path: PATH,
      reason: "other_not_in_scope",
    });
    return editError(403, "other_not_in_scope");
  }

  const ts = new Date();
  const meta = {
    actor: realCwid,
    impersonatedCwid,
    requestId,
    ts,
    noneOfThese,
    retire,
    ...("via" in access && access.via ? { via: access.via } : {}),
    ...(otherAccess?.ok && otherAccess.via ? { viaOther: otherAccess.via } : {}),
  };
  let undid = false;
  let dismissed: string[] = [];
  try {
    await db.write.$transaction(async (tx) => {
      if (decision === "confirm")
        await confirmPair(tx, { cwid, orcid, replace: replace === true }, meta);
      else if (shared) undid = (await decideSharedId(tx, { cwid, orcid }, shared, meta)).undid;
      else undid = (await dismissPair(tx, { cwid, orcid }, meta)).undid;
      if (others.length > 0) dismissed = await dismissOthers(tx, cwid, orcid, others, meta);
    });
  } catch (err) {
    if (err instanceof OrcidQueueRefused) return editError(err.status, err.code);
    logEditFailure(PATH, err);
    return editError(500, "write_failed");
  }

  await reflect([
    ...(decision === "confirm" || undid ? [cwid] : []),
    ...(shared?.belongs ? [shared.cwid] : []),
  ]);

  return editOk({
    decision,
    undid,
    ...(dismissed.length > 0 ? { dismissed } : {}),
  });
}
