/**
 * Single source of truth for console tab visibility — the proposed replacement
 * for `deriveConsoleTabs` + the per-page "OR your own grant signal onto the
 * baseline" contract (`lib/edit/console-tabs.ts` §2a/§2b,
 * `docs/edit-console-ia-spec.md` Part B).
 *
 * NOT YET WIRED into `AdminSubnav` / `ConsoleShell` / any page. This module is
 * the executable form of Part A's intended matrix — `TAB_PREDICATES` below IS
 * the normative role × tab table, checked against
 * `tests/unit/console-tab-matrix.fixture.ts` by
 * `tests/unit/console-tab-matrix.test.ts`. Migrating the shipped nav onto it
 * (deleting `deriveConsoleTabs`, the `ConsoleShell` merge props, and the
 * per-page OR-ing) is a separate, auth-adjacent change gated on an explicit go
 * (`2026-08-14-edit-console-ia-handoff.md`, decision 3).
 *
 * Invariants enforced by construction:
 *
 *   I1 — Location-independence. A predicate is a pure function of
 *        (session, grants). No page input affects visibility.
 *   I2 — Nav/page parity. Each tab's visibility comes from ONE named predicate
 *        in `TAB_PREDICATES`; `assertTabAdmits` below is the page's gate too —
 *        one predicate, two callers, so nav-shows/page-404s and
 *        page-admits/nav-hides both become unrepresentable.
 *   I3 — Monotonicity. Every predicate is a disjunction of role/grant signals
 *        — no replace semantics, no ANDing a role in as a second gate. Adding
 *        a role can never remove a tab.
 */
import { cache } from "react";
import { notFound } from "next/navigation";
import type { PrismaClient } from "@/lib/generated/prisma/client";
import type { EditSession, RoleKey } from "@/lib/auth/superuser";
import { isMethodsTabVisible } from "@/lib/auth/comms-steward";
import {
  isAdministratorsTabVisible,
  loadOwnerManagedUnitScope,
} from "@/lib/edit/administrators";
import { loadManageableUnits } from "@/lib/edit/manageable-units";
import { canViewUsage } from "@/lib/edit/usage-access";
import {
  loadReportableUnitsForActor,
  type ReportableUnitKind,
} from "@/lib/edit/cancer-center-reports";
import { isNewsQueueTabVisible } from "@/lib/edit/news-queue";
import { isHonorsQueueTabVisible } from "@/lib/edit/honor-queue";
import { dashboardVisible } from "@/lib/edit/dashboard-access";
import type { Dashboard } from "@/lib/edit/functional-roles";
import { registryDashboards } from "@/lib/auth/functional-role-authz";
import { hasAnyReportAccess } from "@/lib/edit/report-access";
import { DASHBOARD_HREF, DASHBOARDS } from "@/lib/edit/functional-roles";
import { GLOBAL_ROLE_HOME } from "@/lib/auth/global-roles";
import { isCorePagesEnabled } from "@/lib/profile/cores-flags";
import { isMatchaEnabled } from "@/lib/api/matcha";
import { canOpenMatcha } from "@/lib/edit/matcha-purposes";
import { isFundableWorkEnabled } from "@/lib/fundable-work";
import { isGrantMatchaEnabled } from "@/lib/edit/grant-recs";
import { isOrgUnitRoleConsoleTabVisible } from "@/lib/edit/org-unit-role-flags";
import { canReviewTitles } from "@/lib/edit/titles-queue";
import { isGrantAttributionQueueTabVisible } from "@/lib/edit/grant-attribution-queue";
import { adminsPeopleUnit, isOrcidQueueTabVisible } from "@/lib/edit/orcid-queue";
import { loadFundingUnits } from "@/lib/funding/unit-scope";

// ---------------------------------------------------------------------------
// Tab ids — one per `AdminSubnavActive` entry in `admin-subnav.tsx`, minus
// "self" (that's `active`, not a tab).
// ---------------------------------------------------------------------------

