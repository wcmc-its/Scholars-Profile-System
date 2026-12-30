/**
 * `app/edit/page.tsx` — the #536 hidden-identity-class guard on the SELF
 * `/edit` surface (Finding #2 — parity with `/edit/scholar/[cwid]`).
 *
 * A hidden identity class (doctoral student / alumnus, per `lib/eligibility.ts`
 * — only `doctoral_student` and `affiliate_alumni`) has no public profile, so
 * its self-edit surface is reachable only by a superuser. The page is a Server
 * Component; we mock its boundary dependencies and assert the guard's three
 * branches:
 *
 *   (a) a genuine non-superuser self viewer with a hidden roleCategory → notFound().
 *   (b) a publicly-displayed scholar → renders the EditPage normally.
 *   (c) the real signed-in superuser → allowed through even for a hidden
 *       roleCategory, including while impersonating the hidden target via
 *       `getEffectiveCwid` (the live verdict keys on `session.cwid`, the human).
 *
 * The unrelated render wiring (rail/panel internals, slug card, console nav) is
 * out of scope — we only assert the route's branch via the JSX it returns
 * (component spy) or the thrown `notFound()` sentinel.
 */
import { describe, expect, it, vi, beforeEach, afterEach } from "vitest";

const {
  mockGetSession,
  mockGetEffectiveCwid,
  mockIsSuperuser,
  mockLoadEditContext,
  mockNotFound,
  mockRedirect,
  mockEditPage,
  mockScholarsServedByProxy,
  mockHasAnyReportAccess,
  mockLoadManageableUnits,
  mockListUnitAdminEditors,
  mockCountPendingSlugRequests,
  mockIsHonorsCurator,
  mockIsDeveloper,
  mockResolveGlobalRole,
  mockIsCommsSteward,
  mockIsObserver,
  mockIsContentEditor,
  mockGetEffectiveEditSession,
} = vi.hoisted(() => ({
  mockGetSession: vi.fn(),
  mockGetEffectiveCwid: vi.fn(),
  mockIsSuperuser: vi.fn(),
  mockLoadEditContext: vi.fn(),
  mockNotFound: vi.fn(() => {
    throw new Error("__NOT_FOUND__");
  }),
  mockRedirect: vi.fn((url: string) => {
    throw new Error(`__REDIRECT__:${url}`);
  }),
  // Spy on the rendered shell — assert the page reached the render branch by
  // checking the spy's invocation; the return value is irrelevant here.
  mockEditPage: vi.fn(() => null),
  mockScholarsServedByProxy: vi.fn(),
  mockHasAnyReportAccess: vi.fn(),
  mockLoadManageableUnits: vi.fn(),
  mockListUnitAdminEditors: vi.fn(),
  mockCountPendingSlugRequests: vi.fn(),
  mockIsHonorsCurator: vi.fn(),
  mockIsDeveloper: vi.fn(),
  mockResolveGlobalRole: vi.fn(),
  mockIsCommsSteward: vi.fn(),
  mockIsObserver: vi.fn(),
  mockIsContentEditor: vi.fn(),
  mockGetEffectiveEditSession: vi.fn(),
}));

