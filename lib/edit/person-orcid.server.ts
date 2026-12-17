/**
 * ORCID iDs step 7 (`ORCID_NOT_IN_SCHOLARS_DECIDE`): Confirm, Not them and their
 * Undo on the Not in Scholars list, for a person with no scholar row. Writes
 * `person_orcid` and `person_orcid_dismissal` only: never `scholar`, never WCM
 * Identity, never a public page. Each write has its audit row (entity
 * `person_orcid`, the queue's confirm / dismiss / undo actions), same
 * transaction. The route is `POST /api/edit/orcid-queue/not-in-scholars/decide`.
 */
import type { Prisma } from "@/lib/generated/prisma/client";
import { appendAuditRow } from "@/lib/edit/audit";
import { RECITER_PERSON_KIND } from "@/lib/edit/orcid-not-in-scholars";
import { ORCID_UNDO_WINDOW_MS } from "@/lib/edit/orcid-queue";
import { assertOrcidFree, OrcidQueueRefused, viaAudit, type WriteMeta } from "@/lib/edit/orcid-queue.server";

type Tx = Prisma.TransactionClient;
type Pair = { cwid: string; orcid: string };
/** `via`: a unit administrator's write (PR 3), method `unit_admin`. */
type Meta = Pick<WriteMeta, "actor" | "impersonatedCwid" | "requestId" | "ts" | "via"> & {
  /** One of many confirmed (or undone) together: said on the audit row. */
  bulk?: boolean;
};

export type PersonOrcidDecision = "confirm" | "dismiss" | "undo_confirm" | "undo_dismiss";

const audit = (
  tx: Tx,
  pair: Pair,
  meta: Meta,
  action: "orcid_librarian_confirm" | "orcid_librarian_dismiss" | "orcid_librarian_undo",
  after: Record<string, unknown>,
) =>
  appendAuditRow(tx, {
    actorCwid: meta.actor,
    impersonatedCwid: meta.impersonatedCwid,
    targetEntityType: "person_orcid",
    targetEntityId: pair.cwid,
    action,
    fieldsChanged: ["orcid"],
    beforeValues: null,
    afterValues: { orcid: pair.orcid, ...after, ...(meta.bulk ? { bulk: true } : {}), ...viaAudit(meta) },
    ts: meta.ts,
    requestId: meta.requestId,
  });

/** The pair must be on the list; a confirm or Not them already made is refused. */
async function readPair(tx: Tx, pair: Pair) {
  const [candidate, held, dismissed] = await Promise.all([
    tx.personOrcidCandidate.findUnique({ where: { cwid_orcid: pair }, select: { cwid: true } }),
    tx.personOrcid.findUnique({ where: { cwid: pair.cwid }, select: { orcid: true } }),
    tx.personOrcidDismissal.findUnique({ where: { cwid_orcid: pair }, select: { cwid: true } }),
  ]);
  if (!candidate) throw new OrcidQueueRefused(404, "not_in_queue");
  if (dismissed) throw new OrcidQueueRefused(409, "dismissed");
  if (held?.orcid === pair.orcid) throw new OrcidQueueRefused(409, "already_on_file");
  return held;
}

/** What a bulk confirm needs on top of `decidePersonOrcid`'s own refusals, the
 *  server's side of `bulkReadyNotInScholars`: rated Strong, not sent from
 *  Publication Manager, and no active profile the queue rates Strong for the iD. */
export async function assertPersonBulkConfirmable(tx: Tx, pair: Pair): Promise<void> {
  const [candidate, rating, alsoFor] = await Promise.all([
    tx.personOrcidCandidate.findUnique({ where: { cwid_orcid: pair }, select: { personKind: true } }),
    tx.personOrcidEvidence.findUnique({ where: { cwid_orcid: pair }, select: { band: true } }),
    tx.orcidCandidateEvidence.count({
      where: {
        orcid: pair.orcid,
        cwid: { not: pair.cwid },
        band: { in: ["strong", "email_verified"] },
        scholar: { deletedAt: null },
      },
    }),
  ]);
  if (!candidate) throw new OrcidQueueRefused(404, "not_in_queue");
  if (candidate.personKind === RECITER_PERSON_KIND || rating?.band !== "strong" || alsoFor > 0)
    throw new OrcidQueueRefused(409, "not_bulk_eligible");
}

export async function decidePersonOrcid(
  tx: Tx,
  pair: Pair,
  decision: PersonOrcidDecision,
  meta: Meta,
): Promise<void> {
  if (decision === "confirm") {
    const held = await readPair(tx, pair);
    if (held) throw new OrcidQueueRefused(409, "on_file_differs");
    // Several iDs fit the person: all but one are ruled out first.
    const open = await tx.personOrcidCandidate.findMany({
      where: { cwid: pair.cwid, orcid: { not: pair.orcid } },
      select: { orcid: true },
    });
    const out = await tx.personOrcidDismissal.count({
      where: { cwid: pair.cwid, orcid: { in: open.map((o) => o.orcid) } },
    });
    if (out < open.length) throw new OrcidQueueRefused(409, "competing");
    // One iD, one holder: a scholar's, or another person's here.
    await assertOrcidFree(tx, pair.cwid, pair.orcid);
    const method = meta.via ? "unit_admin" : "librarian";
    await tx.personOrcid.create({
      data: { ...pair, confirmedAt: meta.ts, confirmedBy: meta.actor, method },
    });
    await audit(tx, pair, meta, "orcid_librarian_confirm", { method });
    return;
  }
  if (decision === "dismiss") {
    await readPair(tx, pair);
    await tx.personOrcidDismissal.create({
      data: { ...pair, dismissedAt: meta.ts, dismissedBy: meta.actor, reason: "not_this_person" },
    });
    await audit(tx, pair, meta, "orcid_librarian_dismiss", { reason: "not_this_person" });
    return;
  }
  // Undo: only the actor's own decision, inside the window.
  const since = new Date(meta.ts.getTime() - ORCID_UNDO_WINDOW_MS);
  const { count } =
    decision === "undo_confirm"
      ? await tx.personOrcid.deleteMany({
          where: { ...pair, confirmedBy: meta.actor, confirmedAt: { gte: since } },
        })
      : await tx.personOrcidDismissal.deleteMany({
          where: { ...pair, dismissedBy: meta.actor, dismissedAt: { gte: since } },
        });
  if (count !== 1) throw new OrcidQueueRefused(409, "undo_expired");
  await audit(tx, pair, meta, "orcid_librarian_undo", {
    [decision === "undo_confirm" ? "unconfirmed" : "undismissed"]: true,
  });
}
