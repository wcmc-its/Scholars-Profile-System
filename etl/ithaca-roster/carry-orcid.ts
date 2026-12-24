/**
 * When ED retires the CWID of someone who also has a NetID (`linked-records.ts`), their
 * ORCID decisions follow them: the confirmed iD and the iDs ruled out go to the NetID
 * row. Without this they would be reviewed again from nothing, which is what a merge
 * of CWIDs and NetIDs that keeps the NetID would do to every linked person.
 *
 * Copied, not moved: the retired row is shown nowhere, and a CWID that drops out of ED
 * for a night and comes back still has its iD. Nightly, after Ed, and safe to repeat.
 */
import { appendAuditRow } from "@/lib/edit/audit";
import { netidClaims } from "@/lib/edit/linked-records";
import type { PrismaClient } from "@/lib/generated/prisma/client";

const ORCID_FIELDS = {
  orcid: true,
  orcidConfirmedAt: true,
  orcidConfirmMethod: true,
  orcidConfirmedBy: true,
  orcidRecheckedAt: true,
  orcidRecheckedBy: true,
} as const;

export type CarryResult = {
  /** NetIDs that got an iD. */
  carried: string[];
  /** NetIDs that did not, because another person has the iD on file. */
  held: string[];
  /** Ruled-out iDs copied. */
  dismissals: number;
};

export async function carryOrcidsFromRetired(
  client: PrismaClient,
  now: Date = new Date(),
): Promise<CarryResult> {
  const result: CarryResult = { carried: [], held: [], dismissals: 0 };
  const claims = await netidClaims(client);
  if (claims.size === 0) return result;
  const rows = await client.scholar.findMany({
    where: { cwid: { in: [...claims].flatMap(([netid, cwids]) => [netid, ...cwids]) } },
    select: { cwid: true, deletedAt: true, ...ORCID_FIELDS },
  });
  const byId = new Map(rows.map((r) => [r.cwid.toLowerCase(), r]));

  for (const [netid, cwids] of claims) {
    // Either campus: a merge can turn the Cornell row into an ED one the same night.
    const to = byId.get(netid);
    if (!to || to.deletedAt) continue;
    const claimants = [...cwids].flatMap((c) => byId.get(c.toLowerCase()) ?? []);
    const from = claimants[0];
    // Still at WCM, or two CWIDs claim the NetID and a human has to say whose it is.
    if (claimants.length !== 1 || !from?.deletedAt) continue;

    await client.$transaction(async (tx) => {
      const [theirs, own] = await Promise.all([
        tx.orcidDismissal.findMany({ where: { cwid: from.cwid } }),
        tx.orcidDismissal.findMany({ where: { cwid: to.cwid } }),
      ]);
      const ruledOut = new Map(own.map((d) => [d.orcid, d.dismissedAt]));
      let onFile = to.orcid;

      // Only an iD somebody confirmed, and never one ruled out for the NetID since then.
      // (Not since `deletedAt`: ED stamps a hidden alum's again every night.)
      const no = from.orcid ? ruledOut.get(from.orcid) : undefined;
      const overruled = no !== undefined && no > (from.orcidConfirmedAt ?? new Date(0));
      if (from.orcid && from.orcidConfirmMethod && !to.orcid && !overruled) {
        const orcid = from.orcid;
        const mine = [from.cwid, to.cwid];
        const taken =
          (await tx.scholar.count({
            where: { orcid, deletedAt: null, cwid: { notIn: mine } },
          })) + (await tx.personOrcid.count({ where: { orcid, cwid: { notIn: mine } } }));
        if (taken > 0) {
          result.held.push(to.cwid);
        } else {
          const { count } = await tx.scholar.updateMany({
            where: { cwid: to.cwid, orcid: null },
            data: {
              orcid,
              orcidConfirmedAt: from.orcidConfirmedAt,
              orcidConfirmMethod: from.orcidConfirmMethod,
              orcidConfirmedBy: from.orcidConfirmedBy,
              orcidRecheckedAt: from.orcidRecheckedAt,
              orcidRecheckedBy: from.orcidRecheckedBy,
            },
          });
          // 0: an iD was confirmed for the NetID while this ran. It stays.
          if (count !== 1) return;
          onFile = orcid;
          // Left by a Move to the CWID, before it was retired.
          await tx.orcidDismissal.deleteMany({ where: { cwid: to.cwid, orcid } });
          await appendAuditRow(tx, {
            actorCwid: "ETL",
            impersonatedCwid: null,
            targetEntityType: "scholar",
            targetEntityId: to.cwid,
            action: "orcid_set",
            fieldsChanged: ["orcid"],
            beforeValues: { orcid: null },
            afterValues: {
              orcid,
              method: from.orcidConfirmMethod,
              confirmed_by: from.orcidConfirmedBy,
              carried_from_cwid: from.cwid,
            },
            ts: now,
            requestId: null,
          });
          result.carried.push(to.cwid);
        }
      }

      // ponytail: a carried "not this person" that a curator takes back without
      // confirming the iD returns the next night; keep a marker if that ever happens.
      const { count } = await tx.orcidDismissal.createMany({
        data: theirs
          .filter((d) => d.orcid !== onFile && d.orcid !== from.orcid && d.otherCwid !== to.cwid && !ruledOut.has(d.orcid))
          .map((d) => ({ ...d, cwid: to.cwid })),
        skipDuplicates: true,
      });
      result.dismissals += count;
    });
  }
  return result;
}