vi.mock("next/navigation", () => ({
  redirect: mockRedirect,
  notFound: mockNotFound,
}));
vi.mock("@/lib/auth/session-server", () => ({ getSession: mockGetSession }));
// `getEffectiveCwid` is the impersonation seam — mocked so a test can point the
// EFFECTIVE editing cwid at a hidden target while `session.cwid` stays the human.
vi.mock("@/lib/auth/effective-identity", () => ({
  getEffectiveCwid: mockGetEffectiveCwid,
  // The profile-less landing's roles (`consoleHome`): set per test.
  getEffectiveEditSession: mockGetEffectiveEditSession,
}));
vi.mock("@/lib/auth/functional-role-authz", () => ({ registryDashboards: async () => new Set() }));
// The guard re-checks the REAL signed-in user's superuser verdict (`session.cwid`).
vi.mock("@/lib/auth/superuser", () => ({ isSuperuser: mockIsSuperuser }));
vi.mock("@/lib/auth/comms-steward", () => ({
  isCommsSteward: mockIsCommsSteward,
  isMethodsTabVisible: () => false,
}));
vi.mock("@/lib/auth/global-roles", () => ({
  resolveGlobalRole: mockResolveGlobalRole,
  // Real values, not mocked-away — plain data, no I/O — so a redirect
  // assertion below catches a drifted href the same way it would in prod.
  GLOBAL_ROLE_HOME: {
    honors_curator: { href: "/edit/honors-queue", label: "Honors queue" },
    data_sharing_viewer: { href: "/edit/data-sharing", label: "Data sharing" },
    development: { href: "/edit/grant-matcha", label: "Grant Matcha" },
    program_roster_editor: { href: "/edit/center/meyer_cancer_center/program-roster", label: "Program roster" },
    coi_office: { href: "/edit/coi", label: "COI" },
  },
}));
vi.mock("@/lib/api/edit-context", () => ({ loadEditContext: mockLoadEditContext }));
vi.mock("@/lib/db", () => ({
  db: {
    read: {
      scholar: { findMany: async () => [] },
      scholarProxy: { findMany: async () => [] },
      honor: { count: async () => 0 },
    },
    write: {},
  },
}));
vi.mock("@/lib/edit/proxy-authz", () => ({ scholarsServedByProxy: mockScholarsServedByProxy }));
// Any report_access row (reports 7–9) — the last
// profile-less branch before notFound(); default: no row held.
vi.mock("@/lib/edit/report-access", () => ({
  hasAnyReportAccess: mockHasAnyReportAccess,
  MENTORED_PUBS_REPORT: "mentored-publications",
}));
vi.mock("@/lib/edit/unit-scholar-authz", () => ({
  listUnitAdminEditorsForScholar: mockListUnitAdminEditors,
}));
vi.mock("@/lib/edit/administrators", () => ({
  isAdministratorsTabEnabled: () => false,
  isAdministratorsTabVisible: () => false,
  loadOwnerManagedUnitScope: async () => [],
}));
vi.mock("@/lib/funding/unit-scope", () => ({ loadFundingUnits: async () => [] }));
vi.mock("@/lib/edit/usage-access", () => ({ canViewUsage: async () => false }));
vi.mock("@/lib/edit/cancer-center-reports", () => ({
  loadReportableUnitsForActor: async () => [],
}));
vi.mock("@/lib/edit/coi-gap-hint", () => ({ isCoiGapHintEnabled: () => false }));
vi.mock("@/lib/edit/manual-highlights", () => ({ isManualHighlightsEnabled: () => false }));
vi.mock("@/lib/edit/slug-request", () => ({
  isSlugRequestEnabled: () => false,
  loadLatestSlugRequest: async () => null,
  countPendingSlugRequests: mockCountPendingSlugRequests,
}));
vi.mock("@/lib/edit/manageable-units", () => ({
  loadManageableUnits: mockLoadManageableUnits,
  loadAllUnitsDirectory: async () => [],
}));
vi.mock("@/lib/auth/honors-curator", () => ({ isHonorsCurator: mockIsHonorsCurator }));
// The Titles queue pill reads the whole title dashboard; the gate stays real.
vi.mock("@/lib/edit/titles-queue", async (orig) => ({
  ...(await orig<typeof import("@/lib/edit/titles-queue")>()),
  countTitlesNeedingReview: async () => 0,
}));
vi.mock("@/lib/auth/development", () => ({ isDeveloper: mockIsDeveloper }));
vi.mock("@/lib/auth/observer", () => ({ isObserver: mockIsObserver }));
vi.mock("@/lib/auth/content-editor", () => ({ isContentEditor: mockIsContentEditor }));
vi.mock("@/components/edit/edit-page", () => ({
  EditPage: mockEditPage,
  visibleAttrKeys: () => ["home"],
}));
vi.mock("@/components/edit/admin-subnav", () => ({ AdminSubnav: vi.fn(() => null) }));
vi.mock("@/components/edit/proxy-landing", () => ({ ProxyLanding: vi.fn(() => null) }));