export const CONSOLE_TAB_IDS = [
  "profiles",
  "units",
  "slugRequests",
  "honors",
  "news",
  "slugs",
  "administrators",
  "methods",
  "reports",
  "coi",
  "dataSharing",
  "researchSecurity",
  "funding",
  "activity",
  "usage",
  "orcidCoverage",
  "etlStatus",
  "cores",
  "matcha",
  "grantMatcha",
  "fundableWork",
  "roleVocabulary",
  "titles",
  "grantAttribution",
  "orcidQueue",
] as const;

export type ConsoleTabId = (typeof CONSOLE_TAB_IDS)[number];

/** Kinds `loadReportableUnitsForActor` should count for the `reports` tab —
 *  same widened set reports 3/6 and `/edit/reports` itself pass (org-unit
 *  publications reports plan, 2026-08-16; core-reports widening, 2026-09-06).
 *  `core` is included: without it a core-ONLY grant holder would reach
 *  `/edit/reports` by link but never see the tab that leads there. */
const REPORTABLE_KINDS: readonly ReportableUnitKind[] = ["center", "department", "division", "core"];

// ---------------------------------------------------------------------------
// Inputs
// ---------------------------------------------------------------------------

/** Everything DB-derived that visibility depends on. Loaded once per request. */
export interface ConsoleGrants {
  /** `loadOwnerManagedUnitScope(...).length` — role: "owner" grants only, per
   *  D5. Feeds `administrators`. */
  ownerUnitCount: number;
  /** `loadManageableUnits(...).total` — owner OR curator, any of the four unit
   *  kinds. Feeds `profiles` / `units`. */
  manageableUnitCount: number;
  /** `loadReportableUnitsForActor(..., REPORTABLE_KINDS).length` — all four
   *  unit kinds carry reports now (org-unit publications reports plan,
   *  2026-08-16: reports 3/6 are kind-generic; core-reports widening,
   *  2026-09-06: a core resolves them from its confirmed `publication_core`
   *  usages), so a core-only grant holder gets the tab too. Feeds `reports`. */
  reportableUnitCount: number;
  /** `canViewUsage(...)` — any org-unit `UnitAdmin` grant holder (not
   *  `institution`), either role. Already
   *  ORs in `isSuperuser`. Feeds `usage`. */
  viewerCanViewUsage: boolean;
  /** Holds a department / division / center grant, either role (from
   *  `loadManageableUnits`; the page gate's twin is `adminsScopedUnit`).
   *  Feeds `activity` (the unit-scoped view). */
  viewerAdminsScopedUnit: boolean;
  /** Holds a department / division / center / institution grant, either role:
   *  the units that cover PEOPLE (a core-only grant does not). Feeds
   *  `orcidQueue` (the unit-scoped view). */
  viewerAdminsPeopleUnit: boolean;
  /** Holds an institution or college grant, either role. Feeds `orcidCoverage`
   *  (scoped to that institution or college). */
  viewerAdminsInstitution?: boolean;
  /** Administers or leads a department, division or center (`loadFundingUnits`; the page gate reads
   *  the same). Feeds `funding` (the unit view), never a console role. */
  viewerRunsFundingUnit?: boolean;
  /** Cornell college grants (`ManageableUnits.colleges`), either role. Opens
   *  Profiles, Org units, the ORCID queue and ORCID coverage for that college's
   *  people only; never a console role (no Reports, no Matcha). */
  collegeCount?: number;
  /** 1 when this cwid holds any `report_access` row (reports 7–9), else 0
   *  — the non-unit report grants. A holder with a Scholar
   *  row lands on their own profile editor, so without this the Reports tab
   *  is their only way in. Feeds `reports`. */
  reportAccessCount: number;
  /** The dashboards an ad hoc Reporting grant gives this cwid
   *  (`registryDashboards`). Feeds the dashboard tabs. */
  dashboards: ReadonlySet<Dashboard>;
}

