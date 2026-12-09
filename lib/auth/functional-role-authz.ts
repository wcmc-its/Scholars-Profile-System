/**
 * The gate-side reads of `functional_role_grant`, behind the
 * `FUNCTIONAL_ROLES_AUTHZ` flag.
 *
 * ADDITIVE ONLY. Each function here answers "does the registry ALSO admit
 * this person?"; every caller ORs it onto its existing verdict, so turning the
 * flag on can widen access but never narrow it:
 *   - `isCommsSteward` (`lib/auth/comms-steward.ts`) also admits an
 *     `external_affairs` grant carrying the Communications function;
 *   - `isDeveloper` (`lib/auth/development.ts`) also admits an
 *     `external_affairs` grant carrying the Development function;
 *   - the report gate (`loadReportScopesForCwid` / `hasAnyReportAccess`,
 *     `lib/edit/report-access.ts`) also admits a `reporting` grant, per scope;
 *   - each `/edit` dashboard's gate also admits a `reporting` grant carrying
 *     its `dash:` scope (`registryAdmitsDashboard`).
 *   - `isObserver` (`lib/auth/observer.ts`) also admits an `observer` grant,
 *     the only way a Cornell NetID (`netid@cornell.edu`) can hold it;
 *   - `isCoreDirector` (`lib/auth/core-director.ts`) is a `core_director`
 *     grant and nothing else (`registryAdmitsCoreDirector`). It has no
 *     pre-registry source, so here "additive" means: flag off, nobody holds it.
 * Only `source = "manual"` rows count (rows granted on the Administrators
 * page). An imported row (`report_access`, `allowlist`) mirrors a source that
 * already grants the same access through its own path, so it adds nothing
 * there; and it is refreshed only when a superuser re-runs "Import from
 * sources" and is read-only on the page. Counting it would keep a revoked
 * person admitted (a `report_access` revoke from the Reports popover, a cwid
 * dropped from an allowlist) until the next import. The parity check
 * (`parityGaps`) still counts every source: it asks what the registry
 * RECORDS, not what it admits.
 *
 * While the flag is not exactly "on", nothing here touches the database.
 * Fail-closed: a failed read (the table missing in an env, a DB error) is
 * logged and admits nobody, so the caller's existing verdict stands.
 *
 * Server-only (reads `@/lib/db`). `comms-steward.ts` and `development.ts`
 * load this module with a dynamic `import()` only when the flag is on, so
 * their existing importers (the session path, the impersonation routes) do
 * not construct the DB client just by importing them. Never import it from a
 * `"use client"` component or the Edge middleware.
 */
import { identitiesOf } from "@/lib/auth/identities";
import { db } from "@/lib/db";
import {
  dashboardsFromScopes,
  reportScopesFromRegistry,
  scopesAdmitAnyReport,
  type Dashboard,
  scopesCarryFunction,
  scopesFromJson,
  type ExternalAffairsFunction,
} from "@/lib/edit/functional-roles";

/** `FUNCTIONAL_ROLES_AUTHZ` must be exactly "on"; anything else (unset,
 *  "off") leaves the registry tracking-only. */
export function isFunctionalRolesAuthzEnabled(): boolean {
  return process.env.FUNCTIONAL_ROLES_AUTHZ === "on";
}

function logReadFailed(check: string, err: unknown): void {
  console.warn(
    JSON.stringify({
      event: "functional_role_authz_read_failed",
      check,
      error: err instanceof Error ? err.message : String(err),
    }),
  );
}

/** The source whose rows the gates count. Imported rows are excluded; see
 *  the module comment. */
export const AUTHZ_SOURCE = "manual";

/** Every scope list `cwid` holds for `role` from a manual grant, on any of
 *  its identities (`identitiesOf`: a CWID also holds its linked NetIDs'
 *  grants). */
async function registryScopes(role: string, cwid: string): Promise<string[][]> {
  const rows = await db.read.functionalRoleGrant.findMany({
    where: { role, cwid: { in: await identitiesOf(cwid) }, source: AUTHZ_SOURCE },
    select: { scopes: true },
  });
  return rows.map((r) => scopesFromJson(r.scopes));
}

/** Whether the registry gives `cwid` an External Affairs grant carrying `fn`.
 *  False when the flag is off, the cwid is empty, or the read fails. */
export async function registryAdmitsExternalAffairs(
  cwid: string,
  fn: ExternalAffairsFunction,
): Promise<boolean> {
  if (!isFunctionalRolesAuthzEnabled() || !cwid) return false;
  try {
    const held = await registryScopes("external_affairs", cwid);
    return held.some((s) => scopesCarryFunction(s, fn));
  } catch (err) {
    logReadFailed(`external_affairs:${fn}`, err);
    return false;
  }
}

