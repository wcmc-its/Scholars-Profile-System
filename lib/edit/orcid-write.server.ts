/**
 * The one write of a scholar's ORCID iD from an editor: set / confirm an iD, or
 * Remove the one on file. `POST /api/edit/orcid` (the scholar's own editor) and
 * the ORCID queue's Confirmed view (`POST /api/edit/orcid-queue/recheck`, Remove)
 * both call it inside their own transaction, so the two cannot drift apart.
 * Server-only: it takes the transaction client and writes the audit row.
 *
 *  - Set (`orcid` non-null): `scholar.orcid` = the iD, `orcid_confirmed_at` = now,
 *    `orcid_confirm_method` = `self` when the actor is the scholar and `proxy`
 *    otherwise, `orcid_confirmed_by` = the actor, and any `orcid_dismissal` for
 *    exactly this (cwid, iD) is deleted.
 *  - Remove (`orcid: null`): the iD and its confirmation are nulled and the iD
 *    that was on file gets an `orcid_dismissal` row (reason `removed`), which is
 *    what makes `etl:orcid-push` clear it from Identity and keeps every
 *    candidate reader from offering it again.
 *  Either way the recheck stamp is cleared (it vouched for the iD that was on
 *  file), an `orcid_authentication` row for any other iD is deleted and returned
 *  (`dropped`: the caller revokes the tokens at ORCID after commit), each iD in
 *  `dismiss` gets a `not_this_person` dismissal, and one `orcid_set` audit row is
 *  appended.
 *
 *  - Restore (`restore`, with `orcid`): the Undo of a Remove made on the ORCID
 *    queue's On file tab (`undoOnFileDecision`). The same Set, with the method,
 *    confirmer, confirmed-at date and recheck stamp the iD had instead of a new
 *    confirmation, so the dismissal Remove wrote is deleted here too. The one
 *    audit row is `action` (`orcid_librarian_undo`).
 */
import { appendAuditRow } from "@/lib/edit/audit";
import type { Prisma } from "@/lib/generated/prisma/client";

/** `expectHeld` was given and is no longer the iD on file. */
export class OrcidWriteStale extends Error {
  constructor() {
    super("orcid_write_stale");
  }
}

export type OrcidWriteResult = {
  /** The iD on file before the write. */
  held: string | null;
  /** ORCID sign-in tokens this write dropped, to revoke after commit. */
  dropped: { accessTokenEnc: string; sandbox: boolean }[];
};