export type TabPredicate = (session: EditSession, grants: ConsoleGrants) => boolean;

/**
 * Holds some role in the console: a role flag on the session, or a grant row
 * (a unit of any kind, institutions included; a report; a dashboard), or a
 * unit leader's report access (`reportableUnitCount`). A scholar with only
 * their own profile, or only a proxy grant on someone else's, does not. This
 * is the audience of the "Everyone" reports and so of the Reports tab.
 */
export function isConsoleRoleHolder(s: EditSession, g: ConsoleGrants): boolean {
  return (
    ROLE_KEYS.some((k) => CONSOLE_ROLE[k] && s[k] === true) ||
    (Object.keys(CONSOLE_GRANT) as (keyof ConsoleGrants)[]).some((k) => CONSOLE_GRANT[k]?.(g) === true)
  );
}

/**
 * Whether each role flag makes its holder a console user (`isConsoleRoleHolder`:
 * the Reports audience, the "Admin console" account row, `consoleHome`).
 * `Record<RoleKey, …>` over a type DERIVED from `EditSession`: a new `is*` flag
 * fails to compile until someone decides here. That decision used to be a hand
 * list that compiled clean when a role was missed (console wayfinding plan,
 * 2026-12-10). `false` rows say why.
 */
export const CONSOLE_ROLE: Record<RoleKey, boolean> = {
  isSuperuser: true,
  isCommsSteward: true,
  isObserver: true,
  isContentEditor: true,
  isDeveloper: true,
  isCoreDirector: true,
  isHonorsCurator: true,
  isDataSharingViewer: true,
  isResearchSecurityViewer: true,
  isProgramRosterEditor: true,
  isCoiOffice: true,
  // Opens Matcha only (while MATCHA_PURPOSES is on) and keeps its own
  // "Matcha" account row. Counting it here would widen the Everyone reports
  // to every Communications grant holder: a policy call, not a nav fix.
  isCommunications: false,
};
const ROLE_KEYS = Object.keys(CONSOLE_ROLE) as RoleKey[];

/** The same decision for each grant read, `null` where the read is a subset
 *  of another (every unit kind is already in `manageableUnitCount`).
 *  `Record<keyof ConsoleGrants, …>`: a new grant read fails to compile until
 *  placed. */
export const CONSOLE_GRANT: Record<keyof ConsoleGrants, ((g: ConsoleGrants) => boolean) | null> = {
  manageableUnitCount: (g) => g.manageableUnitCount > 0,
  reportableUnitCount: (g) => g.reportableUnitCount > 0,
  reportAccessCount: (g) => g.reportAccessCount > 0,
  dashboards: (g) => g.dashboards.size > 0,
  ownerUnitCount: null,
  viewerCanViewUsage: null,
  viewerAdminsScopedUnit: null,
  viewerAdminsPeopleUnit: null,
  viewerAdminsInstitution: null,
  viewerRunsFundingUnit: null,
  // Not a console role: a college admin gets their own people's pages only,
  // never the WCM-wide Everyone reports (`isConsoleRoleHolder`).
  collegeCount: null,
};

/** Each role's page, as the tab that gates it, in `resolveGlobalRole`'s order
 *  (narrow working roles first, Observer last). The tab predicate decides,
 *  so a dark page or a sensitive role under someone else's "View as" is
 *  passed over exactly as the bar passes it over. */
const ROLE_HOME: ReadonlyArray<[RoleKey, ConsoleTabId, string]> = [
  ["isHonorsCurator", "honors", "/edit/honors-queue"],
  ["isDataSharingViewer", "dataSharing", "/edit/data-sharing"],
  ["isDeveloper", "matcha", "/edit/matcha"],
  ["isContentEditor", "profiles", "/edit/profiles"],
  ["isCoreDirector", "cores", "/edit/core"],
  ["isResearchSecurityViewer", "researchSecurity", "/edit/research-security"],
  ["isCoiOffice", "coi", "/edit/coi"],
  // Last: a steward, and an Observer through its read-all steward view.
  ["isCommsSteward", "profiles", "/edit/profiles"],
];

