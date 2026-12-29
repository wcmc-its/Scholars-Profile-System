/**
 * Functional roles: access that is not tied to an org unit (the
 * Administrators page's second tab). The vocabulary, labels, sources and scope
 * helpers live here so the client roster and the server loader/route share one
 * definition. Pure: no `@/lib/db`, no Node-only imports, safe in a
 * `"use client"` component. The DB side is `functional-roles.server.ts`; the
 * gate-side reads are `lib/auth/functional-role-authz.ts`.
 *
 * Three roles:
 *   - External Affairs (`external_affairs`): ONE operational unit. Its
 *     functions, Communications and Development, are recorded on the grant
 *     as its scopes (`communications`, `development`). A person who works in
 *     both holds one grant with both functions. Communications corresponds to
 *     the existing `comms_steward` role, Development to the `development` role.
 *   - Reporting (`reporting`): report access, scoped per report, plus the
 *     `/edit` dashboards (`dash:<dashboard>` scopes, decision 2026-10-01).
 *     The wildcard `"*"` admits every REPORT and no dashboard: dashboards are
 *     always picked one by one, so an existing "All reports" grant never
 *     widens and a dashboard added later is never granted silently.
 *   - Cores director (`core_director`): Owner of EVERY core facility, current
 *     and future, with no per-core `unit_admin` grant, plus the all-cores
 *     report roll-up. Scope-less: the grant carries `scopes: []`. Resolved
 *     once per request onto `EditSession.isCoreDirector`
 *     (`lib/auth/core-director.ts`); `getFlatUnitRole` then answers "owner"
 *     for any core and `canViewAllCores` admits the holder.
 *   - Observer (`observer`): the read-only console role, also held through
 *     the ED observer group. Scope-less. The only functional role a Cornell
 *     NetID (`netid@cornell.edu`) may be granted (plan 2026-12-09); a grant
 *     to a NetID also applies when its holder signs in with a linked CWID
 *     (`lib/auth/identities.ts`).
 *   - Research security (`research_security_viewer`): the research security
 *     dashboard, also held through its ED group. Scope-less. A Cornell NetID
 *     may hold it too, but signs in only with Observer as well (a partner
 *     session exists only for a console partner, `isConsolePartner`).
 *
 * Authorization: while `FUNCTIONAL_ROLES_AUTHZ` is not "on" (the default in
 * every env), no gate reads `functional_role_grant` and the table is a
 * registry only. When it is "on", a manual grant ADDS access: External Affairs with
 * Communications admits `isCommsSteward`, with Development admits
 * `isDeveloper`, a Reporting grant admits the report gate per scope, and a
 * Cores director grant admits `isCoreDirector` (there is no other source for
 * that role: with the flag off, nobody is a Cores director). The
 * existing sources (ED groups, allowlists, `report_access`) keep working
 * either way. Imported rows (`report_access`, `allowlist`) never admit: they
 * only mirror a source that already does, and would outlive a revoke there.
 */

export const FUNCTIONAL_ROLES = [
  "external_affairs",
  "reporting",
  "core_director",
  "observer",
  "research_security_viewer",
] as const;
export type FunctionalRole = (typeof FUNCTIONAL_ROLES)[number];

export function isFunctionalRole(value: unknown): value is FunctionalRole {
  return typeof value === "string" && (FUNCTIONAL_ROLES as readonly string[]).includes(value);
}

export const FUNCTIONAL_ROLE_LABEL: Record<FunctionalRole, string> = {
  external_affairs: "External Affairs",
  reporting: "Reporting",
  core_director: "Cores director",
  observer: "Observer",
  research_security_viewer: "Research security",
};

/** One line under the role name: what the role is for. */
export const FUNCTIONAL_ROLE_DESCRIPTION: Record<FunctionalRole, string> = {
  external_affairs:
    "Communications edits overviews, headshots and Spotlight; Development gets prospect-research tools",
  reporting: "Reports and Insights for the scopes shown",
  core_director: "Owner of every core facility, current and future, plus the all-cores reports",
  observer: "Read-only view of the console. No edits and no View as",
  research_security_viewer: "The research security dashboard and its export",
};

