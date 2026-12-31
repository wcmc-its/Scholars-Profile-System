/**
 * The one gate for the `/edit` dashboards (COI, Usage, ORCID coverage, ETL
 * status, Activity, Data sharing, Research security): the tab predicates
 * (`lib/edit/console-tabs.server.ts`), each page, and each export/API route
 * read it, so the tab and the page can never disagree.
 *
 * A dashboard is visible when its feature flag is on (COI, Data sharing,
 * Research security) AND
 * the viewer holds it by birthright OR by an ad hoc grant: a manual Reporting
 * grant carrying its `dash:` scope (`registryDashboards`, decision
 * 2026-10-01). The grant only adds access, never removes it. One exception
 * closes a dashboard outright: `dashboardBlocked`.
 *
 * Activity is also open to a department / division / center admin, who sees
 * it limited to their own people and units ({@link loadDashboardScope},
 * decision 2026-11-17). The same admins see Usage's profile sections limited
 * the same way.
 *
 * Server-only (reads `@/lib/db`).
 */
import { loadScopeMemberCwids } from "@/lib/api/data-quality";
import { isCoiOfficeItemLevelEnabled } from "@/lib/auth/coi-office";
import type { EditSession } from "@/lib/auth/superuser";
import { registryAdmitsDashboard } from "@/lib/auth/functional-role-authz";
import { db } from "@/lib/db";
import {
  type DataQualityScope,
  isDataQualityDashboardEnabled,
  loadDataQualityScope,
} from "@/lib/edit/data-quality";
import { isDataSharingDashboardEnabled } from "@/lib/edit/data-sharing-dashboard";
import { UNGRANTABLE_DASHBOARDS, type Dashboard } from "@/lib/edit/functional-roles";
import { loadManageableUnits } from "@/lib/edit/manageable-units";
import { isResearchSecurityDashboardEnabled } from "@/lib/edit/research-security-dashboard";
import { canViewUsage } from "@/lib/edit/usage-access";
import { loadFundingUnits } from "@/lib/funding/unit-scope";
import { Prisma, type PrismaClient } from "@/lib/generated/prisma/client";

/** The session fields the gate reads. */
export type DashboardViewer = Pick<EditSession, "cwid" | "isSuperuser" | "isCommsSteward"> &
  Partial<
    Pick<
      EditSession,
      | "isObserver"
      | "isContentEditor"
      | "isDeveloper"
      | "isDataSharingViewer"
      | "isResearchSecurityViewer"
      | "isCoiOffice"
      | "sensitiveDashboardsBlocked"
    >
  >;

/** False only while the dashboard's own feature flag is off. */
export function isDashboardFlagOn(d: Dashboard): boolean {
  if (d === "coi") return isDataQualityDashboardEnabled();
  if (d === "data-sharing") return isDataSharingDashboardEnabled();
  if (d === "research-security") return isResearchSecurityDashboardEnabled();
  return true;
}

/** Dashboards holding sensitive, per-person data. */
export const SENSITIVE_DASHBOARDS: ReadonlySet<Dashboard> = new Set<Dashboard>(["research-security"]);

/**
 * True when this session may not see dashboard `d` at all, whatever it holds:
 * a "View as" overlay started by a non-superuser (`sensitiveDashboardsBlocked`,
 * set by `getEffectiveEditSession`) never opens a sensitive dashboard, neither
 * through the impersonated person's role nor through their ad hoc grant. Read
 * by BOTH gate forms below, before the birthright and the registry.
 */
export function dashboardBlocked(s: DashboardViewer, d: Dashboard): boolean {
  return s.sensitiveDashboardsBlocked === true && SENSITIVE_DASHBOARDS.has(d);
}

/** The grant kinds whose admins get the unit-scoped Activity view: the kinds
 *  that have people. Never `core` or `institution`. */
const SCOPED_GRANT_KINDS = ["department", "division", "center"] as const;

/** True if `cwid` holds a department / division / center `UnitAdmin` grant
 *  (owner OR curator), or an institution or college one when `institution` is
 *  set (ORCID coverage only). */
