/**
 * External Affairs Communications: an `external_affairs` grant in `functional_role_grant`
 * carrying the Communications function (`registryAdmitsExternalAffairs`), and nothing else.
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

export const isCommunications = cache(async (cwid: string): Promise<boolean> => {
  if (process.env.FUNCTIONAL_ROLES_AUTHZ !== "on" || !cwid) return false;
  try {
    const { registryAdmitsExternalAffairs } = await import("@/lib/auth/functional-role-authz");
    return await registryAdmitsExternalAffairs(cwid, "communications");
  } catch {
    return false;
  }
});