import EditSelfPage from "@/app/edit/page";

/**
 * A minimal edit-context with a controllable `roleCategory`. The route reads
 * `ctx.scholar.roleCategory` for the #536 guard, the COI-gap rail counts
 * (`ctx.unmatchedPubmedCoi` / `ctx.unmatchedPubmedCoiReviewed`, #953), and
 * `ctx.highlights` for the valid-`?attr` set; everything else is shell wiring.
 */
function fakeCtx(cwid: string, roleCategory: string | null) {
  return {
    scholar: {
      cwid,
      slug: cwid,
      preferredName: cwid,
      fullName: cwid,
      overview: "",
      roleCategory,
      slugOverride: null,
      suppression: { ownRow: null, adminRow: null },
    },
    publications: [],
    unmatchedPubmedCoi: [],
    unmatchedPubmedCoiReviewed: [],
    reporterProfileCandidates: [],
    reporterProfileConfirmed: [],
    menteeSuggestions: [], // #2634
    frtMentees: [],
    orcidVerdict: null,
    highlights: null,
    technologies: [],
    news: [],
    mediaHighlights: [],
    datasets: [],
  };
}

function searchParams(): Promise<{ attr?: string }> {
  return Promise.resolve({});
}

type ReactElementLike = { type: unknown; props: Record<string, unknown> };

function asElement(value: unknown): ReactElementLike {
  return value as ReactElementLike;
}

beforeEach(() => {
  vi.clearAllMocks();
  vi.spyOn(console, "warn").mockImplementation(() => {});
  // Default: a genuine non-impersonating self viewer who is not a superuser.
  mockGetSession.mockResolvedValue({ cwid: "self01" });
  mockGetEffectiveCwid.mockImplementation((s: { cwid: string }) => s.cwid);
  mockIsSuperuser.mockResolvedValue(false);
  // Not a proxy → the null-ctx branch ends in notFound(); irrelevant when ctx is set.
  mockScholarsServedByProxy.mockResolvedValue([]);
  // Fan-out reads after the guard — keep them inert so the render branch resolves.
  mockLoadManageableUnits.mockResolvedValue({
    departments: [],
    divisions: [],
    centers: [],
    cores: [],
    institutions: [],
    colleges: [],
    total: 0,
  });
  mockListUnitAdminEditors.mockResolvedValue([]);
  mockCountPendingSlugRequests.mockResolvedValue(0);
  mockIsHonorsCurator.mockResolvedValue(false);
  mockIsDeveloper.mockResolvedValue(false);
  mockIsObserver.mockResolvedValue(false);
  mockIsContentEditor.mockResolvedValue(false);
  mockResolveGlobalRole.mockResolvedValue(null);
  mockIsCommsSteward.mockResolvedValue(false);
  mockHasAnyReportAccess.mockResolvedValue(false);
  mockGetEffectiveEditSession.mockResolvedValue({ cwid: "self01", isSuperuser: false, isCommsSteward: false });
});

