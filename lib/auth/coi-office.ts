/**
 * `coi_office` role resolution (COI office dashboard, 2026-12).
 *
 * `isCoiOffice(cwid)` answers "is this CWID a member of the COI office
 * group?" with a live LDAPS query against the WCM Enterprise Directory,
 * re-evaluated per request and never cached for the session. It mirrors
 * `lib/auth/research-security-viewer.ts` exactly (no interim allowlist, one
 * kill switch, one group); the verdict is paired into `EditSession` as
 * `isCoiOffice` by `getEditSession()` / `getEffectiveEditSession()`.
 *
 * The role is **global**, read-only, and unlocks **only** `/edit/coi` and its
 * sub-views. It never widens a shared predicate: the scholar editor's access
 * gates and the coi-gap action routes (`app/api/edit/coi-gap/*`, dismiss /
 * restore / feedback) stay self-or-superuser. Superusers already pass the
 * dashboard's gate; the OR lives in `dashboardBirthright`
 * (`lib/edit/dashboard-access.ts`), not here.
 *
 * Item-level suggestions (company, paper, sentence) need a second flag on top
 * of the role, `COI_OFFICE_ITEM_LEVEL`: see `canViewCoiItemLevel` in
 * `lib/edit/dashboard-access.ts`.
 *
 * The group is an Enterprise Directory group object under `ou=Groups` (cn env
 * `SCHOLARS_COI_OFFICE_GROUP_CN`, e.g. `ITS:Library:Scholars/coi-office-role`),
 * the same shape as its siblings. See `lib/auth/ldap-group.ts`.
 *
 * Node-runtime only (reuses `lib/sources/ldap.ts`): never pull this into the
 * Edge middleware bundle.
 *
 * Gated by the `COI_OFFICE_ENABLED` kill switch, and **fail-closed**: a
 * disabled flag, a missing group cn, an unreachable directory, a bind failure
 * or a search error all resolve to "not COI office". A directory problem can
 * never grant the role.
 */
import { cache } from "react";

import { isGroupMember } from "@/lib/auth/ldap-group";

/** Master kill switch: `COI_OFFICE_ENABLED` must be exactly `"on"`. */
export function isCoiOfficeEnabled(): boolean {
  return process.env.COI_OFFICE_ENABLED === "on";
}

/** Item-level switch: `COI_OFFICE_ITEM_LEVEL` must be exactly `"on"`. Off until
 *  COI leadership signs off on the COI office seeing individual suggestions. */
export function isCoiOfficeItemLevelEnabled(): boolean {
  return process.env.COI_OFFICE_ITEM_LEVEL === "on";
}

function logCheckFailed(cwid: string, reason: string): void {
  console.warn(JSON.stringify({ event: "coi_office_check_failed", reason, cwid }));
}

/**
 * Whether `cwid` is a member of the COI office group. Never throws: every
 * failure mode resolves to `false`. Wrapped in React `cache()` keyed on
 * `cwid`, so one request resolves a CWID at most once; it does not cache
 * across requests.
 */
export const isCoiOffice = cache(async (cwid: string): Promise<boolean> => {
  if (!isCoiOfficeEnabled()) return false;
  if (!cwid) return false;
  const groupCn = process.env.SCHOLARS_COI_OFFICE_GROUP_CN;
  if (!groupCn) return false;
  return isGroupMember(groupCn, cwid, (reason) => logCheckFailed(cwid, reason));
});