/** What a role's scope keys are called in the UI: External Affairs records
 *  functions, Reporting records report scopes. */
export const FUNCTIONAL_ROLE_SCOPE_NOUN: Record<FunctionalRole, string> = {
  external_affairs: "Functions",
  reporting: "Scope",
  core_director: "Scope",
  observer: "Scope",
  research_security_viewer: "Scope",
};

/** Roles whose grant carries no scopes (`scopes: []`): the role itself is
 *  the whole grant. The Assign dialog shows no picker for them and the route
 *  accepts only an absent or empty `scopes`. */
const SCOPELESS_ROLES: ReadonlySet<FunctionalRole> = new Set<FunctionalRole>([
  "core_director",
  "observer",
  "research_security_viewer",
]);

export function isScopelessRole(role: FunctionalRole): boolean {
  return SCOPELESS_ROLES.has(role);
}

/** What a scope-less role's row shows in place of scope chips. */
export const SCOPELESS_ROLE_SCOPE_TEXT: Partial<Record<FunctionalRole, string>> = {
  core_director: "All cores",
  observer: "Read-only",
  research_security_viewer: "Research security dashboard",
};

/** External Affairs functions: the scope keys an `external_affairs` grant
 *  carries. */
export const EXTERNAL_AFFAIRS_FUNCTIONS = ["communications", "development"] as const;
export type ExternalAffairsFunction = (typeof EXTERNAL_AFFAIRS_FUNCTIONS)[number];

export const EXTERNAL_AFFAIRS_FUNCTION_LABEL: Record<ExternalAffairsFunction, string> = {
  communications: "Communications",
  development: "Development",
};

/** Where a row came from. "manual" rows are made on the Administrators page
 *  and are the only editable ones; the others mirror an existing mechanism
 *  and are reconciled by the import. */
export const FUNCTIONAL_ROLE_SOURCES = ["manual", "report_access", "allowlist"] as const;
export type FunctionalRoleSource = (typeof FUNCTIONAL_ROLE_SOURCES)[number];

/** The imported sources: read-only on the page. */
export function isImportedSource(source: string): boolean {
  return source !== "manual";
}

/** `granted_by` sentinel for an allowlist-imported row (the `"ED-ETL"`
 *  precedent on `unit_admin`). */
export const ALLOWLIST_GRANTER = "ALLOWLIST";

/** The wildcard scope: everything the role covers (Reporting only). */
export const ALL_SCOPE = "*";

/** The `/edit` dashboards a Reporting grant can admit, one by one, in the
 *  Insights menu's order. COI is public data (decision 2026-10-01); its page
 *  has no actions. */
export const DASHBOARDS = [
  "activity",
  "usage",
  "etl-status",
  "orcid-coverage",
  "coi",
  "data-sharing",
  "research-security",
  "funding",
] as const;
export type Dashboard = (typeof DASHBOARDS)[number];

/**
 * Dashboards an ad hoc `dash:` Reporting grant can never open: the role is the
 * only way in. Not offered in the Assign dialog (so the route rejects it), and
 * ignored by both gates in `dashboard-access.ts` if a row exists anyway.
 */
export const UNGRANTABLE_DASHBOARDS: ReadonlySet<Dashboard> = new Set<Dashboard>(["research-security"]);

export const DASHBOARD_LABEL: Record<Dashboard, string> = {
  activity: "Activity",
  usage: "Usage",
  // The route and id stay `etl-status`; "Data sync" is what users see.
  "etl-status": "Data sync",
  "orcid-coverage": "ORCID coverage",
  coi: "COI",
  "data-sharing": "Data sharing",
  "research-security": "Research security",
  funding: "Funding Opportunities",
};

/** The page each dashboard lives on. */
export const DASHBOARD_HREF: Record<Dashboard, string> = {
  coi: "/edit/coi",
  usage: "/edit/usage",
  "orcid-coverage": "/edit/orcid-coverage",
  "etl-status": "/edit/etl-status",
  activity: "/edit/activity",
  "data-sharing": "/edit/data-sharing",
  "research-security": "/edit/research-security",
  // Not `/edit/funding`: that is Browse grants, open to anyone signed in.
  funding: "/edit/funding-insights",
};