describe("/edit (self) — profile-less landing = consoleHome (console wayfinding, 2026-12-10)", () => {
  const roles = (r: Record<string, boolean>) =>
    mockGetEffectiveEditSession.mockResolvedValue({ cwid: "self01", isSuperuser: false, isCommsSteward: false, ...r });
  beforeEach(() => {
    for (const k of [
      "HONORS_APPROVAL_QUEUE",
      "EDIT_DATA_SHARING_DASHBOARD",
      "EDIT_DATA_QUALITY_DASHBOARD",
      "MATCHA",
    ])
      vi.stubEnv(k, "on");
  });
  afterEach(() => vi.unstubAllEnvs());

  it.each([
    ["isHonorsCurator", "/edit/honors-queue"],
    ["isDataSharingViewer", "/edit/data-sharing"],
    ["isDeveloper", "/edit/matcha"],
    ["isProgramRosterEditor", "/edit/center/meyer_cancer_center/program-roster"],
    ["isCoiOffice", "/edit/coi"],
  ] as const)("no self-profile + %s → redirect to %s", async (role, home) => {
    mockLoadEditContext.mockResolvedValue(null);
    roles({ [role]: true });
    await expect(EditSelfPage({ searchParams: searchParams() })).rejects.toThrow(
      `__REDIRECT__:${home}`,
    );
    expect(mockNotFound).not.toHaveBeenCalled();
  });

  it("coi_office is passed over while the COI dashboard is dark (lands on Reports)", async () => {
    mockLoadEditContext.mockResolvedValue(null);
    roles({ isCoiOffice: true });
    vi.stubEnv("EDIT_DATA_QUALITY_DASHBOARD", "off");
    await expect(EditSelfPage({ searchParams: searchParams() })).rejects.toThrow(
      "__REDIRECT__:/edit/reports",
    );
  });

  it("no global role, no self-profile, no proxy grants → notFound() (unchanged)", async () => {
    mockLoadEditContext.mockResolvedValue(null);
    await expect(EditSelfPage({ searchParams: searchParams() })).rejects.toThrow("__NOT_FOUND__");
    expect(mockHasAnyReportAccess).toHaveBeenCalledWith("self01");
  });

  const unit = (kind: string, code: string) => ({
    kind,
    code,
    name: code,
    role: "curator",
    href: `/edit/${kind}/${code}`,
  });
  const units = (over: Record<string, unknown[]>) => {
    const u = { departments: [], divisions: [], centers: [], cores: [], institutions: [], colleges: [], ...over };
    return { ...u, total: Object.values(u).flat().length };
  };

  it("no self-profile + ONE unit grant → redirect straight to that unit instead of 404", async () => {
    mockLoadEditContext.mockResolvedValue(null);
    mockLoadManageableUnits.mockResolvedValue(units({ centers: [unit("center", "meyer_cancer_center")] }));
    // Unit wins over report access — the unit is the primary job.
    mockHasAnyReportAccess.mockResolvedValue(true);
    await expect(EditSelfPage({ searchParams: searchParams() })).rejects.toThrow(
      "__REDIRECT__:/edit/center/meyer_cancer_center",
    );
    expect(mockLoadManageableUnits).toHaveBeenCalledWith("self01", expect.anything(), {
      allCores: false,
    });
    expect(mockNotFound).not.toHaveBeenCalled();
  });

  it("a program roster editor with a unit grant lands on the unit, which links the roster", async () => {
    mockLoadEditContext.mockResolvedValue(null);
    mockGetEffectiveEditSession.mockResolvedValue({
      cwid: "self01",
      isSuperuser: false,
      isCommsSteward: false,
      isProgramRosterEditor: true,
    });
    mockLoadManageableUnits.mockResolvedValue(units({ centers: [unit("center", "meyer_cancer_center")] }));
    await expect(EditSelfPage({ searchParams: searchParams() })).rejects.toThrow(
      "__REDIRECT__:/edit/center/meyer_cancer_center",
    );
  });

  it("no self-profile + SEVERAL unit grants → redirect to the /edit/units index", async () => {
    mockLoadEditContext.mockResolvedValue(null);
    mockLoadManageableUnits.mockResolvedValue(
      units({ centers: [unit("center", "c1")], divisions: [unit("division", "d1")] }),
    );
    await expect(EditSelfPage({ searchParams: searchParams() })).rejects.toThrow(
      "__REDIRECT__:/edit/units",
    );
    expect(mockNotFound).not.toHaveBeenCalled();
  });

  it("no self-profile + a report_access row → redirect to /edit/reports instead of 404", async () => {
    mockLoadEditContext.mockResolvedValue(null);
    mockHasAnyReportAccess.mockResolvedValue(true);
    await expect(EditSelfPage({ searchParams: searchParams() })).rejects.toThrow(
      "__REDIRECT__:/edit/reports",
    );
    expect(mockNotFound).not.toHaveBeenCalled();
  });
});

