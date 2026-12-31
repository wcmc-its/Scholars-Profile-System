/**
 * The INTENDED role × tab matrix, as data — the executable form of
 * `docs/edit-console-ia-spec.md` Part A §3. The prose table there is a
 * rendering of this file, not a parallel copy that can drift.
 *
 * Each row names a viewer shape (session roles + grants) and the exact set of
 * tabs that viewer must see. `console-tab-matrix.test.ts` asserts
 * `TAB_PREDICATES` reproduces every row, then checks monotonicity (I3) across
 * every pairwise combination.
 */
import type { ConsoleTabId, ConsoleGrants } from "@/lib/edit/console-tabs.server";
import type { EditSession } from "@/lib/auth/superuser";

// --- factories -------------------------------------------------------------

export const sess = (over: Partial<EditSession> = {}): EditSession => ({
  cwid: "t000001",
  isSuperuser: false,
  isCommsSteward: false,
  isHonorsCurator: false,
  isDeveloper: false,
  isDataSharingViewer: false,
  isResearchSecurityViewer: false,
  isProgramRosterEditor: false,
  isCoiOffice: false,
  ...over,
});

export const grants = (over: Partial<ConsoleGrants> = {}): ConsoleGrants => ({
  ownerUnitCount: 0,
  manageableUnitCount: 0,
  reportableUnitCount: 0,
  viewerCanViewUsage: false,
  viewerAdminsScopedUnit: false,
  viewerAdminsPeopleUnit: false,
  reportAccessCount: 0,
  dashboards: new Set(),
  ...over,
});

export const ALL_TABS: ConsoleTabId[] = [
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
];

// --- the matrix --------------------------------------------------------

export interface MatrixRow {
  name: string;
  session: EditSession;
  grants: ConsoleGrants;
  expect: ConsoleTabId[];
  /** Which spec gap this row exists to pin, if any — cross-referenced in
   *  Part C of the spec. */
  pins?: string;
}

