/**
 * `observer` role resolution — read-only console access for trusted staff
 * (Web Operations, Academic/Faculty Affairs, ITS liaisons) so they understand
 * the app and can guide users through real changes on prod.
 *
 * `isObserver(cwid)` answers "is this CWID a member of the observer group?"
 * with a live LDAPS query against the WCM Enterprise Directory — re-evaluated
 * per request, never cached for the session, exactly like its siblings
 * (`data-sharing-viewer.ts`, `honors-curator.ts`).
 *
 * HOW THE ROLE WORKS (unlike its narrow siblings, it is not a per-surface
 * predicate). An observer who is not already a superuser or comms_steward is
 * given a SYNTHETIC `isCommsSteward: true` on the READ session, flagged
 * `isObserver: true` (`getEditSession` / `getEffectiveEditSession`), so every
 * console page, queue and report renders exactly as a steward sees it with no
 * per-page wiring. Writes never see that synthetic grant: `readEditRequest`
 * and `resolveEditIdentityForWrite` (`lib/edit/request.ts`) strip it back off
 * before any write predicate runs, so a write is authorized by the person's
 * OWN roles only. Someone who is faculty + observer still self-edits; a unit
 * curator + observer still curates their unit; a steward-only write 403s.
 *
 * "View as" (#637): an observer may NOT start it (`canImpersonate`, Paul
 * 2026-12-09). A superuser may still view AS an observer.
 *
 * Kill switch `OBSERVER_ENABLED` (exactly `"on"`); group cn
 * `SCHOLARS_OBSERVER_GROUP_CN`. Fail-closed: flag off, cn unset, directory
 * down all resolve to "not an observer". Node-runtime only (LDAPS).
 */
import { cache } from "react";

import { isGroupMember } from "@/lib/auth/ldap-group";
import { isPartnerCwid } from "@/lib/auth/session";

/** Master kill switch. Anything but exactly `"on"` leaves the role dormant. */
export function isObserverEnabled(): boolean {
  return process.env.OBSERVER_ENABLED === "on";
}

function logCheckFailed(cwid: string, reason: string): void {
  console.warn(JSON.stringify({ event: "observer_check_failed", reason, cwid }));
}

/**
 * Whether `cwid` is an observer: in the ED observer group, OR holding a manual
 * `observer` grant in `functional_role_grant` (`FUNCTIONAL_ROLES_AUTHZ`; the
 * only way a Cornell eppn `netid@cornell.edu` can hold it, since a NetID is in
 * no ED group). The kill switch wins over both. Never throws; request-scoped
 * `cache()`.
 */
export const isObserver = cache(async (cwid: string): Promise<boolean> => {
  if (!isObserverEnabled()) return false;
  if (!cwid) return false;
  const groupCn = process.env.SCHOLARS_OBSERVER_GROUP_CN;
  if (
    groupCn &&
    !isPartnerCwid(cwid) &&
    (await isGroupMember(groupCn, cwid, (reason) => logCheckFailed(cwid, reason)))
  ) {
    return true;
  }
  return registryAdmitsObserverSoft(cwid);
});

/**
 * Whether a Cornell partner key (`netid@cornell.edu`) gets a console session:
 * `ITHACA_LOGIN` on and Observer or another console grant (`holdsConsoleGrant`).
 * What it then sees follows its own grants, as for a CWID. The one test the
 * proxy, `getSession` and the SAML callback share; a WCM CWID is never one.
 */
export async function isConsolePartner(cwid: string): Promise<boolean> {
  if (process.env.ITHACA_LOGIN !== "on" || !isPartnerCwid(cwid)) return false;
  return (await isObserver(cwid)) || (await holdsConsoleGrant(cwid));
}

/** Loaded lazily, as `registryAdmitsObserverSoft` is. Fails closed. */
const holdsConsoleGrant = cache(async (eppn: string): Promise<boolean> => {
  try {
    const { partnerHoldsConsoleGrant } = await import("@/lib/auth/functional-role-authz");
    return await partnerHoldsConsoleGrant(eppn);
  } catch {
    return false;
  }
});

/** The registry leg, loaded only when the flag is on so the session path does
 *  not construct the DB client just by importing this module (the
 *  `comms-steward.ts` pattern). */
async function registryAdmitsObserverSoft(cwid: string): Promise<boolean> {
  if (process.env.FUNCTIONAL_ROLES_AUTHZ !== "on") return false;
  try {
    const { registryAdmitsObserver } = await import("@/lib/auth/functional-role-authz");
    return await registryAdmitsObserver(cwid);
  } catch {
    return false;
  }
}