/**
 * Where this person's console work is: the one link the account menu's
 * "Admin console" row and `/edit`'s profile-less landing both use, so the two
 * never disagree. `null` for someone with no console role. Order: superuser,
 * a role's page, their unit(s), the program roster, a report grant, a
 * dashboard grant, then Reports (every console role holder has it). A grant
 * never outranks a role or a unit.
 */
export function consoleHome(
  s: EditSession,
  g: ConsoleGrants,
  units: { href: string }[],
): string | null {
  // A college admin holds no console role, but lands on their college.
  if (!isConsoleRoleHolder(s, g)) {
    return (g.collegeCount ?? 0) > 0 && units.length > 0
      ? units.length === 1
        ? units[0].href
        : "/edit/units"
      : null;
  }
  if (s.isSuperuser) return "/edit/profiles";
  for (const [role, tab, href] of ROLE_HOME) {
    if (s[role] === true && TAB_PREDICATES[tab](s, g)) return href;
  }
  // A program roster editor who also administers a unit lands on the unit,
  // which links the roster (as `/edit` always did).
  if (units.length > 0) return units.length === 1 ? units[0].href : "/edit/units";
  if (s.isProgramRosterEditor === true && !s.sensitiveDashboardsBlocked) {
    return GLOBAL_ROLE_HOME.program_roster_editor.href;
  }
  if (g.reportAccessCount > 0) return "/edit/reports";
  const dashboard = DASHBOARDS.find((d) => g.dashboards.has(d) && dashboardVisible(s, d, g));
  if (dashboard) return DASHBOARD_HREF[dashboard];
  return TAB_PREDICATES.reports(s, g) ? "/edit/reports" : null;
}

// ---------------------------------------------------------------------------
// The predicates — the entire IA, in one screenful. Each delegates to the
// SAME bundled `isXTabVisible` function the corresponding page/queue module
// already exports where one exists (flag + role together) — nothing here
// re-reads an env var a sibling module already owns. `administrators` is the
// one gap that had no such function; `isAdministratorsTabVisible` (added
// alongside `isAdministratorsTabEnabled`) fills it, mirroring its siblings.
// ---------------------------------------------------------------------------

