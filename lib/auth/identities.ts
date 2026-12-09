/**
 * The identities a signed-in person speaks for, for matching DB grants
 * (plan 2026-12-09, NetIDs as grantees). A grant names ONE identity (a CWID
 * or a Cornell eppn `netid@cornell.edu`); a person may hold several:
 *   - a WCM session (CWID) → its CWID, plus `netid@cornell.edu` for every
 *     `known`-band `scholar_identity_link` row on that CWID, so a grant made
 *     to someone's NetID also applies when they sign in with their CWID;
 *   - a Cornell session (key already `netid@cornell.edu`) → just that key.
 *     A Cornell session never borrows a CWID's grants here: joint sign-in
 *     (`resolvePartnerLogin`) already turns a linked NetID into the CWID
 *     session, and an unlinked one has no CWID to borrow.
 * Lower-cased. Server-only (reads `@/lib/db`); request-scoped `cache()`.
 * Throws on a DB error: callers already fail closed on a failed grant read.
 */
import { cache } from "react";

import { isPartnerCwid } from "@/lib/auth/session";
import { db } from "@/lib/db";

export const identitiesOf = cache(async (key: string): Promise<string[]> => {
  const k = key.trim().toLowerCase();
  if (!k) return [];
  if (isPartnerCwid(k)) return [k];
  const links = await db.read.scholarIdentityLink.findMany({
    where: { cwid: k, band: "known" },
    select: { netid: true },
  });
  return [k, ...new Set(links.map((l) => `${l.netid.toLowerCase()}@cornell.edu`))];
});