/** The `report_access`-shaped scope keys the registry gives `cwid` on
 *  `reportKey` (`"*"` = whole report). Empty when the flag is off or the read
 *  fails. */
export async function registryReportScopes(cwid: string, reportKey: string): Promise<Set<string>> {
  const out = new Set<string>();
  if (!isFunctionalRolesAuthzEnabled() || !cwid) return out;
  try {
    for (const scopes of await registryScopes("reporting", cwid)) {
      for (const s of reportScopesFromRegistry(scopes, reportKey)) out.add(s);
    }
  } catch (err) {
    logReadFailed(`reporting:${reportKey}`, err);
  }
  return out;
}

/** Whether the registry gives `cwid` any Reporting grant (the "has any report
 *  access" way in to `/edit` and the console's Reports tab). */
export async function registryHasAnyReporting(cwid: string): Promise<boolean> {
  if (!isFunctionalRolesAuthzEnabled() || !cwid) return false;
  try {
    // A dashboards-only grant is not report access: it must not surface an
    // empty Reports tab.
    return (await registryScopes("reporting", cwid)).some(scopesAdmitAnyReport);
  } catch (err) {
    logReadFailed("reporting:any", err);
    return false;
  }
}

/** Every dashboard the registry gives `cwid` (explicit `dash:` scopes on a
 *  manual Reporting grant). Empty when the flag is off or the read fails. */
export async function registryDashboards(cwid: string): Promise<Set<Dashboard>> {
  const out = new Set<Dashboard>();
  if (!isFunctionalRolesAuthzEnabled() || !cwid) return out;
  try {
    for (const scopes of await registryScopes("reporting", cwid)) {
      for (const d of dashboardsFromScopes(scopes)) out.add(d);
    }
  } catch (err) {
    logReadFailed("reporting:dashboards", err);
  }
  return out;
}

/** Whether the registry gives `cwid` the dashboard `d`. */
export async function registryAdmitsDashboard(cwid: string, d: Dashboard): Promise<boolean> {
  return (await registryDashboards(cwid)).has(d);
}

/** Whether the registry gives `cwid` a Cores director grant (scope-less: any
 *  manual `core_director` row). False when the flag is off, the cwid is
 *  empty, or the read fails. */
export async function registryAdmitsCoreDirector(cwid: string): Promise<boolean> {
  if (!isFunctionalRolesAuthzEnabled() || !cwid) return false;
  try {
    return (await registryScopes("core_director", cwid)).length > 0;
  } catch (err) {
    logReadFailed("core_director", err);
    return false;
  }
}

/** Whether the registry gives `cwid` (a CWID or a Cornell eppn) the observer
 *  role (scope-less: any manual `observer` row). Added on top of the ED
 *  observer group by `isObserver`. False when the flag is off, the key is
 *  empty, or the read fails. */
export async function registryAdmitsObserver(cwid: string): Promise<boolean> {
  if (!isFunctionalRolesAuthzEnabled() || !cwid) return false;
  try {
    return (await registryScopes("observer", cwid)).length > 0;
  } catch (err) {
    logReadFailed("observer", err);
    return false;
  }
}

/** Whether the registry gives `cwid` (a CWID or a Cornell eppn) the
 *  research-security-viewer role (scope-less: any manual row). Added on top of
 *  the ED group by `isResearchSecurityViewer`. False when the flag is off, the
 *  key is empty, or the read fails. */
export async function registryAdmitsResearchSecurityViewer(cwid: string): Promise<boolean> {
  if (!isFunctionalRolesAuthzEnabled() || !cwid) return false;
  try {
    return (await registryScopes("research_security_viewer", cwid)).length > 0;
  } catch (err) {
    logReadFailed("research_security_viewer", err);
    return false;
  }
}

/** Whether a Cornell eppn holds a console grant beyond Observer: a unit-access
 *  (`unit_admin`) row, or, while this flag is on, a manual functional-role
 *  grant other than observer (observer answers through `isObserver`, so its
 *  kill switch holds). Keyed on the eppn alone. Throws on a DB error. */
export async function partnerHoldsConsoleGrant(eppn: string): Promise<boolean> {
  const unit = await db.read.unitAdmin.findFirst({ where: { cwid: eppn }, select: { cwid: true } });
  if (unit) return true;
  if (!isFunctionalRolesAuthzEnabled()) return false;
  const role = await db.read.functionalRoleGrant.findFirst({
    where: { cwid: eppn, source: AUTHZ_SOURCE, role: { not: "observer" } },
    select: { cwid: true },
  });
  return role !== null;
}