export const TAB_PREDICATES: Record<ConsoleTabId, TabPredicate> = {
  profiles: (s, g) =>
    s.isSuperuser || s.isCommsSteward || g.manageableUnitCount > 0 || (g.collegeCount ?? 0) > 0,
  units: (s, g) =>
    s.isSuperuser || s.isCommsSteward || g.manageableUnitCount > 0 || (g.collegeCount ?? 0) > 0,

  // Observers and content editors see the Profile URLs page read-only
  // (decision 2026-10-01).
  slugRequests: (s) => s.isSuperuser || s.isObserver === true || s.isContentEditor === true,
  slugs: (s) => s.isSuperuser || s.isObserver === true || s.isContentEditor === true,
  // Dashboards: birthright OR an ad hoc `dash:` Reporting grant, through the
  // one gate the pages read too (`lib/edit/dashboard-access.ts`).
  activity: (s, g) => dashboardVisible(s, "activity", g),
  etlStatus: (s, g) => dashboardVisible(s, "etl-status", g),
  // 2026-08-26 policy widening (decision #6): a comms_steward gets full
  // curator-parity on cores (content, leaders/roster, the claim queue —
  // `authorizeCoreClaim`), so the Cores tab is steward-visible too (I2 nav/
  // page parity with `/edit/core` and `/edit/core/[coreId]`'s own gates).
  // Owner-scoped Cores index is still a deliberately deferred gap,
  // self-documented in `app/edit/core/page.tsx`'s own comment.
  // A Cores director owns every core (`core_director` functional role), so the
  // index of every core is theirs too.
  cores: (s) =>
    (s.isSuperuser || s.isCommsSteward || s.isCoreDirector === true) && isCorePagesEnabled(),

  // Gap 1: the curator signal now lives in the one gate that matters — no
  // separate `app/edit/page.tsx` `showConsoleNav` check to forget it in.
  honors: (s) => isHonorsQueueTabVisible(s),

  // Gap 2: `isNewsQueueTabVisible` was already correct and already exported —
  // it was just never called. This predicate finally calls it.
  news: (s) => isNewsQueueTabVisible(s),

  // Gap 3 / D5: superusers and unit Owners. Curators are excluded because
  // `ownerUnitCount` counts `role: "owner"` grants only.
  administrators: (s, g) => isAdministratorsTabVisible(s, g.ownerUnitCount),

  methods: (s) => isMethodsTabVisible(s),

  // Anyone with a console role: reports 8 and 24-28 are theirs
  // (`lib/edit/report-audience.ts`), whatever else they can open.
  reports: (s, g) => isConsoleRoleHolder(s, g),

  // COI is public data (decision 2026-10-01): superusers, observers,
  // content editors and the coi_office role by birthright, anyone else by an
  // ad hoc grant.
  coi: (s, g) => dashboardVisible(s, "coi", g),

  // No per-unit data-sharing concept exists (by design — no unit-scoped
  // variant of this dashboard has been decided; unlike Data Quality this
  // isn't cited to a spec doc yet, see Part B).
  dataSharing: (s, g) => dashboardVisible(s, "data-sharing", g),

  // Superuser or research_security_viewer only (plus an explicit ad hoc grant).
  researchSecurity: (s, g) => dashboardVisible(s, "research-security", g),

  // Superuser, the Development role, an ad hoc grant, or someone who runs a unit (its people only).
  funding: (s, g) => dashboardVisible(s, "funding", g),

  // Gap 4 (usage half): any org-unit UnitAdmin grant (never `institution` —
  // WCM-wide aggregates stay internal), from any page. `canViewUsage`
  // already ORs in `isSuperuser`.
  usage: (s, g) => dashboardVisible(s, "usage", g),
  // `/edit/orcid-coverage` — Usage's audience less core-only admins, plus institution admins; a unit
  // admin sees their own people only (`loadOrcidCoverageScope`).
  orcidCoverage: (s, g) => dashboardVisible(s, "orcid-coverage", g),

  // Gap 1b: developers get these from the `/edit` landing page too, because
  // visibility no longer depends on which page you're standing on.
  // External Affairs Communications too, while MATCHA_PURPOSES is on (`canOpenMatcha`), and a
  // unit administrator while MATCHA_UNIT_ADMINS is on too (its grants read as here); not Grant
  // Matcha or Fundable work below.
  matcha: (s, g) =>
    canOpenMatcha({ ...s, isUnitAdmin: g.manageableUnitCount > 0 }) && isMatchaEnabled(),
  // GRANT_MATCHA depends on MATCHA (the Matcha spine is what it seeds), so the
  // tab needs BOTH flags — mirroring the page's own `notFound()` gate
  // (`app/edit/grant-matcha/page.tsx`). Same audience as `matcha`.
  grantMatcha: (s) =>
    (s.isSuperuser || s.isDeveloper === true || s.isObserver === true) && isMatchaEnabled() && isGrantMatchaEnabled(),
  // `/edit/fundable-work` — Matcha's audience, its own flag.
  fundableWork: (s) =>
    (s.isSuperuser || s.isDeveloper === true || s.isObserver === true) && isFundableWorkEnabled(),

  // #2542 Phase 3 — the `OrgUnitRole` vocabulary editor. Delegates entirely to
  // the bundled `isXTabVisible` (flag + role together), per the convention
  // above: nothing here re-reads `ORG_UNIT_ROLE_CONSOLE` on its own.
  roleVocabulary: (s) => isOrgUnitRoleConsoleTabVisible(s),

  // The Titles queue (`/edit/titles-queue`, formerly report 10). Its gate is
  // the display-title pin gate, superuser or comms_steward; the page and its
  // export read the same `canReviewTitles`. No report grant reaches it.
  titles: (s) => canReviewTitles(s),

  // #3071 — the RePORTER grant attribution queue. The page gate and this tab
  // are the same function (flag + superuser/steward deciders + observer and
  // content-editor readers).
  grantAttribution: (s) => isGrantAttributionQueueTabVisible(s),

  // The ORCID queue: superusers (librarians) see every scholar, an org-unit
  // administrator the scholars their units cover. The page gate and this tab
  // are the same function (flag + superuser or a people-unit grant).
  orcidQueue: (s, g) => isOrcidQueueTabVisible(s, g.viewerAdminsPeopleUnit),
};