export async function adminsScopedUnit(
  cwid: string,
  client: Pick<PrismaClient, "unitAdmin">,
  institution = false,
): Promise<boolean> {
  const kinds = [...SCOPED_GRANT_KINDS, ...(institution ? (["institution", "college"] as const) : [])];
  const grant = await client.unitAdmin.findFirst({
    where: { cwid, entityType: { in: kinds } },
    select: { cwid: true },
  });
  return grant !== null;
}

/**
 * Who sees each dashboard without a grant. `viewerCanViewUsage` is the
 * already-resolved `canViewUsage` verdict and `viewerAdminsScopedUnit` the
 * already-resolved {@link adminsScopedUnit} one (each needs a DB read).
 * `viewerAdminsInstitution`: holds an institution grant, which opens ORCID
 * coverage (scoped to that institution) and nothing else here. A core grant alone
 * does not open ORCID coverage: a core has no people (decision 2026-12-15).
 * `viewerRunsFundingUnit`: holds any role on a unit with people (`loadFundingUnits`), which opens
 * Funding Opportunities limited to that unit's people, and nothing else here (decision 2026-12-31).
 *
 * COI is public data (decision 2026-10-01), so observers and content editors
 * see it like every other dashboard; its page is read-only. The `coi_office`
 * role holds it too, and no other dashboard.
 */
export function dashboardBirthright(
  s: DashboardViewer,
  d: Dashboard,
  viewerCanViewUsage: boolean,
  viewerAdminsScopedUnit = false,
  viewerAdminsInstitution = false,
  viewerRunsFundingUnit = false,
): boolean {
  switch (d) {
    case "coi":
      return (
        s.isSuperuser ||
        s.isObserver === true ||
        s.isContentEditor === true ||
        s.isCoiOffice === true
      );
    case "usage":
      return viewerCanViewUsage;
    case "orcid-coverage":
      return (
        s.isSuperuser ||
        s.isObserver === true ||
        s.isContentEditor === true ||
        viewerAdminsScopedUnit ||
        viewerAdminsInstitution
      );
    case "etl-status":
      return s.isSuperuser;
    // The Development role includes the Research Dean's office (decision 2026-12-30).
    case "funding":
      return s.isSuperuser || s.isDeveloper === true || viewerRunsFundingUnit;
    case "activity":
      return s.isSuperuser || viewerAdminsScopedUnit;
    case "data-sharing":
      return s.isSuperuser || s.isCommsSteward || s.isDataSharingViewer === true;
    // Sensitive, per-person screening results: NOT comms stewards, observers or
    // content editors (whose read view is a synthetic steward grant).
    case "research-security":
      return s.isSuperuser || s.isResearchSecurityViewer === true;
  }
}

/**
 * Whether this session may see individual COI suggestions (company, paper,
 * sentence), not just per-scholar counts: a superuser, or the `coi_office`
 * role while `COI_OFFICE_ITEM_LEVEL` is on. A superuser bypasses the flag so
 * the views can be tried on staging before COI leadership signs off.
 * Observers, content editors and ad hoc `dash:coi` grantees never qualify.
 * Callers still check `canViewDashboard(s, "coi")` first.
 */
export function canViewCoiItemLevel(
  s: Pick<EditSession, "isSuperuser"> & Partial<Pick<EditSession, "isCoiOffice">>,
): boolean {
  if (s.isSuperuser) return true;
  return s.isCoiOffice === true && isCoiOfficeItemLevelEnabled();
}

/**
 * Whether this session may download tab `tab` of `/edit/coi`
 * (`app/edit/coi/export/route.ts`). Callers still check
 * `canViewDashboard(s, "coi")` first.
 *
 *  - Scholars (the roster CSV): superuser only, a bulk scholar export.
 *  - Suggestions, Companies, Follow-through (`.xlsx`): superuser or
 *    `coi_office`, and `canViewCoiItemLevel`.
 *  - Data quality (`.xlsx`): superuser or `coi_office`. Observers, content
 *    editors and ad hoc grantees see the tab but never download it.
 *  - Overview: no export.
 */