/** Dashboard scope keys carry this prefix, so they can never collide with a
 *  report key or a `reportKey:scope` sub-scope. */
export const DASHBOARD_SCOPE_PREFIX = "dash:";

export function isDashboardScope(key: string): boolean {
  return key.startsWith(DASHBOARD_SCOPE_PREFIX);
}

/** The dashboards a Reporting grant's scopes admit: explicit `dash:` keys
 *  only. The wildcard admits none. */
export function dashboardsFromScopes(scopes: ReadonlyArray<string>): Set<Dashboard> {
  const out = new Set<Dashboard>();
  for (const s of scopes) {
    const d = s.slice(DASHBOARD_SCOPE_PREFIX.length);
    if (isDashboardScope(s) && (DASHBOARDS as readonly string[]).includes(d)) out.add(d as Dashboard);
  }
  return out;
}

/** Whether a Reporting grant's scopes admit any report (not just dashboards). */
export function scopesAdmitAnyReport(scopes: ReadonlyArray<string>): boolean {
  return scopes.some((s) => !isDashboardScope(s));
}

/** A scope choice: the stored key and its label. */
export type FunctionalRoleScopeOption = { key: string; label: string };

/** Scope options per role. External Affairs' options are its functions;
 *  Reporting's are built server-side from the person-granted report catalog
 *  (`reportingScopeOptions`). */
export type FunctionalRoleScopeOptions = Record<
  FunctionalRole,
  ReadonlyArray<FunctionalRoleScopeOption>
>;

/** A scope-less role offers no scope options. */
export const NO_SCOPE_OPTIONS: ReadonlyArray<FunctionalRoleScopeOption> = [];

/** External Affairs has no wildcard: each function is chosen explicitly. */
export const EXTERNAL_AFFAIRS_SCOPE_OPTIONS: ReadonlyArray<FunctionalRoleScopeOption> =
  EXTERNAL_AFFAIRS_FUNCTIONS.map((f) => ({ key: f, label: EXTERNAL_AFFAIRS_FUNCTION_LABEL[f] }));

/** The scopes a new assignment starts with in the Assign dialog: the wildcard
 *  when the role offers one (Reporting), else nothing (External Affairs: the
 *  functions are picked explicitly). */
export function defaultScopes(options: ReadonlyArray<FunctionalRoleScopeOption>): string[] {
  return options.some((o) => o.key === ALL_SCOPE) ? [ALL_SCOPE] : [];
}

/**
 * Normalize a scope list for storage: de-duplicated and sorted. The wildcard
 * swallows every other REPORT key (it makes them redundant) but keeps the
 * dashboard keys, which it does not cover. Order-stable so two equal sets
 * compare equal as JSON.
 */
export function normalizeScopes(scopes: ReadonlyArray<string>): string[] {
  const set = new Set(scopes.map((s) => s.trim()).filter((s) => s.length > 0));
  const sorted = [...set].sort();
  if (set.has(ALL_SCOPE)) return [ALL_SCOPE, ...sorted.filter(isDashboardScope)];
  return sorted;
}

/** Whether two normalized scope lists are the same set. */
export function sameScopes(a: ReadonlyArray<string>, b: ReadonlyArray<string>): boolean {
  const na = normalizeScopes(a);
  const nb = normalizeScopes(b);
  return na.length === nb.length && na.every((s, i) => s === nb[i]);
}

/** Read a stored `scopes` JSON value defensively: a string array, else []. */
export function scopesFromJson(value: unknown): string[] {
  if (!Array.isArray(value)) return [];
  return normalizeScopes(value.filter((v): v is string => typeof v === "string"));
}

/** A scope key's label for one role, falling back to the raw key for a key
 *  the catalog no longer lists (so a stale key still renders, not vanishes). */
export function scopeLabel(
  options: FunctionalRoleScopeOptions,
  role: FunctionalRole,
  key: string,
): string {
  if (key === ALL_SCOPE) return role === "reporting" ? "All reports" : "All functions";
  return options[role].find((o) => o.key === key)?.label ?? key;
}