describe("/edit (self) — #536 hidden-identity-class guard", () => {
  it("(a) a genuine non-superuser self viewer with a doctoral_student ctx → notFound()", async () => {
    mockLoadEditContext.mockResolvedValue(fakeCtx("self01", "doctoral_student"));
    await expect(EditSelfPage({ searchParams: searchParams() })).rejects.toThrow("__NOT_FOUND__");
    expect(mockEditPage).not.toHaveBeenCalled();
    // The guard fires on the REAL signed-in user's verdict, not the effective cwid.
    expect(mockIsSuperuser).toHaveBeenCalledWith("self01");
  });

  it("(a') the other hidden class (affiliate_alumni) also 404s for a non-superuser", async () => {
    mockLoadEditContext.mockResolvedValue(fakeCtx("self01", "affiliate_alumni"));
    await expect(EditSelfPage({ searchParams: searchParams() })).rejects.toThrow("__NOT_FOUND__");
    expect(mockEditPage).not.toHaveBeenCalled();
  });

  it("(b) a publicly-displayed scholar (full_time_faculty) → renders the EditPage normally", async () => {
    mockLoadEditContext.mockResolvedValue(fakeCtx("self01", "full_time_faculty"));
    const result = asElement(await EditSelfPage({ searchParams: searchParams() }));
    expect(result.type).toBe(mockEditPage);
    expect(result.props.mode).toBe("self");
    expect((result.props.ctx as ReturnType<typeof fakeCtx>).scholar.cwid).toBe("self01");
    expect(mockNotFound).not.toHaveBeenCalled();
  });

  it("(b') a null/unknown roleCategory fails open (publicly displayed) → renders normally", async () => {
    mockLoadEditContext.mockResolvedValue(fakeCtx("self01", null));
    const result = asElement(await EditSelfPage({ searchParams: searchParams() }));
    expect(result.type).toBe(mockEditPage);
    expect(mockNotFound).not.toHaveBeenCalled();
  });

  it("(c) the real signed-in superuser is allowed through even for a hidden roleCategory (while impersonating)", async () => {
    // The human is the superuser `adm001`; the "View as" overlay points the
    // EFFECTIVE editing cwid at the hidden doctoral student `phd007`, so the
    // page loads phd007's context. The guard must key on `session.cwid` (adm001,
    // a superuser) — not the effective cwid — and let the editor render.
    mockGetSession.mockResolvedValue({ cwid: "adm001" });
    mockGetEffectiveCwid.mockReturnValue("phd007");
    mockIsSuperuser.mockResolvedValue(true);
    mockLoadEditContext.mockResolvedValue(fakeCtx("phd007", "doctoral_student"));

    const result = asElement(await EditSelfPage({ searchParams: searchParams() }));
    expect(result.type).toBe(mockEditPage);
    expect(mockNotFound).not.toHaveBeenCalled();
    // The superuser re-check ran against the real human, not the hidden target.
    expect(mockIsSuperuser).toHaveBeenCalledWith("adm001");
  });
});

describe("/edit (self) — ORCID suggestion under \"View as\"", () => {
  afterEach(() => vi.unstubAllEnvs());

  it("loads the ORCID suggestion while a superuser impersonates, so View as matches what the scholar sees", async () => {
    vi.stubEnv("SELF_EDIT_ORCID_SUGGESTION", "on");
    mockGetSession.mockResolvedValue({ cwid: "adm001" });
    mockGetEffectiveCwid.mockReturnValue("fac001");
    mockIsSuperuser.mockResolvedValue(true);
    mockLoadEditContext.mockResolvedValue(fakeCtx("fac001", "full_time_faculty"));

    await EditSelfPage({ searchParams: searchParams() });
    const opts = mockLoadEditContext.mock.calls[0][4];
    expect(opts.includeOrcidSuggestion).toBe(true);
  });
});