export async function writeScholarOrcid(
  tx: Prisma.TransactionClient,
  args: {
    cwid: string;
    /** The iD to put on file, or null to Remove the one there. */
    orcid: string | null;
    /** Competing iDs rejected alongside this write. Never the iD being set. */
    dismiss?: readonly string[];
    /** The REAL actor (never an impersonation target). */
    actor: string;
    impersonatedCwid: string | null;
    requestId: string | null;
    confirmedSuggestion?: boolean;
    /** The unit that gives a unit administrator this scholar. */
    via?: { kind: string; code: string } | null;
    /** Write only if this is still the iD on file (`OrcidWriteStale` otherwise):
     *  the iD a Remove takes off, or null for a restore (nothing on file).
     *  Absent = whatever is on file. */
    expectHeld?: string | null;
    /** With `expectHeld`: write only if the iD is also still confirmed this way
     *  (null = an Identity value nobody confirmed). The reader may have seen the
     *  row before the person confirmed the same iD themselves; the UPDATE's own
     *  WHERE is what refuses that (`OrcidWriteStale`). */
    expectMethod?: string | null;
    /** Extra `after_values` keys for the audit row. */
    audit?: Record<string, unknown>;
    /** Extra `before_values` keys for the audit row. */
    auditBefore?: Record<string, unknown>;
    /** The write's own time: `dismissed_at` of a dismissal it creates and the
     *  audit row's `ts`. Absent = the database's now() and the clock, as before. */
    at?: Date;
    /** With `orcid`: put it back as it was on file, not as a new confirmation. */
    restore?: {
      method: string | null;
      confirmedBy: string | null;
      confirmedAt: Date | null;
      recheckedAt: Date | null;
      recheckedBy: string | null;
    };
    /** The audit row's action. Absent = `orcid_set`. */
    action?: "orcid_set" | "orcid_librarian_undo";
  },
): Promise<OrcidWriteResult> {
  const { cwid, orcid, actor } = args;
  // `held` is re-read on the writer: a `db.read` lookup can lag (Aurora reader)
  // behind a confirm made a moment ago, and would dismiss the wrong iD, or none.
  const held =
    (await tx.scholar.findUnique({ where: { cwid }, select: { orcid: true } }))?.orcid ?? null;
  const data =
    orcid === null
      ? {
          orcid,
          orcidConfirmedAt: null,
          orcidConfirmMethod: null,
          orcidConfirmedBy: null,
          orcidRecheckedAt: null,
          orcidRecheckedBy: null,
        }
      : {
          orcid,
          orcidConfirmedAt: new Date(),
          orcidConfirmMethod: actor === cwid ? "self" : "proxy",
          orcidConfirmedBy: actor,
          orcidRecheckedAt: null,
          orcidRecheckedBy: null,
          ...(args.restore
            ? {
                orcidConfirmedAt: args.restore.confirmedAt,
                orcidConfirmMethod: args.restore.method,
                orcidConfirmedBy: args.restore.confirmedBy,
                orcidRecheckedAt: args.restore.recheckedAt,
                orcidRecheckedBy: args.restore.recheckedBy,
              }
            : {}),
        };
  if (args.expectHeld !== undefined) {
    if (held !== args.expectHeld) throw new OrcidWriteStale();
    const { count } = await tx.scholar.updateMany({
      where: {
        cwid,
        orcid: args.expectHeld,
        // Prisma writes `equals: null` as IS NULL, so a null method matches.
        ...(args.expectMethod !== undefined ? { orcidConfirmMethod: args.expectMethod } : {}),
      },
      data,
    });
    if (count !== 1) throw new OrcidWriteStale();
  } else {
    await tx.scholar.update({ where: { cwid }, data });
  }
  const toDismiss = new Set(args.dismiss ?? []);
  if (orcid === null) {
    if (held !== null) toDismiss.add(held);
  } else {
    await tx.orcidDismissal.deleteMany({ where: { cwid, orcid } });
  }
  // An ORCID sign-in (#3115) vouches only for the iD it returned; Remove or a
  // change to a different iD drops it, token included.
  const authWhere = { cwid, ...(orcid === null ? {} : { orcid: { not: orcid } }) };
  const dropped = await tx.orcidAuthentication.findMany({
    where: authWhere,
    select: { accessTokenEnc: true, sandbox: true },
  });
  await tx.orcidAuthentication.deleteMany({ where: authWhere });
  for (const d of toDismiss) {
    await tx.orcidDismissal.upsert({
      where: { cwid_orcid: { cwid, orcid: d } },
      create: {
        cwid,
        orcid: d,
        dismissedBy: actor,
        reason: orcid === null && d === held ? "removed" : "not_this_person",
        ...(args.at ? { dismissedAt: args.at } : {}),
      },
      update: {},
    });
  }
  // ponytail: a remove audits as `orcid_set` → null (+ `removed: true`)
  // rather than a new action — a new AuditAction needs the TS union AND
  // four SQL ENUM sites.
  await appendAuditRow(tx, {
    actorCwid: actor,
    impersonatedCwid: args.impersonatedCwid,
    targetEntityType: "scholar",
    targetEntityId: cwid,
    action: args.action ?? "orcid_set",
    fieldsChanged: ["orcid"],
    beforeValues: { orcid: held, ...(args.auditBefore ?? {}) },
    afterValues: {
      orcid,
      // "Not me" on a bare suggestion clears nothing: only a held iD is "removed".
      ...(orcid === null && held !== null ? { removed: true } : {}),
      ...(toDismiss.size > 0 ? { dismissed: [...toDismiss] } : {}),
      ...(args.confirmedSuggestion === true ? { confirmed_suggestion: true } : {}),
      ...(args.via
        ? { edited_via: "unit_admin", via_unit_type: args.via.kind, via_unit_code: args.via.code }
        : {}),
      ...(args.audit ?? {}),
    },
    ts: args.at ?? new Date(),
    requestId: args.requestId,
  });
  return { held, dropped };
}