/** One functional-role assignment as the page renders it. */
export type FunctionalRoleRow = {
  role: FunctionalRole;
  cwid: string;
  source: string;
  scopes: string[];
  /** `Scholar.preferredName ?? granteeName ?? cwid`. */
  name: string;
  /** Scholar `primaryTitle`, when the holder has a Scholar row. */
  title: string | null;
  granteeName: string | null;
  grantedBy: string;
  /** The granter's Scholar name, when one resolves. */
  grantedByName: string | null;
  /** ISO timestamp. */
  grantedAt: string;
};

// ─── Authorization mapping (pure: shared by the gates and the parity check) ──

/** Whether a set of External Affairs grant scopes carries `fn`. */
export function scopesCarryFunction(
  scopes: ReadonlyArray<string>,
  fn: ExternalAffairsFunction,
): boolean {
  return scopes.includes(fn);
}

/**
 * The `report_access`-shaped scope keys a Reporting grant's scopes admit on
 * `reportKey`: `"*"` (the whole report) for the wildcard or the bare report
 * key, plus the `scope` of each `reportKey:scope` sub-scope. Empty when the
 * grant says nothing about this report.
 */
export function reportScopesFromRegistry(
  scopes: ReadonlyArray<string>,
  reportKey: string,
): Set<string> {
  const out = new Set<string>();
  for (const s of scopes) {
    if (s === ALL_SCOPE || s === reportKey) out.add(ALL_SCOPE);
    else if (s.startsWith(`${reportKey}:`)) out.add(s.slice(reportKey.length + 1));
  }
  return out;
}

/** Someone who holds access through an EXISTING, enumerable gate, as the
 *  parity check sees them: External Affairs by allowlist, Reporting by
 *  `report_access`. (ED group members cannot be listed; see the server lib.) */
export type GateHolder =
  | {
      role: "external_affairs";
      cwid: string;
      name: string | null;
      /** The function the gate confers. */
      scope: ExternalAffairsFunction;
      via: "comms_steward_allowlist" | "development_allowlist";
    }
  | {
      role: "reporting";
      cwid: string;
      name: string | null;
      reportKey: string;
      /** The `report_access.scope_key` (`"*"` = whole report). */
      scope: string;
      via: "report_access";
    };

/** What a registry row must carry to cover a holder, in words. */
export function gateHolderNeed(h: GateHolder): string {
  if (h.role === "external_affairs") return EXTERNAL_AFFAIRS_FUNCTION_LABEL[h.scope];
  return h.scope === ALL_SCOPE ? h.reportKey : `${h.reportKey}:${h.scope}`;
}

/**
 * The parity check: every current holder by an existing gate whose access the
 * registry would NOT reproduce, i.e. no row (from any source) for that role
 * and person that carries the function or admits the report scope. Pure; the
 * Functional roles tab and `scripts/functional-roles-parity.ts` both call it,
 * with the same mapping the gates use, so `FUNCTIONAL_ROLES_AUTHZ` can be
 * checked before the registry is ever relied on alone.
 */
export function parityGaps(
  holders: ReadonlyArray<GateHolder>,
  rows: ReadonlyArray<Pick<FunctionalRoleRow, "role" | "cwid" | "scopes">>,
): GateHolder[] {
  const byKey = new Map<string, string[][]>();
  for (const r of rows) {
    const k = `${r.role}:${r.cwid.toLowerCase()}`;
    const list = byKey.get(k) ?? [];
    list.push(r.scopes);
    byKey.set(k, list);
  }
  return holders.filter((h) => {
    const held = byKey.get(`${h.role}:${h.cwid.toLowerCase()}`) ?? [];
    if (h.role === "external_affairs") {
      return !held.some((s) => scopesCarryFunction(s, h.scope));
    }
    return !held.some((s) => {
      const admitted = reportScopesFromRegistry(s, h.reportKey);
      return admitted.has(ALL_SCOPE) || admitted.has(h.scope);
    });
  });
}
