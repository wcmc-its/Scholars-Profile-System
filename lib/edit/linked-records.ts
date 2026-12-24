/**
 * One person, two records: a Cornell Ithaca row (keyed by NetID) and an active
 * WCM row (keyed by CWID) that ED or Cornell's directory says are the same human.
 *
 * The rule for ORCID: one iD per person, kept on the CWID row while that row is
 * active. The NetID row's candidates and evidence count for the CWID, it has no
 * queue entry of its own, and coverage reads its iD through the link. When the
 * CWID row goes inactive the link stops counting here and the NetID row stands
 * on its own again, with the iD the CWID had: `etl/ithaca-roster/carry-orcid.ts`
 * copies it over when ED drops the CWID.
 *
 * Linked = a `known` row of `scholar_identity_link` (weekly), or the NetID that ED
 * lists on the scholar (`scholar.netid`, nightly), so a link added to ED counts the
 * next morning. A `strong` or `possible` match is never enough: a wrong link would
 * put an iD on the wrong person.
 */
import type { Prisma, PrismaClient } from "@/lib/generated/prisma/client";

type LinkClient = Pick<PrismaClient, "scholar" | "scholarIdentityLink"> | Prisma.TransactionClient;

/** NetID (lower case) → every CWID a link gives it, live or not. */
export async function netidClaims(
  client: LinkClient,
  only?: readonly string[],
): Promise<Map<string, Set<string>>> {
  const touches = only
    ? { OR: [{ cwid: { in: [...only] } }, { netid: { in: [...only] } }] }
    : {};
  const [known, listed] = await Promise.all([
    client.scholarIdentityLink.findMany({
      where: { band: "known", ...touches },
      select: { cwid: true, netid: true },
    }),
    client.scholar.findMany({
      where: { campus: "wcm", netid: { not: null }, ...touches },
      select: { cwid: true, netid: true },
    }),
  ]);
  const claims = new Map<string, Set<string>>();
  for (const l of [...known, ...listed]) {
    const netid = l.netid?.trim().toLowerCase();
    // Equal ids are one identifier on both campuses, not a link.
    if (!netid || netid === l.cwid.toLowerCase()) continue;
    claims.set(netid, (claims.get(netid) ?? new Set()).add(l.cwid));
  }
  return claims;
}

/**
 * NetID → CWID for every live Cornell Ithaca row whose person has an active WCM
 * row. `only`: just the links that touch one of these ids, on either side. A NetID
 * two CWIDs claim is left out: which one is the person is for a human to settle.
 */
export async function linkedNetids(
  client: LinkClient,
  only?: readonly string[],
): Promise<Map<string, string>> {
  const claims = await netidClaims(client, only);
  if (claims.size === 0) return new Map();
  const live = await client.scholar.findMany({
    where: {
      deletedAt: null,
      OR: [
        { cwid: { in: [...claims.keys()] }, campus: "ithaca" },
        { cwid: { in: [...claims.values()].flatMap((s) => [...s]) }, campus: "wcm", status: "active" },
      ],
    },
    select: { cwid: true, campus: true },
  });
  const wcm = new Set(live.filter((s) => s.campus === "wcm").map((s) => s.cwid));
  const out = new Map<string, string>();
  for (const s of live) {
    if (s.campus !== "ithaca") continue;
    const cwids = [...(claims.get(s.cwid.toLowerCase()) ?? [])].filter((c) => wcm.has(c));
    if (cwids.length === 1) out.set(s.cwid, cwids[0]!);
  }
  return out;
}

export type LinkedOnFile = {
  orcid: string;
  orcidConfirmedAt: Date | null;
  orcidConfirmMethod: string | null;
};

/** NetID → the iD on file on the person's CWID row, for the links that have one. */
export async function linkedOnFile(
  client: LinkClient,
  netids?: readonly string[],
): Promise<Map<string, LinkedOnFile>> {
  const links = await linkedNetids(client, netids);
  if (links.size === 0) return new Map();
  const held = new Map(
    (
      await client.scholar.findMany({
        where: { cwid: { in: [...links.values()] }, orcid: { not: null } },
        select: { cwid: true, orcid: true, orcidConfirmedAt: true, orcidConfirmMethod: true },
      })
    ).map((s) => [s.cwid, s]),
  );
  const out = new Map<string, LinkedOnFile>();
  for (const [netid, cwid] of links) {
    const s = held.get(cwid);
    if (s?.orcid)
      out.set(netid, {
        orcid: s.orcid,
        orcidConfirmedAt: s.orcidConfirmedAt,
        orcidConfirmMethod: s.orcidConfirmMethod,
      });
  }
  return out;
}

/**
 * A NetID row's iD read through its link: `rows` with the CWID row's iD filled in
 * where the row has none of its own, and `dismissals` without the ones that would
 * hide a filled iD (the Remove half of a Move to the CWID leaves one behind). Pure.
 */
export function withLinkedOrcid<
  R extends { cwid: string; orcid: string | null },
  D extends { cwid: string; orcid: string },
>(
  rows: readonly R[],
  dismissals: readonly D[],
  held: ReadonlyMap<string, LinkedOnFile>,
): { rows: R[]; dismissals: D[] } {
  const filled = new Map<string, string>();
  const out = rows.map((r) => {
    const h = r.orcid === null ? held.get(r.cwid) : undefined;
    if (!h) return r;
    filled.set(r.cwid, h.orcid);
    return { ...r, ...h };
  });
  return { rows: out, dismissals: dismissals.filter((d) => filled.get(d.cwid) !== d.orcid) };
}

/**
 * Candidates with each linked NetID's rows moved to the CWID. One ruled out on the
 * NetID row (`dismissed`, `cwid|orcid`) is dropped: it says nothing about the CWID's
 * own candidate for that iD, which stays. Pure.
 */
export function candidatesByPerson<C extends { cwid: string; orcid: string }>(
  candidates: readonly C[],
  links: ReadonlyMap<string, string>,
  dismissed: ReadonlySet<string>,
): C[] {
  return candidates.flatMap((c) => {
    const cwid = links.get(c.cwid);
    if (!cwid) return [c];
    return dismissed.has(`${c.cwid}|${c.orcid}`) ? [] : [{ ...c, cwid }];
  });
}