describe("/edit (self) — loadConsoleTabs migration (Gaps 1 / 1b)", () => {
  afterEach(() => vi.unstubAllEnvs());

  it("Gap 1 — a pure honors_curator (no other console signal) still gets the console nav", async () => {
    // `isHonorsQueueTabVisible` (which `loadConsoleTabs`'s `honors` predicate
    // delegates to) is ALSO flag-gated — the surface must actually be live for
    // there to be anything to show.
    vi.stubEnv("HONORS_APPROVAL_QUEUE", "on");
    mockLoadEditContext.mockResolvedValue(fakeCtx("self01", "full_time_faculty"));
    mockIsHonorsCurator.mockResolvedValue(true);
    const result = asElement(await EditSelfPage({ searchParams: searchParams() }));
    // canBrowseProfiles=false, commsSteward=false, hasUnitGrants=false (empty
    // manageableUnits), developer=false — only honorsCurator is true, and
    // `loadConsoleTabs`'s own `honors` predicate is the ONLY thing deciding
    // whether the strip renders at all now (no separate showConsoleNav gate
    // left to forget a role in).
    expect(result.props.consoleNav).toBeTruthy();
  });

  it("Gap 1b — a pure development-role viewer gets viewerCanUseMatcha threaded into AdminSubnav", async () => {
    // Since the find-researchers sunset the dev role's tabs are Matcha / Grant
    // Matcha, both flag-gated — stub them on (they are on in staging AND prod)
    // so the strip has something to show for a pure developer.
    vi.stubEnv("MATCHA", "on");
    vi.stubEnv("GRANT_MATCHA", "on");
    mockLoadEditContext.mockResolvedValue(fakeCtx("self01", "full_time_faculty"));
    mockIsDeveloper.mockResolvedValue(true);
    const result = asElement(await EditSelfPage({ searchParams: searchParams() }));
    const consoleNav = asElement(result.props.consoleNav);
    expect(consoleNav.props.viewerCanUseMatcha).toBe(true);
  });

  it("a plain scholar (no roles) still gets no console nav — the migration doesn't over-widen", async () => {
    mockLoadEditContext.mockResolvedValue(fakeCtx("self01", "full_time_faculty"));
    const result = asElement(await EditSelfPage({ searchParams: searchParams() }));
    expect(result.props.consoleNav).toBeUndefined();
  });

  // I1 — the strip here must match every ConsoleShell page, which reads the
  // observer / content-editor synthetic steward views via getEffectiveEditSession.
  it.each([
    ["an observer", mockIsObserver],
    ["a content editor", mockIsContentEditor],
  ])("%s with their own Scholar row gets the steward console nav", async (_who, mock) => {
    mockLoadEditContext.mockResolvedValue(fakeCtx("self01", "full_time_faculty"));
    mock.mockResolvedValue(true);
    const result = asElement(await EditSelfPage({ searchParams: searchParams() }));
    const consoleNav = asElement(result.props.consoleNav);
    expect(consoleNav.props.profilesTab).toBe(true);
  });

  it("a comms_steward gets coresTab threaded into AdminSubnav, same as every ConsoleShell page", async () => {
    // Regression pin: this page used to hand the AdminSubnav every other
    // `loadConsoleTabs` prop (news/reports/usage/...) but omitted `coresTab`,
    // so a non-superuser steward lost the Cores tab only on the `/edit`
    // console home even though `tabs.cores` was already true for them.
    vi.stubEnv("CORE_PAGES", "on");
    mockLoadEditContext.mockResolvedValue(fakeCtx("self01", "full_time_faculty"));
    mockIsCommsSteward.mockResolvedValue(true);
    const result = asElement(await EditSelfPage({ searchParams: searchParams() }));
    const consoleNav = asElement(result.props.consoleNav);
    expect(consoleNav.props.coresTab).toBe(true);
  });
});
