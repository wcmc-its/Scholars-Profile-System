/**
 * POST /api/edit/orcid — set a scholar's ORCID iD from the Identifiers & Profiles
 * tab: confirm the inferred suggestion, or enter one.
 *
 * Body: `{ cwid: string, orcid: string | null, confirmedSuggestion?: boolean,
 * dismiss?: string[] }`. `dismiss` names competing iDs the person rejected
 * alongside this write (the card's "Keep the iD on file" / "Remove both"):
 * each gets an `orcid_dismissal` row so the suggestion does not come back on
 * the next load. It may not include the iD being set.
 *
 * SPS is the durable record; one `db.write` transaction, nothing outside SPS.
 * `etl:orcid-push` (nightly, before `etl:identity`) copies the result into WCM
 * Identity, which ReCiter and Publication Manager read. ReciterDB `admin_orcid`
 * is NOT written; an iD there is only a candidate (`rpm_admin`) to SPS.
 *  - Set / confirm (`orcid` non-null): `scholar.orcid` = the iD,
 *    `orcid_confirmed_at` = now, `orcid_confirm_method` = `self` when the REAL
 *    actor is the scholar and `proxy` otherwise (a View-as superuser is a
 *    proxy), `orcid_confirmed_by` = the real actor, and any `orcid_dismissal`
 *    for exactly this (cwid, iD) is deleted — the person re-confirming an iD
 *    they once removed.
 *  - Remove (`orcid: null`): `scholar.orcid`, `orcid_confirmed_at`,
 *    `orcid_confirm_method` and `orcid_confirmed_by` are nulled and the iD that
 *    was on file gets an `orcid_dismissal` row. The dismissal is what makes
 *    `etl:orcid-push` clear it from Identity, `etl:identity` not re-offer it as a
 *    candidate, and the `orcid_candidate` readers (`withoutDismissed`) drop any
 *    mirror row for it.
 *  Either way an `orcid_authentication` row (#3115) for any other iD is deleted,
 *  and after commit its token is revoked at ORCID (best effort).
 *  Plus the B03 audit row, same transaction.
 *
 * Gated by `SELF_EDIT_ORCID_SUGGESTION` (404 when off) — one kill switch for the
 * tab, this write, and the suggestion.
 *
 * Authorization rides `authorizeOverviewWrite`, keyed on the target `cwid`:
 * self OR superuser OR comms_steward OR granted proxy (#779) OR org-unit
 * owner/curator (#728) — the same set that may edit the bio. The iD is
 * normalized and checksummed (`normalizeOrcid`); a typo is a 400, never a
 * wrong iD on file. An iD in `person_orcid` for another CWID (a person with no
 * scholar row, ORCID step 7) is a 409 `held_by_other`.
 */
import { type NextRequest, type NextResponse } from "next/server";

import { db } from "@/lib/db";
import { logEditDenial } from "@/lib/edit/authz";
import { isCwid } from "@/lib/cwid";
import { normalizeOrcid } from "@/lib/edit/orcid";
import { revokeStoredTokens } from "@/lib/edit/orcid-connect";
import { isOrcidSuggestionEnabled } from "@/lib/edit/orcid-suggestion-flag";
import { writeScholarOrcid } from "@/lib/edit/orcid-write.server";
import { authorizeOverviewWrite } from "@/lib/edit/overview-authz";
import { type ProxyLookup } from "@/lib/edit/proxy-authz";
import { editError, editOk, logEditFailure, readEditRequest } from "@/lib/edit/request";
import { reflectOverviewEdit } from "@/lib/edit/revalidation";
import { type UnitScholarLookup } from "@/lib/edit/unit-scholar-authz";

const PATH = "/api/edit/orcid";
/** The card sends at most one competing iD; the cap only bounds a hand-made body. */
const MAX_DISMISS = 5;
const HELD_BY_OTHER = new Error("held_by_other");

export async function POST(request: NextRequest): Promise<NextResponse> {
  if (!isOrcidSuggestionEnabled()) return editError(404, "not_found");
  const req = await readEditRequest(request);
  if (!req.ok) return req.response;
  const { session, realCwid, impersonatedCwid, body, requestId } = req.ctx;

  // --- body shape ---
  const { cwid, orcid: rawOrcid, confirmedSuggestion } = body;
  if (typeof cwid !== "string" || !isCwid(cwid)) return editError(400, "invalid_cwid", "cwid");
  if (rawOrcid !== null && typeof rawOrcid !== "string") {
    return editError(400, "invalid_orcid", "orcid");
  }
  const orcid = rawOrcid === null ? null : normalizeOrcid(rawOrcid);
  if (rawOrcid !== null && !orcid) return editError(400, "invalid_orcid", "orcid");
  const rawDismiss: unknown = body.dismiss ?? [];
  if (!Array.isArray(rawDismiss) || rawDismiss.length > MAX_DISMISS) {
    return editError(400, "invalid_orcid", "dismiss");
  }
  const dismiss: string[] = [];
  for (const d of rawDismiss) {
    const n = typeof d === "string" ? normalizeOrcid(d) : null;
    // A typo, or dismissing the very iD being set, is a 400 — never a guess.
    if (!n || n === orcid) return editError(400, "invalid_orcid", "dismiss");
    dismiss.push(n);
  }

  // --- target scholar (404) ---
  const scholar = await db.read.scholar.findUnique({
    where: { cwid },
    select: { cwid: true, slug: true },
  });
  if (!scholar) return editError(404, "scholar_not_found", "cwid");

  // --- authorization (403) ---
  const authz = await authorizeOverviewWrite({
    session,
    realCwid,
    impersonatedCwid,
    entityId: scholar.cwid,
    proxyDb: db.read as unknown as ProxyLookup,
    unitDb: db.read as unknown as UnitScholarLookup,
  });
  if (!authz.ok) {
    logEditDenial({
      actorCwid: session.cwid,
      targetCwid: scholar.cwid,
      path: PATH,
      reason: authz.reason,
    });
    return editError(403, authz.reason);
  }

  // --- scholar.orcid + dismissal + the B03 audit row, one transaction ---
  // The write itself is `writeScholarOrcid`, shared with the ORCID queue's
  // Confirmed view (Remove).
  let dropped: { accessTokenEnc: string; sandbox: boolean }[] = [];
  try {
    await db.write.$transaction(async (tx) => {
      // One iD, one holder: an iD confirmed for a person with no scholar row
      // (`person_orcid`, the ORCID page's Not in Scholars list) is theirs.
      if (orcid && (await tx.personOrcid.count({ where: { orcid, cwid: { not: scholar.cwid } } })) > 0)
        throw HELD_BY_OTHER;
      dropped = (
        await writeScholarOrcid(tx, {
          cwid: scholar.cwid,
          orcid,
          dismiss,
          actor: realCwid,
          impersonatedCwid,
          requestId,
          confirmedSuggestion: confirmedSuggestion === true,
          via: authz.viaUnitAdminUnit ?? null,
        })
      ).dropped;
    });
  } catch (err) {
    if (err === HELD_BY_OTHER) return editError(409, "held_by_other", "orcid");
    logEditFailure(PATH, err);
    return editError(500, "write_failed");
  }

  // --- post-commit: revoke dropped sign-in tokens; the public profile shows the iD ---
  if (dropped.length > 0) await revokeStoredTokens(dropped);
  await reflectOverviewEdit(scholar.slug);

  return editOk({ orcid });
}