// ---------------------------------------------------------------------------
// Loaders
// ---------------------------------------------------------------------------

/**
 * One round of grant reads per request, shared by every page/layout via
 * `cache()`. `loadOwnerManagedUnitScope` is skipped for a superuser per its
 * own doc comment ("superuser callers should not invoke this"); the other
 * three still run a real query for a superuser/comms_steward even though the
 * predicates that consume them short-circuit on role first and never look at
 * the count.
 *
 * ponytail: unconditional fan-out, not role-short-circuited — four call sites
 * (soon to be ~14) share one `cache()`'d read per request either way, and this
 * loader isn't wired into anything live yet. Skip the remaining three reads
 * for a global viewer if this ever sits in front of something latency-
 * sensitive.
 */
export const loadConsoleGrants = cache(
  async (session: EditSession, db: PrismaClient): Promise<ConsoleGrants> => {
    const [ownerScope, units, reportable, usage, reportAccess, dashboards, fundingUnits] = await Promise.all([
      session.isSuperuser ? Promise.resolve([]) : loadOwnerManagedUnitScope(session, db),
      loadManageableUnits(session.cwid, db, { allCores: session.isCoreDirector === true }),
      loadReportableUnitsForActor(session, db, REPORTABLE_KINDS, { includeProgramless: true }),
      canViewUsage(session, db),
      hasAnyReportAccess(session.cwid),
      registryDashboards(session.cwid),
      loadFundingUnits(session.cwid, db),
    ]);
    return {
      ownerUnitCount: ownerScope.length,
      manageableUnitCount: units.total,
      reportableUnitCount: reportable.length,
      viewerCanViewUsage: usage,
      viewerAdminsScopedUnit:
        units.departments.length + units.divisions.length + units.centers.length > 0,
      viewerAdminsPeopleUnit: adminsPeopleUnit(units),
      viewerAdminsInstitution: units.institutions.length + units.colleges.length > 0,
      viewerRunsFundingUnit: fundingUnits.length > 0,
      collegeCount: units.colleges.length,
      reportAccessCount: reportAccess ? 1 : 0,
      dashboards,
    };
  },
);

export type ConsoleTabState = Record<ConsoleTabId, boolean>;

export const loadConsoleTabs = cache(
  async (session: EditSession, db: PrismaClient): Promise<ConsoleTabState> => {
    const grants = await loadConsoleGrants(session, db);
    return Object.fromEntries(
      CONSOLE_TAB_IDS.map((id) => [id, TAB_PREDICATES[id](session, grants)]),
    ) as ConsoleTabState;
  },
);

/**
 * I2 in one helper: a page calls this instead of hand-rolling its own authz-
 * for-nav check. If the tab wouldn't render in the strip, the page 404s; if
 * the page renders, the tab shows. Not yet called by any page (see the module
 * doc comment) — pending counts and page content still resolve separately.
 */
export async function assertTabAdmits(
  tab: ConsoleTabId,
  session: EditSession,
  db: PrismaClient,
): Promise<ConsoleTabState> {
  const state = await loadConsoleTabs(session, db);
  if (!state[tab]) notFound();
  return state;
}
