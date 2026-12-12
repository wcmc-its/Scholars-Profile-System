/**
 * External Affairs: an `external_affairs` grant in `functional_role_grant` carrying either
 * function, Communications or Development (`registryAdmitsExternalAffairs`), and nothing else.
 * EA is one unit; the function only picks the tab Matcha opens on.
 *
 * Not `isCommsSteward`, which also admits the steward allowlist and LDAP group, and is set
 * synthetically on an observer's or content editor's read session. This verdict is never set
 * synthetically. It is paired into `EditSession` as `isCommunications` by `getEditSession()` /
 * `getEffectiveEditSession()`, and today opens only Matcha, while `MATCHA_PURPOSES` is on
 * (`lib/edit/matcha-purposes.ts`).
 *
 * Fail-closed: false while `FUNCTIONAL_ROLES_AUTHZ` is off (without touching the DB), for an
 * empty cwid, or when the registry read fails. Server-only; the registry module is loaded lazily
 * so importers of the session path do not construct the DB client while the flag is off.
 */
import { cache } from "react";

// ponytail: the name predates Development's admission; it now means "External Affairs, either
// function". Rename to isExternalAffairs if it ever opens more than Matcha.
export const isCommunications = cache(async (cwid: string): Promise<boolean> => {
  const [comms, fundraising] = await externalAffairsFunctions(cwid);
  return comms || fundraising;
});

/** Development without Communications: Matcha opens such a sign-in on Donor, not Press. */
export const isFundraisingOnly = cache(async (cwid: string): Promise<boolean> => {
  const [comms, fundraising] = await externalAffairsFunctions(cwid);
  return fundraising && !comms;
});

async function externalAffairsFunctions(cwid: string): Promise<[boolean, boolean]> {
  if (process.env.FUNCTIONAL_ROLES_AUTHZ !== "on" || !cwid) return [false, false];
  try {
    const { registryAdmitsExternalAffairs } = await import("@/lib/auth/functional-role-authz");
    return await Promise.all([
      registryAdmitsExternalAffairs(cwid, "communications"),
      registryAdmitsExternalAffairs(cwid, "development"),
    ]);
  } catch {
    return [false, false];
  }
}