// Flag-gated tabs (honors, news, administrators, methods, dataSharing, cores,
// matcha, grantMatcha, fundableWork) assume their flag is ON — these rows exercise
// role/grant logic, not env config. `console-tab-matrix.test.ts`'s "feature
// flags" block covers the flag-off direction separately, against the real
// `isXTabVisible` functions (this fixture has no flags-off rows to avoid
// encoding today's env state, which isn't this file's job).
export const INTENDED_MATRIX: MatrixRow[] = [
  {
    name: "superuser",
    session: sess({ isSuperuser: true }),
    // `viewerCanViewUsage` isn't re-derived from `isSuperuser` by any predicate
    // here — it's whatever `loadConsoleGrants` got back from `canViewUsage`,
    // which already ORs in the superuser check itself. A hand-built fixture row
    // has to set it explicitly to match what the real loader would return.
    grants: grants({ viewerCanViewUsage: true }),
    expect: ALL_TABS,
  },
  {
    name: "comms_steward",
    session: sess({ isCommsSteward: true }),
    grants: grants(),
    expect: [
      "profiles",
      "units",
      "news",
      "honors",
      "methods",
      "reports",
      "dataSharing",
      "cores",
      "roleVocabulary",
      "titles",
      "grantAttribution",
    ],
    pins:
      "Gap 2 — news via isNewsQueueTabVisible, never via a profilesTab piggyback; " +
      "cores per the 2026-08-26 policy widening (decision #6, full curator-parity on cores); " +
      "roleVocabulary per isOrgUnitRoleConsoleTabVisible (#2542) — superuser-or-steward gate; " +
      "titles per canReviewTitles — the display-title pin gate (superuser or steward)",
  },
  {
    name: "observer (synthetic steward read view)",
    session: sess({ isCommsSteward: true, isObserver: true }),
    // `canViewUsage` admits an observer, so the real loader returns true here.
    grants: grants({ viewerCanViewUsage: true }),
    expect: [
      "profiles",
      "units",
      "news",
      "methods",
      "reports",
      "dataSharing",
      "cores",
      "roleVocabulary",
      "titles",
      "honors",
      "slugRequests",
      "slugs",
      "usage",
      "orcidCoverage",
      "coi",
      "administrators",
      "grantAttribution",
      "matcha",
      "grantMatcha",
      "fundableWork",
    ],
    pins:
      "2026-10-01 — an observer sees every queue and dashboard read-only, COI " +
      "included (public data); Activity and ETL status stay superuser-only; " +
      "2026-10-22 — Matcha + Grant Matcha (own searches only; no intake/admin)",
  },
  {
    name: "content editor (synthetic steward read view)",
    session: sess({ isCommsSteward: true, isContentEditor: true }),
    // `canViewUsage` admits a content editor, so the real loader returns true.
    grants: grants({ viewerCanViewUsage: true }),
    // The observer's set: titles and roleVocabulary stay visible (read-only:
    // no pin control, an inert roster), so making an observer a content
    // editor never takes a tab away (I3).
    expect: [
      "profiles",
      "units",
      "news",
      "methods",
      "reports",
      "dataSharing",
      "cores",
      "roleVocabulary",
      "titles",
      "honors",
      "slugRequests",
      "slugs",
      "usage",
      "orcidCoverage",
      "coi",
      "administrators",
      "grantAttribution",
    ],
    pins: "2026-10-01 — a content editor reads what an observer reads; its writes are allowlisted",
  },
  {
    name: "ad hoc dashboard grantee (every dash: scope, no other role)",
    session: sess(),
    grants: grants({
      dashboards: new Set(["coi", "usage", "orcid-coverage", "etl-status", "activity", "data-sharing"]),
    }),
    // A dashboards-only grant is not report access: no Reports tab.
    expect: ["coi", "usage", "orcidCoverage", "etlStatus", "activity", "dataSharing", "reports"],
    pins: "2026-10-01 — dashboards granted ad hoc on the Reporting role, one dash: scope each",
  },
  {
    name: "pure honors_curator",
    session: sess({ isHonorsCurator: true }),
    grants: grants(),
    expect: ["honors", "reports"],
    pins: "Gap 1 / #1767 — a non-empty tab set means the strip must render on /edit",
  },
  {
    name: "unit Owner (2 owned centers, both reportable, has a UnitAdmin usage grant)",
    session: sess(),
    grants: grants({
      ownerUnitCount: 2,
      manageableUnitCount: 2,
      reportableUnitCount: 2,
      viewerCanViewUsage: true,
      viewerAdminsScopedUnit: true,
      viewerAdminsPeopleUnit: true,
    }),
    expect: [
      "profiles",
      "units",
      "administrators",
      "reports",
      "usage",
      "orcidCoverage",
      "activity",
      "orcidQueue",
    ],
    pins:
      "Gap 3 (D5: administrators for Owners) + Gap 4 (reports/usage everywhere); " +
      "2026-11-17 — a department / division / center admin gets the unit-scoped Activity tab; " +
      "2026-12-03 — and the ORCID queue, cut to the people their units cover",
  },
  {
    name: "unit Curator of an institution only (people, but no scoped-unit dashboards)",
    session: sess(),
    grants: grants({ manageableUnitCount: 1, viewerAdminsPeopleUnit: true }),
    expect: ["profiles", "units", "reports", "orcidQueue"],
    pins:
      "2026-12-03 — an institution covers people (Scholar.primaryOrgCode), so its " +
      "administrator gets the ORCID queue; Activity stays department / division / center",
  },
  {
    // Org-unit publications reports plan (2026-08-16) widened reports 3/6 to
    // department/division too, so `reportableUnitCount` now counts all three
    // kinds — `core` (a `manageableUnitCount` kind with no report loader) is
    // the one remaining divergence case, not department/division anymore.
    name: "unit Owner of a core only (0 reportable units)",
    session: sess(),
    grants: grants({ ownerUnitCount: 1, manageableUnitCount: 1, viewerCanViewUsage: true }),
    expect: ["profiles", "units", "administrators", "reports", "usage"],
    pins:
      "reportableUnitCount vs manageableUnitCount divergence, Part B §4; " +
      "2026-11-17 — a core-only admin gets no Activity tab (a core has no people to scope to); " +
      "2026-12-03 — and no ORCID queue, for the same reason; " +
      "2026-12-15 — nor ORCID coverage, while Usage stays",
  },
  {
    name: "unit Curator (1 manageable center, nothing else)",
    session: sess(),
    grants: grants({
      manageableUnitCount: 1,
      reportableUnitCount: 1,
      viewerCanViewUsage: true,
      viewerAdminsScopedUnit: true,
      viewerAdminsPeopleUnit: true,
    }),
    expect: ["profiles", "units", "reports", "usage", "orcidCoverage", "activity", "orcidQueue"],
    pins:
      "D5 by-design exclusion — curators never see Administrators (ownerUnitCount stays 0); " +
      "2026-11-17 — a curator gets the unit-scoped Activity tab like an owner; " +
      "2026-12-03 — and the ORCID queue for their unit's people",
  },
  {
    name: "pure developer",
    session: sess({ isDeveloper: true }),
    grants: grants(),
    expect: ["matcha", "grantMatcha", "fundableWork", "reports", "funding"],
    pins:
      "Gap 1b — reachable from the /edit landing page, not only once already there; " +
      "2026-12-01 — the Development role runs reports 24-27, so it gets the Reports tab; " +
      "2026-12-30 — and Funding Opportunities, for the Research Dean's office",
  },
  {
    name: "department chair with no administrator grant",
    session: sess(),
    grants: grants({ viewerRunsFundingUnit: true }),
    expect: ["funding"],
    pins: "2026-12-30 — leading a unit opens Funding Opportunities for its people, not Activity or ORCID coverage",
  },
  {
    name: "pure data_sharing_viewer",
    session: sess({ isDataSharingViewer: true }),
    grants: grants(),
    expect: ["dataSharing", "reports"],
    pins: "2026-08-15 — the role unlocks ONLY the dashboard, no other /edit tab",
  },
  {
    name: "pure research_security_viewer",
    session: sess({ isResearchSecurityViewer: true }),
    grants: grants(),
    expect: ["researchSecurity", "reports"],
    pins:
      "2026-11 — the role unlocks ONLY the research security dashboard; the comms_steward, " +
      "observer and content editor rows above pin that none of them sees it",
  },
  {
    name: "pure program_roster_editor",
    session: sess({ isProgramRosterEditor: true }),
    grants: grants(),
    expect: ["reports"],
    pins: "2026-11 — the program roster has no tab: it is linked from its center's editor page",
  },
  {
    name: "pure coi_office",
    session: sess({ isCoiOffice: true }),
    grants: grants(),
    expect: ["coi", "reports"],
    pins: "2026-12 — the role unlocks ONLY the COI dashboard (plus the Everyone reports)",
  },
  {
    name: "comms_steward + unit Owner (the Gap 4b monotonicity case)",
    session: sess({ isCommsSteward: true }),
    grants: grants({
      ownerUnitCount: 1,
      manageableUnitCount: 1,
      reportableUnitCount: 1,
      viewerCanViewUsage: true,
      viewerAdminsScopedUnit: true,
      viewerAdminsPeopleUnit: true,
    }),
    expect: [
      "activity",
      "orcidQueue",
      "profiles",
      "units",
      "news",
      "honors",
      "methods",
      "reports",
      "dataSharing",
      "administrators",
      "usage",
      "orcidCoverage",
      "cores",
      "roleVocabulary",
      "titles",
      "grantAttribution",
    ],
    pins: "Gap 4b — a comms_steward loses Units on /edit/administrators (unitsTab={session.isSuperuser})",
  },
  {
    name: "pure report_access holder (a program office's mentored-pubs report)",
    session: sess(),
    grants: grants({ reportAccessCount: 1 }),
    expect: ["reports"],
    pins: "2026-09-18 — a report_access row unlocks ONLY the Reports tab; the page itself re-checks scope",
  },
  {
    name: "no roles, no grants",
    session: sess(),
    grants: grants(),
    expect: [],
  },
];