export function canExportCoiTab(
  s: Pick<EditSession, "isSuperuser"> & Partial<Pick<EditSession, "isCoiOffice">>,
  tab: string,
): boolean {
  const office = s.isSuperuser || s.isCoiOffice === true;
  switch (tab) {
    case "scholars":
      return s.isSuperuser;
    case "suggestions":
    case "companies":
    case "followthrough":
      return office && canViewCoiItemLevel(s);
    case "dataquality":
      return office;
    default:
      return false;
  }
}

/** The tab predicate's form: everything already loaded, no I/O. */
export function dashboardVisible(
  s: DashboardViewer,
  d: Dashboard,
  g: {
    viewerCanViewUsage: boolean;
    viewerAdminsScopedUnit: boolean;
    viewerAdminsInstitution?: boolean;
    viewerRunsFundingUnit?: boolean;
    dashboards: ReadonlySet<Dashboard>;
  },
): boolean {
  return (
    isDashboardFlagOn(d) &&
    !dashboardBlocked(s, d) &&
    (dashboardBirthright(
      s,
      d,
      g.viewerCanViewUsage,
      g.viewerAdminsScopedUnit,
      g.viewerAdminsInstitution,
      g.viewerRunsFundingUnit,
    ) ||
      (!UNGRANTABLE_DASHBOARDS.has(d) && g.dashboards.has(d)))
  );
}

/** The page / route form: resolves the reads it needs. */
export async function canViewDashboard(s: DashboardViewer, d: Dashboard): Promise<boolean> {
  if (!isDashboardFlagOn(d) || dashboardBlocked(s, d)) return false;
  const usage = d === "usage" ? await canViewUsage(s, db.read) : false;
  // Institution grants count for ORCID coverage only, as in `dashboardBirthright`.
  const scoped =
    (d === "activity" || d === "orcid-coverage") && !s.isSuperuser
      ? await adminsScopedUnit(s.cwid, db.read, d === "orcid-coverage")
      : false;
  const runsUnit =
    d === "funding" && !s.isSuperuser && !s.isDeveloper && (await loadFundingUnits(s.cwid, db.read)).length > 0;
  if (dashboardBirthright(s, d, usage, scoped, false, runsUnit)) return true;
  if (UNGRANTABLE_DASHBOARDS.has(d)) return false;
  return registryAdmitsDashboard(s.cwid, d);
}

/**
 * What a viewer who passed the gate sees: everything (`all`), or only their
 * own units and the people in them. Always resolved here from the session,
 * never from a request parameter.
 */
export type DashboardScope =
  | { all: true }
  | {
      all: false;
      /** Display names of the viewer's directly granted units, for the heading. */
      unitNames: string[];
      /** Department + division codes (departments expanded to their divisions). */
      unitCodes: string[];
      centerCodes: string[];
      /** Every scholar in those units (`loadScopeMemberCwids`). */
      memberCwids: string[];
    };

/**
 * The scope of the Activity or Usage dashboard for `s`. A superuser or an ad
 * hoc `dash:` grantee sees everything, as before. Anyone else is here as a
 * department / division / center admin (owner or curator) and sees those
 * units: the grants are read directly, so a comms steward's site-wide Profiles
 * scope does not widen Activity, and institution grants are left out.
 *
 * Usage keeps its site-wide view for the roles that had it for another reason
 * than a unit: comms steward, observer, content editor, and a core-only admin
 * (a core has no people to scope to).
 */
export async function loadDashboardScope(
  s: EditSession,
  d: "activity" | "usage",
): Promise<DashboardScope> {
  if (s.isSuperuser || (await registryAdmitsDashboard(s.cwid, d))) return { all: true };
  if (d === "usage" && (s.isCommsSteward || s.isObserver === true || s.isContentEditor === true)) {
    return { all: true };
  }
  const scope = await loadDataQualityScope(
    { ...s, isSuperuser: false, isCommsSteward: false },
    db.read,
  );
  // Unreachable (both site-wide roles are forced off above); narrows the type.
  if (scope.all) return { all: true };
  const units = { all: false as const, unitCodes: scope.unitCodes, centerCodes: scope.centerCodes };
  if (d === "usage" && units.unitCodes.length === 0 && units.centerCodes.length === 0) {
    return { all: true };
  }
  const [memberCwids, granted] = await Promise.all([
    loadScopeMemberCwids(units, db.read),
    loadManageableUnits(s.cwid, db.read),
  ]);
  return {
    ...units,
    unitNames: [...granted.departments, ...granted.divisions, ...granted.centers].map((u) => u.name),
    memberCwids: memberCwids ?? [],
  };
}

/**
 * What a viewer who passed the ORCID coverage gate sees. Site-wide (`all`), as
 * before: a superuser, an observer, a content editor, a comms steward and an ad
 * hoc `dash:` grantee. Anyone else is there as a department / division / center / institution
 * admin (owner or curator) and sees those units' people only: the scope the
 * Profiles roster gives them (`loadDataQualityScope`), so a count on that page
 * and its list in Profiles are about the same people. A viewer with no
 * people-scoped unit (a core-only admin, whom the gate already turns away) gets
 * the EMPTY scope, which matches nobody: never site-wide by default. Resolved from the session, never from a
 * request parameter.
 */
export async function loadOrcidCoverageScope(s: EditSession): Promise<DataQualityScope> {
  if (
    s.isSuperuser ||
    s.isCommsSteward ||
    s.isObserver === true ||
    s.isContentEditor === true ||
    (await registryAdmitsDashboard(s.cwid, "orcid-coverage"))
  ) {
    return { all: true };
  }
  return loadDataQualityScope(s, db.read);
}

/**
 * Every profile slug of `memberCwids`, lower-cased, mapped to the person's
 * current slug: current slugs plus former ones from `slug_history`, so views
 * of an old URL still count for the unit (and under the person's current
 * slug). Usage matches CloudFront paths against the keys.
 */
export async function loadScopeSlugs(memberCwids: readonly string[]): Promise<Map<string, string>> {
  const slugs = new Map<string, string>();
  if (memberCwids.length === 0) return slugs;
  const cwids = [...memberCwids];
  const [scholars, former] = await Promise.all([
    db.read.scholar.findMany({ where: { cwid: { in: cwids } }, select: { cwid: true, slug: true } }),
    db.read.slugHistory.findMany({
      where: { currentCwid: { in: cwids } },
      select: { oldSlug: true, currentCwid: true },
    }),
  ]);
  const current = new Map(scholars.map((r) => [r.cwid, r.slug]));
  for (const r of former) {
    const slug = current.get(r.currentCwid);
    if (slug) slugs.set(r.oldSlug.toLowerCase(), slug);
  }
  // Current slugs last: a slug someone else now holds is theirs, not history.
  for (const slug of current.values()) slugs.set(slug.toLowerCase(), slug);
  return slugs;
}

/**
 * The audit-log (`manual_edit_audit`) predicate for a scope: the edit targets
 * a scholar in the scope, or one of the viewer's own units. `undefined` for
 * `all` (no filter). Every value is bound (`Prisma.join`); an empty list
 * contributes no clause, and a scope with nothing in it matches no row.
 */
export function activityScopeSql(scope: DashboardScope): Prisma.Sql | undefined {
  if (scope.all) return undefined;
  const ors: Prisma.Sql[] = [];
  if (scope.memberCwids.length > 0) {
    ors.push(
      Prisma.sql`(target_entity_type = 'scholar' AND target_entity_id IN (${Prisma.join(scope.memberCwids)}))`,
    );
  }
  if (scope.unitCodes.length > 0) {
    ors.push(
      Prisma.sql`(target_entity_type IN ('department', 'division') AND target_entity_id IN (${Prisma.join(scope.unitCodes)}))`,
    );
  }
  if (scope.centerCodes.length > 0) {
    ors.push(
      Prisma.sql`(target_entity_type = 'center' AND target_entity_id IN (${Prisma.join(scope.centerCodes)}))`,
    );
  }
  return ors.length > 0 ? Prisma.join(ors, " OR ") : Prisma.sql`1 = 0`;
}
